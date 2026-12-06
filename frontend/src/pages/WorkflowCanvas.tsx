import { useMemo, useRef, useState } from 'react'
import { Box, Button, Chip, Paper, Stack, Typography } from '@mui/material'
import { alpha, useTheme } from '@mui/material/styles'
import AddIcon from '@mui/icons-material/Add'
import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh'
import AutorenewIcon from '@mui/icons-material/Autorenew'
import LinkIcon from '@mui/icons-material/Link'
import ViewWeekIcon from '@mui/icons-material/ViewWeek'
import type { Agent, Project, Workflow, WorkflowLane, WorkflowStage } from '../api'
import { MONO_FONT } from '../theme'
import { SubworkflowBody, snapshotOfStage } from './WorkflowPreview'

export const NODE_W = 216
export const NODE_H = 124
/** 只读状态卡还需要展示运行元信息，略高一些。 */
export const NODE_H_STATUS = 116
export const LANE_LABEL_WIDTH = 128
export const LANE_GAP = 24
export const LANE_MIN_HEIGHT = 220
const GAP_X = 96
const GAP_Y = 40

export function stageSize(stage: WorkflowStage) {
  if (stage.kind === 'workflow') {
    return stage.expanded ? { width: 520, height: 380 } : { width: 300, height: 190 }
  }
  return { width: NODE_W, height: NODE_H }
}

function dependencyLevels(stages: WorkflowStage[]) {
  const incoming = new Map<string, string[]>()
  stages.forEach((stage) => incoming.set(stage.key, []))
  for (const stage of stages) {
    for (const dependency of stage.dependsOn) incoming.get(stage.key)?.push(dependency)
    if (stage.kind === 'condition') {
      for (const target of Object.values(stage.cases || {})) {
        incoming.get(target)?.push(stage.key)
      }
    }
  }
  const memo = new Map<string, number>()
  const levelOf = (key: string, depth = 0): number => {
    const cached = memo.get(key)
    if (cached !== undefined) return cached
    if (depth > 50) return 0
    const parents = incoming.get(key) || []
    let level = 0
    for (const parent of parents) level = Math.max(level, levelOf(parent, depth + 1) + 1)
    memo.set(key, level)
    return level
  }
  return new Map(stages.map((stage) => [stage.key, levelOf(stage.key)]))
}

export function laneLayout(lanes: WorkflowLane[], stages: WorkflowStage[]) {
  let top = 48
  const levels = dependencyLevels(stages)
  return lanes.map((lane) => {
    const laneStages = stages.filter((stage) => stage.laneId === lane.id)
    const levelHeights = new Map<number, number>()
    for (const stage of laneStages) {
      const level = levels.get(stage.key) || 0
      const previous = levelHeights.get(level)
      levelHeights.set(level, (previous || 0) + stageSize(stage).height + (previous ? 32 : 0))
    }
    const requiredHeight = Math.max(0, ...levelHeights.values()) + 96
    const height = Math.max(LANE_MIN_HEIGHT, requiredHeight)
    const layout = { ...lane, top, height }
    top += height + LANE_GAP
    return layout
  })
}

export function stagePos(s: WorkflowStage, index: number): { x: number; y: number } {
  return {
    x: s.x ?? 48 + (index % 3) * (NODE_W + GAP_X),
    y: s.y ?? 48 + Math.floor(index / 3) * (NODE_H + GAP_Y),
  }
}

/** 根据两节点的相对位置选择端口与贝塞尔路径，避免反向连线穿过节点。 */
export function edgeGeometry(
  a: { x: number; y: number },
  b: { x: number; y: number },
  nodeW = NODE_W,
  nodeH = NODE_H,
) {
  const horizontal = (forward: boolean) => {
    const x1 = forward ? a.x + nodeW : a.x
    const y1 = a.y + nodeH / 2
    const x2 = forward ? b.x : b.x + nodeW
    const y2 = b.y + nodeH / 2
    if (!forward) {
      // 反向连线绕过节点上方/下方，避免穿过中间节点
      const minY = Math.min(a.y, b.y)
      const detourY = minY >= 96 ? minY - 56 : Math.max(a.y, b.y) + nodeH + 56
      const lead = 48
      return {
        d: `M ${x1} ${y1} C ${x1 - lead} ${y1}, ${x1 - lead} ${detourY}, ${x1 - lead * 1.6} ${detourY} L ${x2 + lead * 1.6} ${detourY} C ${x2 + lead} ${detourY}, ${x2 + lead} ${y2}, ${x2} ${y2}`,
        labelX: (x1 + x2) / 2,
        labelY: detourY,
      }
    }
    const bend = Math.max(56, Math.abs(x2 - x1) / 2 + 24)
    return {
      d: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
      labelX: (x1 + x2) / 2,
      labelY: (y1 + y2) / 2,
    }
  }
  const vertical = (forward: boolean) => {
    const x1 = a.x + nodeW / 2
    const y1 = forward ? a.y + nodeH : a.y
    const x2 = b.x + nodeW / 2
    const y2 = forward ? b.y : b.y + nodeH
    if (!forward) {
      const minX = Math.min(a.x, b.x)
      const detourX = minX >= 96 ? minX - 56 : Math.max(a.x, b.x) + nodeW + 56
      const lead = 48
      return {
        d: `M ${x1} ${y1} C ${x1} ${y1 - lead}, ${detourX} ${y1 - lead}, ${detourX} ${y1 - lead * 1.6} L ${detourX} ${y2 + lead * 1.6} C ${detourX} ${y2 + lead}, ${x2} ${y2 + lead}, ${x2} ${y2}`,
        labelX: detourX,
        labelY: (y1 + y2) / 2,
      }
    }
    const bend = Math.max(48, Math.abs(y2 - y1) / 2 + 20)
    return {
      d: `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`,
      labelX: (x1 + x2) / 2,
      labelY: (y1 + y2) / 2,
    }
  }

  if (b.x >= a.x + nodeW + 16) return horizontal(true)
  if (b.x + nodeW + 16 <= a.x) return horizontal(false)
  if (b.y >= a.y + nodeH + 16) return vertical(true)
  if (b.y + nodeH + 16 <= a.y) return vertical(false)

  const dx = b.x + nodeW / 2 - (a.x + nodeW / 2)
  const dy = b.y + nodeH / 2 - (a.y + nodeH / 2)
  return Math.abs(dx) >= Math.abs(dy) ? horizontal(dx >= 0) : vertical(dy >= 0)
}

type Point = { x: number; y: number }

/** 把正交折线拐角变成圆角，保持连线方向清晰但不生硬。 */
function roundedPolyline(points: Point[], radius = 12) {
  const clean = points.filter(
    (point, index) =>
      index === 0 ||
      Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y) > 0.01,
  )
  if (clean.length < 2) return ''
  let path = `M ${clean[0].x} ${clean[0].y}`
  for (let index = 1; index < clean.length - 1; index++) {
    const previous = clean[index - 1]
    const current = clean[index]
    const next = clean[index + 1]
    const incoming = Math.hypot(current.x - previous.x, current.y - previous.y)
    const outgoing = Math.hypot(next.x - current.x, next.y - current.y)
    if (incoming < 0.01 || outgoing < 0.01) continue
    const cross =
      (current.x - previous.x) * (next.y - current.y) -
      (current.y - previous.y) * (next.x - current.x)
    const dot =
      (current.x - previous.x) * (next.x - current.x) +
      (current.y - previous.y) * (next.y - current.y)
    if (Math.abs(cross) < 0.01 && dot > 0) continue
    const cornerRadius = Math.min(radius, incoming / 2, outgoing / 2)
    const before = {
      x: current.x - ((current.x - previous.x) / incoming) * cornerRadius,
      y: current.y - ((current.y - previous.y) / incoming) * cornerRadius,
    }
    const after = {
      x: current.x + ((next.x - current.x) / outgoing) * cornerRadius,
      y: current.y + ((next.y - current.y) / outgoing) * cornerRadius,
    }
    path += ` L ${before.x} ${before.y} Q ${current.x} ${current.y} ${after.x} ${after.y}`
  }
  const last = clean[clean.length - 1]
  return `${path} L ${last.x} ${last.y}`
}

/** 编辑器端口连线：正向走左右端口，反向依赖优先从节点顶部或底部进入。 */
export function portEdgeGeometry(
  a: { x: number; y: number },
  b: { x: number; y: number },
  aSize = { width: NODE_W, height: NODE_H },
  bSize = { width: NODE_W, height: NODE_H },
  fromOffsetY = 0,
) {
  const nodeW = aSize.width
  const nodeH = aSize.height
  const x1 = a.x + nodeW
  const y1 = a.y + nodeH / 2 + fromOffsetY
  const x2 = b.x
  const y2 = b.y + bSize.height / 2

  if (x2 >= x1 + 16) {
    const midX = (x1 + x2) / 2
    return {
      d:
        Math.abs(y2 - y1) < 1
          ? `M ${x1} ${y1} L ${x2} ${y2}`
          : roundedPolyline(
              [
                { x: x1, y: y1 },
                { x: midX, y: y1 },
                { x: midX, y: y2 },
                { x: x2, y: y2 },
              ],
              14,
            ),
      labelX: midX,
      labelY: (y1 + y2) / 2,
    }
  }

  const lead = 36
  const targetCenterX = b.x + bSize.width / 2
  const sourceBottom = a.y + nodeH
  const targetBottom = b.y + bSize.height

  if (b.y >= sourceBottom + 48) {
    const detourY = (sourceBottom + b.y) / 2
    return {
      d: roundedPolyline(
        [
          { x: x1, y: y1 },
          { x: x1 + lead, y: y1 },
          { x: x1 + lead, y: detourY },
          { x: targetCenterX, y: detourY },
          { x: targetCenterX, y: b.y },
        ],
        12,
      ),
      labelX: (x1 + lead + targetCenterX) / 2,
      labelY: detourY,
    }
  }

  if (a.y >= targetBottom + 48) {
    const detourY = (a.y + targetBottom) / 2
    return {
      d: roundedPolyline(
        [
          { x: x1, y: y1 },
          { x: x1 + lead, y: y1 },
          { x: x1 + lead, y: detourY },
          { x: targetCenterX, y: detourY },
          { x: targetCenterX, y: targetBottom },
        ],
        12,
      ),
      labelX: (x1 + lead + targetCenterX) / 2,
      labelY: detourY,
    }
  }

  const detourY = Math.min(a.y, b.y) - 48
  return {
    d: roundedPolyline(
      [
        { x: x1, y: y1 },
        { x: x1 + lead, y: y1 },
        { x: x1 + lead, y: detourY },
        { x: targetCenterX, y: detourY },
        { x: targetCenterX, y: b.y },
      ],
      12,
    ),
    labelX: (x1 + lead + targetCenterX) / 2,
    labelY: detourY,
  }
}

/** 保存前补齐坐标，保证重开画布时布局稳定。 */
export function normalizeStages(stages: WorkflowStage[]): WorkflowStage[] {
  return stages.map((s, i) => ({ ...s, ...stagePos(s, i) }))
}

/** 按依赖层级自动布局。 */
export function autoLayout(stages: WorkflowStage[], lanes: WorkflowLane[] = []): WorkflowStage[] {
  const levels = dependencyLevels(stages)

  if (lanes.length > 0) {
    const layout = laneLayout(lanes, stages)
    const rowOffsets = new Map<string, number>()
    const levelWidths = new Map<number, number>()
    for (const stage of stages) {
      const level = levels.get(stage.key) || 0
      levelWidths.set(level, Math.max(levelWidths.get(level) || 0, stageSize(stage).width))
    }
    const levelOffsets = new Map<number, number>()
    let offset = LANE_LABEL_WIDTH + 24
    for (let level = 0; level <= Math.max(...levelWidths.keys()); level++) {
      levelOffsets.set(level, offset)
      offset += (levelWidths.get(level) || NODE_W) + 96
    }
    return stages.map((stage) => {
      const lane = layout.find((candidate) => candidate.id === stage.laneId) || layout[0]
      const level = levels.get(stage.key) || 0
      const size = stageSize(stage)
      const rowKey = `${lane.id}:${level}`
      const y = rowOffsets.get(rowKey) ?? lane.top + 48
      rowOffsets.set(rowKey, y + size.height + 32)
      return {
        ...stage,
        laneId: stage.laneId || lane.id,
        x: levelOffsets.get(level) || LANE_LABEL_WIDTH + 24,
        y,
      }
    })
  }

  const counters = new Map<number, number>()
  return stages.map((stage) => {
    const level = levels.get(stage.key) || 0
    const index = counters.get(level) || 0
    counters.set(level, index + 1)
    return { ...stage, x: 48 + level * (NODE_W + GAP_X), y: 48 + index * (NODE_H + GAP_Y) }
  })
}

/** 判断 from 是否（直接或间接）依赖 target，用于阻止成环。 */
export function reaches(
  stages: WorkflowStage[],
  from: string,
  target: string,
  seen = new Set<string>(),
): boolean {
  if (from === target) return true
  if (seen.has(from)) return false
  seen.add(from)
  const stage = stages.find((s) => s.key === from)
  if (!stage) return false
  const upstream = [...stage.dependsOn]
  // 逻辑分支指向 target，表示该逻辑节点是 target 的上游。
  for (const s of stages) {
    if (s.kind === 'condition' && Object.values(s.cases || {}).includes(from)) {
      upstream.push(s.key)
    }
  }
  return upstream.some((dep) => reaches(stages, dep, target, seen))
}

type Props = {
  stages: WorkflowStage[]
  lanes?: WorkflowLane[]
  workflows?: Workflow[]
  agents: Agent[]
  projects: Project[]
  selected: string | null
  onChange: (next: WorkflowStage[]) => void
  onSelect: (key: string | null) => void
  /** 只读：用于任务详情的流程视图 */
  readonly?: boolean
  statusOf?: (key: string) => string
  metaOf?: (key: string) => string | undefined
}

export default function WorkflowCanvas({
  stages,
  lanes = [],
  workflows = [],
  agents,
  projects,
  selected,
  onChange,
  onSelect,
  readonly = false,
  statusOf,
  metaOf,
}: Props) {
  const theme = useTheme()
  const nodeH = readonly ? NODE_H_STATUS : NODE_H
  const sizeOf = (stage: WorkflowStage) =>
    stage.kind === 'workflow' ? stageSize(stage) : { width: NODE_W, height: nodeH }
  const laneBands = useMemo(() => laneLayout(lanes, stages), [lanes, stages])
  const canvasRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ key: string; dx: number; dy: number } | null>(null)
  const [connectMode, setConnectMode] = useState(false)
  const [connectFrom, setConnectFrom] = useState<string | null>(null)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const [hint, setHint] = useState('')

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>()
    stages.forEach((s, i) => map.set(s.key, stagePos(s, i)))
    return map
  }, [stages])

  const maxX = Math.max(
    760,
    ...stages.map((stage) => {
      const position = positions.get(stage.key) || { x: 0, y: 0 }
      return position.x + sizeOf(stage).width + 80
    }),
  )
  const maxY = Math.max(
    readonly ? 240 : 460,
    ...stages.map((stage) => {
      const position = positions.get(stage.key) || { x: 0, y: 0 }
      return position.y + sizeOf(stage).height + 80
    }),
    ...laneBands.map((band) => band.top + band.height + 80),
  )

  const point = (e: React.PointerEvent): { x: number; y: number } => {
    const rect = canvasRef.current?.getBoundingClientRect()
    return {
      x: e.clientX - (rect?.left || 0) + (canvasRef.current?.scrollLeft || 0),
      y: e.clientY - (rect?.top || 0) + (canvasRef.current?.scrollTop || 0),
    }
  }

  const onNodeDown = (e: React.PointerEvent, s: WorkflowStage) => {
    if (readonly || connectMode) return
    e.stopPropagation()
    const p = positions.get(s.key)!
    const pt = point(e)
    dragRef.current = { key: s.key, dx: pt.x - p.x, dy: pt.y - p.y }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  const onNodeClick = (s: WorkflowStage) => {
    if (readonly) {
      onSelect(s.key)
      return
    }
    if (!connectMode) {
      onSelect(s.key)
      return
    }
    if (!connectFrom) {
      setConnectFrom(s.key)
      setHint('再点一个节点作为下游（依赖方向：先 → 后）')
      return
    }
    if (connectFrom === s.key) {
      setConnectFrom(null)
      setHint('')
      return
    }
    if (reaches(stages, connectFrom, s.key)) {
      setHint('不能这样连：会形成循环依赖')
      return
    }
    if (!s.dependsOn.includes(connectFrom)) {
      onChange(
        stages.map((x) =>
          x.key === s.key ? { ...x, dependsOn: [...x.dependsOn, connectFrom] } : x,
        ),
      )
    }
    setConnectFrom(null)
    setHint('')
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const pt = point(e)
    if (connectFrom) {
      setCursor(pt)
      return
    }
    const drag = dragRef.current
    if (!drag) return
    const x = Math.max(0, Math.round((pt.x - drag.dx) / 8) * 8)
    const y = Math.max(0, Math.round((pt.y - drag.dy) / 8) * 8)
    onChange(stages.map((s) => (s.key === drag.key ? { ...s, x, y } : s)))
  }

  const addNode = () => {
    const index = stages.length
    const key = nextKey(stages)
    const anchor = selected ? stages.find((s) => s.key === selected) : stages[stages.length - 1]
    const pos = anchor ? stagePos(anchor, Math.max(0, stages.indexOf(anchor))) : { x: 48, y: 48 }
    onChange([
      ...stages,
      {
        key,
        name: `节点 ${index + 1}`,
        agentId: agents[0]?.id || '',
        dependsOn: [],
        x: pos.x + NODE_W + GAP_X,
        y: pos.y,
      },
    ])
    onSelect(key)
  }

  const edges: { from: string; to: string; branch?: 'true' | 'false' }[] = []
  for (const s of stages) {
    for (const d of s.dependsOn) if (positions.has(d)) edges.push({ from: d, to: s.key })
    if (s.kind === 'condition') {
      for (const branch of ['true', 'false'] as const) {
        const target = s.cases?.[branch]
        if (target && positions.has(target)) edges.push({ from: s.key, to: target, branch })
      }
    }
  }

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: readonly ? 240 : 460,
      }}
    >
      {!readonly && (
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            px: 2,
            py: 1.25,
            borderBottom: '1px solid',
            borderColor: 'divider',
            bgcolor: 'background.paper',
          }}
        >
          <Button size="small" startIcon={<AddIcon />} onClick={addNode}>
            添加节点
          </Button>
          <Button
            size="small"
            variant={connectMode ? 'contained' : 'outlined'}
            color={connectMode ? 'primary' : 'inherit'}
            startIcon={<LinkIcon />}
            onClick={() => {
              setConnectMode((v) => !v)
              setConnectFrom(null)
              setHint('')
            }}
          >
            {connectMode ? '退出连线' : '连线'}
          </Button>
          <Button
            size="small"
            startIcon={<AutoFixHighIcon />}
            onClick={() => onChange(autoLayout(stages))}
          >
            自动布局
          </Button>
          <Box sx={{ flexGrow: 1 }} />
          <Typography variant="caption" color="text.secondary">
            {hint ||
              (connectMode
                ? '点击起点节点，再点击下游节点'
                : '拖动节点摆放位置 · 依赖满足即并行执行')}
          </Typography>
        </Box>
      )}

      <Box
        ref={canvasRef}
        onPointerMove={onPointerMove}
        onPointerUp={() => {
          dragRef.current = null
          setCursor(null)
        }}
        onClick={() => {
          if (!connectMode) onSelect(null)
        }}
        sx={{
          position: 'relative',
          flexGrow: 1,
          overflow: 'auto',
          backgroundImage: (theme) =>
            `radial-gradient(circle, ${theme.palette.divider} 1px, transparent 1px)`,
          backgroundSize: '18px 18px',
          bgcolor: 'background.default',
          cursor: connectMode ? 'crosshair' : 'default',
        }}
      >
        <Box sx={{ position: 'relative', width: maxX, height: maxY }}>
          {laneBands.map((band, index) => (
            <Box
              key={band.id}
              sx={{
                position: 'absolute',
                left: 0,
                top: band.top,
                width: maxX,
                height: band.height,
                border: '1px solid',
                borderColor: 'divider',
                bgcolor: alpha(theme.palette.primary.main, index % 2 === 0 ? 0.025 : 0.01),
                pointerEvents: 'none',
              }}
            >
              <Stack
                direction="row"
                spacing={0.75}
                alignItems="center"
                sx={{ position: 'absolute', left: 16, top: 14, width: LANE_LABEL_WIDTH - 24 }}
              >
                <ViewWeekIcon sx={{ fontSize: 15, color: 'text.secondary' }} />
                <Typography variant="body2" fontWeight={700} noWrap sx={{ flexGrow: 1 }}>
                  {band.name}
                </Typography>
              </Stack>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ position: 'absolute', left: 16, top: 38 }}
              >
                {stages.filter((stage) => stage.laneId === band.id).length} 个节点
              </Typography>
            </Box>
          ))}
          <svg
            width={maxX}
            height={maxY}
            style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
          >
            <defs>
              <marker
                id="wf-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
              </marker>
            </defs>
            {edges.map((e, i) => {
              const a = positions.get(e.from)!
              const b = positions.get(e.to)!
              const fromStage = stages.find((stage) => stage.key === e.from)!
              const toStage = stages.find((stage) => stage.key === e.to)!
              const { d } = portEdgeGeometry(a, b, sizeOf(fromStage), sizeOf(toStage))
              const st = statusOf?.(e.to)
              const color =
                e.branch === 'true'
                  ? theme.palette.success.main
                  : e.branch === 'false'
                    ? theme.palette.error.main
                    : st === 'succeeded' || st === 'finished'
                      ? theme.palette.success.main
                      : st === 'running'
                        ? theme.palette.primary.main
                        : st === 'failed' || st === 'cancelled'
                          ? theme.palette.error.main
                          : theme.palette.text.secondary
              return (
                <g key={i}>
                  <path
                    d={d}
                    stroke={color}
                    strokeWidth={st === 'running' ? 2.1 : 1.8}
                    fill="none"
                    markerEnd="url(#wf-arrow)"
                    strokeDasharray={st === 'running' ? '7 5' : undefined}
                    style={
                      st === 'running' ? { animation: 'fuxDash 0.9s linear infinite' } : undefined
                    }
                  />
                  {!readonly && (
                    <path
                      d={d}
                      stroke="transparent"
                      strokeWidth={14}
                      fill="none"
                      style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                      onClick={(ev) => {
                        ev.stopPropagation()
                        onChange(
                          stages.map((x) => {
                            if (e.branch) {
                              if (x.key !== e.from) return x
                              const cases = { ...(x.cases || {}) }
                              delete cases[e.branch]
                              return { ...x, cases }
                            }
                            return x.key === e.to
                              ? { ...x, dependsOn: x.dependsOn.filter((dep) => dep !== e.from) }
                              : x
                          }),
                        )
                      }}
                    >
                      <title>
                        点击删除{e.branch ? ` ${e.branch.toUpperCase()} 分支` : '依赖'} {e.from} →{' '}
                        {e.to}
                      </title>
                    </path>
                  )}
                </g>
              )
            })}
            {connectFrom &&
              cursor &&
              (() => {
                const a = positions.get(connectFrom)
                if (!a) return null
                return (
                  <line
                    x1={a.x + NODE_W}
                    y1={a.y + NODE_H / 2}
                    x2={cursor.x}
                    y2={cursor.y}
                    stroke={theme.palette.primary.main}
                    strokeWidth={1.5}
                    strokeDasharray="5 4"
                  />
                )
              })()}
          </svg>

          {stages.map((s, i) => {
            const p = stagePos(s, i)
            const agentName = agents.find((a) => a.id === s.agentId)?.name || '未绑定'
            const projectName = projects.find((pp) => pp.id === s.projectId)?.name || '主项目'
            const isSelected = selected === s.key
            const isSource = connectFrom === s.key
            const hasIncoming =
              s.dependsOn.length > 0 ||
              stages.some(
                (source) =>
                  source.kind === 'condition' && Object.values(source.cases || {}).includes(s.key),
              )
            const status = statusOf?.(s.key)
            const size = sizeOf(s)
            const subworkflow = s.kind === 'workflow'
            const snapshot = subworkflow ? snapshotOfStage(s, workflows) : null
            const statusBorder =
              status === 'running'
                ? 'primary.main'
                : status === 'succeeded' || status === 'finished'
                  ? 'success.main'
                  : status === 'failed' || status === 'cancelled'
                    ? 'error.main'
                    : undefined
            return (
              <Paper
                key={s.key}
                elevation={0}
                onPointerDown={(e) => onNodeDown(e, s)}
                onClick={(e) => {
                  e.stopPropagation()
                  onNodeClick(s)
                }}
                sx={{
                  position: 'absolute',
                  left: p.x,
                  top: p.y,
                  width: size.width,
                  height: size.height,
                  p: 1.5,
                  borderRadius: 1,
                  cursor: readonly ? 'pointer' : connectMode ? 'crosshair' : 'grab',
                  userSelect: 'none',
                  border: '2px solid',
                  borderColor: isSource
                    ? 'warning.main'
                    : isSelected
                      ? 'primary.main'
                      : readonly && statusBorder
                        ? statusBorder
                        : 'divider',
                  boxShadow: isSelected ? '0 4px 14px rgba(10,11,8,0.14)' : 'none',
                  bgcolor: status === 'running' ? 'action.selected' : 'background.paper',
                  ...(status === 'running'
                    ? {
                        animation: 'fuxNodePulse 1.8s ease-in-out infinite',
                        willChange: 'box-shadow',
                      }
                    : {}),
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <Typography variant="body2" fontWeight={700} noWrap sx={{ flexGrow: 1 }}>
                    {s.name || s.key}
                  </Typography>
                  {status && (
                    <Chip
                      size="small"
                      label={statusLabel(status)}
                      color={statusChipColor(status)}
                      icon={
                        status === 'running' ? (
                          <AutorenewIcon
                            sx={{
                              fontSize: '12px !important',
                              animation: 'fuxSpin 1.4s linear infinite',
                            }}
                          />
                        ) : undefined
                      }
                      sx={{
                        height: 18,
                        fontSize: 10,
                        ...(status === 'running'
                          ? { '& .MuiChip-icon': { ml: 0.5, mr: -0.25 } }
                          : {}),
                      }}
                    />
                  )}
                </Box>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  display="block"
                  noWrap
                  sx={{ fontFamily: MONO_FONT }}
                >
                  {s.key}
                </Typography>
                {subworkflow ? (
                  <SubworkflowBody
                    snapshot={snapshot}
                    expanded={!!s.expanded}
                    statusOf={statusOf}
                    parentKey={s.key}
                  />
                ) : (
                  <Stack direction="row" spacing={0.5} sx={{ mt: 1, flexWrap: 'wrap', gap: 0.5 }}>
                    <Chip
                      size="small"
                      label={agentName}
                      variant="outlined"
                      sx={{ height: 20, fontSize: 10 }}
                    />
                    <Chip
                      size="small"
                      label={projectName}
                      variant="outlined"
                      sx={{ height: 20, fontSize: 10 }}
                    />
                    {s.kind === 'condition' && (
                      <Chip
                        size="small"
                        label="逻辑判断"
                        color="secondary"
                        sx={{ height: 20, fontSize: 10 }}
                      />
                    )}
                    {!hasIncoming && (
                      <Chip
                        size="small"
                        label="入口"
                        color="primary"
                        sx={{ height: 20, fontSize: 10 }}
                      />
                    )}
                    {s.when && (
                      <Chip
                        size="small"
                        label={s.when}
                        color="warning"
                        variant="outlined"
                        sx={{ height: 20, fontSize: 10 }}
                      />
                    )}
                    {s.maxRetries != null && s.maxRetries !== 2 && (
                      <Chip
                        size="small"
                        label={`重试 ${s.maxRetries}`}
                        variant="outlined"
                        sx={{ height: 20, fontSize: 10 }}
                      />
                    )}
                  </Stack>
                )}
                {metaOf?.(s.key) && (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    display="block"
                    noWrap
                    sx={{ mt: 0.5 }}
                  >
                    {metaOf(s.key)}
                  </Typography>
                )}
              </Paper>
            )
          })}

          {stages.length === 0 && (
            <Box
              sx={{
                position: 'absolute',
                inset: 0,
                display: 'grid',
                placeItems: 'center',
                pointerEvents: 'none',
              }}
            >
              <Typography color="text.secondary">点击「添加节点」开始绘制工作流</Typography>
            </Box>
          )}
        </Box>
      </Box>
    </Box>
  )
}

function statusLabel(status: string): string {
  return (
    (
      {
        pending: '待执行',
        running: '执行中',
        succeeded: '已完成',
        finished: '已完成',
        failed: '失败',
        cancelled: '已取消',
        skipped: '已跳过',
        retrying: '重试中',
      } as Record<string, string>
    )[status] || status
  )
}
function statusChipColor(status: string): 'default' | 'primary' | 'success' | 'error' | 'warning' {
  if (status === 'running') return 'primary'
  if (status === 'succeeded' || status === 'finished') return 'success'
  if (status === 'failed') return 'error'
  if (status === 'cancelled' || status === 'retrying') return 'warning'
  return 'default'
}

function nextKey(stages: WorkflowStage[]): string {
  for (let i = 1; i < 999; i++) {
    const key = `node-${i}`
    if (!stages.some((s) => s.key === key)) return key
  }
  return `node-${Date.now()}`
}
