import { useState } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box,
  Typography,
  Button,
  Chip,
  Stack,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  MenuItem,
  IconButton,
  Alert,
  Tooltip,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import AddIcon from '@mui/icons-material/Add'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import EditIcon from '@mui/icons-material/Edit'
import HistoryIcon from '@mui/icons-material/History'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import {
  get,
  post,
  del,
  parseJson,
  type Workflow,
  type WorkflowStage,
  type WorkflowVariable,
  type Project,
  type Task,
  type TaskType,
  type TaskTypeVariable,
  type TaskTypeDefaults,
} from '../api'
import type { WsCtx } from './WorkspaceLayout'
import { DeleteButton, EmptyState, PageHeader, StatusChip, useToast } from '../ui'
import { MONO_FONT } from '../theme'

export default function WorkflowsPage() {
  const { wsId, role } = useOutletContext<WsCtx>()
  const nav = useNavigate()
  const toast = useToast()
  const qc = useQueryClient()
  const isAdmin = role === 'owner' || role === 'admin'
  const [running, setRunning] = useState<Workflow | null>(null)
  const [duplicating, setDuplicating] = useState('')

  const { data: workflows = [] } = useQuery({
    queryKey: ['workflows', wsId],
    queryFn: () => get<Workflow[]>(`/workspaces/${wsId}/workflows`),
  })
  const { data: projects = [] } = useQuery({
    queryKey: ['projects', wsId],
    queryFn: () => get<Project[]>(`/workspaces/${wsId}/projects`),
  })
  const { data: types = [] } = useQuery({
    queryKey: ['types', wsId],
    queryFn: () => get<TaskType[]>(`/workspaces/${wsId}/task-types`),
  })
  const { data: boardData } = useQuery({
    queryKey: ['board', wsId],
    queryFn: () => get<{ board: { id: string } }>(`/workspaces/${wsId}/board`),
  })
  const boardId = boardData?.board.id
  const { data: tasks = [] } = useQuery({
    queryKey: ['tasks', boardId],
    queryFn: () => get<Task[]>(`/tasks?boardId=${boardId}`),
    enabled: !!boardId,
  })
  const recent = tasks
    .filter((t) => !!t.workflowId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6)

  const duplicate = async (wf: Workflow) => {
    setDuplicating(wf.id)
    try {
      await post(`/workspaces/${wsId}/workflows`, {
        name: `${wf.name} 副本`,
        description: wf.description,
        variables: parseJson<WorkflowVariable[]>(wf.variables, []),
        stages: parseJson<WorkflowStage[]>(wf.stages, []),
      })
      await qc.invalidateQueries({ queryKey: ['workflows', wsId] })
      toast('工作流已复制', 'success')
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setDuplicating('')
    }
  }

  return (
    <Box
      sx={{
        p: { xs: 2, md: 2.5 },
        overflowY: 'auto',
        height: '100%',
        width: '100%',
        maxWidth: 1500,
        mx: 'auto',
      }}
    >
      <PageHeader
        title="工作流"
        desc="把标准做法固化成节点 DAG：每个节点绑定智能体与项目，依赖满足即自动并行推进；产物通过 git 分支交接。"
        actions={
          isAdmin && (
            <Button
              variant="contained"
              startIcon={<AddIcon />}
              onClick={() => nav(`/ws/${wsId}/workflows/new`)}
            >
              新建工作流
            </Button>
          )
        }
      />

      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', lg: 'minmax(0,1fr) 300px' },
          gap: 2.5,
          alignItems: 'start',
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          {workflows.length === 0 ? (
            <Box sx={{ border: '1px dashed', borderColor: 'divider', borderRadius: 1 }}>
              <EmptyState
                icon={<AccountTreeIcon />}
                title="还没有工作流"
                desc="创建一个模板，把「设计接口 → 前后端并行开发 → 联调验收」这类流程固定下来。"
                action={
                  isAdmin ? (
                    <Button variant="contained" onClick={() => nav(`/ws/${wsId}/workflows/new`)}>
                      新建工作流
                    </Button>
                  ) : undefined
                }
              />
            </Box>
          ) : (
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' },
                gap: 2,
              }}
            >
              {workflows.map((wf) => {
                const stages = parseJson<WorkflowStage[]>(wf.stages, [])
                const variables = parseJson<WorkflowVariable[]>(wf.variables, [])
                const runs = tasks.filter((t) => t.workflowId === wf.id)
                const latest = runs
                  .slice()
                  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
                return (
                  <Box
                    key={wf.id}
                    sx={{
                      display: 'flex',
                      flexDirection: 'column',
                      bgcolor: 'background.paper',
                      border: '1px solid',
                      borderColor: 'divider',
                      borderRadius: 1,
                      overflow: 'hidden',
                      transition: 'border-color .15s, box-shadow .15s',
                      '&:hover': {
                        borderColor: (theme) => theme.palette.text.primary,
                        boxShadow: '0 8px 24px rgba(10,11,8,0.08)',
                      },
                    }}
                  >
                    <Box sx={{ p: 2, pb: 1.5 }}>
                      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                        <Typography
                          variant="h6"
                          noWrap
                          sx={{ flexGrow: 1, minWidth: 0, fontSize: 16 }}
                        >
                          {wf.name}
                        </Typography>
                        <Chip
                          size="small"
                          variant="outlined"
                          label={`${stages.length} 节点`}
                          sx={{ flexShrink: 0 }}
                        />
                        {variables.length > 0 && (
                          <Chip
                            size="small"
                            variant="outlined"
                            label={`${variables.length} 变量`}
                            sx={{ flexShrink: 0 }}
                          />
                        )}
                      </Box>
                      <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{
                          mt: 0.75,
                          minHeight: 36,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                          lineHeight: 1.6,
                        }}
                      >
                        {wf.description || '未填写说明'}
                      </Typography>
                    </Box>

                    <Box
                      sx={{
                        height: 124,
                        px: 1.5,
                        py: 1,
                        bgcolor: 'background.default',
                        borderTop: '1px solid',
                        borderBottom: '1px solid',
                        borderColor: 'divider',
                      }}
                    >
                      <WorkflowMiniGraph stages={stages} />
                    </Box>

                    <Box
                      sx={{
                        px: 1.25,
                        py: 1,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 0.75,
                        mt: 'auto',
                      }}
                    >
                      <Button
                        size="small"
                        variant="contained"
                        startIcon={<PlayArrowIcon />}
                        onClick={() => setRunning(wf)}
                      >
                        发起
                      </Button>
                      <Typography
                        sx={{ fontFamily: MONO_FONT, fontSize: 9.5, color: 'text.secondary' }}
                      >
                        {runs.length} 次运行
                      </Typography>
                      {latest && (
                        <Typography
                          noWrap
                          sx={{ fontFamily: MONO_FONT, fontSize: 9.5, color: 'text.secondary' }}
                        >
                          {latest.updatedAt.replace('T', ' ').slice(5, 16)}
                        </Typography>
                      )}
                      <Box sx={{ flexGrow: 1 }} />
                      {isAdmin && (
                        <Tooltip title="复制">
                          <IconButton
                            size="small"
                            disabled={!!duplicating}
                            onClick={() => void duplicate(wf)}
                          >
                            <ContentCopyIcon sx={{ fontSize: 15 }} />
                          </IconButton>
                        </Tooltip>
                      )}
                      {isAdmin && (
                        <Tooltip title="编辑">
                          <IconButton
                            size="small"
                            onClick={() => nav(`/ws/${wsId}/workflows/${wf.id}`)}
                          >
                            <EditIcon sx={{ fontSize: 15 }} />
                          </IconButton>
                        </Tooltip>
                      )}
                      {isAdmin && (
                        <DeleteButton
                          title="删除工作流"
                          onDelete={async () => {
                            await del(`/workflows/${wf.id}`)
                            await qc.invalidateQueries({ queryKey: ['workflows', wsId] })
                          }}
                        />
                      )}
                    </Box>
                  </Box>
                )
              })}
            </Box>
          )}
        </Box>

        <Box sx={{ position: { lg: 'sticky' }, top: 0, alignSelf: 'start' }}>
          <Box
            sx={{
              border: '1px solid',
              borderColor: 'divider',
              borderRadius: 1,
              bgcolor: 'background.paper',
              overflow: 'hidden',
            }}
          >
            <Box
              sx={{
                px: 2,
                py: 1.5,
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                borderBottom: '1px solid',
                borderColor: 'divider',
              }}
            >
              <HistoryIcon sx={{ fontSize: 16, color: 'text.secondary' }} />
              <Typography sx={{ flexGrow: 1, fontSize: 12.5, fontWeight: 700 }}>
                最近运行
              </Typography>
              <Typography sx={{ fontFamily: MONO_FONT, fontSize: 10, color: 'text.secondary' }}>
                {recent.length}
              </Typography>
            </Box>
            {recent.length === 0 ? (
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: 'block', p: 2, lineHeight: 1.7 }}
              >
                还没有流程实例。从左侧模板发起后，运行进度会出现在这里。
              </Typography>
            ) : (
              recent.map((task) => (
                <Box
                  key={task.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => nav(`/ws/${wsId}/tasks/${task.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      nav(`/ws/${wsId}/tasks/${task.id}`)
                    }
                  }}
                  sx={{
                    px: 1.5,
                    py: 1.25,
                    borderBottom: '1px solid',
                    borderColor: 'divider',
                    cursor: 'pointer',
                    transition: 'background-color .15s',
                    '&:last-of-type': { borderBottom: 0 },
                    '&:hover': { bgcolor: 'action.hover' },
                    '&:focus-visible': {
                      outline: '2px solid',
                      outlineColor: 'primary.main',
                      outlineOffset: -2,
                    },
                  }}
                >
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <StatusChip status={task.status} />
                    <Box sx={{ flexGrow: 1 }} />
                    <Typography
                      sx={{ fontFamily: MONO_FONT, fontSize: 9.5, color: 'text.secondary' }}
                    >
                      {task.updatedAt.replace('T', ' ').slice(5, 16)}
                    </Typography>
                  </Box>
                  <Typography sx={{ mt: 0.75, fontSize: 12.5, fontWeight: 600 }} noWrap>
                    {task.title}
                  </Typography>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.25 }}>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      noWrap
                      sx={{ flexGrow: 1 }}
                    >
                      {task.workflowName || '工作流'}
                    </Typography>
                    <Typography
                      sx={{ fontFamily: MONO_FONT, fontSize: 9.5, color: 'text.secondary' }}
                    >
                      {task.stageDone ?? 0}/{task.stageTotal ?? 0}
                    </Typography>
                  </Box>
                </Box>
              ))
            )}
          </Box>
        </Box>
      </Box>

      {running && (
        <RunDialog
          wf={running}
          projects={projects}
          types={types}
          onClose={() => setRunning(null)}
          onCreated={() => {
            setRunning(null)
            void qc.invalidateQueries({ queryKey: ['tasks', boardId] })
            toast('已发起，等待调度器认领', 'success')
          }}
        />
      )}
    </Box>
  )
}

function WorkflowMiniGraph({ stages }: { stages: WorkflowStage[] }) {
  const theme = useTheme()
  if (stages.length === 0) {
    return (
      <Box sx={{ height: '100%', display: 'grid', placeItems: 'center' }}>
        <Typography variant="caption" color="text.secondary">
          还没有节点
        </Typography>
      </Box>
    )
  }

  const byKey = new Map(stages.map((s) => [s.key, s]))
  const cache = new Map<string, number>()
  const depthOf = (key: string, seen = new Set<string>()): number => {
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    const s = byKey.get(key)
    if (!s || seen.has(key)) return 0
    seen.add(key)
    const upstream = [...new Set([...s.dependsOn, ...Object.values(s.cases || {})])].filter((k) =>
      byKey.has(k),
    )
    const depth = upstream.length ? 1 + Math.max(...upstream.map((k) => depthOf(k, seen))) : 0
    cache.set(key, depth)
    return depth
  }

  const levels = new Map<number, WorkflowStage[]>()
  for (const s of stages) {
    const d = depthOf(s.key)
    const list = levels.get(d) || []
    list.push(s)
    levels.set(d, list)
  }

  const nodeW = 98
  const nodeH = 28
  const gapX = 24
  const gapY = 12
  const pad = 10
  const maxLevel = Math.max(...levels.keys())
  const maxRows = Math.max(...[...levels.values()].map((l) => l.length))
  const contentW = pad * 2 + (maxLevel + 1) * nodeW + maxLevel * gapX
  const contentH = pad * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * gapY
  const width = Math.max(440, contentW)
  const height = Math.max(108, contentH)
  const offsetX = (width - contentW) / 2
  const offsetY = (height - contentH) / 2

  const pos = new Map<string, { x: number; y: number }>()
  for (const [level, list] of levels) {
    const totalH = list.length * nodeH + Math.max(0, list.length - 1) * gapY
    list.forEach((s, i) => {
      pos.set(s.key, {
        x: offsetX + pad + level * (nodeW + gapX),
        y: offsetY + (contentH - pad * 2 - totalH) / 2 + pad + i * (nodeH + gapY),
      })
    })
  }

  const edges: { from: string; to: string }[] = []
  for (const s of stages) {
    const upstream = [...new Set([...s.dependsOn, ...Object.values(s.cases || {})])]
    for (const from of upstream) if (byKey.has(from)) edges.push({ from, to: s.key })
  }

  const truncate = (v: string) => (v.length > 8 ? `${v.slice(0, 8)}…` : v)

  return (
    <Box
      component="svg"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-label="工作流节点预览"
      sx={{ width: '100%', height: '100%', display: 'block' }}
    >
      {edges.map((e, i) => {
        const a = pos.get(e.from)
        const b = pos.get(e.to)
        if (!a || !b) return null
        const x1 = a.x + nodeW
        const y1 = a.y + nodeH / 2
        const x2 = b.x
        const y2 = b.y + nodeH / 2
        const mid = (x1 + x2) / 2
        return (
          <path
            key={i}
            d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
            fill="none"
            stroke={theme.palette.text.disabled}
            strokeWidth="1"
          />
        )
      })}
      {stages.map((s) => {
        const p = pos.get(s.key)
        if (!p) return null
        const condition = s.kind === 'condition'
        const entry = s.dependsOn.length === 0 && !condition
        const accent = condition ? theme.palette.secondary.main : theme.palette.primary.main
        return (
          <g key={s.key}>
            <title>{`${s.name || s.key} · ${s.key}`}</title>
            <rect
              x={p.x}
              y={p.y}
              width={nodeW}
              height={nodeH}
              rx="2"
              fill={theme.palette.background.paper}
              stroke={condition ? theme.palette.secondary.main : theme.palette.divider}
              strokeDasharray={condition ? '4 3' : undefined}
            />
            {entry && <rect x={p.x} y={p.y} width="2" height={nodeH} fill={accent} />}
            <text
              x={p.x + 9}
              y={p.y + nodeH / 2 + 3.4}
              fill={theme.palette.text.primary}
              fontFamily={theme.typography.fontFamily}
              fontSize="9.5"
              fontWeight="600"
            >
              {truncate(s.name || s.key)}
            </text>
            {condition && (
              <text
                x={p.x + nodeW - 7}
                y={p.y + nodeH / 2 + 3.2}
                fill={theme.palette.secondary.main}
                fontFamily={theme.typography.fontFamily}
                fontSize="8"
                textAnchor="end"
              >
                IF
              </text>
            )}
          </g>
        )
      })}
    </Box>
  )
}

function RunDialog({
  wf,
  projects,
  types,
  onClose,
  onCreated,
}: {
  wf: Workflow
  projects: Project[]
  types: TaskType[]
  onClose: () => void
  onCreated: () => void
}) {
  const variables = parseJson<WorkflowVariable[]>(wf.variables, [])
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [projectId, setProjectId] = useState('')
  const [tags, setTags] = useState('')
  const [priority, setPriority] = useState(0)
  const [typeId, setTypeId] = useState('')
  const [typeValues, setTypeValues] = useState<Record<string, string>>({})
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(variables.map((v) => [v.key, v.default || ''])),
  )
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const selectedType = types.find((taskType) => taskType.id === typeId)
  const typeVariables = parseJson<TaskTypeVariable[]>(selectedType?.variablesSchema, [])
  const typeDefaults = parseJson<TaskTypeDefaults>(selectedType?.defaults, {})
  const missing = variables.some(
    (variable) => variable.required && !(values[variable.key] || '').trim(),
  )
  const missingType = typeVariables.some(
    (variable) => variable.required && !(typeValues[variable.name] || '').trim(),
  )
  const selectType = (nextTypeId: string) => {
    setTypeId(nextTypeId)
    const nextType = types.find((taskType) => taskType.id === nextTypeId)
    if (!nextType) {
      setTypeValues({})
      setProjectId('')
      setPriority(0)
      return
    }
    const nextVariables = parseJson<TaskTypeVariable[]>(nextType.variablesSchema, [])
    const nextDefaults = parseJson<TaskTypeDefaults>(nextType.defaults, {})
    setTypeValues(
      Object.fromEntries(
        nextVariables.map((variable) => [
          variable.name,
          variable.default == null ? '' : String(variable.default),
        ]),
      ),
    )
    setProjectId(nextDefaults.projectId || '')
    setPriority(nextDefaults.priority ?? 0)
  }
  const start = async () => {
    setBusy(true)
    setErr('')
    try {
      await post(`/workflows/${wf.id}/run`, {
        title: title || undefined,
        content: content || undefined,
        typeId: typeId || undefined,
        projectId: projectId || undefined,
        tags: [
          ...(typeDefaults.tags || []),
          ...tags
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean),
        ],
        priority,
        variables: { ...typeValues, ...values },
      })
      onCreated()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>发起：{wf.name}</DialogTitle>
      <DialogContent>
        {err && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {err}
          </Alert>
        )}
        <Stack spacing={2} sx={{ mt: 1 }}>
          <TextField
            select
            label="任务类型模板（可选）"
            value={typeId}
            onChange={(event) => selectType(event.target.value)}
            helperText="选择后自动应用标题、内容与默认执行上下文"
          >
            <MenuItem value="">不使用任务类型</MenuItem>
            {types.map((taskType) => (
              <MenuItem key={taskType.id} value={taskType.id}>
                {taskType.icon} {taskType.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            autoFocus
            label="任务标题"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            helperText="支持 {{变量名}}；留空时使用任务类型模板"
          />
          <TextField
            label="任务内容（目标 / 约束 / 验收）"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            multiline
            minRows={5}
            helperText="留空时使用任务类型内容模板"
          />
          {typeVariables.map((variable) => (
            <TextField
              key={variable.name}
              select={(variable.options || []).length > 0}
              label={`${variable.label || variable.name}${variable.required ? ' *' : ''}`}
              value={typeValues[variable.name] || ''}
              helperText={variable.description}
              onChange={(event) =>
                setTypeValues((current) => ({ ...current, [variable.name]: event.target.value }))
              }
            >
              {(variable.options || []).length > 0 && <MenuItem value="">请选择</MenuItem>}
              {(variable.options || []).map((option) => (
                <MenuItem key={option} value={option}>
                  {option}
                </MenuItem>
              ))}
            </TextField>
          ))}
          {variables.map((v) => (
            <TextField
              key={v.key}
              select={(v.options || []).length > 0}
              label={`${v.label}${v.required ? ' *' : ''}`}
              value={values[v.key] || ''}
              helperText={v.description}
              onChange={(e) => setValues((prev) => ({ ...prev, [v.key]: e.target.value }))}
            >
              {(v.options || []).length > 0 && <MenuItem value="">请选择</MenuItem>}
              {(v.options || []).map((option) => (
                <MenuItem key={option} value={option}>
                  {option}
                </MenuItem>
              ))}
            </TextField>
          ))}
          <TextField
            select
            label="主项目（可空）"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <MenuItem value="">由节点定义决定</MenuItem>
            {projects.map((p) => (
              <MenuItem key={p.id} value={p.id}>
                {p.name}
              </MenuItem>
            ))}
          </TextField>
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 1.5 }}>
            <TextField
              label="标签（逗号分隔）"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
            <TextField
              select
              label="优先级"
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
            >
              <MenuItem value={0}>普通</MenuItem>
              <MenuItem value={1}>P1</MenuItem>
              <MenuItem value={2}>P2</MenuItem>
              <MenuItem value={3}>P3</MenuItem>
            </TextField>
          </Box>
          <Typography variant="caption" color="text.secondary">
            发起后直接进入待办，调度器认领后按依赖关系自动推进（可并行）；全部节点完成后进入审核。
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>取消</Button>
        <Button
          variant="contained"
          disabled={busy || (!title.trim() && !selectedType) || missing || missingType}
          onClick={() => void start()}
        >
          发起
        </Button>
      </DialogActions>
    </Dialog>
  )
}
