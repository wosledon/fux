import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Drawer,
  FormControlLabel,
  IconButton,
  List,
  ListItemButton,
  ListItemText,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import SaveOutlinedIcon from '@mui/icons-material/SaveOutlined'
import AddIcon from '@mui/icons-material/Add'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import CallSplitIcon from '@mui/icons-material/CallSplit'
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline'
import PsychologyIcon from '@mui/icons-material/Psychology'
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined'
import ViewWeekIcon from '@mui/icons-material/ViewWeek'
import {
  get,
  post,
  patch,
  parseJson,
  type Workflow,
  type WorkflowStage,
  type WorkflowVariable,
  type WorkflowStageKind,
  type WorkflowLane,
  type Agent,
  type Project,
} from '../api'
import type { WsCtx } from './WorkspaceLayout'
import { useConfirm, useToast } from '../ui'
import { MONO_FONT } from '../theme'
import WorkflowCanvasEditor from './WorkflowCanvasEditor'
import {
  LANE_LABEL_WIDTH,
  NODE_H,
  NODE_W,
  laneLayout,
  normalizeStages,
  reaches,
  stageSize,
} from './WorkflowCanvas'

const snap = (
  name: string,
  description: string,
  variables: WorkflowVariable[],
  stages: WorkflowStage[],
  lanes: WorkflowLane[],
) => JSON.stringify({ name, description, variables, stages: normalizeStages(stages), lanes })

export default function WorkflowEditorPage() {
  const { wsId, role } = useOutletContext<WsCtx>()
  const { wfId } = useParams()
  const isNew = !wfId
  const isAdmin = role === 'owner' || role === 'admin'
  const nav = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const confirm = useConfirm()
  const theme = useTheme()
  const desktopNodes = useMediaQuery(theme.breakpoints.up('lg'))
  const desktopInspector = useMediaQuery('(min-width:1280px)')

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [variables, setVariables] = useState<WorkflowVariable[]>([])
  const [lanes, setLanes] = useState<WorkflowLane[]>([])
  const [stages, setStages] = useState<WorkflowStage[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [initializedFor, setInitializedFor] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [nodesOpen, setNodesOpen] = useState(false)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const baselineRef = useRef('')

  const {
    data: workflow,
    isLoading: wfLoading,
    isError: wfError,
  } = useQuery({
    queryKey: ['workflow', wfId],
    queryFn: () => get<Workflow>(`/workflows/${wfId}`),
    enabled: !!wfId,
  })
  const { data: agents = [], isFetched: agentsFetched } = useQuery({
    queryKey: ['agents', wsId],
    queryFn: () => get<Agent[]>(`/workspaces/${wsId}/agents`),
  })
  const { data: projects = [] } = useQuery({
    queryKey: ['projects', wsId],
    queryFn: () => get<Project[]>(`/workspaces/${wsId}/projects`),
  })
  const { data: workflows = [] } = useQuery({
    queryKey: ['workflows', wsId],
    queryFn: () => get<Workflow[]>(`/workspaces/${wsId}/workflows`),
  })

  const editorKey = wfId ?? 'new'

  useEffect(() => {
    if (initializedFor === editorKey) return
    if (!isNew && !workflow) return
    if (isNew && !agentsFetched) return
    if (isNew && agents.length === 0) return
    const initName = isNew ? '' : workflow?.name || ''
    const initDesc = isNew ? '' : workflow?.description || ''
    const initVariables = isNew ? [] : parseJson<WorkflowVariable[]>(workflow?.variables, [])
    const parsedLanes = isNew
      ? [{ id: 'lane-1', name: '阶段 1' }]
      : parseJson<WorkflowLane[]>(workflow?.lanes, [])
    const initLanes: WorkflowLane[] = parsedLanes.length
      ? parsedLanes
      : [{ id: 'lane-1', name: '默认阶段' }]
    const rawStages: WorkflowStage[] = isNew
      ? agents.length > 0
        ? [
            {
              key: 'node-1',
              name: '节点 1',
              agentId: agents[0].id,
              dependsOn: [],
              maxRetries: 2,
              x: LANE_LABEL_WIDTH + 24,
              y: 96,
            },
          ]
        : []
      : normalizeStages(parseJson<WorkflowStage[]>(workflow?.stages, []))
    const initStages = rawStages.map((stage) => ({
      ...stage,
      laneId: stage.laneId || initLanes[0]?.id,
    }))
    setName(initName)
    setDescription(initDesc)
    setVariables(initVariables)
    setLanes(initLanes)
    setStages(initStages)
    setSelected(null)
    baselineRef.current = snap(initName, initDesc, initVariables, initStages, initLanes)
    setInitializedFor(editorKey)
  }, [initializedFor, editorKey, isNew, workflow, agents, agentsFetched])

  const laneTops = useMemo(
    () =>
      Object.fromEntries(laneLayout(lanes, stages).map((lane) => [lane.id, lane.top])) as Record<
        string,
        number
      >,
    [lanes, stages],
  )
  const laneTopsKey = JSON.stringify(laneTops)
  const previousLaneTopsRef = useRef<Record<string, number>>({})

  useEffect(() => {
    const current = JSON.parse(laneTopsKey) as Record<string, number>
    const previous = previousLaneTopsRef.current
    if (Object.keys(previous).length > 0) {
      setStages((currentStages) => {
        let changed = false
        const next = currentStages.map((stage) => {
          if (!stage.laneId) return stage
          const before = previous[stage.laneId]
          const after = current[stage.laneId]
          if (before == null || after == null || before === after) return stage
          changed = true
          return { ...stage, y: (stage.y ?? 0) + after - before }
        })
        return changed ? next : currentStages
      })
    }
    previousLaneTopsRef.current = current
  }, [laneTopsKey])

  const sel = stages.find((stage) => stage.key === selected) || null
  const dirty =
    initializedFor === editorKey &&
    snap(name, description, variables, stages, lanes) !== baselineRef.current

  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const issues = useMemo(() => {
    const next: string[] = []
    const laneIds = new Set<string>()
    const laneNames = new Set<string>()
    for (const lane of lanes) {
      if (!/^[a-z0-9-]{1,40}$/.test(lane.id))
        next.push(`泳道「${lane.name || lane.id}」的 id 不合法`)
      else if (laneIds.has(lane.id)) next.push(`泳道 id 重复：${lane.id}`)
      else laneIds.add(lane.id)
      if (!lane.name.trim()) next.push(`泳道「${lane.id}」缺少名称`)
      else if (laneNames.has(lane.name.trim())) next.push(`泳道名称重复：${lane.name}`)
      else laneNames.add(lane.name.trim())
    }
    const keyCount = new Map<string, number>()
    for (const stage of stages) keyCount.set(stage.key, (keyCount.get(stage.key) || 0) + 1)
    for (const stage of stages) {
      if (!/^[a-z0-9-]{1,40}$/.test(stage.key))
        next.push(`节点「${stage.name || stage.key}」的 key 不合法（小写字母/数字/连字符）`)
      else if ((keyCount.get(stage.key) || 0) > 1) next.push(`key 重复：${stage.key}`)
      if (stage.kind !== 'condition' && stage.kind !== 'workflow' && !stage.agentId)
        next.push(`节点「${stage.name || stage.key}」未绑定智能体`)
      if (stage.kind === 'workflow') {
        if (!stage.workflowId) next.push(`子工作流节点「${stage.name || stage.key}」尚未选择工作流`)
        else if (stage.workflowId === wfId)
          next.push(`节点「${stage.name || stage.key}」不能嵌入自身`)
        else if (!workflows.some((workflow) => workflow.id === stage.workflowId))
          next.push(`节点「${stage.name || stage.key}」引用的子工作流不存在`)
      }
      if (stage.laneId && !laneIds.has(stage.laneId))
        next.push(`节点「${stage.name || stage.key}」归属了不存在的泳道`)
      if (stage.kind === 'condition' && !stage.condition?.left.trim())
        next.push(`逻辑节点「${stage.name || stage.key}」未配置左侧变量`)
      if (
        stage.kind === 'condition' &&
        stage.condition?.op !== 'exists' &&
        !stage.condition?.right?.trim()
      )
        next.push(`逻辑节点「${stage.name || stage.key}」未配置比较值`)
      if (
        stage.maxRetries != null &&
        (!Number.isInteger(stage.maxRetries) || stage.maxRetries < 0 || stage.maxRetries > 5)
      ) {
        next.push(`节点「${stage.name || stage.key}」重试次数必须在 0-5 之间`)
      }
      for (const dependency of stage.dependsOn) {
        if (!stages.some((candidate) => candidate.key === dependency))
          next.push(`节点「${stage.name || stage.key}」依赖了不存在的节点 ${dependency}`)
      }
      for (const target of Object.values(stage.cases || {})) {
        if (!stages.some((candidate) => candidate.key === target))
          next.push(`逻辑节点「${stage.name || stage.key}」连接了不存在的节点 ${target}`)
        else if (reaches(stages, stage.key, target))
          next.push(`逻辑节点「${stage.name || stage.key}」的分支形成了循环依赖`)
      }
    }
    const variableKeys = new Set<string>()
    for (const variable of variables) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(variable.key))
        next.push(`变量「${variable.label || variable.key}」的 key 不合法`)
      else if (variableKeys.has(variable.key)) next.push(`变量 key 重复：${variable.key}`)
      else variableKeys.add(variable.key)
      if (!variable.label.trim()) next.push(`变量「${variable.key}」缺少显示名称`)
      if (
        variable.default &&
        variable.options?.length &&
        !variable.options.includes(variable.default)
      )
        next.push(`变量「${variable.label || variable.key}」的默认值不在选项中`)
    }
    if (stages.length === 0) next.push('工作流至少需要一个节点')
    return next
  }, [lanes, stages, variables, workflows, wfId])

  const update = (key: string, patchStage: Partial<WorkflowStage>) => {
    setStages((current) =>
      current.map((stage) => (stage.key === key ? { ...stage, ...patchStage } : stage)),
    )
    if (patchStage.key) setSelected(patchStage.key)
  }

  const changeLanes = (next: WorkflowLane[]) => {
    const nextIds = new Set(next.map((lane) => lane.id))
    setStages((current) =>
      current.map((stage) =>
        stage.laneId && !nextIds.has(stage.laneId) ? { ...stage, laneId: undefined } : stage,
      ),
    )
    setLanes(next)
  }

  const removeNode = (key: string) => {
    setStages((current) =>
      current
        .filter((stage) => stage.key !== key)
        .map((stage) => ({
          ...stage,
          dependsOn: stage.dependsOn.filter((dependency) => dependency !== key),
          cases: stage.cases
            ? Object.fromEntries(Object.entries(stage.cases).filter(([, target]) => target !== key))
            : undefined,
        })),
    )
    setSelected(null)
    setInspectorOpen(false)
  }

  const selectNode = (key: string | null) => {
    setSelected(key)
    if (key) {
      setNodesOpen(false)
      if (!desktopInspector) setInspectorOpen(true)
    } else {
      setInspectorOpen(false)
    }
  }

  const addNode = (kind: WorkflowStageKind, sourceKey?: string, branch?: 'true' | 'false') => {
    const key = nextNodeKey(stages)
    const source = sourceKey ? stages.find((stage) => stage.key === sourceKey) : undefined
    const laneId = source?.laneId || lanes[0]?.id
    const lane = laneLayout(lanes, stages).find((candidate) => candidate.id === laneId)
    const sourcePos = source ? { x: source.x ?? 48, y: source.y ?? 48 } : null
    const sourceSize = source ? stageSize(source) : { width: NODE_W, height: NODE_H }
    let position = sourcePos
      ? { x: sourcePos.x + sourceSize.width + 96, y: sourcePos.y }
      : { x: LANE_LABEL_WIDTH + 24, y: (lane?.top ?? 48) + 48 }
    for (let attempt = 0; attempt <= stages.length; attempt++) {
      const collision = stages.some((stage) => {
        const current = { x: stage.x ?? 48, y: stage.y ?? 48 }
        const size = stageSize(stage)
        return (
          position.x < current.x + size.width + 24 &&
          position.x + sourceSize.width + 24 > current.x &&
          position.y < current.y + size.height + 24 &&
          position.y + sourceSize.height + 24 > current.y
        )
      })
      if (!collision) break
      position = { x: position.x, y: position.y + sourceSize.height + 32 }
    }

    const node: WorkflowStage =
      kind === 'condition'
        ? {
            key,
            name: `逻辑判断 ${stages.length + 1}`,
            kind: 'condition',
            laneId,
            agentId: '',
            dependsOn: source && !branch ? [source.key] : [],
            condition: { left: '', op: 'eq' },
            cases: {},
            ...position,
          }
        : kind === 'workflow'
          ? {
              key,
              name: `子工作流 ${stages.length + 1}`,
              kind: 'workflow',
              laneId,
              workflowId: workflows.find((candidate) => candidate.id !== wfId)?.id || '',
              expanded: false,
              agentId: '',
              dependsOn: source && !branch ? [source.key] : [],
              ...position,
            }
          : {
              key,
              name: `节点 ${stages.length + 1}`,
              laneId,
              agentId: agents[0]?.id || '',
              dependsOn: source && !branch ? [source.key] : [],
              maxRetries: 2,
              ...position,
            }

    let next = [...stages, node]
    if (source && branch) {
      next = next.map((stage) =>
        stage.key === source.key
          ? { ...stage, cases: { ...(stage.cases || {}), [branch]: key } }
          : stage,
      )
    }
    setStages(next)
    selectNode(key)
    setNodesOpen(false)
  }

  const goBack = async () => {
    if (dirty) {
      const ok = await confirm({
        title: '放弃未保存的修改？',
        content: '当前工作流的修改尚未保存。',
        danger: true,
        okText: '放弃',
      })
      if (!ok) return
    }
    nav(`/ws/${wsId}/workflows`)
  }

  const save = async () => {
    if (issues.length > 0) return
    setBusy(true)
    setErr('')
    try {
      const body = {
        name: name.trim(),
        description,
        variables,
        stages: normalizeStages(stages),
        lanes,
      }
      if (isNew) await post(`/workspaces/${wsId}/workflows`, body)
      else await patch(`/workflows/${wfId}`, body)
      await qc.invalidateQueries({ queryKey: ['workflows', wsId] })
      if (wfId) await qc.invalidateQueries({ queryKey: ['workflow', wfId] })
      toast('工作流已保存', 'success')
      nav(`/ws/${wsId}/workflows`)
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (!isAdmin) {
    return (
      <Box sx={{ p: 3.5 }}>
        <Alert
          severity="warning"
          action={<Button onClick={() => nav(`/ws/${wsId}/workflows`)}>返回工作流</Button>}
        >
          只有工作区管理员可以编辑工作流。
        </Alert>
      </Box>
    )
  }

  if (!isNew && wfLoading) {
    return (
      <Box sx={{ height: '100%', display: 'grid', placeItems: 'center' }}>
        <CircularProgress size={28} />
      </Box>
    )
  }

  if (!isNew && wfError) {
    return (
      <Box sx={{ p: 3.5 }}>
        <Alert
          severity="error"
          action={<Button onClick={() => nav(`/ws/${wsId}/workflows`)}>返回工作流</Button>}
        >
          工作流加载失败，请返回后重试。
        </Alert>
      </Box>
    )
  }

  if (isNew && agentsFetched && agents.length === 0) {
    return (
      <Box sx={{ p: 3.5 }}>
        <Alert
          severity="warning"
          action={<Button onClick={() => nav(`/ws/${wsId}/agents`)}>去创建智能体</Button>}
        >
          工作流节点必须绑定智能体，请先在工作区创建至少一个智能体。
        </Alert>
      </Box>
    )
  }

  const nodeList = (
    <NodeList
      stages={stages}
      lanes={lanes}
      agents={agents}
      projects={projects}
      workflows={workflows}
      selected={selected}
      onSelect={selectNode}
      onAddNode={addNode}
    />
  )
  const inspector = sel ? (
    <NodeInspector
      stage={sel}
      stages={stages}
      lanes={lanes}
      agents={agents}
      projects={projects}
      workflows={workflows}
      currentWorkflowId={wfId}
      onChange={update}
      onRemove={removeNode}
    />
  ) : (
    <WorkflowOverview
      name={name}
      description={description}
      variables={variables}
      stages={stages}
      lanes={lanes}
      onDescriptionChange={setDescription}
      onOpenSettings={() => setSettingsOpen(true)}
      onSelect={selectNode}
    />
  )

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <Box
        sx={{
          px: { xs: 1.5, md: 2.5 },
          py: 1.25,
          bgcolor: 'background.paper',
          borderBottom: '1px solid',
          borderColor: 'divider',
          display: 'flex',
          alignItems: 'center',
          gap: 1.25,
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <Tooltip title="返回工作流">
          <IconButton size="small" onClick={() => void goBack()}>
            <ArrowBackIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Box sx={{ minWidth: { xs: '100%', sm: 220 }, flexGrow: 1 }}>
          <Typography variant="caption" color="text.secondary" display="block">
            {isNew ? '新建工作流' : '编辑工作流'}
          </Typography>
          <TextField
            size="small"
            label="名称"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            variant="standard"
            sx={{ width: '100%' }}
          />
        </Box>
        <Chip size="small" variant="outlined" label={`${stages.length} 节点`} />
        <Chip size="small" variant="outlined" label={`${lanes.length} 泳道`} />
        {variables.length > 0 && (
          <Chip size="small" variant="outlined" label={`${variables.length} 变量`} />
        )}
        {dirty && <Chip size="small" color="warning" label="未保存" />}
        <Button
          size="small"
          startIcon={<AccountTreeIcon />}
          onClick={() => setNodesOpen(true)}
          sx={{ display: { xs: 'inline-flex', lg: 'none' } }}
        >
          节点
        </Button>
        <Button
          size="small"
          startIcon={<SettingsOutlinedIcon />}
          onClick={() => setSettingsOpen(true)}
        >
          流程设置
        </Button>
        <Button
          variant="contained"
          startIcon={<SaveOutlinedIcon />}
          onClick={() => void save()}
          disabled={busy || !name.trim() || issues.length > 0}
        >
          {busy ? '保存中…' : '保存'}
        </Button>
      </Box>

      {err && (
        <Alert severity="error" sx={{ borderRadius: 0 }}>
          {err}
        </Alert>
      )}
      {issues.length > 0 && (
        <Alert severity="warning" sx={{ borderRadius: 0 }}>
          {issues.slice(0, 3).join('；')}
          {issues.length > 3 ? `；另有 ${issues.length - 3} 项问题` : ''}
        </Alert>
      )}

      <Box
        sx={{
          flexGrow: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: {
            xs: 'minmax(0, 1fr)',
            lg: '220px minmax(0, 1fr)',
          },
          '@media (min-width:1280px)': {
            gridTemplateColumns: '240px minmax(0, 1fr) 340px',
          },
        }}
      >
        {desktopNodes && (
          <Box sx={{ minHeight: 0, borderRight: '1px solid', borderColor: 'divider' }}>
            {nodeList}
          </Box>
        )}
        <Box sx={{ minWidth: 0, minHeight: 0 }}>
          <WorkflowCanvasEditor
            key={editorKey}
            stages={stages}
            lanes={lanes}
            workflows={workflows}
            agents={agents}
            projects={projects}
            selected={selected}
            onChange={setStages}
            onSelect={selectNode}
            onAddNode={addNode}
          />
        </Box>
        {desktopInspector && (
          <Box
            sx={{
              minHeight: 0,
              borderLeft: '1px solid',
              borderColor: 'divider',
              bgcolor: 'background.paper',
              overflowY: 'auto',
            }}
          >
            {inspector}
          </Box>
        )}
      </Box>

      <Drawer
        anchor="left"
        open={nodesOpen && !desktopNodes}
        onClose={() => setNodesOpen(false)}
        slotProps={{ paper: { sx: { width: 300, maxWidth: '88vw' } } }}
      >
        {nodeList}
      </Drawer>

      <Drawer
        anchor="right"
        open={inspectorOpen && !desktopInspector}
        onClose={() => setInspectorOpen(false)}
        slotProps={{ paper: { sx: { width: 380, maxWidth: '92vw' } } }}
      >
        <Box sx={{ height: '100%', overflowY: 'auto', bgcolor: 'background.paper' }}>
          {inspector}
        </Box>
      </Drawer>

      <Dialog open={settingsOpen} onClose={() => setSettingsOpen(false)} fullWidth maxWidth="md">
        <DialogTitle>流程设置</DialogTitle>
        <DialogContent>
          <Stack spacing={2.5} sx={{ pt: 1 }}>
            <TextField
              label="流程说明"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              multiline
              minRows={3}
              helperText="说明这个流程适合解决什么问题，以及产物如何交接。"
            />
            <Divider />
            <Box>
              <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 1.5 }}>
                阶段泳道
              </Typography>
              <LaneEditor lanes={lanes} onChange={changeLanes} />
            </Box>
            <Divider />
            <Box>
              <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 1.5 }}>
                发起变量
              </Typography>
              <VariableEditor variables={variables} onChange={setVariables} />
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button variant="contained" onClick={() => setSettingsOpen(false)}>
            完成
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}

function NodeList({
  stages,
  lanes,
  agents,
  projects,
  workflows,
  selected,
  onSelect,
  onAddNode,
}: {
  stages: WorkflowStage[]
  lanes: WorkflowLane[]
  agents: Agent[]
  projects: Project[]
  workflows: Workflow[]
  selected: string | null
  onSelect: (key: string | null) => void
  onAddNode: (kind: WorkflowStageKind, sourceKey?: string, branch?: 'true' | 'false') => void
}) {
  const groups = lanes.length ? lanes : [{ id: '', name: '未分组' }]
  const unassigned = stages.filter((stage) => !stage.laneId)
  return (
    <Box
      sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: 'background.paper' }}
    >
      <Box sx={{ px: 2, py: 1.5, borderBottom: '1px solid', borderColor: 'divider' }}>
        <Stack direction="row" spacing={1} alignItems="center">
          <AccountTreeIcon sx={{ fontSize: 17, color: 'text.secondary' }} />
          <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
            节点
          </Typography>
          <Typography sx={{ fontFamily: MONO_FONT, fontSize: 11, color: 'text.secondary' }}>
            {stages.length}
          </Typography>
        </Stack>
        <Stack direction="row" spacing={0.75} sx={{ mt: 1.25, flexWrap: 'wrap' }}>
          <Button
            size="small"
            startIcon={<PsychologyIcon />}
            disabled={agents.length === 0}
            onClick={() => onAddNode('agent')}
          >
            智能体
          </Button>
          <Button size="small" startIcon={<CallSplitIcon />} onClick={() => onAddNode('condition')}>
            逻辑
          </Button>
          <Button
            size="small"
            startIcon={<AccountTreeIcon />}
            disabled={workflows.length === 0}
            onClick={() => onAddNode('workflow')}
          >
            子流程
          </Button>
        </Stack>
      </Box>
      <List dense sx={{ flexGrow: 1, overflowY: 'auto', py: 1 }}>
        {groups.map((lane) => {
          const laneStages = stages.filter((stage) => stage.laneId === lane.id)
          return (
            <Box key={lane.id || 'unassigned'}>
              <Stack direction="row" spacing={0.75} alignItems="center" sx={{ px: 2, py: 0.75 }}>
                <ViewWeekIcon sx={{ fontSize: 14, color: 'text.secondary' }} />
                <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }} noWrap>
                  {lane.name}
                </Typography>
                <Typography sx={{ fontFamily: MONO_FONT, fontSize: 10, color: 'text.secondary' }}>
                  {laneStages.length}
                </Typography>
              </Stack>
              {laneStages.map((stage) => {
                const index = stages.indexOf(stage)
                const condition = stage.kind === 'condition'
                const subworkflow = stage.kind === 'workflow'
                const agentName =
                  agents.find((agent) => agent.id === stage.agentId)?.name || '未绑定'
                const projectName =
                  projects.find((project) => project.id === stage.projectId)?.name || '继承主项目'
                const workflowName =
                  workflows.find((workflow) => workflow.id === stage.workflowId)?.name || '未选择'
                return (
                  <ListItemButton
                    key={stage.key}
                    selected={selected === stage.key}
                    onClick={() => onSelect(stage.key)}
                    sx={{ alignItems: 'flex-start', py: 1.25 }}
                  >
                    <Box
                      sx={{
                        width: 26,
                        height: 26,
                        mr: 1.25,
                        mt: 0.15,
                        border: '1px solid',
                        borderColor: condition
                          ? 'secondary.main'
                          : subworkflow
                            ? 'info.main'
                            : 'primary.main',
                        color: condition
                          ? 'secondary.main'
                          : subworkflow
                            ? 'info.main'
                            : 'primary.main',
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0,
                        fontFamily: MONO_FONT,
                        fontSize: 10,
                        fontWeight: 700,
                      }}
                    >
                      {String(index + 1).padStart(2, '0')}
                    </Box>
                    <ListItemText
                      primary={stage.name || stage.key}
                      primaryTypographyProps={{ noWrap: true, fontSize: 13, fontWeight: 600 }}
                      secondary={
                        <Box component="span" sx={{ display: 'block', mt: 0.35 }}>
                          <Typography
                            component="span"
                            variant="caption"
                            color="text.secondary"
                            noWrap
                            display="block"
                            sx={{ fontFamily: MONO_FONT }}
                          >
                            {stage.key}
                          </Typography>
                          <Typography
                            component="span"
                            variant="caption"
                            color="text.secondary"
                            noWrap
                            display="block"
                          >
                            {condition
                              ? '逻辑判断'
                              : subworkflow
                                ? `子流程 · ${workflowName}`
                                : `${agentName} · ${projectName}`}
                          </Typography>
                        </Box>
                      }
                    />
                  </ListItemButton>
                )
              })}
            </Box>
          )
        })}
        {unassigned.length > 0 && (
          <Box>
            <Typography variant="caption" color="warning.main" sx={{ px: 2, py: 0.75 }}>
              未分组节点
            </Typography>
            {unassigned.map((stage) => (
              <ListItemButton key={stage.key} onClick={() => onSelect(stage.key)}>
                <ListItemText primary={stage.name || stage.key} />
              </ListItemButton>
            ))}
          </Box>
        )}
        {stages.length === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 3 }}>
            还没有节点。从上方添加智能体、逻辑或子流程节点。
          </Typography>
        )}
      </List>
      <Box sx={{ px: 2, py: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
        <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.65 }}>
          泳道只负责阶段划分，依赖满足的节点仍会自动并行执行。
        </Typography>
      </Box>
    </Box>
  )
}

function NodeInspector({
  stage,
  stages,
  lanes,
  agents,
  projects,
  workflows,
  currentWorkflowId,
  onChange,
  onRemove,
}: {
  stage: WorkflowStage
  stages: WorkflowStage[]
  lanes: WorkflowLane[]
  agents: Agent[]
  projects: Project[]
  workflows: Workflow[]
  currentWorkflowId?: string
  onChange: (key: string, patch: Partial<WorkflowStage>) => void
  onRemove: (key: string) => void
}) {
  const confirm = useConfirm()
  const condition = stage.kind === 'condition'
  const subworkflow = stage.kind === 'workflow'
  const childWorkflow = workflows.find((workflow) => workflow.id === stage.workflowId)
  const childStages = parseJson<WorkflowStage[]>(childWorkflow?.stages, [])
  const childLanes = parseJson<WorkflowLane[]>(childWorkflow?.lanes, [])
  const upstreamOptions = stages.filter(
    (candidate) =>
      candidate.key !== stage.key &&
      !stage.dependsOn.includes(candidate.key) &&
      !reaches(stages, candidate.key, stage.key),
  )
  const branchOptions = stages.filter(
    (candidate) => candidate.key !== stage.key && !reaches(stages, stage.key, candidate.key),
  )
  const stageName = (key: string) => stages.find((candidate) => candidate.key === key)?.name || key

  return (
    <Stack spacing={2} sx={{ p: 2.5 }}>
      <Box>
        <Stack direction="row" spacing={1} alignItems="center">
          <Typography variant="subtitle1" fontWeight={700} sx={{ flexGrow: 1 }}>
            节点属性
          </Typography>
          <Chip
            size="small"
            color={condition ? 'secondary' : subworkflow ? 'info' : 'primary'}
            variant="outlined"
            label={condition ? '逻辑判断' : subworkflow ? '子工作流' : '智能体执行'}
          />
        </Stack>
        <Typography variant="caption" color="text.secondary">
          修改会立即反映在画布上，保存后对新的流程实例生效。
        </Typography>
      </Box>

      <TextField
        size="small"
        label="节点 key"
        value={stage.key}
        onChange={(event) => {
          const oldKey = stage.key
          const newKey = event.target.value
          if (newKey === oldKey || stages.some((candidate) => candidate.key === newKey)) return
          onChange(oldKey, { key: newKey })
          stages.forEach((candidate) => {
            if (candidate.dependsOn.includes(oldKey)) {
              onChange(candidate.key, {
                dependsOn: candidate.dependsOn.map((dependency) =>
                  dependency === oldKey ? newKey : dependency,
                ),
              })
            }
            const caseTargets = Object.values(candidate.cases || {})
            if (caseTargets.includes(oldKey)) {
              onChange(candidate.key, {
                cases: Object.fromEntries(
                  Object.entries(candidate.cases || {}).map(([branch, target]) => [
                    branch,
                    target === oldKey ? newKey : target,
                  ]),
                ),
              })
            }
          })
        }}
        helperText="小写字母 / 数字 / 连字符"
        error={!/^[a-z0-9-]{1,40}$/.test(stage.key)}
      />
      <TextField
        size="small"
        label="显示名称"
        value={stage.name}
        onChange={(event) => onChange(stage.key, { name: event.target.value })}
      />
      <TextField
        size="small"
        select
        label="所属泳道"
        value={stage.laneId || ''}
        onChange={(event) => onChange(stage.key, { laneId: event.target.value || undefined })}
      >
        <MenuItem value="">未分组</MenuItem>
        {lanes.map((lane) => (
          <MenuItem key={lane.id} value={lane.id}>
            {lane.name}
          </MenuItem>
        ))}
      </TextField>

      {condition ? (
        <>
          <Divider />
          <TextField
            size="small"
            label="左侧变量 key"
            value={stage.condition?.left || ''}
            onChange={(event) =>
              onChange(stage.key, {
                condition: {
                  ...(stage.condition || { left: '', op: 'exists' }),
                  left: event.target.value,
                },
              })
            }
          />
          <TextField
            size="small"
            select
            label="判断运算符"
            value={stage.condition?.op || 'exists'}
            onChange={(event) =>
              onChange(stage.key, {
                condition: {
                  ...(stage.condition || { left: '', op: 'exists' }),
                  op: event.target.value as 'eq' | 'neq' | 'contains' | 'exists',
                },
              })
            }
          >
            <MenuItem value="eq">等于（=）</MenuItem>
            <MenuItem value="neq">不等于（≠）</MenuItem>
            <MenuItem value="contains">包含</MenuItem>
            <MenuItem value="exists">变量存在</MenuItem>
          </TextField>
          {stage.condition?.op !== 'exists' && (
            <TextField
              size="small"
              label="比较值"
              value={stage.condition?.right || ''}
              onChange={(event) =>
                onChange(stage.key, {
                  condition: {
                    ...(stage.condition || { left: '', op: 'eq' }),
                    right: event.target.value,
                  },
                })
              }
            />
          )}
          <Box>
            <Typography variant="caption" color="text.secondary" sx={{ mb: 1, display: 'block' }}>
              分支出口
            </Typography>
            <Stack spacing={1.5}>
              {(['true', 'false'] as const).map((branch) => (
                <TextField
                  key={branch}
                  size="small"
                  select
                  label={`${branch.toUpperCase()} 分支 →`}
                  value={stage.cases?.[branch] || ''}
                  onChange={(event) => {
                    const cases = { ...(stage.cases || {}) }
                    if (event.target.value) cases[branch] = event.target.value
                    else delete cases[branch]
                    onChange(stage.key, { cases })
                  }}
                >
                  <MenuItem value="">未连接</MenuItem>
                  {branchOptions.map((candidate) => (
                    <MenuItem key={candidate.key} value={candidate.key}>
                      {candidate.name || candidate.key}
                    </MenuItem>
                  ))}
                </TextField>
              ))}
            </Stack>
          </Box>
        </>
      ) : subworkflow ? (
        <>
          <Divider />
          <TextField
            size="small"
            select
            label="子工作流"
            value={stage.workflowId || ''}
            onChange={(event) =>
              onChange(stage.key, { workflowId: event.target.value || undefined })
            }
          >
            <MenuItem value="">请选择工作流</MenuItem>
            {workflows
              .filter((workflow) => workflow.id !== currentWorkflowId)
              .map((workflow) => (
                <MenuItem key={workflow.id} value={workflow.id}>
                  {workflow.name}
                </MenuItem>
              ))}
          </TextField>
          <FormControlLabel
            control={
              <Checkbox
                size="small"
                checked={!!stage.expanded}
                onChange={(event) => onChange(stage.key, { expanded: event.target.checked })}
              />
            }
            label="在画布中展开预览"
          />
          {childWorkflow && (
            <Paper variant="outlined" sx={{ p: 1.5, bgcolor: 'background.default' }}>
              <Stack spacing={0.75}>
                <Typography variant="body2" fontWeight={700} noWrap>
                  {childWorkflow.name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {childStages.length} 个节点 · {childLanes.length} 个泳道
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.6 }}>
                  发起时同名变量会自动传递；子流程内部节点并行执行，全部完成后父节点才继续。
                </Typography>
              </Stack>
            </Paper>
          )}
        </>
      ) : (
        <>
          <Divider />
          <TextField
            size="small"
            select
            label="执行智能体"
            value={stage.agentId}
            onChange={(event) => onChange(stage.key, { agentId: event.target.value })}
          >
            {agents.map((agent) => (
              <MenuItem key={agent.id} value={agent.id}>
                {agent.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size="small"
            select
            label="执行项目"
            value={stage.projectId || ''}
            onChange={(event) =>
              onChange(stage.key, { projectId: event.target.value || undefined })
            }
          >
            <MenuItem value="">继承任务主项目</MenuItem>
            {projects.map((project) => (
              <MenuItem key={project.id} value={project.id}>
                {project.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size="small"
            label="跳过条件"
            value={stage.when || ''}
            onChange={(event) => onChange(stage.key, { when: event.target.value || undefined })}
            helperText="tag:x / path:x / var:k=v"
          />
          <TextField
            size="small"
            type="number"
            label="中断重试上限（0-5）"
            value={stage.maxRetries ?? 2}
            slotProps={{ htmlInput: { min: 0, max: 5, step: 1 } }}
            onChange={(event) =>
              onChange(stage.key, {
                maxRetries: event.target.value === '' ? undefined : Number(event.target.value),
              })
            }
          />
          <TextField
            size="small"
            label="追加提示词"
            value={stage.promptAppend || ''}
            multiline
            minRows={4}
            onChange={(event) =>
              onChange(stage.key, { promptAppend: event.target.value || undefined })
            }
            helperText="支持 {{变量名}}，会追加到智能体的基础提示词之后。"
          />
        </>
      )}

      <Divider />
      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ mb: 1, display: 'block' }}>
          普通上游依赖
        </Typography>
        <Stack spacing={1.25}>
          {stage.dependsOn.length === 0 &&
            !stages.some(
              (source) =>
                source.kind === 'condition' &&
                Object.values(source.cases || {}).includes(stage.key),
            ) && (
              <Typography variant="caption" color="text.secondary">
                入口节点（无依赖）
              </Typography>
            )}
          {stage.dependsOn.map((dependency) => (
            <Chip
              key={dependency}
              size="small"
              label={stageName(dependency)}
              onDelete={() =>
                onChange(stage.key, {
                  dependsOn: stage.dependsOn.filter((candidate) => candidate !== dependency),
                })
              }
            />
          ))}
          <TextField
            size="small"
            select
            label="添加依赖"
            value=""
            onChange={(event) => {
              const value = event.target.value
              if (value) onChange(stage.key, { dependsOn: [...stage.dependsOn, value] })
            }}
          >
            <MenuItem value="">选择上游节点…</MenuItem>
            {upstreamOptions.map((candidate) => (
              <MenuItem key={candidate.key} value={candidate.key}>
                {candidate.name || candidate.key}
              </MenuItem>
            ))}
          </TextField>
        </Stack>
      </Box>

      <Divider />
      <Button
        size="small"
        color="error"
        startIcon={<DeleteOutlineIcon />}
        disabled={stages.length <= 1}
        onClick={async () => {
          if (
            await confirm({
              title: '删除节点？',
              content: `「${stage.name || stage.key}」及其连线会被移除。`,
              danger: true,
              okText: '删除',
            })
          ) {
            onRemove(stage.key)
          }
        }}
      >
        删除节点
      </Button>
    </Stack>
  )
}

function WorkflowOverview({
  name,
  description,
  variables,
  stages,
  lanes,
  onDescriptionChange,
  onOpenSettings,
  onSelect,
}: {
  name: string
  description: string
  variables: WorkflowVariable[]
  stages: WorkflowStage[]
  lanes: WorkflowLane[]
  onDescriptionChange: (value: string) => void
  onOpenSettings: () => void
  onSelect: (key: string | null) => void
}) {
  const conditionCount = stages.filter((stage) => stage.kind === 'condition').length
  const subworkflowCount = stages.filter((stage) => stage.kind === 'workflow').length
  return (
    <Stack spacing={2.5} sx={{ p: 2.5 }}>
      <Box>
        <Typography variant="subtitle1" fontWeight={700}>
          流程概览
        </Typography>
        <Typography variant="caption" color="text.secondary">
          选择画布或左侧列表中的节点，配置它的执行方式。
        </Typography>
      </Box>

      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          border: '1px solid',
          borderColor: 'divider',
        }}
      >
        <OverviewMetric label="节点" value={stages.length} />
        <OverviewMetric label="泳道" value={lanes.length} />
        <OverviewMetric label="子流程" value={subworkflowCount} />
        <OverviewMetric label="逻辑" value={conditionCount} />
      </Box>

      <TextField
        size="small"
        label="流程说明"
        value={description}
        onChange={(event) => onDescriptionChange(event.target.value)}
        multiline
        minRows={4}
        helperText="说明适用场景和产物交接方式。"
      />

      <Box>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
          <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
            阶段泳道
          </Typography>
          <Button size="small" startIcon={<SettingsOutlinedIcon />} onClick={onOpenSettings}>
            管理
          </Button>
        </Stack>
        <Stack spacing={0.75}>
          {lanes.map((lane, index) => (
            <Box
              key={lane.id}
              sx={{ px: 1.25, py: 1, border: '1px solid', borderColor: 'divider' }}
            >
              <Stack direction="row" spacing={1} alignItems="center">
                <Typography sx={{ fontFamily: MONO_FONT, fontSize: 10, color: 'text.secondary' }}>
                  {String(index + 1).padStart(2, '0')}
                </Typography>
                <Typography variant="body2" fontWeight={600} sx={{ flexGrow: 1 }} noWrap>
                  {lane.name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {stages.filter((stage) => stage.laneId === lane.id).length} 节点
                </Typography>
              </Stack>
            </Box>
          ))}
        </Stack>
      </Box>

      <Box>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
          <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
            发起变量
          </Typography>
          <Button size="small" startIcon={<SettingsOutlinedIcon />} onClick={onOpenSettings}>
            管理
          </Button>
        </Stack>
        {variables.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            还没有发起变量。添加后可在标题、内容、标签或节点提示词中通过 {'{{变量名}}'} 引用。
          </Typography>
        ) : (
          <Stack spacing={0.75}>
            {variables.map((variable) => (
              <Box
                key={variable.key}
                sx={{ px: 1.25, py: 1, border: '1px solid', borderColor: 'divider' }}
              >
                <Stack direction="row" spacing={1} alignItems="center">
                  <Typography variant="body2" fontWeight={600} sx={{ flexGrow: 1 }} noWrap>
                    {variable.label}
                  </Typography>
                  {variable.required && <Chip size="small" color="warning" label="必填" />}
                </Stack>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  noWrap
                  display="block"
                  sx={{ fontFamily: MONO_FONT }}
                >
                  {variable.key}
                </Typography>
              </Box>
            ))}
          </Stack>
        )}
      </Box>

      <Divider />
      <Box>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>
          绘制约定
        </Typography>
        <Stack spacing={1}>
          <Typography variant="body2" color="text.secondary">
            从右侧输出端口拖到下游节点，或先点输出端口再点目标节点。点击连线可删除依赖。
          </Typography>
          <Typography variant="body2" color="text.secondary">
            逻辑节点的 T / F 端口分别对应 TRUE 和 FALSE 分支；入口节点会立即具备执行条件。
          </Typography>
        </Stack>
      </Box>

      {stages.length > 0 && (
        <Button variant="outlined" onClick={() => onSelect(stages[0].key)}>
          选择第一个节点
        </Button>
      )}
      <Typography variant="caption" color="text.secondary">
        {name || '未命名工作流'} · 保存后对新的流程实例生效
      </Typography>
    </Stack>
  )
}

function OverviewMetric({ label, value }: { label: string; value: number }) {
  return (
    <Box
      sx={{
        px: 1.25,
        py: 1.5,
        borderRight: '1px solid',
        borderColor: 'divider',
        '&:last-of-type': { borderRight: 0 },
      }}
    >
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography sx={{ fontFamily: MONO_FONT, fontSize: 20, fontWeight: 700 }}>{value}</Typography>
    </Box>
  )
}

function LaneEditor({
  lanes,
  onChange,
}: {
  lanes: WorkflowLane[]
  onChange: (next: WorkflowLane[]) => void
}) {
  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= lanes.length) return
    const next = lanes.slice()
    ;[next[index], next[target]] = [next[target], next[index]]
    onChange(next)
  }
  const add = () => {
    let index = lanes.length + 1
    while (lanes.some((lane) => lane.id === `lane-${index}`)) index += 1
    onChange([...lanes, { id: `lane-${index}`, name: `阶段 ${lanes.length + 1}` }])
  }
  return (
    <Stack spacing={1.25}>
      {lanes.map((lane, index) => (
        <Box key={lane.id} sx={{ p: 1.25, border: '1px solid', borderColor: 'divider' }}>
          <Stack spacing={1.25}>
            <Stack direction="row" spacing={0.75} alignItems="center">
              <TextField
                size="small"
                label="泳道名称"
                value={lane.name}
                onChange={(event) =>
                  onChange(
                    lanes.map((current, currentIndex) =>
                      currentIndex === index ? { ...current, name: event.target.value } : current,
                    ),
                  )
                }
                sx={{ flexGrow: 1 }}
              />
              <Button size="small" disabled={index === 0} onClick={() => move(index, -1)}>
                上移
              </Button>
              <Button
                size="small"
                disabled={index === lanes.length - 1}
                onClick={() => move(index, 1)}
              >
                下移
              </Button>
              <IconButton
                size="small"
                color="error"
                aria-label={`删除泳道 ${lane.name}`}
                disabled={lanes.length <= 1}
                onClick={() => onChange(lanes.filter((_, currentIndex) => currentIndex !== index))}
              >
                <DeleteOutlineIcon sx={{ fontSize: 17 }} />
              </IconButton>
            </Stack>
            <TextField
              size="small"
              label="说明（可选）"
              value={lane.description || ''}
              onChange={(event) =>
                onChange(
                  lanes.map((current, currentIndex) =>
                    currentIndex === index
                      ? { ...current, description: event.target.value || undefined }
                      : current,
                  ),
                )
              }
            />
          </Stack>
        </Box>
      ))}
      <Button size="small" startIcon={<AddIcon />} onClick={add}>
        添加泳道
      </Button>
    </Stack>
  )
}

function VariableEditor({
  variables,
  onChange,
}: {
  variables: WorkflowVariable[]
  onChange: (next: WorkflowVariable[]) => void
}) {
  const update = (index: number, patch: Partial<WorkflowVariable>) => {
    onChange(
      variables.map((variable, current) =>
        current === index ? { ...variable, ...patch } : variable,
      ),
    )
  }
  return (
    <Stack spacing={1.25}>
      {variables.map((variable, index) => (
        <Box
          key={index}
          sx={{ p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}
        >
          <Stack spacing={1.25}>
            <Box
              sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}
            >
              <TextField
                size="small"
                label="变量 key"
                value={variable.key}
                onChange={(event) => update(index, { key: event.target.value })}
              />
              <TextField
                size="small"
                label="显示名称"
                value={variable.label}
                onChange={(event) => update(index, { label: event.target.value })}
              />
            </Box>
            <TextField
              size="small"
              label="说明（可选）"
              value={variable.description || ''}
              onChange={(event) => update(index, { description: event.target.value || undefined })}
            />
            <TextField
              size="small"
              label="选项（逗号分隔，可选）"
              value={(variable.options || []).join(', ')}
              onChange={(event) =>
                update(index, {
                  options: event.target.value
                    .split(',')
                    .map((option) => option.trim())
                    .filter(Boolean),
                })
              }
            />
            {(variable.options || []).length > 0 ? (
              <TextField
                size="small"
                select
                label="默认值（可选）"
                value={variable.default || ''}
                onChange={(event) => update(index, { default: event.target.value || undefined })}
              >
                <MenuItem value="">无默认值</MenuItem>
                {variable.options?.map((option) => (
                  <MenuItem key={option} value={option}>
                    {option}
                  </MenuItem>
                ))}
              </TextField>
            ) : (
              <TextField
                size="small"
                label="默认值（可选）"
                value={variable.default || ''}
                onChange={(event) => update(index, { default: event.target.value || undefined })}
              />
            )}
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <FormControlLabel
                control={
                  <Checkbox
                    size="small"
                    checked={!!variable.required}
                    onChange={(event) => update(index, { required: event.target.checked })}
                  />
                }
                label="必填"
              />
              <Button
                size="small"
                color="error"
                onClick={() => onChange(variables.filter((_, current) => current !== index))}
              >
                删除
              </Button>
            </Box>
          </Stack>
        </Box>
      ))}
      <Button
        size="small"
        startIcon={<AddIcon />}
        onClick={() =>
          onChange([
            ...variables,
            {
              key: `var_${variables.length + 1}`,
              label: `变量 ${variables.length + 1}`,
              required: false,
            },
          ])
        }
      >
        添加变量
      </Button>
    </Stack>
  )
}

function nextNodeKey(stages: WorkflowStage[]): string {
  for (let index = 1; index < 999; index++) {
    const key = `node-${index}`
    if (!stages.some((stage) => stage.key === key)) return key
  }
  return `node-${Date.now()}`
}
