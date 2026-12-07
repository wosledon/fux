//! git 交付流：任务工作区隔离、完成提交、审核手动推送 PR/MR、合并检测与工作流交付。
use crate::git;
use crate::runner::RunOutcome;
use crate::server::SharedState;
use crate::server::api::{projects, workspaces};
use crate::server::domain::{self, MoveOpts};
use crate::server::error::ApiResult;
use crate::server::events;
use crate::server::models::{Run, Task};
use crate::server::workflow;
use futures_util::StreamExt;
use serde_json::json;

pub struct Completion {
    pub pushed: bool,
    pub head: Option<String>,
    pub pr_url: Option<String>,
    pub pr_state: String,
}

/// Run 结束后的统一处置（本地与远程共用）。
pub async fn finish_run(
    state: &SharedState,
    run_id: &str,
    outcome: RunOutcome,
    remote: Option<(bool, Option<String>)>,
) {
    // runner 退出后原生心跳会停止，但 commit/push 仍可能耗时；交付期间继续续租，
    // 避免 lease_scan 把“正在完成交付”的 Run 误判为节点失联。
    let _lease_guard = RunLeaseGuard::start(state.clone(), run_id.to_string());
    if let Err(e) = finish_inner(state, run_id, outcome, remote).await {
        tracing::error!("finish_run {run_id}: {e:#}");
    }
}

/// 交付处理期间的租约保活；Run 进入终态后更新自动失效。
struct RunLeaseGuard(tokio::task::JoinHandle<()>);

impl RunLeaseGuard {
    fn start(state: SharedState, run_id: String) -> Self {
        Self(tokio::spawn(async move {
            loop {
                let deadline = lease_deadline();
                let _ = sqlx::query(
                    "UPDATE runs SET lease_expires_at = ? WHERE id = ? AND status = 'running'",
                )
                .bind(&deadline)
                .bind(&run_id)
                .execute(&state.db)
                .await;
                let _ = sqlx::query(
                    "UPDATE tasks SET lease_expires_at = ? WHERE lease_run_id = ? AND status = 'in_progress'",
                )
                .bind(&deadline)
                .bind(&run_id)
                .execute(&state.db)
                .await;
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            }
        }))
    }
}

impl Drop for RunLeaseGuard {
    fn drop(&mut self) {
        self.0.abort();
    }
}

async fn finish_inner(
    state: &SharedState,
    run_id: &str,
    outcome: RunOutcome,
    remote: Option<(bool, Option<String>)>,
) -> ApiResult<()> {
    // 任务可能在 Run 执行期间被删除，runs 会随任务级联删除；此时结束回调直接忽略
    let Some(run) = sqlx::query_as::<_, Run>("SELECT * FROM runs WHERE id = ?")
        .bind(run_id)
        .fetch_optional(&state.db)
        .await?
    else {
        tracing::debug!("忽略已删除 Run {run_id} 的结束回调");
        return Ok(());
    };
    let Some(task) = sqlx::query_as::<_, Task>("SELECT * FROM tasks WHERE id = ?")
        .bind(&run.task_id)
        .fetch_optional(&state.db)
        .await?
    else {
        tracing::debug!("忽略已删除任务 {} 的 Run {run_id} 结束回调", run.task_id);
        return Ok(());
    };
    // 工作流：先完成本节点交付（commit），再落 Run 状态，避免 DAG 引擎提前收敛
    if task.workflow_id.is_some() {
        let head_from_remote = remote.as_ref().and_then(|(_, h)| h.clone());
        if outcome.status != "finished" {
            sqlx::query("UPDATE runs SET status = ?, stop_reason = ?, turn_count = ?, acp_session_id = ?, head_sha = COALESCE(?, head_sha), ended_at = ? WHERE id = ?")
                .bind(&outcome.status).bind(&outcome.stop_reason).bind(outcome.turn_count as i64)
                .bind(&outcome.session_id).bind(&head_from_remote).bind(crate::now()).bind(run_id)
                .execute(&state.db).await?;
            workflow::finish_stage(state, &run, &outcome, head_from_remote, vec![]).await?;
            return Ok(());
        }
        let head = head_from_remote;
        sqlx::query("UPDATE runs SET status = 'finished', stop_reason = ?, turn_count = ?, acp_session_id = ?, head_sha = ?, ended_at = ? WHERE id = ?")
            .bind(&outcome.stop_reason).bind(outcome.turn_count as i64)
            .bind(&outcome.session_id).bind(&head).bind(crate::now()).bind(run_id)
            .execute(&state.db).await?;
        workflow::finish_stage(state, &run, &outcome, head, vec![]).await?;
        return Ok(());
    }

    let head_from_remote = remote.as_ref().and_then(|(_, h)| h.clone());
    sqlx::query("UPDATE runs SET status = ?, stop_reason = ?, turn_count = ?, acp_session_id = ?, head_sha = COALESCE(?, head_sha), ended_at = ? WHERE id = ?")
        .bind(&outcome.status).bind(&outcome.stop_reason).bind(outcome.turn_count as i64)
        .bind(&outcome.session_id).bind(&head_from_remote).bind(crate::now()).bind(run_id)
        .execute(&state.db).await?;

    // 守卫：任务已被质量阀/租约回收处置时不再重复转移
    if task.status != "in_progress" || task.lease_run_id.as_deref() != Some(run_id) {
        return Ok(());
    }
    let actor = format!("agent:{}", run.agent_id);
    let project = match &task.project_id {
        Some(pid) => projects::load_project(state, pid).await.ok(),
        None => None,
    };

    match outcome.status.as_str() {
        "finished" => {
            // 提交由 runtime 完成；控制面只接收 HEAD 并推进任务状态。
            let Some((pushed, head)) = remote else {
                domain::move_task(
                    state,
                    &task.id,
                    "blocked",
                    &actor,
                    MoveOpts {
                        reason: Some("runtime 未返回交付结果，任务已阻塞".into()),
                        ..Default::default()
                    },
                )
                .await?;
                return Ok(());
            };
            let completion = Completion {
                pushed,
                head,
                pr_url: if pushed {
                    project
                        .as_ref()
                        .and_then(|p| p.remote_url.as_deref())
                        .and_then(|r| {
                            git::pr_create_url(
                                r,
                                task.branch.as_deref().unwrap_or(""),
                                &project
                                    .as_ref()
                                    .map(|p| p.default_branch.clone())
                                    .unwrap_or_else(|| "main".into()),
                            )
                        })
                } else {
                    None
                },
                pr_state: if pushed {
                    "open".into()
                } else {
                    "local".into()
                },
            };
            sqlx::query("UPDATE tasks SET pr_url = COALESCE(?, pr_url), pr_state = ?, merge_commit = NULL WHERE id = ?")
                .bind(&completion.pr_url).bind(&completion.pr_state).bind(&task.id).execute(&state.db).await?;
            events::append(&state.db, &state.broadcast, &task.id, "pr.linked", &actor, Some(run_id),
                json!({ "prUrl": completion.pr_url, "prState": completion.pr_state, "branch": task.branch, "pushed": completion.pushed })).await?;
            domain::move_task(state, &task.id, "review", &actor, MoveOpts::default()).await?;
            workspaces::notify(
                state,
                &task.workspace_id,
                "review",
                Some(&task.id),
                &format!("任务「{}」已完成，等待审核", task.title),
            )
            .await;
        }
        "cancelled" => {
            domain::move_task(
                state,
                &task.id,
                "blocked",
                &actor,
                MoveOpts {
                    reason: Some("运行被取消".into()),
                    ..Default::default()
                },
            )
            .await?;
        }
        _ => {
            // 突然中断：自动重试 ≤ 2 次（续接 ACP 会话 + 摘要上下文，见 scheduler::dispatch_inner）
            if outcome.stop_reason == "interrupted" && run.retry_count < 2 {
                events::append(
                    &state.db,
                    &state.broadcast,
                    &task.id,
                    "watchdog.interrupted",
                    "system",
                    Some(run_id),
                    json!({ "error": outcome.error, "retry": run.retry_count + 1 }),
                )
                .await?;
                let new_run = crate::new_id();
                sqlx::query("INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, project_id, branch, lease_expires_at, retry_count, retry_of) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
                    .bind(&new_run).bind(&task.id).bind(&run.agent_id).bind(&run.node_id)
                    .bind(run.stage).bind(&run.stage_key).bind(&run.project_id).bind(&run.branch).bind(lease_deadline())
                    .bind(run.retry_count + 1).bind(run_id)
                    .execute(&state.db).await?;
                sqlx::query("UPDATE tasks SET lease_run_id = ?, lease_expires_at = ? WHERE id = ?")
                    .bind(&new_run)
                    .bind(lease_deadline())
                    .bind(&task.id)
                    .execute(&state.db)
                    .await?;
                crate::server::scheduler::dispatch(state, &new_run, vec![]).await;
            } else {
                domain::move_task(
                    state,
                    &task.id,
                    "blocked",
                    &actor,
                    MoveOpts {
                        reason: Some(format!(
                            "运行失败: {}",
                            outcome
                                .error
                                .clone()
                                .unwrap_or_else(|| outcome.stop_reason.clone())
                        )),
                        ..Default::default()
                    },
                )
                .await?;
                workspaces::notify(
                    state,
                    &task.workspace_id,
                    "blocked",
                    Some(&task.id),
                    &format!("任务「{}」运行失败被阻塞", task.title),
                )
                .await;
            }
        }
    }
    Ok(())
}

pub fn lease_deadline() -> String {
    lease_deadline_secs(30)
}

/// 指定租约时长：工作流节点启动阶段（clone/worktree/CLI 冷启动）可给更长的初始宽限。
pub fn lease_deadline_secs(secs: i64) -> String {
    (chrono::Utc::now() + chrono::Duration::seconds(secs))
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

fn truncate_utf8(mut text: String, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text;
    }
    let mut start = text.len() - max_bytes;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    text.drain(..start);
    text
}

/// 取某 Run 的 agent 输出摘要（用于重试/交接上下文）。
pub async fn run_summary(state: &SharedState, run_id: &str) -> String {
    let rows = sqlx::query_as::<_, crate::server::models::TaskEvent>(
        "SELECT * FROM task_events WHERE run_id = ? AND kind = 'agent.message' ORDER BY seq DESC LIMIT 40",
    ).bind(run_id).fetch_all(&state.db).await.unwrap_or_default();
    let mut text = String::new();
    for r in rows.iter().rev() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&r.payload)
            && let Some(t) = v.get("text").and_then(|t| t.as_str())
        {
            text.push_str(t);
        }
    }
    truncate_utf8(text, 2000)
}

pub(crate) async fn pick_merge_node(
    state: &SharedState,
    task: &Task,
    stage_key: Option<&str>,
) -> Option<String> {
    let run_node: Option<String> = if let Some(stage_key) = stage_key {
        sqlx::query_scalar(
            "SELECT node_id FROM runs WHERE task_id = ? AND stage_key = ? AND status = 'finished' ORDER BY started_at DESC LIMIT 1",
        )
        .bind(&task.id)
        .bind(stage_key)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
    } else {
        sqlx::query_scalar(
            "SELECT node_id FROM runs WHERE task_id = ? AND status = 'finished' ORDER BY started_at DESC LIMIT 1",
        )
        .bind(&task.id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
    };
    if let Some(node_id) = run_node {
        let online: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE id = ? AND mode = 'runtime' AND approved = 1 AND conn_status = 'online')",
        )
        .bind(&node_id)
        .fetch_one(&state.db)
        .await
        .unwrap_or(false);
        if online {
            return Some(node_id);
        }
    }
    sqlx::query_scalar(
        "SELECT id FROM nodes WHERE mode = 'runtime' AND approved = 1 AND conn_status = 'online' \
         AND (id = 'local' OR user_id IN (SELECT user_id FROM workspace_members WHERE workspace_id = ?)) \
         ORDER BY CASE WHEN id = 'local' THEN 0 ELSE 1 END, last_heartbeat DESC LIMIT 1",
    )
    .bind(&task.workspace_id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
}

/// 单任务合并检测（API 手动触发）。
pub async fn check_merge_now(state: &SharedState, task: &Task) -> anyhow::Result<bool> {
    if task.workflow_id.is_some() {
        return workflow::check_deliveries(state, task).await;
    }
    if task.pr_state.as_deref() == Some("merged") {
        return Ok(true);
    }
    let pid = match &task.project_id {
        Some(p) => p.clone(),
        None => return Ok(false),
    };
    let project = projects::load_project(state, &pid).await?;
    if project.remote_url.as_deref().unwrap_or("").is_empty() {
        return Ok(false);
    }
    let branch = match &task.branch {
        Some(b) => b.clone(),
        None => return Ok(false),
    };
    let node_id = pick_merge_node(state, task, None)
        .await
        .ok_or_else(|| anyhow::anyhow!("没有在线 runtime 可检测合并"))?;
    let (merged, head) = state
        .nodes
        .check_merge(
            &node_id,
            crate::runner::MergeCheckSpec {
                project: crate::runner::ProjectSpec {
                    project_id: project.id,
                    kind: project.kind,
                    remote_url: project.remote_url,
                    local_path: project.local_path,
                    default_branch: project.default_branch.clone(),
                },
                branch: branch.clone(),
                base_branch: project.default_branch,
            },
        )
        .await
        .ok_or_else(|| anyhow::anyhow!("合并检测节点已离线"))?
        .map_err(|error| anyhow::anyhow!(error))?;
    if merged {
        sqlx::query("UPDATE tasks SET pr_state = 'merged', merge_commit = ? WHERE id = ?")
            .bind(&head)
            .bind(&task.id)
            .execute(&state.db)
            .await?;
        events::append(
            &state.db,
            &state.broadcast,
            &task.id,
            "pr.merged_detected",
            "system",
            None,
            json!({ "mergeCommit": head }),
        )
        .await?;
        workspaces::notify(
            state,
            &task.workspace_id,
            "merged",
            Some(&task.id),
            &format!("任务「{}」的 PR/MR 已检测到合并，可批准", task.title),
        )
        .await;
        return Ok(true);
    }
    Ok(false)
}

/// 周期合并检测（review 中的任务）。
pub fn spawn_merge_checker(state: SharedState) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            let tasks = sqlx::query_as::<_, Task>("SELECT * FROM tasks WHERE status = 'review' AND COALESCE(pr_state, '') != 'merged'")
                .fetch_all(&state.db).await.unwrap_or_default();
            futures_util::stream::iter(tasks)
                .for_each_concurrent(4, |t| {
                    let state = state.clone();
                    async move {
                        if let Err(e) = check_merge_now(&state, &t).await {
                            tracing::debug!("merge check {}: {e}", t.id);
                        }
                    }
                })
                .await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::{AppState, NodeRegistry};
    use tokio::sync::broadcast;

    #[test]
    fn summary_truncation_keeps_utf8_boundaries() {
        let text = "汉".repeat(1000);
        let truncated = truncate_utf8(text.clone(), 2000);
        assert!(truncated.len() <= 2000);
        assert!(truncated.chars().all(|c| c == '汉'));
        assert_eq!(truncated.chars().count(), 666);
    }

    #[tokio::test]
    async fn finish_run_ignores_deleted_run() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::server::db::init(dir.path()).await.unwrap();
        let (broadcast, _) = broadcast::channel(8);
        let state = actix_web::web::Data::new(AppState {
            db,
            jwt_secret: "test".into(),
            data_dir: dir.path().to_path_buf(),
            broadcast,
            nodes: NodeRegistry::default(),
            assistant_pool: Default::default(),
            api_base: "http://127.0.0.1:0".into(),
        });
        let outcome = RunOutcome {
            status: "finished".into(),
            stop_reason: String::new(),
            turn_count: 0,
            session_id: String::new(),
            error: None,
        };
        // 任务被删除时 runs 已级联删除，迟到的 Run 结束回调应被忽略而不是报错
        assert!(
            finish_inner(&state, "missing-run", outcome, None)
                .await
                .is_ok()
        );
    }
}
