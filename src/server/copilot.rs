//! GitHub Copilot .github 配置导入与运行时指令注入。
use crate::git;
use crate::server::SharedState;
use crate::server::api::projects;
use crate::server::error::{ApiError, ApiResult};
use serde::Serialize;
use sqlx::{FromRow, SqliteConnection};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotInstruction {
    pub id: String,
    pub workspace_id: String,
    pub project_id: String,
    pub name: String,
    pub source_path: String,
    pub apply_to: Option<String>,
    pub content: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotImportSummary {
    pub instructions: usize,
    pub skills: usize,
    pub agents: usize,
    pub warnings: Vec<String>,
}

struct Frontmatter {
    fields: HashMap<String, String>,
    body: String,
}

fn clean_scalar(value: &str) -> String {
    let value = value.trim();
    if value.len() >= 2 {
        let bytes = value.as_bytes();
        if (bytes[0] == b'"' && bytes[value.len() - 1] == b'"')
            || (bytes[0] == b'\'' && bytes[value.len() - 1] == b'\'')
        {
            return value[1..value.len() - 1].to_string();
        }
    }
    value.to_string()
}

fn parse_frontmatter(content: &str) -> Frontmatter {
    let mut fields = HashMap::new();
    let normalized = content.replace("\r\n", "\n");
    if !normalized.starts_with("---\n") {
        return Frontmatter {
            fields,
            body: normalized,
        };
    }
    let Some(rest) = normalized.strip_prefix("---\n") else {
        return Frontmatter {
            fields,
            body: normalized,
        };
    };
    let Some(end) = rest.find("\n---") else {
        return Frontmatter {
            fields,
            body: normalized,
        };
    };
    for line in rest[..end].lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        fields.insert(key.trim().to_string(), clean_scalar(value));
    }
    let body = rest[end + 4..].trim_start_matches('\n').to_string();
    Frontmatter { fields, body }
}

async fn walk_files(dir: &Path, file_name: &str, out: &mut Vec<PathBuf>) -> std::io::Result<()> {
    let mut entries = tokio::fs::read_dir(dir).await?;
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        let file_type = entry.file_type().await?;
        if file_type.is_dir() {
            Box::pin(walk_files(&path, file_name, out)).await?;
        } else if file_type.is_file()
            && path
                .file_name()
                .and_then(|name| name.to_str())
                .map(|name| name == file_name || name.ends_with(file_name))
                .unwrap_or(false)
        {
            out.push(path);
        }
    }
    Ok(())
}

async fn read_markdown(path: &Path) -> std::io::Result<String> {
    let metadata = tokio::fs::metadata(path).await?;
    if metadata.len() > 1024 * 1024 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Markdown 文件超过 1MB，已跳过",
        ));
    }
    tokio::fs::read_to_string(path).await
}

fn relative_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

async fn project_root(
    state: &SharedState,
    project: &crate::server::models::Project,
) -> ApiResult<PathBuf> {
    match project.kind.as_str() {
        "git" => {
            let remote = project.remote_url.as_deref().unwrap_or_default();
            if remote.is_empty() {
                return Err(ApiError::bad_request("git 项目缺少 remoteUrl"));
            }
            let root = git::checkout_dir(&state.data_dir, &project.id);
            git::ensure_clone(remote, &root).await?;
            Ok(root)
        }
        "local" => {
            let local = project.local_path.as_deref().unwrap_or_default();
            if local.is_empty() {
                return Err(ApiError::bad_request("本地项目缺少 localPath"));
            }
            Ok(PathBuf::from(local))
        }
        _ => Err(ApiError::bad_request("未知项目类型")),
    }
}

struct ScannedInstruction {
    name: String,
    source_path: String,
    apply_to: Option<String>,
    content: String,
}

struct ScannedSkill {
    name: String,
    description: String,
    source: String,
    content: String,
}

struct ScannedAgent {
    name: String,
    model: String,
    effort: String,
    system_prompt: String,
}

pub async fn list_instructions(
    state: &SharedState,
    workspace_id: &str,
) -> ApiResult<Vec<CopilotInstruction>> {
    Ok(sqlx::query_as::<_, CopilotInstruction>(
        "SELECT * FROM copilot_instructions WHERE workspace_id = ? ORDER BY project_id, source_path",
    )
    .bind(workspace_id)
    .fetch_all(&state.db)
    .await?)
}

async fn scan_instructions(root: &Path, warnings: &mut Vec<String>) -> Vec<ScannedInstruction> {
    let mut out = Vec::new();
    let main = root.join(".github/copilot-instructions.md");
    if main.is_file() {
        match read_markdown(&main).await {
            Ok(content) => out.push(ScannedInstruction {
                name: "copilot-instructions".into(),
                source_path: ".github/copilot-instructions.md".into(),
                apply_to: None,
                content,
            }),
            Err(e) => warnings.push(format!("读取 {} 失败：{e}", main.display())),
        }
    }
    let dir = root.join(".github/instructions");
    if dir.is_dir() {
        let mut files = Vec::new();
        if let Err(e) = walk_files(&dir, ".instructions.md", &mut files).await {
            warnings.push(format!("扫描 {} 失败：{e}", dir.display()));
        }
        files.sort();
        for path in files {
            let source_path = relative_path(root, &path);
            match read_markdown(&path).await {
                Ok(content) => {
                    let parsed = parse_frontmatter(&content);
                    if parsed.body.trim().is_empty() {
                        warnings.push(format!("{source_path} 没有指令正文，已跳过"));
                        continue;
                    }
                    let name = path
                        .file_stem()
                        .and_then(|name| name.to_str())
                        .unwrap_or("instruction")
                        .to_string();
                    out.push(ScannedInstruction {
                        name,
                        source_path,
                        apply_to: parsed.fields.get("applyTo").cloned(),
                        content: parsed.body,
                    });
                }
                Err(e) => warnings.push(format!("读取 {source_path} 失败：{e}")),
            }
        }
    }
    out
}

async fn scan_skills(
    root: &Path,
    project_id: &str,
    warnings: &mut Vec<String>,
) -> Vec<ScannedSkill> {
    let mut out = Vec::new();
    let dir = root.join(".github/skills");
    if !dir.is_dir() {
        return out;
    }
    let mut files = Vec::new();
    if let Err(e) = walk_files(&dir, "SKILL.md", &mut files).await {
        warnings.push(format!("扫描 {} 失败：{e}", dir.display()));
    }
    files.sort();
    for path in files {
        let source_path = relative_path(root, &path);
        match read_markdown(&path).await {
            Ok(content) => {
                let parsed = parse_frontmatter(&content);
                let fallback = path
                    .parent()
                    .and_then(|parent| parent.file_name())
                    .and_then(|name| name.to_str())
                    .unwrap_or("skill")
                    .to_string();
                let name = parsed.fields.get("name").cloned().unwrap_or(fallback);
                let description = parsed
                    .fields
                    .get("description")
                    .cloned()
                    .unwrap_or_default();
                out.push(ScannedSkill {
                    name,
                    description,
                    source: format!("copilot:{project_id}:{source_path}"),
                    content,
                });
            }
            Err(e) => warnings.push(format!("读取 {source_path} 失败：{e}")),
        }
    }
    out
}

async fn scan_agents(root: &Path, warnings: &mut Vec<String>) -> Vec<ScannedAgent> {
    let mut out = Vec::new();
    let dir = root.join(".github/agents");
    if !dir.is_dir() {
        return out;
    }
    let mut files = Vec::new();
    if let Err(e) = walk_files(&dir, ".agent.md", &mut files).await {
        warnings.push(format!("扫描 {} 失败：{e}", dir.display()));
    }
    files.sort();
    for path in files {
        let source_path = relative_path(root, &path);
        match read_markdown(&path).await {
            Ok(content) => {
                let parsed = parse_frontmatter(&content);
                if parsed.body.trim().is_empty() {
                    warnings.push(format!("{source_path} 没有智能体提示词，已跳过"));
                    continue;
                }
                let name = parsed
                    .fields
                    .get("name")
                    .cloned()
                    .or_else(|| {
                        path.file_stem()
                            .and_then(|name| name.to_str())
                            .map(|name| name.trim_end_matches(".agent").to_string())
                    })
                    .unwrap_or_else(|| "copilot-agent".into());
                let model = parsed.fields.get("model").cloned().unwrap_or_default();
                let effort = parsed
                    .fields
                    .get("reasoningEffort")
                    .or_else(|| parsed.fields.get("reasoning_effort"))
                    .cloned()
                    .unwrap_or_else(|| "medium".into());
                if parsed.fields.contains_key("tools") {
                    warnings.push(format!("{source_path} 的 tools 配置暂未映射，已忽略"));
                }
                out.push(ScannedAgent {
                    name,
                    model,
                    effort,
                    system_prompt: parsed.body,
                });
            }
            Err(e) => warnings.push(format!("读取 {source_path} 失败：{e}")),
        }
    }
    out
}

async fn resolve_cli(
    state: &SharedState,
    workspace_id: &str,
    requested: Option<&str>,
) -> ApiResult<String> {
    let preferred: Option<String> = sqlx::query_scalar(
        "SELECT id FROM cli_entries WHERE id = 'cli-copilot' AND (workspace_id IS NULL OR workspace_id = ?)",
    )
    .bind(workspace_id)
    .fetch_optional(&state.db)
    .await?;
    let fallback: Option<String> = sqlx::query_scalar(
        "SELECT id FROM cli_entries WHERE workspace_id IS NULL OR workspace_id = ? \
         ORDER BY is_default DESC, name LIMIT 1",
    )
    .bind(workspace_id)
    .fetch_optional(&state.db)
    .await?;
    let cli_id = requested
        .map(str::to_string)
        .or(preferred)
        .or(fallback)
        .ok_or_else(|| ApiError::bad_request("没有可用 CLI，请先创建 CLI 条目"))?;
    let exists: Option<String> = sqlx::query_scalar(
        "SELECT id FROM cli_entries WHERE id = ? AND (workspace_id IS NULL OR workspace_id = ?)",
    )
    .bind(&cli_id)
    .bind(workspace_id)
    .fetch_optional(&state.db)
    .await?;
    if exists.is_none() {
        return Err(ApiError::bad_request("CLI 条目不存在或不属于当前工作区"));
    }
    Ok(cli_id)
}

async fn upsert_instruction(
    tx: &mut SqliteConnection,
    workspace_id: &str,
    project_id: &str,
    item: ScannedInstruction,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO copilot_instructions (id, workspace_id, project_id, name, source_path, apply_to, content) \
         VALUES (?,?,?,?,?,?,?) \
         ON CONFLICT(workspace_id, project_id, source_path) DO UPDATE SET \
         name=excluded.name, apply_to=excluded.apply_to, content=excluded.content, updated_at=?",
    )
    .bind(crate::new_id())
    .bind(workspace_id)
    .bind(project_id)
    .bind(item.name)
    .bind(item.source_path)
    .bind(item.apply_to)
    .bind(item.content)
    .bind(crate::now())
    .execute(&mut *tx)
    .await?;
    Ok(())
}

async fn upsert_skill(
    tx: &mut SqliteConnection,
    workspace_id: &str,
    item: ScannedSkill,
) -> ApiResult<()> {
    let existing: Option<String> =
        sqlx::query_scalar("SELECT id FROM skills WHERE workspace_id = ? AND source = ? LIMIT 1")
            .bind(workspace_id)
            .bind(&item.source)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some(id) = existing {
        sqlx::query("UPDATE skills SET name=?, description=?, content=? WHERE id=?")
            .bind(item.name)
            .bind(item.description)
            .bind(item.content)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query(
            "INSERT INTO skills (id, workspace_id, name, description, source, version, content) \
             VALUES (?,?,?,?,?,'1.0.0',?)",
        )
        .bind(crate::new_id())
        .bind(workspace_id)
        .bind(item.name)
        .bind(item.description)
        .bind(item.source)
        .bind(item.content)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

async fn upsert_agent(
    tx: &mut SqliteConnection,
    workspace_id: &str,
    cli_id: &str,
    item: ScannedAgent,
    overwrite: bool,
    warnings: &mut Vec<String>,
) -> ApiResult<bool> {
    let existing: Option<String> =
        sqlx::query_scalar("SELECT id FROM agents WHERE workspace_id = ? AND name = ? LIMIT 1")
            .bind(workspace_id)
            .bind(&item.name)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some(id) = existing {
        if !overwrite {
            warnings.push(format!("智能体「{}」已存在，未覆盖", item.name));
            return Ok(false);
        }
        sqlx::query("UPDATE agents SET system_prompt=?, model=?, reasoning_effort=? WHERE id=?")
            .bind(item.system_prompt)
            .bind(item.model)
            .bind(item.effort)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query(
            "INSERT INTO agents (id, workspace_id, name, cli_entry_id, model, reasoning_effort, system_prompt, policy, gates, max_concurrent, match_tags) \
             VALUES (?,?,?,?,?,?,?,'write_ask','{}',1,'[]')",
        )
        .bind(crate::new_id())
        .bind(workspace_id)
        .bind(item.name)
        .bind(cli_id)
        .bind(item.model)
        .bind(item.effort)
        .bind(item.system_prompt)
        .execute(&mut *tx)
        .await?;
    }
    Ok(true)
}

pub async fn import_from_project(
    state: &SharedState,
    workspace_id: &str,
    project_id: &str,
    cli_entry_id: Option<&str>,
    overwrite: bool,
) -> ApiResult<CopilotImportSummary> {
    let project = projects::load_project(state, project_id).await?;
    if project.workspace_id != workspace_id {
        return Err(ApiError::bad_request("项目不属于当前工作区"));
    }
    let root = project_root(state, &project).await?;
    let github = root.join(".github");
    if !github.is_dir() {
        return Err(ApiError::bad_request("项目中未找到 .github 目录"));
    }
    let mut warnings = Vec::new();
    let instructions = scan_instructions(&root, &mut warnings).await;
    let skills = scan_skills(&root, &project.id, &mut warnings).await;
    let agents = scan_agents(&root, &mut warnings).await;
    if instructions.is_empty() && skills.is_empty() && agents.is_empty() {
        return Err(ApiError::bad_request(
            "未找到可导入的 Copilot 指令、智能体或 SKILL",
        ));
    }
    let cli_id = if agents.is_empty() {
        String::new()
    } else {
        resolve_cli(state, workspace_id, cli_entry_id).await?
    };
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    // 重新导入时以当前 .github 内容为准，清理已删除的指令文件。
    sqlx::query("DELETE FROM copilot_instructions WHERE workspace_id = ? AND project_id = ?")
        .bind(workspace_id)
        .bind(&project.id)
        .execute(&mut *tx)
        .await?;
    for item in instructions {
        upsert_instruction(&mut tx, workspace_id, &project.id, item).await?;
    }
    for item in skills {
        upsert_skill(&mut tx, workspace_id, item).await?;
    }
    let mut imported_agents = 0usize;
    for item in agents {
        if upsert_agent(
            &mut tx,
            workspace_id,
            &cli_id,
            item,
            overwrite,
            &mut warnings,
        )
        .await?
        {
            imported_agents += 1;
        }
    }
    tx.commit().await?;
    let instruction_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM copilot_instructions WHERE workspace_id = ? AND project_id = ?",
    )
    .bind(workspace_id)
    .bind(&project.id)
    .fetch_one(&state.db)
    .await?;
    let skill_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM skills WHERE workspace_id = ? AND source LIKE ?")
            .bind(workspace_id)
            .bind(format!("copilot:{}:%", project.id))
            .fetch_one(&state.db)
            .await?;
    Ok(CopilotImportSummary {
        instructions: instruction_count.max(0) as usize,
        skills: skill_count.max(0) as usize,
        agents: imported_agents,
        warnings,
    })
}

fn format_instructions(items: &[(Option<String>, CopilotInstruction)]) -> String {
    if items.is_empty() {
        return String::new();
    }
    let mut out = String::from("\n\n## GitHub Copilot 仓库指令\n");
    for (project_name, item) in items {
        if let Some(project_name) = project_name {
            out.push_str(&format!("\n### 项目：{project_name}\n"));
        }
        out.push_str(&format!("\n### {}（{}）\n", item.name, item.source_path));
        if let Some(apply_to) = &item.apply_to {
            out.push_str(&format!("适用路径：{apply_to}\n"));
        }
        out.push_str(item.content.trim());
        out.push('\n');
    }
    const MAX_CHARS: usize = 12_000;
    if out.chars().count() > MAX_CHARS {
        let truncated: String = out.chars().take(MAX_CHARS).collect();
        out = format!("{truncated}\n\n（指令过长，已截断）");
    }
    out
}

pub async fn prompt_block_for_project(
    state: &SharedState,
    project_id: Option<&str>,
    cli_kind: &str,
) -> ApiResult<String> {
    if cli_kind == "copilot" {
        return Ok(String::new());
    }
    let Some(project_id) = project_id else {
        return Ok(String::new());
    };
    let rows = sqlx::query_as::<_, CopilotInstruction>(
        "SELECT * FROM copilot_instructions WHERE project_id = ? ORDER BY source_path",
    )
    .bind(project_id)
    .fetch_all(&state.db)
    .await?;
    let items = rows
        .into_iter()
        .map(|item| (None, item))
        .collect::<Vec<_>>();
    Ok(format_instructions(&items))
}

pub async fn prompt_block_for_assistant(
    state: &SharedState,
    workspace_id: &str,
    cli_kind: &str,
) -> ApiResult<String> {
    if cli_kind == "copilot" {
        return Ok(String::new());
    }
    let rows = sqlx::query_as::<_, CopilotInstruction>(
        "SELECT i.* FROM copilot_instructions i \
         JOIN projects p ON p.id = i.project_id \
         WHERE i.workspace_id = ? ORDER BY p.name, i.source_path",
    )
    .bind(workspace_id)
    .fetch_all(&state.db)
    .await?;
    if rows.is_empty() {
        return Ok(String::new());
    }
    let projects = sqlx::query_as::<_, (String, String)>(
        "SELECT id, name FROM projects WHERE workspace_id = ?",
    )
    .bind(workspace_id)
    .fetch_all(&state.db)
    .await?;
    let names: HashMap<String, String> = projects.into_iter().collect();
    let items = rows
        .into_iter()
        .map(|item| (names.get(&item.project_id).cloned(), item))
        .collect::<Vec<_>>();
    Ok(format_instructions(&items))
}
