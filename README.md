# Fux — AI 工作台

以「自驱动看板 + 标准工作流」为核心的 AI 工作台：人定义目标、评审结果；智能体按固化工作流认领任务、执行工作、流式交付过程。

设计文档见 [`docs/PRD.md`](docs/PRD.md)（v0.3 决策确认稿）。

## 核心原则

- **不自建 Agent loop**：一切智能体（含 AI 助理）绑定 ACP CLI + 模型 + 推理强度
- **任务执行交给 runtime**：任务、调度和事件由 Fux 控制面负责；任务 Run 的 clone / worktree / ACP 运行 / commit / push / 合并检测全部在 runtime 节点执行
- **不接 Git 平台 API**：git 原生（worktree / push / 合并检测），凭据用户在节点自理
- **不做集群**：单控制面 + runtime 安装即注册（出站 WS，浏览器授权后自动上线）
- **不做成本预算**：质量阀防失控（循环 / 停滞 / 中断 / 硬上限熔断）
- **交付审核可选 PR/MR**：默认本地提交；审核时选择推送并打开创建页，再凭链接做合并检测，无远程可由管理员人工确认
- **不做团队/主管分派**：编排统一走工作流 DAG（节点绑定智能体），依赖满足即并行，支持条件分支

## 技术栈

| 层   | 技术                                                                            |
| ---- | ------------------------------------------------------------------------------- |
| 后端 | Rust · Actix-web · SQLx（SQLite 默认，PG 可选）· tokio                          |
| 前端 | React 19 · TypeScript · MUI (Material Design) · TanStack Query · dnd-kit · Vite |
| 协议 | ACP（JSON-RPC 2.0 over stdio）· SSE（时间线/看板）· WebSocket（节点通道）       |

## 目录结构

```
src/
  main.rs            控制面入口（fux）
  lib.rs             共享库
  acp.rs             ACP Client（NDJSON framing、权限请求、取消）
  git.rs             git 工具（worktree/push/合并检测/PR 链接推导）
  proto.rs           节点通道协议 + CLI 能力上报
  runner.rs          通用 ACP 运行器（RunSink 抽象）
  runtime.rs         runtime 执行层：仓库检出、worktree、提交、推送、合并检测、模型探测
  server/            控制面：api/ 调度器 质量阀 事件溯源 节点WS 助理
  cmd/               辅助二进制（显式 [[bin]]，autobins=false）
    fux-runtime.rs     节点执行器：安装即注册
    fux-mock-agent.rs  演示/测试用 ACP mock（LOOP/FAIL/SLEEP/ASK 关键字驱动）
    fux-mcp.rs         内置 workspace MCP Server（助理管理工作台）
migrations/          SQLx 迁移
tests/api.rs         集成测试（RBAC/状态机/端到端/重试/质量阀）
frontend/            React 19 + MUI 前端
```

## 快速开始

```powershell
# 1. 构建后端与前端静态目录
cargo build
cd frontend
npm ci
npm run build                          # 同时生成 dist/runtime 静态资源
cd ..

# 2. 启动控制面（把 target/debug 加入 PATH 以便探测 mock/mcp）
$env:PATH = "$PWD\target\debug;$env:PATH"
$env:FUX_DATA_DIR = "$PWD\data"        # 可选，默认 ./data
$env:FUX_JWT_SECRET = "change-me"      # 生产必设
$env:FUX_MASTER_KEY = "change-me-too"  # 密钥库加密，生产必设
.\target\debug\fux.exe                 # 前端与 API 同端口：http://localhost:8080
```

浏览器打开 http://localhost:8080 → 注册 → 新建工作区。控制面启动时会自动拉起同机 `fux-runtime` 作为「本地 runtime」；只有节点在线且上报了所需 CLI 时才派发任务。开发前端时可单独运行 `cd frontend; npm run dev`。

### 飞书登录

1. 在飞书开放平台创建网页应用，启用网页登录。
2. 复制 `fux.toml.example` 为 `fux.toml`，填写 `app_id` 和 `app_secret`。
3. 重启控制面后，直接访问 `/feishu-setup`，复制页面展示的回调地址。
4. 将回调地址填入飞书开放平台网页应用的「重定向 URL」配置。

登录页会自动显示「飞书登录」。首次飞书授权会创建本地用户，之后按飞书 `open_id` 自动登录。

### 5 分钟演示（mock agent）

1. **项目**页：添加本地目录项目（任意 git 仓库，或空目录自动 init）
2. **智能体**页：新建智能体，CLI 绑定选「Mock（演示/测试）」，审批策略「全自动」
3. **看板**：新建任务（关联项目、指派该智能体、选择是否创建独立 Worktree）→ 打开抽屉点「规划完成 → 待办」
4. 观察：自动认领 → 进行中 → 时间线流式输出（思考/消息/计划/工具调用）→ git 提交 → 审核中
5. **审核与详情**：默认保留本地交付；有远程时可点「推送并打开创建页」，无 remote 时勾选人工确认 → 批准 → 归档
6. 已完成任务评论 → 自动返工回待办；进行中评论 → turn 结束后注入引导

mock 提示词关键字：`LOOP`=循环抽搐（触发质量阀）`FAIL`=突然中断（自动重试≤2）`SLEEP`=停滞 `ASK`=权限请求。

### 接入真实 CLI

节点上安装并认证任一 CLI（认证用户自理）：

| CLI         | 启动                                     | 认证                                            |
| ----------- | ---------------------------------------- | ----------------------------------------------- |
| Codex       | `codex-acp`（适配器）                    | codex 登录                                      |
| OpenCode    | `opencode acp`（原生）                   | `opencode auth login`                           |
| Pi          | `pi-acp`（桥接 `pi --mode rpc`）         | pi 供应商配置                                   |
| Copilot CLI | `copilot --acp --stdio`（原生，preview） | `/login` 或 `COPILOT_GITHUB_TOKEN`（支持 BYOK） |
| Qwen Code  | `qwen --acp`（原生 ACP）               | API Key / Provider 配置                        |

在「CLI 接入」页查看在线 runtime 节点上报的 CLI 能力；创建智能体时按首选节点过滤可绑定 CLI，模型目录也由对应节点实际启动 ACP 读取。节点未安装、未登录或缺少仓库权限时，任务会等待或失败，不会回退到控制面执行。

### 多节点

1. 复制节点页的一条安装命令
2. 在另一台机器执行，脚本会安装 runtime、校验 SHA256 并自动打开授权页：
   - Windows：`$script = irm http://<控制面>:8080/runtime/install-runtime.ps1; & ([scriptblock]::Create($script)) -BaseUrl http://<控制面>:8080/runtime -Join`
   - macOS / Linux：`curl -fsSL http://<控制面>:8080/runtime/install-runtime.sh | bash -s -- --base-url http://<控制面>:8080/runtime --join`
   - 也可从 [Releases](https://github.com/wosledon/fux/releases/latest) 手动下载对应平台的压缩包
3. 在浏览器登录并点击「授权此节点」即可完成注册并自动上线；runtime 默认后台运行，可用 `fux-runtime status` 查看状态
4. 节点归属于授权用户；工作区管理员可查看全部节点，调度按「项目本地性 → 节点在线/批准 → CLI 实际能力 → 工作区成员节点」选择
5. 没有匹配节点时任务保持等待；节点失联 → 租约过期任务自动回收（重试≤3 后阻塞）

安装目录、升级与服务化配置见 [`docs/RUNTIME.md`](docs/RUNTIME.md)。

## 测试

```powershell
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test    # 64/64：状态机/RBAC/工作流/实例快照/条件分支/并发收敛/任务模板/runtime 能力调度/Copilot 导入/Qwen CLI/mock 端到端/质量阀
cd frontend; npm run lint
cd frontend; npm run format:check
cd frontend; npm run build   # tsc + vite + runtime 静态资源
```

## 关键机制

- **状态机**（`server/domain.rs`）：T1–T11 显式转移表，非法转移 409；用户/智能体/系统权限分离；乐观锁防并发冲突
- **事件溯源**：`task_events` 单调 seq，SSE `Last-Event-ID` 续传；时间线=事件投影
- **认领租约**：原子 UPDATE 认领，10s 心跳/30s 租约，过期回收
- **runtime 执行边界**：控制面只派发 RunSpec；节点负责 clone/fetch/worktree、ACP CLI、提交、推送和合并检测。CLI 可用性与模型目录均以节点上报/探测结果为准
- **工作流**：`workflows` 模板（发起变量 + 智能体/逻辑节点 DAG + 节点级重试）+ `runs` 节点实例，依赖满足即并行；发起时保存实例快照，模板后续编辑/删除不影响运行中的任务；看板卡片显示工作流，详情可看每个节点的状态与过程
- **任务模板**：结构化变量与默认项目/优先级/标签/指派/入口泳道，建卡与工作流发起均可复用，支持从任务另存为类型
- **Copilot 兼容**：项目页可导入 `.github` 的 instructions、agents 与 skills；非 Copilot CLI 自动注入项目指令，Copilot CLI 使用原生 `.github` 读取
- **质量阀**（`server/watchdog.rs`）：连续 10 次相同工具调用→熔断不重试；静默 240s→熔断；中断→自动重试≤2；200 轮/60min 硬上限
- **评论语义**：进行中→引导注入；已完成→返工；已阻塞→解答自动解除；审核中→评审意见
- **密钥库**：仅 MCP env/headers，AES-256-GCM；git/模型凭据不经 Fux

## 环境变量

| 变量           | 默认             | 说明                    |
| -------------- | ---------------- | ----------------------- |
| FUX_ADDR       | 0.0.0.0:8080     | 监听地址                |
| FUX_DATA_DIR   | ./data           | 控制面数据目录；本地 runtime 数据位于 `data/local-runtime` |
| FUX_FRONTEND_DIR | ./frontend/dist | 前端静态目录            |
| FUX_CONFIG_FILE | fux.toml | 配置文件路径 |
| FUX_JWT_SECRET | dev 默认（告警） | JWT 签名                |
| FUX_MASTER_KEY | dev 默认         | 密钥库加密              |
| RUST_LOG       | info             | 日志级别                |