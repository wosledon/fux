//! 工作流模板：CRUD 与「一句话发起」（生成待办任务，由 DAG 引擎推进）。
use crate::server::SharedState;
use crate::server::api::task_types;
use crate::server::auth::{AuthUser, require};
use crate::server::error::{ApiError, ApiResult};
use crate::server::events;
use crate::server::models::{Lane, Workflow};
use crate::server::workflow::{self, StageSpec, WorkflowLane, WorkflowSnapshot, WorkflowVariable};
use actix_web::{HttpResponse, web};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashSet;

async fn load(state: &SharedState, id: &str) -> ApiResult<Workflow> {
    Ok(
        sqlx::query_as::<_, Workflow>("SELECT * FROM workflows WHERE id = ?")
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
    let rows = sqlx::query_as::<_, Workflow>(
        "SELECT * FROM workflows WHERE workspace_id = ? ORDER BY name",
    )
    .bind(&ws_id)
    .fetch_all(&state.db)
    .await?;
    Ok(HttpResponse::Ok().json(rows))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkflowReq {
    name: String,
    description: Option<String>,
    #[serde(default)]
    variables: Option<Vec<WorkflowVariable>>,
    #[serde(default)]
    lanes: Option<Vec<WorkflowLane>>,
    stages: Vec<StageSpec>,
}

async fn check_refs(
    state: &SharedState,
    ws_id: &str,
    stages: &[StageSpec],
    current_id: Option<&str>,
    seen: &mut HashSet<String>,
) -> ApiResult<()> {
    for stage in stages {
        if stage.is_workflow() {
            let child_id = stage.workflow_id.as_deref().unwrap_or_default();
            if Some(child_id) == current_id {
                return Err(ApiError::bad_request("工作流不能嵌套自身"));
            }
            if !seen.insert(child_id.to_string()) {
                return Err(ApiError::bad_request("工作流嵌套形成循环引用"));
            }
            let child = workflow::load(state, child_id).await?;
            if child.workspace_id != ws_id {
                return Err(ApiError::bad_request("子工作流不属于当前工作区"));
            }
            let child_stages = workflow::parse_stages(&child)?;
            let child_lanes = workflow::parse_lanes(&child)?;
            workflow::validate(&child_stages).map_err(ApiError::bad_request)?;
            workflow::validate_lanes(&child_lanes, &child_stages).map_err(ApiError::bad_request)?;
            Box::pin(check_refs(
                state,
                ws_id,
                &child_stages,
                Some(&child.id),
                seen,
            ))
            .await?;
            seen.remove(child_id);
            continue;
        }
        if stage.is_condition() {
            continue;
        }
        let n: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM agents WHERE id = ? AND workspace_id = ?")
                .bind(&stage.agent_id)
                .bind(ws_id)
                .fetch_one(&state.db)
                .await
                .unwrap_or(0);
        if n == 0 {
            return Err(ApiError::bad_request(format!(
                "节点「{}」绑定的智能体不属于该工作区",
                stage.name
            )));
        }
        if let Some(pid) = &stage.project_id {
            let n: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM projects WHERE id = ? AND workspace_id = ?",
            )
            .bind(pid)
            .bind(ws_id)
            .fetch_one(&state.db)
            .await
            .unwrap_or(0);
            if n == 0 {
                return Err(ApiError::bad_request(format!(
                    "节点「{}」的项目不属于该工作区",
                    stage.name
                )));
            }
        }
    }
    Ok(())
}

async fn snapshot_stages(
    state: &SharedState,
    ws_id: &str,
    stages: &[StageSpec],
    seen: &mut HashSet<String>,
) -> ApiResult<Vec<StageSpec>> {
    let mut out = Vec::with_capacity(stages.len());
    for stage in stages {
        let mut stage = stage.clone();
        if stage.is_workflow() {
            let child_id = stage.workflow_id.as_deref().unwrap_or_default();
            if !seen.insert(child_id.to_string()) {
                return Err(ApiError::bad_request("工作流嵌套形成循环引用"));
            }
            let child = workflow::load(state, child_id).await?;
            if child.workspace_id != ws_id {
                return Err(ApiError::bad_request("子工作流不属于当前工作区"));
            }
            let child_stages = workflow::parse_stages(&child)?;
            let child_lanes = workflow::parse_lanes(&child)?;
            workflow::validate(&child_stages).map_err(ApiError::bad_request)?;
            workflow::validate_lanes(&child_lanes, &child_stages).map_err(ApiError::bad_request)?;
            let nested = Box::pin(snapshot_stages(state, ws_id, &child_stages, seen)).await?;
            stage.subworkflow = Some(Box::new(WorkflowSnapshot {
                name: child.name.clone(),
                description: child.description.clone(),
                variables: workflow::parse_variables(&child)?,
                lanes: child_lanes,
                stages: nested,
            }));
            seen.remove(child_id);
        }
        out.push(stage);
    }
    Ok(out)
}

fn merge_variables(target: &mut Vec<WorkflowVariable>, source: &[WorkflowVariable]) {
    for variable in source {
        if !target.iter().any(|current| current.key == variable.key) {
            target.push(variable.clone());
        }
    }
}

fn collect_snapshot_variables(stages: &[StageSpec], output: &mut Vec<WorkflowVariable>) {
    for stage in stages {
        if let Some(child) = &stage.subworkflow {
            merge_variables(output, &child.variables);
            collect_snapshot_variables(&child.stages, output);
        }
    }
}

async fn references_workflow(
    state: &SharedState,
    stages: &[StageSpec],
    target: &str,
    seen: &mut HashSet<String>,
) -> ApiResult<bool> {
    for stage in stages {
        if stage.workflow_id.as_deref() == Some(target) {
            return Ok(true);
        }
        let Some(child_id) = stage.workflow_id.as_deref() else {
            continue;
        };
        if !seen.insert(child_id.to_string()) {
            continue;
        }
        if let Ok(child) = workflow::load(state, child_id).await {
            let child_stages = workflow::parse_stages(&child)?;
            if Box::pin(references_workflow(state, &child_stages, target, seen)).await? {
                return Ok(true);
            }
        }
        seen.remove(child_id);
    }
    Ok(false)
}

async fn create(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<WorkflowReq>,
) -> ApiResult<HttpResponse> {
    let ws_id = path.into_inner();
    require(&state.db, &ws_id, &user.id, "admin").await?;
    if body.name.trim().is_empty() {
        return Err(ApiError::bad_request("工作流名称不能为空"));
    }
    workflow::validate(&body.stages).map_err(ApiError::bad_request)?;
    let variables = body.variables.clone().unwrap_or_default();
    let lanes = body.lanes.clone().unwrap_or_default();
    workflow::validate_variables(&variables).map_err(ApiError::bad_request)?;
    workflow::validate_lanes(&lanes, &body.stages).map_err(ApiError::bad_request)?;
    check_refs(&state, &ws_id, &body.stages, None, &mut HashSet::new()).await?;
    let id = crate::new_id();
    sqlx::query(
        "INSERT INTO workflows (id, workspace_id, name, description, variables, stages, lanes) VALUES (?,?,?,?,?,?,?)",
    )
    .bind(&id)
    .bind(&ws_id)
    .bind(body.name.trim())
    .bind(body.description.clone().unwrap_or_default())
    .bind(serde_json::to_string(&variables).unwrap_or_else(|_| "[]".into()))
    .bind(serde_json::to_string(&body.stages).unwrap_or_else(|_| "[]".into()))
    .bind(serde_json::to_string(&lanes).unwrap_or_else(|_| "[]".into()))
    .execute(&state.db)
    .await?;
    Ok(HttpResponse::Ok().json(load(&state, &id).await?))
}

async fn get(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let wf = load(&state, &id).await?;
    require(&state.db, &wf.workspace_id, &user.id, "member").await?;
    Ok(HttpResponse::Ok().json(wf))
}

async fn patch(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<WorkflowReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let wf = load(&state, &id).await?;
    require(&state.db, &wf.workspace_id, &user.id, "admin").await?;
    workflow::validate(&body.stages).map_err(ApiError::bad_request)?;
    let variables = match &body.variables {
        Some(variables) => variables.clone(),
        None => workflow::parse_variables(&wf)?,
    };
    let lanes = match &body.lanes {
        Some(lanes) => lanes.clone(),
        None => workflow::parse_lanes(&wf)?,
    };
    workflow::validate_variables(&variables).map_err(ApiError::bad_request)?;
    workflow::validate_lanes(&lanes, &body.stages).map_err(ApiError::bad_request)?;
    check_refs(
        &state,
        &wf.workspace_id,
        &body.stages,
        Some(&id),
        &mut HashSet::new(),
    )
    .await?;
    sqlx::query(
        "UPDATE workflows SET name = ?, description = ?, variables = ?, stages = ?, lanes = ?, updated_at = ? WHERE id = ?",
    )
    .bind(body.name.trim())
    .bind(body.description.clone().unwrap_or_default())
    .bind(serde_json::to_string(&variables).unwrap_or_else(|_| "[]".into()))
    .bind(serde_json::to_string(&body.stages).unwrap_or_else(|_| "[]".into()))
    .bind(serde_json::to_string(&lanes).unwrap_or_else(|_| "[]".into()))
    .bind(crate::now())
    .bind(&id)
    .execute(&state.db)
    .await?;
    Ok(HttpResponse::Ok().json(load(&state, &id).await?))
}

async fn delete(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let wf = load(&state, &id).await?;
    require(&state.db, &wf.workspace_id, &user.id, "admin").await?;
    let siblings =
        sqlx::query_as::<_, Workflow>("SELECT * FROM workflows WHERE workspace_id = ? AND id != ?")
            .bind(&wf.workspace_id)
            .bind(&id)
            .fetch_all(&state.db)
            .await?;
    for sibling in siblings {
        let stages = workflow::parse_stages(&sibling)?;
        if references_workflow(&state, &stages, &id, &mut HashSet::new()).await? {
            return Err(ApiError::bad_request(format!(
                "工作流「{}」正在被「{}」引用，请先移除子工作流节点",
                wf.name, sibling.name
            )));
        }
    }
    sqlx::query("DELETE FROM workflows WHERE id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(HttpResponse::Ok().json(json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunReq {
    title: Option<String>,
    content: Option<String>,
    project_id: Option<String>,
    type_id: Option<String>,
    priority: Option<i64>,
    tags: Option<Vec<String>>,
    variables: Option<serde_json::Value>,
    use_worktree: Option<bool>,
}

/// 一句话发起：直接生成 ready 任务，调度器认领后由 DAG 引擎派发入口节点。
async fn run(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<RunReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let wf = load(&state, &id).await?;
    require(&state.db, &wf.workspace_id, &user.id, "member").await?;
    let stages: Vec<StageSpec> = workflow::parse_stages(&wf)?;
    let lanes = workflow::parse_lanes(&wf)?;
    if stages.is_empty() {
        return Err(ApiError::bad_request("工作流没有节点"));
    }
    workflow::validate_lanes(&lanes, &stages).map_err(ApiError::bad_request)?;
    let mut seen = HashSet::new();
    seen.insert(wf.id.clone());
    let instance_stages = snapshot_stages(&state, &wf.workspace_id, &stages, &mut seen).await?;
    let board_id: String = sqlx::query_scalar("SELECT id FROM boards WHERE workspace_id = ?")
        .bind(&wf.workspace_id)
        .fetch_one(&state.db)
        .await?;
    let lane: Option<Lane> = sqlx::query_as(
        "SELECT * FROM lanes WHERE board_id = ? AND kind = 'ready' ORDER BY position LIMIT 1",
    )
    .bind(&board_id)
    .fetch_optional(&state.db)
    .await?;
    let provided = match body.variables.as_ref() {
        None => serde_json::Map::new(),
        Some(serde_json::Value::Object(map)) => map.clone(),
        Some(_) => return Err(ApiError::bad_request("工作流变量必须是对象")),
    };
    let mut variable_specs = workflow::parse_variables(&wf)?;
    collect_snapshot_variables(&instance_stages, &mut variable_specs);
    workflow::validate_variables(&variable_specs).map_err(ApiError::bad_request)?;
    let workflow_keys: HashSet<&str> = variable_specs
        .iter()
        .map(|variable| variable.key.as_str())
        .collect();
    let mut allowed_keys: HashSet<String> =
        workflow_keys.iter().map(|key| (*key).to_string()).collect();
    let workflow_provided: serde_json::Map<String, serde_json::Value> = provided
        .iter()
        .filter(|(key, _)| workflow_keys.contains(key.as_str()))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let inputs = workflow::resolve_inputs(
        &variable_specs,
        Some(&serde_json::Value::Object(workflow_provided)),
    )?;

    let (mut render_vars, type_defaults, type_title, type_content) = match &body.type_id {
        Some(type_id) => {
            let task_type = task_types::load(&state, type_id).await?;
            if task_type.workspace_id != wf.workspace_id {
                return Err(ApiError::bad_request("任务类型不属于当前工作区"));
            }
            let type_variables = task_types::parse_variables_schema(&task_type)?;
            let type_keys: HashSet<&str> = type_variables
                .iter()
                .map(|variable| variable.name.as_str())
                .collect();
            allowed_keys.extend(type_keys.iter().map(|key| (*key).to_string()));
            let type_provided: serde_json::Map<String, serde_json::Value> = provided
                .iter()
                .filter(|(key, _)| type_keys.contains(key.as_str()))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect();
            let resolved = task_types::resolve_variables(
                &type_variables,
                Some(&serde_json::Value::Object(type_provided)),
            )?;
            let defaults = task_types::parse_defaults(&task_type)?;
            let (title, content) = task_types::render_task_type(&task_type, &resolved)?;
            (resolved, defaults, Some(title), Some(content))
        }
        None => (
            serde_json::Map::new(),
            task_types::TaskTypeDefaults::default(),
            None,
            None,
        ),
    };
    for key in provided.keys() {
        if !allowed_keys.contains(key) {
            return Err(ApiError::bad_request(format!(
                "未知的工作流/任务模板变量：{key}"
            )));
        }
    }
    render_vars.extend(inputs.clone());

    let project_id = body
        .project_id
        .clone()
        .or(type_defaults.project_id)
        .or_else(|| stages[0].project_id.clone());
    if let Some(pid) = &project_id {
        let n: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM projects WHERE id = ? AND workspace_id = ?")
                .bind(pid)
                .bind(&wf.workspace_id)
                .fetch_one(&state.db)
                .await?;
        if n == 0 {
            return Err(ApiError::bad_request("主项目不属于该工作区"));
        }
    }
    let snapshot = workflow::WorkflowSnapshot {
        name: wf.name.clone(),
        description: wf.description.clone(),
        variables: variable_specs,
        lanes,
        stages: instance_stages,
    };
    let snapshot_json = serde_json::to_string(&snapshot).unwrap_or_else(|_| "{}".into());
    let title_source = body
        .title
        .clone()
        .filter(|title| !title.trim().is_empty())
        .or(type_title)
        .ok_or_else(|| ApiError::bad_request("标题不能为空"))?;
    let title = workflow::render_template(title_source.trim(), &render_vars);
    if title.trim().is_empty() {
        return Err(ApiError::bad_request("标题不能为空"));
    }
    let content_source = body.content.clone().or(type_content).unwrap_or_default();
    let content = workflow::render_template(&content_source, &render_vars);
    let mut tags = Vec::new();
    for tag in type_defaults.tags.iter().chain(body.tags.iter().flatten()) {
        let tag = workflow::render_template(tag, &render_vars);
        if !tag.trim().is_empty() && !tags.contains(&tag) {
            tags.push(tag);
        }
    }
    let priority = body.priority.or(type_defaults.priority).unwrap_or(0);
    crate::server::api::tasks::validate_task_refs(
        &state,
        &wf.workspace_id,
        &board_id,
        body.type_id.as_deref(),
        project_id.as_deref(),
        None,
        lane.as_ref().map(|lane| lane.id.as_str()),
    )
    .await?;
    let task_id = crate::new_id();
    sqlx::query(
        "INSERT INTO tasks (id, board_id, workspace_id, type_id, project_id, workflow_id, workflow_inputs, workflow_snapshot, title, content, status, lane_id, priority, tags, use_worktree, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,'ready',?,?,?,?,?)",
    )
    .bind(&task_id).bind(&board_id).bind(&wf.workspace_id).bind(&body.type_id)
    .bind(&project_id).bind(&wf.id)
    .bind(serde_json::to_string(&inputs).unwrap_or_else(|_| "{}".into()))
    .bind(snapshot_json)
    .bind(title).bind(content)
    .bind(lane.map(|l| l.id)).bind(priority)
    .bind(serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into()))
    .bind(body.use_worktree.unwrap_or(true)).bind(&user.id)
    .execute(&state.db).await?;
    let task = crate::server::domain::load_task(&state, &task_id).await?;
    events::append(
        &state.db,
        &state.broadcast,
        &task_id,
        "task.created",
        &format!("user:{}", user.id),
        None,
        json!({ "task": task }),
    )
    .await?;
    events::append(
        &state.db,
        &state.broadcast,
        &task_id,
        "workflow.started",
        &format!("user:{}", user.id),
        None,
        json!({
            "workflowId": wf.id,
            "workflowName": wf.name,
            "stages": stages.len(),
            "variableKeys": render_vars.keys().cloned().collect::<Vec<_>>()
        }),
    )
    .await?;
    Ok(HttpResponse::Ok().json(task))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/workspaces/{id}/workflows", web::get().to(list))
        .route("/workspaces/{id}/workflows", web::post().to(create))
        .route("/workflows/{id}", web::get().to(get))
        .route("/workflows/{id}", web::patch().to(patch))
        .route("/workflows/{id}", web::delete().to(delete))
        .route("/workflows/{id}/run", web::post().to(run));
}
