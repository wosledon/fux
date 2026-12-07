# 安装 fux-runtime

`fux-runtime` 是 Fux 的独立执行节点，用于运行任务智能体的 ACP CLI、检出项目、提交/推送代码并上报任务过程。它通过出站 WebSocket 连接控制面，不需要开放入站端口。任务执行相关的 git 和 ACP 不在控制面运行。

## 本地 runtime

控制面启动时会自动创建「本地 runtime」节点，并把连接信息写入 `$FUX_DATA_DIR/local-runtime/runtime.json`，然后拉起同目录下的 `fux-runtime`。无需额外安装或配对即可在本机执行任务。

本地 runtime 只是可选节点，不保证一定可用：

- 节点必须在线且已批准。
- 智能体绑定的 CLI 必须出现在节点上报的 `clis` 能力列表中。
- CLI 登录、Git 凭据和仓库访问权限都在运行 runtime 的机器上配置。
- 没有匹配节点时任务保持等待，不会回退到控制面执行。

## 前置条件

- 已安装 `git`，并能访问需要执行的项目仓库。
- 已安装并登录至少一个 ACP CLI（Codex、OpenCode、Pi、Copilot CLI 或 Qwen Code）。
- 已有一个可登录的 Fux 用户账号（浏览器授权推荐）。

## 一行安装

### Windows（PowerShell）

```powershell
irm https://raw.githubusercontent.com/wosledon/fux/main/scripts/install-runtime.ps1 | iex
```

安装到 `%LOCALAPPDATA%\Programs\fux-runtime`，并加入当前用户 PATH。完成后请重新打开终端。

### macOS / Linux

```bash
curl -fsSL https://raw.githubusercontent.com/wosledon/fux/main/scripts/install-runtime.sh | bash
```

安装到 `~/.local/bin`。如果该目录不在 PATH 中，可执行：

```bash
export PATH="$HOME/.local/bin:$PATH"
```

安装脚本会下载 GitHub Release 中的二进制，并使用 `SHA256SUMS` 校验完整性。

## 手动下载

打开 [Fux Releases](https://github.com/wosledon/fux/releases/latest)，选择与目标机器匹配的压缩包：

| 平台 | 架构 | 文件 |
| --- | --- | --- |
| Windows | x86_64 | `fux-runtime-v<版本>-windows-x86_64.zip` |
| Linux | x86_64 | `fux-runtime-v<版本>-linux-x86_64.tar.gz` |
| Linux | arm64 | `fux-runtime-v<版本>-linux-aarch64.tar.gz` |
| macOS | Intel | `fux-runtime-v<版本>-macos-x86_64.tar.gz` |
| macOS | Apple Silicon | `fux-runtime-v<版本>-macos-aarch64.tar.gz` |

解压后确认版本：

```bash
fux-runtime --version
```

Windows 使用 `fux-runtime.exe --version`。

## 从控制面静态目录一键安装

`cd frontend && npm run build` 会额外编译 release runtime，并把二进制、安装脚本、说明和校验文件写入 `frontend/dist/runtime/`。后端启动时会直接托管 `frontend/dist`，因此前端、API 和 runtime 资源共用同一个端口：

```bash
curl -fsSL http://<控制面>:8080/runtime/install-runtime.sh | bash -s -- --base-url http://<控制面>:8080/runtime --join
```

```powershell
$script = irm http://<控制面>:8080/runtime/install-runtime.ps1
& ([scriptblock]::Create($script)) -BaseUrl http://<控制面>:8080/runtime -Join
```

安装脚本会下载对应平台的 runtime，并按 `SHA256SUMS` 校验后安装，然后自动打开浏览器授权页。登录并确认后即可完成注册。默认携带构建主机所在平台；跨平台构建可通过 `FUX_RUNTIME_TARGET` 指定，例如：

```bash
FUX_RUNTIME_TARGET=linux-aarch64 npm run build
```

## 配对并加入控制面

推荐使用浏览器授权，无需手动复制配对码：

```bash
fux-runtime join --base-url http://<控制面Web地址> --name <节点名称>
```

runtime 会自动打开授权页。登录 Fux 并点击「授权此节点」后，runtime 会通过本地回调取得一次性配对码并自动完成配对，随后节点自动上线，无需二次批准。节点归属于授权时的 Fux 用户，仅本人可查看和删除；工作区管理员可查看全部节点。`--base-url` 应填写控制面 Web 地址，前端由后端同端口托管。

也可继续使用手动配对码：

```bash
fux-runtime join http://<控制面地址>:8080 --code <一次性配对码> --name <节点名称>
```

首次配对会把节点令牌保存到数据目录下的 `runtime.json`，然后建立连接。配对成功后节点自动上线，无需额外批准即可接收任务。`join` 和 `run` 默认在后台运行，命令会直接返回；需要前台调试时加 `--foreground`。

默认数据目录是当前目录下的 `fux-data`。生产或服务化运行建议指定固定目录：

```bash
fux-runtime join http://fux.example.com:8080 --code <配对码> --data-dir /var/lib/fux-runtime
```

`runtime.json` 包含节点通道令牌，请勿提交到仓库或分享给他人。后台进程 PID 保存在 `runtime.pid`，运行日志写入 `runtime.log`。

## 常用命令

```bash
fux-runtime status                 # 查看节点、控制面、进程状态和日志路径
fux-runtime logs --lines 100        # 查看最后 100 行日志
fux-runtime stop                   # 停止后台进程
fux-runtime restart                # 重启后台进程
fux-runtime run --foreground       # 前台调试运行
fux-runtime --verbose run --foreground  # 前台详细日志
```

默认只输出警告和错误日志；加 `--verbose` 可查看连接、重连等信息。

## 重启与升级

配对完成后，重启不再需要配对码：

```bash
fux-runtime run --data-dir /var/lib/fux-runtime
```

升级时重新执行一行安装脚本，或下载新版本覆盖二进制，然后重启 runtime。

## 服务化运行

### Linux（systemd）

创建 `/etc/systemd/system/fux-runtime.service`：

```ini
[Unit]
Description=Fux Runtime
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=fux
ExecStart=/usr/local/bin/fux-runtime run --data-dir /var/lib/fux-runtime --foreground
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

然后执行：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now fux-runtime
sudo journalctl -u fux-runtime -f
```

### Windows（任务计划程序）

使用「任务计划程序」创建任务：

- 操作：`fux-runtime.exe run --data-dir "%LOCALAPPDATA%\fux-runtime" --foreground`
- 触发器：用户登录时，或根据需要选择系统启动时
- 失败重启：每隔 1 分钟重试，最多 3 次

建议使用独立服务账户，并确保该账户能访问项目仓库和 CLI 登录凭据。

## 常见问题

- **配对码已使用**：配对码只能使用一次；重新加入请在控制面生成新配对码。
- **配对后看不到任务**：确认节点显示在线，且所需 CLI 已安装并在目标机器登录；配对成功后会自动上线。
- **任务一直等待**：检查是否有在线 runtime 上报了智能体绑定的 CLI；本地项目只能由本地 runtime 执行。
- **连接失败**：确认控制面地址、出站 WebSocket 代理和防火墙规则；runtime 会自动重连。
- **CLI 未探测到**：在目标机器确认 CLI 已在 PATH 中，或使用 Fux 支持的 Windows 安装路径回退。
