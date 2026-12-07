# 安装 fux-runtime

`fux-runtime` 是 Fux 的独立执行节点，用于在另一台机器上运行 ACP CLI、检出项目并上报任务过程。它通过出站 WebSocket 连接控制面，不需要开放入站端口。

## 前置条件

- 已安装 `git`，并能访问需要执行的项目仓库。
- 已安装并登录至少一个 ACP CLI（Codex、OpenCode、Pi、Copilot CLI 或 Qwen Code）。
- 控制面节点页已生成一次性配对码。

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

## 从前端静态目录安装

`cd frontend && npm run build` 会额外编译 release runtime，并把二进制、安装脚本、说明和校验文件写入 `frontend/dist/runtime/`。将整个 `frontend/dist` 部署为静态站点后，可直接安装：

```bash
curl -fsSL https://<站点>/runtime/install-runtime.sh | bash -s -- --base-url https://<站点>/runtime
```

```powershell
$script = irm https://<站点>/runtime/install-runtime.ps1
& ([scriptblock]::Create($script)) -BaseUrl https://<站点>/runtime
```

安装脚本会下载对应平台的 runtime，并按 `SHA256SUMS` 校验后安装。默认携带构建主机所在平台；跨平台构建可通过 `FUX_RUNTIME_TARGET` 指定，例如：

```bash
FUX_RUNTIME_TARGET=linux-aarch64 npm run build
```

## 配对并加入控制面

在目标机器执行：

```bash
fux-runtime join http://<控制面地址>:8080 --code <一次性配对码> --name <节点名称>
```

首次配对会把节点令牌保存到数据目录下的 `runtime.json`，然后建立连接。返回 Fux 节点页点击「批准调度」后，节点即可接收任务。

默认数据目录是当前目录下的 `fux-data`。生产或服务化运行建议指定固定目录：

```bash
fux-runtime join http://fux.example.com:8080 --code <配对码> --data-dir /var/lib/fux-runtime
```

`runtime.json` 包含节点通道令牌，请勿提交到仓库或分享给他人。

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
ExecStart=/usr/local/bin/fux-runtime run --data-dir /var/lib/fux-runtime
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

- 操作：`fux-runtime.exe run --data-dir "%LOCALAPPDATA%\fux-runtime"`
- 触发器：用户登录时，或根据需要选择系统启动时
- 失败重启：每隔 1 分钟重试，最多 3 次

建议使用独立服务账户，并确保该账户能访问项目仓库和 CLI 登录凭据。

## 常见问题

- **配对码已使用**：配对码只能使用一次；重新加入请在控制面生成新配对码。
- **节点一直等待批准**：配对成功后仍需管理员在节点页批准。
- **连接失败**：确认控制面地址、出站 WebSocket 代理和防火墙规则；runtime 会自动重连。
- **CLI 未探测到**：在目标机器确认 CLI 已在 PATH 中，或使用 Fux 支持的 Windows 安装路径回退。
