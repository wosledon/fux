import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box,
  Typography,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  MenuItem,
  Switch,
  FormControlLabel,
  Checkbox,
  Alert,
  IconButton,
  Tooltip,
  FormGroup,
  Autocomplete,
  CircularProgress,
  Divider,
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import EditIcon from '@mui/icons-material/Edit'
import RefreshIcon from '@mui/icons-material/Refresh'
import OpenInNewIcon from '@mui/icons-material/OpenInNew'
import {
  get,
  post,
  patch,
  del,
  parseJson,
  type Agent,
  type CliEntry,
  type Skill,
  type McpServer,
  type NodeInfo,
} from '../api'
import type { WsCtx } from './WorkspaceLayout'
import { DeleteButton, EmptyState, PageHeader } from '../ui'
import { DISPLAY_FONT } from '../theme'

// 全档位兜底：读不到 ACP 档位时仍可选；运行时由 map_effort 按 CLI 能力适配
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

interface ModelChoice {
  id: string
  name: string
  description?: string | null
}
interface ModelCatalog {
  models: ModelChoice[]
  currentModelId?: string | null
  efforts: ModelChoice[]
  currentEffortId?: string | null
}
interface ModelsProbe {
  available: boolean
  catalog?: ModelCatalog
  error?: string
}
const POLICIES = [
  { v: 'read_auto', label: '只读自动（写操作需审批）' },
  { v: 'write_ask', label: '写操作需审批' },
  { v: 'full_auto', label: '全自动' },
]

function nodeClis(node: NodeInfo): string[] {
  return parseJson<{ clis?: string[] }>(node.capabilities, {}).clis || []
}

export default function AgentsPage() {
  const { wsId, role } = useOutletContext<WsCtx>()
  const qc = useQueryClient()
  const isAdmin = role === 'owner' || role === 'admin'
  const { data: agents = [] } = useQuery({
    queryKey: ['agents', wsId],
    queryFn: () => get<Agent[]>(`/workspaces/${wsId}/agents`),
  })
  const { data: clis = [] } = useQuery({
    queryKey: ['clis', wsId],
    queryFn: () => get<CliEntry[]>(`/cli-entries?workspaceId=${wsId}`),
  })
  const { data: nodes = [] } = useQuery({
    queryKey: ['nodes'],
    queryFn: () => get<NodeInfo[]>('/nodes'),
  })
  const { data: skills = [] } = useQuery({
    queryKey: ['skills', wsId],
    queryFn: () => get<Skill[]>(`/workspaces/${wsId}/skills`),
  })
  const { data: mcps = [] } = useQuery({
    queryKey: ['mcps', wsId],
    queryFn: () => get<McpServer[]>(`/workspaces/${wsId}/mcp-servers`),
  })
  const availability = useMemo(() => {
    const online = nodes.filter((node) => node.approved === 1 && node.connStatus === 'online')
    return new Map(
      clis.map((cli) => [cli.id, online.some((node) => nodeClis(node).includes(cli.command))]),
    )
  }, [clis, nodes])
  const [editing, setEditing] = useState<Agent | 'new' | null>(null)
  const [err, setErr] = useState('')

  const invalidate = () => qc.invalidateQueries({ queryKey: ['agents', wsId] })

  return (
    <Box
      sx={{
        p: { xs: 2, md: 3.5 },
        overflowY: 'auto',
        height: '100%',
        width: '100%',
        maxWidth: 1500,
        mx: 'auto',
      }}
    >
      <PageHeader
        title="智能体"
        desc="一切智能体 = ACP CLI 绑定 + 模型 + 推理强度（无内置 loop）。支持 Codex / OpenCode / Pi / Copilot CLI / Qwen Code。"
        actions={
          isAdmin && (
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => setEditing('new')}>
              新建智能体
            </Button>
          )
        }
      />
      {err && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setErr('')}>
          {err}
        </Alert>
      )}
      {agents.length === 0 ? (
        <Box sx={{ border: '1px dashed', borderColor: 'divider', borderRadius: 1 }}>
          <EmptyState
            title="还没有智能体"
            desc="绑定一个 ACP CLI，设置模型与审批策略，它就会开始认领看板上的待办任务。"
            action={
              isAdmin ? (
                <Button
                  variant="contained"
                  startIcon={<AddIcon />}
                  onClick={() => setEditing('new')}
                >
                  新建智能体
                </Button>
              ) : undefined
            }
          />
        </Box>
      ) : (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: {
              xs: '1fr',
              md: 'repeat(2, minmax(0, 1fr))',
              lg: 'repeat(3, minmax(0, 1fr))',
            },
            gap: 2,
          }}
        >
          {agents.map((a) => {
            const cli = clis.find((c) => c.id === a.cliEntryId)
            const available = availability.get(a.cliEntryId)
            const cliState =
              available === true ? 'CLI 可用' : available === false ? 'CLI 未检测到' : 'CLI 未检测'
            const cliColor =
              available === true
                ? 'success.main'
                : available === false
                  ? 'error.main'
                  : 'warning.main'
            return (
              <Box
                key={a.id}
                sx={{
                  display: 'flex',
                  flexDirection: 'column',
                  bgcolor: 'background.paper',
                  border: '1px solid',
                  borderColor: 'divider',
                  borderRadius: 1,
                  transition: 'border-color .15s',
                  '&:hover': { borderColor: (theme) => theme.palette.text.primary },
                }}
              >
                <Box sx={{ p: 2, display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
                  <Box sx={{ position: 'relative', flexShrink: 0 }}>
                    <Box
                      sx={{
                        width: 40,
                        height: 40,
                        display: 'grid',
                        placeItems: 'center',
                        border: '1px solid',
                        borderColor: 'divider',
                        bgcolor: 'action.hover',
                        fontFamily: DISPLAY_FONT,
                        fontSize: 17,
                        fontWeight: 700,
                      }}
                    >
                      {a.name.slice(0, 1)}
                    </Box>
                    <Box
                      sx={{
                        position: 'absolute',
                        right: -2,
                        bottom: -2,
                        width: 8,
                        height: 8,
                        border: '2px solid',
                        borderColor: 'background.paper',
                        bgcolor: a.paused === 1 ? 'warning.main' : 'success.main',
                      }}
                    />
                  </Box>
                  <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                    <Typography variant="h6" noWrap sx={{ fontSize: 16 }}>
                      {a.name}
                    </Typography>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.6, mt: 0.25 }}>
                      <Box sx={{ width: 4, height: 4, bgcolor: cliColor, flexShrink: 0 }} />
                      <Typography sx={{ fontSize: 10.5, color: 'text.secondary' }} noWrap>
                        {cli?.name || '未绑定 CLI'} · {cliState}
                      </Typography>
                    </Box>
                  </Box>
                  <Tooltip title={a.paused === 1 ? '已暂停调度' : '正在参与调度'}>
                    <Switch
                      size="small"
                      checked={a.paused === 0}
                      disabled={!isAdmin}
                      onChange={async (e) => {
                        await post(`/agents/${a.id}/pause`, { paused: !e.target.checked })
                        invalidate()
                      }}
                    />
                  </Tooltip>
                </Box>

                <Box
                  sx={{
                    px: 2,
                    pb: 1.75,
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 1.25,
                  }}
                >
                  <AgentSpec label="模型" value={a.model || 'CLI 默认'} />
                  <AgentSpec label="推理强度" value={a.reasoningEffort} />
                  <AgentSpec
                    label="审批策略"
                    value={POLICIES.find((p) => p.v === a.policy)?.label || a.policy}
                  />
                  <AgentSpec label="并发上限" value={String(a.maxConcurrent)} />
                  <AgentSpec
                    label="首选节点"
                    value={
                      a.preferredNodeId
                        ? nodes.find((n) => n.id === a.preferredNodeId)?.name || '指定节点'
                        : '自动调度'
                    }
                  />
                </Box>

                <Box
                  sx={{
                    px: 1.5,
                    py: 1,
                    mt: 'auto',
                    borderTop: '1px solid',
                    borderColor: 'divider',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 1,
                  }}
                >
                  <Typography sx={{ fontSize: 10.5, color: 'text.secondary' }}>
                    {a.skillIds?.length || 0} SKILL / {a.mcpServers?.length || 0} MCP
                  </Typography>
                  <Box sx={{ flexGrow: 1 }} />
                  {isAdmin && (
                    <>
                      <Tooltip title="编辑">
                        <IconButton size="small" onClick={() => setEditing(a)}>
                          <EditIcon sx={{ fontSize: 16 }} />
                        </IconButton>
                      </Tooltip>
                      <DeleteButton title="删除智能体" onDelete={() => del(`/agents/${a.id}`)} />
                    </>
                  )}
                </Box>
              </Box>
            )
          })}
        </Box>
      )}
      {editing && (
        <AgentDialog
          agent={editing === 'new' ? null : editing}
          wsId={wsId}
          clis={clis}
          nodes={nodes}
          availability={availability}
          skills={skills}
          mcps={mcps}
          onClose={() => setEditing(null)}
          onSaved={() => {
            invalidate()
            setEditing(null)
          }}
        />
      )}
    </Box>
  )
}

function AgentSpec({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography sx={{ fontSize: 9.5, color: 'text.secondary', lineHeight: 1.4 }}>
        {label}
      </Typography>
      <Typography sx={{ fontSize: 12, fontWeight: 600, mt: 0.25 }} noWrap>
        {value}
      </Typography>
    </Box>
  )
}

function AgentDialog({
  agent,
  wsId,
  clis,
  nodes,
  availability,
  skills,
  mcps,
  onClose,
  onSaved,
}: {
  agent: Agent | null
  wsId: string
  clis: CliEntry[]
  nodes: NodeInfo[]
  availability: Map<string, boolean>
  skills: Skill[]
  mcps: McpServer[]
  onClose: () => void
  onSaved: () => void
}) {
  const nav = useNavigate()
  const pickAvailable = () => clis.find((c) => availability.get(c.id))?.id
  const [name, setName] = useState(agent?.name || '')
  const [cliEntryId, setCliEntryId] = useState(
    agent?.cliEntryId || pickAvailable() || clis[0]?.id || '',
  )
  const [cliTouched, setCliTouched] = useState(false)
  const [model, setModel] = useState(agent?.model || '')
  const [effort, setEffort] = useState(agent?.reasoningEffort || 'medium')
  const [systemPrompt, setSystemPrompt] = useState(agent?.systemPrompt || '')
  const [policy, setPolicy] = useState(agent?.policy || 'write_ask')
  const [maxConcurrent, setMaxConcurrent] = useState(agent?.maxConcurrent || 1)
  const [preferredNodeId, setPreferredNodeId] = useState(agent?.preferredNodeId || '')
  const onlineNodes = useMemo(
    () => nodes.filter((node) => node.approved === 1 && node.connStatus === 'online'),
    [nodes],
  )
  const availableClis = useMemo(() => {
    const pool = preferredNodeId
      ? onlineNodes.filter((node) => node.id === preferredNodeId)
      : onlineNodes
    return clis.filter((cli) => pool.some((node) => nodeClis(node).includes(cli.command)))
  }, [clis, onlineNodes, preferredNodeId])
  const currentCliAvailable = availableClis.some((cli) => cli.id === cliEntryId)
  const [matchTags, setMatchTags] = useState(parseJson<string[]>(agent?.matchTags, []).join(','))
  const [skillIds, setSkillIds] = useState<string[]>(agent?.skillIds || [])
  const [mcpIds, setMcpIds] = useState<string[]>((agent?.mcpServers || []).map((m) => m.id))
  const [gates, setGates] = useState(agent?.gates && agent.gates !== '{}' ? agent.gates : '')
  const [models, setModels] = useState<ModelChoice[]>([])
  const [efforts, setEfforts] = useState<ModelChoice[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsMsg, setModelsMsg] = useState('')
  const [modelsErr, setModelsErr] = useState(false)
  const [modelsOpen, setModelsOpen] = useState(false)
  const [err, setErr] = useState('')
  const modelsReq = useRef(0)

  // 节点能力到达后，新建智能体默认选择在线节点已加载的 CLI。
  useEffect(() => {
    if (agent || cliTouched) return
    if (cliEntryId && availableClis.some((cli) => cli.id === cliEntryId)) return
    const pick = availableClis[0]?.id
    if (pick) setCliEntryId(pick)
  }, [agent, cliTouched, cliEntryId, availableClis])

  const loadModels = async () => {
    if (!cliEntryId) return
    const req = ++modelsReq.current
    setModelsLoading(true)
    setModelsMsg('')
    setModelsErr(false)
    setModelsOpen(false)
    try {
      const r = await post<ModelsProbe>(`/cli-entries/${cliEntryId}/models`, {
        nodeId: preferredNodeId || undefined,
      })
      if (req !== modelsReq.current) return
      if (r.available) {
        const unique = (list: ModelChoice[]) => {
          const seen = new Set<string>()
          return list.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
        }
        const found = unique(r.catalog?.models || [])
        const foundEfforts = unique(r.catalog?.efforts || [])
        setModels(found)
        setEfforts(foundEfforts)
        setModelsMsg(
          found.length > 0
            ? `已从 ACP 读取 ${found.length} 个模型${foundEfforts.length > 0 ? `、${foundEfforts.length} 档推理强度` : ''}${r.catalog?.currentModelId ? `，当前默认 ${r.catalog.currentModelId}` : ''}`
            : '该 CLI 未声明模型列表，可继续手动填写',
        )
        if (!model && r.catalog?.currentModelId) setModel(r.catalog.currentModelId)
        setModelsOpen(found.length > 0)
      } else {
        setModels([])
        setEfforts([])
        setModelsErr(true)
        setModelsMsg(`${r.error || '无法读取模型'}。可到「CLI 接入」页检查该条目`)
      }
    } catch (e: any) {
      if (req !== modelsReq.current) return
      setModelsErr(true)
      setModelsMsg(`${e.message}。可到「CLI 接入」页检查该条目`)
    } finally {
      if (req === modelsReq.current) setModelsLoading(false)
    }
  }
  // ACP 声明的推理强度优先，兜底档位补足；编辑时保留历史值避免下拉显示为空
  const effortOptions = useMemo(() => {
    const ids = Array.from(new Set([...efforts.map((e) => e.id), ...EFFORTS]))
    if (agent?.reasoningEffort && !ids.includes(agent.reasoningEffort))
      ids.unshift(agent.reasoningEffort)
    return ids
  }, [efforts, agent])
  const currentCli = clis.find((cli) => cli.id === cliEntryId)
  const cliOptions = currentCliAvailable
    ? availableClis
    : [...availableClis, ...(currentCli ? [currentCli] : [])]

  const save = async () => {
    setErr('')
    try {
      const body = {
        name,
        cliEntryId,
        model,
        reasoningEffort: effort,
        systemPrompt,
        policy,
        maxConcurrent,
        preferredNodeId: preferredNodeId || '',
        matchTags: matchTags
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        skillIds,
        mcpServers: mcpIds.map((id) => ({ id, toolWhitelist: [] })),
        gates: gates ? JSON.parse(gates) : {},
      }
      if (agent) await patch(`/agents/${agent.id}`, body)
      else await post(`/workspaces/${wsId}/agents`, body)
      onSaved()
    } catch (e: any) {
      setErr(e.message)
    }
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle>{agent ? '编辑智能体' : '新建智能体'}</DialogTitle>
      <DialogContent sx={{ pt: '12px !important' }}>
        <Box
          sx={{
            display: 'grid',
            gap: 2,
            gridTemplateColumns: { xs: '1fr', md: 'minmax(0,1fr) minmax(0,1fr)' },
          }}
        >
          <Box sx={{ display: 'grid', gap: 2, alignContent: 'start' }}>
            <TextField label="名称 *" value={name} onChange={(e) => setName(e.target.value)} />
            <TextField
              select
              label="CLI 绑定 *"
              value={cliEntryId}
              helperText={
                preferredNodeId
                  ? '仅显示该首选节点已加载的 CLI'
                  : '仅显示至少一个在线节点已加载的 CLI'
              }
              onChange={(e) => {
                setCliTouched(true)
                setCliEntryId(e.target.value)
                setModel('')
                setEffort('medium')
                setModels([])
                setEfforts([])
                setModelsMsg('')
                setModelsErr(false)
                setModelsOpen(false)
                modelsReq.current++
                setModelsLoading(false)
              }}
            >
              {cliOptions.map((cli) => (
                <MenuItem key={cli.id} value={cli.id}>
                  {cli.name}（{cli.command}
                  {!availableClis.some((item) => item.id === cli.id) ? '，当前节点未加载' : ''}）
                </MenuItem>
              ))}
            </TextField>
            <TextField
              select
              label="首选节点"
              value={preferredNodeId}
              onChange={(e) => {
                const nodeId = e.target.value
                setPreferredNodeId(nodeId)
                const pool = nodeId ? onlineNodes.filter((node) => node.id === nodeId) : onlineNodes
                const current = clis.find((cli) => cli.id === cliEntryId)
                if (!current || !pool.some((node) => nodeClis(node).includes(current.command))) {
                  setCliEntryId(
                    clis.find((cli) => pool.some((node) => nodeClis(node).includes(cli.command)))
                      ?.id || '',
                  )
                }
              }}
              helperText="只选择在线且已批准的 runtime；节点缺少 CLI 时任务等待，不回退控制面"
            >
              <MenuItem value="">自动调度</MenuItem>
              {nodes.map((node) => (
                <MenuItem key={node.id} value={node.id}>
                  {node.name}（{node.connStatus === 'online' ? '在线' : '离线'}
                  {node.approved ? '' : '，未批准'}）
                </MenuItem>
              ))}
            </TextField>
            {availableClis.length === 0 && (
              <Alert severity="info">
                当前没有在线 runtime 加载所选 CLI。请先在节点机器安装并登录 CLI，或切换首选节点。
              </Alert>
            )}
            <Box>
              <Autocomplete
                fullWidth
                freeSolo
                size="small"
                open={modelsOpen}
                onOpen={() => setModelsOpen(true)}
                onClose={() => setModelsOpen(false)}
                options={models.map((m) => m.id)}
                value={model}
                onChange={(_, v) => setModel(v || '')}
                onInputChange={(_, v) => setModel(v)}
                renderOption={({ key, ...props }, option) => {
                  const m = models.find((x) => x.id === option)
                  const same = m?.name?.toLowerCase() === String(option).toLowerCase()
                  return (
                    <li key={key} {...props}>
                      <Box>
                        <Typography variant="body2">{m?.name || option}</Typography>
                        {m?.name && !same && (
                          <Typography variant="caption" color="text.secondary" display="block">
                            {option}
                          </Typography>
                        )}
                      </Box>
                    </li>
                  )
                }}
                renderInput={(params) => (
                  <TextField
                    {...params}
                    label="模型"
                    placeholder="留空用 CLI 默认"
                    error={modelsErr}
                  />
                )}
              />
              <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, mt: 0.75, pl: 1.75 }}>
                <Typography
                  sx={{
                    flexGrow: 1,
                    minWidth: 0,
                    fontSize: 11,
                    lineHeight: 1.5,
                    color: modelsErr
                      ? 'error.main'
                      : models.length > 0
                        ? 'success.main'
                        : 'text.secondary',
                  }}
                >
                  {modelsMsg || '可手动填写，或从 ACP 读取该 CLI 的模型列表'}
                </Typography>
                <Button
                  size="small"
                  variant="outlined"
                  onClick={() => void loadModels()}
                  disabled={modelsLoading || !cliEntryId || !currentCliAvailable}
                  startIcon={
                    modelsLoading ? (
                      <CircularProgress size={13} />
                    ) : (
                      <RefreshIcon sx={{ fontSize: 15 }} />
                    )
                  }
                  sx={{
                    px: 0.75,
                    minHeight: 26,
                    flexShrink: 0,
                    fontSize: 11.5,
                    color: modelsErr ? 'error.main' : 'text.secondary',
                    '&:hover': { color: 'primary.main' },
                  }}
                >
                  {modelsLoading ? '读取中…' : '读取 ACP 模型'}
                </Button>
              </Box>
            </Box>
            <TextField
              select
              label="推理强度"
              value={effort}
              onChange={(e) => setEffort(e.target.value)}
              helperText="全档位可选，读取 ACP 后按该 CLI 声明补全"
            >
              {effortOptions.map((x) => (
                <MenuItem key={x} value={x}>
                  {efforts.find((e) => e.id === x)?.name || x}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              label="系统提示词（角色/working agreement）"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              multiline
              minRows={3}
            />
            <TextField
              select
              label="工具审批策略"
              value={policy}
              onChange={(e) => setPolicy(e.target.value)}
            >
              {POLICIES.map((p) => (
                <MenuItem key={p.v} value={p.v}>
                  {p.label}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              label="最大并发任务"
              type="number"
              value={maxConcurrent}
              onChange={(e) => setMaxConcurrent(Number(e.target.value))}
            />
            <TextField
              label="匹配标签（逗号分隔，空=匹配所有任务）"
              value={matchTags}
              onChange={(e) => setMatchTags(e.target.value)}
            />
          </Box>

          <Box sx={{ display: 'grid', gap: 2, alignContent: 'start' }}>
            <TextField
              label="质量阀覆盖（JSON，可空）"
              value={gates}
              onChange={(e) => setGates(e.target.value)}
              multiline
              minRows={2}
              placeholder='{"loopWindow":10,"silenceSecs":120,"maxTurns":200,"maxWallSecs":3600}'
            />
            <Divider />
            <Box>
              <Typography variant="subtitle2">
                SKILL 授权（已选 {skillIds.length} / 共 {skills.length}）
              </Typography>
              <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1 }}>
                授权后运行时写入会话目录 .fux/skills/ 并在提示词中引用。
              </Typography>
              <FormGroup>
                {skills.map((s) => (
                  <FormControlLabel
                    key={s.id}
                    control={
                      <Checkbox
                        size="small"
                        checked={skillIds.includes(s.id)}
                        onChange={(e) =>
                          setSkillIds((ids) =>
                            e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id),
                          )
                        }
                      />
                    }
                    label={s.name}
                  />
                ))}
                {skills.length === 0 && (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <Typography variant="caption" color="text.secondary">
                      SKILL 库为空
                    </Typography>
                    <Button
                      size="small"
                      endIcon={<OpenInNewIcon sx={{ fontSize: 14 }} />}
                      onClick={() => {
                        onClose()
                        nav(`/ws/${wsId}/skills`)
                      }}
                    >
                      去导入 SKILL
                    </Button>
                  </Box>
                )}
              </FormGroup>
            </Box>
            <Box>
              <Typography variant="subtitle2">
                MCP 授权（已选 {mcpIds.length} / 共 {mcps.length}）
              </Typography>
              <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1 }}>
                授权后经 ACP session/new 透传给 CLI，密钥在运行时解密注入。
              </Typography>
              <FormGroup>
                {mcps.map((m) => (
                  <FormControlLabel
                    key={m.id}
                    control={
                      <Checkbox
                        size="small"
                        checked={mcpIds.includes(m.id)}
                        onChange={(e) =>
                          setMcpIds((ids) =>
                            e.target.checked ? [...ids, m.id] : ids.filter((x) => x !== m.id),
                          )
                        }
                      />
                    }
                    label={m.name}
                  />
                ))}
                {mcps.length === 0 && (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <Typography variant="caption" color="text.secondary">
                      未注册 MCP 服务
                    </Typography>
                    <Button
                      size="small"
                      endIcon={<OpenInNewIcon sx={{ fontSize: 14 }} />}
                      onClick={() => {
                        onClose()
                        nav(`/ws/${wsId}/mcp`)
                      }}
                    >
                      去注册 MCP
                    </Button>
                  </Box>
                )}
              </FormGroup>
            </Box>
            {err && <Alert severity="error">{err}</Alert>}
          </Box>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button
          variant="contained"
          onClick={save}
          disabled={!name.trim() || !cliEntryId || !currentCliAvailable}
        >
          保存
        </Button>
      </DialogActions>
    </Dialog>
  )
}
