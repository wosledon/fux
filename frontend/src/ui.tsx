import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import {
  Box,
  Typography,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  Snackbar,
  Alert,
  Chip,
  Avatar as MuiAvatar,
  IconButton,
  Tooltip,
} from '@mui/material'
import { alpha, useTheme } from '@mui/material/styles'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import InboxIcon from '@mui/icons-material/Inbox'
import DeleteIcon from '@mui/icons-material/Delete'
import BuildOutlinedIcon from '@mui/icons-material/BuildOutlined'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined'
import TerminalIcon from '@mui/icons-material/Terminal'
import SearchIcon from '@mui/icons-material/Search'
import { STATUS_LABEL, type TaskStatus } from './api'
import { BODY_FONT, DISPLAY_FONT, MONO_FONT, SIGNAL, STATUS_ACCENT } from './theme'

/** 流动标：橙色票根上的三笔加速斜线。 */
export function Logo({
  size = 30,
  inverted = false,
  wordmark = true,
}: {
  size?: number
  inverted?: boolean
  wordmark?: boolean
}) {
  return (
    <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 1.1 }}>
      <Box
        component="svg"
        viewBox="0 0 28 28"
        width={size}
        height={size}
        aria-hidden
        sx={{ display: 'block', flexShrink: 0, borderRadius: '2px' }}
      >
        <rect width="28" height="28" rx="2" fill={SIGNAL} />
        <path
          d="M8.2 15.2 L12 7.6 M13.2 21 L17.6 7 M18.8 21 L23.2 7"
          stroke="#171913"
          strokeWidth="2.7"
          strokeLinecap="butt"
        />
      </Box>
      {wordmark && (
        <Typography
          sx={{
            fontFamily: DISPLAY_FONT,
            fontWeight: 700,
            fontSize: size * 0.66,
            lineHeight: 1,
            letterSpacing: '-0.045em',
            color: inverted ? '#F4F1E6' : 'text.primary',
          }}
        >
          Fux
        </Typography>
      )}
    </Box>
  )
}

export function PageHeader({
  title,
  desc,
  actions,
  rule = true,
}: {
  title: string
  desc?: string
  actions?: ReactNode
  rule?: boolean
}) {
  return (
    <Box
      component="header"
      sx={{
        display: 'flex',
        alignItems: { xs: 'stretch', sm: 'flex-end' },
        flexDirection: { xs: 'column', sm: 'row' },
        gap: 2,
        mb: 3,
        pb: rule ? 2.25 : 0,
        borderBottom: rule ? '1px solid' : 'none',
        borderColor: 'divider',
      }}
    >
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Typography variant="h4" sx={{ fontSize: { xs: 23, md: 27 } }}>
          {title}
        </Typography>
        {desc && (
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ mt: 0.75, maxWidth: 720, lineHeight: 1.7 }}
          >
            {desc}
          </Typography>
        )}
      </Box>
      {actions && (
        <Box
          sx={{
            display: 'flex',
            gap: 1,
            flexWrap: 'wrap',
            alignItems: 'center',
            flexShrink: 0,
            pb: { sm: 0.25 },
          }}
        >
          {actions}
        </Box>
      )}
    </Box>
  )
}

export function EmptyState({
  icon,
  title,
  desc,
  action,
}: {
  icon?: ReactNode
  title: string
  desc?: string
  action?: ReactNode
}) {
  return (
    <Box sx={{ textAlign: 'center', py: 8, px: 3 }}>
      <Box
        sx={{
          width: 46,
          height: 46,
          display: 'grid',
          placeItems: 'center',
          mx: 'auto',
          mb: 2,
          border: '1px dashed',
          borderColor: 'divider',
          borderRadius: 1,
          color: 'text.secondary',
          '& svg': { fontSize: 21 },
        }}
      >
        {icon || <InboxIcon />}
      </Box>
      <Typography variant="subtitle1" fontWeight={700}>
        {title}
      </Typography>
      {desc && (
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ mt: 0.75, mb: 2.5, maxWidth: 430, mx: 'auto', lineHeight: 1.7 }}
        >
          {desc}
        </Typography>
      )}
      {action}
    </Box>
  )
}

const HUES = [210, 260, 320, 20, 150, 180, 45, 285]
export function PersonAvatar({ name, size = 26 }: { name?: string; size?: number }) {
  const theme = useTheme()
  const n = name || '?'
  let h = 0
  for (const c of n) h = (h * 31 + c.charCodeAt(0)) % 997
  const hue = HUES[h % HUES.length]
  const light = theme.palette.mode === 'light'
  return (
    <MuiAvatar
      sx={{
        width: size,
        height: size,
        fontSize: size * 0.42,
        fontWeight: 700,
        borderRadius: `${Math.max(2, Math.round(size * 0.12))}px`,
        bgcolor: light ? `hsl(${hue} 36% 88%)` : `hsl(${hue} 26% 22%)`,
        color: light ? `hsl(${hue} 42% 30%)` : `hsl(${hue} 58% 76%)`,
        fontFamily: BODY_FONT,
      }}
    >
      {n.slice(0, 1).toUpperCase()}
    </MuiAvatar>
  )
}

export function StatusChip({ status }: { status: TaskStatus }) {
  const theme = useTheme()
  const c =
    theme.palette.mode === 'light'
      ? STATUS_ACCENT[status] || '#777466'
      : {
          planning: theme.palette.text.secondary,
          ready: theme.palette.info.main,
          in_progress: theme.palette.primary.main,
          review: theme.palette.secondary.main,
          blocked: theme.palette.error.main,
          done: theme.palette.success.main,
          archived: theme.palette.text.secondary,
          cancelled: theme.palette.text.secondary,
        }[status] || theme.palette.text.secondary
  return (
    <Chip
      size="small"
      label={STATUS_LABEL[status] || status}
      icon={
        <Box
          sx={{
            width: 5,
            height: 5,
            bgcolor: c,
            display: 'inline-block',
            flexShrink: 0,
          }}
        />
      }
      sx={{
        bgcolor: alpha(c, theme.palette.mode === 'dark' ? 0.13 : 0.07),
        color: c,
        border: `1px solid ${alpha(c, 0.3)}`,
        fontWeight: 600,
        '& .MuiChip-icon': { marginLeft: '7px', marginRight: '-3px' },
        '& .MuiChip-label': { paddingLeft: '6px', paddingRight: '7px' },
      }}
    />
  )
}

// ---------- 全局 Toast ----------
interface Toast {
  msg: string
  severity: 'success' | 'error' | 'info' | 'warning'
}
const ToastCtx = createContext<(msg: string, severity?: Toast['severity']) => void>(() => {})
export const useToast = () => useContext(ToastCtx)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null)
  const push = useCallback(
    (msg: string, severity: Toast['severity'] = 'info') => setToast({ msg, severity }),
    [],
  )
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <Snackbar
        open={!!toast}
        autoHideDuration={4200}
        onClose={() => setToast(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert
          severity={toast?.severity || 'info'}
          onClose={() => setToast(null)}
          variant="outlined"
          sx={{
            bgcolor: 'background.paper',
            borderColor: 'divider',
            color: 'text.primary',
            borderRadius: 1,
            boxShadow: '0 12px 34px rgba(10,11,8,0.18)',
            '& .MuiAlert-icon': { fontSize: 19 },
          }}
        >
          {toast?.msg}
        </Alert>
      </Snackbar>
    </ToastCtx.Provider>
  )
}

// ---------- 全局确认 ----------
interface ConfirmOpts {
  title: string
  content?: string
  danger?: boolean
  okText?: string
}
const ConfirmCtx = createContext<(opts: ConfirmOpts) => Promise<boolean>>(async () => false)
export const useConfirm = () => useContext(ConfirmCtx)

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOpts | null>(null)
  const [resolver, setResolver] = useState<((v: boolean) => void) | null>(null)
  const confirm = useCallback((o: ConfirmOpts) => {
    setOpts(o)
    return new Promise<boolean>((res) => setResolver(() => res))
  }, [])
  const close = (v: boolean) => {
    resolver?.(v)
    setOpts(null)
    setResolver(null)
  }
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Dialog open={!!opts} onClose={() => close(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{opts?.title}</DialogTitle>
        {opts?.content && (
          <DialogContent>
            <DialogContentText>{opts.content}</DialogContentText>
          </DialogContent>
        )}
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => close(false)}>取消</Button>
          <Button
            variant="contained"
            color={opts?.danger ? 'error' : 'primary'}
            onClick={() => close(true)}
          >
            {opts?.okText || '确定'}
          </Button>
        </DialogActions>
      </Dialog>
    </ConfirmCtx.Provider>
  )
}

// ---------- 带确认的删除按钮 ----------
export function DeleteButton({
  onDelete,
  title = '删除',
  content,
}: {
  onDelete: () => Promise<any>
  title?: string
  content?: string
}) {
  const confirm = useConfirm()
  const toast = useToast()
  return (
    <Tooltip title={title}>
      <IconButton
        size="small"
        onClick={async () => {
          if (
            await confirm({
              title: `确认${title}？`,
              content: content || '此操作不可撤销。',
              danger: true,
              okText: title,
            })
          ) {
            try {
              await onDelete()
              toast(`${title}成功`, 'success')
            } catch (e: any) {
              toast(e.message, 'error')
            }
          }
        }}
      >
        <DeleteIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  )
}

// ---------- Markdown 渲染 ----------
export function Markdown({ text }: { text: string }) {
  return (
    <Box
      sx={{
        fontSize: 14,
        lineHeight: 1.75,
        wordBreak: 'break-word',
        color: 'text.primary',
        '& > :first-of-type': { mt: 0 },
        '& > :last-child': { mb: 0 },
        '& p': { my: 1 },
        '& h1, & h2, & h3, & h4': {
          fontFamily: DISPLAY_FONT,
          fontWeight: 700,
          mt: 2,
          mb: 1,
          lineHeight: 1.4,
          letterSpacing: '-0.015em',
        },
        '& h1': { fontSize: 22 },
        '& h2': { fontSize: 18 },
        '& h3': { fontSize: 16 },
        '& h4': { fontSize: 14.5 },
        '& ul, & ol': { pl: 3, my: 1 },
        '& li': { my: 0.35 },
        '& li > p': { my: 0.25 },
        '& blockquote': {
          borderLeft: '2px solid',
          borderColor: 'primary.main',
          pl: 1.5,
          color: 'text.secondary',
          my: 1,
          ml: 0,
        },
        '& a': {
          color: 'primary.main',
          textDecoration: 'underline',
          textUnderlineOffset: 2,
          textDecorationThickness: 1,
        },
        '& hr': { border: 0, borderTop: '1px solid', borderColor: 'divider', my: 2 },
        '& table': {
          borderCollapse: 'collapse',
          width: '100%',
          my: 1.5,
          fontSize: 13,
          display: 'block',
          overflowX: 'auto',
        },
        '& th, & td': {
          border: '1px solid',
          borderColor: 'divider',
          px: 1,
          py: 0.5,
          textAlign: 'left',
        },
        '& th': { bgcolor: 'action.hover', fontWeight: 700 },
        '& code': {
          px: 0.5,
          py: 0.1,
          borderRadius: 0.5,
          bgcolor: 'action.hover',
          fontFamily: MONO_FONT,
          fontSize: '0.92em',
        },
        '& pre': {
          bgcolor: '#14150F',
          color: '#E9E5D8',
          border: '1px solid #2E2F25',
          p: 1.5,
          borderRadius: 1,
          overflowX: 'auto',
          my: 1.25,
          lineHeight: 1.6,
        },
        '& pre code': {
          bgcolor: 'transparent',
          color: 'inherit',
          p: 0,
          fontSize: 12.5,
          fontFamily: MONO_FONT,
        },
      }}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </Box>
  )
}

// ---------- 智能体工具调用展示 ----------
export interface ToolCallView {
  id: string
  title: string
  status: string
  kind?: string
  detail?: string
}

export const TOOL_STATUS: Record<string, string> = {
  pending: '等待',
  in_progress: '执行中',
  running: '执行中',
  completed: '完成',
  failed: '失败',
}

export const TOOL_TITLE_ALIAS: Record<string, string> = {
  execute: '执行命令',
  shell: '执行命令',
  bash: '执行命令',
  read: '读取文件',
  edit: '编辑文件',
  write: '写入文件',
  patch: '编辑文件',
  search: '搜索',
  grep: '搜索',
  glob: '查找文件',
  list: '列目录',
  fetch: '请求数据',
  webfetch: '请求数据',
  think: '思考',
  other: '工具',
}

/** 从 rawInput 提取可读的工具操作摘要（命令 / 路径 / 搜索词等）。 */
export function toolDetail(raw: any): string | undefined {
  if (typeof raw === 'string') {
    const s = raw.trim()
    return s ? s.slice(0, 200) : undefined
  }
  if (!raw || typeof raw !== 'object') return undefined
  for (const key of [
    'command',
    'path',
    'filePath',
    'pattern',
    'query',
    'description',
    'url',
    'name',
  ]) {
    const v = (raw as Record<string, unknown>)[key]
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 200)
  }
  return undefined
}

export function ToolIcon({ kind }: { kind?: string }) {
  const sx = { fontSize: 14 }
  switch (kind) {
    case 'edit':
    case 'write':
    case 'patch':
      return <EditOutlinedIcon sx={sx} />
    case 'read':
    case 'list':
      return <DescriptionOutlinedIcon sx={sx} />
    case 'execute':
    case 'shell':
    case 'bash':
      return <TerminalIcon sx={sx} />
    case 'search':
    case 'grep':
    case 'glob':
      return <SearchIcon sx={sx} />
    default:
      return <BuildOutlinedIcon sx={sx} />
  }
}

export function ToolRow({ tool }: { tool: ToolCallView }) {
  const color =
    tool.status === 'completed'
      ? 'success.main'
      : tool.status === 'failed'
        ? 'error.main'
        : 'primary.main'
  const title = tool.title ? TOOL_TITLE_ALIAS[tool.title] || tool.title : '工具'
  const label = tool.detail ? `${title} · ${tool.detail}` : title
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
      <Box sx={{ color: 'text.disabled', display: 'flex', flexShrink: 0 }}>
        <ToolIcon kind={tool.kind} />
      </Box>
      <Typography
        variant="caption"
        sx={{
          flexGrow: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontFamily: MONO_FONT,
          fontSize: 11,
        }}
      >
        {label}
      </Typography>
      <Box component="span" sx={{ width: 5, height: 5, bgcolor: color, flexShrink: 0 }} />
      <Typography variant="caption" sx={{ color, flexShrink: 0, fontSize: 11 }}>
        {TOOL_STATUS[tool.status] || tool.status}
      </Typography>
    </Box>
  )
}
