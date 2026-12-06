use crate::server::SharedState;
use crate::server::auth::{AuthUser, require};
use crate::server::domain::{self, MoveOpts};
use crate::server::error::{ApiError, ApiResult};
use crate::server::events;
use crate::server::models::{Delivery, Lane, Run, Task};
use actix_web::{HttpResponse, web};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

pub struct NewTask {
    pub board_id: String,
    pub workspace_id: String,
    pub type_id: Option<String>,
    pub project_id: Option<String>,
    pub title: String,
    pub content: String,
    pub priority: i64,
    pub tags: Vec<String>,
    pub assignee_agent_id: Option<String>,
    pub lane_id: Option<String>,
    pub use_worktree: bool,
    pub created_by: Option<String>,
}

/// 校验任务引用仍属于同一工作区/看板，避免跨工作区串用项目、智能体或泳道。
pub async fn validate_task_refs(
    state: &SharedState,
    workspace_id: &str,
    board_id: &str,
    type_id: Option<&str>,
    project_id: Option<&str>,
    assignee_agent_id: Option<&str>,
    lane_id: Option<&str>,
) -> ApiResult<()> {
    let board_ws: Option<String> =
        sqlx::query_scalar("SELECT workspace_id FROM boards WHERE id = ?")
            .bind(board_id)
            .fetch_optional(&state.db)
            .await?;
    if board_ws.as_deref() != Some(workspace_id) {
        return Err(ApiError::bad_request("看板不属于当前工作区"));
    }
    if let Some(id) = type_id {
        let ws: Option<String> =
            sqlx::query_scalar("SELECT workspace_id FROM task_types WHERE id = ?")
                .bind(id)
                .fetch_optional(&state.db)
                .await?;
        if ws.as_deref() != Some(workspace_id) {
            return Err(ApiError::bad_request("任务类型不属于当前工作区"));
        }
    }
    if let Some(id) = project_id {
        let ws: Option<String> =
            sqlx::query_scalar("SELECT workspace_id FROM projects WHERE id = ?")
                .bind(id)
                .fetch_optional(&state.db)
                .await?;
        if ws.as_deref() != Some(workspace_id) {
            return Err(ApiError::bad_request("项目不属于当前工作区"));
        }
    }
    if let Some(id) = assignee_agent_id {
        let ws: Option<String> = sqlx::query_scalar("SELECT workspace_id FROM agents WHERE id = ?")
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
        if ws.as_deref() != Some(workspace_id) {
            return Err(ApiError::bad_request("智能体不属于当前工作区"));
        }
    }
    if let Some(id) = lane_id {
        let lane_board: Option<String> =
            sqlx::query_scalar("SELECT board_id FROM lanes WHERE id = ?")
                .bind(id)
                .fetch_optional(&state.db)
                .await?;
        if lane_board.as_deref() != Some(board_id) {
            return Err(ApiError::bad_request("泳道不属于当前任务看板"));
        }
    }
    Ok(())
}

pub async fn create_task(state: &SharedState, n: NewTask) -> ApiResult<Task> {
    validate_task_refs(
        state,
        &n.workspace_id,
        &n.board_id,
        n.type_id.as_deref(),
        n.project_id.as_deref(),
        n.assignee_agent_id.as_deref(),
        n.lane_id.as_deref(),
    )
    .await?;
    let lane: Option<Lane> = match &n.lane_id {
        Some(lane_id) => sqlx::query_as::<_, Lane>("SELECT * FROM lanes WHERE id = ?")
            .bind(lane_id)
            .fetch_optional(&state.db)
            .await?,
        None => sqlx::query_as::<_, Lane>(
            "SELECT * FROM lanes WHERE board_id = ? AND kind = 'planning' ORDER BY position LIMIT 1",
        )
        .bind(&n.board_id)
        .fetch_optional(&state.db)
        .await?,
    };
    let status = match lane.as_ref().map(|lane| lane.kind.as_str()) {
        Some("ready") => "ready",
        Some("planning") | None => "planning",
        Some(_) => return Err(ApiError::bad_request("新建任务只能进入规划或待办泳道")),
    };
    let id = crate::new_id();
    let branch = format!("fux/task-{}", &id[..8]);
    sqlx::query(
        "INSERT INTO tasks (id, board_id, workspace_id, type_id, project_id, title, content, status, lane_id, priority, tags, assignee_agent_id, branch, use_worktree, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(&id).bind(&n.board_id).bind(&n.workspace_id).bind(&n.type_id).bind(&n.project_id)
    .bind(&n.title).bind(&n.content).bind(status)
    .bind(lane.map(|l| l.id)).bind(n.priority)
    .bind(serde_json::to_string(&n.tags).unwrap_or_else(|_| "[]".into()))
    .bind(&n.assignee_agent_id).bind(&branch).bind(n.use_worktree).bind(&n.created_by)
    .execute(&state.db).await?;
    let task = domain::load_task(state, &id).await?;
    events::append(
        &state.db,
        &state.broadcast,
        &id,
        "task.created",
        &n.created_by
            .clone()
            .map(|u| format!("user:{u}"))
            .unwrap_or_else(|| "system".into()),
        None,
        json!({ "task": task }),
    )
    .await?;
    Ok(task)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListQuery {
    board_id: String,
    status: Option<String>,
    project_id: Option<String>,
    workflow_id: Option<String>,
    q: Option<String>,
}

async fn list(
    state: SharedState,
    user: AuthUser,
    query: web::Query<ListQuery>,
) -> ApiResult<HttpResponse> {
    let board = crate::server::api::boards::load_board(&state, &query.board_id).await?;
    require(&state.db, &board.workspace_id, &user.id, "member").await?;
    let mut sql = String::from("SELECT * FROM tasks WHERE board_id = ?");
    if query.status.is_some() {
        sql.push_str(" AND status = ?");
    }
    if query.project_id.is_some() {
        sql.push_str(" AND project_id = ?");
    }
    if query.workflow_id.is_some() {
        sql.push_str(" AND workflow_id = ?");
    }
    if query.q.is_some() {
        sql.push_str(" AND title LIKE ?");
    }
    sql.push_str(" ORDER BY priority DESC, created_at ASC");
    let mut q = sqlx::query_as::<_, Task>(&sql).bind(&query.board_id);
    if let Some(s) = &query.status {
        q = q.bind(s);
    }
    if let Some(p) = &query.project_id {
        q = q.bind(p);
    }
    if let Some(w) = &query.workflow_id {
        q = q.bind(w);
    }
    if let Some(s) = &query.q {
        q = q.bind(format!("%{s}%"));
    }
    let mut rows = q.fetch_all(&state.db).await?;
    // 已归档泳道只显示近 7 天（数据永久保留）
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(7))
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    rows.retain(|t| t.status != "archived" || t.updated_at >= cutoff);

    // 固定 4 次批量查询填充派生字段，避免随任务数量线性增长。
    let comment_counts: HashMap<String, i64> = sqlx::query_as::<_, (String, i64)>(
        "SELECT e.task_id, COUNT(*) FROM task_events e JOIN tasks t ON t.id = e.task_id \
         WHERE t.board_id = ? AND e.kind = 'comment.added' GROUP BY e.task_id",
    )
    .bind(&board.id)
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();
    let run_rows = sqlx::query_as::<_, (String, String, i64, i64)>(
        "SELECT r.task_id, r.status, COUNT(*) OVER (PARTITION BY r.task_id), \
         ROW_NUMBER() OVER (PARTITION BY r.task_id ORDER BY r.started_at DESC, r.rowid DESC) \
         FROM runs r JOIN tasks t ON t.id = r.task_id WHERE t.board_id = ?",
    )
    .bind(&board.id)
    .fetch_all(&state.db)
    .await?;
    let mut run_summaries = HashMap::new();
    for (task_id, status, count, rn) in run_rows {
        if rn == 1 {
            run_summaries.insert(task_id, (status, count));
        }
    }
    let stage_done: HashMap<String, i64> = sqlx::query_as::<_, (String, i64)>(
        "SELECT task_id, COUNT(*) FROM (\
           SELECT r.task_id, r.stage_key, r.status, \
             ROW_NUMBER() OVER (PARTITION BY r.task_id, r.stage_key ORDER BY r.started_at DESC, r.rowid DESC) AS rn \
           FROM runs r JOIN tasks t ON t.id = r.task_id \
           WHERE t.board_id = ? AND r.stage_key IS NOT NULL\
         ) WHERE rn = 1 AND status IN ('finished','skipped') GROUP BY task_id",
    )
    .bind(&board.id)
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();
    let workflow_rows = sqlx::query_as::<_, crate::server::models::Workflow>(
        "SELECT * FROM workflows WHERE workspace_id = ?",
    )
    .bind(&board.workspace_id)
    .fetch_all(&state.db)
    .await?;
    let workflow_map: HashMap<String, (String, i64)> = workflow_rows
        .into_iter()
        .filter_map(|wf| {
            let stages = crate::server::workflow::parse_stages(&wf).ok()?;
            Some((wf.id, (wf.name, stages.len() as i64)))
        })
        .collect();

    for t in rows.iter_mut() {
        t.comment_count = Some(comment_counts.get(&t.id).copied().unwrap_or(0));
        if let Some((status, count)) = run_summaries.get(&t.id) {
            t.last_run_status = Some(status.clone());
            t.run_count = Some(*count);
        } else {
            t.run_count = Some(0);
        }
        if let Some(snapshot) = crate::server::workflow::snapshot_of(t).ok().flatten() {
            t.workflow_name = Some(snapshot.name);
            t.stage_total = Some(snapshot.stages.len() as i64);
            t.stage_done = Some(stage_done.get(&t.id).copied().unwrap_or(0));
        } else if let Some(wid) = &t.workflow_id
            && let Some((name, total)) = workflow_map.get(wid)
        {
            t.workflow_name = Some(name.clone());
            t.stage_total = Some(*total);
            t.stage_done = Some(stage_done.get(&t.id).copied().unwrap_or(0));
        }
    }
    Ok(HttpResponse::Ok().json(rows))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateReq {
    board_id: String,
    title: String,
    content: Option<String>,
    type_id: Option<String>,
    project_id: Option<String>,
    priority: Option<i64>,
    tags: Option<Vec<String>>,
    assignee_agent_id: Option<String>,
    lane_id: Option<String>,
    use_worktree: Option<bool>,
}

async fn create(
    state: SharedState,
    user: AuthUser,
    body: web::Json<CreateReq>,
) -> ApiResult<HttpResponse> {
    let board = crate::server::api::boards::load_board(&state, &body.board_id).await?;
    require(&state.db, &board.workspace_id, &user.id, "member").await?;
    if body.title.trim().is_empty() {
        return Err(ApiError::bad_request("标题不能为空"));
    }
    let task = create_task(
        &state,
        NewTask {
            board_id: board.id.clone(),
            workspace_id: board.workspace_id.clone(),
            type_id: body.type_id.clone(),
            project_id: body.project_id.clone(),
            title: body.title.trim().to_string(),
            content: body.content.clone().unwrap_or_default(),
            priority: body.priority.unwrap_or(0),
            tags: body.tags.clone().unwrap_or_default(),
            assignee_agent_id: body.assignee_agent_id.clone(),
            lane_id: body.lane_id.clone(),
            use_worktree: body.use_worktree.unwrap_or(true),
            created_by: Some(user.id.clone()),
        },
    )
    .await?;
    Ok(HttpResponse::Ok().json(task))
}

async fn get(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    let runs =
        sqlx::query_as::<_, Run>("SELECT * FROM runs WHERE task_id = ? ORDER BY started_at ASC")
            .bind(&id)
            .fetch_all(&state.db)
            .await?;
    let project = match &task.project_id {
        Some(pid) => crate::server::api::projects::load_project(&state, pid)
            .await
            .ok(),
        None => None,
    };
    let workflow = crate::server::workflow::stages_of(&state, &task)
        .await?
        .map(|(workflow, _)| workflow);
    let deliveries = sqlx::query_as::<_, crate::server::models::Delivery>(
        "SELECT * FROM deliveries WHERE task_id = ? ORDER BY created_at",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    Ok(HttpResponse::Ok().json(json!({ "task": task, "runs": runs, "project": project, "workflow": workflow, "deliveries": deliveries })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchReq {
    title: Option<String>,
    content: Option<String>,
    priority: Option<i64>,
    tags: Option<Vec<String>>,
    project_id: Option<String>,
    assignee_agent_id: Option<String>,
    lane_id: Option<String>,
}

async fn patch(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<PatchReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    if ["archived", "cancelled"].contains(&task.status.as_str()) {
        return Err(ApiError::conflict("已归档/已取消任务不可编辑"));
    }
    validate_task_refs(
        &state,
        &task.workspace_id,
        &task.board_id,
        None,
        body.project_id.as_deref(),
        body.assignee_agent_id.as_deref(),
        body.lane_id.as_deref(),
    )
    .await?;
    if let Some(lane_id) = &body.lane_id {
        let lane = sqlx::query_as::<_, Lane>("SELECT * FROM lanes WHERE id = ?")
            .bind(lane_id)
            .fetch_one(&state.db)
            .await?;
        let want = domain::lane_kind(&task.status).unwrap_or("work");
        if lane.kind != want {
            return Err(ApiError::forbidden("跨状态移动请使用状态转移"));
        }
        sqlx::query("UPDATE tasks SET lane_id = ? WHERE id = ?")
            .bind(lane_id)
            .bind(&id)
            .execute(&state.db)
            .await?;
    }
    macro_rules! set {
        ($field:expr, $col:expr) => {
            if let Some(v) = $field {
                sqlx::query(&format!("UPDATE tasks SET {} = ? WHERE id = ?", $col))
                    .bind(v)
                    .bind(&id)
                    .execute(&state.db)
                    .await?;
            }
        };
    }
    set!(&body.title, "title");
    set!(&body.content, "content");
    set!(body.priority, "priority");
    set!(&body.project_id, "project_id");
    set!(&body.assignee_agent_id, "assignee_agent_id");
    if let Some(tags) = &body.tags {
        sqlx::query("UPDATE tasks SET tags = ? WHERE id = ?")
            .bind(serde_json::to_string(tags).unwrap())
            .bind(&id)
            .execute(&state.db)
            .await?;
    }
    sqlx::query("UPDATE tasks SET version = version + 1, updated_at = ? WHERE id = ?")
        .bind(crate::now())
        .bind(&id)
        .execute(&state.db)
        .await?;
    let updated = domain::load_task(&state, &id).await?;
    events::append(
        &state.db,
        &state.broadcast,
        &id,
        "task.updated",
        &format!("user:{}", user.id),
        None,
        json!({ "task": updated }),
    )
    .await?;
    Ok(HttpResponse::Ok().json(updated))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransitionReq {
    to: String,
    reason: Option<String>,
    lane_id: Option<String>,
    manual_confirm: Option<bool>,
    expected_version: Option<i64>,
}

async fn transition(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<TransitionReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    let role = require(&state.db, &task.workspace_id, &user.id, "member").await?;
    let manual = body.manual_confirm.unwrap_or(false);
    if manual && crate::server::auth::role_rank(&role) < 2 {
        return Err(ApiError::forbidden("人工确认合并需要 admin 权限"));
    }
    let updated = domain::move_task(
        &state,
        &id,
        &body.to,
        &format!("user:{}", user.id),
        MoveOpts {
            reason: body.reason.clone(),
            lane_id: body.lane_id.clone(),
            manual_confirm: manual,
            expected_version: body.expected_version,
        },
    )
    .await?;
    if body.to == "archived" {
        crate::server::api::workspaces::notify(
            &state,
            &task.workspace_id,
            "archived",
            Some(&id),
            &format!("任务「{}」已归档", task.title),
        )
        .await;
    }
    Ok(HttpResponse::Ok().json(updated))
}

async fn unblock(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    if task.status != "blocked" {
        return Err(ApiError::conflict("任务未处于阻塞状态"));
    }
    let target = task.blocked_from.clone().unwrap_or_else(|| "ready".into());
    let target = if domain::legal("blocked", &target) {
        target
    } else {
        "ready".into()
    };
    let updated = domain::move_task(
        &state,
        &id,
        &target,
        &format!("user:{}", user.id),
        MoveOpts {
            reason: Some("手动解除阻塞".into()),
            ..Default::default()
        },
    )
    .await?;
    Ok(HttpResponse::Ok().json(updated))
}

#[derive(Deserialize)]
struct CommentReq {
    text: String,
}

async fn comment(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<CommentReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    if body.text.trim().is_empty() {
        return Err(ApiError::bad_request("评论不能为空"));
    }
    let updated =
        domain::add_comment(&state, &id, &user.id, &user.username, body.text.trim()).await?;
    Ok(HttpResponse::Ok().json(updated))
}

async fn archive(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "admin").await?;
    let updated = domain::move_task(
        &state,
        &id,
        "archived",
        &format!("user:{}", user.id),
        MoveOpts::default(),
    )
    .await?;
    Ok(HttpResponse::Ok().json(updated))
}

/// 取消正在执行的 Run（→ 阻塞）。
async fn cancel_run(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    let run = sqlx::query_as::<_, Run>("SELECT * FROM runs WHERE task_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1")
        .bind(&id).fetch_optional(&state.db).await?;
    if let Some(run) = run {
        crate::server::scheduler::cancel_run(&state, &run).await;
    }
    Ok(HttpResponse::Ok().json(json!({ "ok": true })))
}

async fn get_pr(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    let mut create_url = None;
    if task.pr_state.as_deref() == Some("open")
        && let Some(pid) = &task.project_id
        && let Ok(p) = crate::server::api::projects::load_project(&state, pid).await
        && let Some(remote) = &p.remote_url
    {
        create_url = crate::git::pr_create_url(
            remote,
            task.branch.as_deref().unwrap_or(""),
            &p.default_branch,
        );
    }
    Ok(HttpResponse::Ok().json(json!({
        "prUrl": task.pr_url, "prState": task.pr_state, "mergeCommit": task.merge_commit,
        "branch": task.branch, "createUrl": create_url,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrReq {
    pr_url: String,
}

async fn set_pr(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<PrReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    sqlx::query("UPDATE tasks SET pr_url = ?, pr_state = 'open', merge_commit = NULL WHERE id = ?")
        .bind(&body.pr_url)
        .bind(&id)
        .execute(&state.db)
        .await?;
    events::append(
        &state.db,
        &state.broadcast,
        &id,
        "pr.linked",
        &format!("user:{}", user.id),
        None,
        json!({ "prUrl": body.pr_url }),
    )
    .await?;
    Ok(HttpResponse::Ok().json(domain::load_task(&state, &id).await?))
}

async fn check_merge(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    let merged = crate::server::gitflow::check_merge_now(&state, &task)
        .await
        .unwrap_or(false);
    Ok(HttpResponse::Ok()
        .json(json!({ "merged": merged, "task": domain::load_task(&state, &id).await? })))
}

async fn delete(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "admin").await?;
    sqlx::query("DELETE FROM tasks WHERE id = ?")
        .bind(&id)
        .execute(&state.db)
        .await?;
    Ok(HttpResponse::Ok().json(json!({ "ok": true })))
}

async fn list_deliveries(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    let rows = sqlx::query_as::<_, crate::server::models::Delivery>(
        "SELECT * FROM deliveries WHERE task_id = ? ORDER BY created_at",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;
    Ok(HttpResponse::Ok().json(rows))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PushReq {
    delivery_id: Option<String>,
}

/// 审核阶段手动推送分支，并返回 PR/MR 创建页链接。
async fn push_branch(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<PushReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    if task.status != "review" {
        return Err(ApiError::conflict("仅审核中的任务可以推送交付分支"));
    }

    let delivery = match &body.delivery_id {
        Some(delivery_id) => Some(
            sqlx::query_as::<_, Delivery>("SELECT * FROM deliveries WHERE id = ? AND task_id = ?")
                .bind(delivery_id)
                .bind(&id)
                .fetch_optional(&state.db)
                .await?
                .ok_or_else(|| ApiError::not_found("交付项不存在"))?,
        ),
        None => None,
    };
    let project_id = delivery
        .as_ref()
        .map(|d| d.project_id.clone())
        .or_else(|| task.project_id.clone())
        .ok_or_else(|| ApiError::bad_request("任务没有关联项目，无法推送"))?;
    let project = crate::server::api::projects::load_project(&state, &project_id).await?;
    let remote = project
        .remote_url
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| ApiError::bad_request("项目未配置远程仓库，无法推送"))?;
    let branch = delivery
        .as_ref()
        .and_then(|d| d.branch.clone())
        .or_else(|| task.branch.clone())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::bad_request("交付分支不存在，无法推送"))?;
    let pr_url = crate::git::pr_create_url(&remote, &branch, &project.default_branch)
        .ok_or_else(|| ApiError::bad_request("无法从远程地址生成 PR/MR 创建链接"))?;
    let stage_key = delivery.as_ref().map(|d| d.node_key.as_str());
    let run = if let Some(key) = stage_key {
        sqlx::query_as::<_, Run>(
            "SELECT * FROM runs WHERE task_id = ? AND stage_key = ? AND status = 'finished' ORDER BY started_at DESC LIMIT 1",
        )
        .bind(&id)
        .bind(key)
        .fetch_optional(&state.db)
        .await?
    } else {
        sqlx::query_as::<_, Run>(
            "SELECT * FROM runs WHERE task_id = ? AND status = 'finished' ORDER BY started_at DESC LIMIT 1",
        )
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
    };

    if let Some(run) = &run {
        if run.node_id == "local" {
            let workdir = crate::server::gitflow::execution_workdir(
                &state,
                &task,
                run.stage_key.as_deref(),
                Some(&project),
            );
            crate::git::push_to(&workdir, &remote, &branch).await?;
        } else {
            let push_spec = crate::runner::PushSpec {
                run_id: run.id.clone(),
                task_id: task.id.clone(),
                stage_key: run.stage_key.clone(),
                project: Some(crate::runner::ProjectSpec {
                    project_id: project.id.clone(),
                    kind: project.kind.clone(),
                    remote_url: project.remote_url.clone(),
                    local_path: project.local_path.clone(),
                    default_branch: project.default_branch.clone(),
                }),
                use_worktree: task.use_worktree != 0,
                branch: branch.clone(),
            };
            let result = state
                .nodes
                .push(&run.node_id, push_spec)
                .await
                .ok_or_else(|| ApiError::conflict("执行节点已离线，无法推送"))?;
            result.map_err(ApiError::bad_request)?;
        }
    } else {
        let workdir =
            crate::server::gitflow::execution_workdir(&state, &task, stage_key, Some(&project));
        crate::git::push_to(&workdir, &remote, &branch).await?;
    }

    if let Some(delivery) = &delivery {
        sqlx::query("UPDATE deliveries SET pr_url = ?, pr_state = 'open' WHERE id = ?")
            .bind(&pr_url)
            .bind(&delivery.id)
            .execute(&state.db)
            .await?;
        let local_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM deliveries WHERE task_id = ? AND COALESCE(pr_state, 'local') = 'local'",
        )
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
        let task_state = if local_count == 0 { "open" } else { "local" };
        sqlx::query("UPDATE tasks SET pr_state = ? WHERE id = ?")
            .bind(task_state)
            .bind(&id)
            .execute(&state.db)
            .await?;
    } else {
        sqlx::query("UPDATE tasks SET pr_url = ?, pr_state = 'open' WHERE id = ?")
            .bind(&pr_url)
            .bind(&id)
            .execute(&state.db)
            .await?;
    }
    events::append(
        &state.db,
        &state.broadcast,
        &id,
        "pr.linked",
        &format!("user:{}", user.id),
        None,
        json!({ "deliveryId": body.delivery_id, "prUrl": pr_url, "prState": "open", "pushed": true }),
    )
    .await?;
    let deliveries = sqlx::query_as::<_, Delivery>(
        "SELECT * FROM deliveries WHERE task_id = ? ORDER BY created_at",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;
    Ok(HttpResponse::Ok().json(json!({
        "prUrl": pr_url,
        "task": domain::load_task(&state, &id).await?,
        "deliveries": deliveries,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeliveryReq {
    delivery_id: String,
    pr_url: String,
}

async fn set_delivery(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<DeliveryReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "member").await?;
    let res = sqlx::query(
        "UPDATE deliveries SET pr_url = ?, pr_state = 'open', merge_commit = NULL WHERE id = ? AND task_id = ?",
    ).bind(&body.pr_url).bind(&body.delivery_id).bind(&id).execute(&state.db).await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::not_found("交付项不存在"));
    }
    let local_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM deliveries WHERE task_id = ? AND COALESCE(pr_state, 'local') = 'local'",
    )
    .bind(&id)
    .fetch_one(&state.db)
    .await?;
    let task_state = if local_count == 0 { "open" } else { "local" };
    sqlx::query("UPDATE tasks SET pr_state = ? WHERE id = ?")
        .bind(task_state)
        .bind(&id)
        .execute(&state.db)
        .await?;
    events::append(
        &state.db,
        &state.broadcast,
        &id,
        "pr.linked",
        &format!("user:{}", user.id),
        None,
        json!({ "deliveryId": body.delivery_id, "prUrl": body.pr_url, "prState": "open" }),
    )
    .await?;
    let rows = sqlx::query_as::<_, crate::server::models::Delivery>(
        "SELECT * FROM deliveries WHERE task_id = ? ORDER BY created_at",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;
    Ok(HttpResponse::Ok().json(rows))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RewindReq {
    from_stage: String,
}

async fn rewind(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<RewindReq>,
) -> ApiResult<HttpResponse> {
    let id = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "admin").await?;
    crate::server::workflow::rewind(
        &state,
        &task,
        &body.from_stage,
        &format!("user:{}", user.id),
    )
    .await?;
    Ok(HttpResponse::Ok().json(domain::load_task(&state, &id).await?))
}

async fn skip_stage(
    state: SharedState,
    user: AuthUser,
    path: web::Path<(String, String)>,
) -> ApiResult<HttpResponse> {
    let (id, key) = path.into_inner();
    let task = domain::load_task(&state, &id).await?;
    require(&state.db, &task.workspace_id, &user.id, "admin").await?;
    crate::server::workflow::skip_stage(&state, &task, &key, &format!("user:{}", user.id)).await?;
    Ok(HttpResponse::Ok().json(json!({ "ok": true })))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/tasks", web::get().to(list))
        .route("/tasks", web::post().to(create))
        .route("/tasks/{id}", web::get().to(get))
        .route("/tasks/{id}", web::patch().to(patch))
        .route("/tasks/{id}", web::delete().to(delete))
        .route("/tasks/{id}/transition", web::post().to(transition))
        .route("/tasks/{id}/unblock", web::post().to(unblock))
        .route("/tasks/{id}/comments", web::post().to(comment))
        .route("/tasks/{id}/archive", web::post().to(archive))
        .route("/tasks/{id}/cancel-run", web::post().to(cancel_run))
        .route("/tasks/{id}/pull-request", web::get().to(get_pr))
        .route("/tasks/{id}/pull-request", web::post().to(set_pr))
        .route("/tasks/{id}/push", web::post().to(push_branch))
        .route("/tasks/{id}/deliveries", web::get().to(list_deliveries))
        .route("/tasks/{id}/deliveries", web::post().to(set_delivery))
        .route("/tasks/{id}/rewind", web::post().to(rewind))
        .route("/tasks/{id}/stages/{key}/skip", web::post().to(skip_stage))
        .route("/tasks/{id}/check-merge", web::post().to(check_merge));
}
