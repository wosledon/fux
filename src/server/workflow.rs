//! 工作流（DAG 多节点编排）：模板校验、节点推进、产物交接、多项目交付。
//! 设计见 docs/WORKFLOW.md；节点状态由 runs 派生，不新增任务状态。
use crate::runner::UpstreamSpec;
use crate::server::SharedState;
use crate::server::api::{agents, projects, workspaces};
use crate::server::domain::{self, MoveOpts};
use crate::server::error::{ApiError, ApiResult};
use crate::server::events;
use crate::server::gitflow;
use crate::server::models::{Delivery, Project, Run, Task, Workflow};
use crate::server::scheduler;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::SqliteConnection;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StageKind {
    #[default]
    Agent,
    Condition,
    Workflow,
}

impl StageKind {
    pub fn as_str(self) -> &'static str {
        match self {
            StageKind::Agent => "agent",
            StageKind::Condition => "condition",
            StageKind::Workflow => "workflow",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageCondition {
    pub left: String,
    pub op: ConditionOp,
    #[serde(default)]
    pub right: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConditionOp {
    Eq,
    Neq,
    Contains,
    NotContains,
    Exists,
    NotExists,
    And,
    Or,
    Raw,
}

impl ConditionOp {
    pub fn as_str(self) -> &'static str {
        match self {
            ConditionOp::Eq => "eq",
            ConditionOp::Neq => "neq",
            ConditionOp::Contains => "contains",
            ConditionOp::NotContains => "not_contains",
            ConditionOp::Exists => "exists",
            ConditionOp::NotExists => "not_exists",
            ConditionOp::And => "and",
            ConditionOp::Or => "or",
            ConditionOp::Raw => "raw",
        }
    }
}

/// 工作流发起变量：在模板中定义，发起实例时填写并持久化到任务。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowVariable {
    pub key: String,
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub default: Option<Value>,
    #[serde(default)]
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowLane {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageSpec {
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub kind: StageKind,
    /// 所属横向泳道；仅用于展示与编辑。
    #[serde(default)]
    pub lane_id: Option<String>,
    /// 子工作流节点引用的模板。
    #[serde(default)]
    pub workflow_id: Option<String>,
    /// 是否在画布中展开子工作流预览。
    #[serde(default)]
    pub expanded: bool,
    /// 执行时展开的内部节点所属父容器。
    #[serde(default)]
    pub parent_stage: Option<String>,
    /// 实例快照内嵌的子工作流定义，保证模板编辑/删除不影响运行中的实例。
    #[serde(default)]
    pub subworkflow: Option<Box<WorkflowSnapshot>>,
    #[serde(default)]
    pub agent_id: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub prompt_append: Option<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub when: Option<String>,
    #[serde(default)]
    pub condition: Option<StageCondition>,
    /// 条件节点输出端口 → 目标节点 key；true/false 为保留端口。
    #[serde(default)]
    pub cases: HashMap<String, String>,
    /// 节点级突然中断重试上限；缺省沿用全局 2 次。
    #[serde(default)]
    pub max_retries: Option<i64>,
    /// 画布坐标（仅展示/编辑用）
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
}

impl StageSpec {
    pub fn retry_limit(&self) -> i64 {
        self.max_retries.unwrap_or(2).clamp(0, 5)
    }

    pub fn is_condition(&self) -> bool {
        self.kind == StageKind::Condition
    }

    pub fn is_workflow(&self) -> bool {
        self.kind == StageKind::Workflow
    }
}

/// 工作流实例快照：发起后固定节点、变量与展示信息，模板编辑只影响新实例。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowSnapshot {
    pub name: String,
    pub description: String,
    pub variables: Vec<WorkflowVariable>,
    #[serde(default)]
    pub lanes: Vec<WorkflowLane>,
    pub stages: Vec<StageSpec>,
}

impl WorkflowSnapshot {
    pub fn from_workflow(wf: &Workflow) -> ApiResult<Self> {
        Ok(Self {
            name: wf.name.clone(),
            description: wf.description.clone(),
            variables: parse_variables(wf)?,
            lanes: parse_lanes(wf)?,
            stages: parse_stages(wf)?,
        })
    }

    pub fn to_workflow(&self, id: &str, workspace_id: &str) -> Workflow {
        Workflow {
            id: id.to_string(),
            workspace_id: workspace_id.to_string(),
            name: self.name.clone(),
            description: self.description.clone(),
            variables: serde_json::to_string(&self.variables).unwrap_or_else(|_| "[]".into()),
            stages: serde_json::to_string(&self.stages).unwrap_or_else(|_| "[]".into()),
            lanes: serde_json::to_string(&self.lanes).unwrap_or_else(|_| "[]".into()),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }
}

pub fn snapshot_of(task: &Task) -> ApiResult<Option<WorkflowSnapshot>> {
    if task.workflow_id.is_none() {
        return Ok(None);
    }
    let raw = task.workflow_snapshot.trim();
    if raw.is_empty() || raw == "{}" {
        return Ok(None);
    }
    serde_json::from_str(raw)
        .map(Some)
        .map_err(|e| ApiError::bad_request(format!("工作流实例快照损坏：{e}")))
}

pub fn should_retry_interrupted(stage: &StageSpec, retry_count: i64, stop_reason: &str) -> bool {
    stop_reason == "interrupted" && retry_count < stage.retry_limit()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StageState {
    Pending,
    Running,
    Succeeded,
    Failed,
    Cancelled,
    Skipped,
}

impl StageState {
    pub fn terminal(&self) -> bool {
        matches!(
            self,
            StageState::Succeeded
                | StageState::Failed
                | StageState::Cancelled
                | StageState::Skipped
        )
    }
    pub fn ok(&self) -> bool {
        matches!(self, StageState::Succeeded | StageState::Skipped)
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            StageState::Pending => "pending",
            StageState::Running => "running",
            StageState::Succeeded => "succeeded",
            StageState::Failed => "failed",
            StageState::Cancelled => "cancelled",
            StageState::Skipped => "skipped",
        }
    }
}

pub fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 40
        && key
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !key.starts_with('-')
        && !key.ends_with('-')
}

/// 保存前校验：key 唯一、依赖存在、无环。
pub fn validate(stages: &[StageSpec]) -> Result<(), String> {
    if stages.is_empty() {
        return Err("工作流至少需要一个节点".into());
    }
    let mut keys = HashSet::new();
    for s in stages {
        if !valid_key(&s.key) {
            return Err(format!(
                "节点 key 非法（仅小写字母/数字/连字符，1-40 字符）：{}",
                s.key
            ));
        }
        if !keys.insert(s.key.clone()) {
            return Err(format!("节点 key 重复：{}", s.key));
        }
        if s.kind == StageKind::Agent && s.agent_id.trim().is_empty() {
            return Err(format!("节点「{}」未绑定智能体", s.name));
        }
        if s.is_workflow()
            && s.workflow_id
                .as_deref()
                .unwrap_or_default()
                .trim()
                .is_empty()
        {
            return Err(format!("子工作流节点「{}」尚未选择工作流", s.name));
        }
        if s.kind == StageKind::Condition {
            let condition = s
                .condition
                .as_ref()
                .ok_or_else(|| format!("逻辑节点「{}」尚未配置判断条件", s.name))?;
            if !valid_variable_key(condition.left.trim()) {
                return Err(format!(
                    "逻辑节点「{}」的左侧变量不合法：{}",
                    s.name, condition.left
                ));
            }
            if matches!(
                condition.op,
                ConditionOp::And | ConditionOp::Or | ConditionOp::Raw
            ) {
                return Err(format!("逻辑节点「{}」暂不支持组合/原始表达式", s.name));
            }
            if !matches!(condition.op, ConditionOp::Exists | ConditionOp::NotExists)
                && condition
                    .right
                    .as_deref()
                    .unwrap_or_default()
                    .trim()
                    .is_empty()
            {
                return Err(format!("逻辑节点「{}」缺少比较值", s.name));
            }
        }
        if let Some(n) = s.max_retries
            && !(0..=5).contains(&n)
        {
            return Err(format!("节点「{}」重试次数必须在 0-5 之间", s.key));
        }
        if let Some(expr) = &s.when {
            validate_when(expr)?;
        }
    }
    for s in stages {
        for d in &s.depends_on {
            if d == &s.key {
                return Err(format!("节点「{}」不能依赖自身", s.key));
            }
            if !keys.contains(d) {
                return Err(format!("节点「{}」依赖了不存在的节点：{}", s.key, d));
            }
        }
        for (branch, target) in &s.cases {
            if branch != "true" && branch != "false" {
                return Err(format!("逻辑节点「{}」包含未知分支：{}", s.name, branch));
            }
            if !keys.contains(target) {
                return Err(format!(
                    "逻辑节点「{}」的 {} 分支指向不存在的节点：{}",
                    s.name, branch, target
                ));
            }
            if target == &s.key {
                return Err(format!("逻辑节点「{}」的分支不能指向自身", s.name));
            }
        }
    }
    // DFS 三色标记检测环
    fn dfs(
        key: &str,
        map: &HashMap<String, &StageSpec>,
        color: &mut HashMap<String, u8>,
    ) -> Result<(), String> {
        match color.get(key).copied().unwrap_or(0) {
            1 => return Err(format!("工作流存在循环依赖：{key}")),
            2 => return Ok(()),
            _ => {}
        }
        color.insert(key.to_string(), 1);
        let deps = map
            .get(key)
            .map(|s| {
                s.depends_on
                    .iter()
                    .chain(s.cases.values())
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for d in deps {
            dfs(&d, map, color)?;
        }
        color.insert(key.to_string(), 2);
        Ok(())
    }
    let map: HashMap<String, &StageSpec> = stages.iter().map(|s| (s.key.clone(), s)).collect();
    let mut color = HashMap::new();
    for s in stages {
        dfs(&s.key, &map, &mut color)?;
    }
    Ok(())
}

fn validate_when(expr: &str) -> Result<(), String> {
    let expr = expr.trim();
    if let Some(tag) = expr.strip_prefix("tag:") {
        if tag.trim().is_empty() {
            return Err("跳过条件 tag: 后不能为空".into());
        }
        return Ok(());
    }
    if let Some(kv) = expr.strip_prefix("var:") {
        let Some((key, _)) = kv.split_once('=') else {
            return Err("跳过条件 var: 必须使用 key=value 格式".into());
        };
        if !valid_variable_key(key.trim()) {
            return Err(format!("跳过条件变量名不合法：{}", key.trim()));
        }
        return Ok(());
    }
    if let Some(path) = expr.strip_prefix("path:") {
        if path.trim().is_empty() {
            return Err("跳过条件 path: 后不能为空".into());
        }
        return Ok(());
    }
    Err("跳过条件仅支持 tag:<名称> / var:<变量>=<值> / path:<子串>".into())
}

pub(crate) fn valid_variable_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 40
        && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !key.starts_with(|c: char| c.is_ascii_digit())
}

fn value_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// 保存前校验工作流发起变量。
pub fn validate_variables(variables: &[WorkflowVariable]) -> Result<(), String> {
    let mut keys = HashSet::new();
    for v in variables {
        if !valid_variable_key(&v.key) {
            return Err(format!(
                "变量 key 非法（字母/数字/下划线，不能以数字开头，1-40 字符）：{}",
                v.key
            ));
        }
        if !keys.insert(v.key.clone()) {
            return Err(format!("变量 key 重复：{}", v.key));
        }
        if v.label.trim().is_empty() {
            return Err(format!("变量「{}」缺少显示名称", v.key));
        }
        if !v.options.is_empty() {
            let mut seen = HashSet::new();
            for option in &v.options {
                if option.trim().is_empty() {
                    return Err(format!("变量「{}」包含空选项", v.key));
                }
                if !seen.insert(option.clone()) {
                    return Err(format!("变量「{}」包含重复选项：{}", v.key, option));
                }
            }
            if let Some(default) = &v.default {
                let default = value_text(default);
                if !default.trim().is_empty() && !v.options.iter().any(|o| o == &default) {
                    return Err(format!("变量「{}」的默认值不在选项内", v.key));
                }
            }
        }
    }
    Ok(())
}

pub fn parse_variables(wf: &Workflow) -> ApiResult<Vec<WorkflowVariable>> {
    serde_json::from_str(&wf.variables)
        .map_err(|e| ApiError::bad_request(format!("工作流变量定义损坏：{e}")))
}

/// 合并默认值、校验必填/选项，并统一持久化为字符串值。
pub fn resolve_inputs(
    variables: &[WorkflowVariable],
    provided: Option<&Value>,
) -> ApiResult<serde_json::Map<String, Value>> {
    let provided = match provided {
        None => serde_json::Map::new(),
        Some(Value::Object(map)) => map.clone(),
        Some(_) => return Err(ApiError::bad_request("工作流变量必须是对象")),
    };
    let known: HashSet<&str> = variables.iter().map(|v| v.key.as_str()).collect();
    for key in provided.keys() {
        if !known.contains(key.as_str()) {
            return Err(ApiError::bad_request(format!("未知的工作流变量：{key}")));
        }
    }

    let mut out = serde_json::Map::new();
    for variable in variables {
        let raw = provided.get(&variable.key).or(variable.default.as_ref());
        let value = raw.map(value_text).unwrap_or_default();
        if variable.required && value.trim().is_empty() {
            return Err(ApiError::bad_request(format!(
                "请填写工作流变量「{}」",
                variable.label
            )));
        }
        if !variable.options.is_empty()
            && !value.is_empty()
            && !variable.options.iter().any(|o| o == &value)
        {
            return Err(ApiError::bad_request(format!(
                "工作流变量「{}」的值不在选项内",
                variable.label
            )));
        }
        if !value.is_empty() {
            out.insert(variable.key.clone(), Value::String(value));
        }
    }
    Ok(out)
}

pub fn inputs_of(task: &Task) -> serde_json::Map<String, Value> {
    serde_json::from_str(&task.workflow_inputs).unwrap_or_default()
}

/// 校验泳道定义与节点归属。
pub fn validate_lanes(lanes: &[WorkflowLane], stages: &[StageSpec]) -> Result<(), String> {
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for lane in lanes {
        if !valid_key(&lane.id) {
            return Err(format!("泳道 id 非法：{}", lane.id));
        }
        if lane.name.trim().is_empty() {
            return Err(format!("泳道「{}」缺少名称", lane.id));
        }
        if !ids.insert(lane.id.clone()) {
            return Err(format!("泳道 id 重复：{}", lane.id));
        }
        if !names.insert(lane.name.trim().to_string()) {
            return Err(format!("泳道名称重复：{}", lane.name));
        }
    }
    for stage in stages {
        if let Some(lane_id) = &stage.lane_id
            && !ids.contains(lane_id)
        {
            return Err(format!(
                "节点「{}」归属了不存在的泳道：{}",
                stage.name, lane_id
            ));
        }
    }
    Ok(())
}

/// 渲染 `{{变量名}}`；未提供的变量保持原样，变量值不会被二次展开。
pub fn render_template(template: &str, inputs: &serde_json::Map<String, Value>) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return out;
        };
        let key = &after[..end];
        match inputs.get(key) {
            Some(value) => out.push_str(&value_text(value)),
            None => out.push_str(&rest[start..start + 2 + end + 2]),
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

/// 逻辑节点仅保存单个判断；组合逻辑通过多个逻辑节点与 DAG 分支表达。
pub fn eval_condition(condition: &StageCondition, inputs: &serde_json::Map<String, Value>) -> bool {
    let actual = inputs.get(&condition.left);
    match condition.op {
        ConditionOp::Exists => actual.is_some(),
        ConditionOp::NotExists => actual.is_none(),
        ConditionOp::Eq => actual.map(value_text).as_deref() == condition.right.as_deref(),
        ConditionOp::Neq => actual.map(value_text).as_deref() != condition.right.as_deref(),
        ConditionOp::Contains => actual
            .map(value_text)
            .map(|value| {
                condition
                    .right
                    .as_deref()
                    .map(|expected| value.contains(expected))
                    .unwrap_or(false)
            })
            .unwrap_or(false),
        ConditionOp::NotContains => actual
            .map(value_text)
            .map(|value| {
                condition
                    .right
                    .as_deref()
                    .map(|expected| !value.contains(expected))
                    .unwrap_or(true)
            })
            .unwrap_or(true),
        ConditionOp::And | ConditionOp::Or | ConditionOp::Raw => false,
    }
}

pub fn parse_condition(expr: &str) -> Result<StageCondition, String> {
    let expr = expr.trim();
    if let Some(inner) = expr.strip_prefix("NOT(").and_then(|v| v.strip_suffix(')')) {
        let inner = parse_condition(inner)?;
        return Ok(StageCondition {
            left: inner.left,
            op: match inner.op {
                ConditionOp::Eq => ConditionOp::Neq,
                ConditionOp::Neq => ConditionOp::Eq,
                ConditionOp::Contains => ConditionOp::NotContains,
                ConditionOp::NotContains => ConditionOp::Contains,
                ConditionOp::Exists => ConditionOp::NotExists,
                ConditionOp::NotExists => ConditionOp::Exists,
                other => other,
            },
            right: inner.right,
        });
    }
    if expr.starts_with('(') && expr.ends_with(')') {
        return parse_condition(&expr[1..expr.len() - 1]);
    }
    for (token, op) in [
        (" CONTAINS ", ConditionOp::Contains),
        ("!=", ConditionOp::Neq),
        ("==", ConditionOp::Eq),
        ("=", ConditionOp::Eq),
    ] {
        if let Some((left, right)) = expr.split_once(token) {
            return Ok(StageCondition {
                left: left.trim().to_string(),
                op,
                right: Some(right.trim().to_string()),
            });
        }
    }
    let left = expr.trim();
    if !valid_variable_key(left) {
        return Err(format!("无法解析逻辑表达式：{expr}"));
    }
    Ok(StageCondition {
        left: left.to_string(),
        op: ConditionOp::Exists,
        right: None,
    })
}

pub fn parse_stages(wf: &Workflow) -> ApiResult<Vec<StageSpec>> {
    serde_json::from_str(&wf.stages)
        .map_err(|e| ApiError::bad_request(format!("工作流节点定义损坏：{e}")))
}

pub fn parse_lanes(wf: &Workflow) -> ApiResult<Vec<WorkflowLane>> {
    serde_json::from_str(&wf.lanes)
        .map_err(|e| ApiError::bad_request(format!("工作流泳道定义损坏：{e}")))
}

/// 把子工作流展开成执行图：父容器保持为屏障节点，内部节点使用命名空间 key。
pub fn execution_stages(stages: &[StageSpec]) -> Vec<StageSpec> {
    let mut out = Vec::new();
    for stage in stages {
        if !stage.is_workflow() {
            out.push(stage.clone());
            continue;
        }
        out.push(stage.clone());
        let Some(child) = &stage.subworkflow else {
            continue;
        };
        let child_stages = execution_stages(&child.stages);
        let child_keys: HashSet<String> = child_stages.iter().map(|s| s.key.clone()).collect();
        let condition_targets: HashSet<String> = child_stages
            .iter()
            .flat_map(|child_stage| child_stage.cases.values().cloned())
            .collect();
        for mut child_stage in child_stages {
            let original_key = child_stage.key.clone();
            let is_entry =
                child_stage.depends_on.is_empty() && !condition_targets.contains(&original_key);
            child_stage.key = format!("{}--{}", stage.key, original_key);
            child_stage.parent_stage = Some(match child_stage.parent_stage.take() {
                Some(parent) if child_keys.contains(&parent) => {
                    format!("{}--{}", stage.key, parent)
                }
                Some(parent) => parent,
                None => stage.key.clone(),
            });
            child_stage.depends_on = child_stage
                .depends_on
                .into_iter()
                .map(|dependency| {
                    if child_keys.contains(&dependency) {
                        format!("{}--{}", stage.key, dependency)
                    } else {
                        dependency
                    }
                })
                .collect();
            if is_entry {
                child_stage.depends_on.push(stage.key.clone());
            }
            child_stage.cases = child_stage
                .cases
                .into_iter()
                .map(|(branch, target)| {
                    let target = if child_keys.contains(&target) {
                        format!("{}--{}", stage.key, target)
                    } else {
                        target
                    };
                    (branch, target)
                })
                .collect();
            out.push(child_stage);
        }
    }
    out
}

fn container_children<'a>(stages: &'a [StageSpec], parent: &str) -> Vec<&'a StageSpec> {
    stages
        .iter()
        .filter(|stage| stage.parent_stage.as_deref() == Some(parent))
        .collect()
}

fn container_sinks<'a>(stages: &'a [StageSpec], parent: &str) -> Vec<&'a StageSpec> {
    let children = container_children(stages, parent);
    let child_keys: HashSet<&str> = children.iter().map(|stage| stage.key.as_str()).collect();
    let mut has_downstream = HashSet::new();
    for stage in &children {
        for dependency in stage.depends_on.iter().chain(stage.cases.values()) {
            if child_keys.contains(dependency.as_str()) {
                has_downstream.insert(dependency.as_str());
            }
        }
    }
    children
        .into_iter()
        .filter(|stage| !has_downstream.contains(stage.key.as_str()))
        .collect()
}

pub async fn load(state: &SharedState, id: &str) -> ApiResult<Workflow> {
    Ok(
        sqlx::query_as::<_, Workflow>("SELECT * FROM workflows WHERE id = ?")
            .bind(id)
            .fetch_one(&state.db)
            .await?,
    )
}

pub async fn stages_of(
    state: &SharedState,
    task: &Task,
) -> ApiResult<Option<(Workflow, Vec<StageSpec>)>> {
    if let Some(snapshot) = snapshot_of(task)? {
        let wid = task.workflow_id.clone().unwrap_or_default();
        return Ok(Some((
            snapshot.to_workflow(&wid, &task.workspace_id),
            snapshot.stages,
        )));
    }
    let Some(wid) = &task.workflow_id else {
        return Ok(None);
    };
    let wf = load(state, wid).await?;
    let stages = parse_stages(&wf)?;
    Ok(Some((wf, stages)))
}

pub(crate) async fn stages_of_in_tx(
    tx: &mut SqliteConnection,
    task: &Task,
) -> ApiResult<Option<(Workflow, Vec<StageSpec>)>> {
    if let Some(snapshot) = snapshot_of(task)? {
        let wid = task.workflow_id.clone().unwrap_or_default();
        return Ok(Some((
            snapshot.to_workflow(&wid, &task.workspace_id),
            snapshot.stages,
        )));
    }
    let Some(wid) = &task.workflow_id else {
        return Ok(None);
    };
    let wf = sqlx::query_as::<_, Workflow>("SELECT * FROM workflows WHERE id = ?")
        .bind(wid)
        .fetch_one(&mut *tx)
        .await?;
    let stages = parse_stages(&wf)?;
    Ok(Some((wf, stages)))
}

/// 取任务所有 run，按节点归并出「最新一次」的状态。
pub async fn latest_runs(state: &SharedState, task_id: &str) -> ApiResult<HashMap<String, Run>> {
    let runs = sqlx::query_as::<_, Run>(
        "SELECT * FROM runs WHERE task_id = ? ORDER BY started_at ASC, rowid ASC",
    )
    .bind(task_id)
    .fetch_all(&state.db)
    .await?;
    Ok(latest_runs_from_rows(runs))
}

pub(crate) async fn latest_runs_in_tx(
    tx: &mut SqliteConnection,
    task_id: &str,
) -> ApiResult<HashMap<String, Run>> {
    let runs = sqlx::query_as::<_, Run>(
        "SELECT * FROM runs WHERE task_id = ? ORDER BY started_at ASC, rowid ASC",
    )
    .bind(task_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(latest_runs_from_rows(runs))
}

fn latest_runs_from_rows(runs: Vec<Run>) -> HashMap<String, Run> {
    let mut map = HashMap::new();
    for r in runs {
        if let Some(k) = &r.stage_key {
            map.insert(k.clone(), r);
        }
    }
    map
}

/// 子工作流容器节点在其内部汇点全部完成后收敛，并继承首个产物的交付信息。
pub async fn sync_workflow_containers(
    state: &SharedState,
    task: &Task,
    stages: &[StageSpec],
) -> ApiResult<()> {
    let latest = latest_runs(state, &task.id).await?;
    for stage in stages.iter().filter(|stage| stage.is_workflow()) {
        let Some(run) = latest.get(&stage.key) else {
            continue;
        };
        if run.status != "running" {
            continue;
        }
        let sinks = container_sinks(stages, &stage.key);
        if sinks.is_empty()
            || !sinks
                .iter()
                .all(|sink| state_of(latest.get(&sink.key)).ok())
        {
            continue;
        }
        let source = sinks
            .iter()
            .find_map(|sink| latest.get(&sink.key).filter(|run| run.status == "finished"));
        let updated = sqlx::query(
            "UPDATE runs SET status = 'finished', ended_at = ?, project_id = COALESCE(project_id, ?), branch = COALESCE(branch, ?), head_sha = COALESCE(head_sha, ?) WHERE id = ? AND status = 'running'",
        )
        .bind(crate::now())
        .bind(source.and_then(|run| run.project_id.clone()))
        .bind(source.and_then(|run| run.branch.clone()))
        .bind(source.and_then(|run| run.head_sha.clone()))
        .bind(&run.id)
        .execute(&state.db)
        .await?;
        if updated.rows_affected() > 0 {
            events::append(
                &state.db,
                &state.broadcast,
                &task.id,
                "workflow.subworkflow_completed",
                "system",
                Some(&run.id),
                json!({ "stageKey": stage.key, "stageName": stage.name }),
            )
            .await?;
        }
    }
    Ok(())
}

pub fn state_of(run: Option<&Run>) -> StageState {
    match run.map(|r| r.status.as_str()) {
        None => StageState::Pending,
        Some("running") => StageState::Running,
        Some("finished") => StageState::Succeeded,
        Some("skipped") => StageState::Skipped,
        Some("cancelled") => StageState::Cancelled,
        Some(_) => StageState::Failed,
    }
}

/// 普通依赖是否已满足；逻辑分支由 cases 单独判定。
pub fn normal_deps_done(stage: &StageSpec, latest: &HashMap<String, Run>) -> bool {
    stage.depends_on.iter().all(|dependency| {
        if stage.parent_stage.as_deref() == Some(dependency.as_str()) {
            // 内部入口节点在父容器启动后即可执行，无需等待容器完成。
            latest
                .get(dependency)
                .map(|run| matches!(run.status.as_str(), "running" | "finished"))
                .unwrap_or(false)
        } else {
            state_of(latest.get(dependency)).ok()
        }
    })
}

/// 所有上游条件端口都必须选择该节点；条件节点自身也受此约束。
fn condition_gates_allow(
    stages: &[StageSpec],
    stage: &StageSpec,
    latest: &HashMap<String, Run>,
) -> bool {
    stages
        .iter()
        .filter(|source| {
            source.is_condition() && source.cases.values().any(|target| target == &stage.key)
        })
        .all(|source| {
            condition_result_of(source, latest)
                .map(|result| condition_selects(source, result, &stage.key))
                .unwrap_or(false)
        })
}

/// 依赖已满足且自身尚未开始的节点（按模板顺序）。
pub fn ready_candidates(stages: &[StageSpec], latest: &HashMap<String, Run>) -> Vec<StageSpec> {
    let mut out = vec![];
    for s in stages {
        if latest.contains_key(&s.key) || !condition_gates_allow(stages, s, latest) {
            continue;
        }
        if s.is_condition() {
            // 逻辑节点只依赖普通上游；命中分支的目标就绪前保持等待。
            if normal_deps_done(s, latest)
                && !s.cases.values().any(|target| latest.contains_key(target))
            {
                out.push(s.clone());
            }
            continue;
        }
        if normal_deps_done(s, latest) {
            out.push(s.clone());
        }
    }
    out
}

fn condition_result_of(stage: &StageSpec, latest: &HashMap<String, Run>) -> Option<bool> {
    let run = latest.get(&stage.key)?;
    if run.status != "skipped" {
        return None;
    }
    match run.stop_reason.as_deref() {
        Some("true") => Some(true),
        Some("false") => Some(false),
        // 兼容早期把分支结果误写进 ended_at 的数据。
        _ => match run.ended_at.as_deref() {
            Some("true") => Some(true),
            Some("false") => Some(false),
            _ => None,
        },
    }
}

/// 条件端口是否选择该目标节点。
fn condition_selects(stage: &StageSpec, result: bool, target: &str) -> bool {
    stage
        .cases
        .get(if result { "true" } else { "false" })
        .map(String::as_str)
        == Some(target)
}

/// 图的汇点（无下游节点）。
pub fn sinks(stages: &[StageSpec]) -> Vec<StageSpec> {
    let mut has_downstream = HashSet::new();
    for s in stages {
        for d in s.depends_on.iter().chain(s.cases.values()) {
            has_downstream.insert(d.clone());
        }
    }
    stages
        .iter()
        .filter(|s| s.parent_stage.is_none() && !has_downstream.contains(&s.key))
        .cloned()
        .collect()
}

/// 某节点及其全部下游。
pub fn descendants(stages: &[StageSpec], from: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    let mut stack = vec![from.to_string()];
    while let Some(k) = stack.pop() {
        if !set.insert(k.clone()) {
            continue;
        }
        for s in stages {
            if s.depends_on.iter().any(|d| d == &k) {
                stack.push(s.key.clone());
            }
            if s.key == k {
                stack.extend(s.cases.values().cloned());
            }
        }
    }
    set
}

/// 声明式跳过条件：tag:<name> / var:<name>=<value> / path:<substr>。
async fn eval_when(
    state: &SharedState,
    task: &Task,
    stage: &StageSpec,
    latest: &HashMap<String, Run>,
) -> bool {
    let Some(expr) = stage.when.as_deref() else {
        return true;
    };
    let expr = expr.trim();
    if let Some(tag) = expr.strip_prefix("tag:") {
        let tags: Vec<String> = serde_json::from_str(&task.tags).unwrap_or_default();
        return tags.iter().any(|t| t == tag.trim());
    }
    if let Some(kv) = expr.strip_prefix("var:") {
        if let Some((k, v)) = kv.split_once('=') {
            let key = k.trim();
            let expected = v.trim();
            if let Some(actual) = inputs_of(task).get(key) {
                return value_text(actual) == expected;
            }
            // 兼容迁移前从任务正文解析变量的旧任务。
            return task.content.lines().any(|line| {
                let line = line.trim();
                line == format!("{key}: {expected}") || line == format!("{key}={expected}")
            });
        }
        return false;
    }
    if let Some(sub) = expr.strip_prefix("path:") {
        let events = sqlx::query_as::<_, crate::server::models::TaskEvent>(
            "SELECT * FROM task_events WHERE task_id = ? AND kind = 'workflow.stage_completed' ORDER BY seq",
        )
        .bind(&task.id)
        .fetch_all(&state.db)
        .await
        .unwrap_or_default();
        for e in events {
            let v: serde_json::Value = serde_json::from_str(&e.payload).unwrap_or(json!({}));
            let key = v.get("stageKey").and_then(|x| x.as_str()).unwrap_or("");
            if !stage.depends_on.iter().any(|d| d == key) {
                continue;
            }
            if let Some(files) = v.get("files").and_then(|f| f.as_array())
                && files
                    .iter()
                    .any(|f| f.as_str().unwrap_or("").contains(sub.trim()))
            {
                return true;
            }
        }
        return false;
    }
    let _ = latest;
    false
}

/// 产出该节点的上游引用（供 runtime 检出到 .fux/upstream）。
pub async fn upstream_for(
    state: &SharedState,
    stage: &StageSpec,
    latest: &HashMap<String, Run>,
) -> Vec<UpstreamSpec> {
    let mut out = vec![];
    for dep in &stage.depends_on {
        let Some(run) = latest.get(dep) else { continue };
        if run.status != "finished" {
            continue;
        }
        let Some(pid) = &run.project_id else { continue };
        let Ok(p) = projects::load_project(state, pid).await else {
            continue;
        };
        let remote = p
            .remote_url
            .clone()
            .filter(|r| !r.is_empty())
            .or_else(|| p.local_path.clone());
        let Some(remote) = remote else { continue };
        out.push(UpstreamSpec {
            key: dep.clone(),
            name: p.name.clone(),
            remote,
            branch: run.branch.clone().unwrap_or_default(),
            sha: run.head_sha.clone().unwrap_or_default(),
        });
    }
    out
}

/// 由交付图收敛：建 deliveries + 进入审核。立即事务保证并发推进只收敛一次。
async fn finalize(
    state: &SharedState,
    task: &Task,
    wf: &Workflow,
    stages: &[StageSpec],
) -> ApiResult<bool> {
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let current = domain::load_task_in_tx(&mut tx, &task.id).await?;
    if current.status != "in_progress" {
        return Ok(false);
    }
    let Some((_instance, instance_stages)) = stages_of_in_tx(&mut tx, &current).await? else {
        return Ok(false);
    };
    let instance_stages = execution_stages(&instance_stages);
    let latest = latest_runs_in_tx(&mut tx, &task.id).await?;
    if !instance_stages
        .iter()
        .all(|s| state_of(latest.get(&s.key)).ok())
    {
        return Ok(false);
    }

    let mut main_branch: Option<String> = None;
    for sink in sinks(&instance_stages) {
        let Some(run) = latest.get(&sink.key) else {
            continue;
        };
        if run.status != "finished" {
            continue;
        }
        let pid = sink
            .project_id
            .clone()
            .or_else(|| current.project_id.clone());
        let Some(pid) = pid else { continue };
        let branch = run.branch.clone();
        if main_branch.is_none() {
            main_branch = branch.clone();
        }
        sqlx::query(
            "INSERT OR IGNORE INTO deliveries (id, task_id, project_id, node_key, branch, pr_state) VALUES (?,?,?,?,?,?)",
        )
        .bind(crate::new_id()).bind(&current.id).bind(&pid).bind(&sink.key).bind(&branch)
        .bind("local")
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("UPDATE tasks SET pr_state = ?, branch = COALESCE(branch, ?) WHERE id = ?")
        .bind("local")
        .bind(&main_branch)
        .bind(&current.id)
        .execute(&mut *tx)
        .await?;
    let mut pending_events = vec![
        events::append_in_tx(
            &mut tx,
            &current.id,
            "workflow.completed",
            "system",
            None,
            json!({ "workflowId": wf.id, "workflowName": wf.name }),
        )
        .await?,
    ];
    let (_, moved_events) = domain::move_task_in_tx(
        &mut tx,
        &current.id,
        "review",
        "system",
        MoveOpts::default(),
    )
    .await?;
    pending_events.extend(moved_events);
    tx.commit().await?;
    for env in pending_events {
        events::publish(&state.broadcast, env);
    }
    workspaces::notify(
        state,
        &current.workspace_id,
        "review",
        Some(&current.id),
        &format!("任务「{}」的工作流已全部完成，等待审核", current.title),
    )
    .await;
    let _ = stages;
    Ok(true)
}

/// 扫描并启动所有就绪节点；全部完成时收敛到审核。
pub async fn spawn_ready(state: &SharedState, task_id: &str) -> ApiResult<()> {
    let task = domain::load_task(state, task_id).await?;
    if task.status != "in_progress" {
        return Ok(());
    }
    let Some((wf, stages)) = stages_of(state, &task).await? else {
        return Ok(());
    };
    let stages = execution_stages(&stages);

    loop {
        sync_workflow_containers(state, &task, &stages).await?;
        let latest = latest_runs(state, &task.id).await?;

        let stage = match ready_candidates(&stages, &latest).into_iter().next() {
            Some(stage) => stage,
            None => break,
        };
        let condition_result = if stage.is_condition() {
            let condition = stage.condition.as_ref().expect("逻辑节点已校验");
            Some(eval_condition(condition, &inputs_of(&task)))
        } else {
            None
        };
        if let Some(result) = condition_result {
            let idx = stages.iter().position(|s| s.key == stage.key).unwrap_or(0) as i64;
            let branch = if result { "true" } else { "false" };
            let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
            let inserted = sqlx::query(
                "INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, status, stop_reason, ended_at) \
                 SELECT ?,?,?,?,?,?, 'skipped', ?, ? \
                 WHERE NOT EXISTS (SELECT 1 FROM runs WHERE task_id = ? AND stage_key = ? AND status IN ('running','finished','skipped'))",
            )
            .bind(crate::new_id()).bind(&task.id).bind("").bind("local").bind(idx)
            .bind(&stage.key).bind(branch).bind(crate::now())
            .bind(&task.id).bind(&stage.key)
            .execute(&mut *tx)
            .await?;
            if inserted.rows_affected() == 0 {
                tx.rollback().await?;
                continue;
            }
            let condition_event = events::append_in_tx(
                &mut tx,
                &task.id,
                "workflow.condition_evaluated",
                "system",
                None,
                json!({
                    "stageKey": stage.key,
                    "stageName": stage.name,
                    "result": result,
                    "branch": branch,
                    "next": stage.cases.get(branch),
                    "condition": stage.condition,
                }),
            )
            .await?;

            // 未命中分支的独占下游标记为跳过；与命中分支共享的下游仍按正常依赖推进。
            let selected_descendants = stage
                .cases
                .get(branch)
                .map(|target| descendants(&stages, target))
                .unwrap_or_default();
            let mut skipped = HashSet::new();
            for (case_branch, target) in &stage.cases {
                if case_branch == branch {
                    continue;
                }
                skipped.extend(descendants(&stages, target));
            }
            skipped.retain(|key| !selected_descendants.contains(key));
            for key in skipped {
                let Some(skipped_stage) = stages.iter().find(|s| s.key == key) else {
                    continue;
                };
                let idx = stages.iter().position(|s| s.key == key).unwrap_or(0) as i64;
                sqlx::query(
                    "INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, status, stop_reason, ended_at) \
                     SELECT ?,?,?,?,?,?, 'skipped', 'condition_branch', ? \
                     WHERE NOT EXISTS (SELECT 1 FROM runs WHERE task_id = ? AND stage_key = ? AND status IN ('running','finished','skipped'))",
                )
                .bind(crate::new_id())
                .bind(&task.id)
                .bind(&skipped_stage.agent_id)
                .bind("local")
                .bind(idx)
                .bind(&key)
                .bind(crate::now())
                .bind(&task.id)
                .bind(&key)
                .execute(&mut *tx)
                .await?;
            }
            tx.commit().await?;
            events::publish(&state.broadcast, condition_event);
            continue;
        }
        if !eval_when(state, &task, &stage, &latest).await {
            let idx = stages.iter().position(|s| s.key == stage.key).unwrap_or(0) as i64;
            sqlx::query(
                "INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, status, ended_at) \
                 SELECT ?,?,?,?,?,?, 'skipped', ? \
                 WHERE NOT EXISTS (SELECT 1 FROM runs WHERE task_id = ? AND stage_key = ? AND status IN ('running','finished','skipped'))",
            )
            .bind(crate::new_id()).bind(&task.id).bind(&stage.agent_id).bind("local").bind(idx)
            .bind(&stage.key).bind(crate::now())
            .bind(&task.id).bind(&stage.key)
            .execute(&state.db).await?;
            events::append(
                &state.db,
                &state.broadcast,
                &task.id,
                "workflow.stage_skipped",
                "system",
                None,
                json!({ "stageKey": stage.key, "stageName": stage.name, "reason": stage.when }),
            )
            .await?;
            continue;
        }
        if stage.is_workflow() {
            let idx = stages.iter().position(|s| s.key == stage.key).unwrap_or(0) as i64;
            let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
            let inserted = sqlx::query(
                "INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, project_id, status) \
                 SELECT ?,?,?,?,?,?,?, 'running' \
                 WHERE NOT EXISTS (SELECT 1 FROM runs WHERE task_id = ? AND stage_key = ? AND status IN ('running','finished','skipped'))",
            )
            .bind(crate::new_id()).bind(&task.id).bind("").bind("local").bind(idx)
            .bind(&stage.key).bind(&task.project_id)
            .bind(&task.id).bind(&stage.key)
            .execute(&mut *tx)
            .await?;
            if inserted.rows_affected() == 0 {
                tx.rollback().await?;
                continue;
            }
            let event = events::append_in_tx(
                &mut tx,
                &task.id,
                "workflow.subworkflow_started",
                "system",
                None,
                json!({ "stageKey": stage.key, "stageName": stage.name, "workflowId": stage.workflow_id }),
            )
            .await?;
            tx.commit().await?;
            events::publish(&state.broadcast, event);
            continue;
        }
        if start_stage(state, &task, &wf, &stages, &stage, &latest).await? {
            continue;
        }
        break;
    }
    finalize(state, &task, &wf, &stages).await?;
    Ok(())
}

async fn block_task_for_stage(
    state: &SharedState,
    task: &Task,
    stage: &StageSpec,
    reason: String,
) -> ApiResult<()> {
    events::append(
        &state.db,
        &state.broadcast,
        &task.id,
        "workflow.stage_failed",
        "system",
        None,
        json!({ "stageKey": stage.key, "stageName": stage.name, "error": reason }),
    )
    .await?;
    cancel_active(state, &task.id, None).await;
    domain::move_task(
        state,
        &task.id,
        "blocked",
        "system",
        MoveOpts {
            reason: Some(reason.clone()),
            ..Default::default()
        },
    )
    .await?;
    workspaces::notify(
        state,
        &task.workspace_id,
        "blocked",
        Some(&task.id),
        &format!(
            "任务「{}」在节点「{}」失败被阻塞：{reason}",
            task.title, stage.name
        ),
    )
    .await;
    Ok(())
}

/// 启动一个节点。返回 false 表示因智能体并发/暂停等暂时不可启动。
async fn start_stage(
    state: &SharedState,
    task: &Task,
    _wf: &Workflow,
    stages: &[StageSpec],
    stage: &StageSpec,
    latest: &HashMap<String, Run>,
) -> ApiResult<bool> {
    let agent = match agents::load_agent(state, &stage.agent_id).await {
        Ok(a) => a,
        Err(e) => {
            let reason = format!("智能体不可用：{e:#}");
            tracing::warn!("工作流节点 {} {reason}", stage.key);
            block_task_for_stage(state, task, stage, reason).await?;
            return Ok(false);
        }
    };
    if agent.paused == 1 {
        return Ok(false);
    }
    let active: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM runs WHERE agent_id = ? AND status = 'running'")
            .bind(&agent.id)
            .fetch_one(&state.db)
            .await
            .unwrap_or(0);
    if active >= agent.max_concurrent.max(1) {
        return Ok(false);
    }
    if stage
        .cases
        .values()
        .any(|target| latest.contains_key(target))
    {
        return Ok(false);
    }
    let project_id = stage.project_id.clone().or_else(|| task.project_id.clone());
    let project: Option<Project> = match &project_id {
        Some(pid) => match projects::load_project(state, pid).await {
            Ok(project) => Some(project),
            Err(e) => {
                let reason = format!("执行项目不可用：{e:#}");
                tracing::warn!("工作流节点 {} {reason}", stage.key);
                block_task_for_stage(state, task, stage, reason).await?;
                return Ok(false);
            }
        },
        None => None,
    };
    let Some(node_id) = scheduler::pick_node(state, project.as_ref(), &agent).await else {
        return Ok(false);
    };
    let idx = stages.iter().position(|s| s.key == stage.key).unwrap_or(0) as i64;
    let branch = format!(
        "fux/task-{}/{}",
        &task.id[..8.min(task.id.len())],
        stage.key
    );
    let run_id = crate::new_id();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let inserted = sqlx::query(
        "INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, project_id, branch, lease_expires_at, status) \
         SELECT ?,?,?,?,?,?,?,?,?, 'running' \
         WHERE NOT EXISTS (SELECT 1 FROM runs WHERE task_id = ? AND stage_key = ? AND status IN ('running','finished','skipped'))",
    )
    .bind(&run_id).bind(&task.id).bind(&agent.id).bind(&node_id).bind(idx)
    .bind(&stage.key).bind(&project_id).bind(&branch).bind(gitflow::lease_deadline_secs(120))
    .bind(&task.id).bind(&stage.key)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Ok(false);
    }
    let started = events::append_in_tx(
        &mut tx,
        &task.id,
        "run.started",
        "system",
        Some(&run_id),
        json!({
            "agentId": agent.id, "agentName": agent.name, "nodeId": node_id,
            "stageKey": stage.key, "stageName": stage.name, "projectId": project_id, "branch": branch,
        }),
    )
    .await?;
    tx.commit().await?;
    events::publish(&state.broadcast, started);
    let upstream = upstream_for(state, stage, latest).await;
    scheduler::dispatch(state, &run_id, upstream).await;
    Ok(true)
}

/// 工作流 run 结束：记录产物 → 结束判定 → 推进/收敛。
pub async fn finish_stage(
    state: &SharedState,
    run: &Run,
    outcome: &crate::runner::RunOutcome,
    head: Option<String>,
    files: Vec<String>,
) -> ApiResult<()> {
    let task = domain::load_task(state, &run.task_id).await?;
    if task.status != "in_progress" {
        return Ok(());
    }
    let Some((wf, stages)) = stages_of(state, &task).await? else {
        return Ok(());
    };
    let stages = execution_stages(&stages);
    let Some(stage) = stages
        .iter()
        .find(|s| Some(&s.key) == run.stage_key.as_ref())
        .cloned()
    else {
        return Ok(());
    };
    // 过期 Run 不再推进：被重试/跳过覆盖、或被 rewind 重置后，旧进程的结束回调直接忽略
    let latest = latest_runs(state, &task.id).await?;
    match run.stage_key.as_deref().and_then(|k| latest.get(k)) {
        Some(current) if current.id == run.id => {}
        _ => {
            tracing::debug!("忽略过期工作流 Run {}（节点已被重置/跳过/重试）", run.id);
            return Ok(());
        }
    }
    let actor = format!("agent:{}", run.agent_id);

    match outcome.status.as_str() {
        "finished" => {
            events::append(
                &state.db,
                &state.broadcast,
                &task.id,
                "workflow.stage_completed",
                &actor,
                Some(&run.id),
                json!({
                    "stageKey": stage.key, "stageName": stage.name,
                    "projectId": run.project_id, "branch": run.branch,
                    "headSha": head, "files": files,
                    "summary": gitflow::run_summary(state, &run.id).await,
                }),
            )
            .await?;
            spawn_ready(state, &task.id).await?;
        }
        "cancelled" => {
            events::append(
                &state.db,
                &state.broadcast,
                &task.id,
                "workflow.stage_failed",
                "system",
                Some(&run.id),
                json!({ "stageKey": stage.key, "reason": "运行被取消" }),
            )
            .await?;
            cancel_active(state, &task.id, Some(&run.id)).await;
            domain::move_task(
                state,
                &task.id,
                "blocked",
                &actor,
                MoveOpts {
                    reason: Some(format!("工作流节点「{}」被取消", stage.name)),
                    ..Default::default()
                },
            )
            .await?;
        }
        _ => {
            // 突然中断：按节点策略重试（缺省 ≤ 2 次，续接会话 + 摘要由 dispatch_inner 统一处理）
            if should_retry_interrupted(&stage, run.retry_count, &outcome.stop_reason) {
                events::append(&state.db, &state.broadcast, &task.id, "watchdog.interrupted", "system", Some(&run.id),
                    json!({ "error": outcome.error, "retry": run.retry_count + 1, "maxRetries": stage.retry_limit(), "stageKey": stage.key })).await?;
                let new_run = crate::new_id();
                sqlx::query(
                    "INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, project_id, branch, lease_expires_at, retry_count, retry_of, status) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'running')",
                )
                .bind(&new_run).bind(&task.id).bind(&run.agent_id).bind(&run.node_id).bind(run.stage)
                .bind(&stage.key).bind(&run.project_id).bind(&run.branch).bind(gitflow::lease_deadline_secs(120))
                .bind(run.retry_count + 1).bind(&run.id)
                .execute(&state.db).await?;
                events::append(&state.db, &state.broadcast, &task.id, "run.started", "system", Some(&new_run),
                    json!({ "agentId": run.agent_id, "nodeId": run.node_id, "stageKey": stage.key, "retry": run.retry_count + 1 })).await?;
                scheduler::dispatch(state, &new_run, vec![]).await;
            } else {
                events::append(&state.db, &state.broadcast, &task.id, "workflow.stage_failed", &actor, Some(&run.id),
                    json!({ "stageKey": stage.key, "error": outcome.error, "stopReason": outcome.stop_reason })).await?;
                cancel_active(state, &task.id, Some(&run.id)).await;
                domain::move_task(
                    state,
                    &task.id,
                    "blocked",
                    &actor,
                    MoveOpts {
                        reason: Some(format!(
                            "工作流节点「{}」运行失败: {}",
                            stage.name,
                            outcome
                                .error
                                .clone()
                                .unwrap_or_else(|| outcome.stop_reason.clone())
                        )),
                        ..Default::default()
                    },
                )
                .await?;
                workspaces::notify(
                    state,
                    &task.workspace_id,
                    "blocked",
                    Some(&task.id),
                    &format!("任务「{}」在节点「{}」失败被阻塞", task.title, stage.name),
                )
                .await;
            }
        }
    }
    let _ = wf;
    Ok(())
}

pub(crate) async fn cancel_active(state: &SharedState, task_id: &str, except: Option<&str>) {
    let running =
        sqlx::query_as::<_, Run>("SELECT * FROM runs WHERE task_id = ? AND status = 'running'")
            .bind(task_id)
            .fetch_all(&state.db)
            .await
            .unwrap_or_default();
    for r in running {
        if Some(r.id.as_str()) == except {
            continue;
        }
        scheduler::cancel_run(state, &r).await;
        let _ = sqlx::query("UPDATE runs SET status = 'cancelled', stop_reason = 'task_blocked', ended_at = ? WHERE id = ?")
            .bind(crate::now()).bind(&r.id).execute(&state.db).await;
    }
}

/// 后台兜底：推进所有 in_progress 的工作流任务。
pub async fn tick(state: &SharedState) {
    let tasks = sqlx::query_as::<_, Task>(
        "SELECT * FROM tasks WHERE status = 'in_progress' AND workflow_id IS NOT NULL ORDER BY updated_at LIMIT 20",
    )
    .fetch_all(&state.db).await.unwrap_or_default();
    for t in tasks {
        if let Err(e) = spawn_ready(state, &t.id).await {
            tracing::warn!("workflow tick {}: {e:#}", t.id);
        }
    }
}

/// 从节点 N 返工：重置该节点及其下游。
pub async fn rewind(state: &SharedState, task: &Task, from: &str, actor: &str) -> ApiResult<()> {
    let Some((_wf, stages)) = stages_of(state, task).await? else {
        return Err(ApiError::bad_request("任务不属于工作流"));
    };
    let stages = execution_stages(&stages);
    if !stages.iter().any(|s| s.key == from) {
        return Err(ApiError::bad_request("节点不存在"));
    }
    let affected = descendants(&stages, from);
    let list: Vec<String> = affected.iter().cloned().collect();
    // 先取消仍在执行的 Run，避免旧进程回写
    cancel_active(state, &task.id, None).await;
    reset_stage_worktrees(state, task, &stages, &affected).await;
    let marks = vec!["?"; list.len()].join(",");
    sqlx::query(&format!(
        "DELETE FROM runs WHERE task_id = ? AND stage_key IN ({marks})"
    ))
    .bind(&task.id)
    .execute(&state.db)
    .await?;
    sqlx::query(&format!(
        "DELETE FROM deliveries WHERE task_id = ? AND node_key IN ({marks})"
    ))
    .bind(&task.id)
    .execute(&state.db)
    .await?;
    events::append(
        &state.db,
        &state.broadcast,
        &task.id,
        "workflow.rewound",
        actor,
        None,
        json!({ "fromStage": from, "stages": list }),
    )
    .await?;
    if task.status == "blocked" || task.status == "review" || task.status == "done" {
        domain::move_task(
            state,
            &task.id,
            "ready",
            actor,
            MoveOpts {
                reason: Some(format!("从节点「{from}」返工")),
                ..Default::default()
            },
        )
        .await?;
    }
    Ok(())
}

/// 返工时清理节点的工作区与分支，使重跑从新的上游产物开始。
async fn reset_stage_worktrees(
    state: &SharedState,
    task: &Task,
    stages: &[StageSpec],
    keys: &HashSet<String>,
) {
    if task.use_worktree == 0 {
        for stage in stages.iter().filter(|s| keys.contains(&s.key)) {
            let pid = stage.project_id.clone().or_else(|| task.project_id.clone());
            let Some(pid) = pid else { continue };
            let Ok(project) = projects::load_project(state, &pid).await else {
                continue;
            };
            let repo = if project.kind == "git" {
                crate::git::checkout_dir(&state.data_dir, &project.id)
            } else {
                std::path::PathBuf::from(project.local_path.clone().unwrap_or_default())
            };
            if !crate::git::is_repo(&repo).await {
                continue;
            }
            let _ = crate::git::git(&repo, &["checkout", &project.default_branch]).await;
            let branch = format!(
                "fux/task-{}/{}",
                &task.id[..8.min(task.id.len())],
                stage.key
            );
            let _ = crate::git::git(&repo, &["branch", "-D", &branch]).await;
        }
        return;
    }
    for stage in stages.iter().filter(|s| keys.contains(&s.key)) {
        let pid = stage.project_id.clone().or_else(|| task.project_id.clone());
        let Some(pid) = pid else { continue };
        let Ok(p) = projects::load_project(state, &pid).await else {
            continue;
        };
        let repo = if p.kind == "git" {
            crate::git::checkout_dir(&state.data_dir, &p.id)
        } else {
            std::path::PathBuf::from(p.local_path.clone().unwrap_or_default())
        };
        let wt = crate::git::stage_worktree_dir(&state.data_dir, &task.id, &stage.key);
        crate::git::remove_worktree(&repo, &wt).await;
        let branch = format!(
            "fux/task-{}/{}",
            &task.id[..8.min(task.id.len())],
            stage.key
        );
        let _ = crate::git::git(&repo, &["branch", "-D", &branch]).await;
    }
}

/// 人工跳过节点（仅运行中的实例）。
pub async fn skip_stage(state: &SharedState, task: &Task, key: &str, actor: &str) -> ApiResult<()> {
    let Some((_wf, stages)) = stages_of(state, task).await? else {
        return Err(ApiError::bad_request("任务不属于工作流"));
    };
    let stages = execution_stages(&stages);
    let Some(stage) = stages.iter().find(|s| s.key == key) else {
        return Err(ApiError::bad_request("节点不存在"));
    };
    if stage.is_condition() || stage.is_workflow() {
        return Err(ApiError::bad_request(
            "逻辑节点和子工作流容器不能直接跳过，请跳过内部智能体节点",
        ));
    }
    if task.status != "in_progress" {
        return Err(ApiError::conflict("仅运行中的工作流可以跳过节点"));
    }
    let latest = latest_runs(state, &task.id).await?;
    if state_of(latest.get(key)) == StageState::Running
        && let Some(r) = latest.get(key)
    {
        scheduler::cancel_run(state, r).await;
    }
    let idx = stages.iter().position(|s| s.key == stage.key).unwrap_or(0) as i64;
    sqlx::query(
        "INSERT INTO runs (id, task_id, agent_id, node_id, stage, stage_key, status, ended_at) VALUES (?,?,?,?,?,?, 'skipped', ?)",
    )
    .bind(crate::new_id()).bind(&task.id).bind(&stage.agent_id).bind("local").bind(idx)
    .bind(&stage.key).bind(crate::now())
    .execute(&state.db).await?;
    events::append(
        &state.db,
        &state.broadcast,
        &task.id,
        "workflow.stage_skipped",
        actor,
        None,
        json!({ "stageKey": stage.key, "stageName": stage.name, "manual": true }),
    )
    .await?;
    spawn_ready(state, &task.id).await?;
    Ok(())
}

/// 驳回/已完成返工：重置汇点节点（及其产物），让重跑覆盖最终交付。
pub(crate) async fn reset_sinks_for_rework_in_tx(
    tx: &mut SqliteConnection,
    task_id: &str,
) -> ApiResult<Option<events::EventEnvelope>> {
    let task = sqlx::query_as::<_, Task>("SELECT * FROM tasks WHERE id = ?")
        .bind(task_id)
        .fetch_one(&mut *tx)
        .await?;
    let Some((_wf, stages)) = stages_of_in_tx(tx, &task).await? else {
        return Ok(None);
    };
    let stages = execution_stages(&stages);
    let keys: Vec<String> = sinks(&stages).into_iter().map(|s| s.key).collect();
    if keys.is_empty() {
        return Ok(None);
    }
    let marks = vec!["?"; keys.len()].join(",");
    let sql = format!("DELETE FROM runs WHERE task_id = ? AND stage_key IN ({marks})");
    let mut q = sqlx::query(&sql).bind(task_id);
    for k in &keys {
        q = q.bind(k);
    }
    q.execute(&mut *tx).await?;
    let sql = format!("DELETE FROM deliveries WHERE task_id = ? AND node_key IN ({marks})");
    let mut q = sqlx::query(&sql).bind(task_id);
    for k in &keys {
        q = q.bind(k);
    }
    q.execute(&mut *tx).await?;
    Ok(Some(
        events::append_in_tx(
            tx,
            task_id,
            "workflow.rework_reset",
            "system",
            None,
            json!({ "stages": keys }),
        )
        .await?,
    ))
}

/// 解除阻塞：清掉失败/取消的节点 Run，使其可以重新派发。
pub(crate) async fn reset_failed_runs_in_tx(
    tx: &mut SqliteConnection,
    task_id: &str,
) -> ApiResult<Option<events::EventEnvelope>> {
    let res =
        sqlx::query("DELETE FROM runs WHERE task_id = ? AND status IN ('failed','cancelled')")
            .bind(task_id)
            .execute(&mut *tx)
            .await?;
    if res.rows_affected() == 0 {
        return Ok(None);
    }
    Ok(Some(
        events::append_in_tx(
            tx,
            task_id,
            "workflow.retry_reset",
            "system",
            None,
            json!({ "runs": res.rows_affected() }),
        )
        .await?,
    ))
}

/// 全部交付是否已合并（节点推进与审批共用）。
pub async fn all_deliveries_merged(state: &SharedState, task_id: &str) -> ApiResult<bool> {
    let rows = sqlx::query_as::<_, Delivery>("SELECT * FROM deliveries WHERE task_id = ?")
        .bind(task_id)
        .fetch_all(&state.db)
        .await?;
    if rows.is_empty() {
        return Ok(false);
    }
    Ok(rows.iter().all(|d| d.pr_state.as_deref() == Some("merged")))
}

/// 逐条检测交付合并（每项目独立 fetch + merge-base）。
pub async fn check_deliveries(state: &SharedState, task: &Task) -> anyhow::Result<bool> {
    let rows = sqlx::query_as::<_, Delivery>("SELECT * FROM deliveries WHERE task_id = ?")
        .bind(&task.id)
        .fetch_all(&state.db)
        .await?;
    if rows.is_empty() {
        return Ok(false);
    }
    let mut all = true;
    for d in rows {
        if d.pr_state.as_deref() == Some("merged") {
            continue;
        }
        let Ok(p) = projects::load_project(state, &d.project_id).await else {
            all = false;
            continue;
        };
        if p.remote_url.as_deref().unwrap_or("").is_empty() {
            all = false;
            continue;
        }
        let Some(branch) = d.branch.clone() else {
            all = false;
            continue;
        };
        let Some(node_id) = gitflow::pick_merge_node(state, task, Some(&d.node_key)).await else {
            all = false;
            continue;
        };
        let result = state
            .nodes
            .check_merge(
                &node_id,
                crate::runner::MergeCheckSpec {
                    project: crate::runner::ProjectSpec {
                        project_id: p.id,
                        kind: p.kind,
                        remote_url: p.remote_url,
                        local_path: p.local_path,
                        default_branch: p.default_branch.clone(),
                    },
                    branch: branch.clone(),
                    base_branch: p.default_branch,
                },
            )
            .await;
        let Some(result) = result else {
            all = false;
            continue;
        };
        let Ok((merged, head)) = result else {
            all = false;
            continue;
        };
        if merged {
            sqlx::query("UPDATE deliveries SET pr_state = 'merged', merge_commit = ? WHERE id = ?")
                .bind(&head)
                .bind(&d.id)
                .execute(&state.db)
                .await?;
            events::append(&state.db, &state.broadcast, &task.id, "pr.merged_detected", "system", None,
                json!({ "deliveryId": d.id, "projectId": d.project_id, "branch": d.branch, "mergeCommit": head })).await?;
        } else {
            all = false;
        }
    }
    if all {
        sqlx::query("UPDATE tasks SET pr_state = 'merged' WHERE id = ?")
            .bind(&task.id)
            .execute(&state.db)
            .await?;
        workspaces::notify(
            state,
            &task.workspace_id,
            "merged",
            Some(&task.id),
            &format!("任务「{}」的全部交付已合并，可批准", task.title),
        )
        .await;
    }
    Ok(all)
}

/// 交付所属项目的远端是否全部具备（用于节点选择校验，当前仅日志）。
pub fn project_has_remote(p: &Project) -> bool {
    p.remote_url
        .as_deref()
        .map(|r| !r.is_empty())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(key: &str, deps: &[&str]) -> StageSpec {
        StageSpec {
            key: key.into(),
            name: key.into(),
            kind: StageKind::Agent,
            lane_id: None,
            workflow_id: None,
            expanded: false,
            parent_stage: None,
            subworkflow: None,
            agent_id: "a".into(),
            project_id: None,
            prompt_append: None,
            depends_on: deps.iter().map(|d| d.to_string()).collect(),
            when: None,
            condition: None,
            cases: HashMap::new(),
            max_retries: None,
            x: None,
            y: None,
        }
    }

    fn condition(key: &str, true_target: &str, false_target: &str) -> StageSpec {
        let mut stage = s(key, &[]);
        stage.kind = StageKind::Condition;
        stage.agent_id.clear();
        stage.condition = Some(StageCondition {
            left: "mode".into(),
            op: ConditionOp::Eq,
            right: Some("safe".into()),
        });
        stage.cases = HashMap::from([
            ("true".to_string(), true_target.to_string()),
            ("false".to_string(), false_target.to_string()),
        ]);
        stage
    }

    fn skipped_condition(key: &str, result: &str) -> Run {
        Run {
            id: format!("r-{key}"),
            task_id: "t".into(),
            agent_id: String::new(),
            node_id: "local".into(),
            stage: 0,
            stage_key: Some(key.into()),
            project_id: None,
            branch: None,
            head_sha: None,
            lease_expires_at: None,
            retry_count: 0,
            retry_of: None,
            acp_session_id: None,
            status: "skipped".into(),
            stop_reason: Some(result.into()),
            turn_count: 0,
            last_event_at: None,
            usage_tokens: 0,
            started_at: "1".into(),
            ended_at: Some("2".into()),
        }
    }

    #[test]
    fn validate_dag() {
        assert!(validate(&[s("a", &[]), s("b", &["a"])]).is_ok());
        assert!(validate(&[]).is_err());
        assert!(validate(&[s("a", &["b"]), s("b", &["a"])]).is_err());
        assert!(validate(&[s("a", &[]), s("a", &[])]).is_err());
        assert!(validate(&[s("a", &["missing"])]).is_err());
        assert!(validate(&[s("a", &["a"])]).is_err());
    }

    #[test]
    fn lanes_and_subworkflow_nodes_validate() {
        let lanes = vec![WorkflowLane {
            id: "lane-plan".into(),
            name: "规划".into(),
            description: None,
        }];
        let mut stage = s("plan", &[]);
        stage.lane_id = Some("lane-plan".into());
        assert!(validate_lanes(&lanes, &[stage.clone()]).is_ok());

        stage.lane_id = Some("missing".into());
        assert!(validate_lanes(&lanes, &[stage.clone()]).is_err());

        let mut child = s("child", &[]);
        child.kind = StageKind::Workflow;
        child.agent_id.clear();
        child.workflow_id = Some("wf-child".into());
        assert!(validate(&[child.clone()]).is_ok());
        child.workflow_id = None;
        assert!(validate(&[child]).is_err());
    }

    #[test]
    fn execution_stages_keeps_subworkflow_container_barrier() {
        let child = WorkflowSnapshot {
            name: "子流程".into(),
            description: String::new(),
            variables: vec![],
            lanes: vec![],
            stages: vec![s("child-a", &[]), s("child-b", &["child-a"])],
        };
        let mut container = s("sub", &[]);
        container.kind = StageKind::Workflow;
        container.agent_id.clear();
        container.workflow_id = Some("wf-child".into());
        container.subworkflow = Some(Box::new(child));
        let stages = execution_stages(&[container, s("after", &["sub"])]);
        let keys: HashSet<&str> = stages.iter().map(|stage| stage.key.as_str()).collect();
        assert_eq!(
            keys,
            HashSet::from(["sub", "sub--child-a", "sub--child-b", "after"])
        );
        let child_a = stages
            .iter()
            .find(|stage| stage.key == "sub--child-a")
            .unwrap();
        assert_eq!(child_a.parent_stage.as_deref(), Some("sub"));
        assert_eq!(child_a.depends_on, vec!["sub".to_string()]);
        assert_eq!(
            stages
                .iter()
                .find(|stage| stage.key == "sub--child-b")
                .unwrap()
                .depends_on,
            vec!["sub--child-a".to_string()]
        );
        assert_eq!(
            container_sinks(&stages, "sub")
                .iter()
                .map(|stage| stage.key.as_str())
                .collect::<HashSet<_>>(),
            HashSet::from(["sub--child-b"])
        );
        assert_eq!(
            sinks(&stages)
                .iter()
                .map(|stage| stage.key.as_str())
                .collect::<Vec<_>>(),
            vec!["after"]
        );

        let mut running_container = skipped_condition("sub", "");
        running_container.status = "running".into();
        running_container.stop_reason = None;
        let mut latest = HashMap::new();
        latest.insert("sub".to_string(), running_container);
        assert!(normal_deps_done(child_a, &latest));
        assert!(!normal_deps_done(
            stages.iter().find(|stage| stage.key == "after").unwrap(),
            &latest
        ));
    }

    #[test]
    fn variables_render_and_validate() {
        let variables = vec![
            WorkflowVariable {
                key: "goal".into(),
                label: "目标".into(),
                description: None,
                required: true,
                default: None,
                options: vec![],
            },
            WorkflowVariable {
                key: "mode".into(),
                label: "模式".into(),
                description: None,
                required: false,
                default: Some(Value::String("fast".into())),
                options: vec!["fast".into(), "safe".into()],
            },
        ];
        assert!(validate_variables(&variables).is_ok());
        let inputs =
            resolve_inputs(&variables, Some(&json!({ "goal": "登录", "mode": "safe" }))).unwrap();
        assert_eq!(
            render_template("实现{{goal}}（{{mode}}）", &inputs),
            "实现登录（safe）"
        );
        let nested = resolve_inputs(
            &variables,
            Some(&json!({ "goal": "{{mode}}", "mode": "safe" })),
        )
        .unwrap();
        assert_eq!(render_template("{{goal}}", &nested), "{{mode}}");
        assert!(resolve_inputs(&variables, Some(&json!({}))).is_err());
        assert!(resolve_inputs(&variables, Some(&json!({ "goal": "x", "unknown": "y" }))).is_err());
        assert!(
            resolve_inputs(&variables, Some(&json!({ "goal": "x", "mode": "invalid" }))).is_err()
        );
    }

    #[test]
    fn condition_nodes_validate_and_evaluate() {
        let mut gate = s("gate", &[]);
        gate.kind = StageKind::Condition;
        gate.agent_id.clear();
        gate.condition = Some(StageCondition {
            left: "mode".into(),
            op: ConditionOp::Eq,
            right: Some("safe".into()),
        });
        gate.cases = HashMap::from([
            ("true".to_string(), "safe-path".to_string()),
            ("false".to_string(), "fast-path".to_string()),
        ]);
        let safe = s("safe-path", &[]);
        let fast = s("fast-path", &[]);
        assert!(validate(&[gate.clone(), safe.clone(), fast.clone()]).is_ok());

        let inputs = serde_json::from_value(json!({ "mode": "safe" })).unwrap();
        assert!(eval_condition(gate.condition.as_ref().unwrap(), &inputs));
        let inputs = serde_json::from_value(json!({ "mode": "fast" })).unwrap();
        assert!(!eval_condition(gate.condition.as_ref().unwrap(), &inputs));

        let mut invalid = gate.clone();
        invalid.cases.insert("maybe".into(), "safe-path".into());
        assert!(validate(&[invalid, safe, fast]).is_err());
    }

    #[test]
    fn condition_branch_result_gates_only_the_selected_target() {
        let mut gate = s("gate", &[]);
        gate.kind = StageKind::Condition;
        gate.agent_id.clear();
        gate.condition = Some(StageCondition {
            left: "mode".into(),
            op: ConditionOp::Eq,
            right: Some("safe".into()),
        });
        gate.cases = HashMap::from([
            ("true".to_string(), "safe-path".to_string()),
            ("false".to_string(), "fast-path".to_string()),
        ]);
        let stages = vec![gate, s("safe-path", &[]), s("fast-path", &[])];
        let mut latest = HashMap::new();
        latest.insert(
            "gate".to_string(),
            Run {
                id: "r-gate".into(),
                task_id: "t".into(),
                agent_id: String::new(),
                node_id: "local".into(),
                stage: 0,
                stage_key: Some("gate".into()),
                project_id: None,
                branch: None,
                head_sha: None,
                lease_expires_at: None,
                retry_count: 0,
                retry_of: None,
                acp_session_id: None,
                status: "skipped".into(),
                stop_reason: Some("false".into()),
                turn_count: 0,
                last_event_at: None,
                usage_tokens: 0,
                started_at: "1".into(),
                ended_at: Some("2".into()),
            },
        );

        let ready: Vec<String> = ready_candidates(&stages, &latest)
            .into_iter()
            .map(|stage| stage.key)
            .collect();
        assert_eq!(ready, vec!["fast-path"]);
    }

    #[test]
    fn condition_case_edges_participate_in_cycle_checks_and_rewind() {
        let mut first = s("first", &[]);
        first.kind = StageKind::Condition;
        first.agent_id.clear();
        first.condition = Some(StageCondition {
            left: "a".into(),
            op: ConditionOp::Exists,
            right: None,
        });
        first.cases = HashMap::from([("true".to_string(), "second".to_string())]);
        let mut second = s("second", &[]);
        second.kind = StageKind::Condition;
        second.agent_id.clear();
        second.condition = Some(StageCondition {
            left: "b".into(),
            op: ConditionOp::Exists,
            right: None,
        });
        second.cases = HashMap::from([("true".to_string(), "first".to_string())]);

        assert!(validate(&[first.clone(), second.clone()]).is_err());
        let stages = vec![first, s("leaf", &["second"])];
        assert!(descendants(&stages, "first").contains("leaf"));
    }

    #[test]
    fn nested_condition_target_respects_parent_branch() {
        let stages = vec![
            condition("gate-1", "gate-2", "other"),
            condition("gate-2", "leaf", "other-2"),
            s("leaf", &[]),
            s("other", &[]),
            s("other-2", &[]),
        ];
        let mut latest = HashMap::new();
        latest.insert("gate-1".to_string(), skipped_condition("gate-1", "false"));
        let ready: Vec<String> = ready_candidates(&stages, &latest)
            .into_iter()
            .map(|stage| stage.key)
            .collect();
        assert_eq!(ready, vec!["other"]);
    }

    #[test]
    fn unsupported_condition_ops_are_rejected() {
        let mut gate = condition("gate", "yes", "no");
        gate.condition.as_mut().unwrap().op = ConditionOp::And;
        assert!(validate(&[gate, s("yes", &[]), s("no", &[])]).is_err());
    }

    #[test]
    fn stage_retry_policy_is_bounded() {
        let mut stage = s("a", &[]);
        assert_eq!(stage.retry_limit(), 2);
        stage.max_retries = Some(0);
        assert_eq!(stage.retry_limit(), 0);
        assert!(!should_retry_interrupted(&stage, 0, "interrupted"));
        stage.max_retries = Some(1);
        assert!(should_retry_interrupted(&stage, 0, "interrupted"));
        assert!(!should_retry_interrupted(&stage, 1, "interrupted"));
        assert!(!should_retry_interrupted(&stage, 0, "failed"));
        stage.max_retries = Some(6);
        assert!(validate(&[stage]).is_err());
    }

    #[test]
    fn readiness_and_sinks() {
        let stages = vec![
            s("design", &[]),
            s("fe", &["design"]),
            s("be", &["design"]),
            s("qa", &["fe", "be"]),
        ];
        fn row(k: &str, st: &str) -> Run {
            Run {
                id: format!("r-{k}"),
                task_id: "t".into(),
                agent_id: "a".into(),
                node_id: "local".into(),
                stage: 0,
                stage_key: Some(k.into()),
                project_id: None,
                branch: None,
                head_sha: None,
                lease_expires_at: None,
                retry_count: 0,
                retry_of: None,
                acp_session_id: None,
                status: st.into(),
                stop_reason: None,
                turn_count: 0,
                last_event_at: None,
                usage_tokens: 0,
                started_at: "1".into(),
                ended_at: None,
            }
        }
        let mut latest = HashMap::new();
        latest.insert("design".to_string(), row("design", "finished"));
        let ready = ready_candidates(&stages, &latest);
        assert_eq!(
            ready.iter().map(|s| s.key.as_str()).collect::<Vec<_>>(),
            vec!["fe", "be"]
        );
        latest.insert("fe".to_string(), row("fe", "finished"));
        assert_eq!(ready_candidates(&stages, &latest).len(), 1);
        assert_eq!(
            sinks(&stages)
                .iter()
                .map(|s| s.key.as_str())
                .collect::<Vec<_>>(),
            vec!["qa"]
        );
        assert_eq!(descendants(&stages, "design").len(), 4);
    }
}
