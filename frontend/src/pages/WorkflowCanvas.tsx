import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, Chip, IconButton, Paper, Stack, Tooltip, Typography } from '@mui/material'
import { alpha, useTheme } from '@mui/material/styles'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import AutorenewIcon from '@mui/icons-material/Autorenew'
import CallSplitIcon from '@mui/icons-material/CallSplit'
import FitScreenIcon from '@mui/icons-material/FitScreen'
import PsychologyIcon from '@mui/icons-material/Psychology'
import ViewWeekIcon from '@mui/icons-material/ViewWeek'
import ZoomInIcon from '@mui/icons-material/ZoomIn'
import ZoomOutIcon from '@mui/icons-material/ZoomOut'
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
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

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
  selected?: string | null
  onChange?: (next: WorkflowStage[]) => void
  onSelect?: (key: string | null) => void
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
  selected = null,
  onSelect,
  statusOf,
  metaOf,
}: Props) {
  const theme = useTheme()
  const canvasRef = useRef<HTMLDivElement>(null)
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(
    null,
  )
  const suppressCanvasClickRef = useRef(false)
  const fittedRef = useRef(false)
  const userMovedRef = useRef(false)
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 })
  const viewRef = useRef(view)
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({})

  const displayStages = useMemo(
    () =>
      stages.map((stage) =>
        stage.kind === 'workflow'
          ? { ...stage, expanded: expandedOverrides[stage.key] ?? !!stage.expanded }
          : stage,
      ),
    [expandedOverrides, stages],
  )
  const sizeOf = (stage: WorkflowStage) =>
    stage.kind === 'workflow' ? stageSize(stage) : { width: NODE_W, height: NODE_H_STATUS }
  const laneBands = useMemo(() => laneLayout(lanes, displayStages), [displayStages, lanes])
  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>()
    displayStages.forEach((stage, index) => map.set(stage.key, stagePos(stage, index)))
    return map
  }, [displayStages])

  const world = useMemo(() => {
    const points = displayStages.map((stage, index) => ({
      ...stagePos(stage, index),
      ...sizeOf(stage),
    }))
    const minX = Math.min(0, ...points.map((point) => point.x)) - 480
    const minY =
      Math.min(0, ...points.map((point) => point.y), ...laneBands.map((band) => band.top)) - 480
    const maxX = Math.max(1600, ...points.map((point) => point.x + point.width + 480))
    const maxY = Math.max(
      1000,
      ...points.map((point) => point.y + point.height + 480),
      ...laneBands.map((band) => band.top + band.height + 480),
    )
    return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
  }, [displayStages, laneBands])

  const updateView = useCallback((next: { x: number; y: number; zoom: number }) => {
    viewRef.current = next
    setView(next)
  }, [])

  const zoomAt = useCallback(
    (factor: number, mx?: number, my?: number) => {
      const rect = canvasRef.current?.getBoundingClientRect()
      const px = mx ?? (rect ? rect.width / 2 : 0)
      const py = my ?? (rect ? rect.height / 2 : 0)
      const current = viewRef.current
      const zoom = clamp(current.zoom * factor, 0.35, 2.2)
      updateView({
        zoom,
        x: px - (px - current.x) * (zoom / current.zoom),
        y: py - (py - current.y) * (zoom / current.zoom),
      })
      userMovedRef.current = true
    },
    [updateView],
  )

  const fitTo = useCallback(
    (list: WorkflowStage[]) => {
      const element = canvasRef.current
      if (!element || list.length === 0) return
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const points = list.map((stage, index) => ({
        ...stagePos(stage, index),
        ...sizeOf(stage),
      }))
      const bands = laneLayout(lanes, list)
      const minX = Math.min(0, ...points.map((point) => point.x))
      const maxX = Math.max(...points.map((point) => point.x + point.width))
      const minY = Math.min(...points.map((point) => point.y), ...bands.map((band) => band.top))
      const maxY = Math.max(
        ...points.map((point) => point.y + point.height),
        ...bands.map((band) => band.top + band.height),
      )
      const pad = 56
      const zoom = clamp(
        Math.min(
          (rect.width - pad * 2) / Math.max(1, maxX - minX),
          (rect.height - pad * 2) / Math.max(1, maxY - minY),
        ),
        0.35,
        1.25,
      )
      updateView({
        zoom,
        x: (rect.width - (maxX - minX) * zoom) / 2 - minX * zoom,
        y: (rect.height - (maxY - minY) * zoom) / 2 - minY * zoom,
      })
      userMovedRef.current = false
    },
    [lanes, updateView],
  )

  useEffect(() => {
    if (fittedRef.current || displayStages.length === 0) return
    fittedRef.current = true
    const frame = requestAnimationFrame(() => fitTo(displayStages))
    return () => cancelAnimationFrame(frame)
  }, [displayStages, fitTo])

  useEffect(() => {
    const element = canvasRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!userMovedRef.current && displayStages.length > 0) fitTo(displayStages)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [displayStages, fitTo])

  useEffect(() => {
    const element = canvasRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      zoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, event.clientX - rect.left, event.clientY - rect.top)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  const onCanvasDown = (event: React.PointerEvent) => {
    if (event.button !== 0) return
    const current = viewRef.current
    panRef.current = {
      sx: event.clientX,
      sy: event.clientY,
      ox: current.x,
      oy: current.y,
      moved: false,
    }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }

  const onCanvasMove = (event: React.PointerEvent) => {
    const pan = panRef.current
    if (!pan) return
    const dx = event.clientX - pan.sx
    const dy = event.clientY - pan.sy
    if (Math.abs(dx) + Math.abs(dy) > 3) pan.moved = true
    userMovedRef.current = true
    updateView({ ...viewRef.current, x: pan.ox + dx, y: pan.oy + dy })
  }

  const onCanvasUp = (event: React.PointerEvent) => {
    if (panRef.current?.moved) suppressCanvasClickRef.current = true
    panRef.current = null
    try {
      ;(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId)
    } catch {
      /* ignore */
    }
  }

  const onCanvasClick = () => {
    if (suppressCanvasClickRef.current) {
      suppressCanvasClickRef.current = false
      return
    }
    onSelect?.(null)
  }

  const onNodeClick = (stage: WorkflowStage) => {
    if (stage.kind === 'workflow') {
      setExpandedOverrides((current) => ({
        ...current,
        [stage.key]: !(current[stage.key] ?? !!stage.expanded),
      }))
    }
    onSelect?.(stage.key)
  }

  const edges: { from: string; to: string; branch?: 'true' | 'false' }[] = []
  for (const stage of displayStages) {
    for (const dependency of stage.dependsOn) {
      if (positions.has(dependency)) edges.push({ from: dependency, to: stage.key })
    }
    if (stage.kind === 'condition') {
      for (const branch of ['true', 'false'] as const) {
        const target = stage.cases?.[branch]
        if (target && positions.has(target)) edges.push({ from: stage.key, to: target, branch })
      }
    }
  }

  const statusColor = (status?: string) => {
    if (status === 'running') return theme.palette.primary.main
    if (status === 'succeeded' || status === 'finished') return theme.palette.success.main
    if (status === 'failed' || status === 'cancelled') return theme.palette.error.main
    if (status === 'skipped') return theme.palette.text.disabled
    return theme.palette.text.secondary
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 240 }}>
      <Box
        ref={canvasRef}
        data-workflow-canvas
        onPointerDown={onCanvasDown}
        onPointerMove={onCanvasMove}
        onPointerUp={onCanvasUp}
        onClick={onCanvasClick}
        sx={{
          position: 'relative',
          flexGrow: 1,
          minHeight: 0,
          overflow: 'hidden',
          touchAction: 'none',
          backgroundImage: (currentTheme) =>
            `radial-gradient(circle, ${currentTheme.palette.divider} 1px, transparent 1px)`,
          backgroundSize: `${18 * view.zoom}px ${18 * view.zoom}px`,
          backgroundPosition: `${view.x}px ${view.y}px`,
          bgcolor: 'background.default',
          cursor: 'grab',
          '&:active': { cursor: 'grabbing' },
        }}
      >
        <Box
          sx={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: world.width,
            height: world.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
            transformOrigin: '0 0',
          }}
        >
          {laneBands.map((band, index) => (
            <Box
              key={band.id}
              sx={{
                position: 'absolute',
                left: 0,
                top: band.top,
                width: world.maxX,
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
                sx={{ position: 'absolute', left: 16, top: 38, width: LANE_LABEL_WIDTH - 24 }}
              >
                {displayStages.filter((stage) => stage.laneId === band.id).length} 个节点
              </Typography>
            </Box>
          ))}

          <svg
            width={world.width}
            height={world.height}
            viewBox={`${world.minX} ${world.minY} ${world.width} ${world.height}`}
            style={{
              position: 'absolute',
              left: world.minX,
              top: world.minY,
              overflow: 'visible',
              pointerEvents: 'none',
            }}
          >
            <defs>
              <marker
                id="wf-readonly-arrow"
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
            {edges.map((edge) => {
              const from = positions.get(edge.from)!
              const to = positions.get(edge.to)!
              const fromStage = displayStages.find((stage) => stage.key === edge.from)!
              const toStage = displayStages.find((stage) => stage.key === edge.to)!
              const { d } = portEdgeGeometry(
                from,
                to,
                sizeOf(fromStage),
                sizeOf(toStage),
                edge.branch === 'true' ? -18 : edge.branch === 'false' ? 18 : 0,
              )
              const status = statusOf?.(edge.to)
              const color =
                edge.branch === 'true'
                  ? theme.palette.success.main
                  : edge.branch === 'false'
                    ? theme.palette.error.main
                    : statusColor(status)
              return (
                <path
                  key={`${edge.from}:${edge.to}:${edge.branch || 'default'}`}
                  d={d}
                  stroke={color}
                  strokeWidth={status === 'running' ? 2.2 : 1.8}
                  fill="none"
                  markerEnd="url(#wf-readonly-arrow)"
                  strokeDasharray={status === 'running' ? '7 5' : undefined}
                  style={
                    status === 'running' ? { animation: 'fuxDash 0.9s linear infinite' } : undefined
                  }
                  vectorEffect="non-scaling-stroke"
                />
              )
            })}
          </svg>

          {displayStages.map((stage, index) => {
            const position = stagePos(stage, index)
            const size = sizeOf(stage)
            const agentName = agents.find((agent) => agent.id === stage.agentId)?.name || '未绑定'
            const projectName =
              projects.find((project) => project.id === stage.projectId)?.name || '继承主项目'
            const status = statusOf?.(stage.key)
            const subworkflow = stage.kind === 'workflow'
            const condition = stage.kind === 'condition'
            const snapshot = subworkflow ? snapshotOfStage(stage, workflows) : null
            const hasIncoming =
              stage.dependsOn.length > 0 ||
              displayStages.some(
                (source) =>
                  source.kind === 'condition' &&
                  Object.values(source.cases || {}).includes(stage.key),
              )
            return (
              <Paper
                key={stage.key}
                elevation={0}
                data-node={stage.key}
                role="button"
                tabIndex={0}
                onClick={(event) => {
                  event.stopPropagation()
                  onNodeClick(stage)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onNodeClick(stage)
                  }
                }}
                sx={{
                  position: 'absolute',
                  left: position.x,
                  top: position.y,
                  width: size.width,
                  height: size.height,
                  p: 1.5,
                  borderRadius: 1,
                  cursor: 'pointer',
                  userSelect: 'none',
                  border: '2px solid',
                  borderColor:
                    selected === stage.key
                      ? 'primary.main'
                      : status === 'running'
                        ? 'primary.main'
                        : status === 'succeeded' || status === 'finished'
                          ? 'success.main'
                          : status === 'failed' || status === 'cancelled'
                            ? 'error.main'
                            : condition
                              ? 'secondary.main'
                              : subworkflow
                                ? 'info.main'
                                : 'divider',
                  boxShadow: selected === stage.key ? '0 5px 18px rgba(10,11,8,0.16)' : 'none',
                  bgcolor:
                    status === 'running'
                      ? 'action.selected'
                      : subworkflow
                        ? 'background.default'
                        : 'background.paper',
                  ...(status === 'running'
                    ? {
                        animation: 'fuxNodePulse 1.8s ease-in-out infinite',
                        willChange: 'box-shadow',
                      }
                    : {}),
                  '&:focus-visible': {
                    outline: '2px solid',
                    outlineColor: 'primary.main',
                    outlineOffset: 3,
                  },
                }}
              >
                <Stack direction="row" spacing={0.75} alignItems="center">
                  {subworkflow ? (
                    <AccountTreeIcon sx={{ fontSize: 15, color: 'info.main' }} />
                  ) : condition ? (
                    <CallSplitIcon sx={{ fontSize: 15, color: 'secondary.main' }} />
                  ) : (
                    <PsychologyIcon sx={{ fontSize: 15, color: 'primary.main' }} />
                  )}
                  <Typography variant="body2" fontWeight={700} noWrap sx={{ flexGrow: 1 }}>
                    {stage.name || stage.key}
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
                      sx={{ height: 18, fontSize: 10 }}
                    />
                  )}
                </Stack>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  display="block"
                  noWrap
                  sx={{ mt: 0.35, fontFamily: MONO_FONT }}
                >
                  {stage.key}
                </Typography>

                {subworkflow ? (
                  <SubworkflowBody
                    snapshot={snapshot}
                    expanded={!!stage.expanded}
                    statusOf={statusOf}
                    parentKey={stage.key}
                  />
                ) : (
                  <>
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
                      {condition && (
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
                      {stage.when && (
                        <Chip
                          size="small"
                          label={stage.when}
                          color="warning"
                          variant="outlined"
                          sx={{ height: 20, fontSize: 10 }}
                        />
                      )}
                      {stage.maxRetries != null && stage.maxRetries !== 2 && (
                        <Chip
                          size="small"
                          label={`重试 ${stage.maxRetries}`}
                          variant="outlined"
                          sx={{ height: 20, fontSize: 10 }}
                        />
                      )}
                    </Stack>
                    {metaOf?.(stage.key) && (
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        display="block"
                        noWrap
                        sx={{ mt: 0.5 }}
                      >
                        {metaOf(stage.key)}
                      </Typography>
                    )}
                  </>
                )}
              </Paper>
            )
          })}

          {displayStages.length === 0 && (
            <Box
              sx={{
                position: 'absolute',
                inset: 0,
                display: 'grid',
                placeItems: 'center',
                pointerEvents: 'none',
              }}
            >
              <Typography color="text.secondary">工作流还没有节点</Typography>
            </Box>
          )}
        </Box>

        <Box
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          sx={{
            position: 'absolute',
            right: 12,
            bottom: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 0.25,
            bgcolor: 'background.paper',
            border: '1px solid',
            borderColor: 'divider',
            borderRadius: 1,
            px: 0.5,
            py: 0.25,
            boxShadow: '0 3px 12px rgba(10,11,8,0.12)',
          }}
        >
          <Tooltip title="缩小">
            <IconButton size="small" onClick={() => zoomAt(1 / 1.2)}>
              <ZoomOutIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
          <Typography
            variant="caption"
            sx={{ minWidth: 40, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}
          >
            {Math.round(view.zoom * 100)}%
          </Typography>
          <Tooltip title="放大">
            <IconButton size="small" onClick={() => zoomAt(1.2)}>
              <ZoomInIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
          <Tooltip title="适应画布">
            <IconButton size="small" onClick={() => fitTo(displayStages)}>
              <FitScreenIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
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
