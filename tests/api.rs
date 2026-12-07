//! 集成测试：API 全流程 / 状态机闭环 / mock agent 端到端 / 质量阀。
use actix_web::{App, test, web};
use async_trait::async_trait;
use fux::proto::{RuntimeMsg, ServerMsg};
use fux::runner::RunSink;
use fux::server::{AppState, NodeRegistry, api, db, scheduler, watchdog};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tokio::sync::{broadcast, mpsc};

struct Ctx {
    state: web::Data<AppState>,
    _dir: tempfile::TempDir,
}

struct TestRuntimeSink {
    state: web::Data<AppState>,
    run_id: String,
    policy: String,
    session: tokio::sync::Mutex<String>,
}

#[async_trait]
impl RunSink for TestRuntimeSink {
    async fn emit(&self, kind: &str, payload: Value) {
        fux::server::nodes_ws::handle_msg(
            &self.state,
            "local",
            RuntimeMsg::Event {
                run_id: self.run_id.clone(),
                kind: kind.to_string(),
                payload,
            },
        )
        .await;
    }

    async fn permission(&self, request: Value) -> String {
        fux::runner::decide_permission(&self.policy, &request)
    }

    async fn heartbeat(&self, turn_count: u32) {
        fux::server::nodes_ws::handle_msg(
            &self.state,
            "local",
            RuntimeMsg::RunState {
                run_id: self.run_id.clone(),
                status: "running".into(),
                stop_reason: String::new(),
                turn_count,
                session_id: self.session.lock().await.clone(),
            },
        )
        .await;
    }

    async fn session_started(&self, session_id: &str) {
        *self.session.lock().await = session_id.to_string();
        fux::server::nodes_ws::handle_msg(
            &self.state,
            "local",
            RuntimeMsg::RunState {
                run_id: self.run_id.clone(),
                status: "running".into(),
                stop_reason: String::new(),
                turn_count: 0,
                session_id: session_id.to_string(),
            },
        )
        .await;
    }

    async fn pending_guidance(&self) -> Vec<String> {
        vec![]
    }
}

async fn setup() -> Ctx {
    let dir = tempfile::tempdir().unwrap();
    let pool = db::init(dir.path()).await.unwrap();
    let (broadcast, _) = broadcast::channel(256);
    let state = web::Data::new(AppState {
        db: pool,
        jwt_secret: "test-secret".into(),
        data_dir: dir.path().to_path_buf(),
        broadcast,
        nodes: NodeRegistry::default(),
        assistant_pool: Default::default(),
        api_base: "http://127.0.0.1:8080".into(),
    });
    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let capabilities = json!({
        "os": "test",
        "clis": [mock_bin, "fux-mock-agent"],
        "projectPaths": [],
        "load": 0,
    });
    sqlx::query(
        "INSERT INTO nodes (id, name, mode, token, approved, conn_status, capabilities) \
         VALUES ('local', '测试 runtime', 'runtime', 'test-token', 1, 'online', ?)",
    )
    .bind(capabilities.to_string())
    .execute(&state.db)
    .await
    .unwrap();
    let (tx, mut rx) = mpsc::unbounded_channel();
    state.nodes.register("local", tx).await;
    let runtime_state = state.clone();
    tokio::spawn(async move {
        let cancels: Arc<tokio::sync::Mutex<HashSet<String>>> =
            Arc::new(tokio::sync::Mutex::new(HashSet::new()));
        let mut cancel_senders: HashMap<String, mpsc::UnboundedSender<()>> = HashMap::new();
        while let Some(message) = rx.recv().await {
            match message {
                ServerMsg::Dispatch { spec } => {
                    let run_id = spec.run_id.clone();
                    let (cancel_tx, cancel_rx) = mpsc::unbounded_channel();
                    cancel_senders.insert(run_id.clone(), cancel_tx);
                    let state = runtime_state.clone();
                    let cancels = cancels.clone();
                    tokio::spawn(async move {
                        let policy = spec.policy.clone();
                        let sink = Arc::new(TestRuntimeSink {
                            state: state.clone(),
                            run_id: run_id.clone(),
                            policy,
                            session: tokio::sync::Mutex::new(String::new()),
                        });
                        let execution = fux::runtime::execute(
                            *spec,
                            state.data_dir.clone(),
                            Default::default(),
                            sink,
                            cancel_rx,
                        )
                        .await;
                        fux::server::nodes_ws::handle_msg(
                            &state,
                            "local",
                            RuntimeMsg::Finish {
                                run_id: run_id.clone(),
                                status: execution.outcome.status,
                                stop_reason: execution.outcome.stop_reason,
                                turn_count: execution.outcome.turn_count,
                                session_id: execution.outcome.session_id,
                                pushed: false,
                                head: execution.head,
                                error: execution.outcome.error,
                            },
                        )
                        .await;
                        cancels.lock().await.remove(&run_id);
                    });
                }
                ServerMsg::Cancel { run_id } => {
                    if let Some(cancel) = cancel_senders.remove(&run_id) {
                        let _ = cancel.send(());
                    }
                }
                ServerMsg::Push { request_id, spec } => {
                    let state = runtime_state.clone();
                    tokio::spawn(async move {
                        let workdir = fux::runtime::push_workdir(
                            &state.data_dir,
                            &spec.task_id,
                            spec.stage_key.as_deref(),
                            spec.project.as_ref(),
                            spec.use_worktree,
                        );
                        let remote = spec
                            .project
                            .as_ref()
                            .and_then(|project| project.remote_url.as_deref())
                            .unwrap_or("origin");
                        let error = fux::git::push_to(&workdir, remote, &spec.branch)
                            .await
                            .err()
                            .map(|error| format!("{error:#}"));
                        fux::server::nodes_ws::handle_msg(
                            &state,
                            "local",
                            RuntimeMsg::PushResult { request_id, error },
                        )
                        .await;
                    });
                }
                ServerMsg::CheckMerge { request_id, spec } => {
                    let state = runtime_state.clone();
                    tokio::spawn(async move {
                        let result = fux::runtime::check_merge(
                            &state.data_dir,
                            &spec.project,
                            &spec.branch,
                            &spec.base_branch,
                        )
                        .await;
                        let (merged, head, error) = match result {
                            Ok((merged, head)) => (merged, head, None),
                            Err(error) => (false, None, Some(format!("{error:#}"))),
                        };
                        fux::server::nodes_ws::handle_msg(
                            &state,
                            "local",
                            RuntimeMsg::MergeCheckResult {
                                request_id,
                                merged,
                                head,
                                error,
                            },
                        )
                        .await;
                    });
                }
                ServerMsg::ProbeModels { request_id, spec } => {
                    let state = runtime_state.clone();
                    tokio::spawn(async move {
                        let result = fux::runtime::probe_models(&spec).await;
                        let (catalog, error) = match result {
                            Ok(catalog) => (Some(catalog), None),
                            Err(error) => (None, Some(format!("{error:#}"))),
                        };
                        fux::server::nodes_ws::handle_msg(
                            &state,
                            "local",
                            RuntimeMsg::ModelProbeResult {
                                request_id,
                                catalog,
                                error,
                            },
                        )
                        .await;
                    });
                }
                _ => {}
            }
        }
    });
    Ctx { state, _dir: dir }
}

macro_rules! app {
    ($ctx:expr) => {
        test::init_service(
            App::new()
                .app_data($ctx.state.clone())
                .service(web::scope("/api/v1").configure(api::routes)),
        )
        .await
    };
}

async fn call<S, B>(app: &S, req: actix_web::test::TestRequest) -> (u16, Value)
where
    S: actix_web::dev::Service<
            actix_http::Request,
            Response = actix_web::dev::ServiceResponse<B>,
            Error = actix_web::Error,
        >,
    B: actix_web::body::MessageBody,
{
    let resp = test::call_service(app, req.to_request()).await;
    let status = resp.status().as_u16();
    let body = test::read_body(resp).await;
    let v: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    (status, v)
}

async fn register<S, B>(app: &S, name: &str) -> String
where
    S: actix_web::dev::Service<
            actix_http::Request,
            Response = actix_web::dev::ServiceResponse<B>,
            Error = actix_web::Error,
        >,
    B: actix_web::body::MessageBody,
{
    let (s, v) = call(
        app,
        test::TestRequest::post()
            .uri("/api/v1/auth/register")
            .set_json(json!({ "username": name, "password": "password123" })),
    )
    .await;
    assert_eq!(s, 200, "register: {v}");
    v["token"].as_str().unwrap().to_string()
}

fn auth(req: actix_web::test::TestRequest, token: &str) -> actix_web::test::TestRequest {
    req.insert_header(("Authorization", format!("Bearer {token}")))
}

async fn call_text<S, B>(app: &S, req: actix_web::test::TestRequest) -> (u16, String)
where
    S: actix_web::dev::Service<
            actix_http::Request,
            Response = actix_web::dev::ServiceResponse<B>,
            Error = actix_web::Error,
        >,
    B: actix_web::body::MessageBody,
{
    let resp = test::call_service(app, req.to_request()).await;
    let status = resp.status().as_u16();
    let body = test::read_body(resp).await;
    (status, String::from_utf8_lossy(&body).to_string())
}

async fn create_ws<S, B>(app: &S, token: &str) -> (String, String)
where
    S: actix_web::dev::Service<
            actix_http::Request,
            Response = actix_web::dev::ServiceResponse<B>,
            Error = actix_web::Error,
        >,
    B: actix_web::body::MessageBody,
{
    let (s, v) = call(
        app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/workspaces")
                .set_json(json!({ "name": "测试工作区" })),
            token,
        ),
    )
    .await;
    assert_eq!(s, 200, "create ws: {v}");
    let ws = v["id"].as_str().unwrap().to_string();
    let (s, v) = call(
        app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/workspaces/{ws}/board")),
            token,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let board = v["board"]["id"].as_str().unwrap().to_string();
    assert_eq!(v["lanes"].as_array().unwrap().len(), 7, "默认 7 条语义泳道");
    (ws, board)
}

#[actix_web::test]
async fn feishu_exchange_consumes_one_time_code() {
    let ctx = setup().await;
    let app = app!(ctx);
    let token = register(&app, "feishu-user").await;
    let (s, me) = call(
        &app,
        auth(test::TestRequest::get().uri("/api/v1/me"), &token),
    )
    .await;
    assert_eq!(s, 200);
    let user_id = me["id"].as_str().unwrap();

    let (s, config) = call(
        &app,
        test::TestRequest::get().uri("/api/v1/auth/feishu/config"),
    )
    .await;
    assert_eq!(s, 200);
    assert!(config["enabled"].is_boolean());
    assert!(
        config["callbackUrl"]
            .as_str()
            .unwrap()
            .ends_with("/api/v1/auth/feishu/callback")
    );

    let expires = (chrono::Utc::now() + chrono::Duration::minutes(5))
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query("INSERT INTO auth_codes (code, user_id, expires_at) VALUES ('feishu-code', ?, ?)")
        .bind(user_id)
        .bind(expires)
        .execute(&ctx.state.db)
        .await
        .unwrap();

    let (s, logged_in) = call(
        &app,
        test::TestRequest::post()
            .uri("/api/v1/auth/feishu/exchange")
            .set_json(json!({ "code": "feishu-code" })),
    )
    .await;
    assert_eq!(s, 200, "feishu exchange: {logged_in}");
    assert_eq!(logged_in["user"]["id"], user_id);
    assert!(!logged_in["token"].as_str().unwrap().is_empty());

    let (s, _) = call(
        &app,
        test::TestRequest::post()
            .uri("/api/v1/auth/feishu/exchange")
            .set_json(json!({ "code": "feishu-code" })),
    )
    .await;
    assert_eq!(s, 401, "一次性登录码不能重复使用");
}

#[actix_web::test]
async fn auth_workspace_and_rbac() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "owner1").await;
    let (ws, board) = create_ws(&app, &owner).await;

    // 建卡（待规划）
    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({ "boardId": board, "title": "任务A", "content": "内容", "useWorktree": false })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let tid = task["id"].as_str().unwrap().to_string();
    assert_eq!(task["status"], "planning");
    assert_eq!(task["useWorktree"], 0, "发起选项应持久化到任务");

    // 非法转移：planning → done
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "done" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 409);

    // planning → ready
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "ready" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(v["status"], "ready");

    // 用户不能手动认领（ready → in_progress 仅调度器）
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "in_progress" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 403);

    // 邀请 member
    let member = register(&app, "member1").await;
    let (s, inv) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/invitations"))
                .set_json(json!({ "role": "member" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let code = inv["code"].as_str().unwrap();
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post().uri(&format!("/api/v1/invitations/{code}/accept")),
            &member,
        ),
    )
    .await;
    assert_eq!(s, 200);
    // 一次性码失效
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post().uri(&format!("/api/v1/invitations/{code}/accept")),
            &member,
        ),
    )
    .await;
    assert_eq!(s, 409);

    // member 可建卡、不可删工作区
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({ "boardId": board, "title": "member 建的卡" })),
            &member,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::delete().uri(&format!("/api/v1/workspaces/{ws}")),
            &member,
        ),
    )
    .await;
    assert_eq!(s, 403);

    // 事件时间线：task.created 在 task.moved 之前（钉住顺序）
    let events = fux::server::events::list_after(&ctx.state.db, &tid, 0)
        .await
        .unwrap();
    let kinds: Vec<&str> = events.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(kinds[0], "task.created");
    assert!(kinds.contains(&"task.moved"));
    assert!(events.windows(2).all(|w| w[0].seq < w[1].seq), "seq 单调");
}

#[actix_web::test]
async fn review_rework_archive_loop() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "owner2").await;
    let (_ws, board) = create_ws(&app, &owner).await;
    let (_, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({ "boardId": board, "title": "闭环任务" })),
            &owner,
        ),
    )
    .await;
    let tid = task["id"].as_str().unwrap().to_string();

    // 模拟智能体/系统推进：ready → in_progress → review
    let actor = "system";
    fux::server::domain::move_task(&ctx.state, &tid, "ready", actor, Default::default())
        .await
        .unwrap();
    fux::server::domain::move_task(&ctx.state, &tid, "in_progress", actor, Default::default())
        .await
        .unwrap();
    fux::server::domain::move_task(&ctx.state, &tid, "review", actor, Default::default())
        .await
        .unwrap();

    // 未合并且未人工确认 → 不可批准
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "done" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 409);

    // admin 人工确认合并 → 批准
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "done", "manualConfirm": true })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["status"], "done");

    // 已完成任务评论 → 返工回待办（T7）
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/comments"))
                .set_json(json!({ "text": "还有问题，请返工" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(v["status"], "ready");

    // 再走到 done → 归档
    fux::server::domain::move_task(&ctx.state, &tid, "in_progress", actor, Default::default())
        .await
        .unwrap();
    fux::server::domain::move_task(&ctx.state, &tid, "review", actor, Default::default())
        .await
        .unwrap();
    sqlx::query("UPDATE tasks SET pr_state = 'merged' WHERE id = ?")
        .bind(&tid)
        .execute(&ctx.state.db)
        .await
        .unwrap();
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "done" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "检测到合并后可直接批准: {v}");
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post().uri(&format!("/api/v1/tasks/{tid}/archive")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(v["status"], "archived");
}

/// 端到端：mock agent 认领 → 执行 → git 交付 → review → 批准。
#[actix_web::test]
async fn e2e_mock_agent_delivery() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "owner3").await;
    let (ws, board) = create_ws(&app, &owner).await;

    // 本地 git 项目
    let repo = ctx._dir.path().join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    for args in [
        vec!["init", "-b", "main"],
        vec!["config", "user.email", "t@t"],
        vec!["config", "user.name", "t"],
    ] {
        let out = std::process::Command::new("git")
            .args(&args)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    std::fs::write(repo.join("a.txt"), "hello").unwrap();
    for args in [vec!["add", "-A"], vec!["commit", "-m", "init"]] {
        let out = std::process::Command::new("git")
            .args(&args)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(out.status.success());
    }

    let (_, project) = call(&app, auth(test::TestRequest::post().uri(&format!("/api/v1/workspaces/{ws}/projects"))
        .set_json(json!({ "name": "本地仓库", "kind": "local", "localPath": repo.to_string_lossy() })), &owner)).await;
    let pid = project["id"].as_str().unwrap().to_string();

    // CLI 条目指向测试 mock 二进制 + 智能体
    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let (_, cli) = call(&app, auth(test::TestRequest::post().uri("/api/v1/cli-entries")
        .set_json(json!({ "workspaceId": ws, "name": "MockTest", "command": mock_bin, "args": [] })), &owner)).await;
    let cli_id = cli["id"].as_str().unwrap().to_string();
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(
                    json!({ "name": "测试智能体", "cliEntryId": cli_id, "policy": "full_auto" }),
                ),
            &owner,
        ),
    )
    .await;
    let aid = agent["id"].as_str().unwrap().to_string();

    let (_, task) = call(&app, auth(test::TestRequest::post().uri("/api/v1/tasks")
        .set_json(json!({ "boardId": board, "title": "端到端任务", "content": "请写一个文件", "projectId": pid, "assigneeAgentId": aid, "useWorktree": false })), &owner)).await;
    let tid = task["id"].as_str().unwrap().to_string();
    call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "ready" })),
            &owner,
        ),
    )
    .await;

    scheduler::spawn(ctx.state.clone());

    // 等待自动认领 → 执行 → review（无 remote → 本地合并模式）
    let mut status = String::new();
    for _ in 0..80 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let t = fux::server::domain::load_task(&ctx.state, &tid)
            .await
            .unwrap();
        status = t.status.clone();
        if status == "review" || status == "blocked" {
            break;
        }
    }
    assert_eq!(status, "review", "mock agent 应完成并进入审核");
    let t = fux::server::domain::load_task(&ctx.state, &tid)
        .await
        .unwrap();
    assert_eq!(
        t.pr_state.as_deref(),
        Some("local"),
        "无 remote → 本地合并模式"
    );
    assert!(t.branch.as_deref().unwrap_or("").starts_with("fux/task-"));

    // 时间线关键事件顺序：run.started < agent.message < pr.linked < task.moved(review)
    let events = fux::server::events::list_after(&ctx.state.db, &tid, 0)
        .await
        .unwrap();
    let kinds: Vec<&str> = events.iter().map(|e| e.kind.as_str()).collect();
    let pos = |k: &str| {
        kinds
            .iter()
            .position(|x| *x == k)
            .unwrap_or_else(|| panic!("缺少事件 {k}, 实际: {kinds:?}"))
    };
    assert!(pos("run.started") < pos("agent.message"));
    assert!(pos("agent.message") < pos("tool.call"));
    assert!(pos("pr.linked") < kinds.len());
    assert!(kinds.contains(&"task.moved"));

    // 选择项目目录执行时，mock 产出直接落在原仓库，且不创建 worktree
    let wt = repo.clone();
    assert!(wt.join("demo.txt").exists(), "mock 应写入项目目录 demo.txt");
    assert!(
        !fux::git::worktree_dir(&ctx.state.data_dir, &tid).exists(),
        "不使用 worktree 时不应创建隔离目录"
    );
    let current_branch = std::process::Command::new("git")
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .current_dir(&wt)
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&current_branch.stdout).trim(),
        t.branch.as_deref().unwrap(),
        "项目目录应切换到任务分支"
    );
    let log = std::process::Command::new("git")
        .args(["log", "--oneline"])
        .current_dir(&wt)
        .output()
        .unwrap();
    assert!(
        String::from_utf8_lossy(&log.stdout).contains("fux(task)"),
        "应有交付提交"
    );

    // 人工确认批准 → done；评论返工 → ready
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "done", "manualConfirm": true })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/comments"))
                .set_json(json!({ "text": "返工" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(v["status"], "ready");
}

/// 审核阶段手动推送工作流交付分支，并返回 PR/MR 创建页链接。
#[actix_web::test]
async fn review_push_updates_delivery_and_returns_create_url() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "push-owner").await;
    let (ws, board) = create_ws(&app, &owner).await;
    let git = |args: &[&str], dir: Option<&std::path::Path>| {
        let mut command = std::process::Command::new("git");
        command.args(args);
        if let Some(dir) = dir {
            command.current_dir(dir);
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        output
    };

    let bare = ctx._dir.path().join("push-remote.git");
    git(&["init", "--bare", &bare.to_string_lossy()], None);
    let seed = ctx._dir.path().join("push-seed");
    std::fs::create_dir_all(&seed).unwrap();
    for args in [
        vec!["init", "-b", "main"],
        vec!["config", "user.email", "test@example.com"],
        vec!["config", "user.name", "test"],
    ] {
        git(&args, Some(&seed));
    }
    std::fs::write(seed.join("README.md"), "demo").unwrap();
    git(&["add", "-A"], Some(&seed));
    git(&["commit", "-m", "init"], Some(&seed));
    git(
        &["remote", "add", "origin", &bare.to_string_lossy()],
        Some(&seed),
    );
    git(&["push", "-u", "origin", "main"], Some(&seed));

    let (_, project) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/projects"))
                .set_json(json!({
                    "name": "远程项目",
                    "kind": "git",
                    "remoteUrl": "https://github.com/example/fux-test.git"
                })),
            &owner,
        ),
    )
    .await;
    let pid = project["id"].as_str().unwrap().to_string();
    let (_, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({ "boardId": board, "title": "手动推送", "projectId": pid })),
            &owner,
        ),
    )
    .await;
    let tid = task["id"].as_str().unwrap().to_string();
    let branch = task["branch"].as_str().unwrap().to_string();
    assert_eq!(task["useWorktree"], 1, "未填写时应默认创建独立 worktree");
    fux::server::domain::move_task(&ctx.state, &tid, "ready", "system", Default::default())
        .await
        .unwrap();
    fux::server::domain::move_task(
        &ctx.state,
        &tid,
        "in_progress",
        "system",
        Default::default(),
    )
    .await
    .unwrap();
    fux::server::domain::move_task(&ctx.state, &tid, "review", "system", Default::default())
        .await
        .unwrap();

    let workdir = fux::git::stage_worktree_dir(&ctx.state.data_dir, &tid, "dev");
    std::fs::create_dir_all(&workdir).unwrap();
    for args in [
        vec!["init", "-b", "main"],
        vec!["config", "user.email", "test@example.com"],
        vec!["config", "user.name", "test"],
    ] {
        git(&args, Some(&workdir));
    }
    std::fs::write(workdir.join("demo.txt"), "ready to push").unwrap();
    git(&["add", "-A"], Some(&workdir));
    git(&["commit", "-m", "delivery"], Some(&workdir));
    git(&["checkout", "-b", &branch], Some(&workdir));
    git(
        &["remote", "add", "origin", &bare.to_string_lossy()],
        Some(&workdir),
    );
    git(
        &[
            "config",
            &format!("url.{}.insteadOf", bare.to_string_lossy()),
            "https://github.com/example/fux-test.git",
        ],
        Some(&workdir),
    );

    let run_id = fux::new_id();
    sqlx::query(
        "INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, project_id, branch, status, started_at, ended_at) \
         VALUES (?,?,?,?,0,'dev',?,?,'finished',?,?)",
    )
    .bind(&run_id)
    .bind(&tid)
    .bind("cli-mock")
    .bind("local")
    .bind(&pid)
    .bind(&branch)
    .bind(fux::now())
    .bind(fux::now())
    .execute(&ctx.state.db)
    .await
    .unwrap();
    let delivery_id = fux::new_id();
    sqlx::query(
        "INSERT INTO deliveries (id, task_id, project_id, node_key, branch, pr_state) VALUES (?,?,?,'dev',?,'local')",
    )
    .bind(&delivery_id)
    .bind(&tid)
    .bind(&pid)
    .bind(&branch)
    .execute(&ctx.state.db)
    .await
    .unwrap();

    let (s, result) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/push"))
                .set_json(json!({ "deliveryId": delivery_id })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{result}");
    assert_eq!(
        result["prUrl"].as_str().unwrap(),
        format!("https://github.com/example/fux-test/compare/main...{branch}?expand=1")
    );
    assert_eq!(result["task"]["prState"], "open");
    assert_eq!(result["deliveries"][0]["prState"], "open");
    let remote_head = git(
        &[
            "--git-dir",
            &bare.to_string_lossy(),
            "rev-parse",
            "--verify",
            &format!("refs/heads/{branch}"),
        ],
        None,
    );
    assert!(
        !String::from_utf8_lossy(&remote_head.stdout)
            .trim()
            .is_empty()
    );
}

/// 工作流：DAG 校验、两节点自动推进、多节点 Run、交付、返工。
#[actix_web::test]
async fn workflow_dag_run_and_rewind() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "wf-owner").await;
    let (ws, _board) = create_ws(&app, &owner).await;

    let repo = ctx._dir.path().join("wfrepo");
    std::fs::create_dir_all(&repo).unwrap();
    for args in [
        vec!["init", "-b", "main"],
        vec!["config", "user.email", "t@t"],
        vec!["config", "user.name", "t"],
    ] {
        let out = std::process::Command::new("git")
            .args(&args)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(out.status.success());
    }
    std::fs::write(repo.join("a.txt"), "hello").unwrap();
    for args in [vec!["add", "-A"], vec!["commit", "-m", "init"]] {
        assert!(
            std::process::Command::new("git")
                .args(&args)
                .current_dir(&repo)
                .output()
                .unwrap()
                .status
                .success()
        );
    }
    let (_, project) = call(&app, auth(test::TestRequest::post().uri(&format!("/api/v1/workspaces/{ws}/projects"))
        .set_json(json!({ "name": "WF 仓库", "kind": "local", "localPath": repo.to_string_lossy() })), &owner)).await;
    let pid = project["id"].as_str().unwrap().to_string();

    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let (_, cli) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/cli-entries")
                .set_json(
                    json!({ "workspaceId": ws, "name": "MockWF", "command": mock_bin, "args": [] }),
                ),
            &owner,
        ),
    )
    .await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(
                    json!({ "name": "WF 智能体", "cliEntryId": cli["id"], "policy": "full_auto" }),
                ),
            &owner,
        ),
    )
    .await;
    let aid = agent["id"].as_str().unwrap().to_string();

    // 循环依赖必须被拒绝
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/workflows"))
                .set_json(json!({ "name": "坏流程", "stages": [
            { "key": "a", "name": "A", "agentId": aid, "dependsOn": ["b"] },
            { "key": "b", "name": "B", "agentId": aid, "dependsOn": ["a"] }
        ] })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 400, "循环依赖应被拒绝");

    // 两节点串行（同项目）+ 发起变量 + 节点级重试
    let (s, wf) = call(&app, auth(test::TestRequest::post().uri(&format!("/api/v1/workspaces/{ws}/workflows"))
        .set_json(json!({
            "name": "设计→开发",
            "variables": [
                { "key": "goal", "label": "目标", "required": true },
                { "key": "mode", "label": "模式", "default": "fast", "options": ["fast", "safe"] }
            ],
            "stages": [
                { "key": "design", "name": "设计", "agentId": aid, "projectId": pid, "maxRetries": 1 },
                { "key": "dev", "name": "开发", "agentId": aid, "projectId": pid, "dependsOn": ["design"], "maxRetries": 0 }
            ]
        })), &owner)).await;
    assert_eq!(s, 200, "{wf}");
    let wfid = wf["id"].as_str().unwrap().to_string();

    // 必填变量缺失时必须拒绝
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workflows/{wfid}/run"))
                .set_json(json!({ "title": "工作流任务", "content": "按流程实现" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 400, "缺少必填变量应被拒绝");

    // 入口发起 → 变量渲染后直接 ready
    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workflows/{wfid}/run"))
                .set_json(json!({
                    "title": "实现 {{goal}}",
                    "content": "模式：{{mode}}",
                    "tags": ["wf-{{mode}}"],
                    "variables": { "goal": "登录" },
                    "useWorktree": false
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{task}");
    let tid = task["id"].as_str().unwrap().to_string();
    assert_eq!(task["status"], "ready");
    assert_eq!(task["title"], "实现 登录");
    assert_eq!(task["content"], "模式：fast");
    assert_eq!(task["tags"].as_str(), Some(r#"["wf-fast"]"#));
    assert_eq!(task["useWorktree"], 0, "工作流发起选项应持久化到任务");
    let saved_inputs: serde_json::Value =
        serde_json::from_str(task["workflowInputs"].as_str().unwrap()).unwrap();
    assert_eq!(saved_inputs["goal"], "登录");
    assert_eq!(saved_inputs["mode"], "fast");

    scheduler::spawn(ctx.state.clone());

    let mut status = String::new();
    for _ in 0..120 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        status = fux::server::domain::load_task(&ctx.state, &tid)
            .await
            .unwrap()
            .status;
        if status == "review" || status == "blocked" {
            break;
        }
    }
    assert_eq!(status, "review", "工作流节点应全部完成并进入审核");

    let runs = sqlx::query_as::<_, fux::server::models::Run>(
        "SELECT * FROM runs WHERE task_id = ? ORDER BY started_at",
    )
    .bind(&tid)
    .fetch_all(&ctx.state.db)
    .await
    .unwrap();
    let keys: Vec<&str> = runs.iter().filter_map(|r| r.stage_key.as_deref()).collect();
    assert!(
        keys.contains(&"design") && keys.contains(&"dev"),
        "两个节点都应执行: {keys:?}"
    );
    assert!(
        runs.iter().all(|r| r.status == "finished"),
        "节点应全部成功"
    );
    assert!(
        runs.iter().all(|r| r.head_sha.is_some()),
        "应记录节点产物 commit: {:?}",
        runs.iter()
            .map(|r| (&r.stage_key, &r.status, &r.head_sha, &r.branch))
            .collect::<Vec<_>>()
    );

    let deliveries = sqlx::query_as::<_, fux::server::models::Delivery>(
        "SELECT * FROM deliveries WHERE task_id = ?",
    )
    .bind(&tid)
    .fetch_all(&ctx.state.db)
    .await
    .unwrap();
    assert_eq!(deliveries.len(), 1, "同项目汇点应生成一条交付");
    assert_eq!(deliveries[0].node_key, "dev");
    assert_eq!(deliveries[0].pr_state.as_deref(), Some("local"));
    assert!(
        !fux::git::stage_worktree_dir(&ctx.state.data_dir, &tid, "dev").exists(),
        "选择项目目录执行时不应创建工作流节点 worktree"
    );

    let events = fux::server::events::list_after(&ctx.state.db, &tid, 0)
        .await
        .unwrap();
    let kinds: Vec<&str> = events.iter().map(|e| e.kind.as_str()).collect();
    for k in [
        "workflow.started",
        "workflow.stage_completed",
        "workflow.completed",
    ] {
        assert!(kinds.contains(&k), "缺少事件 {k}: {kinds:?}");
    }

    // 驳回返工：只重置汇点节点，重跑后重新进入审核
    let old_dev_run = runs
        .iter()
        .find(|r| r.stage_key.as_deref() == Some("dev"))
        .unwrap()
        .id
        .clone();
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "ready", "reason": "请调整实现" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "驳回应成功: {v}");
    for _ in 0..120 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        status = fux::server::domain::load_task(&ctx.state, &tid)
            .await
            .unwrap()
            .status;
        if status == "review" || status == "blocked" {
            break;
        }
    }
    assert_eq!(status, "review", "驳回后应重跑汇点节点并回到审核");
    let new_dev_run: String = sqlx::query_scalar(
        "SELECT id FROM runs WHERE task_id = ? AND stage_key = 'dev' ORDER BY started_at DESC LIMIT 1",
    )
    .bind(&tid)
    .fetch_one(&ctx.state.db)
    .await
    .unwrap();
    assert_ne!(old_dev_run, new_dev_run, "汇点节点应生成新的 Run");
    let delivery_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM deliveries WHERE task_id = ?")
            .bind(&tid)
            .fetch_one(&ctx.state.db)
            .await
            .unwrap();
    assert_eq!(delivery_count, 1, "重跑后应重新生成一条交付");

    // 从 design 返工：重置该节点及下游
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/rewind"))
                .set_json(json!({ "fromStage": "design" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{v}");
    assert!(
        matches!(v["status"].as_str(), Some("ready") | Some("in_progress")),
        "返工后应重新排队或已被调度器认领: {v}"
    );

    // 重新跑完后可人工确认批准
    for _ in 0..120 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        status = fux::server::domain::load_task(&ctx.state, &tid)
            .await
            .unwrap()
            .status;
        if status == "review" || status == "blocked" {
            break;
        }
    }
    assert_eq!(status, "review");
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "done", "manualConfirm": true })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "全部交付已人工确认后可批准");
}

/// 子工作流：发起时嵌入快照并合并变量，执行时父容器等待内部汇点后继续。
#[actix_web::test]
async fn workflow_subworkflow_runs_with_container_barrier() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "subwf-owner").await;
    let (ws, _board) = create_ws(&app, &owner).await;

    let repo = ctx._dir.path().join("subwfrepo");
    std::fs::create_dir_all(&repo).unwrap();
    for args in [
        vec!["init", "-b", "main"],
        vec!["config", "user.email", "t@t"],
        vec!["config", "user.name", "t"],
    ] {
        let out = std::process::Command::new("git")
            .args(&args)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(out.status.success());
    }
    std::fs::write(repo.join("a.txt"), "hello").unwrap();
    for args in [vec!["add", "-A"], vec!["commit", "-m", "init"]] {
        assert!(
            std::process::Command::new("git")
                .args(&args)
                .current_dir(&repo)
                .output()
                .unwrap()
                .status
                .success()
        );
    }
    let (_, project) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/projects"))
                .set_json(json!({
                    "name": "子流程仓库",
                    "kind": "local",
                    "localPath": repo.to_string_lossy()
                })),
            &owner,
        ),
    )
    .await;
    let pid = project["id"].as_str().unwrap().to_string();
    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let (_, cli) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/cli-entries")
                .set_json(json!({
                    "workspaceId": ws,
                    "name": "MockSubWF",
                    "command": mock_bin,
                    "args": []
                })),
            &owner,
        ),
    )
    .await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(json!({
                    "name": "子流程智能体",
                    "cliEntryId": cli["id"],
                    "policy": "full_auto"
                })),
            &owner,
        ),
    )
    .await;
    let aid = agent["id"].as_str().unwrap().to_string();

    let (_, child) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/workflows"))
                .set_json(json!({
                    "name": "接口子流程",
                    "variables": [{ "key": "module", "label": "模块", "required": true }],
                    "lanes": [{ "id": "child-lane", "name": "子流程阶段" }],
                    "stages": [
                        { "key": "child-a", "name": "编码", "kind": "agent", "laneId": "child-lane", "agentId": aid, "projectId": pid },
                        { "key": "child-b", "name": "审查", "kind": "agent", "laneId": "child-lane", "agentId": aid, "projectId": pid, "dependsOn": ["child-a"] }
                    ]
                })),
            &owner,
        ),
    )
    .await;
    let child_id = child["id"].as_str().unwrap().to_string();
    let (_, parent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/workflows"))
                .set_json(json!({
                    "name": "父流程",
                    "lanes": [
                        { "id": "lane-plan", "name": "规划" },
                        { "id": "lane-build", "name": "交付" }
                    ],
                    "stages": [
                        { "key": "plan", "name": "规划", "kind": "agent", "laneId": "lane-plan", "agentId": aid, "projectId": pid },
                        { "key": "sub", "name": "子流程", "kind": "workflow", "laneId": "lane-build", "workflowId": child_id, "expanded": false, "dependsOn": ["plan"] },
                        { "key": "after", "name": "验收", "kind": "agent", "laneId": "lane-build", "agentId": aid, "projectId": pid, "dependsOn": ["sub"] }
                    ]
                })),
            &owner,
        ),
    )
    .await;
    let parent_id = parent["id"].as_str().unwrap().to_string();

    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workflows/{parent_id}/run"))
                .set_json(json!({ "title": "缺少变量" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 400, "子工作流必填变量应参与发起校验");

    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workflows/{parent_id}/run"))
                .set_json(json!({
                    "title": "实现 {{module}}",
                    "variables": { "module": "billing" }
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{task}");
    let tid = task["id"].as_str().unwrap().to_string();
    let snapshot: serde_json::Value =
        serde_json::from_str(task["workflowSnapshot"].as_str().unwrap()).unwrap();
    assert_eq!(snapshot["lanes"].as_array().unwrap().len(), 2);
    assert_eq!(
        snapshot["stages"][1]["subworkflow"]["stages"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::delete().uri(&format!("/api/v1/workflows/{child_id}")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 400, "被子流程引用的模板不能删除");

    scheduler::spawn(ctx.state.clone());
    let mut status = String::new();
    for _ in 0..160 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        status = fux::server::domain::load_task(&ctx.state, &tid)
            .await
            .unwrap()
            .status;
        if status == "review" || status == "blocked" {
            break;
        }
    }
    assert_eq!(status, "review", "子工作流应全部完成并进入审核");
    let runs = sqlx::query_as::<_, fux::server::models::Run>(
        "SELECT * FROM runs WHERE task_id = ? ORDER BY started_at",
    )
    .bind(&tid)
    .fetch_all(&ctx.state.db)
    .await
    .unwrap();
    let keys: HashSet<&str> = runs
        .iter()
        .filter_map(|run| run.stage_key.as_deref())
        .collect();
    assert_eq!(
        keys,
        HashSet::from(["plan", "sub", "sub--child-a", "sub--child-b", "after"])
    );
    assert!(runs.iter().all(|run| run.status == "finished"));
    let events = fux::server::events::list_after(&ctx.state.db, &tid, 0)
        .await
        .unwrap();
    let kinds: Vec<&str> = events.iter().map(|event| event.kind.as_str()).collect();
    assert!(kinds.contains(&"workflow.subworkflow_started"));
    assert!(kinds.contains(&"workflow.subworkflow_completed"));
}

/// 突然中断：自动重试 ≤2 次后阻塞。
#[actix_web::test]
async fn e2e_interrupt_retry_then_block() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "owner4").await;
    let (ws, board) = create_ws(&app, &owner).await;
    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let (_, cli) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/cli-entries")
                .set_json(json!({ "workspaceId": ws, "name": "MockFail", "command": mock_bin })),
            &owner,
        ),
    )
    .await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(
                    json!({ "name": "失败智能体", "cliEntryId": cli["id"].as_str().unwrap() }),
                ),
            &owner,
        ),
    )
    .await;
    let aid = agent["id"].as_str().unwrap().to_string();
    let (_, task) = call(&app, auth(test::TestRequest::post().uri("/api/v1/tasks")
        .set_json(json!({ "boardId": board, "title": "中断任务", "content": "FAIL 模拟崩溃", "assigneeAgentId": aid })), &owner)).await;
    let tid = task["id"].as_str().unwrap().to_string();
    call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/tasks/{tid}/transition"))
                .set_json(json!({ "to": "ready" })),
            &owner,
        ),
    )
    .await;
    scheduler::spawn(ctx.state.clone());

    let mut status = String::new();
    for _ in 0..100 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let t = fux::server::domain::load_task(&ctx.state, &tid)
            .await
            .unwrap();
        status = t.status.clone();
        if status == "blocked" {
            break;
        }
    }
    assert_eq!(status, "blocked", "中断重试耗尽后应阻塞");
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM runs WHERE task_id = ?")
        .bind(&tid)
        .fetch_one(&ctx.state.db)
        .await
        .unwrap();
    assert_eq!(runs, 3, "1 次原始 + 2 次自动重试");
    // 每个 run 都应记录真实 ACP 会话 id（session_started 建立即落库），
    // 且重试 run 续接的是同一个会话（session/load）
    let sids: Vec<Option<String>> =
        sqlx::query_scalar("SELECT acp_session_id FROM runs WHERE task_id = ? ORDER BY started_at")
            .bind(&tid)
            .fetch_all(&ctx.state.db)
            .await
            .unwrap();
    assert_eq!(sids.len(), 3, "应取到 3 个 run 的会话 id");
    let first = sids[0].clone().expect("run 应记录 ACP 会话 id");
    assert!(!first.is_empty(), "会话 id 不应为空");
    for s in &sids[1..] {
        assert_eq!(
            s.as_deref(),
            Some(first.as_str()),
            "重试 run 应续接同一 ACP 会话"
        );
    }
    let t = fux::server::domain::load_task(&ctx.state, &tid)
        .await
        .unwrap();
    assert!(t.block_reason.unwrap_or_default().contains("运行失败"));
}

/// 质量阀：连续相同工具调用 → 熔断阻塞（不自动重试）。
#[actix_web::test]
async fn watchdog_loop_trip() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "owner5").await;
    let (ws, board) = create_ws(&app, &owner).await;
    let (_, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({ "boardId": board, "title": "循环任务" })),
            &owner,
        ),
    )
    .await;
    let tid = task["id"].as_str().unwrap().to_string();

    // 伪造运行中状态 + 相同工具调用
    let run_id = fux::new_id();
    sqlx::query("UPDATE tasks SET status = 'in_progress', lease_run_id = ?, lease_expires_at = ? WHERE id = ?")
        .bind(&run_id).bind(fux::server::gitflow::lease_deadline()).bind(&tid).execute(&ctx.state.db).await.unwrap();
    let agent_id = fux::new_id();
    sqlx::query(
        "INSERT INTO agents (id, workspace_id, name, cli_entry_id) VALUES (?,?,?, 'cli-mock')",
    )
    .bind(&agent_id)
    .bind(&ws)
    .bind("循环智能体")
    .execute(&ctx.state.db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO runs (id, task_id, agent_id, node_id, status, last_event_at) VALUES (?,?,?,?, 'running', ?)")
        .bind(&run_id).bind(&tid).bind(&agent_id).bind("local").bind(fux::now()).execute(&ctx.state.db).await.unwrap();
    for i in 0..5 {
        fux::server::events::append(&ctx.state.db, &ctx.state.broadcast, &tid, "tool.call", "agent:x", Some(&run_id),
            json!({ "toolCallId": format!("c{i}"), "title": "读同一文件", "kind": "read", "rawInput": { "path": "same.txt" } })).await.unwrap();
    }

    // 5 次不再触发（给“重复确认/重读文件”留余量）
    watchdog::scan_once(&ctx.state).await.unwrap();
    let t = fux::server::domain::load_task(&ctx.state, &tid)
        .await
        .unwrap();
    assert_eq!(t.status, "in_progress", "5 次相同调用不应熔断");

    for i in 5..10 {
        fux::server::events::append(&ctx.state.db, &ctx.state.broadcast, &tid, "tool.call", "agent:x", Some(&run_id),
            json!({ "toolCallId": format!("c{i}"), "title": "读同一文件", "kind": "read", "rawInput": { "path": "same.txt" } })).await.unwrap();
    }

    watchdog::scan_once(&ctx.state).await.unwrap();
    let t = fux::server::domain::load_task(&ctx.state, &tid)
        .await
        .unwrap();
    assert_eq!(t.status, "blocked");
    assert!(
        t.block_reason
            .unwrap_or_default()
            .contains("质量阀熔断 [loop]")
    );
    let kinds: Vec<String> = fux::server::events::list_after(&ctx.state.db, &tid, 0)
        .await
        .unwrap()
        .into_iter()
        .map(|e| e.kind)
        .collect();
    assert!(kinds.contains(&"watchdog.loop".to_string()));
}

/// AI 助理：多会话 CRUD + mock 智能体流式对话。
#[actix_web::test]
async fn assistant_sessions_and_chat() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "assistant-owner").await;
    let (ws, _board) = create_ws(&app, &owner).await;

    // 无智能体：拒绝且不产生会话
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/assistant/chat")
                .set_json(json!({ "workspaceId": ws, "message": "你好" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 400, "没有智能体时应提示先创建");
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/workspaces/{ws}/assistant/sessions")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(v.as_array().unwrap().len(), 0, "失败请求不应留下空会话");

    // mock 智能体
    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let (_, cli) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/cli-entries")
                .set_json(json!({ "workspaceId": ws, "name": "MockAssistant", "command": mock_bin, "args": [] })),
            &owner,
        ),
    )
    .await;
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(
                    json!({ "name": "助理", "cliEntryId": cli["id"], "policy": "full_auto" }),
                ),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);

    // 流式对话：首个事件返回 session
    let (s, body) = call_text(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/assistant/chat")
                .set_json(json!({ "workspaceId": ws, "message": "总结当前看板" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "chat: {body}");
    assert!(body.contains("\"type\":\"chunk\""), "应有流式分片: {body}");
    let first = body
        .lines()
        .find(|l| l.starts_with("data: "))
        .expect("缺少 SSE 事件");
    let ev: Value = serde_json::from_str(first.trim_start_matches("data: ")).unwrap();
    let sid = ev["sessionId"]
        .as_str()
        .expect("缺少 sessionId")
        .to_string();

    // 同一会话第二条消息应复用常驻 ACP 连接，而不是重新冷启动
    let (s, body2) = call_text(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/assistant/chat")
                .set_json(json!({ "workspaceId": ws, "message": "第二个问题", "sessionId": sid })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "second chat: {body2}");
    assert!(
        body2.contains("\"type\":\"chunk\""),
        "复用会话应有流式分片: {body2}"
    );
    assert!(body2.contains("复用已有会话"), "应复用连接: {body2}");
    assert!(
        !body2.contains("正在创建会话"),
        "不应重新创建 ACP 会话: {body2}"
    );
    assert!(
        body2.contains("\"type\":\"thought\""),
        "应转发思考过程: {body2}"
    );
    assert!(
        body2.contains("\"type\":\"tool\""),
        "应转发工具调用: {body2}"
    );

    // 会话列表与消息
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/workspaces/{ws}/assistant/sessions")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let list = v.as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["id"].as_str(), Some(sid.as_str()));
    assert!(list[0]["messageCount"].as_i64().unwrap_or(0) >= 2);

    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/assistant/sessions/{sid}/messages")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let msgs = v.as_array().unwrap();
    assert_eq!(msgs[0]["role"], "user");
    assert!(msgs.iter().any(|m| m["role"] == "assistant"));
    let process = msgs
        .iter()
        .find(|m| m["role"] == "process")
        .expect("应有执行过程");
    let p: Value = serde_json::from_str(process["content"].as_str().unwrap()).unwrap();
    assert!(p["thoughts"].as_str().unwrap().contains("分析任务"));
    assert!(
        p["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["title"].as_str().unwrap().contains("编辑"))
    );

    // 从第一条用户消息创建分支，只复制该消息及之前的上下文
    let branch_point = msgs[0]["id"].as_i64().unwrap();
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/assistant/sessions/{sid}/branch"))
                .set_json(json!({ "messageId": branch_point })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "创建分支: {v}");
    let branch_id = v["id"].as_str().unwrap().to_string();
    assert_ne!(branch_id, sid);

    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/workspaces/{ws}/assistant/sessions")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let list = v.as_array().unwrap();
    assert_eq!(list.len(), 2);
    let branch = list.iter().find(|s| s["id"] == branch_id).unwrap();
    assert_eq!(branch["parentSessionId"], sid);
    assert_eq!(branch["branchMessageId"], branch_point);
    assert_eq!(branch["messageCount"], 1);

    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::get()
                .uri(&format!("/api/v1/assistant/sessions/{branch_id}/messages")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let branch_msgs = v.as_array().unwrap();
    assert_eq!(branch_msgs.len(), 1);
    assert_eq!(branch_msgs[0]["content"], msgs[0]["content"]);

    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/assistant/sessions/{sid}/branch"))
                .set_json(json!({ "messageId": branch_point + 100000 })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 400, "不存在的消息不能作为分支点");

    let outsider = register(&app, "assistant-outsider").await;
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/assistant/sessions/{sid}/branch"))
                .set_json(json!({ "messageId": branch_point })),
            &outsider,
        ),
    )
    .await;
    assert_eq!(s, 403, "非工作区成员不能创建分支");

    // 生成结束后状态应为 false（页面刷新/离开后据此停止轮询）
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/assistant/sessions/{sid}/status")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(v["generating"], false);

    // 重命名与删除
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::patch()
                .uri(&format!("/api/v1/assistant/sessions/{sid}"))
                .set_json(json!({ "title": "看板总结" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::delete().uri(&format!("/api/v1/assistant/sessions/{sid}")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);

    // 原会话删除后，独立复制的分支会话仍保留
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::get()
                .uri(&format!("/api/v1/assistant/sessions/{branch_id}/messages")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(v.as_array().unwrap().len(), 1);
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::delete().uri(&format!("/api/v1/assistant/sessions/{branch_id}")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);

    let (_, v) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/workspaces/{ws}/assistant/sessions")),
            &owner,
        ),
    )
    .await;
    assert_eq!(v.as_array().unwrap().len(), 0);
}

#[actix_web::test]
async fn nodes_pair_approve_overview_and_delete() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "nodes1").await;
    let (_ws, board) = create_ws(&app, &owner).await;
    let outsider = register(&app, "nodes-outsider").await;
    let (_, me) = call(
        &app,
        auth(test::TestRequest::get().uri("/api/v1/me"), &owner),
    )
    .await;
    let owner_id = me["id"].as_str().unwrap();

    let (s, pairing) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/nodes/pairing-codes")
                .set_json(json!({ "expiresHours": 24 })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "pairing code: {pairing}");
    let code = pairing["code"].as_str().unwrap();
    let (s, paired) = call(
        &app,
        test::TestRequest::post().uri("/api/v1/nodes/pair").set_json(json!({
            "code": code,
            "name": "远程验证节点",
            "capabilities": { "os": "windows", "clis": ["fux-mock-agent"], "projectPaths": [], "load": 0 },
        })),
    )
    .await;
    assert_eq!(s, 200, "pair: {paired}");
    let node_id = paired["nodeId"].as_str().unwrap();

    // 智能体可指定首选节点，并通过编辑清空为自动调度
    let (s, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{_ws}/agents"))
                .set_json(json!({
                    "name": "节点智能体",
                    "cliEntryId": "cli-mock",
                    "preferredNodeId": node_id,
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "create agent: {agent}");
    assert_eq!(agent["preferredNodeId"], node_id);
    let agent_id = agent["id"].as_str().unwrap();
    let (s, agent) = call(
        &app,
        auth(
            test::TestRequest::patch()
                .uri(&format!("/api/v1/agents/{agent_id}"))
                .set_json(json!({
                    "name": "节点智能体",
                    "cliEntryId": "cli-mock",
                    "preferredNodeId": "",
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "patch agent: {agent}");
    assert!(agent["preferredNodeId"].is_null());

    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post().uri("/api/v1/tasks").set_json(
                json!({ "boardId": board, "title": "节点运行状态验证", "content": "内容" }),
            ),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "create task: {task}");
    let task_id = task["id"].as_str().unwrap();
    sqlx::query("INSERT INTO runs (id, task_id, agent_id, node_id, status) VALUES ('node-run', ?, 'cli-mock', ?, 'running')")
        .bind(task_id)
        .bind(node_id)
        .execute(&ctx.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO task_events (task_id, seq, kind, actor, run_id, payload) VALUES (?, 99, 'auth_required', 'agent:cli-mock', 'node-run', ?)")
        .bind(task_id)
        .bind(json!({ "message": "401 Unauthorized" }).to_string())
        .execute(&ctx.state.db)
        .await
        .unwrap();

    let (s, listed) = call(
        &app,
        auth(test::TestRequest::get().uri("/api/v1/nodes"), &owner),
    )
    .await;
    assert_eq!(s, 200, "list nodes: {listed}");
    let node = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == node_id)
        .unwrap();
    assert_eq!(node["approved"], 1, "配对后应自动上线");
    assert_eq!(node["userId"], owner_id);
    assert_eq!(node["runningRuns"][0]["taskTitle"], "节点运行状态验证");
    assert_eq!(node["cliAuthRequired"], true);
    assert_eq!(node["cliAuthMessage"], "401 Unauthorized");
    assert!(node.get("token").is_none(), "节点令牌不可回传");

    // 节点归属配对用户，其他用户不可见、不可批准、不可删除
    let (s, listed) = call(
        &app,
        auth(test::TestRequest::get().uri("/api/v1/nodes"), &outsider),
    )
    .await;
    assert_eq!(s, 200);
    assert!(
        listed
            .as_array()
            .unwrap()
            .iter()
            .all(|node| node["id"] != node_id)
    );
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post().uri(&format!("/api/v1/nodes/{node_id}/approve")),
            &outsider,
        ),
    )
    .await;
    assert_eq!(s, 403);
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::delete().uri(&format!("/api/v1/nodes/{node_id}")),
            &outsider,
        ),
    )
    .await;
    assert_eq!(s, 403);

    // 非工作区成员不能把别人的节点设为首选节点
    let (other_ws, _) = create_ws(&app, &outsider).await;
    let (s, listed) = call(
        &app,
        auth(test::TestRequest::get().uri("/api/v1/nodes"), &outsider),
    )
    .await;
    assert_eq!(s, 200);
    let visible = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == node_id)
        .expect("工作区管理员应看到所有节点");
    assert_eq!(visible["ownerName"], "nodes1");
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{other_ws}/agents"))
                .set_json(json!({
                    "name": "越权智能体",
                    "cliEntryId": "cli-mock",
                    "preferredNodeId": node_id,
                })),
            &outsider,
        ),
    )
    .await;
    assert_eq!(s, 400);

    sqlx::query("UPDATE runs SET status = 'failed', stop_reason = 'interrupted', ended_at = ? WHERE id = 'node-run'")
        .bind(fux::now())
        .execute(&ctx.state.db)
        .await
        .unwrap();
    let (_, listed) = call(
        &app,
        auth(test::TestRequest::get().uri("/api/v1/nodes"), &owner),
    )
    .await;
    let node = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == node_id)
        .unwrap();
    assert_eq!(node["runningRuns"].as_array().unwrap().len(), 0);
    assert_eq!(node["recentError"]["stopReason"], "interrupted");

    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::delete().uri(&format!("/api/v1/nodes/{node_id}")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let (_, listed) = call(
        &app,
        auth(test::TestRequest::get().uri("/api/v1/nodes"), &owner),
    )
    .await;
    assert!(
        !listed
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["id"] == node_id)
    );

    let (s, _) = call(
        &app,
        test::TestRequest::post()
            .uri("/api/v1/nodes/pair")
            .set_json(json!({
                "code": code, "name": "重复配对", "capabilities": {},
            })),
    )
    .await;
    assert_eq!(s, 409, "配对码只能使用一次");
}

#[actix_web::test]
async fn cli_detect_reports_workspace_entries_and_enforces_rbac() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "detect1").await;
    let (ws, _) = create_ws(&app, &owner).await;
    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let (s, cli) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/cli-entries")
                .set_json(json!({ "workspaceId": &ws, "name": "自动探测 Mock", "command": mock_bin, "args": [] })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "create cli: {cli}");
    let cli_id = cli["id"].as_str().unwrap();
    let uri = format!("/api/v1/cli-entries/detect?workspaceId={ws}");

    let (s, v) = call(&app, auth(test::TestRequest::get().uri(&uri), &owner)).await;
    assert_eq!(s, 200, "detect: {v}");
    let results = v["results"].as_array().unwrap();
    let detected = results
        .iter()
        .find(|r| r["entryId"] == cli_id)
        .expect("自定义 CLI 应在探测结果中");
    assert_eq!(
        detected["available"], true,
        "mock CLI 应可自动探测: {detected}"
    );
    assert!(detected["path"].as_str().is_some());
    assert_eq!(v["total"].as_u64(), Some(results.len() as u64));
    assert!(v["availableCount"].as_u64().unwrap() >= 1);
    assert!(v["detectedAt"].as_str().is_some());

    sqlx::query("UPDATE nodes SET capabilities = '{}' WHERE id = 'local'")
        .execute(&ctx.state.db)
        .await
        .unwrap();
    let (s, v) = call(&app, auth(test::TestRequest::get().uri(&uri), &owner)).await;
    assert_eq!(s, 200);
    let detected = v["results"]
        .as_array()
        .unwrap()
        .iter()
        .find(|result| result["entryId"] == cli_id)
        .unwrap();
    assert_eq!(
        detected["available"], false,
        "节点未加载 CLI 时不应显示可用"
    );

    let outsider = register(&app, "detect2").await;
    let (s, _) = call(&app, auth(test::TestRequest::get().uri(&uri), &outsider)).await;
    assert_eq!(s, 403, "非成员不可探测工作区 CLI");
    let (s, _) = call(&app, test::TestRequest::get().uri(&uri)).await;
    assert_eq!(s, 401, "未登录不可探测 CLI");
}

#[actix_web::test]
async fn cli_models_probe_reads_acp_config_options() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "models1").await;
    let (ws, _) = create_ws(&app, &owner).await;
    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let (_, cli) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/cli-entries")
                .set_json(json!({ "workspaceId": ws, "name": "MockModels", "command": mock_bin, "args": [] })),
            &owner,
        ),
    )
    .await;
    let cli_id = cli["id"].as_str().unwrap().to_string();

    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/cli-entries/{cli_id}/models"))
                .set_json(json!({})),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "models: {v}");
    assert_eq!(v["available"], true, "mock CLI 应可探测: {v}");
    let models = v["catalog"]["models"].as_array().unwrap();
    assert_eq!(models.len(), 2, "应读取到 2 个模型: {v}");
    assert_eq!(models[0]["id"], "mock-fast");
    assert_eq!(v["catalog"]["currentModelId"], "mock-fast");
    assert_eq!(v["catalog"]["efforts"].as_array().unwrap().len(), 3);
}

#[actix_web::test]
async fn scheduler_waits_when_no_runtime_has_required_cli() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "wait-node").await;
    let (ws, board) = create_ws(&app, &owner).await;
    let (s, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(json!({ "name": "等待节点", "cliEntryId": "cli-mock" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{agent}");
    let agent_id = agent["id"].as_str().unwrap();
    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({
                    "boardId": board,
                    "title": "等待可用节点",
                    "assigneeAgentId": agent_id,
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{task}");
    let task_id = task["id"].as_str().unwrap().to_string();
    fux::server::domain::move_task(&ctx.state, &task_id, "ready", "system", Default::default())
        .await
        .unwrap();
    sqlx::query("UPDATE nodes SET conn_status = 'offline', capabilities = '{}' WHERE id = 'local'")
        .execute(&ctx.state.db)
        .await
        .unwrap();

    scheduler::spawn(ctx.state.clone());
    tokio::time::sleep(std::time::Duration::from_secs(3)).await;

    let task = fux::server::domain::load_task(&ctx.state, &task_id)
        .await
        .unwrap();
    assert_eq!(task.status, "ready", "无可用 runtime 时任务应保持等待");
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM runs WHERE task_id = ?")
        .bind(&task_id)
        .fetch_one(&ctx.state.db)
        .await
        .unwrap();
    assert_eq!(runs, 0, "不应在控制面创建本地执行 Run");
}

/// 会话恢复：CLI 声明 loadSession 时，带 resume_session_id 的 run 必须走 session/load
/// （返回请求的会话 id），而不是 session/new（mock 会返回 cwd）。
#[actix_web::test]
async fn runner_resumes_acp_session_when_supported() {
    use async_trait::async_trait;
    use fux::runner::{RunSink, RunSpec, execute};
    use std::sync::Mutex;

    struct TestSink {
        started: Mutex<Vec<String>>,
    }

    #[async_trait]
    impl RunSink for TestSink {
        async fn emit(&self, _kind: &str, _payload: Value) {}
        async fn permission(&self, _request: Value) -> String {
            "reject".into()
        }
        async fn heartbeat(&self, _turn_count: u32) {}
        async fn pending_guidance(&self) -> Vec<String> {
            vec![]
        }
        async fn session_started(&self, session_id: &str) {
            self.started.lock().unwrap().push(session_id.to_string());
        }
    }

    fn spec(workdir: &std::path::Path, command: &str, resume: Option<&str>) -> RunSpec {
        RunSpec {
            run_id: "run-resume".into(),
            task_id: "task-resume".into(),
            title: "恢复测试".into(),
            content: "请完成工作".into(),
            workdir: workdir.to_path_buf(),
            command: command.to_string(),
            args: vec![],
            env: vec![],
            cli_kind: "mock".into(),
            model: String::new(),
            effort: String::new(),
            system_prompt: String::new(),
            skills: vec![],
            mcp_servers: vec![],
            policy: "full_auto".into(),
            guidance: vec![],
            context_summary: String::new(),
            resume_session_id: resume.map(str::to_string),
            project: None,
            use_worktree: true,
            branch: "fux/test".into(),
            base_branch: None,
            stage_key: String::new(),
            stage_name: String::new(),
            upstream: vec![],
        }
    }

    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let dir = tempfile::tempdir().unwrap();
    let workdir = dir.path().to_path_buf();

    // 1) 带上上个 run 的会话 id → 走 session/load，会话 id 原样续接
    let sink = std::sync::Arc::new(TestSink {
        started: Mutex::new(vec![]),
    });
    let (_tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let outcome = execute(
        spec(&workdir, mock_bin, Some("prev-session-123")),
        sink.clone(),
        rx,
    )
    .await;
    assert_eq!(
        outcome.status, "finished",
        "恢复会话后应正常完成: {:?}",
        outcome.error
    );
    assert_eq!(
        outcome.session_id, "prev-session-123",
        "应通过 session/load 续接原会话"
    );
    assert_eq!(
        sink.started.lock().unwrap().as_slice(),
        ["prev-session-123"],
        "session_started 应上报真实会话 id"
    );

    // 2) 不带会话 id → 走 session/new（mock 以 cwd 作为会话 id）
    let sink2 = std::sync::Arc::new(TestSink {
        started: Mutex::new(vec![]),
    });
    let (_tx2, rx2) = tokio::sync::mpsc::unbounded_channel();
    let outcome2 = execute(spec(&workdir, mock_bin, None), sink2, rx2).await;
    assert_eq!(outcome2.status, "finished");
    let expect_new = std::path::absolute(&workdir)
        .unwrap()
        .to_string_lossy()
        .to_string();
    assert_eq!(outcome2.session_id, expect_new, "无 resume 时应新建会话");
}

/// 存量 CLI env 明文应在启动回填时改存密文（兼容读取不破）。
#[actix_web::test]
async fn legacy_cli_env_is_encrypted_on_startup() {
    let dir = tempfile::tempdir().unwrap();
    {
        let pool = db::init(dir.path()).await.unwrap();
        sqlx::query("UPDATE cli_entries SET env_template = ? WHERE id = 'cli-mock'")
            .bind("{\"MOCK_TOKEN\":\"plain-123\"}")
            .execute(&pool)
            .await
            .unwrap();
    }
    // 重新初始化同一数据目录：存量明文应被加密
    let pool = db::init(dir.path()).await.unwrap();
    let stored: String =
        sqlx::query_scalar("SELECT env_template FROM cli_entries WHERE id = 'cli-mock'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_ne!(stored, "{\"MOCK_TOKEN\":\"plain-123\"}", "明文应被回填加密");
    assert!(!stored.contains("plain-123"), "密文不应含明文片段");
    assert_eq!(
        fux::server::secrets::cli_env_plain(&stored),
        json!({ "MOCK_TOKEN": "plain-123" }),
        "解密后应还原原值"
    );
}

/// CLI env 模板：写入即加密，接口不回传明文。
#[actix_web::test]
async fn cli_entry_env_is_encrypted_at_rest() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "owner-env").await;
    let (ws, _board) = create_ws(&app, &owner).await;

    let (_, cli) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/cli-entries")
                .set_json(json!({
                    "workspaceId": ws, "name": "带密钥", "command": "echo",
                    "envTemplate": { "API_KEY": "sk-secret" }
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(
        cli["envTemplate"], "<encrypted>",
        "创建响应不应回传密钥明文"
    );
    let cli_id = cli["id"].as_str().unwrap().to_string();

    let stored: String = sqlx::query_scalar("SELECT env_template FROM cli_entries WHERE id = ?")
        .bind(&cli_id)
        .fetch_one(&ctx.state.db)
        .await
        .unwrap();
    assert!(!stored.contains("sk-secret"), "入库必须是密文");
    assert_eq!(
        fux::server::secrets::cli_env_plain(&stored),
        json!({ "API_KEY": "sk-secret" })
    );

    // 列表同样不回传明文
    let (_, list) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/cli-entries?workspaceId={ws}")),
            &owner,
        ),
    )
    .await;
    let row = list
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == cli_id)
        .expect("列表应包含新建条目");
    assert_eq!(row["envTemplate"], "<encrypted>");
}

/// 助理会话权限：非 full_auto 策略下，写操作权限请求必须被拒绝并提示，而不是静默放行。
#[actix_web::test]
async fn assistant_respects_permission_policy() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "assistant-perm").await;
    let (ws, _board) = create_ws(&app, &owner).await;

    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let (_, cli) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/cli-entries")
                .set_json(json!({ "workspaceId": ws, "name": "MockAsk", "command": mock_bin, "args": [] })),
            &owner,
        ),
    )
    .await;
    // 只读自动放行策略（写操作需人工审批）
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(
                    json!({ "name": "谨慎助理", "cliEntryId": cli["id"], "policy": "read_auto" }),
                ),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);

    // ASK 触发 mock 的 session/request_permission（kind=edit）
    let (s, body) = call_text(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/assistant/chat")
                .set_json(json!({ "workspaceId": ws, "message": "ASK 帮我改文件" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "chat: {body}");
    assert!(
        body.contains("已阻止「写入文件 demo.txt」"),
        "写操作权限应按策略拒绝并提示: {body}"
    );
    assert!(body.contains("权限已处理"), "mock 应收到拒绝决策: {body}");
    assert!(body.contains("\"type\":\"done\""), "流应正常收尾: {body}");
}

#[actix_web::test]
async fn workflow_condition_executes_only_the_selected_branch() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "condition-owner").await;
    let (ws, _board) = create_ws(&app, &owner).await;
    let mock_bin = env!("CARGO_BIN_EXE_fux-mock-agent");
    let (_, cli) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/cli-entries")
                .set_json(json!({
                    "workspaceId": ws, "name": "MockCondition", "command": mock_bin, "args": []
                })),
            &owner,
        ),
    )
    .await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(
                    json!({ "name": "条件智能体", "cliEntryId": cli["id"], "policy": "full_auto" }),
                ),
            &owner,
        ),
    )
    .await;
    let aid = agent["id"].as_str().unwrap();
    let (s, wf) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/workflows"))
                .set_json(json!({
                    "name": "条件分支",
                    "variables": [{ "key": "mode", "label": "模式", "default": "safe" }],
                    "stages": [
                        {
                            "key": "gate", "name": "判断模式", "kind": "condition", "agentId": "",
                            "condition": { "left": "mode", "op": "eq", "right": "safe" },
                            "cases": { "true": "safe-path", "false": "fast-path" }
                        },
                        { "key": "safe-path", "name": "安全路径", "agentId": aid, "dependsOn": [] },
                        { "key": "fast-path", "name": "快速路径", "agentId": aid, "dependsOn": [] }
                    ]
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{wf}");
    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!(
                    "/api/v1/workflows/{}/run",
                    wf["id"].as_str().unwrap()
                ))
                .set_json(json!({ "title": "条件任务", "variables": { "mode": "safe" } })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{task}");
    let tid = task["id"].as_str().unwrap().to_string();
    scheduler::spawn(ctx.state.clone());

    let mut status = String::new();
    for _ in 0..120 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        status = fux::server::domain::load_task(&ctx.state, &tid)
            .await
            .unwrap()
            .status;
        if status == "review" || status == "blocked" {
            break;
        }
    }
    assert_eq!(status, "review", "命中分支完成后应收敛到审核");
    let runs = sqlx::query_as::<_, fux::server::models::Run>(
        "SELECT * FROM runs WHERE task_id = ? ORDER BY started_at, rowid",
    )
    .bind(&tid)
    .fetch_all(&ctx.state.db)
    .await
    .unwrap();
    let state = |key: &str| {
        runs.iter()
            .find(|run| run.stage_key.as_deref() == Some(key))
            .map(|run| (run.status.as_str(), run.stop_reason.as_deref()))
    };
    assert_eq!(state("gate"), Some(("skipped", Some("true"))));
    assert_eq!(
        state("safe-path").map(|(status, _)| status),
        Some("finished")
    );
    assert_eq!(
        state("fast-path"),
        Some(("skipped", Some("condition_branch")))
    );
}

#[actix_web::test]
async fn task_references_must_belong_to_the_same_workspace() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner_a = register(&app, "refs-a").await;
    let owner_b = register(&app, "refs-b").await;
    let (_ws_a, board_a) = create_ws(&app, &owner_a).await;
    let (ws_b, board_b) = create_ws(&app, &owner_b).await;

    let (_, project) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws_b}/projects"))
                .set_json(json!({
                    "name": "B 的项目",
                    "kind": "local",
                    "localPath": ctx._dir.path().to_string_lossy()
                })),
            &owner_b,
        ),
    )
    .await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws_b}/agents"))
                .set_json(json!({ "name": "B 的智能体", "cliEntryId": "cli-mock" })),
            &owner_b,
        ),
    )
    .await;
    let (_, task_type) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws_b}/task-types"))
                .set_json(json!({ "name": "B 的类型" })),
            &owner_b,
        ),
    )
    .await;
    let (_, board_b_data) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/workspaces/{ws_b}/board")),
            &owner_b,
        ),
    )
    .await;
    let foreign_lane = board_b_data["lanes"][0]["id"].as_str().unwrap();

    for body in [
        json!({ "boardId": board_a, "title": "跨区项目", "projectId": project["id"] }),
        json!({ "boardId": board_a, "title": "跨区智能体", "assigneeAgentId": agent["id"] }),
        json!({ "boardId": board_a, "title": "跨区类型", "typeId": task_type["id"] }),
    ] {
        let (s, v) = call(
            &app,
            auth(
                test::TestRequest::post()
                    .uri("/api/v1/tasks")
                    .set_json(body),
                &owner_a,
            ),
        )
        .await;
        assert_eq!(s, 400, "跨工作区引用应被拒绝: {v}");
    }

    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({ "boardId": board_a, "title": "本区任务" })),
            &owner_a,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let tid = task["id"].as_str().unwrap();
    for body in [
        json!({ "projectId": project["id"] }),
        json!({ "assigneeAgentId": agent["id"] }),
        json!({ "laneId": foreign_lane }),
    ] {
        let (s, v) = call(
            &app,
            auth(
                test::TestRequest::patch()
                    .uri(&format!("/api/v1/tasks/{tid}"))
                    .set_json(body),
                &owner_a,
            ),
        )
        .await;
        assert_eq!(s, 400, "修改跨工作区引用应被拒绝: {v}");
    }
    assert_eq!(board_b, board_b_data["board"]["id"].as_str().unwrap());
}

#[actix_web::test]
async fn unblocking_normal_task_returns_to_ready_instead_of_stuck_in_progress() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "unblock-normal").await;
    let (_ws, board) = create_ws(&app, &owner).await;
    let (_, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({ "boardId": board, "title": "解除阻塞" })),
            &owner,
        ),
    )
    .await;
    let tid = task["id"].as_str().unwrap();
    fux::server::domain::move_task(&ctx.state, tid, "ready", "system", Default::default())
        .await
        .unwrap();
    fux::server::domain::move_task(&ctx.state, tid, "in_progress", "system", Default::default())
        .await
        .unwrap();
    fux::server::domain::move_task(
        &ctx.state,
        tid,
        "blocked",
        "system",
        fux::server::domain::MoveOpts {
            reason: Some("测试阻塞".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post().uri(&format!("/api/v1/tasks/{tid}/unblock")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(
        v["status"], "ready",
        "普通任务应重新排队，而不是无 Run 的进行中"
    );
}

#[actix_web::test]
async fn concurrent_transitions_respect_expected_version() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "optimistic-lock").await;
    let (_ws, board) = create_ws(&app, &owner).await;
    let (_, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({ "boardId": board, "title": "并发转移" })),
            &owner,
        ),
    )
    .await;
    let tid = task["id"].as_str().unwrap().to_string();
    let version = task["version"].as_i64().unwrap();
    let make_opts = || fux::server::domain::MoveOpts {
        expected_version: Some(version),
        ..Default::default()
    };
    let (a, b) = tokio::join!(
        fux::server::domain::move_task(&ctx.state, &tid, "ready", "system", make_opts()),
        fux::server::domain::move_task(&ctx.state, &tid, "ready", "system", make_opts())
    );
    assert!(
        a.is_ok() ^ b.is_ok(),
        "同一版本只能成功一次: a={a:?}, b={b:?}"
    );
}

#[actix_web::test]
async fn copilot_github_config_import_and_runtime_injection() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "copilot-import").await;
    let (ws, _board) = create_ws(&app, &owner).await;
    let repo = ctx._dir.path().join("copilot-repo");
    std::fs::create_dir_all(repo.join(".github/instructions")).unwrap();
    std::fs::create_dir_all(repo.join(".github/agents")).unwrap();
    std::fs::create_dir_all(repo.join(".github/skills/testing")).unwrap();
    std::fs::write(
        repo.join(".github/copilot-instructions.md"),
        "# 仓库总则\n所有代码必须包含测试。\n",
    )
    .unwrap();
    std::fs::write(
        repo.join(".github/instructions/frontend.instructions.md"),
        "---\napplyTo: \"frontend/**\"\n---\n前端使用 TypeScript。\n",
    )
    .unwrap();
    std::fs::write(
        repo.join(".github/agents/reviewer.agent.md"),
        "---\nname: reviewer\ndescription: 代码评审\nmodel: mock-fast\nreasoningEffort: high\ntools: [\"read\"]\n---\n你是严格的代码评审专家。\n",
    )
    .unwrap();
    std::fs::write(
        repo.join(".github/skills/testing/SKILL.md"),
        "---\nname: testing\ndescription: 测试技能\n---\n先运行最小回归测试。\n",
    )
    .unwrap();

    let (_, project) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/projects"))
                .set_json(json!({
                    "name": "Copilot 项目",
                    "kind": "local",
                    "localPath": repo.to_string_lossy()
                })),
            &owner,
        ),
    )
    .await;
    let pid = project["id"].as_str().unwrap().to_string();
    let (s, summary) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/copilot/import"))
                .set_json(json!({ "projectId": pid, "cliEntryId": "cli-copilot" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{summary}");
    assert_eq!(summary["instructions"], 2);
    assert_eq!(summary["skills"], 1);
    assert_eq!(summary["agents"], 1);
    assert!(
        summary["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| { w.as_str().unwrap_or_default().contains("tools") })
    );

    let (s, list) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/workspaces/{ws}/copilot/instructions")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{list}");
    assert_eq!(list.as_array().unwrap().len(), 2);
    assert!(list.as_array().unwrap().iter().any(|item| {
        item["sourcePath"] == ".github/instructions/frontend.instructions.md"
            && item["applyTo"] == "frontend/**"
    }));

    let prompt = fux::server::copilot::prompt_block_for_project(&ctx.state, Some(&pid), "mock")
        .await
        .unwrap();
    assert!(prompt.contains("仓库总则"));
    assert!(prompt.contains("前端使用 TypeScript"));
    let native = fux::server::copilot::prompt_block_for_project(&ctx.state, Some(&pid), "copilot")
        .await
        .unwrap();
    assert!(
        native.is_empty(),
        "Copilot CLI 应自行读取 .github，避免重复注入"
    );

    let skill_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM skills WHERE workspace_id = ? AND source LIKE ?")
            .bind(&ws)
            .bind(format!("copilot:{pid}:%"))
            .fetch_one(&ctx.state.db)
            .await
            .unwrap();
    assert_eq!(skill_count, 1);
    let agent_prompt: String = sqlx::query_scalar(
        "SELECT system_prompt FROM agents WHERE workspace_id = ? AND name = 'reviewer'",
    )
    .bind(&ws)
    .fetch_one(&ctx.state.db)
    .await
    .unwrap();
    assert!(agent_prompt.contains("严格的代码评审专家"));

    let outsider = register(&app, "copilot-outsider").await;
    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/copilot/import"))
                .set_json(json!({ "projectId": pid })),
            &outsider,
        ),
    )
    .await;
    assert_eq!(s, 403, "非管理员不可导入 Copilot 配置");

    std::fs::write(
        repo.join(".github/agents/reviewer.agent.md"),
        "---\nname: reviewer\nmodel: mock-fast\n---\n更新后的评审提示词。\n",
    )
    .unwrap();
    let (s, skipped) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/copilot/import"))
                .set_json(
                    json!({ "projectId": pid, "cliEntryId": "cli-copilot", "overwrite": false }),
                ),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{skipped}");
    assert!(
        skipped["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| { w.as_str().unwrap_or_default().contains("未覆盖") })
    );
    let (s, updated) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/copilot/import"))
                .set_json(
                    json!({ "projectId": pid, "cliEntryId": "cli-copilot", "overwrite": true }),
                ),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{updated}");
    let agent_prompt: String = sqlx::query_scalar(
        "SELECT system_prompt FROM agents WHERE workspace_id = ? AND name = 'reviewer'",
    )
    .bind(&ws)
    .fetch_one(&ctx.state.db)
    .await
    .unwrap();
    assert!(agent_prompt.contains("更新后的评审提示词"));

    std::fs::remove_file(repo.join(".github/instructions/frontend.instructions.md")).unwrap();
    let (s, synced) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/copilot/import"))
                .set_json(
                    json!({ "projectId": pid, "cliEntryId": "cli-copilot", "overwrite": true }),
                ),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{synced}");
    assert_eq!(synced["instructions"], 1, "重新导入应清理已删除的指令文件");
}

#[actix_web::test]
async fn qwen_cli_is_seeded_with_acp_args() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "qwen-cli").await;
    let (ws, _board) = create_ws(&app, &owner).await;
    let (s, list) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/cli-entries?workspaceId={ws}")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{list}");
    let qwen = list
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == "cli-qwen")
        .expect("应内置 Qwen Code CLI 条目");
    assert_eq!(qwen["name"], "Qwen Code");
    assert_eq!(qwen["kind"], "qwen");
    assert_eq!(qwen["command"], "qwen");
    assert_eq!(qwen["isDefault"], 1);
    let args: Vec<String> = serde_json::from_str(qwen["args"].as_str().unwrap()).unwrap();
    assert_eq!(args, vec!["--acp"]);

    let (s, detected) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/cli-entries/detect?workspaceId={ws}")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{detected}");
    assert!(
        detected["results"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| { entry["entryId"] == "cli-qwen" })
    );
}

#[actix_web::test]
async fn workflow_instance_keeps_snapshot_after_template_edit_and_delete() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "wf-snapshot").await;
    let (ws, _board) = create_ws(&app, &owner).await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(json!({ "name": "快照智能体", "cliEntryId": "cli-mock" })),
            &owner,
        ),
    )
    .await;
    let aid = agent["id"].as_str().unwrap();
    let (s, wf) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/workflows"))
                .set_json(json!({
                    "name": "旧模板",
                    "stages": [{ "key": "old-stage", "name": "旧节点", "agentId": aid }]
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{wf}");
    let wid = wf["id"].as_str().unwrap();
    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workflows/{wid}/run"))
                .set_json(json!({ "title": "快照实例" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{task}");
    let tid = task["id"].as_str().unwrap();
    assert_ne!(task["workflowSnapshot"], "{}");

    let (s, patched) = call(
        &app,
        auth(
            test::TestRequest::patch()
                .uri(&format!("/api/v1/workflows/{wid}"))
                .set_json(json!({
                    "name": "新模板",
                    "stages": [{ "key": "new-stage", "name": "新节点", "agentId": aid }]
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{patched}");
    let (s, detail) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/tasks/{tid}")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{detail}");
    assert_eq!(detail["workflow"]["name"], "旧模板");
    let stages = fux::server::workflow::parse_stages(
        &fux::server::workflow::stages_of(
            &ctx.state,
            &fux::server::domain::load_task(&ctx.state, tid)
                .await
                .unwrap(),
        )
        .await
        .unwrap()
        .unwrap()
        .0,
    )
    .unwrap();
    assert_eq!(stages[0].key, "old-stage");

    let (s, _) = call(
        &app,
        auth(
            test::TestRequest::delete().uri(&format!("/api/v1/workflows/{wid}")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200);
    let instance = fux::server::domain::load_task(&ctx.state, tid)
        .await
        .unwrap();
    let (snapshot_wf, snapshot_stages) = fux::server::workflow::stages_of(&ctx.state, &instance)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(snapshot_wf.name, "旧模板");
    assert_eq!(snapshot_stages[0].key, "old-stage");
}

#[actix_web::test]
async fn condition_stage_cannot_be_manually_skipped() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "wf-skip-condition").await;
    let (ws, _board) = create_ws(&app, &owner).await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(json!({ "name": "跳过测试智能体", "cliEntryId": "cli-mock" })),
            &owner,
        ),
    )
    .await;
    let aid = agent["id"].as_str().unwrap();
    let (_, wf) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/workflows"))
                .set_json(json!({
                    "name": "条件跳过",
                    "stages": [
                        {
                            "key": "gate", "name": "判断", "kind": "condition", "agentId": "",
                            "condition": { "left": "mode", "op": "exists" },
                            "cases": { "true": "work", "false": "work" }
                        },
                        { "key": "work", "name": "工作", "agentId": aid }
                    ]
                })),
            &owner,
        ),
    )
    .await;
    let (_, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!(
                    "/api/v1/workflows/{}/run",
                    wf["id"].as_str().unwrap()
                ))
                .set_json(json!({ "title": "条件跳过实例" })),
            &owner,
        ),
    )
    .await;
    let tid = task["id"].as_str().unwrap();
    let (s, v) = call(
        &app,
        auth(
            test::TestRequest::post().uri(&format!("/api/v1/tasks/{tid}/stages/gate/skip")),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 400, "{v}");
}

#[actix_web::test]
async fn concurrent_workflow_finalize_is_idempotent() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "wf-finalize").await;
    let (ws, _board) = create_ws(&app, &owner).await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(json!({ "name": "收敛智能体", "cliEntryId": "cli-mock" })),
            &owner,
        ),
    )
    .await;
    let aid = agent["id"].as_str().unwrap();
    let (_, wf) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/workflows"))
                .set_json(json!({
                    "name": "单节点收敛",
                    "stages": [{ "key": "only", "name": "唯一节点", "agentId": aid }]
                })),
            &owner,
        ),
    )
    .await;
    let (_, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!(
                    "/api/v1/workflows/{}/run",
                    wf["id"].as_str().unwrap()
                ))
                .set_json(json!({ "title": "并发收敛实例" })),
            &owner,
        ),
    )
    .await;
    let tid = task["id"].as_str().unwrap();
    fux::server::domain::move_task(&ctx.state, tid, "in_progress", "system", Default::default())
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, status, branch, started_at, ended_at) \
         VALUES (?,?,?,?,0,'only','finished','fux/task-test/only',?,?)",
    )
    .bind(fux::new_id())
    .bind(tid)
    .bind(aid)
    .bind("local")
    .bind(fux::now())
    .bind(fux::now())
    .execute(&ctx.state.db)
    .await
    .unwrap();
    let (a, b) = tokio::join!(
        fux::server::workflow::spawn_ready(&ctx.state, tid),
        fux::server::workflow::spawn_ready(&ctx.state, tid)
    );
    assert!(a.is_ok(), "{a:?}");
    assert!(b.is_ok(), "{b:?}");
    let completed: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM task_events WHERE task_id = ? AND kind = 'workflow.completed'",
    )
    .bind(tid)
    .fetch_one(&ctx.state.db)
    .await
    .unwrap();
    assert_eq!(completed, 1);
    let status: String = sqlx::query_scalar("SELECT status FROM tasks WHERE id = ?")
        .bind(tid)
        .fetch_one(&ctx.state.db)
        .await
        .unwrap();
    assert_eq!(status, "review");
}

#[actix_web::test]
async fn task_type_defaults_and_variables_drive_instantiation() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "task-type-defaults").await;
    let (ws, _board) = create_ws(&app, &owner).await;
    let repo = ctx._dir.path().join("task-type-repo");
    std::fs::create_dir_all(&repo).unwrap();
    let (_, project) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/projects"))
                .set_json(json!({ "name": "模板项目", "kind": "local", "localPath": repo.to_string_lossy() })),
            &owner,
        ),
    )
    .await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(json!({ "name": "模板智能体", "cliEntryId": "cli-mock" })),
            &owner,
        ),
    )
    .await;
    let (_, board) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/workspaces/{ws}/board")),
            &owner,
        ),
    )
    .await;
    let ready_lane = board["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|lane| lane["kind"] == "ready")
        .unwrap()["id"]
        .as_str()
        .unwrap();
    let (s, task_type) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/task-types"))
                .set_json(json!({
                    "name": "缺陷模板",
                    "titleTemplate": "修复: {{title}}",
                    "contentTemplate": "## 标题\n{{title}}\n级别 {{severity}}",
                    "variablesSchema": [
                        { "name": "title", "label": "标题", "required": true },
                        { "name": "severity", "label": "级别", "required": true, "default": "p1", "options": ["p1", "p2"] }
                    ],
                    "defaults": {
                        "projectId": project["id"],
                        "priority": 2,
                        "tags": ["template", "bug"],
                        "assigneeAgentId": agent["id"],
                        "laneId": ready_lane
                    }
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{task_type}");
    let type_id = task_type["id"].as_str().unwrap();

    for variables in [
        json!({}),
        json!({ "title": "登录", "severity": "p9" }),
        json!({ "title": "登录", "severity": "p1", "unknown": "x" }),
    ] {
        let (status, body) = call(
            &app,
            auth(
                test::TestRequest::post()
                    .uri(&format!("/api/v1/task-types/{type_id}/instantiate"))
                    .set_json(json!({ "variables": variables })),
                &owner,
            ),
        )
        .await;
        assert_eq!(status, 400, "非法模板变量应被拒绝: {body}");
    }

    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/task-types/{type_id}/instantiate"))
                .set_json(json!({ "variables": { "title": "登录", "severity": "p1" }, "useWorktree": false })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{task}");
    assert_eq!(task["title"], "修复: 登录");
    assert_eq!(task["content"], "## 标题\n登录\n级别 p1");
    assert_eq!(task["status"], "ready");
    assert_eq!(task["projectId"], project["id"]);
    assert_eq!(task["priority"], 2);
    assert_eq!(task["assigneeAgentId"], agent["id"]);
    assert_eq!(task["laneId"], ready_lane);
    assert_eq!(task["useWorktree"], 0, "任务类型实例化应保留发起选项");
    let tags: Vec<String> = serde_json::from_str(task["tags"].as_str().unwrap()).unwrap();
    assert_eq!(tags, vec!["template", "bug"]);
}

#[actix_web::test]
async fn save_task_as_type_preserves_content_and_defaults() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "save-as-type").await;
    let (ws, _board) = create_ws(&app, &owner).await;
    let repo = ctx._dir.path().join("save-type-repo");
    std::fs::create_dir_all(&repo).unwrap();
    let (_, project) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/projects"))
                .set_json(json!({ "name": "另存项目", "kind": "local", "localPath": repo.to_string_lossy() })),
            &owner,
        ),
    )
    .await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(json!({ "name": "另存智能体", "cliEntryId": "cli-mock" })),
            &owner,
        ),
    )
    .await;
    let (_, board) = call(
        &app,
        auth(
            test::TestRequest::get().uri(&format!("/api/v1/workspaces/{ws}/board")),
            &owner,
        ),
    )
    .await;
    let ready_lane = board["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|lane| lane["kind"] == "ready")
        .unwrap()["id"]
        .as_str()
        .unwrap();
    let (_, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri("/api/v1/tasks")
                .set_json(json!({
                    "boardId": board["board"]["id"],
                    "title": "另存为类型的任务",
                    "content": "保留内容",
                    "projectId": project["id"],
                    "assigneeAgentId": agent["id"],
                    "priority": 3,
                    "tags": ["saved"],
                    "laneId": ready_lane
                })),
            &owner,
        ),
    )
    .await;
    let (s, task_type) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!(
                    "/api/v1/tasks/{}/save-as-type",
                    task["id"].as_str().unwrap()
                ))
                .set_json(json!({ "name": "另存模板" })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{task_type}");
    assert_eq!(task_type["titleTemplate"], "另存为类型的任务");
    assert_eq!(task_type["contentTemplate"], "保留内容");
    let defaults: Value = serde_json::from_str(task_type["defaults"].as_str().unwrap()).unwrap();
    assert_eq!(defaults["projectId"], project["id"]);
    assert_eq!(defaults["assigneeAgentId"], agent["id"]);
    assert_eq!(defaults["priority"], 3);
    assert_eq!(defaults["laneId"], ready_lane);
    assert_eq!(defaults["tags"], json!(["saved"]));
}

#[actix_web::test]
async fn workflow_run_applies_task_type_template() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "workflow-task-type").await;
    let (ws, _board) = create_ws(&app, &owner).await;
    let repo = ctx._dir.path().join("workflow-type-repo");
    std::fs::create_dir_all(&repo).unwrap();
    let (_, project) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/projects"))
                .set_json(json!({ "name": "工作流模板项目", "kind": "local", "localPath": repo.to_string_lossy() })),
            &owner,
        ),
    )
    .await;
    let (_, agent) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/agents"))
                .set_json(json!({ "name": "工作流模板智能体", "cliEntryId": "cli-mock" })),
            &owner,
        ),
    )
    .await;
    let (_, task_type) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/task-types"))
                .set_json(json!({
                    "name": "工作流任务模板",
                    "titleTemplate": "{{topic}} / {{goal}}",
                    "contentTemplate": "目标 {{goal}}\n主题 {{topic}}",
                    "variablesSchema": [{ "name": "topic", "label": "主题", "required": true }],
                    "defaults": { "projectId": project["id"], "priority": 2, "tags": ["from-type"] }
                })),
            &owner,
        ),
    )
    .await;
    let (_, wf) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/workspaces/{ws}/workflows"))
                .set_json(json!({
                    "name": "模板叠加工作流",
                    "variables": [{ "key": "goal", "label": "目标", "required": true }],
                    "stages": [{ "key": "work", "name": "执行", "agentId": agent["id"], "projectId": project["id"] }]
                })),
            &owner,
        ),
    )
    .await;
    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!(
                    "/api/v1/workflows/{}/run",
                    wf["id"].as_str().unwrap()
                ))
                .set_json(json!({
                    "typeId": task_type["id"],
                    "variables": { "topic": "登录", "goal": "完成认证" },
                    "useWorktree": false
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "{task}");
    assert_eq!(task["title"], "登录 / 完成认证");
    assert_eq!(task["content"], "目标 完成认证\n主题 登录");
    assert_eq!(task["projectId"], project["id"]);
    assert_eq!(task["priority"], 2);
    assert_eq!(task["useWorktree"], 0, "工作流叠加任务类型时应保留发起选项");
    let tags: Vec<String> = serde_json::from_str(task["tags"].as_str().unwrap()).unwrap();
    assert_eq!(tags, vec!["from-type"]);
}

/// 旧任务类型即使变量定义为空，实例化时也应从模板占位符收集全部输入。
#[actix_web::test]
async fn legacy_task_type_instantiation_infers_template_variables() {
    let ctx = setup().await;
    let app = app!(ctx);
    let owner = register(&app, "owner-legacy-type").await;
    let (ws, _board) = create_ws(&app, &owner).await;

    let type_id: String = sqlx::query_scalar(
        "SELECT id FROM task_types WHERE workspace_id = ? AND name = 'Bug 修复'",
    )
    .bind(&ws)
    .fetch_one(&ctx.state.db)
    .await
    .unwrap();
    sqlx::query("UPDATE task_types SET variables_schema = '[]' WHERE id = ?")
        .bind(&type_id)
        .execute(&ctx.state.db)
        .await
        .unwrap();

    let (s, task) = call(
        &app,
        auth(
            test::TestRequest::post()
                .uri(&format!("/api/v1/task-types/{type_id}/instantiate"))
                .set_json(json!({
                    "variables": {
                        "title": "登录失败",
                        "problem": "输入正确密码仍被拒绝",
                        "expected": "登录成功并进入首页"
                    }
                })),
            &owner,
        ),
    )
    .await;
    assert_eq!(s, 200, "旧模板应能推导变量并实例化: {task}");
    assert_eq!(task["title"], "修复: 登录失败");
    assert!(
        task["content"]
            .as_str()
            .unwrap()
            .contains("输入正确密码仍被拒绝")
    );
    assert!(
        task["content"]
            .as_str()
            .unwrap()
            .contains("登录成功并进入首页")
    );
}
