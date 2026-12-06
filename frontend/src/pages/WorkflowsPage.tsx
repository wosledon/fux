import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  InputAdornment,
  Menu,
  MenuItem,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import AddIcon from '@mui/icons-material/Add'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import EditIcon from '@mui/icons-material/Edit'
import HistoryIcon from '@mui/icons-material/History'
import MoreHorizIcon from '@mui/icons-material/MoreHoriz'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import SearchIcon from '@mui/icons-material/Search'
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
import { EmptyState, PageHeader, StatusChip, useConfirm, useToast } from '../ui'
import { MONO_FONT } from '../theme'

type RunFilter = 'all' | 'running' | 'idle'

export default function WorkflowsPage() {
  const { wsId, role } = useOutletContext<WsCtx>()
  const nav = useNavigate()
  const toast = useToast()
  const confirm = useConfirm()
  const qc = useQueryClient()
  const isAdmin = role === 'owner' || role === 'admin'
  const [running, setRunning] = useState<Workflow | null>(null)
  const [duplicating, setDuplicating] = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<RunFilter>('all')
  const [menu, setMenu] = useState<{ wf: Workflow; anchorEl: HTMLElement } | null>(null)

  const {
    data: workflows = [],
    isLoading,
    isError,
    error,
  } = useQuery({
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

  const workflowTasks = useMemo(() => tasks.filter((task) => !!task.workflowId), [tasks])
  const recent = useMemo(
    () =>
      workflowTasks
        .slice()
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 7),
    [workflowTasks],
  )
  const stats = useMemo(() => {
    const active = workflowTasks.filter((task) =>
      ['ready', 'in_progress', 'review', 'blocked'].includes(task.status),
    ).length
    const done = workflowTasks.filter((task) => task.status === 'done').length
    return { total: workflows.length, active, done }
  }, [workflows.length, workflowTasks])

  const visible = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return workflows
      .filter((wf) => {
        const matchesText =
          !keyword ||
          wf.name.toLowerCase().includes(keyword) ||
          wf.description.toLowerCase().includes(keyword)
        if (!matchesText) return false
        const runs = workflowTasks.filter((task) => task.workflowId === wf.id)
        const hasRunning = runs.some((task) =>
          ['ready', 'in_progress', 'review', 'blocked'].includes(task.status),
        )
        return filter === 'all' || (filter === 'running' ? hasRunning : runs.length === 0)
      })
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }, [filter, search, workflowTasks, workflows])

  const duplicate = async (wf: Workflow) => {
    setDuplicating(wf.id)
    setMenu(null)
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
        height: '100%',
        overflowY: 'auto',
        px: { xs: 2, md: 3 },
        py: { xs: 2.5, md: 3 },
        maxWidth: 1560,
        width: '100%',
        mx: 'auto',
      }}
    >
      <PageHeader
        title="工作流"
        desc="把重复的协作方式固定成可执行流程。节点按依赖自动推进，产物留在各自项目的 git 分支上。"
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

      <Paper variant="outlined" sx={{ mb: 2.5, px: 2, py: 1.5 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }}>
          <Box sx={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>
            <Metric label="模板" value={stats.total} />
            <Metric label="进行中" value={stats.active} accent="primary.main" />
            <Metric label="已完成" value={stats.done} accent="success.main" />
          </Box>
          <Box sx={{ flexGrow: 1 }} />
          <TextField
            size="small"
            placeholder="搜索名称或说明"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            sx={{ width: { xs: '100%', sm: 240 } }}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon sx={{ fontSize: 17, color: 'text.secondary' }} />
                  </InputAdornment>
                ),
              },
            }}
          />
          <TextField
            select
            size="small"
            label="运行状态"
            value={filter}
            onChange={(event) => setFilter(event.target.value as RunFilter)}
            sx={{ width: { xs: '100%', sm: 136 } }}
          >
            <MenuItem value="all">全部模板</MenuItem>
            <MenuItem value="running">有运行</MenuItem>
            <MenuItem value="idle">未运行</MenuItem>
          </TextField>
        </Stack>
      </Paper>

      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', xl: 'minmax(0, 1fr) 320px' },
          gap: 2.5,
          alignItems: 'start',
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          {isError ? (
            <Alert severity="error">
              工作流加载失败：{(error as Error)?.message || '未知错误'}
            </Alert>
          ) : isLoading ? (
            <Paper variant="outlined" sx={{ p: 6, textAlign: 'center' }}>
              <Typography color="text.secondary">正在加载工作流…</Typography>
            </Paper>
          ) : workflows.length === 0 ? (
            <Paper variant="outlined">
              <EmptyState
                icon={<AccountTreeIcon />}
                title="还没有工作流"
                desc="先创建一个模板，把智能体、项目和依赖关系编排起来；之后每次使用只需填写少量变量。"
                action={
                  isAdmin ? (
                    <Button variant="contained" onClick={() => nav(`/ws/${wsId}/workflows/new`)}>
                      新建第一个工作流
                    </Button>
                  ) : undefined
                }
              />
            </Paper>
          ) : visible.length === 0 ? (
            <Paper variant="outlined" sx={{ p: 6, textAlign: 'center' }}>
              <Typography variant="subtitle2">没有匹配的工作流</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
                换个关键词，或清除运行状态筛选。
              </Typography>
              <Button
                size="small"
                sx={{ mt: 2 }}
                onClick={() => {
                  setSearch('')
                  setFilter('all')
                }}
              >
                清除筛选
              </Button>
            </Paper>
          ) : (
            <TableContainer component={Paper} variant="outlined">
              <Table size="small" sx={{ minWidth: 620 }}>
                <TableHead>
                  <TableRow>
                    <TableCell>工作流</TableCell>
                    <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                      流程结构
                    </TableCell>
                    <TableCell sx={{ display: { xs: 'none', sm: 'table-cell' } }}>运行</TableCell>
                    <TableCell sx={{ display: { xs: 'none', lg: 'table-cell' } }}>
                      最近更新
                    </TableCell>
                    <TableCell align="right">操作</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {visible.map((wf) => {
                    const stages = parseJson<WorkflowStage[]>(wf.stages, [])
                    const variables = parseJson<WorkflowVariable[]>(wf.variables, [])
                    const runs = workflowTasks.filter((task) => task.workflowId === wf.id)
                    const latest = runs
                      .slice()
                      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
                    return (
                      <TableRow key={wf.id} hover>
                        <TableCell sx={{ maxWidth: 360 }}>
                          <Stack spacing={0.5} sx={{ py: 0.5 }}>
                            <Stack direction="row" spacing={1} alignItems="center">
                              <Typography
                                component={isAdmin ? 'button' : 'span'}
                                onClick={() => isAdmin && nav(`/ws/${wsId}/workflows/${wf.id}`)}
                                sx={{
                                  p: 0,
                                  border: 0,
                                  bgcolor: 'transparent',
                                  color: 'text.primary',
                                  font: 'inherit',
                                  fontWeight: 700,
                                  textAlign: 'left',
                                  cursor: isAdmin ? 'pointer' : 'default',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {wf.name}
                              </Typography>
                              <Chip
                                size="small"
                                variant="outlined"
                                label={`${stages.length} 节点`}
                              />
                            </Stack>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              sx={{
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                overflow: 'hidden',
                                lineHeight: 1.6,
                              }}
                            >
                              {wf.description || '未填写说明'}
                            </Typography>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              sx={{ display: { xs: 'block', sm: 'none' } }}
                            >
                              {runs.length} 次运行
                              {variables.length ? ` · ${variables.length} 个变量` : ''}
                            </Typography>
                          </Stack>
                        </TableCell>
                        <TableCell sx={{ display: { xs: 'none', md: 'table-cell' }, width: 300 }}>
                          <Box sx={{ height: 76, width: 280 }}>
                            <WorkflowMiniGraph stages={stages} />
                          </Box>
                        </TableCell>
                        <TableCell sx={{ display: { xs: 'none', sm: 'table-cell' } }}>
                          <Typography variant="body2" fontWeight={600}>
                            {runs.length} 次
                          </Typography>
                          {latest && (
                            <Typography variant="caption" color="text.secondary">
                              {latest.stageDone ?? 0}/{latest.stageTotal ?? 0} 节点
                            </Typography>
                          )}
                        </TableCell>
                        <TableCell sx={{ display: { xs: 'none', lg: 'table-cell' } }}>
                          <Typography variant="caption" color="text.secondary">
                            {formatTime(wf.updatedAt)}
                          </Typography>
                        </TableCell>
                        <TableCell align="right">
                          <Stack direction="row" spacing={0.5} justifyContent="flex-end">
                            <Button
                              size="small"
                              variant="contained"
                              startIcon={<PlayArrowIcon />}
                              onClick={() => setRunning(wf)}
                            >
                              发起
                            </Button>
                            {isAdmin && (
                              <>
                                <Tooltip title="编辑">
                                  <IconButton
                                    size="small"
                                    onClick={() => nav(`/ws/${wsId}/workflows/${wf.id}`)}
                                  >
                                    <EditIcon sx={{ fontSize: 17 }} />
                                  </IconButton>
                                </Tooltip>
                                <Tooltip title="更多操作">
                                  <IconButton
                                    size="small"
                                    onClick={(event) =>
                                      setMenu({ wf, anchorEl: event.currentTarget })
                                    }
                                  >
                                    <MoreHorizIcon sx={{ fontSize: 18 }} />
                                  </IconButton>
                                </Tooltip>
                              </>
                            )}
                          </Stack>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Box>

        <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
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
            <HistoryIcon sx={{ fontSize: 17, color: 'text.secondary' }} />
            <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
              最近运行
            </Typography>
            <Typography sx={{ fontFamily: MONO_FONT, fontSize: 11, color: 'text.secondary' }}>
              {recent.length}
            </Typography>
          </Box>
          {recent.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ p: 2.5, lineHeight: 1.7 }}>
              发起第一个流程实例后，这里会显示节点进度和当前状态。
            </Typography>
          ) : (
            recent.map((task) => (
              <Box
                key={task.id}
                role="button"
                tabIndex={0}
                onClick={() => nav(`/ws/${wsId}/tasks/${task.id}`)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    nav(`/ws/${wsId}/tasks/${task.id}`)
                  }
                }}
                sx={{
                  px: 2,
                  py: 1.5,
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                  cursor: 'pointer',
                  '&:last-of-type': { borderBottom: 0 },
                  '&:hover': { bgcolor: 'action.hover' },
                  '&:focus-visible': {
                    outline: '2px solid',
                    outlineColor: 'primary.main',
                    outlineOffset: -2,
                  },
                }}
              >
                <Stack direction="row" spacing={1} alignItems="center">
                  <StatusChip status={task.status} />
                  <Box sx={{ flexGrow: 1 }} />
                  <Typography sx={{ fontFamily: MONO_FONT, fontSize: 10, color: 'text.secondary' }}>
                    {formatTime(task.updatedAt)}
                  </Typography>
                </Stack>
                <Typography variant="body2" fontWeight={600} noWrap sx={{ mt: 0.75 }}>
                  {task.title}
                </Typography>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.35 }}>
                  <Typography variant="caption" color="text.secondary" noWrap sx={{ flexGrow: 1 }}>
                    {task.workflowName || '工作流'}
                  </Typography>
                  <Typography sx={{ fontFamily: MONO_FONT, fontSize: 10, color: 'text.secondary' }}>
                    {task.stageDone ?? 0}/{task.stageTotal ?? 0}
                  </Typography>
                </Stack>
              </Box>
            ))
          )}
        </Paper>
      </Box>

      <Menu
        anchorEl={menu?.anchorEl}
        open={!!menu}
        onClose={() => setMenu(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <MenuItem
          onClick={() => {
            if (menu) nav(`/ws/${wsId}/workflows/${menu.wf.id}`)
            setMenu(null)
          }}
        >
          <EditIcon sx={{ fontSize: 17, mr: 1.25 }} />
          编辑工作流
        </MenuItem>
        <MenuItem disabled={!!duplicating} onClick={() => menu && void duplicate(menu.wf)}>
          <ContentCopyIcon sx={{ fontSize: 17, mr: 1.25 }} />
          {duplicating === menu?.wf.id ? '正在复制…' : '复制工作流'}
        </MenuItem>
        <Divider />
        <MenuItem
          sx={{ color: 'error.main' }}
          onClick={async () => {
            if (!menu) return
            const wf = menu.wf
            setMenu(null)
            if (
              !(await confirm({
                title: '删除工作流？',
                content: `「${wf.name}」删除后无法恢复，但不会影响已经发起的流程实例。`,
                danger: true,
                okText: '删除',
              }))
            ) {
              return
            }
            try {
              await del(`/workflows/${wf.id}`)
              await qc.invalidateQueries({ queryKey: ['workflows', wsId] })
              toast('工作流已删除', 'success')
            } catch (e: any) {
              toast(e.message, 'error')
            }
          }}
        >
          删除工作流
        </MenuItem>
      </Menu>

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

function Metric({ label, value, accent }: { label: string; value: number; accent?: string }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography sx={{ fontFamily: MONO_FONT, fontSize: 20, fontWeight: 700, color: accent }}>
        {value}
      </Typography>
    </Box>
  )
}

function formatTime(value: string) {
  return value.replace('T', ' ').slice(5, 16)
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

  const byKey = new Map(stages.map((stage) => [stage.key, stage]))
  const cache = new Map<string, number>()
  const depthOf = (key: string, seen = new Set<string>()): number => {
    const cached = cache.get(key)
    if (cached !== undefined) return cached
    const stage = byKey.get(key)
    if (!stage || seen.has(key)) return 0
    seen.add(key)
    const upstream = [...new Set([...stage.dependsOn, ...Object.values(stage.cases || {})])].filter(
      (dependency) => byKey.has(dependency),
    )
    const depth = upstream.length
      ? 1 + Math.max(...upstream.map((dependency) => depthOf(dependency, seen)))
      : 0
    cache.set(key, depth)
    return depth
  }

  const levels = new Map<number, WorkflowStage[]>()
  for (const stage of stages) {
    const depth = depthOf(stage.key)
    const list = levels.get(depth) || []
    list.push(stage)
    levels.set(depth, list)
  }

  const nodeW = 92
  const nodeH = 24
  const gapX = 22
  const gapY = 9
  const pad = 8
  const maxLevel = Math.max(...levels.keys())
  const maxRows = Math.max(...[...levels.values()].map((level) => level.length))
  const contentW = pad * 2 + (maxLevel + 1) * nodeW + maxLevel * gapX
  const contentH = pad * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * gapY
  const width = Math.max(280, contentW)
  const height = Math.max(76, contentH)
  const offsetX = (width - contentW) / 2
  const offsetY = (height - contentH) / 2

  const positions = new Map<string, { x: number; y: number }>()
  for (const [level, list] of levels) {
    const totalH = list.length * nodeH + Math.max(0, list.length - 1) * gapY
    list.forEach((stage, index) => {
      positions.set(stage.key, {
        x: offsetX + pad + level * (nodeW + gapX),
        y: offsetY + (contentH - pad * 2 - totalH) / 2 + pad + index * (nodeH + gapY),
      })
    })
  }

  const edges: { from: string; to: string }[] = []
  for (const stage of stages) {
    const upstream = [...new Set([...stage.dependsOn, ...Object.values(stage.cases || {})])]
    for (const from of upstream) {
      if (byKey.has(from)) edges.push({ from, to: stage.key })
    }
  }

  const truncate = (value: string) => (value.length > 7 ? `${value.slice(0, 7)}…` : value)

  return (
    <Box
      component="svg"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-label="工作流节点预览"
      sx={{ width: '100%', height: '100%', display: 'block' }}
    >
      {edges.map((edge, index) => {
        const from = positions.get(edge.from)
        const to = positions.get(edge.to)
        if (!from || !to) return null
        const x1 = from.x + nodeW
        const y1 = from.y + nodeH / 2
        const x2 = to.x
        const y2 = to.y + nodeH / 2
        const mid = (x1 + x2) / 2
        return (
          <path
            key={index}
            d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
            fill="none"
            stroke={theme.palette.text.disabled}
            strokeWidth="1"
          />
        )
      })}
      {stages.map((stage) => {
        const position = positions.get(stage.key)
        if (!position) return null
        const condition = stage.kind === 'condition'
        return (
          <g key={stage.key}>
            <title>{`${stage.name || stage.key} · ${stage.key}`}</title>
            <rect
              x={position.x}
              y={position.y}
              width={nodeW}
              height={nodeH}
              rx="2"
              fill={theme.palette.background.paper}
              stroke={condition ? theme.palette.secondary.main : theme.palette.divider}
              strokeDasharray={condition ? '4 3' : undefined}
            />
            <rect
              x={position.x}
              y={position.y}
              width="2"
              height={nodeH}
              fill={condition ? theme.palette.secondary.main : theme.palette.primary.main}
            />
            <text
              x={position.x + 8}
              y={position.y + nodeH / 2 + 3.2}
              fill={theme.palette.text.primary}
              fontFamily={theme.typography.fontFamily}
              fontSize="9.5"
              fontWeight="600"
            >
              {truncate(stage.name || stage.key)}
            </text>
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
  const stages = parseJson<WorkflowStage[]>(wf.stages, [])
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [projectId, setProjectId] = useState('')
  const [tags, setTags] = useState('')
  const [priority, setPriority] = useState(0)
  const [typeId, setTypeId] = useState('')
  const [typeValues, setTypeValues] = useState<Record<string, string>>({})
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(variables.map((variable) => [variable.key, variable.default || ''])),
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
    <Dialog open onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle>发起工作流</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ pt: 0.5 }}>
          <Paper variant="outlined" sx={{ px: 2, py: 1.5, bgcolor: 'background.default' }}>
            <Stack direction="row" spacing={1.5} alignItems="center">
              <AccountTreeIcon sx={{ color: 'primary.main' }} />
              <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                <Typography variant="subtitle2" noWrap>
                  {wf.name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {stages.length} 个节点 · {variables.length} 个发起变量
                </Typography>
              </Box>
              <Chip size="small" variant="outlined" label="发起后进入待办" />
            </Stack>
          </Paper>

          {err && <Alert severity="error">{err}</Alert>}

          <Box>
            <SectionTitle>任务信息</SectionTitle>
            <Stack spacing={2} sx={{ mt: 1.5 }}>
              <TextField
                select
                label="任务类型模板（可选）"
                value={typeId}
                onChange={(event) => selectType(event.target.value)}
                helperText="选择后应用默认项目、优先级、标签和类型变量；标题与内容留空时使用模板。"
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
                onChange={(event) => setTitle(event.target.value)}
                helperText="支持 {{变量名}}；留空时使用任务类型模板。"
              />
              <TextField
                label="任务内容（目标 / 约束 / 验收）"
                value={content}
                onChange={(event) => setContent(event.target.value)}
                multiline
                minRows={5}
                helperText="留空时使用任务类型内容模板。"
              />
            </Stack>
          </Box>

          {(typeVariables.length > 0 || variables.length > 0) && (
            <Box>
              <Divider sx={{ mb: 2 }} />
              <SectionTitle>发起变量</SectionTitle>
              <Stack spacing={2} sx={{ mt: 1.5 }}>
                {typeVariables.map((variable) => (
                  <TextField
                    key={variable.name}
                    select={(variable.options || []).length > 0}
                    label={`${variable.label || variable.name}${variable.required ? ' *' : ''}`}
                    value={typeValues[variable.name] || ''}
                    helperText={variable.description}
                    onChange={(event) =>
                      setTypeValues((current) => ({
                        ...current,
                        [variable.name]: event.target.value,
                      }))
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
                {variables.map((variable) => (
                  <TextField
                    key={variable.key}
                    select={(variable.options || []).length > 0}
                    label={`${variable.label}${variable.required ? ' *' : ''}`}
                    value={values[variable.key] || ''}
                    helperText={variable.description || `变量键：${variable.key}`}
                    onChange={(event) =>
                      setValues((current) => ({
                        ...current,
                        [variable.key]: event.target.value,
                      }))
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
              </Stack>
            </Box>
          )}

          <Box>
            <Divider sx={{ mb: 2 }} />
            <SectionTitle>执行上下文</SectionTitle>
            <Box
              sx={{
                mt: 1.5,
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 1fr) 150px' },
                gap: 2,
              }}
            >
              <TextField
                select
                label="主项目（可空）"
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                <MenuItem value="">由节点定义决定</MenuItem>
                {projects.map((project) => (
                  <MenuItem key={project.id} value={project.id}>
                    {project.name}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                select
                label="优先级"
                value={priority}
                onChange={(event) => setPriority(Number(event.target.value))}
              >
                <MenuItem value={0}>普通</MenuItem>
                <MenuItem value={1}>P1</MenuItem>
                <MenuItem value={2}>P2</MenuItem>
                <MenuItem value={3}>P3</MenuItem>
              </TextField>
              <TextField
                sx={{ gridColumn: { xs: 'auto', sm: '1 / -1' } }}
                label="标签（逗号分隔）"
                value={tags}
                onChange={(event) => setTags(event.target.value)}
              />
            </Box>
          </Box>

          <Typography variant="caption" color="text.secondary">
            发起后直接进入待办，调度器认领后按依赖关系自动推进；全部节点完成后进入审核。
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
          {busy ? '正在发起…' : '发起工作流'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <Typography variant="subtitle2" fontWeight={700}>
      {children}
    </Typography>
  )
}
