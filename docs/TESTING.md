# 测试指南

本文只写「怎么跑、怎么加」；功能需求见 [PRD.md](PRD.md)，命令速查见 [AGENTS.md](../AGENTS.md)。

## 现有测试（共 61 个：32 单元 + 29 集成）

| 位置                       | 名称                                             | 覆盖                                                                                 |
| -------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `tests/api.rs`             | `auth_workspace_and_rbac`                        | 建卡 / 非法转移 409 / 用户认领 403 / 邀请码一次性 / member 越权 403 / 事件 seq 递增 |
| `tests/api.rs`             | `review_rework_archive_loop`                     | 未合并批准 409 → `manualConfirm` → 评论返工 → 置 merged 后批准 → 归档                |
| `tests/api.rs`             | `e2e_mock_agent_delivery`                        | 真实拉起 mock agent：项目目录执行 → 时间线事件 → git 提交 → 审核中                  |
| `tests/api.rs`             | `review_push_updates_delivery_and_returns_create_url` | 审核阶段手动推送交付分支、更新交付状态并返回 PR/MR 创建页链接               |
| `tests/api.rs`             | `e2e_interrupt_retry_then_block`                 | 中断自动重试 2 次后阻塞                                                            |
| `tests/api.rs`             | `watchdog_loop_trip`                             | 10 次相同工具调用触发质量阀熔断                                                   |
| `tests/api.rs`             | `assistant_sessions_and_chat`                    | 助理无智能体拦截、多会话创建、SSE 流式对话、消息列表、重命名与删除                  |
| `tests/api.rs`             | `workflow_dag_run_and_rewind`                    | 工作流 DAG 校验、两节点自动推进、节点产物、交付生成、驳回重跑、从节点返工          |
| `tests/api.rs`             | `workflow_condition_executes_only_the_selected_branch` | 条件节点只执行命中分支，未命中独占下游自动跳过并收敛审核                          |
| `tests/api.rs`             | `task_references_must_belong_to_the_same_workspace` | 项目、智能体、类型、泳道跨工作区引用拒绝                                           |
| `tests/api.rs`             | `unblocking_normal_task_returns_to_ready_instead_of_stuck_in_progress` | 普通任务解除阻塞后重新排队，不进入无 Run 的进行中状态              |
| `tests/api.rs`             | `concurrent_transitions_respect_expected_version` | 并发状态转移同一版本只能成功一次                                                   |
| `tests/api.rs`             | `copilot_github_config_import_and_runtime_injection` | Copilot instructions/agents/skills 导入、RBAC、覆盖策略与运行时指令注入             |
| `tests/api.rs`             | `qwen_cli_is_seeded_with_acp_args`                  | Qwen Code 默认 CLI 条目、`qwen --acp` 参数与探测结果                              |
| `tests/api.rs`             | `workflow_instance_keeps_snapshot_after_template_edit_and_delete` | 模板编辑/删除不改变已发起工作流实例                                  |
| `tests/api.rs`             | `condition_stage_cannot_be_manually_skipped`       | 条件节点禁止人工跳过，避免下游永久等待                                          |
| `tests/api.rs`             | `concurrent_workflow_finalize_is_idempotent`        | 并发推进只生成一次 workflow.completed 并收敛到 review                            |
| `tests/api.rs`             | `task_type_defaults_and_variables_drive_instantiation` | 任务模板必填/选项/未知变量校验与默认项目、优先级、标签、指派、泳道实例化          |
| `tests/api.rs`             | `save_task_as_type_preserves_content_and_defaults`  | 从现有任务另存为任务类型并保留内容与默认属性                                      |
| `tests/api.rs`             | `workflow_run_applies_task_type_template`           | 工作流发起叠加任务类型模板、变量与默认执行上下文                                  |
| `src/server/domain.rs`     | `transition_table` / `user_permissions`          | T1–T11 合法性与用户子集                                                             |
| `src/server/workflow.rs`   | `validate_dag` / `readiness_and_sinks`            | DAG 校验、就绪判定、汇点与下游集                                                   |
| `src/server/workflow.rs`   | `condition_*`                                     | 条件分支真实结果门控、嵌套条件、cases 边环检测与返工下游                           |
| `src/acp.rs`               | 单元测试                                         | ACP 配置项/模型目录、Qwen model 与 thought_level 识别                              |
| `src/runner.rs`            | `qwen_effort_uses_reasoning_effort_flag`         | Qwen 1.0 推理强度通过 `--reasoning-effort` 启动参数注入                            |
| `src/server/api/task_types.rs` | `task_types::tests`                           | 模板变量必填/选项/未知键校验与安全单次渲染                                        |
| `src/git.rs`               | 单元测试                                         | PR/MR 链接推导、相对路径 worktree、共享目录任务分支切换                            |
| `src/server/secrets.rs`    | `roundtrip`                                      | AES-256-GCM 加解密                                                                 |
| `src/server/gitflow.rs`    | `summary_truncation_keeps_utf8_boundaries`        | 中文摘要按 UTF-8 边界截断                                                          |
| `src/cmd/fux-runtime.rs`   | `runtime_config_round_trip`                      | 配对配置持久化与 `fux-runtime run` 重连前加载                                       |
| `src/cmd/fux_mcp_tools.rs` | `exposes_workspace_management_tools`             | 内置 MCP 工具清单、必选工具与重名检查                                              |
| `src/server/gitflow.rs`    | `finish_run_ignores_deleted_run`                 | 任务删除后迟到的 Run 结束回调被忽略                                                |
| `src/server/gitflow.rs`    | `completion_does_not_push_until_review`          | 完成交付只提交，不自动推送远程分支                                                |

```powershell
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test                                                     # 全部
cargo test --test api                                          # 只跑集成
cargo test --test api e2e_mock_agent_delivery -- --nocapture    # 单个 + 打印输出
cargo test --lib transition_table                              # 单个单测
cd frontend; npm run lint                                     # ESLint
cd frontend; npm run format:check                              # Prettier
cd frontend; npm run build                                     # tsc 双检 + vite build
cd frontend; npm audit --omit=dev                              # 生产依赖审计
```

## 集成测试约定（`tests/api.rs`）

- `setup()` 用 `tempfile::tempdir()` + `db::init()` 建独立库，手搓 `AppState`，**不启动** `server::run()` 与 HTTP 监听。
- `app!` 宏把 `api::routes` 挂到 `/api/v1` 并返回 `test::init_service`；请求统一走 `call(app, TestRequest) -> (u16, Value)`。
- 辅助：`register(name)` 注册并取 token、`auth(req, token)` 加 Bearer、`create_ws(token)` 建工作区并断言默认 7 条泳道。
- 断言错误码一律比对 `u16`，断言业务事实读事件流（`task_events`）而不是只看 `tasks` 行，避免漏掉「状态变了但没落事件」。

## e2e 前提

- `git` 必须在 PATH（测试直接 `Command::new("git")`）。
- 通过 `env!("CARGO_BIN_EXE_fux-mock-agent")` 拿到 mock 二进制路径，写入 CLI 条目，由调度器真实拉起子进程；`scheduler::spawn` 起的后台循环在测试结束后不会自动停止，断言请用「轮询 + 超时」（现有用例约 40s）。
- mock 提示词关键字：`LOOP` 循环、`FAIL` 中断、`SLEEP` 停滞、`ASK` 权限请求。

## 加新测试的检查清单

1. 需要前置数据时复用 `register` / `create_ws`，不要跨用例共享状态。
2. 涉及时间/租约的断言不要 `sleep` 猜时间，直接读库或用 `watchdog::scan_once` 这类可手动触发的入口。
3. 新增默认泳道 / 默认任务类型会破坏 `create_ws` 的「7 条泳道」断言，同步修改。
4. 前端目前没有组件测试框架，改动后至少跑 `npm run lint`、`npm run format:check`、`npm run build`，并按 `README.md` 的 5 分钟演示路径手测关键流程。
