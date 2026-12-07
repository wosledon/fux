//! ACP CLI 条目管理、节点能力探测与模型目录读取。
use crate::server::SharedState;
use crate::server::auth::{AuthUser, require};
use crate::server::error::{ApiError, ApiResult};
use crate::server::models::{CliEntry, Node};
use crate::server::secrets;
use actix_web::{HttpResponse, web};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntryQuery {
    workspace_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetectQuery {
    workspace_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodeProbeReq {
    node_id: Option<String>,
}

async fn list(
    state: SharedState,
    user: AuthUser,
    query: web::Query<EntryQuery>,
) -> ApiResult<HttpResponse> {
    let rows = match &query.workspace_id {
        Some(ws) => {
            require(&state.db, ws, &user.id, "member").await?;
            sqlx::query_as::<_, CliEntry>("SELECT * FROM cli_entries WHERE workspace_id IS NULL OR workspace_id = ? ORDER BY is_default DESC, name").bind(ws).fetch_all(&state.db).await?
        }
        None => {
            sqlx::query_as::<_, CliEntry>(
                "SELECT * FROM cli_entries WHERE workspace_id IS NULL ORDER BY name",
            )
            .fetch_all(&state.db)
            .await?
        }
    };
    // env 模板为密文，不回传密钥明文
    let rows: Vec<CliEntry> = rows
        .into_iter()
        .map(|mut e| {
            if !e.env_template.is_empty() {
                e.env_template = "<encrypted>".into();
            }
            e
        })
        .collect();
    Ok(HttpResponse::Ok().json(rows))
}

async fn visible_nodes(
    state: &SharedState,
    user_id: &str,
    workspace_id: Option<&str>,
) -> Vec<Node> {
    let sql = "SELECT * FROM nodes WHERE mode = 'runtime' AND approved = 1 AND conn_status = 'online'                AND (id = 'local' OR user_id = ? OR user_id IN (SELECT user_id FROM workspace_members WHERE workspace_id = ?))                ORDER BY CASE WHEN id = 'local' THEN 0 ELSE 1 END, last_heartbeat DESC";
    sqlx::query_as::<_, Node>(sql)
        .bind(user_id)
        .bind(workspace_id.unwrap_or(""))
        .fetch_all(&state.db)
        .await
        .unwrap_or_default()
}

fn node_has_cli(node: &Node, command: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(&node.capabilities)
        .ok()
        .and_then(|value| value.get("clis").and_then(|clis| clis.as_array()).cloned())
        .map(|clis| clis.iter().any(|cli| cli.as_str() == Some(command)))
        .unwrap_or(false)
}

async fn pick_cli_node(
    state: &SharedState,
    user_id: &str,
    workspace_id: Option<&str>,
    command: &str,
    preferred_node_id: Option<&str>,
) -> Option<Node> {
    let nodes = visible_nodes(state, user_id, workspace_id).await;
    if let Some(preferred) = preferred_node_id
        && let Some(node) = nodes
            .iter()
            .find(|node| node.id == preferred && node_has_cli(node, command))
    {
        return Some(node.clone());
    }
    nodes.into_iter().find(|node| node_has_cli(node, command))
}

/// 批量读取工作区可见节点上报的 CLI 能力。
async fn detect(
    state: SharedState,
    user: AuthUser,
    query: web::Query<DetectQuery>,
) -> ApiResult<HttpResponse> {
    require(&state.db, &query.workspace_id, &user.id, "member").await?;
    let entries = sqlx::query_as::<_, CliEntry>(
        "SELECT * FROM cli_entries WHERE workspace_id IS NULL OR workspace_id = ? ORDER BY is_default DESC, name",
    )
    .bind(&query.workspace_id)
    .fetch_all(&state.db)
    .await?;
    let nodes = visible_nodes(&state, &user.id, Some(&query.workspace_id)).await;
    let total = entries.len();
    let mut available_count = 0;
    let mut results = Vec::with_capacity(total);
    for entry in entries {
        let node = nodes.iter().find(|node| node_has_cli(node, &entry.command));
        if node.is_some() {
            available_count += 1;
        }
        results.push(json!({
            "entryId": entry.id,
            "available": node.is_some(),
            "path": node.map(|node| node.name.clone()),
            "nodeId": node.map(|node| node.id.clone()),
            "nodeName": node.map(|node| node.name.clone()),
        }));
    }
    Ok(HttpResponse::Ok().json(json!({
        "results": results,
        "availableCount": available_count,
        "total": total,
        "detectedAt": crate::now(),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntryReq {
    workspace_id: String,
    name: String,
    command: String,
    args: Option<Vec<String>>,
    env_template: Option<serde_json::Value>,
}

async fn create(
    state: SharedState,
    user: AuthUser,
    body: web::Json<EntryReq>,
) -> ApiResult<HttpResponse> {
    require(&state.db, &body.workspace_id, &user.id, "admin").await?;
    let id = crate::new_id();
    // env 模板可能含 API key：加密后入库（与 MCP env 同一套密钥体系）
    let env_enc = secrets::cli_env_encrypt(&body.env_template.clone().unwrap_or(json!({})))?;
    sqlx::query("INSERT INTO cli_entries (id, workspace_id, name, kind, command, args, env_template, is_default) VALUES (?,?,?,?,?,?,?,0)")
        .bind(&id).bind(&body.workspace_id).bind(&body.name).bind("custom").bind(&body.command)
        .bind(serde_json::to_string(&body.args.clone().unwrap_or_default()).unwrap())
        .bind(&env_enc)
        .execute(&state.db).await?;
    let mut e = sqlx::query_as::<_, CliEntry>("SELECT * FROM cli_entries WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    // 不回传密钥明文
    if !e.env_template.is_empty() {
        e.env_template = "<encrypted>".into();
    }
    Ok(HttpResponse::Ok().json(e))
}

/// 按节点上报能力确认 CLI 是否可用。
async fn probe(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<NodeProbeReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let entry = sqlx::query_as::<_, CliEntry>("SELECT * FROM cli_entries WHERE id = ?")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    if let Some(ws) = &entry.workspace_id {
        require(&state.db, ws, &user.id, "member").await?;
    }
    let node = pick_cli_node(
        &state,
        &user.id,
        entry.workspace_id.as_deref(),
        &entry.command,
        body.node_id.as_deref(),
    )
    .await;
    Ok(HttpResponse::Ok().json(match node {
        Some(node) => json!({ "available": true, "path": node.name, "nodeId": node.id }),
        None => json!({ "available": false }),
    }))
}

async fn delete(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let e = sqlx::query_as::<_, CliEntry>("SELECT * FROM cli_entries WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    if e.is_default == 1 {
        return Err(ApiError::forbidden("默认条目不可删除"));
    }
    if let Some(ws) = &e.workspace_id {
        require(&state.db, ws, &user.id, "admin").await?;
    }
    sqlx::query("DELETE FROM cli_entries WHERE id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(HttpResponse::Ok().json(json!({ "ok": true })))
}

/// 请求在线节点探测 CLI 的 ACP 模型目录。
async fn models(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<NodeProbeReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let entry = sqlx::query_as::<_, CliEntry>("SELECT * FROM cli_entries WHERE id = ?")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    if let Some(ws) = &entry.workspace_id {
        require(&state.db, ws, &user.id, "member").await?;
    }
    let Some(node) = pick_cli_node(
        &state,
        &user.id,
        entry.workspace_id.as_deref(),
        &entry.command,
        body.node_id.as_deref(),
    )
    .await
    else {
        return Ok(HttpResponse::Ok().json(json!({
            "available": false,
            "error": "没有在线节点加载该 CLI",
        })));
    };
    let args: Vec<String> = serde_json::from_str(&entry.args).unwrap_or_default();
    let mut env: Vec<(String, String)> = secrets::cli_env_plain(&entry.env_template)
        .as_object()
        .map(|values| {
            values
                .iter()
                .map(|(key, value)| (key.clone(), value.as_str().unwrap_or("").to_string()))
                .collect()
        })
        .unwrap_or_default();
    crate::acp::tweak_env(&entry.kind, &mut env);
    let result = state
        .nodes
        .probe_models(
            &node.id,
            crate::runner::ModelProbeSpec {
                command: entry.command,
                args,
                env,
                cli_kind: entry.kind,
            },
        )
        .await;
    match result {
        Some(Ok(catalog)) => Ok(HttpResponse::Ok().json(json!({
            "available": true,
            "catalog": catalog,
            "nodeId": node.id,
        }))),
        Some(Err(error)) => Ok(HttpResponse::Ok().json(json!({
            "available": false,
            "error": error,
        }))),
        None => Ok(HttpResponse::Ok().json(json!({
            "available": false,
            "error": "模型探测节点已离线",
        }))),
    }
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/cli-entries", web::get().to(list))
        .route("/cli-entries", web::post().to(create))
        .route("/cli-entries/detect", web::get().to(detect))
        .route("/cli-entries/{id}/probe", web::post().to(probe))
        .route("/cli-entries/{id}/models", web::post().to(models))
        .route("/cli-entries/{id}", web::delete().to(delete));
}
