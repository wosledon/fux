//! 节点通道协议（runtime ↔ 控制面，出站 WebSocket）。
use crate::runner::{MergeCheckSpec, ModelProbeSpec, PushSpec, RunSpec};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMsg {
    Hello {
        node_id: String,
        approved: bool,
    },
    Approval {
        approved: bool,
    },
    Dispatch {
        spec: Box<RunSpec>,
    },
    Cancel {
        run_id: String,
    },
    Permission {
        run_id: String,
        request_id: String,
        decision: String,
    },
    Push {
        request_id: String,
        spec: Box<PushSpec>,
    },
    CheckMerge {
        request_id: String,
        spec: Box<MergeCheckSpec>,
    },
    ProbeModels {
        request_id: String,
        spec: Box<ModelProbeSpec>,
    },
    Ping,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RuntimeMsg {
    Heartbeat {
        load: u32,
    },
    Capabilities {
        capabilities: Capabilities,
    },
    Event {
        run_id: String,
        kind: String,
        payload: Value,
    },
    RunState {
        run_id: String,
        status: String,
        stop_reason: String,
        turn_count: u32,
        session_id: String,
    },
    PermissionRequest {
        run_id: String,
        request_id: String,
        request: Value,
    },
    Finish {
        run_id: String,
        status: String,
        stop_reason: String,
        turn_count: u32,
        session_id: String,
        pushed: bool,
        head: Option<String>,
        error: Option<String>,
    },
    PushResult {
        request_id: String,
        error: Option<String>,
    },
    MergeCheckResult {
        request_id: String,
        merged: bool,
        head: Option<String>,
        error: Option<String>,
    },
    ModelProbeResult {
        request_id: String,
        catalog: Option<Value>,
        error: Option<String>,
    },
    Pong,
}

/// 节点能力上报。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub os: String,
    pub clis: Vec<String>,
    pub project_paths: Vec<String>,
    pub load: u32,
}

/// 探测本机已安装的 ACP CLI。
pub fn probe_clis() -> Vec<String> {
    let mut found = vec![];
    for name in [
        "codex-acp",
        "opencode",
        "pi-acp",
        "copilot",
        "qwen",
        "fux-mock-agent",
    ] {
        if crate::acp::resolve_command(name).is_some() {
            found.push(name.to_string());
        }
    }
    found
}
