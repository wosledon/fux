import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  Button,
  Chip,
  IconButton,
  Menu,
  MenuItem,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material'
import { alpha, useTheme } from '@mui/material/styles'
import AddIcon from '@mui/icons-material/Add'
import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh'
import CallSplitIcon from '@mui/icons-material/CallSplit'
import FitScreenIcon from '@mui/icons-material/FitScreen'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import PsychologyIcon from '@mui/icons-material/Psychology'
import ZoomInIcon from '@mui/icons-material/ZoomIn'
import ZoomOutIcon from '@mui/icons-material/ZoomOut'
import ViewWeekIcon from '@mui/icons-material/ViewWeek'
import type {
  Agent,
  Project,
  Workflow,
  WorkflowLane,
  WorkflowStage,
  WorkflowStageKind,
} from '../api'
import { MONO_FONT } from '../theme'
import {
  LANE_LABEL_WIDTH,
  autoLayout,
  laneLayout,
  portEdgeGeometry,
  reaches,
  stagePos,
  stageSize,
} from './WorkflowCanvas'
import { SubworkflowBody, snapshotOfStage } from './WorkflowPreview'

type Props = {
  stages: WorkflowStage[]
  lanes: WorkflowLane[]
  workflows: Workflow[]
  agents: Agent[]
  projects: Project[]
  selected: string | null
  onChange: (next: WorkflowStage[]) => void
  onSelect: (key: string | null) => void
  onAddNode: (kind: WorkflowStageKind, sourceKey?: string, branch?: 'true' | 'false') => void
}

type ConnectionDrag = {
  from: string
  branch?: 'true' | 'false'
  start: { x: number; y: number }
  pointerStart: { x: number; y: number }
  current: { x: number; y: number }
  target: string | null
  valid: boolean
  dragging: boolean
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const MIN_ZOOM = 0.35
const MAX_ZOOM = 2.2
const branchOffset = (branch?: 'true' | 'false') =>
  branch === 'true' ? -18 : branch === 'false' ? 18 : 0

/** 自由拖拽时使用圆角正交路径，避免贝塞尔曲线在反向拖动时绕成环。 */
function previewPath(start: { x: number; y: number }, end: { x: number; y: number }) {
  const dy = end.y - start.y
  if (Math.abs(dy) < 1) return `M ${start.x} ${start.y} L ${end.x} ${end.y}`
  const lead = 56
  const elbowX = start.x + lead
  if (Math.abs(end.x - elbowX) < 1) {
    return `M ${start.x} ${start.y} L ${elbowX} ${start.y} L ${elbowX} ${end.y} L ${end.x} ${end.y}`
  }
  const midX = elbowX + (end.x - elbowX) / 2
  const radius = Math.max(0, Math.min(12, Math.abs(end.x - elbowX) / 2, Math.abs(dy) / 2))
  const directionX = end.x >= elbowX ? 1 : -1
  const directionY = dy >= 0 ? 1 : -1
  return `M ${start.x} ${start.y} L ${midX - directionX * radius} ${start.y} Q ${midX} ${start.y} ${midX} ${start.y + directionY * radius} L ${midX} ${end.y - directionY * radius} Q ${midX} ${end.y} ${midX + directionX * radius} ${end.y} L ${end.x} ${end.y}`
}

export default function WorkflowCanvasEditor({
  stages,
  lanes,
  workflows,
  agents,
  projects,
  selected,
  onChange,
  onSelect,
  onAddNode,
}: Props) {
  const theme = useTheme()
  const canvasRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ key: string; dx: number; dy: number; moved: boolean } | null>(null)
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(
    null,
  )
  const suppressNodeClickRef = useRef(false)
  const suppressCanvasClickRef = useRef(false)
  const fittedRef = useRef(false)
  const userMovedRef = useRef(false)
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 })
  const viewRef = useRef(view)
  const stagesRef = useRef(stages)
  const [connection, setConnection] = useState<ConnectionDrag | null>(null)
  const connectionRef = useRef<ConnectionDrag | null>(null)
  const [hint, setHint] = useState('')
  const [addMenu, setAddMenu] = useState<{
    key: string
    branch?: 'true' | 'false'
    anchorEl: HTMLElement
  } | null>(null)

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>()
    stages.forEach((stage, index) => map.set(stage.key, stagePos(stage, index)))
    return map
  }, [stages])

  const laneBands = useMemo(() => laneLayout(lanes, stages), [lanes, stages])
  const world = useMemo(() => {
    const points = stages.map((stage, index) => ({
      ...stagePos(stage, index),
      ...stageSize(stage),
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
    return { minX, minY, width: maxX - minX, height: maxY - minY }
  }, [laneBands, stages])

  const updateView = useCallback((next: { x: number; y: number; zoom: number }) => {
    viewRef.current = next
    setView(next)
  }, [])

  const updateConnection = useCallback((next: ConnectionDrag | null) => {
    connectionRef.current = next
    setConnection(next)
  }, [])

  useEffect(() => {
    stagesRef.current = stages
  }, [stages])

  const toWorld = useCallback((clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect()
    const current = viewRef.current
    return {
      x: (clientX - (rect?.left || 0) - current.x) / current.zoom,
      y: (clientY - (rect?.top || 0) - current.y) / current.zoom,
    }
  }, [])

  const zoomAt = useCallback(
    (factor: number, mx?: number, my?: number) => {
      const rect = canvasRef.current?.getBoundingClientRect()
      const px = mx ?? (rect ? rect.width / 2 : 0)
      const py = my ?? (rect ? rect.height / 2 : 0)
      const current = viewRef.current
      const zoom = clamp(current.zoom * factor, MIN_ZOOM, MAX_ZOOM)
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
        ...stageSize(stage),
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
        MIN_ZOOM,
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
    if (fittedRef.current || stages.length === 0) return
    fittedRef.current = true
    const frame = requestAnimationFrame(() => fitTo(stages))
    return () => cancelAnimationFrame(frame)
  }, [fitTo, stages])

  useEffect(() => {
    const element = canvasRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!userMovedRef.current && stagesRef.current.length > 0) fitTo(stagesRef.current)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [fitTo])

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

  const applyConnection = useCallback(
    (candidate: ConnectionDrag) => {
      if (!candidate.target || !candidate.valid) return false
      const list = stagesRef.current
      if (candidate.branch) {
        onChange(
          list.map((stage) =>
            stage.key === candidate.from
              ? {
                  ...stage,
                  cases: { ...(stage.cases || {}), [candidate.branch!]: candidate.target! },
                }
              : stage,
          ),
        )
      } else {
        const target = list.find((stage) => stage.key === candidate.target)
        if (!target || target.dependsOn.includes(candidate.from)) return false
        onChange(
          list.map((stage) =>
            stage.key === candidate.target
              ? { ...stage, dependsOn: [...stage.dependsOn, candidate.from] }
              : stage,
          ),
        )
      }
      return true
    },
    [onChange],
  )

  const targetAtPoint = (point: { x: number; y: number }) => {
    const padding = 18
    for (let index = stagesRef.current.length - 1; index >= 0; index--) {
      const stage = stagesRef.current[index]
      const position = stagePos(stage, index)
      const size = stageSize(stage)
      if (
        point.x >= position.x - padding &&
        point.x <= position.x + size.width + padding &&
        point.y >= position.y - padding &&
        point.y <= position.y + size.height + padding
      ) {
        return stage.key
      }
    }
    return null
  }

  const moveConnection = (event: React.PointerEvent) => {
    const current = connectionRef.current
    if (!current) return
    event.stopPropagation()
    const point = toWorld(event.clientX, event.clientY)
    const rawTarget = targetAtPoint(point)
    const target = rawTarget === current.from ? null : rawTarget
    const valid = !!target && !reaches(stagesRef.current, current.from, target)
    const dragging =
      current.dragging ||
      Math.hypot(event.clientX - current.pointerStart.x, event.clientY - current.pointerStart.y) > 4
    updateConnection({ ...current, current: point, target, valid, dragging })
    const targetStage = stagesRef.current.find((stage) => stage.key === target)
    if (!target) setHint('拖到目标节点，或点击目标节点完成连线')
    else if (!valid) setHint('不能这样连：会形成循环依赖')
    else
      setHint(
        dragging
          ? `松开连接到「${targetStage?.name || target}」`
          : `点击「${targetStage?.name || target}」完成连线`,
      )
  }

  const endConnection = (event: React.PointerEvent) => {
    const current = connectionRef.current
    if (!current) return
    event.stopPropagation()
    const point = toWorld(event.clientX, event.clientY)
    const rawTarget = targetAtPoint(point)
    const target = rawTarget === current.from ? null : rawTarget
    const candidate = {
      ...current,
      current: point,
      target,
      valid: !!target && !reaches(stagesRef.current, current.from, target),
      dragging: true,
    }
    if (!current.dragging) {
      setHint('已选择起点，点击目标节点完成连线；点击空白处取消')
    } else if (candidate.target && candidate.valid) {
      applyConnection(candidate)
      setHint('')
      updateConnection(null)
    } else if (candidate.target) {
      setHint('不能这样连：会形成循环依赖')
      updateConnection(null)
    } else {
      setHint('')
      updateConnection(null)
    }
    try {
      ;(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId)
    } catch {
      /* ignore */
    }
  }

  const cancelConnection = (event: React.PointerEvent) => {
    event.stopPropagation()
    updateConnection(null)
    setHint('')
  }

  const outputPortPoint = (key: string, branch?: 'true' | 'false') => {
    const stage = stagesRef.current.find((candidate) => candidate.key === key)
    const position = positions.get(key)
    if (!stage || !position) return null
    const size = stageSize(stage)
    return {
      x: position.x + size.width,
      y: position.y + size.height / 2 + branchOffset(branch),
    }
  }

  const startConnection = (
    event: React.PointerEvent | React.KeyboardEvent,
    key: string,
    branch?: 'true' | 'false',
  ) => {
    event.stopPropagation()
    event.preventDefault()
    const start = outputPortPoint(key, branch)
    if (!start) return
    const point =
      'clientX' in event ? toWorld(event.clientX, event.clientY) : outputPortPoint(key, branch)!
    const rect = canvasRef.current?.getBoundingClientRect()
    const currentView = viewRef.current
    updateConnection({
      from: key,
      branch,
      start,
      pointerStart:
        'clientX' in event
          ? { x: event.clientX, y: event.clientY }
          : {
              x: (rect?.left || 0) + currentView.x + start.x * currentView.zoom,
              y: (rect?.top || 0) + currentView.y + start.y * currentView.zoom,
            },
      current: point,
      target: null,
      valid: false,
      dragging: false,
    })
    setHint('拖到目标节点，或点击目标节点完成连线')
    if ('pointerId' in event) {
      try {
        ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      } catch {
        /* ignore */
      }
    }
  }

  const onNodeDown = (event: React.PointerEvent, stage: WorkflowStage) => {
    if (event.button !== 0 || connectionRef.current) return
    event.stopPropagation()
    suppressNodeClickRef.current = false
    const position = positions.get(stage.key)
    if (!position) return
    const point = toWorld(event.clientX, event.clientY)
    dragRef.current = {
      key: stage.key,
      dx: point.x - position.x,
      dy: point.y - position.y,
      moved: false,
    }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }

  const onNodeMove = (event: React.PointerEvent) => {
    const drag = dragRef.current
    if (!drag) return
    event.stopPropagation()
    const point = toWorld(event.clientX, event.clientY)
    const stage = stagesRef.current.find((candidate) => candidate.key === drag.key)
    const current = positions.get(drag.key)
    if (!stage || !current) return
    const size = stageSize(stage)
    let x = Math.round((point.x - drag.dx) / 8) * 8
    let y = Math.round((point.y - drag.dy) / 8) * 8
    let laneId = stage.laneId
    if (laneBands.length > 0) {
      x = Math.max(LANE_LABEL_WIDTH + 16, x)
      const centerY = y + size.height / 2
      const band = laneBands.find(
        (candidate) => centerY >= candidate.top && centerY <= candidate.top + candidate.height,
      )
      if (band) {
        laneId = band.id
        y = Math.max(band.top + 48, Math.min(band.top + band.height - size.height - 24, y))
      }
    }
    if (current.x === x && current.y === y && stage.laneId === laneId) return
    drag.moved = true
    userMovedRef.current = true
    onChange(
      stagesRef.current.map((candidate) =>
        candidate.key === drag.key ? { ...candidate, x, y, laneId } : candidate,
      ),
    )
  }

  const onNodeUp = (event: React.PointerEvent) => {
    event.stopPropagation()
    if (dragRef.current?.moved) suppressNodeClickRef.current = true
    dragRef.current = null
    try {
      ;(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId)
    } catch {
      /* ignore */
    }
  }

  const onNodeClick = (stage: WorkflowStage) => {
    if (suppressNodeClickRef.current) {
      suppressNodeClickRef.current = false
      return
    }
    const current = connectionRef.current
    if (current) {
      if (current.from === stage.key) {
        updateConnection(null)
        setHint('')
        return
      }
      const valid = !reaches(stagesRef.current, current.from, stage.key)
      if (valid && applyConnection({ ...current, target: stage.key, valid, dragging: true })) {
        updateConnection(null)
        setHint('')
      } else {
        setHint('不能这样连：会形成循环依赖')
      }
      return
    }
    onSelect(stage.key)
  }

  const onCanvasDown = (event: React.PointerEvent) => {
    if (event.button !== 0 || connectionRef.current) return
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
    if (connectionRef.current) {
      updateConnection(null)
      setHint('')
      return
    }
    onSelect(null)
  }

  const edges: { from: string; to: string; branch?: 'true' | 'false' }[] = []
  for (const stage of stages) {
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

  const removeEdge = (edge: { from: string; to: string; branch?: 'true' | 'false' }) => {
    onChange(
      stages.map((stage) => {
        if (edge.branch) {
          if (stage.key !== edge.from) return stage
          const cases = { ...(stage.cases || {}) }
          delete cases[edge.branch]
          return { ...stage, cases }
        }
        if (stage.key !== edge.to) return stage
        return {
          ...stage,
          dependsOn: stage.dependsOn.filter((dependency) => dependency !== edge.from),
        }
      }),
    )
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 420 }}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 1.5,
          py: 1,
          borderBottom: '1px solid',
          borderColor: 'divider',
          bgcolor: 'background.paper',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <Button size="small" startIcon={<PsychologyIcon />} onClick={() => onAddNode('agent')}>
          智能体节点
        </Button>
        <Button size="small" startIcon={<CallSplitIcon />} onClick={() => onAddNode('condition')}>
          逻辑节点
        </Button>
        <Button
          size="small"
          startIcon={<AccountTreeIcon />}
          disabled={workflows.length === 0}
          onClick={() => onAddNode('workflow')}
        >
          子工作流
        </Button>
        <Button
          size="small"
          startIcon={<AutoFixHighIcon />}
          onClick={() => {
            const next = autoLayout(stages, lanes)
            onChange(next)
            requestAnimationFrame(() => fitTo(next))
          }}
        >
          自动布局
        </Button>
        <Box sx={{ flexGrow: 1 }} />
        <Typography
          variant="caption"
          color={hint.includes('不能') ? 'error' : 'text.secondary'}
          sx={{ maxWidth: { xs: '100%', lg: 420 }, textAlign: { xs: 'left', lg: 'right' } }}
        >
          {hint || '拖动节点摆放 · 拖动画布平移 · 滚轮缩放 · 从输出端口连接到下游'}
        </Typography>
      </Box>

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
          cursor: connection ? 'crosshair' : 'grab',
          '&:active': { cursor: connection ? 'crosshair' : 'grabbing' },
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
                width: world.minX + world.width,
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
                {stages.filter((stage) => stage.laneId === band.id).length} 个节点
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
                id="wf-edit-arrow"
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
              const fromStage = stages.find((stage) => stage.key === edge.from)!
              const toStage = stages.find((stage) => stage.key === edge.to)!
              const { d, labelX, labelY } = portEdgeGeometry(
                from,
                to,
                stageSize(fromStage),
                stageSize(toStage),
                branchOffset(edge.branch),
              )
              const color =
                edge.branch === 'true'
                  ? theme.palette.success.main
                  : edge.branch === 'false'
                    ? theme.palette.error.main
                    : theme.palette.text.secondary
              return (
                <g key={`${edge.from}:${edge.to}:${edge.branch || 'default'}`}>
                  <path
                    d={d}
                    stroke={color}
                    strokeWidth={1.8}
                    fill="none"
                    markerEnd="url(#wf-edit-arrow)"
                    vectorEffect="non-scaling-stroke"
                    style={{ pointerEvents: 'none' }}
                  />
                  <path
                    d={d}
                    data-edge={`${edge.from}:${edge.to}:${edge.branch || 'default'}`}
                    stroke="transparent"
                    strokeWidth={16}
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                    style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation()
                      removeEdge(edge)
                    }}
                  >
                    <title>
                      点击删除{edge.branch ? ` ${edge.branch.toUpperCase()} 分支` : '依赖'}{' '}
                      {edge.from} → {edge.to}
                    </title>
                  </path>
                  {edge.branch && (
                    <g transform={`translate(${labelX}, ${labelY})`}>
                      <rect x={-14} y={-9} width={28} height={18} rx={9} fill={color} />
                      <text
                        x={0}
                        y={3.5}
                        textAnchor="middle"
                        fontSize={9}
                        fontWeight={700}
                        fill="#fff"
                      >
                        {edge.branch.toUpperCase()}
                      </text>
                    </g>
                  )}
                </g>
              )
            })}
            {connection &&
              (() => {
                const sourceStage = stages.find((stage) => stage.key === connection.from)
                const source = positions.get(connection.from)
                if (!sourceStage || !source) return null
                const targetStage = connection.target
                  ? stages.find((stage) => stage.key === connection.target)
                  : null
                const target = targetStage ? positions.get(targetStage.key) : null
                const preview =
                  target && targetStage
                    ? portEdgeGeometry(
                        source,
                        target,
                        stageSize(sourceStage),
                        stageSize(targetStage),
                        branchOffset(connection.branch),
                      )
                    : {
                        d: previewPath(connection.start, connection.current),
                      }
                const color = connection.target
                  ? connection.valid
                    ? theme.palette.success.main
                    : theme.palette.error.main
                  : theme.palette.primary.main
                return (
                  <>
                    <path
                      d={preview.d}
                      stroke={color}
                      strokeWidth={2}
                      fill="none"
                      strokeDasharray={target ? undefined : '6 4'}
                      markerEnd="url(#wf-edit-arrow)"
                      vectorEffect="non-scaling-stroke"
                      opacity={0.9}
                    />
                    {!target && (
                      <circle
                        cx={connection.current.x}
                        cy={connection.current.y}
                        r={4}
                        fill={color}
                        stroke={theme.palette.background.paper}
                        strokeWidth={2}
                      />
                    )}
                  </>
                )
              })()}
          </svg>

          {stages.map((stage, index) => {
            const position = stagePos(stage, index)
            const agentName = agents.find((agent) => agent.id === stage.agentId)?.name || '未绑定'
            const projectName =
              projects.find((project) => project.id === stage.projectId)?.name || '继承主项目'
            const isSelected = selected === stage.key
            const isSource = connection?.from === stage.key
            const isTarget = connection?.target === stage.key
            const targetValid = isTarget && connection?.valid
            const hasIncoming =
              stage.dependsOn.length > 0 ||
              stages.some(
                (source) =>
                  source.kind === 'condition' &&
                  Object.values(source.cases || {}).includes(stage.key),
              )
            const condition = stage.kind === 'condition'
            const subworkflow = stage.kind === 'workflow'
            const size = stageSize(stage)
            const snapshot = subworkflow ? snapshotOfStage(stage, workflows) : null
            return (
              <Paper
                key={stage.key}
                elevation={0}
                data-node={stage.key}
                role="button"
                tabIndex={0}
                onPointerDown={(event) => onNodeDown(event, stage)}
                onPointerMove={onNodeMove}
                onPointerUp={onNodeUp}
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
                  pr: 2.5,
                  borderRadius: 1,
                  userSelect: 'none',
                  touchAction: 'none',
                  cursor: connection ? 'crosshair' : 'grab',
                  border: '2px solid',
                  borderColor: isTarget
                    ? targetValid
                      ? 'success.main'
                      : 'error.main'
                    : isSource
                      ? 'warning.main'
                      : isSelected
                        ? 'primary.main'
                        : condition
                          ? 'secondary.main'
                          : subworkflow
                            ? 'info.main'
                            : 'divider',
                  boxShadow: isTarget
                    ? `0 0 0 5px ${alpha(
                        targetValid ? theme.palette.success.main : theme.palette.error.main,
                        0.16,
                      )}`
                    : isSelected
                      ? '0 5px 18px rgba(10,11,8,0.16)'
                      : 'none',
                  bgcolor: isTarget
                    ? alpha(
                        targetValid ? theme.palette.success.main : theme.palette.error.main,
                        0.06,
                      )
                    : condition || subworkflow
                      ? 'background.default'
                      : 'background.paper',
                  '&:hover': { borderColor: isSelected ? 'primary.main' : 'text.secondary' },
                  '&:focus-visible': {
                    outline: '2px solid',
                    outlineColor: 'primary.main',
                    outlineOffset: 3,
                  },
                  '&:active': { cursor: connection ? 'crosshair' : 'grabbing' },
                }}
              >
                {(['left', 'top', 'bottom'] as const).map((side) => (
                  <Box
                    key={side}
                    data-input-port={`${stage.key}:${side}`}
                    aria-hidden
                    sx={{
                      position: 'absolute',
                      width: side === 'left' ? 14 : 12,
                      height: side === 'left' ? 14 : 12,
                      borderRadius: '50%',
                      bgcolor: isTarget
                        ? targetValid
                          ? 'success.main'
                          : 'error.main'
                        : 'background.paper',
                      border: '2px solid',
                      borderColor: isTarget
                        ? targetValid
                          ? 'success.main'
                          : 'error.main'
                        : connection
                          ? 'primary.main'
                          : 'text.secondary',
                      zIndex: 4,
                      pointerEvents: 'none',
                      opacity: connection ? 1 : side === 'left' ? 0.7 : 0.45,
                      ...(side === 'left'
                        ? { left: -7, top: '50%', transform: 'translateY(-50%)' }
                        : side === 'top'
                          ? { top: -7, left: '50%', transform: 'translateX(-50%)' }
                          : { bottom: -7, left: '50%', transform: 'translateX(-50%)' }),
                    }}
                  />
                ))}
                <Stack direction="row" spacing={0.75} alignItems="center">
                  {condition ? (
                    <CallSplitIcon sx={{ fontSize: 15, color: 'secondary.main' }} />
                  ) : subworkflow ? (
                    <AccountTreeIcon sx={{ fontSize: 15, color: 'info.main' }} />
                  ) : (
                    <PsychologyIcon sx={{ fontSize: 15, color: 'primary.main' }} />
                  )}
                  <Typography variant="body2" fontWeight={700} noWrap sx={{ flexGrow: 1 }}>
                    {stage.name || stage.key}
                  </Typography>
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
                    parentKey={stage.key}
                  />
                ) : (
                  <>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      display="block"
                      noWrap
                      sx={{ mt: 0.75 }}
                    >
                      {condition ? conditionSummary(stage) : `${agentName} · ${projectName}`}
                    </Typography>
                    <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mt: 0.75 }}>
                      <Chip
                        size="small"
                        variant="outlined"
                        label={hasIncoming ? `${stage.dependsOn.length} 个上游` : '入口节点'}
                        sx={{ height: 20, fontSize: 10 }}
                      />
                      {stage.maxRetries != null && stage.maxRetries !== 2 && (
                        <Chip
                          size="small"
                          variant="outlined"
                          label={`重试 ${stage.maxRetries}`}
                          sx={{ height: 20, fontSize: 10 }}
                        />
                      )}
                    </Stack>
                  </>
                )}

                <Tooltip title={condition ? '添加下游节点' : '在节点后添加节点'} arrow>
                  <Box
                    role="button"
                    tabIndex={0}
                    aria-label={condition ? '添加逻辑分支下游' : '添加下游节点'}
                    onPointerDown={(event) => {
                      event.stopPropagation()
                      event.preventDefault()
                      setAddMenu({ key: stage.key, anchorEl: event.currentTarget })
                    }}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setAddMenu({ key: stage.key, anchorEl: event.currentTarget })
                      }
                    }}
                    sx={{
                      position: 'absolute',
                      right: -10,
                      top: -10,
                      width: 22,
                      height: 22,
                      borderRadius: '50%',
                      bgcolor: 'background.paper',
                      border: '1px solid',
                      borderColor: 'divider',
                      color: 'text.secondary',
                      display: 'grid',
                      placeItems: 'center',
                      zIndex: 7,
                      cursor: 'pointer',
                      boxShadow: '0 2px 6px rgba(10,11,8,0.12)',
                      '&:hover': { borderColor: 'primary.main', color: 'primary.main' },
                    }}
                  >
                    <AddIcon sx={{ fontSize: 13 }} />
                  </Box>
                </Tooltip>

                {(condition ? (['true', 'false'] as const) : [undefined]).map((branch) => {
                  const color =
                    branch === 'true'
                      ? 'success.main'
                      : branch === 'false'
                        ? 'error.main'
                        : 'primary.main'
                  return (
                    <Tooltip
                      key={branch || 'default'}
                      title={
                        branch
                          ? `从 ${stage.name || stage.key} 拖出 ${branch.toUpperCase()} 分支`
                          : `从 ${stage.name || stage.key} 拖出依赖`
                      }
                      arrow
                    >
                      <Box
                        role="button"
                        tabIndex={0}
                        aria-label={
                          branch
                            ? `从 ${stage.name || stage.key} 拖出 ${branch.toUpperCase()} 分支`
                            : `从 ${stage.name || stage.key} 拖出依赖`
                        }
                        data-output-port={`${stage.key}:${branch || 'default'}`}
                        onPointerDown={(event) => startConnection(event, stage.key, branch)}
                        onPointerMove={moveConnection}
                        onPointerUp={endConnection}
                        onPointerCancel={cancelConnection}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            startConnection(event, stage.key, branch)
                          }
                        }}
                        onClick={(event) => event.stopPropagation()}
                        sx={{
                          position: 'absolute',
                          right: branch ? -10 : -8,
                          top: `calc(50% + ${branchOffset(branch)}px)`,
                          width: branch ? 20 : 16,
                          height: branch ? 20 : 16,
                          borderRadius: '50%',
                          bgcolor: color,
                          border: '2px solid',
                          borderColor: 'background.paper',
                          transform: 'translateY(-50%)',
                          zIndex: 6,
                          cursor: 'crosshair',
                          display: 'grid',
                          placeItems: 'center',
                          boxShadow: '0 1px 5px rgba(0,0,0,.2)',
                          transition: 'transform .12s ease',
                          '&:hover': { transform: 'translateY(-50%) scale(1.15)' },
                        }}
                      >
                        {branch && (
                          <Typography
                            sx={{
                              fontSize: 8.5,
                              fontWeight: 800,
                              lineHeight: 1,
                              color: '#fff',
                            }}
                          >
                            {branch === 'true' ? 'T' : 'F'}
                          </Typography>
                        )}
                      </Box>
                    </Tooltip>
                  )
                })}
              </Paper>
            )
          })}
        </Box>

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
            <Paper variant="outlined" sx={{ p: 4, textAlign: 'center', pointerEvents: 'auto' }}>
              <Typography variant="subtitle1" fontWeight={700}>
                从第一个节点开始
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75, mb: 2 }}>
                添加智能体执行节点，再用逻辑节点拆分条件分支。
              </Typography>
              <Stack direction="row" spacing={1} justifyContent="center">
                <Button
                  variant="contained"
                  startIcon={<PsychologyIcon />}
                  onClick={() => onAddNode('agent')}
                >
                  智能体节点
                </Button>
                <Button
                  variant="outlined"
                  startIcon={<CallSplitIcon />}
                  onClick={() => onAddNode('condition')}
                >
                  逻辑节点
                </Button>
              </Stack>
            </Paper>
          </Box>
        )}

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
            <IconButton size="small" onClick={() => fitTo(stages)}>
              <FitScreenIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>

      <Menu
        anchorEl={addMenu?.anchorEl}
        open={!!addMenu}
        onClose={() => setAddMenu(null)}
        anchorOrigin={{ vertical: 'center', horizontal: 'left' }}
        transformOrigin={{ vertical: 'center', horizontal: 'right' }}
      >
        <MenuItem
          onClick={() => {
            if (addMenu) onAddNode('agent', addMenu.key)
            setAddMenu(null)
          }}
          sx={{ gap: 1.25 }}
        >
          <PsychologyIcon fontSize="small" color="primary" />
          添加智能体节点
        </MenuItem>
        {stages.find((stage) => stage.key === addMenu?.key)?.kind === 'condition' && (
          <Fragment>
            <MenuItem
              onClick={() => {
                if (addMenu) onAddNode('agent', addMenu.key, 'true')
                setAddMenu(null)
              }}
              sx={{ gap: 1.25 }}
            >
              <AddIcon fontSize="small" color="success" />
              添加 TRUE 分支节点
            </MenuItem>
            <MenuItem
              onClick={() => {
                if (addMenu) onAddNode('agent', addMenu.key, 'false')
                setAddMenu(null)
              }}
              sx={{ gap: 1.25 }}
            >
              <AddIcon fontSize="small" color="error" />
              添加 FALSE 分支节点
            </MenuItem>
          </Fragment>
        )}
        <MenuItem
          onClick={() => {
            if (addMenu) onAddNode('condition', addMenu.key)
            setAddMenu(null)
          }}
          sx={{ gap: 1.25 }}
        >
          <CallSplitIcon fontSize="small" color="secondary" />
          添加逻辑节点
        </MenuItem>
      </Menu>
    </Box>
  )
}

function conditionSummary(stage: WorkflowStage): string {
  const condition = stage.condition
  if (!condition?.left) return '未配置判断条件'
  const op =
    ({ eq: '=', neq: '≠', contains: '包含', exists: '存在' } as Record<string, string>)[
      condition.op
    ] || condition.op
  return condition.op === 'exists'
    ? `${condition.left} 存在`
    : `${condition.left} ${op} ${condition.right || ''}`
}
