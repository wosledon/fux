//! 本地 runtime 生命周期：控制面只生成节点凭据并拉起执行器，不直接执行任务 git/ACP。
use crate::server::SharedState;
use anyhow::Result;
use serde_json::json;
use std::path::PathBuf;
use std::process::Command;

pub async fn start(state: SharedState, api_base: &str) -> Result<()> {
    let token: String = sqlx::query_scalar(
        "INSERT INTO nodes (id, name, mode, token, approved, conn_status, capabilities) \
         VALUES ('local', '本地 runtime', 'runtime', ?, 1, 'offline', '{}') \
         ON CONFLICT(id) DO UPDATE SET \
           name = '本地 runtime', mode = 'runtime', approved = 1, conn_status = 'offline', capabilities = '{}', \
           token = CASE WHEN nodes.token = '' THEN excluded.token ELSE nodes.token END \
         RETURNING token",
    )
    .bind(hex::encode(rand::random::<[u8; 24]>()))
    .fetch_one(&state.db)
    .await?;

    let data_dir = state.data_dir.join("local-runtime");
    tokio::fs::create_dir_all(&data_dir).await?;
    let config_path = data_dir.join("runtime.json");
    let config = json!({
        "server": api_base,
        "token": token,
        "node_id": "local",
        "name": "本地 runtime",
    });
    tokio::fs::write(&config_path, serde_json::to_vec_pretty(&config)?).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&config_path, std::fs::Permissions::from_mode(0o600)).await?;
    }

    let executable = runtime_executable()?;
    if !executable.exists() {
        tracing::warn!(
            "未找到本地 runtime：{}；任务将等待可用节点",
            executable.display()
        );
        return Ok(());
    }
    match Command::new(&executable)
        .arg("run")
        .arg("--data-dir")
        .arg(&data_dir)
        .spawn()
    {
        Ok(_) => tracing::info!("本地 runtime 已启动：{}", executable.display()),
        Err(error) => tracing::warn!("本地 runtime 启动失败：{error:#}"),
    }
    Ok(())
}

fn runtime_executable() -> Result<PathBuf> {
    let current = std::env::current_exe()?;
    let dir = current
        .parent()
        .ok_or_else(|| anyhow::anyhow!("无法确定控制面可执行文件目录"))?;
    let name = if cfg!(windows) {
        "fux-runtime.exe"
    } else {
        "fux-runtime"
    };
    Ok(dir.join(name))
}
