//! 任务类型模板：变量与默认值校验、安全渲染、实例化与从任务另存为类型。
use crate::server::SharedState;
use crate::server::api::tasks::{NewTask, create_task, validate_task_refs};
use crate::server::auth::{AuthUser, require};
use crate::server::error::{ApiError, ApiResult};
use crate::server::models::{Lane, TaskType};
use actix_web::{HttpResponse, web};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskTypeVariable {
    pub name: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub default: Option<Value>,
    #[serde(default)]
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskTypeDefaults {
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub priority: Option<i64>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub assignee_agent_id: Option<String>,
    #[serde(default)]
    pub lane_id: Option<String>,
}

pub(crate) async fn load(state: &SharedState, id: &str) -> ApiResult<TaskType> {
    Ok(
        sqlx::query_as::<_, TaskType>("SELECT * FROM task_types WHERE id = ?")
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
    let rows = sqlx::query_as::<_, TaskType>(
        "SELECT * FROM task_types WHERE workspace_id = ? ORDER BY name",
    )
    .bind(&ws_id)
    .fetch_all(&state.db)
    .await?;
    Ok(HttpResponse::Ok().json(rows))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TypeReq {
    name: String,
    icon: Option<String>,
    title_template: Option<String>,
    content_template: Option<String>,
    variables_schema: Option<Vec<TaskTypeVariable>>,
    defaults: Option<TaskTypeDefaults>,
}

pub fn parse_variables_schema(t: &TaskType) -> ApiResult<Vec<TaskTypeVariable>> {
    let mut variables: Vec<TaskTypeVariable> = serde_json::from_str(&t.variables_schema)
        .map_err(|e| ApiError::bad_request(format!("任务类型变量定义损坏：{e}")))?;
    // 兼容旧数据与手工配置：模板引用了变量但变量定义为空时，从占位符推导输入项。
    if variables.is_empty() {
        let mut seen = HashSet::new();
        for template in [&t.title_template, &t.content_template] {
            let mut rest = template.as_str();
            while let Some(start) = rest.find("{{") {
                let after = &rest[start + 2..];
                let Some(end) = after.find("}}") else { break };
                let name = &after[..end];
                if crate::server::workflow::valid_variable_key(name)
                    && seen.insert(name.to_string())
                {
                    variables.push(TaskTypeVariable {
                        name: name.to_string(),
                        label: Some(if name == "title" {
                            "标题".into()
                        } else {
                            name.to_string()
                        }),
                        description: None,
                        required: true,
                        default: None,
                        options: vec![],
                    });
                }
                rest = &after[end + 2..];
            }
        }
    }
    Ok(variables)
}

pub fn parse_defaults(t: &TaskType) -> ApiResult<TaskTypeDefaults> {
    serde_json::from_str(&t.defaults)
        .map_err(|e| ApiError::bad_request(format!("任务类型默认属性损坏：{e}")))
}

fn value_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

pub fn validate_variables(variables: &[TaskTypeVariable]) -> Result<(), String> {
    let mut names = HashSet::new();
    for variable in variables {
        if !crate::server::workflow::valid_variable_key(variable.name.trim()) {
            return Err(format!("变量 key 非法：{}", variable.name));
        }
        if !names.insert(variable.name.trim()) {
            return Err(format!("变量 key 重复：{}", variable.name));
        }
        if !variable.options.is_empty() {
            let mut options = HashSet::new();
            for option in &variable.options {
                if option.trim().is_empty() {
                    return Err(format!("变量「{}」包含空选项", variable.name));
                }
                if !options.insert(option.trim()) {
                    return Err(format!("变量「{}」包含重复选项", variable.name));
                }
            }
            if let Some(default) = &variable.default {
                let default = value_text(default);
                if !default.trim().is_empty()
                    && !variable
                        .options
                        .iter()
                        .any(|option| option.trim() == default)
                {
                    return Err(format!("变量「{}」的默认值不在选项内", variable.name));
                }
            }
        }
    }
    Ok(())
}

fn normalize_defaults(mut defaults: TaskTypeDefaults) -> TaskTypeDefaults {
    defaults.project_id = defaults.project_id.filter(|value| !value.trim().is_empty());
    defaults.assignee_agent_id = defaults
        .assignee_agent_id
        .filter(|value| !value.trim().is_empty());
    defaults.lane_id = defaults.lane_id.filter(|value| !value.trim().is_empty());
    let mut seen = HashSet::new();
    defaults.tags = defaults
        .tags
        .into_iter()
        .map(|tag| tag.trim().to_string())
        .filter(|tag| !tag.is_empty() && seen.insert(tag.clone()))
        .collect();
    defaults
}

fn validate_defaults(defaults: &TaskTypeDefaults) -> Result<(), String> {
    if let Some(priority) = defaults.priority
        && !(0..=3).contains(&priority)
    {
        return Err("默认优先级必须在 0-3 之间".into());
    }
    Ok(())
}

async fn validate_defaults_refs(
    state: &SharedState,
    workspace_id: &str,
    defaults: &TaskTypeDefaults,
) -> ApiResult<()> {
    let board = crate::server::api::boards::board_of_workspace(state, workspace_id).await?;
    validate_task_refs(
        state,
        workspace_id,
        &board.id,
        None,
        defaults.project_id.as_deref(),
        defaults.assignee_agent_id.as_deref(),
        defaults.lane_id.as_deref(),
    )
    .await?;
    if let Some(lane_id) = &defaults.lane_id {
        let lane = sqlx::query_as::<_, Lane>("SELECT * FROM lanes WHERE id = ?")
            .bind(lane_id)
            .fetch_one(&state.db)
            .await?;
        if !matches!(lane.kind.as_str(), "planning" | "ready") {
            return Err(ApiError::bad_request("任务模板只能设置规划或待办泳道"));
        }
    }
    Ok(())
}

async fn validate_type(
    state: &SharedState,
    workspace_id: &str,
    name: &str,
    variables: &[TaskTypeVariable],
    defaults: &TaskTypeDefaults,
) -> ApiResult<()> {
    if name.trim().is_empty() {
        return Err(ApiError::bad_request("任务类型名称不能为空"));
    }
    validate_variables(variables).map_err(ApiError::bad_request)?;
    validate_defaults(defaults).map_err(ApiError::bad_request)?;
    validate_defaults_refs(state, workspace_id, defaults).await
}

async fn create(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<TypeReq>,
) -> ApiResult<HttpResponse> {
    let ws_id = path.into_inner();
    require(&state.db, &ws_id, &user.id, "admin").await?;
    let variables = body.variables_schema.clone().unwrap_or_default();
    let defaults = normalize_defaults(body.defaults.clone().unwrap_or_default());
    validate_type(&state, &ws_id, &body.name, &variables, &defaults).await?;
    let id = crate::new_id();
    sqlx::query("INSERT INTO task_types (id, workspace_id, name, icon, title_template, content_template, variables_schema, defaults) VALUES (?,?,?,?,?,?,?,?)")
        .bind(&id).bind(&ws_id).bind(body.name.trim())
        .bind(body.icon.clone().filter(|icon| !icon.trim().is_empty()).unwrap_or_else(|| "📋".into()))
        .bind(body.title_template.clone().unwrap_or_else(|| "{{title}}".into()))
        .bind(body.content_template.clone().unwrap_or_default())
        .bind(serde_json::to_string(&variables).unwrap_or_else(|_| "[]".into()))
        .bind(serde_json::to_string(&defaults).unwrap_or_else(|_| "{}".into()))
        .execute(&state.db).await?;
    Ok(HttpResponse::Ok().json(load(&state, &id).await?))
}

async fn patch(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<TypeReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let current = load(&state, &id).await?;
    require(&state.db, &current.workspace_id, &user.id, "admin").await?;
    let variables = match &body.variables_schema {
        Some(variables) => variables.clone(),
        None => parse_variables_schema(&current)?,
    };
    let defaults = normalize_defaults(match &body.defaults {
        Some(defaults) => defaults.clone(),
        None => parse_defaults(&current)?,
    });
    validate_type(
        &state,
        &current.workspace_id,
        &body.name,
        &variables,
        &defaults,
    )
    .await?;
    sqlx::query("UPDATE task_types SET name=?, icon=?, title_template=?, content_template=?, variables_schema=?, defaults=? WHERE id=?")
        .bind(body.name.trim())
        .bind(body.icon.clone().or(Some(current.icon)).filter(|icon| !icon.trim().is_empty()).unwrap_or_else(|| "📋".into()))
        .bind(body.title_template.clone().unwrap_or(current.title_template))
        .bind(body.content_template.clone().unwrap_or(current.content_template))
        .bind(serde_json::to_string(&variables).unwrap_or_else(|_| "[]".into()))
        .bind(serde_json::to_string(&defaults).unwrap_or_else(|_| "{}".into()))
        .bind(&id).execute(&state.db).await?;
    Ok(HttpResponse::Ok().json(load(&state, &id).await?))
}

async fn delete(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let current = load(&state, &id).await?;
    require(&state.db, &current.workspace_id, &user.id, "admin").await?;
    sqlx::query("DELETE FROM task_types WHERE id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(HttpResponse::Ok().json(json!({ "ok": true })))
}

/// 合并默认值并校验必填、选项与未知变量。
pub fn resolve_variables(
    variables: &[TaskTypeVariable],
    provided: Option<&Value>,
) -> ApiResult<serde_json::Map<String, Value>> {
    let provided = match provided {
        None => serde_json::Map::new(),
        Some(Value::Object(map)) => map.clone(),
        Some(_) => return Err(ApiError::bad_request("任务模板变量必须是对象")),
    };
    let known: HashSet<&str> = variables
        .iter()
        .map(|variable| variable.name.as_str())
        .collect();
    for key in provided.keys() {
        if !known.contains(key.as_str()) {
            return Err(ApiError::bad_request(format!("未知的任务模板变量：{key}")));
        }
    }
    let mut resolved = serde_json::Map::new();
    for variable in variables {
        let raw = provided.get(&variable.name).or(variable.default.as_ref());
        let value = raw.map(value_text).unwrap_or_default();
        if variable.required && value.trim().is_empty() {
            return Err(ApiError::bad_request(format!(
                "请填写任务模板变量「{}」",
                variable.label.as_deref().unwrap_or(&variable.name)
            )));
        }
        if !variable.options.is_empty()
            && !value.is_empty()
            && !variable.options.iter().any(|option| option.trim() == value)
        {
            return Err(ApiError::bad_request(format!(
                "任务模板变量「{}」的值不在选项内",
                variable.label.as_deref().unwrap_or(&variable.name)
            )));
        }
        if !value.is_empty() {
            resolved.insert(variable.name.clone(), Value::String(value));
        }
    }
    Ok(resolved)
}

pub fn render_task_type(
    task_type: &TaskType,
    variables: &serde_json::Map<String, Value>,
) -> ApiResult<(String, String)> {
    Ok((
        crate::server::workflow::render_template(&task_type.title_template, variables),
        crate::server::workflow::render_template(&task_type.content_template, variables),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstantiateReq {
    variables: Option<Value>,
    project_id: Option<String>,
    priority: Option<i64>,
    tags: Option<Vec<String>>,
    assignee_agent_id: Option<String>,
    lane_id: Option<String>,
    use_worktree: Option<bool>,
}

/// 模板实例化：填变量 → 一键建卡（FR-04）。
async fn instantiate(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<InstantiateReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task_type = load(&state, &id).await?;
    require(&state.db, &task_type.workspace_id, &user.id, "member").await?;
    let variables = parse_variables_schema(&task_type)?;
    let resolved = resolve_variables(&variables, body.variables.as_ref())?;
    let defaults = normalize_defaults(parse_defaults(&task_type)?);
    let (title, content) = render_task_type(&task_type, &resolved)?;
    if title.trim().is_empty() {
        return Err(ApiError::bad_request("标题不能为空"));
    }
    let board =
        crate::server::api::boards::board_of_workspace(&state, &task_type.workspace_id).await?;
    let task = create_task(
        &state,
        NewTask {
            board_id: board.id,
            workspace_id: task_type.workspace_id.clone(),
            type_id: Some(task_type.id.clone()),
            project_id: body.project_id.clone().or(defaults.project_id),
            title,
            content,
            priority: body.priority.or(defaults.priority).unwrap_or(0),
            tags: body.tags.clone().unwrap_or(defaults.tags),
            assignee_agent_id: body
                .assignee_agent_id
                .clone()
                .or(defaults.assignee_agent_id),
            lane_id: body.lane_id.clone().or(defaults.lane_id),
            use_worktree: body.use_worktree.unwrap_or(true),
            created_by: Some(user.id.clone()),
        },
    )
    .await?;
    Ok(HttpResponse::Ok().json(task))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveAsTypeReq {
    name: Option<String>,
}

/// 从现有任务另存为任务类型，保留内容与常用默认属性。
async fn save_as_type(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<SaveAsTypeReq>,
) -> ApiResult<HttpResponse> {
    let task_id = path.into_inner();
    let task = crate::server::domain::load_task(&state, &task_id).await?;
    require(&state.db, &task.workspace_id, &user.id, "admin").await?;
    let tags: Vec<String> = serde_json::from_str(&task.tags).unwrap_or_default();
    let lane_id = match &task.lane_id {
        Some(lane_id) => {
            let kind: Option<String> = sqlx::query_scalar("SELECT kind FROM lanes WHERE id = ?")
                .bind(lane_id)
                .fetch_optional(&state.db)
                .await?;
            if matches!(kind.as_deref(), Some("planning" | "ready")) {
                Some(lane_id.clone())
            } else {
                None
            }
        }
        None => None,
    };
    let defaults = normalize_defaults(TaskTypeDefaults {
        project_id: task.project_id.clone(),
        priority: Some(task.priority),
        tags,
        assignee_agent_id: task.assignee_agent_id.clone(),
        lane_id,
    });
    let name = body
        .name
        .clone()
        .unwrap_or_else(|| format!("{} 模板", task.title));
    validate_type(&state, &task.workspace_id, &name, &[], &defaults).await?;
    let id = crate::new_id();
    sqlx::query("INSERT INTO task_types (id, workspace_id, name, icon, title_template, content_template, variables_schema, defaults) VALUES (?,?,?,?,?,?,?,?)")
        .bind(&id).bind(&task.workspace_id).bind(name.trim()).bind("📋")
        .bind(task.title).bind(task.content).bind("[]")
        .bind(serde_json::to_string(&defaults).unwrap_or_else(|_| "{}".into()))
        .execute(&state.db).await?;
    Ok(HttpResponse::Ok().json(load(&state, &id).await?))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/workspaces/{id}/task-types", web::get().to(list))
        .route("/workspaces/{id}/task-types", web::post().to(create))
        .route("/task-types/{id}", web::patch().to(patch))
        .route("/task-types/{id}", web::delete().to(delete))
        .route("/task-types/{id}/instantiate", web::post().to(instantiate))
        .route("/tasks/{id}/save-as-type", web::post().to(save_as_type));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task_type() -> TaskType {
        TaskType {
            id: "type-1".into(),
            workspace_id: "ws-1".into(),
            name: "测试模板".into(),
            icon: "📋".into(),
            title_template: "{{title}}".into(),
            content_template: "{{content}}".into(),
            variables_schema: "[]".into(),
            defaults: "{}".into(),
        }
    }

    #[test]
    fn empty_schema_infers_unique_template_variables() {
        let task_type = task_type();
        let variables = parse_variables_schema(&task_type).unwrap();
        assert_eq!(
            variables
                .iter()
                .map(|variable| variable.name.as_str())
                .collect::<Vec<_>>(),
            ["title", "content"]
        );
        assert!(variables.iter().all(|variable| variable.required));

        let explicit = TaskType {
            variables_schema: serde_json::to_string(&[TaskTypeVariable {
                name: "content".into(),
                label: Some("内容".into()),
                description: None,
                required: false,
                default: Some(json!("默认内容")),
                options: vec![],
            }])
            .unwrap(),
            ..task_type
        };
        let variables = parse_variables_schema(&explicit).unwrap();
        assert_eq!(variables.len(), 1, "显式定义不应被模板推导覆盖");
        assert!(!variables[0].required);
    }

    #[test]
    fn render_does_not_expand_variable_values_twice() {
        let task_type = task_type();
        let variables = serde_json::from_value(json!({
            "title": "{{content}}",
            "content": "最终内容"
        }))
        .unwrap();
        let (title, content) = render_task_type(&task_type, &variables).unwrap();
        assert_eq!(title, "{{content}}");
        assert_eq!(content, "最终内容");
    }

    #[test]
    fn resolve_variables_checks_required_options_and_unknown_keys() {
        let variables = vec![TaskTypeVariable {
            name: "title".into(),
            label: Some("标题".into()),
            description: None,
            required: true,
            default: None,
            options: vec![],
        }];
        assert!(resolve_variables(&variables, None).is_err());
        assert!(resolve_variables(&variables, Some(&json!({ "unknown": "x" }))).is_err());
        let resolved = resolve_variables(&variables, Some(&json!({ "title": "任务" }))).unwrap();
        assert_eq!(resolved["title"], "任务");

        let options = vec![TaskTypeVariable {
            name: "level".into(),
            label: Some("级别".into()),
            description: None,
            required: false,
            default: Some(json!("p1")),
            options: vec!["p1".into(), "p2".into()],
        }];
        assert!(resolve_variables(&options, Some(&json!({ "level": "p9" }))).is_err());
        let resolved = resolve_variables(&options, None).unwrap();
        assert_eq!(resolved["level"], "p1");
    }
}
