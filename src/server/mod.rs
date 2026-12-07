//! Fux 控制面：Actix-web + SQLx(SQLite)。
pub mod api;
pub mod auth;
pub mod copilot;
pub mod db;
pub mod domain;
pub mod error;
pub mod events;
pub mod gitflow;
pub mod local_runtime;
pub mod models;
pub mod nodes_ws;
pub mod scheduler;
pub mod secrets;
pub mod watchdog;
pub mod workflow;

use crate::proto::ServerMsg;
use crate::runner::{MergeCheckSpec, ModelProbeSpec, PushSpec};
use actix_files::{Files, NamedFile};
use actix_web::dev::{ServiceRequest, ServiceResponse, fn_service};
use events::EventEnvelope;
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{Mutex, broadcast, mpsc, oneshot};

type PendingPushes = Arc<Mutex<HashMap<String, oneshot::Sender<Result<(), String>>>>>;
type PendingMergeChecks =
    Arc<Mutex<HashMap<String, oneshot::Sender<Result<(bool, Option<String>), String>>>>>;
type PendingModelProbes =
    Arc<Mutex<HashMap<String, oneshot::Sender<Result<serde_json::Value, String>>>>>;

/// 已连接节点通道注册表。
#[derive(Default, Clone)]
pub struct NodeRegistry {
    inner: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<ServerMsg>>>>,
    pending_pushes: PendingPushes,
    pending_merge_checks: PendingMergeChecks,
    pending_model_probes: PendingModelProbes,
}

impl NodeRegistry {
    pub async fn register(&self, node_id: &str, tx: mpsc::UnboundedSender<ServerMsg>) {
        self.inner.lock().await.insert(node_id.to_string(), tx);
    }
    pub async fn unregister(&self, node_id: &str) {
        self.inner.lock().await.remove(node_id);
    }
    pub async fn send(&self, node_id: &str, msg: ServerMsg) -> bool {
        let map = self.inner.lock().await;
        match map.get(node_id) {
            Some(tx) => tx.send(msg).is_ok(),
            None => false,
        }
    }

    /// 请求远程节点推送已完成 Run 的分支，并等待结果。
    pub async fn push(&self, node_id: &str, spec: PushSpec) -> Option<Result<(), String>> {
        let request_id = crate::new_id();
        let (tx, rx) = oneshot::channel();
        self.pending_pushes
            .lock()
            .await
            .insert(request_id.clone(), tx);
        let sent = self
            .send(
                node_id,
                ServerMsg::Push {
                    request_id: request_id.clone(),
                    spec: Box::new(spec),
                },
            )
            .await;
        if !sent {
            self.pending_pushes.lock().await.remove(&request_id);
            return None;
        }
        let result = tokio::time::timeout(std::time::Duration::from_secs(65), rx).await;
        self.pending_pushes.lock().await.remove(&request_id);
        match result {
            Ok(Ok(result)) => Some(result),
            Ok(Err(_)) => Some(Err("节点推送请求通道已关闭".into())),
            Err(_) => Some(Err("节点推送超时（65s）".into())),
        }
    }

    pub async fn resolve_push(&self, request_id: &str, result: Result<(), String>) {
        if let Some(tx) = self.pending_pushes.lock().await.remove(request_id) {
            let _ = tx.send(result);
        }
    }

    /// 请求节点检测分支合并状态，并等待结果。
    pub async fn check_merge(
        &self,
        node_id: &str,
        spec: MergeCheckSpec,
    ) -> Option<Result<(bool, Option<String>), String>> {
        let request_id = crate::new_id();
        let (tx, rx) = oneshot::channel();
        self.pending_merge_checks
            .lock()
            .await
            .insert(request_id.clone(), tx);
        let sent = self
            .send(
                node_id,
                ServerMsg::CheckMerge {
                    request_id: request_id.clone(),
                    spec: Box::new(spec),
                },
            )
            .await;
        if !sent {
            self.pending_merge_checks.lock().await.remove(&request_id);
            return None;
        }
        let result = tokio::time::timeout(std::time::Duration::from_secs(65), rx).await;
        self.pending_merge_checks.lock().await.remove(&request_id);
        match result {
            Ok(Ok(result)) => Some(result),
            Ok(Err(_)) => Some(Err("节点合并检测请求通道已关闭".into())),
            Err(_) => Some(Err("节点合并检测超时（65s）".into())),
        }
    }

    pub async fn resolve_merge_check(
        &self,
        request_id: &str,
        result: Result<(bool, Option<String>), String>,
    ) {
        if let Some(tx) = self.pending_merge_checks.lock().await.remove(request_id) {
            let _ = tx.send(result);
        }
    }

    /// 请求节点探测 ACP 模型目录，并等待结果。
    pub async fn probe_models(
        &self,
        node_id: &str,
        spec: ModelProbeSpec,
    ) -> Option<Result<serde_json::Value, String>> {
        let request_id = crate::new_id();
        let (tx, rx) = oneshot::channel();
        self.pending_model_probes
            .lock()
            .await
            .insert(request_id.clone(), tx);
        let sent = self
            .send(
                node_id,
                ServerMsg::ProbeModels {
                    request_id: request_id.clone(),
                    spec: Box::new(spec),
                },
            )
            .await;
        if !sent {
            self.pending_model_probes.lock().await.remove(&request_id);
            return None;
        }
        let result = tokio::time::timeout(std::time::Duration::from_secs(80), rx).await;
        self.pending_model_probes.lock().await.remove(&request_id);
        match result {
            Ok(Ok(result)) => Some(result),
            Ok(Err(_)) => Some(Err("节点模型探测请求通道已关闭".into())),
            Err(_) => Some(Err("节点模型探测超时（80s）".into())),
        }
    }

    pub async fn resolve_model_probe(
        &self,
        request_id: &str,
        result: Result<serde_json::Value, String>,
    ) {
        if let Some(tx) = self.pending_model_probes.lock().await.remove(request_id) {
            let _ = tx.send(result);
        }
    }
}

pub struct AppState {
    pub db: SqlitePool,
    pub jwt_secret: String,
    pub data_dir: PathBuf,
    pub broadcast: broadcast::Sender<EventEnvelope>,
    pub nodes: NodeRegistry,
    /// AI 助理常驻 ACP 连接池（按工作区会话复用）
    pub assistant_pool: api::assistant::AssistantPool,
    pub api_base: String,
}

pub type SharedState = actix_web::web::Data<AppState>;

pub async fn run() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let data_dir = PathBuf::from(std::env::var("FUX_DATA_DIR").unwrap_or_else(|_| "data".into()));
    let addr = std::env::var("FUX_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let jwt_secret =
        std::env::var("FUX_JWT_SECRET").unwrap_or_else(|_| "fux-dev-secret-change-me".into());
    if jwt_secret == "fux-dev-secret-change-me" {
        tracing::warn!("使用开发默认 JWT 密钥，生产部署请设置 FUX_JWT_SECRET");
    }
    let port = addr.rsplit(':').next().unwrap_or("8080").to_string();
    let frontend_dir = std::env::var("FUX_FRONTEND_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .join("frontend/dist")
        });
    let index_file = frontend_dir.join("index.html");
    if !index_file.exists() {
        tracing::warn!(
            "前端静态文件不存在：{}；请先运行 cd frontend && npm run build",
            index_file.display()
        );
    }
    let db = db::init(&data_dir).await?;
    let (broadcast, _) = broadcast::channel(2048);
    let state = actix_web::web::Data::new(AppState {
        db,
        jwt_secret,
        data_dir,
        broadcast,
        nodes: NodeRegistry::default(),
        assistant_pool: Default::default(),
        api_base: format!("http://127.0.0.1:{port}"),
    });

    scheduler::spawn(state.clone());
    watchdog::spawn(state.clone());
    gitflow::spawn_merge_checker(state.clone());
    api::assistant::spawn_reaper(state.clone());

    tracing::info!("Fux 控制面启动: http://{addr}");
    let server_state = state.clone();
    let server = actix_web::HttpServer::new(move || {
        actix_web::App::new()
            .app_data(server_state.clone())
            .app_data(actix_web::web::JsonConfig::default().limit(16 * 1024 * 1024))
            .wrap(actix_cors::Cors::permissive())
            .service(actix_web::web::scope("/api/v1").configure(api::routes))
            .service(
                Files::new("/", frontend_dir.clone())
                    .index_file("index.html")
                    .default_handler(fn_service({
                        let index_file = index_file.clone();
                        move |req: ServiceRequest| {
                            let index_file = index_file.clone();
                            async move {
                                let (req, _) = req.into_parts();
                                let file = NamedFile::open(index_file)?;
                                let res = file.into_response(&req);
                                Ok(ServiceResponse::new(req, res))
                            }
                        }
                    })),
            )
    })
    .bind(&addr)?;
    local_runtime::start(state.clone(), &state.api_base).await?;
    server.run().await?;
    Ok(())
}
