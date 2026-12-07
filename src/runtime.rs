//! runtime 执行层：仓库检出、worktree、ACP 运行与本地提交。
//! 控制面只派发 RunSpec，不直接操作执行机器上的 git 工作区。
use crate::git;
use crate::runner::{ModelProbeSpec, ProjectSpec, RunOutcome, RunSink, RunSpec};
use anyhow::Result;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{Mutex, mpsc};

pub type ProjectLocks = Arc<Mutex<std::collections::HashMap<String, Arc<Mutex<()>>>>>;

pub struct Execution {
    pub outcome: RunOutcome,
    pub head: Option<String>,
}

pub fn push_workdir(
    data_dir: &Path,
    task_id: &str,
    stage_key: Option<&str>,
    project: Option<&ProjectSpec>,
    use_worktree: bool,
) -> PathBuf {
    if use_worktree {
        return match stage_key {
            Some(key) => git::stage_worktree_dir(data_dir, task_id, key),
            None => git::worktree_dir(data_dir, task_id),
        };
    }
    match project {
        Some(project) if project.kind == "git" => git::checkout_dir(data_dir, &project.project_id),
        Some(project) => PathBuf::from(project.local_path.clone().unwrap_or_default()),
        None => data_dir.join("workspaces").join(task_id),
    }
}

pub async fn prepare_workdir(data_dir: &Path, spec: &RunSpec) -> Result<PathBuf> {
    let base = spec
        .base_branch
        .clone()
        .or_else(|| spec.project.as_ref().map(|p| p.default_branch.clone()))
        .unwrap_or_else(|| "main".into());
    let dir = if !spec.use_worktree {
        match &spec.project {
            Some(p) if p.kind == "git" => {
                let repo = git::checkout_dir(data_dir, &p.project_id);
                git::ensure_clone(p.remote_url.as_deref().unwrap_or(""), &repo).await?;
                git::prepare_shared_checkout(&repo, &spec.branch, &base).await?;
                repo
            }
            Some(p) => {
                let lp = PathBuf::from(p.local_path.clone().unwrap_or_default());
                if git::is_repo(&lp).await {
                    git::prepare_shared_checkout(&lp, &spec.branch, &base).await?;
                }
                lp
            }
            None => {
                let dir = data_dir.join("workspaces").join(&spec.task_id);
                tokio::fs::create_dir_all(&dir).await?;
                if !git::is_repo(&dir).await {
                    git::init_repo(&dir).await?;
                }
                dir
            }
        }
    } else {
        let wt = if spec.stage_key.is_empty() {
            git::worktree_dir(data_dir, &spec.task_id)
        } else {
            git::stage_worktree_dir(data_dir, &spec.task_id, &spec.stage_key)
        };
        match &spec.project {
            Some(p) if p.kind == "git" => {
                let repo = git::checkout_dir(data_dir, &p.project_id);
                git::ensure_clone(p.remote_url.as_deref().unwrap_or(""), &repo).await?;
                git::prepare_worktree(&repo, &wt, &spec.branch, &base).await?;
            }
            Some(p) => {
                let lp = Path::new(p.local_path.as_deref().unwrap_or(""));
                if git::is_repo(lp).await {
                    git::prepare_worktree(lp, &wt, &spec.branch, &base).await?;
                } else if !wt.exists() {
                    git::copy_dir_recursive(lp, &wt)?;
                    git::init_repo(&wt).await?;
                    git::commit_all(&wt, "fux: baseline").await.ok();
                }
            }
            None => {
                tokio::fs::create_dir_all(&wt).await?;
                if !git::is_repo(&wt).await {
                    git::init_repo(&wt).await?;
                }
            }
        }
        wt
    };
    git::materialize_upstreams(&dir, &spec.upstream).await.ok();
    Ok(dir)
}

pub async fn execute(
    spec: RunSpec,
    data_dir: PathBuf,
    project_locks: ProjectLocks,
    sink: Arc<dyn RunSink>,
    cancel_rx: mpsc::UnboundedReceiver<()>,
) -> Execution {
    let shared_lock = if !spec.use_worktree {
        match &spec.project {
            Some(project) => {
                let mut locks = project_locks.lock().await;
                Some(
                    locks
                        .entry(project.project_id.clone())
                        .or_insert_with(|| Arc::new(Mutex::new(())))
                        .clone(),
                )
            }
            None => None,
        }
    } else {
        None
    };
    let _shared_guard = if let Some(lock) = &shared_lock {
        Some(lock.lock().await)
    } else {
        None
    };
    let workdir = match prepare_workdir(&data_dir, &spec).await {
        Ok(workdir) => workdir,
        Err(error) => {
            return Execution {
                outcome: RunOutcome {
                    status: "failed".into(),
                    stop_reason: "interrupted".into(),
                    turn_count: 0,
                    session_id: String::new(),
                    error: Some(format!("准备工作区失败: {error:#}")),
                },
                head: None,
            };
        }
    };
    let mut spec = spec;
    spec.workdir = workdir.clone();
    let mut outcome = crate::runner::execute(spec.clone(), sink, cancel_rx).await;
    let mut head = None;
    if outcome.status == "finished" && git::is_repo(&workdir).await {
        match git::commit_all(&workdir, &format!("fux(task): {}", spec.title)).await {
            Ok(commit) => head = commit,
            Err(error) => {
                outcome.status = "failed".into();
                outcome.stop_reason = "interrupted".into();
                outcome.error = Some(format!("git commit 失败: {error:#}"));
            }
        }
        if head.is_none() && outcome.error.is_none() {
            head = git::git(&workdir, &["rev-parse", "HEAD"]).await.ok();
        }
    }
    Execution { outcome, head }
}

pub async fn probe_models(spec: &ModelProbeSpec) -> Result<serde_json::Value> {
    let cwd = std::env::temp_dir().join(format!("fux-models-{}", crate::new_id()));
    tokio::fs::create_dir_all(&cwd).await?;
    let result = probe_models_inner(spec, &cwd).await;
    let _ = tokio::fs::remove_dir_all(&cwd).await;
    result
}

async fn probe_models_inner(spec: &ModelProbeSpec, cwd: &Path) -> Result<serde_json::Value> {
    let mut client =
        crate::acp::AcpClient::spawn(&spec.command, &spec.args, &spec.env, cwd).await?;
    let mut updates = client.take_updates();
    client.initialize().await?;
    let mut session = client.new_session_full(cwd, vec![]).await?;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(1200);
    while let Ok(Some(update)) = tokio::time::timeout_at(deadline, updates.recv()).await {
        if update
            .pointer("/update/sessionUpdate")
            .and_then(|v| v.as_str())
            == Some("config_option_update")
        {
            crate::acp::merge_config_options(&mut session, &update);
        }
    }
    let catalog = crate::acp::session_catalog(&session);
    client.kill().await;
    Ok(catalog)
}

pub async fn check_merge(
    data_dir: &Path,
    project: &ProjectSpec,
    branch: &str,
    base_branch: &str,
) -> Result<(bool, Option<String>)> {
    let Some(remote) = project
        .remote_url
        .as_deref()
        .filter(|value| !value.is_empty())
    else {
        return Ok((false, None));
    };
    let mirror = git::checkout_dir(data_dir, &project.project_id);
    git::ensure_clone(remote, &mirror).await?;
    let merged = git::is_merged(&mirror, branch, base_branch).await?;
    let head = if merged {
        git::git(&mirror, &["rev-parse", branch]).await.ok()
    } else {
        None
    };
    Ok((merged, head))
}
