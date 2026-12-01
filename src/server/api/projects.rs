use crate::server::SharedState;
use crate::server::auth::{AuthUser, require};
use crate::server::error::{ApiError, ApiResult};
use crate::server::models::Project;
use actix_web::{HttpResponse, web};
use serde::Deserialize;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectReq {
    pub name: String,
    pub kind: String,
    pub remote_url: Option<String>,
    pub local_path: Option<String>,
    pub default_branch: Option<String>,
}

pub async fn load_project(state: &SharedState, id: &str) -> ApiResult<Project> {
    Ok(
        sqlx::query_as::<_, Project>("SELECT * FROM projects WHERE id = ?")
            .bind(id)
            .fetch_one(&state.db)
            .await?,
    )
}

async fn list(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let ws_id = path.into_inner();
    require(&state.db, &ws_id, &user.id, "member").await?;
    let rows = sqlx::query_as::<_, Project>(
        "SELECT * FROM projects WHERE workspace_id = ? ORDER BY created_at",
    )
    .bind(&ws_id)
    .fetch_all(&state.db)
    .await?;
    Ok(HttpResponse::Ok().json(rows))
}

async fn create(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<ProjectReq>,
) -> ApiResult<HttpResponse> {
    let ws_id = path.into_inner();
    require(&state.db, &ws_id, &user.id, "admin").await?;
    if !["git", "local"].contains(&body.kind.as_str()) {
        return Err(ApiError::bad_request("kind 只能为 git/local"));
    }
    if body.kind == "git" && body.remote_url.as_deref().unwrap_or("").is_empty() {
        return Err(ApiError::bad_request("git 项目需要 remoteUrl"));
    }
    if body.kind == "local" {
        let raw = body.local_path.as_deref().unwrap_or("").trim();
        if raw.is_empty() {
            return Err(ApiError::bad_request("本地项目需要 localPath"));
        }
        let p = Path::new(raw);
        if !p.is_dir() {
            return Err(ApiError::bad_request("本地目录不存在或不可访问"));
        }
        if let Some(root) = repo_toplevel(p).await
            && !same_dir(&root, p)
        {
            return Err(ApiError::bad_request(format!(
                "请选择 Git 仓库根目录：{}",
                root.display()
            )));
        }
    }
    let id = crate::new_id();
    sqlx::query("INSERT INTO projects (id, workspace_id, name, kind, remote_url, local_path, default_branch) VALUES (?,?,?,?,?,?,?)")
        .bind(&id).bind(&ws_id).bind(&body.name).bind(&body.kind)
        .bind(&body.remote_url).bind(&body.local_path)
        .bind(body.default_branch.clone().unwrap_or_else(|| "main".into()))
        .execute(&state.db).await?;
    Ok(HttpResponse::Ok().json(load_project(&state, &id).await?))
}

/// 连接测试：git ls-remote / 本地路径检查（凭据用户自理）。
async fn test_connection(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let p = load_project(&state, &id).await?;
    require(&state.db, &p.workspace_id, &user.id, "member").await?;
    if p.kind == "git" {
        let url = p.remote_url.clone().unwrap_or_default();
        let out = tokio::time::timeout(
            std::time::Duration::from_secs(30),
            tokio::process::Command::new("git")
                .args(["ls-remote", "--symref", &url, "HEAD"])
                .output(),
        )
        .await;
        match out {
            Ok(Ok(o)) if o.status.success() => {
                let text = String::from_utf8_lossy(&o.stdout);
                let branch = text.lines()
                    .find(|l| l.starts_with("ref:"))
                    .and_then(|l| l.split_whitespace().nth(1))
                    .and_then(|r| r.rsplit('/').next())
                    .unwrap_or("main").to_string();
                Ok(HttpResponse::Ok().json(json!({ "ok": true, "defaultBranch": branch })))
            }
            Ok(Ok(o)) => Ok(HttpResponse::Ok().json(json!({ "ok": false, "message": format!("git 认证/网络失败: {}", String::from_utf8_lossy(&o.stderr).trim()) }))),
            Ok(Err(e)) => Ok(HttpResponse::Ok().json(json!({ "ok": false, "message": format!("无法执行 git: {e}") }))),
            Err(_) => Ok(HttpResponse::Ok().json(json!({ "ok": false, "message": "连接超时（30s）" }))),
        }
    } else {
        let path_str = p.local_path.clone().unwrap_or_default();
        let path = std::path::Path::new(&path_str);
        if !path.exists() {
            return Ok(HttpResponse::Ok().json(json!({ "ok": false, "message": "路径不存在" })));
        }
        let is_repo = crate::git::is_repo(path).await;
        Ok(HttpResponse::Ok().json(json!({ "ok": true, "isGitRepo": is_repo })))
    }
}

async fn delete(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let p = load_project(&state, &id).await?;
    require(&state.db, &p.workspace_id, &user.id, "admin").await?;
    sqlx::query("DELETE FROM projects WHERE id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(HttpResponse::Ok().json(json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FsQuery {
    workspace_id: String,
    path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InspectQuery {
    workspace_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InspectReq {
    kind: String,
    path: Option<String>,
    remote_url: Option<String>,
}

/// 目录选择器的快捷入口：Windows 列出可用盘符，其他平台从根目录开始。
fn browse_roots() -> Vec<String> {
    #[cfg(windows)]
    {
        ('A'..='Z')
            .filter_map(|c| {
                let p = format!("{c}:\\");
                Path::new(&p).exists().then_some(p)
            })
            .collect()
    }
    #[cfg(not(windows))]
    {
        vec!["/".to_string()]
    }
}

fn browse_default() -> PathBuf {
    std::env::current_dir()
        .ok()
        .or_else(|| std::env::var("USERPROFILE").ok().map(PathBuf::from))
        .or_else(|| std::env::var("HOME").ok().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "C:\\" } else { "/" }))
}

fn browse_home() -> Option<String> {
    std::env::var("USERPROFILE")
        .ok()
        .or_else(|| std::env::var("HOME").ok())
}

/// 浏览控制面所在机器的目录，供项目创建时选择本地路径。
async fn fs_browse(
    state: SharedState,
    user: AuthUser,
    query: web::Query<FsQuery>,
) -> ApiResult<HttpResponse> {
    require(&state.db, &query.workspace_id, &user.id, "admin").await?;
    let requested = query
        .path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(browse_default);
    if !requested.is_dir() {
        return Err(ApiError::bad_request("目录不存在或不可访问"));
    }
    let path = requested;
    let mut dirs = Vec::new();
    let mut rd = tokio::fs::read_dir(&path)
        .await
        .map_err(|e| ApiError::bad_request(format!("无法读取目录: {e}")))?;
    while let Some(entry) = rd
        .next_entry()
        .await
        .map_err(|e| ApiError::bad_request(format!("无法读取目录: {e}")))?
    {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || matches!(name.as_str(), "node_modules" | "target" | "dist") {
            continue;
        }
        if !entry.path().is_dir() {
            continue;
        }
        let child = entry.path();
        dirs.push(json!({
            "name": name,
            "path": child.to_string_lossy(),
            "isGit": child.join(".git").exists(),
        }));
    }
    dirs.sort_by(|a, b| {
        a["name"]
            .as_str()
            .unwrap_or("")
            .to_lowercase()
            .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
    });
    let display = path.to_string_lossy().to_string();
    let parent = path
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|p| !p.is_empty() && p != &display);
    Ok(HttpResponse::Ok().json(json!({
        "path": display,
        "parent": parent,
        "home": browse_home(),
        "roots": browse_roots(),
        "dirs": dirs,
    })))
}

fn is_internal_branch(name: &str) -> bool {
    name.starts_with("fux/task-")
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

async fn repo_toplevel(path: &Path) -> Option<PathBuf> {
    crate::git::git(path, &["rev-parse", "--show-toplevel"])
        .await
        .ok()
        .map(|s| PathBuf::from(s.trim()))
        .filter(|p| !p.as_os_str().is_empty())
}

async fn inspect_local(path: &Path) -> serde_json::Value {
    if !path.is_dir() {
        return json!({ "ok": false, "isGitRepo": false, "error": "目录不存在或不可访问" });
    }
    let display = path.to_string_lossy().to_string();
    let toplevel = repo_toplevel(path).await;
    let is_root = toplevel
        .as_ref()
        .map(|root| same_dir(root, path))
        .unwrap_or(false);
    if !is_root {
        return json!({
            "ok": true,
            "isGitRepo": false,
            "insideRepo": toplevel.map(|p| p.to_string_lossy().to_string()),
            "path": display,
            "branches": [],
            "defaultBranch": "main",
        });
    }
    let mut branches: Vec<String> = crate::git::git(
        path,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
    )
    .await
    .unwrap_or_default()
    .lines()
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(ToString::to_string)
    .collect();
    branches.retain(|b| !is_internal_branch(b));
    let current = crate::git::git(path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .await
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "HEAD");
    let detected = crate::git::detect_default_branch(path).await;
    let default = if !is_internal_branch(&detected) && branches.contains(&detected) {
        detected
    } else {
        ["main", "master", "develop"]
            .iter()
            .find(|b| branches.iter().any(|x| x == *b))
            .map(|b| (*b).to_string())
            .or_else(|| branches.first().cloned())
            .unwrap_or_else(|| "main".into())
    };
    let remote = crate::git::git(path, &["remote", "get-url", "origin"])
        .await
        .ok()
        .filter(|s| !s.trim().is_empty());
    if let Some(cur) = &current
        && !is_internal_branch(cur)
        && !branches.contains(cur)
    {
        branches.push(cur.clone());
    }
    if !branches.contains(&default) {
        branches.push(default.clone());
    }
    branches.sort();
    branches.dedup();
    json!({
        "ok": true,
        "isGitRepo": true,
        "path": display,
        "currentBranch": current,
        "defaultBranch": default,
        "branches": branches,
        "remoteUrl": remote,
    })
}

async fn inspect_remote(url: &str) -> serde_json::Value {
    let out = tokio::time::timeout(
        Duration::from_secs(25),
        Command::new("git")
            .args(["ls-remote", "--symref", url])
            .output(),
    )
    .await;
    match out {
        Ok(Ok(o)) if o.status.success() => {
            let text = String::from_utf8_lossy(&o.stdout);
            let mut branches = Vec::new();
            let mut default = String::new();
            for line in text.lines() {
                if let Some(rest) = line.strip_prefix("ref: ") {
                    if let Some(head) = rest.split_whitespace().next()
                        && let Some(name) = head.strip_prefix("refs/heads/")
                    {
                        default = name.to_string();
                    }
                } else if let Some((_, reference)) = line.split_once('\t')
                    && let Some(name) = reference.strip_prefix("refs/heads/")
                {
                    branches.push(name.to_string());
                }
            }
            branches.retain(|b| !is_internal_branch(b));
            branches.sort();
            branches.dedup();
            if default.is_empty() || is_internal_branch(&default) || !branches.contains(&default) {
                default = ["main", "master", "develop"]
                    .iter()
                    .find(|b| branches.iter().any(|x| x == *b))
                    .map(|b| (*b).to_string())
                    .or_else(|| branches.first().cloned())
                    .unwrap_or_else(|| "main".into());
            }
            if !branches.contains(&default) {
                branches.push(default.clone());
                branches.sort();
            }
            json!({
                "ok": true,
                "isGitRepo": true,
                "remoteUrl": url,
                "currentBranch": null,
                "defaultBranch": default,
                "branches": branches,
            })
        }
        Ok(Ok(o)) => json!({
            "ok": false,
            "isGitRepo": false,
            "error": format!("git 认证/网络失败: {}", String::from_utf8_lossy(&o.stderr).trim()),
        }),
        Ok(Err(e)) => json!({
            "ok": false,
            "isGitRepo": false,
            "error": format!("无法执行 git: {e}"),
        }),
        Err(_) => json!({
            "ok": false,
            "isGitRepo": false,
            "error": "检测超时（25s）",
        }),
    }
}

/// 选择目录或填写 Remote URL 后检测仓库与分支，供项目表单自动填充。
async fn inspect_source(
    state: SharedState,
    user: AuthUser,
    query: web::Query<InspectQuery>,
    body: web::Json<InspectReq>,
) -> ApiResult<HttpResponse> {
    require(&state.db, &query.workspace_id, &user.id, "admin").await?;
    let value = match body.kind.as_str() {
        "git" => {
            let url = body.remote_url.as_deref().unwrap_or("").trim();
            if url.is_empty() {
                return Err(ApiError::bad_request("请填写 Remote URL"));
            }
            inspect_remote(url).await
        }
        "local" => {
            let raw = body.path.as_deref().unwrap_or("").trim();
            if raw.is_empty() {
                return Err(ApiError::bad_request("请选择项目目录"));
            }
            inspect_local(Path::new(raw)).await
        }
        _ => return Err(ApiError::bad_request("kind 只能为 git/local")),
    };
    Ok(HttpResponse::Ok().json(value))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/workspaces/{id}/projects", web::get().to(list))
        .route("/workspaces/{id}/projects", web::post().to(create))
        .route(
            "/projects/{id}/test-connection",
            web::post().to(test_connection),
        )
        .route("/projects/{id}", web::delete().to(delete))
        .route("/fs/browse", web::get().to(fs_browse))
        .route("/projects/inspect", web::post().to(inspect_source));
}
