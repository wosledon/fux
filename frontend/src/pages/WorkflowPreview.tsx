import { Box, Chip, Paper, Stack, Typography } from '@mui/material'
import { useTheme } from '@mui/material/styles'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import {
  parseJson,
  type Workflow,
  type WorkflowLane,
  type WorkflowSnapshot,
  type WorkflowStage,
} from '../api'
import { MONO_FONT } from '../theme'
import {
  LANE_LABEL_WIDTH,
  autoLayout,
  laneLayout,
  portEdgeGeometry,
  stagePos,
  stageSize,
} from './WorkflowCanvas'

export function snapshotOfStage(stage: WorkflowStage, workflows: Workflow[]) {
  if (stage.subworkflow) return stage.subworkflow
  const workflow = workflows.find((candidate) => candidate.id === stage.workflowId)
  if (!workflow) return null
  return {
    name: workflow.name,
    description: workflow.description,
    variables: parseJson(workflow.variables, []),
    lanes: parseJson<WorkflowLane[]>(workflow.lanes, []),
    stages: parseJson<WorkflowStage[]>(workflow.stages, []),
  } satisfies WorkflowSnapshot
}

export function WorkflowThumbnail({
  snapshot,
  statusOf,
  parentKey,
}: {
  snapshot: WorkflowSnapshot
  statusOf?: (key: string) => string
  parentKey?: string
}) {
  const theme = useTheme()
  if (snapshot.stages.length === 0) {
    return (
      <Box sx={{ height: '100%', display: 'grid', placeItems: 'center' }}>
        <Typography variant="caption" color="text.secondary">
          还没有节点
        </Typography>
      </Box>
    )
  }

  const lanes = snapshot.lanes.length ? snapshot.lanes : [{ id: 'default', name: '默认阶段' }]
  const normalizedStages = snapshot.stages.map((stage) => ({
    ...stage,
    laneId: stage.laneId || lanes[0].id,
  }))
  const layoutStages = normalizedStages.every((stage) => stage.x != null && stage.y != null)
    ? normalizedStages
    : autoLayout(normalizedStages, lanes)
  const laneBands = laneLayout(lanes, layoutStages)
  const positions = new Map<string, { x: number; y: number }>()
  const sizes = new Map<string, { width: number; height: number }>()
  layoutStages.forEach((stage, index) => {
    positions.set(stage.key, stagePos(stage, index))
    sizes.set(stage.key, stageSize(stage))
  })

  const minX = Math.min(0, ...[...positions.values()].map((point) => point.x))
  const minY = Math.min(
    0,
    ...[...positions.values()].map((point) => point.y),
    ...laneBands.map((band) => band.top),
  )
  const maxX = Math.max(
    LANE_LABEL_WIDTH,
    ...[...positions.entries()].map(([key, point]) => point.x + (sizes.get(key)?.width || 0)),
  )
  const maxY = Math.max(
    ...[...positions.entries()].map(([key, point]) => point.y + (sizes.get(key)?.height || 0)),
    ...laneBands.map((band) => band.top + band.height),
  )
  const pad = 24
  const width = maxX - minX + pad * 2
  const height = maxY - minY + pad * 2
  const statusColor = (status?: string) => {
    if (status === 'running') return theme.palette.primary.main
    if (status === 'succeeded' || status === 'finished') return theme.palette.success.main
    if (status === 'failed' || status === 'cancelled') return theme.palette.error.main
    if (status === 'skipped') return theme.palette.text.disabled
    return theme.palette.text.secondary
  }
  const keyOf = (key: string) => (parentKey ? `${parentKey}--${key}` : key)
  const branchOffset = (branch?: 'true' | 'false') =>
    branch === 'true' ? -18 : branch === 'false' ? 18 : 0
  const edges: { from: string; to: string; branch?: 'true' | 'false' }[] = []
  for (const stage of layoutStages) {
    for (const from of stage.dependsOn) {
      if (positions.has(from) && positions.has(stage.key)) edges.push({ from, to: stage.key })
    }
    if (stage.kind === 'condition') {
      for (const branch of ['true', 'false'] as const) {
        const target = stage.cases?.[branch]
        if (target && positions.has(target)) edges.push({ from: stage.key, to: target, branch })
      }
    }
  }
  const truncate = (value: string, max = 14) =>
    value.length > max ? `${value.slice(0, max)}…` : value

  return (
    <Box
      component="svg"
      viewBox={`${minX - pad} ${minY - pad} ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      sx={{ width: '100%', height: '100%', display: 'block' }}
      aria-label={`${snapshot.name} 缩略流程`}
    >
      {laneBands.map((band) => (
        <g key={band.id} data-thumbnail-lane={band.id}>
          <rect
            x={0}
            y={band.top}
            width={Math.max(maxX, LANE_LABEL_WIDTH)}
            height={band.height}
            rx={4}
            fill={theme.palette.action.hover}
            stroke={theme.palette.divider}
          />
          <text
            x={16}
            y={band.top + 28}
            fill={theme.palette.text.secondary}
            fontFamily={theme.typography.fontFamily}
            fontSize={14}
            fontWeight={600}
          >
            {truncate(band.name, 10)}
          </text>
          <text
            x={16}
            y={band.top + 48}
            fill={theme.palette.text.disabled}
            fontFamily={MONO_FONT}
            fontSize={11}
          >
            {layoutStages.filter((stage) => stage.laneId === band.id).length} 节点
          </text>
        </g>
      ))}
      {edges.map((edge, index) => {
        const from = positions.get(edge.from)!
        const to = positions.get(edge.to)!
        const color =
          edge.branch === 'true'
            ? theme.palette.success.main
            : edge.branch === 'false'
              ? theme.palette.error.main
              : theme.palette.text.disabled
        return (
          <path
            key={index}
            data-thumbnail-edge={`${edge.from}:${edge.to}:${edge.branch || 'default'}`}
            d={
              portEdgeGeometry(
                from,
                to,
                sizes.get(edge.from)!,
                sizes.get(edge.to)!,
                branchOffset(edge.branch),
              ).d
            }
            fill="none"
            stroke={color}
            strokeWidth={1.6}
            vectorEffect="non-scaling-stroke"
          />
        )
      })}
      {layoutStages.map((stage) => {
        const position = positions.get(stage.key)!
        const size = sizes.get(stage.key)!
        const subworkflow = stage.kind === 'workflow'
        const condition = stage.kind === 'condition'
        const color = statusOf
          ? statusColor(statusOf(keyOf(stage.key)))
          : subworkflow
            ? theme.palette.info.main
            : condition
              ? theme.palette.secondary.main
              : theme.palette.primary.main
        return (
          <g key={stage.key} data-thumbnail-node={stage.key}>
            <title>{`${stage.name || stage.key} · ${stage.key}`}</title>
            <rect
              x={position.x}
              y={position.y}
              width={size.width}
              height={size.height}
              rx={4}
              fill={theme.palette.background.paper}
              stroke={color}
              strokeWidth={2}
              strokeDasharray={condition ? '6 4' : undefined}
              vectorEffect="non-scaling-stroke"
            />
            <rect x={position.x} y={position.y} width={4} height={size.height} fill={color} />
            <text
              x={position.x + 12}
              y={position.y + size.height / 2 + 4}
              fill={theme.palette.text.primary}
              fontFamily={theme.typography.fontFamily}
              fontSize={14}
              fontWeight={600}
            >
              {truncate(stage.name || stage.key)}
            </text>
          </g>
        )
      })}
    </Box>
  )
}

function stageStatusColor(status?: string) {
  if (status === 'running') return 'primary.main'
  if (status === 'succeeded' || status === 'finished') return 'success.main'
  if (status === 'failed' || status === 'cancelled') return 'error.main'
  if (status === 'skipped') return 'text.disabled'
  return 'text.secondary'
}

function stageStatusLabel(status?: string) {
  if (status === 'running') return '执行中'
  if (status === 'succeeded' || status === 'finished') return '已完成'
  if (status === 'failed') return '失败'
  if (status === 'cancelled') return '已取消'
  if (status === 'skipped') return '已跳过'
  if (status === 'retrying') return '重试中'
  return '待执行'
}

export function SubworkflowBody({
  snapshot,
  expanded,
  statusOf,
  parentKey,
}: {
  snapshot: WorkflowSnapshot | null
  expanded: boolean
  statusOf?: (key: string) => string
  parentKey?: string
}) {
  if (!snapshot) {
    return (
      <Typography variant="caption" color="text.secondary">
        尚未选择子工作流
      </Typography>
    )
  }
  return (
    <Stack spacing={1} sx={{ mt: 1, minHeight: 0 }}>
      <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap">
        <Chip
          size="small"
          variant="outlined"
          label={`${snapshot.stages.length} 节点`}
          sx={{ height: 20, fontSize: 10 }}
        />
        <Chip
          size="small"
          variant="outlined"
          label={`${snapshot.lanes.length} 泳道`}
          sx={{ height: 20, fontSize: 10 }}
        />
        <Chip
          size="small"
          variant="outlined"
          label={`${snapshot.variables.length} 变量`}
          sx={{ height: 20, fontSize: 10 }}
        />
      </Stack>
      <Paper
        variant="outlined"
        sx={{
          height: expanded ? 128 : 76,
          p: 0.75,
          bgcolor: 'background.default',
          overflow: 'hidden',
        }}
      >
        <WorkflowThumbnail snapshot={snapshot} statusOf={statusOf} parentKey={parentKey} />
      </Paper>
      {expanded && (
        <Paper
          variant="outlined"
          sx={{ maxHeight: 132, overflowY: 'auto', p: 0.75, bgcolor: 'background.default' }}
        >
          <Stack spacing={0.5}>
            {snapshot.stages.map((stage) => {
              const statusKey = parentKey ? `${parentKey}--${stage.key}` : stage.key
              const status = statusOf?.(statusKey)
              const lane = snapshot.lanes.find((candidate) => candidate.id === stage.laneId)
              return (
                <Stack
                  key={stage.key}
                  direction="row"
                  spacing={0.75}
                  alignItems="center"
                  sx={{ minHeight: 24 }}
                >
                  <Box
                    sx={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      flexShrink: 0,
                      bgcolor: stageStatusColor(status),
                    }}
                  />
                  <Typography variant="caption" fontWeight={600} noWrap sx={{ flexGrow: 1 }}>
                    {stage.name || stage.key}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" noWrap sx={{ maxWidth: 92 }}>
                    {lane?.name || '默认阶段'}
                  </Typography>
                  <Chip
                    size="small"
                    variant="outlined"
                    label={stageStatusLabel(status)}
                    sx={{ height: 18, fontSize: 9.5, flexShrink: 0 }}
                  />
                </Stack>
              )
            })}
          </Stack>
        </Paper>
      )}
      <Stack direction="row" spacing={0.5} alignItems="center">
        <AccountTreeIcon sx={{ fontSize: 13, color: 'info.main' }} />
        <Typography variant="caption" color="text.secondary" noWrap>
          {snapshot.name}
        </Typography>
      </Stack>
    </Stack>
  )
}
