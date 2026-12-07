//! fux-runtime — 节点执行器：安装即注册（一次性配对码 + 出站 WS，免复杂配置）。
use actix_web::{App, HttpResponse, HttpServer, web};
use clap::Parser;
use futures_util::{SinkExt, StreamExt};
use fux::git;
use fux::proto::{Capabilities, RuntimeMsg, ServerMsg, probe_clis};
use fux::runner::{ProjectSpec, RunOutcome, RunSink, RunSpec};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::net::TcpListener;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use tokio::sync::{Mutex, mpsc, oneshot};
use tokio::time::{Duration, timeout};

#[derive(Parser)]
#[command(name = "fux-runtime", version, about = "Fux 节点执行器：安装即注册")]
struct Cli {
    /// 输出详细运行日志
    #[arg(long, global = true)]
    verbose: bool,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(clap::Subcommand)]
enum Cmd {
    /// 配对并加入控制面，默认后台运行
    Join {
        /// 控制面地址，如 http://192.168.1.10:8080
        server: Option<String>,
        /// 控制面 Web 基址；配置后自动打开浏览器授权页
        #[arg(long)]
        base_url: Option<String>,
        /// 一次性配对码；省略时使用浏览器授权
        #[arg(long)]
        code: Option<String>,
        #[arg(long, default_value = "fux-node")]
        name: String,
        #[arg(long, default_value = "fux-data")]
        data_dir: String,
        /// 保持前台运行（默认后台运行）
        #[arg(long)]
        foreground: bool,
    },
    /// 使用已保存的配对信息重新连接控制面，默认后台运行
    Run {
        /// 保存 runtime.json 的数据目录
        #[arg(long, default_value = "fux-data")]
        data_dir: String,
        /// 保持前台运行（默认后台运行）
        #[arg(long)]
        foreground: bool,
    },
    /// 查看 runtime 进程状态
    Status {
        /// 保存 runtime.json 的数据目录
        #[arg(long, default_value = "fux-data")]
        data_dir: String,
    },
    /// 查看 runtime 日志
    Logs {
        /// 保存 runtime.json 的数据目录
        #[arg(long, default_value = "fux-data")]
        data_dir: String,
        /// 显示最后 N 行
        #[arg(long, default_value_t = 50)]
        lines: usize,
    },
    /// 停止后台 runtime
    Stop {
        /// 保存 runtime.json 的数据目录
        #[arg(long, default_value = "fux-data")]
        data_dir: String,
    },
    /// 重启后台 runtime
    Restart {
        /// 保存 runtime.json 的数据目录
        #[arg(long, default_value = "fux-data")]
        data_dir: String,
    },
}

type Perms = Arc<Mutex<HashMap<String, oneshot::Sender<String>>>>;
type Cancels = Arc<Mutex<HashMap<String, mpsc::UnboundedSender<()>>>>;
type ProjectLocks = Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>;

#[derive(Debug, Serialize, Deserialize)]
struct RuntimeConfig {
    server: String,
    token: String,
    node_id: String,
    name: String,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
                if cli.verbose {
                    "info".into()
                } else {
                    "warn".into()
                }
            }),
        )
        .init();
    match cli.cmd {
        Cmd::Join {
            server,
            base_url,
            code,
            name,
            data_dir,
            foreground,
        } => {
            let server = server
                .or(base_url)
                .ok_or_else(|| anyhow::anyhow!("请提供控制面地址，或使用 --base-url 浏览器授权"))?;
            let server = server.trim_end_matches('/').to_string();
            let data_dir = PathBuf::from(data_dir);
            tokio::fs::create_dir_all(&data_dir).await?;

            let caps = Capabilities {
                os: std::env::consts::OS.to_string(),
                clis: probe_clis(),
                project_paths: vec![],
                load: 0,
            };
            tracing::info!("探测到 CLI: {:?}", caps.clis);

            // 1. 配对：优先使用一次性码，否则打开浏览器授权页
            let code = match code {
                Some(code) => code,
                None => browser_authorize(&server, &name).await?,
            };
            let resp = reqwest::Client::new()
                .post(format!("{server}/api/v1/nodes/pair"))
                .json(&json!({ "code": code, "name": name, "capabilities": caps }))
                .send()
                .await?;
            if !resp.status().is_success() {
                anyhow::bail!("配对失败: {}", resp.text().await?);
            }
            let v: Value = resp.json().await?;
            let token = v["token"].as_str().unwrap_or_default().to_string();
            let node_id = v["nodeId"].as_str().unwrap_or_default().to_string();
            if token.is_empty() || node_id.is_empty() {
                anyhow::bail!("配对响应缺少节点令牌或节点 ID。");
            }
            let config = RuntimeConfig {
                server: server.clone(),
                token: token.clone(),
                node_id: node_id.clone(),
                name: name.clone(),
            };
            save_config(&data_dir, &config).await?;
            println!("配对成功，节点 {node_id} 已自动上线。");
            if foreground {
                run_foreground(&data_dir).await
            } else {
                start_daemon(&data_dir, cli.verbose).await?;
                println!("runtime 已在后台运行。可用 fux-runtime status 查看状态。");
                Ok(())
            }
        }
        Cmd::Run {
            data_dir,
            foreground,
        } => {
            let data_dir = PathBuf::from(data_dir);
            if foreground {
                run_foreground(&data_dir).await
            } else {
                start_daemon(&data_dir, cli.verbose).await?;
                println!("runtime 已在后台运行。可用 fux-runtime status 查看状态。");
                Ok(())
            }
        }
        Cmd::Status { data_dir } => {
            print_status(&PathBuf::from(data_dir)).await;
            Ok(())
        }
        Cmd::Logs { data_dir, lines } => {
            print_logs(&PathBuf::from(data_dir), lines)?;
            Ok(())
        }
        Cmd::Stop { data_dir } => {
            stop_daemon(&PathBuf::from(data_dir))?;
            Ok(())
        }
        Cmd::Restart { data_dir } => {
            let data_dir = PathBuf::from(data_dir);
            stop_daemon(&data_dir)?;
            start_daemon(&data_dir, cli.verbose).await?;
            println!("runtime 已重启。可用 fux-runtime status 查看状态。");
            Ok(())
        }
    }
}

fn pid_path(data_dir: &Path) -> PathBuf {
    data_dir.join("runtime.pid")
}

fn log_path(data_dir: &Path) -> PathBuf {
    data_dir.join("runtime.log")
}

fn read_pid(data_dir: &Path) -> Option<u32> {
    std::fs::read_to_string(pid_path(data_dir))
        .ok()
        .and_then(|text| text.trim().parse().ok())
}

fn process_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
    #[cfg(windows)]
    {
        Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .output()
            .map(|output| {
                String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .any(|line| line.contains(&format!("\"{pid}\"")))
            })
            .unwrap_or(false)
    }
}

struct PidFileGuard(PathBuf);

impl Drop for PidFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn write_pid(data_dir: &Path) -> anyhow::Result<PidFileGuard> {
    let path = pid_path(data_dir);
    if let Some(pid) = read_pid(data_dir)
        && process_alive(pid)
    {
        anyhow::bail!("runtime 已在后台运行（PID {pid}）");
    }
    std::fs::write(&path, std::process::id().to_string())?;
    Ok(PidFileGuard(path))
}

async fn run_foreground(data_dir: &Path) -> anyhow::Result<()> {
    let config = load_config(data_dir).await?;
    let _pid = write_pid(data_dir)?;
    tracing::info!(
        "已加载节点 {}（{}），正在连接控制面…",
        config.node_id,
        config.name
    );
    connect_loop(&config.server, &config.token, data_dir).await
}

async fn start_daemon(data_dir: &Path, verbose: bool) -> anyhow::Result<()> {
    let _config = load_config(data_dir).await?;
    if let Some(pid) = read_pid(data_dir)
        && process_alive(pid)
    {
        println!("runtime 已在后台运行（PID {pid}）。");
        return Ok(());
    }

    let log = log_path(data_dir);
    let stdout = OpenOptions::new().create(true).append(true).open(&log)?;
    let stderr = OpenOptions::new().create(true).append(true).open(&log)?;
    let exe = std::env::current_exe()?;
    let mut command = {
        #[cfg(unix)]
        {
            let mut command = Command::new(&exe);
            command.process_group(0);
            command
        }
        #[cfg(windows)]
        {
            let mut command = Command::new(&exe);
            command.creation_flags(0x08000000 | 0x00000200);
            command
        }
    };
    command
        .arg("run")
        .arg("--data-dir")
        .arg(data_dir)
        .arg("--foreground")
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr);
    if verbose {
        command.arg("--verbose");
    }
    command.spawn()?;

    for _ in 0..20 {
        if let Some(pid) = read_pid(data_dir)
            && process_alive(pid)
        {
            println!("runtime 已在后台运行（PID {pid}）。");
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    tracing::warn!(
        "后台进程已启动，可稍后使用 fux-runtime status 查看状态；日志：{}",
        log.display()
    );
    Ok(())
}

async fn print_status(data_dir: &Path) {
    let config = match load_config(data_dir).await {
        Ok(config) => config,
        Err(_) => {
            println!("尚未配对，请先运行 fux-runtime join。");
            return;
        }
    };
    let pid = read_pid(data_dir);
    let running = pid.map(process_alive).unwrap_or(false);
    if !running && let Some(_) = pid {
        let _ = std::fs::remove_file(pid_path(data_dir));
    }
    println!("节点：{} ({})", config.name, config.node_id);
    println!("控制面：{}", config.server);
    println!("状态：{}", if running { "运行中" } else { "已停止" });
    if let Some(pid) = pid.filter(|_| running) {
        println!("PID：{pid}");
    }
    println!("日志：{}", log_path(data_dir).display());
}

fn print_logs(data_dir: &Path, lines: usize) -> anyhow::Result<()> {
    let path = log_path(data_dir);
    if !path.exists() {
        println!("暂无日志。");
        return Ok(());
    }
    for line in tail_file(&path, lines)? {
        println!("{line}");
    }
    Ok(())
}

fn tail_file(path: &Path, lines: usize) -> std::io::Result<Vec<String>> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let start = len.saturating_sub(64 * 1024);
    file.seek(SeekFrom::Start(start))?;
    let mut text = String::new();
    file.read_to_string(&mut text)?;
    let mut all: Vec<String> = text.lines().map(str::to_string).collect();
    if all.len() > lines {
        all = all.split_off(all.len() - lines);
    }
    Ok(all)
}

fn stop_daemon(data_dir: &Path) -> anyhow::Result<()> {
    let Some(pid) = read_pid(data_dir) else {
        println!("runtime 未运行。");
        return Ok(());
    };
    if !process_alive(pid) {
        let _ = std::fs::remove_file(pid_path(data_dir));
        println!("runtime 未运行。");
        return Ok(());
    }
    #[cfg(unix)]
    Command::new("kill").arg(pid.to_string()).status()?;
    #[cfg(windows)]
    Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    for _ in 0..50 {
        if !process_alive(pid) {
            let _ = std::fs::remove_file(pid_path(data_dir));
            println!("runtime 已停止。");
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    #[cfg(unix)]
    Command::new("kill")
        .args(["-KILL", &pid.to_string()])
        .status()?;
    let _ = std::fs::remove_file(pid_path(data_dir));
    println!("runtime 已停止。");
    Ok(())
}

struct CallbackState {
    expected: String,
    sender: Mutex<Option<oneshot::Sender<String>>>,
}

async fn pair_callback(
    query: web::Query<HashMap<String, String>>,
    state: web::Data<CallbackState>,
) -> HttpResponse {
    if query.get("state").map(String::as_str) != Some(state.expected.as_str()) {
        return HttpResponse::BadRequest().body("授权状态校验失败，请重新运行 fux-runtime join。");
    }
    let Some(code) = query.get("code").filter(|code| !code.is_empty()) else {
        return HttpResponse::BadRequest().body("授权响应缺少配对码。");
    };
    let mut sender = state.sender.lock().await;
    let Some(tx) = sender.take() else {
        return HttpResponse::Conflict().body("该授权请求已完成。");
    };
    let _ = tx.send(code.clone());
    HttpResponse::Ok()
        .content_type("text/html; charset=utf-8")
        .body("<!doctype html><html><body><h2>授权成功</h2><p>可以关闭此页面，runtime 正在连接控制面。</p></body></html>")
}

async fn browser_authorize(base_url: &str, name: &str) -> anyhow::Result<String> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    let callback = format!("http://127.0.0.1:{port}/callback");
    let state = hex::encode(rand::random::<[u8; 16]>());
    let (tx, rx) = oneshot::channel();
    let callback_state = web::Data::new(CallbackState {
        expected: state.clone(),
        sender: Mutex::new(Some(tx)),
    });
    let server = HttpServer::new(move || {
        App::new()
            .app_data(callback_state.clone())
            .route("/callback", web::get().to(pair_callback))
    })
    .workers(1)
    .listen(listener)?
    .run();
    let handle = server.handle();
    tokio::spawn(server);

    let mut url = reqwest::Url::parse(&format!("{}/pair", base_url.trim_end_matches('/')))?;
    url.query_pairs_mut()
        .append_pair("state", &state)
        .append_pair("name", name)
        .append_pair("callback", &callback);
    println!("请在浏览器中完成授权：{url}");
    if let Err(e) = open_browser(url.as_str()) {
        tracing::warn!("无法自动打开浏览器：{e}");
    }

    let result = timeout(Duration::from_secs(300), rx).await;
    handle.stop(true).await;
    match result {
        Ok(Ok(code)) => Ok(code),
        Ok(Err(_)) => anyhow::bail!("授权回调已关闭，请重试"),
        Err(_) => anyhow::bail!("等待授权超时（5 分钟），请重试"),
    }
}

fn open_browser(url: &str) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        Command::new("explorer").arg(url).spawn().map(|_| ())
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(url).spawn().map(|_| ())
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open").arg(url).spawn().map(|_| ())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = url;
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "当前平台不支持自动打开浏览器",
        ))
    }
}

fn config_path(data_dir: &Path) -> PathBuf {
    data_dir.join("runtime.json")
}

async fn save_config(data_dir: &Path, config: &RuntimeConfig) -> anyhow::Result<()> {
    let path = config_path(data_dir);
    tokio::fs::write(&path, serde_json::to_vec_pretty(config)?).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).await?;
    }
    Ok(())
}

async fn load_config(data_dir: &Path) -> anyhow::Result<RuntimeConfig> {
    let path = config_path(data_dir);
    let bytes = tokio::fs::read(&path).await.map_err(|e| {
        anyhow::anyhow!(
            "无法读取 {}：{e}。请先执行 fux-runtime join 完成配对。",
            path.display()
        )
    })?;
    Ok(serde_json::from_slice(&bytes)?)
}

async fn connect_loop(server: &str, token: &str, data_dir: &Path) -> anyhow::Result<()> {
    let mut reconnect_attempt = 0u32;
    loop {
        match run_connection(server, token, data_dir).await {
            Ok(true) => reconnect_attempt = 0,
            Ok(false) => {
                tracing::warn!("节点令牌已失效，runtime 退出；如需重新加入请使用新配对码。");
                return Ok(());
            }
            Err(e) => tracing::warn!("连接控制面失败: {e:#}"),
        }
        let delay = reconnect_delay(reconnect_attempt);
        tracing::info!("{delay} 秒后自动重连…");
        tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
        reconnect_attempt = reconnect_attempt.saturating_add(1);
    }
}

fn reconnect_delay(attempt: u32) -> u64 {
    30.min(1u64 << attempt.min(5))
}

/// 维持一次节点通道；返回 false 表示节点已删除，不应继续重连。
async fn run_connection(server: &str, token: &str, data_dir: &Path) -> anyhow::Result<bool> {
    // 2. 出站 WS 长连接
    let ws_url = format!(
        "{}/api/v1/node-channel?token={token}",
        server
            .replace("http://", "ws://")
            .replace("https://", "wss://")
    );
    let (ws, _) = tokio_tungstenite::connect_async(&ws_url).await?;
    let (mut ws_sink, mut ws_stream) = ws.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<RuntimeMsg>();

    let writer = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            let text = match serde_json::to_string(&msg) {
                Ok(text) => text,
                Err(_) => continue,
            };
            if ws_sink
                .send(tokio_tungstenite::tungstenite::Message::Text(text.into()))
                .await
                .is_err()
            {
                break;
            }
        }
    });

    let perms: Perms = Arc::new(Mutex::new(HashMap::new()));
    let cancels: Cancels = Arc::new(Mutex::new(HashMap::new()));
    let project_locks: ProjectLocks = Arc::new(Mutex::new(HashMap::new()));
    let active = Arc::new(std::sync::atomic::AtomicU32::new(0));

    // 心跳每 10 秒续约；能力在连接建立时及此后每分钟重新探测。
    let heartbeat = {
        let tx = tx.clone();
        let active = active.clone();
        tokio::spawn(async move {
            let mut tick = 0u64;
            loop {
                let load = active.load(std::sync::atomic::Ordering::Relaxed);
                let _ = tx.send(RuntimeMsg::Heartbeat { load });
                if tick.is_multiple_of(6) {
                    let capabilities = Capabilities {
                        os: std::env::consts::OS.to_string(),
                        clis: probe_clis(),
                        project_paths: vec![],
                        load,
                    };
                    let _ = tx.send(RuntimeMsg::Capabilities { capabilities });
                }
                tick = tick.wrapping_add(1);
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            }
        })
    };

    tracing::info!("已连接控制面，等待派发…");
    let mut removed = false;
    while let Some(Ok(msg)) = ws_stream.next().await {
        let text = match msg {
            tokio_tungstenite::tungstenite::Message::Text(t) => t.to_string(),
            tokio_tungstenite::tungstenite::Message::Ping(b) => {
                let _ = tx.send(RuntimeMsg::Pong);
                let _ = b;
                continue;
            }
            tokio_tungstenite::tungstenite::Message::Close(_) => break,
            _ => continue,
        };
        let msg: ServerMsg = match serde_json::from_str(&text) {
            Ok(m) => m,
            Err(_) => continue,
        };
        match msg {
            ServerMsg::Hello { approved, .. } => {
                if approved {
                    tracing::info!("节点已连接，可接收任务。");
                } else {
                    tracing::warn!("节点尚未上线，请重新运行 join 完成授权。");
                }
            }
            ServerMsg::Approval { approved } => {
                if !approved {
                    tracing::warn!("节点已被控制面移除，停止当前连接。");
                    removed = true;
                    break;
                }
            }
            ServerMsg::Dispatch { spec } => {
                let tx = tx.clone();
                let perms = perms.clone();
                let cancels = cancels.clone();
                let project_locks = project_locks.clone();
                let data_dir = data_dir.to_path_buf();
                let active = active.clone();
                active.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                tokio::spawn(async move {
                    execute_run(*spec, tx, perms, cancels, project_locks, data_dir).await;
                    active.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
                });
            }
            ServerMsg::Cancel { run_id } => {
                let map = cancels.lock().await;
                if let Some(c) = map.get(&run_id) {
                    let _ = c.send(());
                }
            }
            ServerMsg::Permission {
                request_id,
                decision,
                ..
            } => {
                let mut map = perms.lock().await;
                if let Some(p) = map.remove(&request_id) {
                    let _ = p.send(decision);
                }
            }
            ServerMsg::Push { request_id, spec } => {
                let tx = tx.clone();
                let data_dir = data_dir.to_path_buf();
                tokio::spawn(async move {
                    let workdir = push_workdir(
                        &data_dir,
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
                    let error = git::push_to(&workdir, remote, &spec.branch)
                        .await
                        .err()
                        .map(|e| format!("{e:#}"));
                    let _ = tx.send(RuntimeMsg::PushResult { request_id, error });
                });
            }
            ServerMsg::Ping => {
                let _ = tx.send(RuntimeMsg::Pong);
            }
        }
    }
    writer.abort();
    heartbeat.abort();
    perms.lock().await.clear();
    let mut running = cancels.lock().await;
    for (_, cancel) in running.drain() {
        let _ = cancel.send(());
    }
    tracing::info!("与控制面断开。");
    Ok(!removed)
}

fn push_workdir(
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

async fn prepare_workdir(data_dir: &Path, spec: &RunSpec) -> anyhow::Result<PathBuf> {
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
                let lp = std::path::PathBuf::from(p.local_path.clone().unwrap_or_default());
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
                let lp = std::path::Path::new(p.local_path.as_deref().unwrap_or(""));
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

struct RemoteSink {
    tx: mpsc::UnboundedSender<RuntimeMsg>,
    run_id: String,
    perms: Perms,
    /// 当前 ACP 会话 id：session_started 时写入，心跳/结束时上报
    session: tokio::sync::Mutex<String>,
}

#[async_trait::async_trait]
impl RunSink for RemoteSink {
    async fn emit(&self, kind: &str, payload: Value) {
        let _ = self.tx.send(RuntimeMsg::Event {
            run_id: self.run_id.clone(),
            kind: kind.to_string(),
            payload,
        });
    }
    async fn permission(&self, request: Value) -> String {
        let request_id = fux::new_id();
        let (otx, orx) = oneshot::channel();
        self.perms.lock().await.insert(request_id.clone(), otx);
        let _ = self.tx.send(RuntimeMsg::PermissionRequest {
            run_id: self.run_id.clone(),
            request_id: request_id.clone(),
            request,
        });
        match tokio::time::timeout(std::time::Duration::from_secs(130), orx).await {
            Ok(Ok(d)) => d,
            _ => {
                self.perms.lock().await.remove(&request_id);
                "reject".into()
            }
        }
    }
    async fn heartbeat(&self, turn_count: u32) {
        let _ = self.tx.send(RuntimeMsg::RunState {
            run_id: self.run_id.clone(),
            status: "running".into(),
            stop_reason: String::new(),
            turn_count,
            session_id: self.session.lock().await.clone(),
        });
    }

    /// 会话建立即上报，控制面据此把 acp_session_id 写进 runs（重试时可续接）。
    async fn session_started(&self, session_id: &str) {
        *self.session.lock().await = session_id.to_string();
        let _ = self.tx.send(RuntimeMsg::RunState {
            run_id: self.run_id.clone(),
            status: "running".into(),
            stop_reason: String::new(),
            turn_count: 0,
            session_id: session_id.to_string(),
        });
    }
    async fn pending_guidance(&self) -> Vec<String> {
        // 远程运行的引导评论在派发时注入（v1）
        vec![]
    }
}

async fn execute_run(
    spec: RunSpec,
    tx: mpsc::UnboundedSender<RuntimeMsg>,
    perms: Perms,
    cancels: Cancels,
    project_locks: ProjectLocks,
    data_dir: PathBuf,
) {
    let run_id = spec.run_id.clone();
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
        Ok(w) => w,
        Err(e) => {
            let _ = tx.send(RuntimeMsg::Finish {
                run_id,
                status: "failed".into(),
                stop_reason: "interrupted".into(),
                turn_count: 0,
                session_id: String::new(),
                pushed: false,
                head: None,
                error: Some(format!("准备工作区失败: {e:#}")),
            });
            return;
        }
    };
    let mut spec = spec;
    spec.workdir = workdir.clone();
    let (cancel_tx, cancel_rx) = mpsc::unbounded_channel();
    cancels.lock().await.insert(run_id.clone(), cancel_tx);
    let sink = Arc::new(RemoteSink {
        tx: tx.clone(),
        run_id: run_id.clone(),
        perms,
        session: tokio::sync::Mutex::new(String::new()),
    });
    let outcome: RunOutcome = fux::runner::execute(spec.clone(), sink, cancel_rx).await;
    cancels.lock().await.remove(&run_id);

    // 完成 → 仅提交；是否推送由审核阶段人工决定。
    let pushed = false;
    let mut head = None;
    let mut error = outcome.error.clone();
    if outcome.status == "finished" && git::is_repo(&workdir).await {
        match git::commit_all(&workdir, &format!("fux(task): {}", spec.title)).await {
            Ok(h) => head = h,
            Err(e) => error = Some(format!("git commit 失败: {e:#}")),
        }
        // 无新提交时仍上报分支 HEAD，供下游节点引用产物
        if head.is_none() && error.is_none() {
            head = git::git(&workdir, &["rev-parse", "HEAD"]).await.ok();
        }
    }
    let status = if outcome.status == "finished" && error.is_some() {
        "failed".to_string()
    } else {
        outcome.status.clone()
    };
    let stop_reason = if status == "failed" && outcome.status == "finished" {
        "interrupted".to_string()
    } else {
        outcome.stop_reason.clone()
    };
    let _ = tx.send(RuntimeMsg::Finish {
        run_id,
        status,
        stop_reason,
        turn_count: outcome.turn_count,
        session_id: outcome.session_id.clone(),
        pushed,
        head,
        error,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn runtime_config_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let config = RuntimeConfig {
            server: "http://127.0.0.1:8080".into(),
            token: "test-token".into(),
            node_id: "node-1".into(),
            name: "test-node".into(),
        };
        save_config(dir.path(), &config).await.unwrap();
        let loaded = load_config(dir.path()).await.unwrap();
        assert_eq!(loaded.server, config.server);
        assert_eq!(loaded.token, config.token);
        assert_eq!(loaded.node_id, config.node_id);
        assert_eq!(loaded.name, config.name);
    }

    #[actix_web::test]
    async fn pair_callback_validates_state_and_returns_code() {
        use actix_web::{http::StatusCode, test};

        let (tx, rx) = oneshot::channel();
        let state = web::Data::new(CallbackState {
            expected: "expected-state".into(),
            sender: Mutex::new(Some(tx)),
        });
        let app = test::init_service(
            App::new()
                .app_data(state)
                .route("/callback", web::get().to(pair_callback)),
        )
        .await;
        let request = test::TestRequest::get()
            .uri("/callback?state=expected-state&code=pair-code")
            .to_request();
        let response = test::call_service(&app, request).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(rx.await.unwrap(), "pair-code");
    }

    #[test]
    fn tail_file_returns_requested_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("runtime.log");
        std::fs::write(&path, "1\n2\n3\n4\n").unwrap();
        assert_eq!(tail_file(&path, 2).unwrap(), vec!["3", "4"]);
    }
}
