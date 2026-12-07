import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box,
  Typography,
  Chip,
  IconButton,
  Tabs,
  Tab,
  TextField,
  Button,
  Divider,
  Alert,
  Paper,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Link,
  Tooltip,
  CircularProgress,
  LinearProgress,
  Collapse,
} from '@mui/material'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import SendIcon from '@mui/icons-material/Send'
import OpenInNewIcon from '@mui/icons-material/OpenInNew'
import RefreshIcon from '@mui/icons-material/Refresh'
import SmartToyIcon from '@mui/icons-material/SmartToy'
import BuildIcon from '@mui/icons-material/Build'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import CancelIcon from '@mui/icons-material/Cancel'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import RateReviewIcon from '@mui/icons-material/RateReview'
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined'
import ListAltOutlinedIcon from '@mui/icons-material/ListAltOutlined'
import AutorenewIcon from '@mui/icons-material/Autorenew'
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked'
import LinkOutlinedIcon from '@mui/icons-material/LinkOutlined'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import SwapHorizIcon from '@mui/icons-material/SwapHoriz'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import ExpandLessIcon from '@mui/icons-material/ExpandLess'
import UnfoldMoreIcon from '@mui/icons-material/UnfoldMore'
import UnfoldLessIcon from '@mui/icons-material/UnfoldLess'
import PsychologyOutlinedIcon from '@mui/icons-material/PsychologyOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import SaveAltIcon from '@mui/icons-material/SaveAlt'
import {
  get,
  post,
  taskEventsUrl,
  parseJson,
  STATUS_LABEL,
  STAGE_LABEL,
  STAGE_COLOR,
  type Task,
  type Run,
  type Project,
  type Envelope,
  type Workflow,
  type WorkflowLane,
  type WorkflowStage,
  type Delivery,
  type Agent,
} from '../api'
import type { WsCtx } from './WorkspaceLayout'
import {
  EmptyState,
  PersonAvatar,
  StatusChip,
  Markdown,
  ToolRow,
  toolDetail,
  useToast,
  type ToolCallView,
} from '../ui'
import WorkflowCanvas, { autoLayout, laneLayout, NODE_H_STATUS, stageSize } from './WorkflowCanvas'
import { alpha, useTheme } from '@mui/material/styles'
import { MONO_FONT } from '../theme'

const fmtEventTime = (s?: string) => (s ? `${s.slice(5, 10)} ${s.slice(11, 19)}` : '')

const fmtDuration = (from?: string, to?: string) => {
  if (!from || !to) return ''
  const ms = new Date(to).getTime() - new Date(from).getTime()
  if (!Number.isFinite(ms) || ms < 0) return ''
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec} 秒`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟`
  return `${Math.floor(min / 60)} 小时 ${min % 60} 分`
}

const fmtChars = (n: number) => (n >= 10000 ? `${(n / 10000).toFixed(1)} 万字` : `${n} 字`)

const deliveryStateLabel = (state?: string) =>
  (
    ({
      merged: '已合并',
      open: '待合并',
      closed: '已关闭',
      local: '本地交付',
    }) as Record<string, string>
  )[state || ''] ||
  state ||
  '未交付'

type ProcessItem =
  | { kind: 'message'; text: string; at: string }
  | { kind: 'thought'; text: string; at: string }
  | { kind: 'tool'; at: string; tool: ToolCallView }
  | { kind: 'plan'; at: string; entries: any[] }

type RunEntry = { type: 'run'; runId: string; start?: Envelope; items: ProcessItem[]; at: string }
type TimelineEntry =
  { type: 'row'; kind: string; env?: Envelope; text?: string; at: string } | RunEntry
type ExpandSignal = { open: boolean; n: number } | null

export default function TaskPage() {
  const { taskId = '' } = useParams()
  const nav = useNavigate()
  const { wsId, role } = useOutletContext<WsCtx>()
  const qc = useQueryClient()
  const toast = useToast()
  const theme = useTheme()
  const [tab, setTab] = useState(0)

  useEffect(() => {
    setTab(0)
  }, [taskId])
  const [events, setEvents] = useState<Envelope[]>([])
  const [expandSignal, setExpandSignal] = useState<ExpandSignal>(null)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [pushing, setPushing] = useState('')
  const [manualConfirm, setManualConfirm] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const bottomRef = useRef<HTMLDivElement>(null)
  const pageScrollRef = useRef<HTMLDivElement>(null)
  const allowAutoScroll = useRef(false)
  const lastEventSeq = useRef(0)
  const eventBuffer = useRef<Envelope[]>([])
  const eventFlushTimer = useRef<number | null>(null)
  const invalidateTimer = useRef<number | null>(null)
  const isAdmin = role === 'owner' || role === 'admin'

  const { data, isError } = useQuery({
    queryKey: ['task', taskId],
    queryFn: () =>
      get<{
        task: Task
        runs: Run[]
        project?: Project
        workflow?: Workflow
        deliveries?: Delivery[]
      }>(`/tasks/${taskId}`),
  })
  const task = data?.task
  const deliveries = data?.deliveries || []
  const deliveriesMerged = deliveries.length > 0 && deliveries.every((d) => d.prState === 'merged')
  const deliveryReady = task?.workflowId ? deliveriesMerged : task?.prState === 'merged'
  const { data: projects = [] } = useQuery({
    queryKey: ['projects', wsId],
    queryFn: () => get<Project[]>(`/workspaces/${wsId}/projects`),
  })
  const { data: agents = [] } = useQuery({
    queryKey: ['agents', wsId],
    queryFn: () => get<Agent[]>(`/workspaces/${wsId}/agents`),
  })
  const { data: pr } = useQuery({
    queryKey: ['pr', taskId],
    queryFn: () => get<any>(`/tasks/${taskId}/pull-request`),
    enabled: !!task && !task.workflowId,
  })

  useEffect(() => {
    setEvents([])
    lastEventSeq.current = 0
    eventBuffer.current = []
    allowAutoScroll.current = false
    const scrollTimer = window.setTimeout(() => {
      allowAutoScroll.current = true
    }, 1000)
    const flushEvents = () => {
      eventFlushTimer.current = null
      const incoming = eventBuffer.current
      eventBuffer.current = []
      if (incoming.length === 0) return
      setEvents((prev) => {
        const next = prev.slice()
        for (const env of incoming) {
          const last = next[next.length - 1]
          const payload = env.payload || {}
          const lastPayload = last?.payload || {}
          const streaming = env.kind === 'agent.message' || env.kind === 'agent.thought'
          if (
            last &&
            streaming &&
            last.kind === env.kind &&
            last.runId === env.runId &&
            typeof payload.text === 'string' &&
            typeof lastPayload.text === 'string'
          ) {
            next[next.length - 1] = {
              ...last,
              seq: env.seq,
              createdAt: env.createdAt,
              payload: { ...lastPayload, text: lastPayload.text + payload.text },
            }
          } else {
            next.push(env)
          }
        }
        return next.length > 4000 ? next.slice(-4000) : next
      })
    }
    const es = new EventSource(taskEventsUrl(taskId, 0))
    es.onmessage = (ev) => {
      try {
        const env: Envelope = JSON.parse(ev.data)
        if (env.seq <= lastEventSeq.current) return
        lastEventSeq.current = env.seq
        eventBuffer.current.push(env)
        if (eventFlushTimer.current === null) {
          eventFlushTimer.current = window.setTimeout(flushEvents, 50)
        }
        if (
          String(env.kind).startsWith('task.') ||
          env.kind.startsWith('pr.') ||
          env.kind.startsWith('workflow.') ||
          env.kind === 'comment.added'
        ) {
          if (invalidateTimer.current !== null) window.clearTimeout(invalidateTimer.current)
          invalidateTimer.current = window.setTimeout(() => {
            qc.invalidateQueries({ queryKey: ['task', taskId] })
            qc.invalidateQueries({ queryKey: ['pr', taskId] })
            qc.invalidateQueries({ queryKey: ['tasks'] })
          }, 250)
        }
      } catch {
        /* ignore */
      }
    }
    return () => {
      es.close()
      window.clearTimeout(scrollTimer)
      if (eventFlushTimer.current !== null) window.clearTimeout(eventFlushTimer.current)
      if (invalidateTimer.current !== null) window.clearTimeout(invalidateTimer.current)
      eventFlushTimer.current = null
      invalidateTimer.current = null
      eventBuffer.current = []
    }
  }, [taskId, qc])

  useEffect(() => {
    if (!allowAutoScroll.current) return
    const el = pageScrollRef.current
    // 只有用户本来就在底部时才跟随最新动态，避免查看工作流状态时被拽走
    if (!el || el.scrollHeight - el.scrollTop - el.clientHeight > 160) return
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [events.length])

  useEffect(() => {
    if (pageScrollRef.current) pageScrollRef.current.scrollTop = 0
  }, [tab, taskId])

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['task', taskId] })
    qc.invalidateQueries({ queryKey: ['tasks'] })
    qc.invalidateQueries({ queryKey: ['pr', taskId] })
  }
  const action = async (fn: () => Promise<any>, okMsg?: string) => {
    setBusy(true)
    try {
      await fn()
      refresh()
      if (okMsg) toast(okMsg, 'success')
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setBusy(false)
    }
  }
  const pushAndOpen = async (deliveryId?: string) => {
    const key = deliveryId || 'task'
    if (pushing) return
    setPushing(key)
    const popup = window.open('', '_blank')
    if (popup) popup.opener = null
    try {
      const result = await post<{ prUrl: string }>(`/tasks/${taskId}/push`, { deliveryId })
      if (result.prUrl) {
        if (popup) popup.location.href = result.prUrl
        else window.open(result.prUrl, '_blank', 'noopener,noreferrer')
      } else {
        popup?.close()
      }
      toast('分支已推送，已打开 PR/MR 创建页', 'success')
      refresh()
    } catch (e: any) {
      popup?.close()
      toast(e.message, 'error')
    } finally {
      setPushing('')
    }
  }
  const sendComment = async () => {
    if (!comment.trim() || busy) return
    setBusy(true)
    try {
      await post(`/tasks/${taskId}/comments`, { text: comment.trim() })
      setComment('')
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const commentHint = task
    ? (
        {
          in_progress: '评论将注入当前运行会话，引导智能体工作',
          done: '评论将触发返工：任务回到待办并被重新认领',
          blocked: '评论视为对阻塞问题的解答，将自动解除阻塞',
          review: '评论作为评审意见；驳回请使用「驳回」按钮',
        } as Record<string, string>
      )[task.status] || '评论不会触发执行'
    : ''

  const toolStatus = useMemo(() => {
    const m = new Map<string, string>()
    for (const e of events)
      if (e.kind === 'tool.result') m.set(e.payload?.toolCallId, e.payload?.status || 'completed')
    return m
  }, [events])

  /** 将事件流折叠为「里程碑 + Run 过程」：Run 内的思考/工具/输出聚合，避免逐 token 事件把时间轴撞爆。 */
  const timeline = useMemo(() => {
    const out: TimelineEntry[] = []
    const runs = new Map<string, RunEntry>()
    const ensureRun = (runId: string, at: string) => {
      let r = runs.get(runId)
      if (!r) {
        r = { type: 'run', runId, items: [], at }
        runs.set(runId, r)
        out.push(r)
      }
      return r
    }
    for (const env of events) {
      const p = env.payload || {}
      switch (env.kind) {
        case 'agent.message':
        case 'agent.thought': {
          const text = typeof p.text === 'string' ? p.text : ''
          if (!text) break
          const kind = env.kind === 'agent.message' ? 'message' : 'thought'
          if (!env.runId) {
            out.push({ type: 'row', kind: env.kind, text, at: env.createdAt })
            break
          }
          const run = ensureRun(env.runId, env.createdAt)
          const last = run.items[run.items.length - 1]
          // 流式分片直接拼接，不插换行，否则会把单词/中文词组从中间拆开
          if (last && (last.kind === 'message' || last.kind === 'thought') && last.kind === kind)
            last.text += text
          else run.items.push({ kind, text, at: env.createdAt })
          break
        }
        case 'tool.call': {
          if (!env.runId) {
            out.push({ type: 'row', kind: env.kind, env, at: env.createdAt })
            break
          }
          const run = ensureRun(env.runId, env.createdAt)
          const id = typeof p.toolCallId === 'string' ? p.toolCallId : `seq-${env.seq}`
          const title = [p.title, p.name, p.kind].find((v) => typeof v === 'string' && v) || '工具'
          run.items.push({
            kind: 'tool',
            at: env.createdAt,
            tool: {
              id,
              title,
              kind: p.kind,
              status: toolStatus.get(id) || p.status || 'pending',
              detail: toolDetail(p.rawInput),
            },
          })
          break
        }
        case 'plan.updated': {
          if (!env.runId) {
            out.push({ type: 'row', kind: env.kind, env, at: env.createdAt })
            break
          }
          ensureRun(env.runId, env.createdAt).items.push({
            kind: 'plan',
            at: env.createdAt,
            entries: Array.isArray(p.entries) ? p.entries : [],
          })
          break
        }
        case 'run.started': {
          if (!env.runId) {
            out.push({ type: 'row', kind: env.kind, env, at: env.createdAt })
            break
          }
          ensureRun(env.runId, env.createdAt).start = env
          break
        }
        case 'tool.result':
        case 'usage.updated':
        case 'notification':
          break
        default:
          out.push({ type: 'row', kind: env.kind, env, at: env.createdAt })
      }
    }
    return out
  }, [events, toolStatus])

  const resolvedApprovals = useMemo(() => {
    const s = new Set<string>()
    for (const e of events) if (e.kind === 'permission.resolved') s.add(e.payload?.approvalId)
    return s
  }, [events])

  if (!task)
    return (
      <Box sx={{ height: '100%', display: 'grid', placeItems: 'center', p: 3 }}>
        {isError ? (
          <EmptyState
            title="无法打开任务"
            desc="任务可能已被删除，或你暂时没有访问权限。"
            action={
              <Button startIcon={<ArrowBackIcon />} onClick={() => nav(`/ws/${wsId}`)}>
                返回看板
              </Button>
            }
          />
        ) : (
          <CircularProgress />
        )}
      </Box>
    )

  return (
    <Box
      sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        bgcolor: 'background.default',
      }}
    >
      <Box
        component="header"
        sx={{
          px: { xs: 2, md: 3 },
          py: 2,
          flexShrink: 0,
          bgcolor: 'background.paper',
          borderBottom: '1px solid',
          borderColor: 'divider',
        }}
      >
        <Box sx={{ maxWidth: 1500, mx: 'auto' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
            <Tooltip title="返回上一页">
              <IconButton
                size="small"
                onClick={() => nav(-1)}
                sx={{ ml: -0.5, border: '1px solid', borderColor: 'divider' }}
              >
                <ArrowBackIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Typography variant="body2" color="text.secondary">
              任务详情
            </Typography>
            <Typography variant="body2" color="text.disabled">
              /
            </Typography>
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ fontFamily: MONO_FONT, fontSize: 12 }}
            >
              #{task.id.slice(0, 8)}
            </Typography>
            <Box sx={{ flexGrow: 1 }} />
            <Tooltip title="刷新任务">
              <IconButton size="small" onClick={refresh} disabled={busy}>
                <RefreshIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>
          <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <Box sx={{ flexGrow: 1, minWidth: { xs: '100%', md: 300 } }}>
              <Box sx={{ display: 'flex', gap: 1.25, flexWrap: 'wrap', alignItems: 'center' }}>
                <Typography
                  variant="h5"
                  sx={{
                    wordBreak: 'break-word',
                    fontSize: { xs: 22, md: 26 },
                    letterSpacing: '-0.025em',
                  }}
                >
                  {task.title}
                </Typography>
                <StatusChip status={task.status} />
              </Box>
              <Box
                sx={{ display: 'flex', gap: 1.25, mt: 1, flexWrap: 'wrap', alignItems: 'center' }}
              >
                <Typography variant="caption" color="text.secondary">
                  {data?.project?.name || '未关联项目'}
                </Typography>
                <Box
                  sx={{
                    display: { xs: 'none', sm: 'block' },
                    width: 3,
                    height: 3,
                    borderRadius: '50%',
                    bgcolor: 'text.disabled',
                  }}
                />
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ display: { xs: 'none', sm: 'block' } }}
                >
                  创建于 {task.createdAt?.replace('T', ' ').slice(0, 16)}
                </Typography>
                {task.workflowName || data?.workflow?.name ? (
                  <Chip
                    size="small"
                    variant="outlined"
                    icon={<AccountTreeIcon sx={{ fontSize: 13 }} />}
                    label={task.workflowName || data?.workflow?.name}
                  />
                ) : null}
                <Chip
                  size="small"
                  variant="outlined"
                  label={task.useWorktree ? '独立 Worktree' : '项目目录'}
                />
                {task.prState && (
                  <Chip
                    size="small"
                    variant="outlined"
                    color={task.prState === 'merged' ? 'success' : 'default'}
                    label={deliveryStateLabel(task.prState)}
                  />
                )}
                {task.branch && (
                  <Chip
                    size="small"
                    variant="outlined"
                    label={task.branch}
                    sx={{
                      display: { xs: 'none', sm: 'inline-flex' },
                      fontFamily: MONO_FONT,
                      fontSize: 11,
                    }}
                  />
                )}
                {task.retryCount > 0 && (
                  <Chip
                    size="small"
                    variant="outlined"
                    color="warning"
                    label={`已重试 ${task.retryCount} 次`}
                  />
                )}
              </Box>
            </Box>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', pt: 0.25 }}>
              {isAdmin && (
                <Button
                  variant="outlined"
                  startIcon={<SaveAltIcon />}
                  disabled={busy}
                  onClick={() =>
                    action(async () => {
                      await post(`/tasks/${taskId}/save-as-type`, {})
                      await qc.invalidateQueries({ queryKey: ['types', wsId] })
                    }, '已另存为任务类型')
                  }
                >
                  另存为类型
                </Button>
              )}
              {task.status === 'planning' && (
                <Button
                  variant="contained"
                  startIcon={<PlayArrowIcon />}
                  disabled={busy}
                  onClick={() =>
                    action(
                      () =>
                        post(`/tasks/${taskId}/transition`, {
                          to: 'ready',
                          expectedVersion: task.version,
                        }),
                      '已移入待办，等待智能体认领',
                    )
                  }
                >
                  规划完成
                </Button>
              )}
              {task.status === 'blocked' && (
                <Button
                  variant="contained"
                  color="warning"
                  disabled={busy}
                  onClick={() => action(() => post(`/tasks/${taskId}/unblock`), '已解除阻塞')}
                >
                  解除阻塞
                </Button>
              )}
              {task.status === 'in_progress' && (
                <Button
                  variant="outlined"
                  color="warning"
                  disabled={busy}
                  onClick={() =>
                    action(() => post(`/tasks/${taskId}/cancel-run`), '已发送取消信号')
                  }
                >
                  取消运行
                </Button>
              )}
              {task.status === 'review' && (
                <Button
                  variant="contained"
                  color="success"
                  startIcon={<CheckCircleIcon />}
                  disabled={
                    busy ||
                    ((task.workflowId ? !deliveriesMerged : task.prState !== 'merged') &&
                      !manualConfirm)
                  }
                  onClick={() =>
                    action(
                      () =>
                        post(`/tasks/${taskId}/transition`, {
                          to: 'done',
                          manualConfirm,
                          expectedVersion: task.version,
                        }),
                      '已批准，任务完成',
                    )
                  }
                >
                  批准交付
                </Button>
              )}
              {task.status === 'review' && (
                <Button
                  variant="outlined"
                  color="error"
                  startIcon={<CancelIcon />}
                  disabled={busy}
                  onClick={() => setRejectOpen(true)}
                >
                  驳回返工
                </Button>
              )}
              {task.status === 'done' && (
                <Button
                  variant="outlined"
                  disabled={busy}
                  onClick={() => action(() => post(`/tasks/${taskId}/archive`), '已归档')}
                >
                  归档任务
                </Button>
              )}
            </Box>
          </Box>
          {task.status === 'blocked' && task.blockReason && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {task.blockReason}
            </Alert>
          )}
        </Box>
      </Box>

      <Box
        ref={pageScrollRef}
        sx={{ flexGrow: 1, minHeight: 0, overflowY: 'auto', px: { xs: 2, md: 3 }, pb: 3 }}
      >
        <Box
          sx={{
            maxWidth: 1500,
            mx: 'auto',
            mt: 3,
            display: 'grid',
            gap: 2.5,
            gridTemplateColumns: { xs: 'minmax(0,1fr)', lg: '320px minmax(0,1fr)' },
            alignItems: 'start',
          }}
        >
          <Paper
            sx={{
              minHeight: 600,
              display: 'flex',
              flexDirection: 'column',
              bgcolor: 'background.paper',
              border: '1px solid',
              borderColor: 'divider',
              borderRadius: 1,
              overflow: 'hidden',
            }}
          >
            {task.workflowId && (
              <Box
                sx={{
                  position: 'sticky',
                  top: 0,
                  zIndex: 3,
                  px: { xs: 1, md: 2 },
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                  bgcolor: 'background.paper',
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 2,
                }}
              >
                <Tabs
                  value={tab === 1 ? 1 : 0}
                  onChange={(_, v) => setTab(v)}
                  variant="scrollable"
                  allowScrollButtonsMobile
                  sx={{ flexGrow: 1, minWidth: 0 }}
                >
                  <Tab label={`任务动态  ${timeline.length}`} />
                  <Tab label="执行流程" />
                </Tabs>
                <Box
                  sx={{
                    display: { xs: 'none', md: 'flex' },
                    alignItems: 'center',
                    gap: 0.75,
                    pr: 1,
                    flexShrink: 0,
                  }}
                >
                  <Box
                    sx={{
                      width: 6,
                      height: 6,
                      bgcolor: 'success.main',
                      boxShadow: (theme) => `0 0 0 3px ${alpha(theme.palette.success.main, 0.12)}`,
                    }}
                  />
                  <Typography variant="caption" color="text.secondary">
                    实时更新
                  </Typography>
                </Box>
              </Box>
            )}

            {tab === 0 && (
              <>
                <Box sx={{ p: { xs: 2, md: 3 }, flexGrow: 1 }}>
                  {data?.workflow && (
                    <WorkflowStatusPanel
                      workflow={data.workflow}
                      runs={data.runs || []}
                      projects={projects}
                      agents={agents}
                      taskStatus={task.status}
                      onDetail={() => setTab(1)}
                    />
                  )}
                  <Box sx={{ mb: 2.5, mt: data?.workflow ? 0 : 0.5 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Typography variant="subtitle1" sx={{ fontSize: 15, flexGrow: 1 }}>
                        任务动态
                      </Typography>
                      <Chip size="small" variant="outlined" label={`${events.length} 条动态`} />
                      <Chip
                        size="small"
                        variant="outlined"
                        label={`${timeline.filter((e) => e.type === 'run').length} 次运行`}
                        sx={{ display: { xs: 'none', sm: 'inline-flex' } }}
                      />
                      <Divider
                        orientation="vertical"
                        flexItem
                        sx={{ mx: 0.25, display: { xs: 'none', sm: 'block' } }}
                      />
                      <Tooltip title="展开全部过程">
                        <IconButton
                          size="small"
                          onClick={() =>
                            setExpandSignal((s) => ({ open: true, n: (s?.n || 0) + 1 }))
                          }
                        >
                          <UnfoldMoreIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="折叠全部过程">
                        <IconButton
                          size="small"
                          onClick={() =>
                            setExpandSignal((s) => ({ open: false, n: (s?.n || 0) + 1 }))
                          }
                        >
                          <UnfoldLessIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </Box>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: 'block', mt: 0.5 }}
                    >
                      执行输出、工具调用与状态变化按时间聚合
                    </Typography>
                  </Box>
                  {timeline.length === 0 && (
                    <EmptyState
                      title="还没有任务动态"
                      desc="智能体输出、工具调用、评论和状态变化会实时出现在这里。"
                    />
                  )}
                  {timeline.length > 0 && (
                    <Box
                      sx={{
                        position: 'relative',
                        '&::before': {
                          content: '""',
                          position: 'absolute',
                          left: 13,
                          top: 12,
                          bottom: 24,
                          width: 2,
                          borderRadius: 1,
                          bgcolor: 'divider',
                        },
                      }}
                    >
                      {timeline.map((entry, i) => {
                        if (entry.type === 'run') {
                          return (
                            <RunTimelineGroup
                              key={entry.runId}
                              entry={entry}
                              run={(data?.runs || []).find((r) => r.id === entry.runId)}
                              signal={expandSignal}
                            />
                          )
                        }
                        const it = entry
                        const env = it.env
                        const time = fmtEventTime(it.at)
                        switch (it.kind) {
                          case 'agent.message':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<SmartToyIcon sx={{ fontSize: 15 }} />}
                                tone="primary"
                                title="智能体输出"
                                time={time}
                              >
                                <Paper
                                  elevation={0}
                                  sx={{
                                    p: 1.5,
                                    bgcolor: 'action.hover',
                                    borderRadius: 1,
                                    whiteSpace: 'pre-wrap',
                                    wordBreak: 'break-word',
                                  }}
                                >
                                  <Typography variant="body2" sx={{ lineHeight: 1.75 }}>
                                    {it.text}
                                  </Typography>
                                </Paper>
                              </TimelineRow>
                            )
                          case 'agent.thought':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<LightbulbOutlinedIcon sx={{ fontSize: 14 }} />}
                                tone="muted"
                                title="思考"
                                time={time}
                              >
                                <Typography
                                  variant="caption"
                                  color="text.secondary"
                                  sx={{
                                    display: 'block',
                                    fontStyle: 'italic',
                                    whiteSpace: 'pre-wrap',
                                    lineHeight: 1.7,
                                  }}
                                >
                                  {it.text}
                                </Typography>
                              </TimelineRow>
                            )
                          case 'comment.added':
                            return (
                              <TimelineRow
                                key={i}
                                node={
                                  <PersonAvatar name={env?.payload?.username || 'U'} size={26} />
                                }
                                title={`${env?.payload?.username || env?.actor || '成员'} 的评论`}
                                time={time}
                              >
                                <Paper
                                  elevation={0}
                                  sx={{
                                    p: 1.5,
                                    bgcolor: 'action.selected',
                                    borderRadius: 1,
                                    whiteSpace: 'pre-wrap',
                                    wordBreak: 'break-word',
                                  }}
                                >
                                  <Typography variant="body2">{env?.payload?.text}</Typography>
                                </Paper>
                              </TimelineRow>
                            )
                          case 'task.moved':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<SwapHorizIcon sx={{ fontSize: 15 }} />}
                                title="状态变更"
                                time={time}
                              >
                                <Typography variant="body2" color="text.secondary">
                                  {STATUS_LABEL[env?.payload?.from as keyof typeof STATUS_LABEL] ||
                                    env?.payload?.from}{' '}
                                  →{' '}
                                  {STATUS_LABEL[env?.payload?.to as keyof typeof STATUS_LABEL] ||
                                    env?.payload?.to}
                                  {env?.payload?.reason ? ` · ${env.payload.reason}` : ''}
                                </Typography>
                              </TimelineRow>
                            )
                          case 'task.created':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<PlayArrowIcon sx={{ fontSize: 14 }} />}
                                tone="muted"
                                title="任务创建"
                                time={time}
                              />
                            )
                          case 'run.started':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<PlayArrowIcon sx={{ fontSize: 15 }} />}
                                tone="primary"
                                title={`Run 开始 · ${env?.payload?.agentName || ''}${env?.payload?.stageName ? ` · ${env.payload.stageName}` : ''}`}
                                time={time}
                              >
                                <Typography variant="caption" color="text.secondary">
                                  {env?.payload?.nodeId === 'local' ? '本地节点' : '远程节点'}
                                  {env?.payload?.branch ? ` · ${env.payload.branch}` : ''}
                                </Typography>
                              </TimelineRow>
                            )
                          case 'tool.call': {
                            const st = toolStatus.get(env?.payload?.toolCallId)
                            return (
                              <TimelineRow
                                key={i}
                                icon={<BuildIcon sx={{ fontSize: 14 }} />}
                                tone="muted"
                                title={env?.payload?.title || env?.payload?.kind || '工具调用'}
                                time={time}
                              >
                                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                                  <Typography
                                    variant="caption"
                                    color="text.secondary"
                                    sx={{ flexGrow: 1, fontFamily: MONO_FONT }}
                                  >
                                    {env?.payload?.kind || 'tool'}
                                  </Typography>
                                  <Chip
                                    size="small"
                                    label={
                                      st === 'completed'
                                        ? '完成'
                                        : st === 'failed'
                                          ? '失败'
                                          : st || '进行中'
                                    }
                                    color={
                                      st === 'completed'
                                        ? 'success'
                                        : st === 'failed'
                                          ? 'error'
                                          : 'default'
                                    }
                                    variant="outlined"
                                    sx={{ height: 18, fontSize: 10 }}
                                  />
                                </Box>
                              </TimelineRow>
                            )
                          }
                          case 'tool.result':
                            return null
                          case 'plan.updated':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<ListAltOutlinedIcon sx={{ fontSize: 15 }} />}
                                title="执行计划"
                                time={time}
                              >
                                <Paper
                                  elevation={0}
                                  sx={{
                                    p: 1.5,
                                    bgcolor: 'background.paper',
                                    border: '1px solid',
                                    borderColor: 'divider',
                                    borderRadius: 1.25,
                                  }}
                                >
                                  {(env?.payload?.entries || []).map((e: any, j: number) => (
                                    <Box
                                      key={j}
                                      sx={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 0.75,
                                        py: 0.25,
                                      }}
                                    >
                                      {e.status === 'completed' ? (
                                        <CheckCircleIcon
                                          sx={{ fontSize: 16, color: 'success.main' }}
                                        />
                                      ) : e.status === 'in_progress' ? (
                                        <AutorenewIcon
                                          sx={{ fontSize: 16, color: 'primary.main' }}
                                        />
                                      ) : (
                                        <RadioButtonUncheckedIcon
                                          sx={{ fontSize: 16, color: 'text.disabled' }}
                                        />
                                      )}
                                      <Typography variant="body2">{e.content}</Typography>
                                    </Box>
                                  ))}
                                </Paper>
                              </TimelineRow>
                            )
                          case 'permission.requested': {
                            const aid = env?.payload?.approvalId
                            const resolved = resolvedApprovals.has(aid)
                            return (
                              <TimelineRow
                                key={i}
                                icon={<RateReviewIcon sx={{ fontSize: 15 }} />}
                                tone="warning"
                                title="工具授权请求"
                                time={time}
                              >
                                <Alert
                                  severity="warning"
                                  action={
                                    !resolved && (
                                      <Box sx={{ display: 'flex', gap: 0.5 }}>
                                        <Button
                                          size="small"
                                          color="success"
                                          variant="contained"
                                          onClick={() =>
                                            action(
                                              () =>
                                                post(`/approvals/${aid}/decide`, {
                                                  decision: 'approve',
                                                }),
                                              '已批准',
                                            )
                                          }
                                        >
                                          批准
                                        </Button>
                                        <Button
                                          size="small"
                                          color="error"
                                          variant="outlined"
                                          onClick={() =>
                                            action(
                                              () =>
                                                post(`/approvals/${aid}/decide`, {
                                                  decision: 'reject',
                                                }),
                                              '已拒绝',
                                            )
                                          }
                                        >
                                          拒绝
                                        </Button>
                                      </Box>
                                    )
                                  }
                                >
                                  {env?.payload?.request?.toolCall?.title || '未知操作'}
                                  {resolved ? '（已处理）' : ''}
                                </Alert>
                              </TimelineRow>
                            )
                          }
                          case 'permission.resolved':
                            return (
                              <TimelineRow
                                key={i}
                                icon={
                                  env?.payload?.decision === 'approve' ? (
                                    <CheckCircleIcon sx={{ fontSize: 15 }} />
                                  ) : (
                                    <CancelIcon sx={{ fontSize: 15 }} />
                                  )
                                }
                                tone={env?.payload?.decision === 'approve' ? 'success' : 'error'}
                                title={`授权已${env?.payload?.decision === 'approve' ? '批准' : '拒绝'}`}
                                time={time}
                              />
                            )
                          case 'watchdog.loop':
                          case 'watchdog.stalled':
                          case 'watchdog.hard_limit':
                          case 'watchdog.no_progress':
                          case 'watchdog.interrupted':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<CancelIcon sx={{ fontSize: 15 }} />}
                                tone="error"
                                title={`质量阀触发 · ${it.kind.split('.')[1]}`}
                                time={time}
                              >
                                <Alert severity="error">
                                  {env?.payload?.diagnostics || env?.payload?.error || '触发熔断'}
                                </Alert>
                              </TimelineRow>
                            )
                          case 'pr.linked':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<LinkOutlinedIcon sx={{ fontSize: 15 }} />}
                                tone="primary"
                                title={
                                  env?.payload?.prState === 'local' || !env?.payload?.pushed
                                    ? '本地交付已记录'
                                    : 'PR/MR 已就绪'
                                }
                                time={time}
                              >
                                <Paper
                                  elevation={0}
                                  sx={{
                                    p: 1.25,
                                    bgcolor: 'background.paper',
                                    border: '1px solid',
                                    borderColor: 'divider',
                                    borderRadius: 1.25,
                                  }}
                                >
                                  <Box
                                    sx={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 0.75,
                                      mb: env?.payload?.prUrl ? 0.75 : 0,
                                    }}
                                  >
                                    <Chip
                                      size="small"
                                      label={env?.payload?.prState || 'open'}
                                      variant="outlined"
                                      sx={{ height: 20, fontSize: 10 }}
                                    />
                                    <Typography variant="caption" color="text.secondary">
                                      {env?.payload?.prState === 'local' || !env?.payload?.pushed
                                        ? '等待审核'
                                        : '等待合并'}
                                    </Typography>
                                  </Box>
                                  {env?.payload?.prUrl && (
                                    <Link
                                      href={env.payload.prUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      variant="body2"
                                      sx={{ wordBreak: 'break-all' }}
                                    >
                                      {env.payload.prUrl} <OpenInNewIcon sx={{ fontSize: 12 }} />
                                    </Link>
                                  )}
                                </Paper>
                              </TimelineRow>
                            )
                          case 'pr.merged_detected':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<CheckCircleIcon sx={{ fontSize: 15 }} />}
                                tone="success"
                                title="检测到 PR/MR 已合并"
                                time={time}
                              />
                            )
                          case 'comment.injected':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<SendIcon sx={{ fontSize: 14 }} />}
                                tone="success"
                                title="引导评论已送达智能体"
                                time={time}
                              />
                            )
                          case 'workflow.started':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<AccountTreeIcon sx={{ fontSize: 15 }} />}
                                tone="primary"
                                title={`工作流开始 · ${env?.payload?.workflowName || ''}`}
                                time={time}
                              >
                                <Typography variant="caption" color="text.secondary">
                                  节点依赖满足后自动执行，可在上方查看实时状态。
                                </Typography>
                              </TimelineRow>
                            )
                          case 'workflow.stage_completed': {
                            const files: string[] = Array.isArray(env?.payload?.files)
                              ? env.payload.files
                              : []
                            return (
                              <TimelineRow
                                key={i}
                                icon={<CheckCircleIcon sx={{ fontSize: 15 }} />}
                                tone="success"
                                title={`节点完成 · ${env?.payload?.stageName || env?.payload?.stageKey || ''}`}
                                time={time}
                              >
                                <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
                                  {env?.payload?.branch && (
                                    <Chip
                                      size="small"
                                      variant="outlined"
                                      label={env.payload.branch}
                                      sx={{ height: 20, fontSize: 10 }}
                                    />
                                  )}
                                  {env?.payload?.headSha && (
                                    <Chip
                                      size="small"
                                      variant="outlined"
                                      label={env.payload.headSha.slice(0, 8)}
                                      sx={{ height: 20, fontSize: 10 }}
                                    />
                                  )}
                                  {files.length > 0 && (
                                    <Tooltip title={files.join('\n')}>
                                      <Chip
                                        size="small"
                                        variant="outlined"
                                        label={`${files.length} 个文件`}
                                        sx={{ height: 20, fontSize: 10 }}
                                      />
                                    </Tooltip>
                                  )}
                                </Box>
                              </TimelineRow>
                            )
                          }
                          case 'workflow.stage_skipped':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<RadioButtonUncheckedIcon sx={{ fontSize: 15 }} />}
                                tone="muted"
                                title={`节点跳过 · ${env?.payload?.stageName || env?.payload?.stageKey || ''}`}
                                time={time}
                              >
                                {env?.payload?.reason && (
                                  <Typography variant="caption" color="text.secondary">
                                    条件：{env.payload.reason}
                                  </Typography>
                                )}
                              </TimelineRow>
                            )
                          case 'workflow.stage_failed':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<CancelIcon sx={{ fontSize: 15 }} />}
                                tone="error"
                                title={`节点失败 · ${env?.payload?.stageName || env?.payload?.stageKey || ''}`}
                                time={time}
                              >
                                <Alert severity="error">
                                  {env?.payload?.error || env?.payload?.reason || '节点执行失败'}
                                </Alert>
                              </TimelineRow>
                            )
                          case 'workflow.completed':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<CheckCircleIcon sx={{ fontSize: 15 }} />}
                                tone="success"
                                title="工作流全部完成"
                                time={time}
                              >
                                <Typography variant="caption" color="text.secondary">
                                  所有节点已完成，任务进入审核。
                                </Typography>
                              </TimelineRow>
                            )
                          case 'workflow.rewound':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<AutorenewIcon sx={{ fontSize: 15 }} />}
                                tone="warning"
                                title={`返工 · 从「${env?.payload?.fromStage || ''}」开始`}
                                time={time}
                              >
                                <Typography variant="caption" color="text.secondary">
                                  该节点及其下游已重置，等待重新执行。
                                </Typography>
                              </TimelineRow>
                            )
                          case 'workflow.rework_reset':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<AutorenewIcon sx={{ fontSize: 15 }} />}
                                tone="warning"
                                title="返工重置"
                                time={time}
                              >
                                <Typography variant="caption" color="text.secondary">
                                  已重置汇点节点，等待重跑。
                                </Typography>
                              </TimelineRow>
                            )
                          case 'workflow.retry_reset':
                            return (
                              <TimelineRow
                                key={i}
                                icon={<AutorenewIcon sx={{ fontSize: 15 }} />}
                                tone="warning"
                                title="失败节点已重置"
                                time={time}
                              >
                                <Typography variant="caption" color="text.secondary">
                                  解除阻塞后失败节点将重新执行。
                                </Typography>
                              </TimelineRow>
                            )
                          default:
                            return (
                              <TimelineRow
                                key={i}
                                icon={<RadioButtonUncheckedIcon sx={{ fontSize: 14 }} />}
                                tone="muted"
                                title={it.kind}
                                time={time}
                              />
                            )
                        }
                      })}
                    </Box>
                  )}
                  <div ref={bottomRef} />
                </Box>
                <Box
                  sx={{
                    p: 2,
                    borderTop: '1px solid',
                    borderColor: 'divider',
                    bgcolor: 'background.paper',
                    flexShrink: 0,
                  }}
                >
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                    <SmartToyIcon sx={{ fontSize: 15, color: 'primary.main', flexShrink: 0 }} />
                    <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
                      {commentHint}
                    </Typography>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: { xs: 'none', sm: 'block' }, flexShrink: 0 }}
                    >
                      Ctrl + Enter 发送
                    </Typography>
                  </Box>
                  <Box
                    sx={{
                      display: 'flex',
                      gap: 1,
                      alignItems: 'flex-end',
                      p: 0.75,
                      pl: 1.5,
                      border: '1px solid',
                      borderColor: 'divider',
                      borderRadius: 1,
                      bgcolor: 'background.default',
                      transition: 'border-color .15s, box-shadow .15s',
                      '&:focus-within': {
                        borderColor: 'primary.main',
                        boxShadow: (theme) =>
                          `0 0 0 3px ${alpha(theme.palette.primary.main, 0.09)}`,
                      },
                    }}
                  >
                    <TextField
                      fullWidth
                      multiline
                      maxRows={5}
                      variant="standard"
                      placeholder="输入评论，引导智能体或记录评审意见…"
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      slotProps={{
                        input: { disableUnderline: true, sx: { py: 0.75, fontSize: 14 } },
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                          e.preventDefault()
                          void sendComment()
                        }
                      }}
                    />
                    <Button
                      variant="contained"
                      onClick={() => void sendComment()}
                      disabled={busy || !comment.trim()}
                      sx={{ minWidth: 38, width: 38, minHeight: 38, height: 38, px: 0 }}
                      aria-label="发送评论"
                    >
                      <SendIcon fontSize="small" />
                    </Button>
                  </Box>
                </Box>
              </>
            )}

            {tab === 1 && data?.workflow && (
              <WorkflowFlowPanel
                workflow={data.workflow}
                runs={data.runs || []}
                projects={projects}
                agents={agents}
                taskStatus={task.status}
                workflowInputs={task.workflowInputs}
                isAdmin={isAdmin}
                onRewind={(key) =>
                  action(
                    () => post(`/tasks/${taskId}/rewind`, { fromStage: key }),
                    `已重置节点「${key}」及其下游`,
                  )
                }
                onSkip={(key) =>
                  action(() => post(`/tasks/${taskId}/stages/${key}/skip`), `已跳过节点「${key}」`)
                }
              />
            )}
          </Paper>

          <Box
            component="aside"
            sx={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              pb: 0.5,
              order: -1,
              position: { xs: 'static', lg: 'sticky' },
              top: { lg: 24 },
              alignSelf: 'start',
              maxHeight: { lg: 'calc(100vh - 205px)' },
              overflowY: { xs: 'visible', lg: 'auto' },
              pr: { lg: 0.5 },
            }}
          >
            <Paper
              elevation={0}
              sx={{
                p: 2.25,
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                flexShrink: 0,
              }}
            >
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
                  任务说明
                </Typography>
                {task.content && (
                  <Chip size="small" variant="outlined" label={`${task.content.length} 字`} />
                )}
              </Box>
              {task.content ? (
                <Box sx={{ maxHeight: { lg: 260 }, overflowY: 'auto', pr: 0.5 }}>
                  <Markdown text={task.content} />
                </Box>
              ) : (
                <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.7 }}>
                  还没有任务说明。可在看板中编辑，补充背景、约束和验收标准。
                </Typography>
              )}
              <Divider sx={{ my: 1.5 }} />
              <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.5 }}>
                任务 ID
              </Typography>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Typography
                  sx={{
                    flexGrow: 1,
                    minWidth: 0,
                    fontFamily: MONO_FONT,
                    fontSize: 10.5,
                    wordBreak: 'break-all',
                    color: 'text.secondary',
                  }}
                >
                  {task.id}
                </Typography>
                <Tooltip title="复制任务 ID">
                  <IconButton
                    size="small"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(task.id)
                        toast('任务 ID 已复制', 'success')
                      } catch {
                        toast('复制失败，请手动复制', 'error')
                      }
                    }}
                  >
                    <ContentCopyIcon sx={{ fontSize: 14 }} />
                  </IconButton>
                </Tooltip>
              </Box>
            </Paper>
            <Paper
              elevation={0}
              sx={{
                p: 2.25,
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                flexShrink: 0,
                boxShadow: (theme) =>
                  task.status === 'review'
                    ? `inset 2px 0 0 ${theme.palette.secondary.main}`
                    : 'none',
              }}
            >
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, mb: 2 }}>
                <Box
                  sx={{
                    width: 32,
                    height: 32,
                    borderRadius: 1.25,
                    display: 'grid',
                    placeItems: 'center',
                    bgcolor: 'action.selected',
                    color: 'primary.main',
                  }}
                >
                  <RateReviewIcon sx={{ fontSize: 18 }} />
                </Box>
                <Box sx={{ flexGrow: 1 }}>
                  <Typography variant="subtitle2">交付与审核</Typography>
                  <Typography variant="caption" color="text.secondary">
                    确认成果已完整交付
                  </Typography>
                </Box>
                <Chip
                  size="small"
                  label={deliveryStateLabel(
                    deliveriesMerged
                      ? 'merged'
                      : deliveries.find((d) => d.prState !== 'merged')?.prState || task.prState,
                  )}
                  color={deliveryReady ? 'success' : 'default'}
                  variant={deliveryReady ? 'filled' : 'outlined'}
                />
              </Box>

              <Box
                sx={{
                  p: 1.5,
                  mb: 1.75,
                  borderRadius: 1,
                  bgcolor: deliveryReady
                    ? alpha(theme.palette.success.main, theme.palette.mode === 'dark' ? 0.1 : 0.06)
                    : 'action.hover',
                }}
              >
                <Typography variant="body2" fontWeight={650}>
                  {deliveryReady
                    ? '交付已就绪'
                    : task.prState === 'local'
                      ? '本地成果待确认'
                      : '等待交付合并'}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ display: 'block', mt: 0.25, lineHeight: 1.6 }}
                >
                  {deliveryReady
                    ? '所有交付均已合并，可以批准并完成任务。'
                    : task.prState === 'local'
                      ? '核对变更后，由管理员人工确认即可批准。'
                      : '检测或补充 PR/MR 状态后再批准交付。'}
                </Typography>
              </Box>

              {deliveries.length > 0 ? (
                <Box sx={{ display: 'grid', gap: 1.25 }}>
                  {deliveries.length > 1 && (
                    <Box sx={{ mb: 0.25 }}>
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.75 }}>
                        <Typography variant="caption" color="text.secondary">
                          合并进度
                        </Typography>
                        <Typography variant="caption" fontWeight={650}>
                          {deliveries.filter((d) => d.prState === 'merged').length}/
                          {deliveries.length}
                        </Typography>
                      </Box>
                      <LinearProgress
                        variant="determinate"
                        color="success"
                        value={
                          (deliveries.filter((d) => d.prState === 'merged').length /
                            deliveries.length) *
                          100
                        }
                        sx={{ height: 5, borderRadius: 3 }}
                      />
                    </Box>
                  )}
                  {deliveries.map((d) => (
                    <DeliveryRow
                      key={d.id}
                      d={d}
                      projectName={projects.find((p) => p.id === d.projectId)?.name || d.projectId}
                      canPush={
                        task.status === 'review' &&
                        d.prState === 'local' &&
                        !!projects.find((p) => p.id === d.projectId)?.remoteUrl
                      }
                      pushing={pushing === d.id}
                      onPush={() => void pushAndOpen(d.id)}
                      onSaved={refresh}
                    />
                  ))}
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={<RefreshIcon />}
                    disabled={busy}
                    onClick={() =>
                      action(() => post(`/tasks/${taskId}/check-merge`), '合并检测完成')
                    }
                  >
                    检测全部交付
                  </Button>
                  {task.status === 'review' && !deliveriesMerged && isAdmin && (
                    <ManualConfirmControl
                      checked={manualConfirm}
                      onChange={setManualConfirm}
                      title="人工确认全部交付已合并"
                      description="仅管理员可用；确认后会保留完整审计记录。"
                    />
                  )}
                  {task.status === 'review' && !deliveriesMerged && !isAdmin && (
                    <Typography variant="caption" color="text.secondary">
                      尚未全部合并；需管理员人工确认或等待自动检测。
                    </Typography>
                  )}
                </Box>
              ) : (
                <Box sx={{ display: 'grid', gap: 1.25 }}>
                  <MetaRow k="分支" v={<code>{task.branch || '—'}</code>} />
                  {pr?.prUrl && (
                    <MetaRow
                      k="链接"
                      v={
                        <Link href={pr.prUrl} target="_blank" rel="noreferrer">
                          打开 PR/MR <OpenInNewIcon sx={{ fontSize: 12 }} />
                        </Link>
                      }
                    />
                  )}
                  {task.status === 'review' &&
                    task.prState === 'local' &&
                    !!data?.project?.remoteUrl && (
                      <Button
                        size="small"
                        variant="contained"
                        startIcon={<OpenInNewIcon />}
                        disabled={!!pushing}
                        onClick={() => void pushAndOpen()}
                      >
                        {pushing === 'task' ? '正在推送…' : '推送并打开创建页'}
                      </Button>
                    )}
                  {task.mergeCommit && (
                    <MetaRow k="合并提交" v={<code>{task.mergeCommit.slice(0, 12)}</code>} />
                  )}
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={<RefreshIcon />}
                    disabled={busy}
                    onClick={() =>
                      action(() => post(`/tasks/${taskId}/check-merge`), '合并检测完成')
                    }
                  >
                    检测合并状态
                  </Button>
                  {task.status === 'review' && task.prState !== 'merged' && isAdmin && (
                    <ManualConfirmControl
                      checked={manualConfirm}
                      onChange={setManualConfirm}
                      title="人工确认交付已合并"
                      description="仅管理员可用；确认后会保留完整审计记录。"
                    />
                  )}
                  {task.status === 'review' && task.prState !== 'merged' && !isAdmin && (
                    <Typography variant="caption" color="text.secondary">
                      尚未检测到合并；需管理员人工确认或等待自动检测。
                    </Typography>
                  )}
                </Box>
              )}
            </Paper>

            <Paper
              elevation={0}
              sx={{
                p: 2.25,
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                flexShrink: 0,
                display: { xs: 'none', lg: 'block' },
              }}
            >
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
                <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
                  任务信息
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ fontFamily: MONO_FONT }}>
                  v{task.version}
                </Typography>
              </Box>
              <Box sx={{ display: 'grid', gap: 1.5 }}>
                <MetaRow k="所属项目" v={data?.project?.name || '—'} />
                <MetaRow k="优先级" v={task.priority === 0 ? '普通' : `P${task.priority}`} />
                <MetaRow
                  k="标签"
                  v={
                    parseJson<string[]>(task.tags, []).length > 0 ? (
                      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                        {parseJson<string[]>(task.tags, []).map((tag) => (
                          <Chip
                            key={tag}
                            size="small"
                            variant="outlined"
                            label={tag}
                            sx={{ height: 21, fontSize: 11 }}
                          />
                        ))}
                      </Box>
                    ) : (
                      '—'
                    )
                  }
                />
                <MetaRow k="创建时间" v={task.createdAt?.replace('T', ' ').slice(0, 16)} />
                <MetaRow k="最近更新" v={task.updatedAt?.replace('T', ' ').slice(0, 16)} />
              </Box>
            </Paper>
          </Box>
        </Box>
      </Box>

      <Dialog open={rejectOpen} onClose={() => setRejectOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>驳回返工</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={3}
            label="评审意见（作为返工指令）"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setRejectOpen(false)}>取消</Button>
          <Button
            variant="contained"
            color="error"
            disabled={!rejectReason.trim() || busy}
            onClick={async () => {
              await action(
                () =>
                  post(`/tasks/${taskId}/transition`, {
                    to: 'ready',
                    reason: rejectReason,
                    expectedVersion: task.version,
                  }),
                '已驳回，任务回到待办',
              )
              setRejectOpen(false)
              setRejectReason('')
            }}
          >
            确认驳回
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}

type TimelineTone = 'default' | 'primary' | 'success' | 'warning' | 'error' | 'muted'

function useTimelineTone(tone: TimelineTone) {
  const theme = useTheme()
  const color =
    tone === 'primary'
      ? theme.palette.primary.main
      : tone === 'success'
        ? theme.palette.success.main
        : tone === 'warning'
          ? theme.palette.warning.main
          : tone === 'error'
            ? theme.palette.error.main
            : theme.palette.text.secondary
  return { color, bg: alpha(color, theme.palette.mode === 'dark' ? 0.16 : 0.09) }
}

function TimelineRow({
  icon,
  node,
  tone = 'default',
  title,
  time,
  children,
}: {
  icon?: React.ReactNode
  node?: React.ReactNode
  tone?: TimelineTone
  title: string
  time?: string
  children?: React.ReactNode
}) {
  const t = useTimelineTone(tone)
  return (
    <Box
      sx={{
        position: 'relative',
        display: 'flex',
        gap: 1.5,
        pb: 1.5,
        contentVisibility: 'auto',
        containIntrinsicSize: '120px',
      }}
    >
      <Box
        sx={{
          position: 'relative',
          zIndex: 1,
          width: 28,
          flexShrink: 0,
          display: 'flex',
          justifyContent: 'center',
          pt: 0.25,
        }}
      >
        {node || (
          <Box
            sx={{
              width: 26,
              height: 26,
              borderRadius: '2px',
              bgcolor: t.bg,
              color: t.color,
              display: 'grid',
              placeItems: 'center',
              border: '2px solid',
              borderColor: 'background.paper',
              boxShadow: (theme) => `0 0 0 1px ${theme.palette.divider}`,
            }}
          >
            {icon}
          </Box>
        )}
      </Box>
      <Box sx={{ flexGrow: 1, minWidth: 0, pt: 0.25 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography
            variant="body2"
            fontWeight={650}
            sx={{ lineHeight: 1.4, minWidth: 0, wordBreak: 'break-word' }}
          >
            {title}
          </Typography>
          {time && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ ml: 'auto', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}
            >
              {time}
            </Typography>
          )}
        </Box>
        {children && <Box sx={{ mt: 1 }}>{children}</Box>}
      </Box>
    </Box>
  )
}

const RUN_STATUS_META: Record<string, { label: string; tone: TimelineTone }> = {
  running: { label: '执行中', tone: 'primary' },
  finished: { label: '完成', tone: 'success' },
  cancelled: { label: '已取消', tone: 'error' },
  failed: { label: '失败', tone: 'error' },
  skipped: { label: '已跳过', tone: 'muted' },
}

/** Run 里程碑：头部始终可见；思考与工具调用可折叠，智能体输出始终展示。 */
function RunTimelineGroup({
  entry,
  run,
  signal,
}: {
  entry: RunEntry
  run?: Run
  signal: ExpandSignal
}) {
  const live = run?.status === 'running'
  const meta = (run && RUN_STATUS_META[run.status]) || { label: '已结束', tone: 'muted' as const }
  const t = useTimelineTone(meta.tone)

  const startAt = entry.start?.createdAt || entry.at
  const lastAt = entry.items.length > 0 ? entry.items[entry.items.length - 1].at : entry.at
  const endAt = run?.endedAt || (live ? undefined : lastAt)
  const tools = entry.items.filter(
    (it): it is Extract<ProcessItem, { kind: 'tool' }> => it.kind === 'tool',
  )
  const thoughtChars = entry.items.reduce(
    (n, it) => n + (it.kind === 'thought' ? it.text.length : 0),
    0,
  )
  const messageCount = entry.items.filter((it) => it.kind === 'message').length
  const stageName = entry.start?.payload?.stageName || run?.stageKey || ''
  const agentName = entry.start?.payload?.agentName || ''
  const title = stageName || `Run ${entry.runId.slice(0, 8)}`
  const stats = [
    agentName,
    fmtDuration(startAt, endAt),
    run?.turnCount ? `${run.turnCount} 轮` : '',
    tools.length > 0 ? `${tools.length} 次工具调用` : '',
    thoughtChars > 0 ? `思考 ${fmtChars(thoughtChars)}` : '',
    messageCount > 0 ? `${messageCount} 段输出` : '',
  ].filter(Boolean)

  const icon = live ? (
    <AutorenewIcon sx={{ fontSize: 15 }} />
  ) : meta.tone === 'error' ? (
    <CancelIcon sx={{ fontSize: 15 }} />
  ) : (
    <CheckCircleIcon sx={{ fontSize: 15 }} />
  )

  return (
    <Box
      sx={{ position: 'relative', pb: 2, contentVisibility: 'auto', containIntrinsicSize: '320px' }}
    >
      <Box sx={{ display: 'flex', gap: 1.5 }}>
        <Box
          sx={{
            position: 'relative',
            zIndex: 1,
            width: 28,
            flexShrink: 0,
            display: 'flex',
            justifyContent: 'center',
            pt: 0.25,
          }}
        >
          <Box
            sx={{
              width: 26,
              height: 26,
              borderRadius: '2px',
              bgcolor: t.bg,
              color: t.color,
              display: 'grid',
              placeItems: 'center',
              border: '2px solid',
              borderColor: 'background.paper',
              boxShadow: (theme) => `0 0 0 1px ${theme.palette.divider}`,
            }}
          >
            {icon}
          </Box>
        </Box>
        <Box sx={{ flexGrow: 1, minWidth: 0, pt: 0.25 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography
              variant="body2"
              fontWeight={650}
              sx={{ lineHeight: 1.4, minWidth: 0, wordBreak: 'break-word' }}
            >
              {title}
            </Typography>
            <Chip
              size="small"
              label={meta.label}
              sx={{ height: 19, fontSize: 10.5, fontWeight: 650, bgcolor: t.bg, color: t.color }}
            />
            {live && <CircularProgress size={11} />}
            <Box sx={{ flexGrow: 1 }} />
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}
            >
              {fmtEventTime(startAt)}
              {endAt ? ` → ${fmtEventTime(endAt)}` : ''}
            </Typography>
          </Box>
          {stats.length > 0 && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: 'block', mt: 0.25 }}
            >
              {stats.join(' · ')}
            </Typography>
          )}
        </Box>
      </Box>
      <Box sx={{ ml: '40px', mt: 1.25 }}>
        <Paper
          elevation={0}
          sx={{
            p: 1.5,
            bgcolor: 'background.default',
            border: '1px solid',
            borderColor: 'divider',
            borderRadius: 1,
          }}
        >
          <RunProcessBody items={entry.items} live={live} signal={signal} />
        </Paper>
      </Box>
    </Box>
  )
}

type SeqItem =
  { kind: 'thought'; text: string; at: string } | { kind: 'tool'; at: string; tool: ToolCallView }
type RunBlock =
  | { kind: 'process'; items: SeqItem[] }
  | { kind: 'message'; text: string }
  | { kind: 'plan'; entries: any[] }

/** Run 过程：以输出消息为界切块；块内保留思考/工具的真实穿插顺序。 */
function RunProcessBody({
  items,
  live,
  signal,
}: {
  items: ProcessItem[]
  live: boolean
  signal: ExpandSignal
}) {
  const blocks = useMemo(() => {
    const out: RunBlock[] = []
    for (const it of items) {
      if (it.kind === 'thought' || it.kind === 'tool') {
        let last = out[out.length - 1]
        if (!last || last.kind !== 'process') {
          last = { kind: 'process', items: [] }
          out.push(last)
        }
        last.items.push(it)
      } else if (it.kind === 'message') {
        out.push({ kind: 'message', text: it.text })
      } else {
        out.push({ kind: 'plan', entries: it.entries })
      }
    }
    return out
  }, [items])

  if (blocks.length === 0) {
    return (
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        该 Run 没有过程明细。
      </Typography>
    )
  }

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 1.25 }}>
      {blocks.map((b, i) => {
        const isLast = i === blocks.length - 1
        return b.kind === 'process' ? (
          <RunProcessSection key={i} items={b.items} live={live && isLast} signal={signal} />
        ) : b.kind === 'message' ? (
          <RunOutputBlock key={i} text={b.text} live={live && isLast} />
        ) : (
          <RunPlanCard key={i} entries={b.entries} />
        )
      })}
    </Box>
  )
}

/** 执行过程：默认折叠；展开后按发生顺序交替展示思考与工具调用。 */
function RunProcessSection({
  items,
  live,
  signal,
}: {
  items: SeqItem[]
  live: boolean
  signal: ExpandSignal
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (signal) setOpen(signal.open)
  }, [signal])
  const segments = useMemo(() => {
    const out: Array<{ kind: 'thought'; text: string } | { kind: 'tools'; tools: ToolCallView[] }> =
      []
    for (const it of items) {
      const last = out[out.length - 1]
      if (it.kind === 'thought') {
        if (last && last.kind === 'thought') last.text += '\n\n' + it.text
        else out.push({ kind: 'thought', text: it.text })
      } else if (last && last.kind === 'tools') {
        last.tools.push(it.tool)
      } else {
        out.push({ kind: 'tools', tools: [it.tool] })
      }
    }
    return out
  }, [items])
  const thoughtCount = segments.filter((s) => s.kind === 'thought').length
  const toolCount = items.length - thoughtCount
  return (
    <Box>
      <Box
        onClick={() => setOpen((v) => !v)}
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.75,
          cursor: 'pointer',
          color: 'text.secondary',
          py: 0.25,
          '&:hover': { color: 'text.primary' },
        }}
      >
        <PsychologyOutlinedIcon sx={{ fontSize: 15 }} />
        <Typography variant="caption" fontWeight={650}>
          执行过程
        </Typography>
        {thoughtCount > 0 && (
          <Chip
            size="small"
            variant="outlined"
            label={`思考 ${thoughtCount} 段`}
            sx={{ height: 17, fontSize: 10 }}
          />
        )}
        {toolCount > 0 && (
          <Chip
            size="small"
            variant="outlined"
            label={`工具 ${toolCount} 次`}
            sx={{ height: 17, fontSize: 10 }}
          />
        )}
        {live && <CircularProgress size={9} />}
        <ExpandMoreIcon
          sx={{
            fontSize: 16,
            transition: 'transform .15s',
            transform: open ? 'rotate(180deg)' : 'none',
          }}
        />
      </Box>
      <Collapse in={open} timeout="auto" unmountOnExit>
        <Box
          sx={{
            mt: 0.5,
            pl: 1.5,
            ml: 0.5,
            borderLeft: '2px solid',
            borderColor: 'divider',
            display: 'grid',
            gridTemplateColumns: 'minmax(0,1fr)',
            gap: 0.6,
          }}
        >
          {segments.map((seg, i) =>
            seg.kind === 'thought' ? (
              <RunThought
                key={i}
                text={seg.text}
                live={live && i === segments.length - 1}
                signal={signal}
              />
            ) : (
              <Box key={i} sx={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 0.3 }}>
                {seg.tools.map((t, j) => (
                  <ToolRow key={t.id || j} tool={t} />
                ))}
              </Box>
            ),
          )}
        </Box>
      </Collapse>
    </Box>
  )
}

/** 单段思考：折叠时只显示首行摘要，展开后看全文。 */
function RunThought({ text, live, signal }: { text: string; live: boolean; signal: ExpandSignal }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (signal) setOpen(signal.open)
  }, [signal])
  const preview = text.replace(/\s+/g, ' ').trim()
  return (
    <Box>
      <Box
        onClick={() => setOpen((v) => !v)}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
          cursor: 'pointer',
          minWidth: 0,
          overflow: 'hidden',
          color: 'text.secondary',
          '&:hover': { color: 'text.primary' },
        }}
      >
        <LightbulbOutlinedIcon sx={{ fontSize: 14, flexShrink: 0 }} />
        <Typography variant="caption" fontWeight={650} sx={{ flexShrink: 0 }}>
          思考
        </Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{
            flexGrow: 1,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {preview}
        </Typography>
        {live && <CircularProgress size={9} />}
        <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
          {fmtChars(text.length)}
        </Typography>
        <ExpandMoreIcon
          sx={{
            fontSize: 15,
            transition: 'transform .15s',
            transform: open ? 'rotate(180deg)' : 'none',
          }}
        />
      </Box>
      <Collapse in={open} timeout="auto" unmountOnExit>
        <Box
          component="pre"
          sx={{
            m: 0,
            mt: 0.5,
            pl: 1.25,
            borderLeft: '1px dashed',
            borderColor: 'divider',
            fontFamily: 'inherit',
            fontSize: 12.5,
            lineHeight: 1.7,
            color: 'text.secondary',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxHeight: 320,
            overflowY: 'auto',
          }}
        >
          {text}
        </Box>
      </Collapse>
    </Box>
  )
}

/** 智能体输出：始终完整展示（Markdown）。 */
function RunOutputBlock({ text, live }: { text: string; live: boolean }) {
  return (
    <Box>
      <Box
        sx={{ display: 'flex', alignItems: 'center', gap: 0.5, color: 'text.secondary', mb: 0.5 }}
      >
        <SmartToyIcon sx={{ fontSize: 13 }} />
        <Typography variant="caption" fontWeight={650}>
          智能体输出
        </Typography>
        {live && <CircularProgress size={9} />}
      </Box>
      <Paper elevation={0} sx={{ p: 1.5, bgcolor: 'action.hover', borderRadius: 1 }}>
        <Markdown text={text} />
      </Paper>
    </Box>
  )
}

function RunPlanCard({ entries }: { entries: any[] }) {
  if (entries.length === 0) return null
  return (
    <Paper
      elevation={0}
      sx={{
        p: 1.25,
        bgcolor: 'background.paper',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1.25,
      }}
    >
      {entries.map((e: any, j: number) => (
        <Box key={j} sx={{ display: 'flex', alignItems: 'center', gap: 0.75, py: 0.2 }}>
          {e.status === 'completed' ? (
            <CheckCircleIcon sx={{ fontSize: 15, color: 'success.main' }} />
          ) : e.status === 'in_progress' ? (
            <AutorenewIcon sx={{ fontSize: 15, color: 'primary.main' }} />
          ) : (
            <RadioButtonUncheckedIcon sx={{ fontSize: 15, color: 'text.disabled' }} />
          )}
          <Typography variant="body2">{e.content}</Typography>
        </Box>
      ))}
    </Paper>
  )
}

/** 按节点取最新 Run，供流程图与时间轴共用。 */
function useStageStatus(runs: Run[]) {
  return useMemo(() => {
    const latest = new Map<string, Run>()
    for (const r of runs) if (r.stageKey) latest.set(r.stageKey, r)
    const statusOf = (key: string) => {
      const r = latest.get(key)
      if (!r) return 'pending'
      if (r.status === 'finished') return 'succeeded'
      if (r.status === 'running') return 'running'
      if (r.status === 'skipped') return 'skipped'
      if (r.status === 'cancelled') return 'cancelled'
      return 'failed'
    }
    const metaOf = (key: string) => {
      const r = latest.get(key)
      if (!r) return undefined
      return `${r.turnCount} 轮${r.retryCount > 0 ? ` · 重试 #${r.retryCount}` : ''}${r.headSha ? ` · ${r.headSha.slice(0, 8)}` : ''}`
    }
    return { latest, statusOf, metaOf }
  }, [runs])
}

/** 任务详情内嵌的工作流状态面板。 */
function WorkflowStatusPanel({
  workflow,
  runs,
  projects,
  agents,
  taskStatus,
  onDetail,
}: {
  workflow: Workflow
  runs: Run[]
  projects: Project[]
  agents: Agent[]
  taskStatus: string
  onDetail: () => void
}) {
  const [open, setOpen] = useState(taskStatus === 'in_progress' || taskStatus === 'blocked')
  const lanes = useMemo(() => parseJson<WorkflowLane[]>(workflow.lanes, []), [workflow.lanes])
  const stages = useMemo(
    () => autoLayout(parseJson<WorkflowStage[]>(workflow.stages, []), lanes),
    [workflow.stages, lanes],
  )
  const laneBands = useMemo(() => laneLayout(lanes, stages), [lanes, stages])
  const { statusOf, metaOf } = useStageStatus(runs)
  const done = stages.filter((s) => ['succeeded', 'skipped'].includes(statusOf(s.key))).length
  const failed = stages.some((s) => ['failed', 'cancelled'].includes(statusOf(s.key)))
  const running = stages.some((s) => statusOf(s.key) === 'running')
  const allDone = stages.length > 0 && done === stages.length
  const pct = stages.length ? Math.round((done / stages.length) * 100) : 0
  const summary = failed
    ? '存在失败节点'
    : running
      ? '正在执行'
      : allDone
        ? '全部完成'
        : taskStatus === 'in_progress'
          ? '等待节点就绪'
          : '未开始'
  const barColor: 'error' | 'success' | 'primary' = failed
    ? 'error'
    : allDone
      ? 'success'
      : 'primary'
  const contentBottom = Math.max(
    0,
    ...stages.map(
      (stage) =>
        (stage.y ?? 0) + (stage.kind === 'workflow' ? stageSize(stage).height : NODE_H_STATUS),
    ),
    ...laneBands.map((band) => band.top + band.height),
  )
  const canvasHeight = Math.min(520, Math.max(260, contentBottom + 80))
  return (
    <Paper
      elevation={0}
      sx={{
        mb: 3,
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1,
        overflow: 'hidden',
        bgcolor: 'background.default',
      }}
    >
      <Box
        sx={{
          px: 2,
          py: 1.5,
          display: 'flex',
          alignItems: 'center',
          gap: 1.25,
          flexWrap: 'wrap',
          bgcolor: 'background.paper',
        }}
      >
        <Box
          sx={{
            width: 30,
            height: 30,
            borderRadius: 1,
            display: 'grid',
            placeItems: 'center',
            bgcolor: 'action.selected',
            color: 'primary.main',
          }}
        >
          <AccountTreeIcon sx={{ fontSize: 17 }} />
        </Box>
        <Box sx={{ flexGrow: 1, minWidth: 140 }}>
          <Typography variant="subtitle2" noWrap>
            {workflow.name}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            工作流 · {done}/{stages.length} 节点完成
          </Typography>
        </Box>
        <Chip
          size="small"
          label={summary}
          color={failed ? 'error' : allDone ? 'success' : running ? 'primary' : 'default'}
          sx={{ height: 23, flexShrink: 0 }}
        />
        <Button size="small" onClick={onDetail} sx={{ flexShrink: 0 }}>
          查看流程
        </Button>
        <IconButton
          size="small"
          onClick={() => setOpen((v) => !v)}
          aria-label={open ? '收起工作流状态' : '展开工作流状态'}
          sx={{ flexShrink: 0 }}
        >
          {open ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
        </IconButton>
      </Box>
      <LinearProgress variant="determinate" value={pct} color={barColor} sx={{ height: 4 }} />
      {open && (
        <>
          <Box
            sx={{
              display: 'flex',
              gap: 2,
              px: 2,
              py: 1,
              flexWrap: 'wrap',
              borderBottom: '1px solid',
              borderColor: 'divider',
              bgcolor: 'background.paper',
            }}
          >
            {(
              [
                ['succeeded', '已完成', 'success.main'],
                ['running', '执行中', 'primary.main'],
                ['pending', '待执行', 'text.disabled'],
                ['failed', '失败', 'error.main'],
                ['skipped', '已跳过', 'text.secondary'],
              ] as const
            ).map(([k, label, color]) => (
              <Box key={k} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: color }} />
                <Typography variant="caption" color="text.secondary">
                  {label}
                </Typography>
              </Box>
            ))}
          </Box>
          <Box sx={{ height: canvasHeight }}>
            <WorkflowCanvas
              readonly
              stages={stages}
              lanes={lanes}
              agents={agents}
              projects={projects}
              selected={null}
              onChange={() => {}}
              onSelect={() => {}}
              statusOf={statusOf}
              metaOf={metaOf}
            />
          </Box>
        </>
      )}
    </Paper>
  )
}

function MetaRow({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'flex-start' }}>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ width: 64, flexShrink: 0, pt: 0.25 }}
      >
        {k}
      </Typography>
      <Box sx={{ minWidth: 0, wordBreak: 'break-word', flexGrow: 1 }}>
        {typeof v === 'string' ? <Typography variant="body2">{v}</Typography> : v}
      </Box>
    </Box>
  )
}

function ManualConfirmControl({
  checked,
  onChange,
  title,
  description,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  title: string
  description: string
}) {
  const theme = useTheme()
  return (
    <Box
      role="checkbox"
      aria-checked={checked}
      tabIndex={0}
      onClick={() => onChange(!checked)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onChange(!checked)
        }
      }}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1.25,
        m: 0,
        mt: 0.25,
        p: 1.25,
        width: '100%',
        borderRadius: 1.25,
        border: '1px solid',
        borderColor: checked ? 'success.main' : 'divider',
        bgcolor: checked
          ? alpha(theme.palette.success.main, theme.palette.mode === 'dark' ? 0.1 : 0.06)
          : 'background.default',
        cursor: 'pointer',
        userSelect: 'none',
        transition: 'border-color .15s, background-color .15s',
        '&:hover': { borderColor: checked ? 'success.main' : 'text.secondary' },
        '&:focus-visible': {
          outline: '2px solid',
          outlineColor: 'primary.main',
          outlineOffset: 2,
        },
      }}
    >
      <Box
        sx={{
          width: 22,
          height: 22,
          flexShrink: 0,
          display: 'grid',
          placeItems: 'center',
          color: checked ? 'success.main' : 'text.disabled',
        }}
      >
        {checked ? (
          <CheckCircleIcon sx={{ fontSize: 22 }} />
        ) : (
          <RadioButtonUncheckedIcon sx={{ fontSize: 22 }} />
        )}
      </Box>
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Typography variant="body2" fontWeight={650}>
          {title}
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
          {description}
        </Typography>
      </Box>
      {checked && (
        <Chip
          size="small"
          color="success"
          label="已确认"
          sx={{ height: 20, fontSize: 10, flexShrink: 0 }}
        />
      )}
    </Box>
  )
}

function DeliveryRow({
  d,
  projectName,
  canPush,
  pushing,
  onPush,
  onSaved,
}: {
  d: Delivery
  projectName: string
  canPush: boolean
  pushing: boolean
  onPush: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const [url, setUrl] = useState(d.prUrl || '')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!url.trim()) return
    setBusy(true)
    try {
      await post(`/tasks/${d.taskId}/deliveries`, { deliveryId: d.id, prUrl: url.trim() })
      toast('PR/MR 链接已保存', 'success')
      onSaved()
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Box
      sx={{
        p: 1.25,
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1.25,
        bgcolor: 'background.default',
      }}
    >
      <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', mb: 0.75 }}>
        {d.prState === 'merged' ? (
          <CheckCircleIcon sx={{ fontSize: 16, color: 'success.main', flexShrink: 0 }} />
        ) : (
          <LinkOutlinedIcon sx={{ fontSize: 16, color: 'text.secondary', flexShrink: 0 }} />
        )}
        <Typography variant="body2" fontWeight={650} sx={{ flexGrow: 1, minWidth: 0 }}>
          {projectName}
        </Typography>
        <Chip
          size="small"
          variant={d.prState === 'merged' ? 'filled' : 'outlined'}
          label={deliveryStateLabel(d.prState)}
          color={d.prState === 'merged' ? 'success' : 'default'}
          sx={{ height: 21, fontSize: 10.5 }}
        />
      </Box>
      <Typography
        variant="caption"
        color="text.secondary"
        display="block"
        sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
      >
        {d.nodeKey} · <code>{d.branch || '—'}</code>
      </Typography>
      {d.prState !== 'merged' && (
        <Box sx={{ display: 'flex', gap: 0.75, mt: 1, flexWrap: 'wrap' }}>
          {canPush && (
            <Button
              size="small"
              variant="contained"
              startIcon={<OpenInNewIcon />}
              disabled={busy || pushing}
              onClick={onPush}
              sx={{ width: { xs: '100%', sm: 'auto' } }}
            >
              {pushing ? '正在推送…' : '推送并打开创建页'}
            </Button>
          )}
          <TextField
            size="small"
            fullWidth
            placeholder="粘贴 PR/MR 链接"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            sx={{ flex: '1 1 220px' }}
          />
          <Button
            size="small"
            variant="outlined"
            disabled={busy || !url.trim()}
            onClick={() => void save()}
          >
            保存
          </Button>
        </Box>
      )}
      {d.prUrl && (
        <Link
          href={d.prUrl}
          target="_blank"
          rel="noreferrer"
          variant="body2"
          sx={{ mt: 0.75, display: 'inline-flex', alignItems: 'center', gap: 0.25 }}
        >
          打开 PR/MR <OpenInNewIcon sx={{ fontSize: 12 }} />
        </Link>
      )}
      {d.prState === 'merged' && d.mergeCommit && (
        <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
          合并提交 <code>{d.mergeCommit.slice(0, 10)}</code>
        </Typography>
      )}
    </Box>
  )
}

function WorkflowFlowPanel({
  workflow,
  runs,
  projects,
  agents,
  taskStatus,
  workflowInputs,
  isAdmin,
  onRewind,
  onSkip,
}: {
  workflow: Workflow
  runs: Run[]
  projects: Project[]
  agents: Agent[]
  taskStatus: string
  workflowInputs: string
  isAdmin: boolean
  onRewind: (key: string) => void
  onSkip: (key: string) => void
}) {
  const lanes = useMemo(() => parseJson<WorkflowLane[]>(workflow.lanes, []), [workflow.lanes])
  const stages = useMemo(
    () => autoLayout(parseJson<WorkflowStage[]>(workflow.stages, []), lanes),
    [workflow.stages, lanes],
  )
  const inputs = useMemo(
    () => parseJson<Record<string, string>>(workflowInputs, {}),
    [workflowInputs],
  )
  const { latest, statusOf, metaOf } = useStageStatus(runs)
  const levelOf = (s: WorkflowStage, depth = 0): number => {
    const upstream = [...s.dependsOn, ...Object.values(s.cases || {})]
    if (depth > 20 || upstream.length === 0) return 0
    return (
      1 +
      Math.max(
        ...upstream.map((k) => {
          const d = stages.find((x) => x.key === k)
          return d ? levelOf(d, depth + 1) : 0
        }),
      )
    )
  }
  const levels = new Map<number, WorkflowStage[]>()
  for (const s of stages) {
    const lv = levelOf(s)
    levels.set(lv, [...(levels.get(lv) || []), s])
  }
  return (
    <Box sx={{ p: { xs: 2, md: 3 } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
        <AccountTreeIcon sx={{ fontSize: 18, color: 'primary.main' }} />
        <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
          {workflow.name}
        </Typography>
      </Box>
      <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1.5 }}>
        节点依赖满足即自动执行；绿色为已完成，紫色为执行中，红色为失败。
      </Typography>
      {Object.keys(inputs).length > 0 && (
        <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', mb: 1.5 }}>
          {Object.entries(inputs).map(([key, value]) => (
            <Chip key={key} size="small" variant="outlined" label={`${key}: ${value}`} />
          ))}
        </Box>
      )}
      <Box
        sx={{
          height: { xs: 380, md: 480 },
          mb: 2.5,
          border: '1px solid',
          borderColor: 'divider',
          borderRadius: 1.25,
          overflow: 'hidden',
        }}
      >
        <WorkflowCanvas
          readonly
          stages={stages}
          lanes={lanes}
          agents={agents}
          projects={projects}
          selected={null}
          onChange={() => {}}
          onSelect={() => {}}
          statusOf={statusOf}
          metaOf={metaOf}
        />
      </Box>
      <Box sx={{ display: 'grid', gap: 2 }}>
        {[...levels.keys()]
          .sort((a, b) => a - b)
          .map((lv) => (
            <Box key={lv}>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ mb: 0.75, display: 'block' }}
              >
                第 {lv + 1} 层
              </Typography>
              <Box
                sx={{
                  display: 'grid',
                  gap: 1.25,
                  gridTemplateColumns: { xs: '1fr', md: 'repeat(auto-fill, minmax(240px, 1fr))' },
                }}
              >
                {levels.get(lv)!.map((s) => {
                  const st = statusOf(s.key)
                  const r = latest.get(s.key)
                  const incoming = [
                    ...s.dependsOn,
                    ...stages
                      .filter(
                        (source) =>
                          source.kind === 'condition' &&
                          Object.values(source.cases || {}).includes(s.key),
                      )
                      .map((source) => source.key),
                  ]
                  return (
                    <Paper
                      key={s.key}
                      elevation={0}
                      sx={{
                        p: 1.5,
                        border: '1px solid',
                        borderColor: 'divider',
                        borderRadius: 1.25,
                      }}
                    >
                      <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', mb: 0.75 }}>
                        <Typography variant="body2" fontWeight={650} sx={{ flexGrow: 1 }}>
                          {s.name || s.key}
                        </Typography>
                        <Chip
                          size="small"
                          color={STAGE_COLOR[st] as any}
                          label={STAGE_LABEL[st] || st}
                          variant={st === 'pending' ? 'outlined' : 'filled'}
                        />
                      </Box>
                      {s.kind === 'condition' ? (
                        <Typography variant="caption" color="text.secondary" display="block">
                          逻辑判断：{s.condition?.left} {s.condition?.op} {s.condition?.right || ''}
                          {' · '}TRUE → {s.cases?.true || '未连接'} / FALSE →{' '}
                          {s.cases?.false || '未连接'}
                        </Typography>
                      ) : (
                        <Typography variant="caption" color="text.secondary" display="block">
                          项目：{projects.find((p) => p.id === s.projectId)?.name || '继承主项目'} ·
                          智能体：
                          {agents.find((a) => a.id === s.agentId)?.name || s.agentId.slice(0, 8)}
                        </Typography>
                      )}
                      <Typography variant="caption" color="text.secondary" display="block">
                        {incoming.length ? `依赖：${incoming.join(', ')}` : '入口节点'}
                        {s.when ? ` · 跳过条件：${s.when}` : ''}
                        {s.kind !== 'condition' ? ` · 重试上限 ${s.maxRetries ?? 2}` : ''}
                      </Typography>
                      {r && (
                        <Typography variant="caption" color="text.secondary" display="block">
                          {r.turnCount} 轮{r.retryCount > 0 ? ` · 重试 #${r.retryCount}` : ''}
                          {r.headSha ? ` · ${r.headSha.slice(0, 8)}` : ''}
                        </Typography>
                      )}
                      <Box sx={{ display: 'flex', gap: 1 }}>
                        {isAdmin &&
                          (taskStatus === 'blocked' ||
                            taskStatus === 'review' ||
                            taskStatus === 'done') && (
                            <Button size="small" sx={{ mt: 0.75 }} onClick={() => onRewind(s.key)}>
                              从该节点返工
                            </Button>
                          )}
                        {isAdmin &&
                          taskStatus === 'in_progress' &&
                          s.kind !== 'condition' &&
                          st !== 'succeeded' &&
                          st !== 'skipped' && (
                            <Button size="small" sx={{ mt: 0.75 }} onClick={() => onSkip(s.key)}>
                              跳过
                            </Button>
                          )}
                      </Box>
                    </Paper>
                  )
                })}
              </Box>
            </Box>
          ))}
      </Box>
    </Box>
  )
}
