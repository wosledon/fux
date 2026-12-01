import { useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate, useParams, NavLink } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box,
  ButtonBase,
  Chip,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Tooltip,
  Typography,
} from '@mui/material'
import LogoutIcon from '@mui/icons-material/Logout'
import MenuIcon from '@mui/icons-material/Menu'
import LightModeIcon from '@mui/icons-material/LightMode'
import DarkModeIcon from '@mui/icons-material/DarkMode'
import ViewKanbanIcon from '@mui/icons-material/ViewKanban'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import InboxIcon from '@mui/icons-material/Inbox'
import FolderIcon from '@mui/icons-material/Folder'
import CategoryIcon from '@mui/icons-material/Category'
import PsychologyIcon from '@mui/icons-material/Psychology'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import TerminalIcon from '@mui/icons-material/Terminal'
import SchoolIcon from '@mui/icons-material/School'
import HubIcon from '@mui/icons-material/Hub'
import PeopleIcon from '@mui/icons-material/People'
import DnsIcon from '@mui/icons-material/Dns'
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined'
import { get, workspaceEventsUrl, type Workspace } from '../api'
import { useAuth } from '../auth'
import { useColorMode } from '../ThemeModeProvider'
import { Logo, PersonAvatar } from '../ui'
import { DISPLAY_FONT, MONO_FONT, SHELL } from '../theme'

export interface WsCtx {
  wsId: string
  role: string
  workspace: Workspace
}

const NAV_GROUPS = [
  {
    label: '作业区',
    items: [
      { to: '', label: '工作看板', icon: <ViewKanbanIcon /> },
      { to: 'assistant', label: 'Fux Pilot', icon: <AutoAwesomeIcon /> },
      { to: 'inbox', label: '收件箱', icon: <InboxIcon /> },
      { to: 'projects', label: '项目', icon: <FolderIcon /> },
    ],
  },
  {
    label: '编排',
    items: [
      { to: 'agents', label: '智能体', icon: <PsychologyIcon /> },
      { to: 'workflows', label: '工作流', icon: <AccountTreeIcon /> },
    ],
  },
]

const CONFIG_ITEMS = [
  { to: 'types', label: '任务类型', icon: <CategoryIcon /> },
  { to: 'clis', label: 'CLI 接入', icon: <TerminalIcon /> },
  { to: 'skills', label: 'SKILL', icon: <SchoolIcon /> },
  { to: 'mcp', label: 'MCP', icon: <HubIcon /> },
  { to: 'members', label: '成员', icon: <PeopleIcon /> },
  { to: 'nodes', label: '节点', icon: <DnsIcon /> },
]

const RAIL_STORAGE = 'fux-rail-expanded'

export default function WorkspaceLayout() {
  const { wsId = '' } = useParams()
  const nav = useNavigate()
  const loc = useLocation()
  const qc = useQueryClient()
  const { user, logout } = useAuth()
  const { mode, toggleMode } = useColorMode()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [expanded, setExpanded] = useState(() => {
    try {
      return window.localStorage.getItem(RAIL_STORAGE) === '1'
    } catch {
      return false
    }
  })
  const [configAnchor, setConfigAnchor] = useState<HTMLElement | null>(null)
  const [userAnchor, setUserAnchor] = useState<HTMLElement | null>(null)
  const [live, setLive] = useState<'on' | 'off'>('off')
  const { data } = useQuery({
    queryKey: ['workspace', wsId],
    queryFn: () => get<{ workspace: Workspace; role: string }>(`/workspaces/${wsId}`),
  })
  const timer = useRef<number>(0)

  const { data: notifs = [] } = useQuery({
    queryKey: ['notifications', wsId],
    queryFn: () =>
      get<{ notification: { id: string }; read: boolean }[]>(`/workspaces/${wsId}/notifications`),
    refetchInterval: 15000,
  })
  const unread = notifs.filter((n) => !n.read).length

  useEffect(() => {
    if (!wsId) return
    const es = new EventSource(workspaceEventsUrl(wsId))
    es.onopen = () => setLive('on')
    es.onerror = () => setLive('off')
    es.onmessage = (ev) => {
      try {
        const env = JSON.parse(ev.data)
        if (String(env.kind).startsWith('task.') || env.kind === 'pr.merged_detected') {
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => {
            qc.invalidateQueries({ queryKey: ['tasks'] })
            qc.invalidateQueries({ queryKey: ['notifications', wsId] })
          }, 250)
        }
      } catch {
        /* ignore */
      }
    }
    return () => es.close()
  }, [wsId, qc])

  useEffect(() => {
    try {
      window.localStorage.setItem(RAIL_STORAGE, expanded ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [expanded])

  const ctx: WsCtx | null = useMemo(
    () => (data ? { wsId, role: data.role, workspace: data.workspace } : null),
    [data, wsId],
  )
  if (!ctx) return null

  const roleLabel = ctx.role === 'owner' ? '所有者' : ctx.role === 'admin' ? '管理员' : '成员'
  const shell = SHELL[mode]
  const configActive = CONFIG_ITEMS.some((c) => loc.pathname.includes(`/${c.to}`))

  const itemSx = (rail: boolean) => ({
    position: 'relative',
    color: '#A6A393',
    height: 38,
    mx: rail ? 0.75 : 1.25,
    my: '1px',
    px: rail ? 0 : 1.25,
    justifyContent: rail ? 'center' : 'flex-start',
    borderRadius: 1,
    transition: 'background-color .15s, color .15s',
    '& .MuiListItemIcon-root': {
      color: '#7E7C6D',
      minWidth: rail ? 0 : 28,
      justifyContent: 'center',
      transition: 'color .15s',
    },
    '& .MuiListItemIcon-root svg': { fontSize: 17 },
    '&:hover': {
      color: '#F4F1E6',
      bgcolor: 'rgba(255,255,255,0.045)',
      '& .MuiListItemIcon-root': { color: '#CFCBBC' },
    },
    '&.active': {
      bgcolor: 'rgba(255,255,255,0.065)',
      color: '#F4F1E6',
      '&::before': {
        content: '""',
        position: 'absolute',
        left: rail ? 0 : -5,
        top: 9,
        bottom: 9,
        width: 2,
        bgcolor: '#FF6B35',
      },
      '& .MuiListItemIcon-root': { color: '#FF7A45' },
      '& .MuiListItemText-primary': { fontWeight: 600 },
    },
  })

  const renderNavItem = (n: (typeof NAV_GROUPS)[number]['items'][number], rail: boolean) => {
    const link = (
      <ListItemButton
        key={n.to}
        component={NavLink}
        to={`/ws/${wsId}${n.to ? '/' + n.to : ''}`}
        end={n.to === ''}
        onClick={() => setMobileOpen(false)}
        sx={itemSx(rail)}
      >
        <ListItemIcon sx={{ position: 'relative' }}>
          {n.icon}
          {rail && n.to === 'inbox' && unread > 0 && (
            <Box
              sx={{
                position: 'absolute',
                top: -2,
                right: 2,
                width: 6,
                height: 6,
                bgcolor: '#E8501F',
              }}
            />
          )}
        </ListItemIcon>
        {!rail && (
          <ListItemText
            primary={n.label}
            primaryTypographyProps={{ fontSize: 12.5, fontWeight: 500 }}
          />
        )}
        {!rail && n.to === 'inbox' && unread > 0 && (
          <Chip
            size="small"
            label={unread > 99 ? '99+' : unread}
            sx={{
              height: 18,
              minWidth: 18,
              fontSize: 10,
              fontWeight: 700,
              color: '#171913',
              bgcolor: '#E8501F',
              border: 0,
              '& .MuiChip-label': { px: 0.5 },
            }}
          />
        )}
      </ListItemButton>
    )
    return rail ? (
      <Tooltip
        key={n.to}
        title={n.to === 'inbox' && unread > 0 ? `${n.label} (${unread})` : n.label}
        placement="right"
      >
        {link}
      </Tooltip>
    ) : (
      link
    )
  }

  const sidebar = (rail: boolean, onCollapse?: () => void) => (
    <Box
      sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        color: shell.text,
        bgcolor: shell.bg,
        overflow: 'hidden',
      }}
    >
      <Box
        sx={{
          height: 62,
          px: rail ? 0 : 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: rail ? 'center' : 'space-between',
          gap: 1,
          flexShrink: 0,
        }}
      >
        {rail ? (
          <Tooltip title="展开导航" placement="right">
            <ButtonBase
              onClick={() => setExpanded(true)}
              aria-label="展开导航"
              sx={{ borderRadius: 0.5, '&:focus-visible': { outline: '2px solid #FF6B35' } }}
            >
              <Logo size={26} inverted wordmark={false} />
            </ButtonBase>
          </Tooltip>
        ) : (
          <>
            <Logo size={26} inverted />
            <Box sx={{ flexGrow: 1 }} />
            <Typography
              sx={{
                fontFamily: MONO_FONT,
                fontSize: 9.5,
                letterSpacing: '0.1em',
                color: shell.muted,
                mr: 0.5,
              }}
            >
              控制台
            </Typography>
            <Tooltip title="收起导航">
              <IconButton
                size="small"
                aria-label="收起导航"
                onClick={() => (onCollapse ? onCollapse() : setExpanded(false))}
                sx={{
                  color: shell.muted,
                  '&:hover': { color: '#F4F1E6', bgcolor: 'rgba(255,255,255,0.06)' },
                }}
              >
                <ChevronLeftIcon sx={{ fontSize: 17 }} />
              </IconButton>
            </Tooltip>
          </>
        )}
      </Box>

      {rail ? (
        <Tooltip title={`${ctx.workspace.name} · ${roleLabel}`} placement="right">
          <ButtonBase
            onClick={() => {
              nav('/')
              setMobileOpen(false)
            }}
            aria-label="切换工作区"
            sx={{
              display: 'flex',
              mx: 'auto',
              mb: 1.25,
              width: 38,
              height: 38,
              justifyContent: 'center',
              borderRadius: 1,
              border: `1px solid ${shell.line}`,
              bgcolor: 'rgba(255,255,255,0.025)',
              color: '#FF8A5C',
              fontFamily: DISPLAY_FONT,
              fontWeight: 700,
              fontSize: 14,
              '&:hover': { bgcolor: 'rgba(255,255,255,0.06)' },
            }}
          >
            {ctx.workspace.name.slice(0, 1)}
          </ButtonBase>
        </Tooltip>
      ) : (
        <Box sx={{ px: 1.5, pb: 1.25 }}>
          <ButtonBase
            onClick={() => {
              nav('/')
              setMobileOpen(false)
            }}
            aria-label="切换工作区"
            sx={{
              width: '100%',
              p: 1.1,
              borderRadius: 1,
              textAlign: 'left',
              gap: 1.1,
              border: `1px solid ${shell.line}`,
              bgcolor: 'rgba(255,255,255,0.025)',
              transition: 'background-color .15s, border-color .15s',
              '&:hover': {
                bgcolor: 'rgba(255,255,255,0.055)',
                borderColor: 'rgba(244,241,230,0.18)',
              },
            }}
          >
            <Box
              sx={{
                width: 30,
                height: 30,
                borderRadius: 1,
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
                color: '#FF8A5C',
                bgcolor: 'rgba(232,80,31,0.14)',
                border: '1px solid rgba(232,80,31,0.3)',
                fontFamily: DISPLAY_FONT,
                fontWeight: 700,
                fontSize: 13,
              }}
            >
              {ctx.workspace.name.slice(0, 1)}
            </Box>
            <Box sx={{ flexGrow: 1, minWidth: 0 }}>
              <Typography
                variant="body2"
                fontWeight={600}
                color="#F4F1E6"
                noWrap
                sx={{ fontSize: 12.5 }}
              >
                {ctx.workspace.name}
              </Typography>
              <Typography
                sx={{ color: shell.muted, fontSize: 10.5, lineHeight: 1.4 }}
                noWrap
                display="block"
              >
                {roleLabel}
              </Typography>
            </Box>
            <ChevronRightIcon sx={{ fontSize: 16, color: shell.muted }} />
          </ButtonBase>
        </Box>
      )}

      <Box
        component="nav"
        aria-label="工作区主导航"
        sx={{
          overflowY: 'auto',
          flexGrow: 1,
          pb: 1,
          scrollbarWidth: 'thin',
          scrollbarColor: 'rgba(244,241,230,0.16) transparent',
          '&::-webkit-scrollbar': { width: 5 },
          '&::-webkit-scrollbar-thumb': { bgcolor: 'rgba(244,241,230,0.16)' },
          '&::-webkit-scrollbar-track': { bgcolor: 'transparent' },
          '&::-webkit-scrollbar-button': { display: 'none' },
        }}
      >
        {NAV_GROUPS.map((group, gi) => (
          <Box key={group.label} sx={{ mt: rail ? (gi ? 1 : 0.25) : gi ? 1.25 : 0.75 }}>
            {!rail && (
              <Typography
                sx={{
                  px: 2.5,
                  py: 0.75,
                  display: 'block',
                  color: shell.muted,
                  fontFamily: MONO_FONT,
                  fontSize: 9.5,
                  fontWeight: 500,
                  letterSpacing: '0.13em',
                }}
              >
                {group.label}
              </Typography>
            )}
            {rail && gi > 0 && <Divider sx={{ mx: 1.5, mb: 0.75, borderColor: shell.line }} />}
            <List dense disablePadding>
              {group.items.map((n) => renderNavItem(n, rail))}
            </List>
          </Box>
        ))}

        {rail ? (
          <>
            <Divider sx={{ mx: 1.5, mt: 1, mb: 0.75, borderColor: shell.line }} />
            <Tooltip title="配置" placement="right">
              <ListItemButton
                onClick={(e) => setConfigAnchor(e.currentTarget)}
                aria-label="打开配置"
                sx={{
                  ...itemSx(true),
                  ...(configActive
                    ? {
                        bgcolor: 'rgba(255,255,255,0.065)',
                        color: '#F4F1E6',
                        '&::before': { bgcolor: '#FF6B35' },
                        '& .MuiListItemIcon-root': { color: '#FF7A45' },
                      }
                    : {}),
                }}
              >
                <ListItemIcon sx={{ position: 'relative' }}>
                  <SettingsOutlinedIcon />
                  {configActive && (
                    <Box
                      sx={{
                        position: 'absolute',
                        top: -2,
                        right: 2,
                        width: 6,
                        height: 6,
                        bgcolor: '#FF6B35',
                      }}
                    />
                  )}
                </ListItemIcon>
              </ListItemButton>
            </Tooltip>
          </>
        ) : (
          <Box sx={{ mt: 1.25 }}>
            <Divider sx={{ mx: 1.5, mb: 0.5, borderColor: shell.line }} />
            <Typography
              sx={{
                px: 2.5,
                py: 0.75,
                display: 'block',
                color: shell.muted,
                fontFamily: MONO_FONT,
                fontSize: 9.5,
                fontWeight: 500,
                letterSpacing: '0.13em',
              }}
            >
              配置
            </Typography>
            <List dense disablePadding>
              {CONFIG_ITEMS.map((n) => (
                <ListItemButton
                  key={n.to}
                  component={NavLink}
                  to={`/ws/${wsId}/${n.to}`}
                  onClick={() => setMobileOpen(false)}
                  sx={itemSx(false)}
                >
                  <ListItemIcon>{n.icon}</ListItemIcon>
                  <ListItemText
                    primary={n.label}
                    primaryTypographyProps={{ fontSize: 12.5, fontWeight: 500 }}
                  />
                </ListItemButton>
              ))}
            </List>
          </Box>
        )}
      </Box>

      {rail ? (
        <Box
          sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5, pb: 1 }}
        >
          <Tooltip
            title={`实时同步 · ${live === 'on' ? '通道已连接' : '正在重新连接'}`}
            placement="right"
          >
            <Box sx={{ p: 1 }}>
              <Box
                sx={{
                  width: 6,
                  height: 6,
                  bgcolor: live === 'on' ? '#63C68A' : '#E5A93D',
                  ...(live === 'on' ? { animation: 'fuxPulse 2.4s ease-in-out infinite' } : {}),
                }}
              />
            </Box>
          </Tooltip>
          <Tooltip title="账户与主题" placement="right">
            <ButtonBase
              onClick={(e) => setUserAnchor(e.currentTarget)}
              aria-label="账户与主题"
              sx={{ borderRadius: '4px', p: 0.5 }}
            >
              <PersonAvatar name={user?.displayName || user?.username} size={28} />
            </ButtonBase>
          </Tooltip>
        </Box>
      ) : (
        <>
          <Box
            sx={{
              mx: 1.5,
              mb: 1,
              px: 1.25,
              py: 1,
              border: `1px solid ${shell.line}`,
              borderRadius: 1,
              bgcolor: 'rgba(255,255,255,0.02)',
              display: 'flex',
              alignItems: 'center',
              gap: 1,
            }}
          >
            <Box
              sx={{
                width: 6,
                height: 6,
                flexShrink: 0,
                bgcolor: live === 'on' ? '#63C68A' : '#E5A93D',
                ...(live === 'on' ? { animation: 'fuxPulse 2.4s ease-in-out infinite' } : {}),
              }}
            />
            <Box sx={{ flexGrow: 1, minWidth: 0 }}>
              <Typography sx={{ fontSize: 11, color: '#D9D5C7', lineHeight: 1.4 }} noWrap>
                实时同步
              </Typography>
              <Typography sx={{ fontSize: 10, color: shell.muted, lineHeight: 1.4 }} noWrap>
                {live === 'on' ? '通道已连接' : '正在重新连接'}
              </Typography>
            </Box>
            <Typography
              sx={{
                fontFamily: MONO_FONT,
                fontSize: 9,
                color: shell.muted,
                letterSpacing: '0.08em',
              }}
            >
              SSE
            </Typography>
          </Box>
          <Box
            sx={{
              p: 1.5,
              borderTop: `1px solid ${shell.line}`,
              display: 'flex',
              alignItems: 'center',
              gap: 1.1,
            }}
          >
            <PersonAvatar name={user?.displayName || user?.username} size={28} />
            <Box sx={{ flexGrow: 1, minWidth: 0 }}>
              <Typography
                sx={{ fontSize: 12, fontWeight: 600, color: '#F4F1E6', lineHeight: 1.4 }}
                noWrap
              >
                {user?.displayName}
              </Typography>
              <Typography
                sx={{
                  fontSize: 10.5,
                  color: shell.muted,
                  lineHeight: 1.4,
                  fontFamily: MONO_FONT,
                }}
                noWrap
                display="block"
              >
                @{user?.username}
              </Typography>
            </Box>
            <Tooltip title={mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'}>
              <IconButton
                size="small"
                aria-label="切换明暗主题"
                onClick={toggleMode}
                sx={{
                  color: shell.muted,
                  '&:hover': { color: '#F4F1E6', bgcolor: 'rgba(255,255,255,0.06)' },
                }}
              >
                {mode === 'dark' ? (
                  <LightModeIcon sx={{ fontSize: 16 }} />
                ) : (
                  <DarkModeIcon sx={{ fontSize: 16 }} />
                )}
              </IconButton>
            </Tooltip>
            <Tooltip title="退出登录">
              <IconButton
                size="small"
                onClick={logout}
                sx={{
                  color: shell.muted,
                  '&:hover': { color: '#F4F1E6', bgcolor: 'rgba(255,255,255,0.06)' },
                }}
              >
                <LogoutIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Tooltip>
          </Box>
        </>
      )}
    </Box>
  )

  return (
    <Box sx={{ display: 'flex', height: '100dvh', bgcolor: 'background.default' }}>
      <Box
        component="aside"
        sx={{
          width: { md: expanded ? 232 : 72 },
          flexShrink: 0,
          display: { xs: 'none', md: 'block' },
          transition: 'width .18s ease',
          borderRight: `1px solid ${shell.line}`,
        }}
      >
        {sidebar(!expanded)}
      </Box>
      <Drawer
        open={mobileOpen}
        onClose={() => setMobileOpen(false)}
        ModalProps={{ keepMounted: true }}
        sx={{
          display: { xs: 'block', md: 'none' },
          '& .MuiDrawer-paper': { width: 276, border: 0 },
        }}
      >
        {sidebar(false, () => setMobileOpen(false))}
      </Drawer>

      <Box
        component="main"
        id="fux-main"
        sx={{
          flexGrow: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          bgcolor: 'background.default',
        }}
      >
        <Box
          sx={{
            height: 54,
            px: 1.5,
            display: { xs: 'flex', md: 'none' },
            alignItems: 'center',
            gap: 1,
            flexShrink: 0,
            bgcolor: 'background.paper',
            borderBottom: '1px solid',
            borderColor: 'divider',
          }}
        >
          <IconButton aria-label="打开导航" onClick={() => setMobileOpen(true)}>
            <MenuIcon fontSize="small" />
          </IconButton>
          <Logo size={24} />
          <Box sx={{ flexGrow: 1 }} />
          <Box
            title={live === 'on' ? '实时通道已连接' : '实时通道连接中断'}
            sx={{
              width: 6,
              height: 6,
              mr: 0.5,
              bgcolor: live === 'on' ? 'success.main' : 'warning.main',
            }}
          />
          <Tooltip title={mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'}>
            <IconButton aria-label="切换明暗主题" onClick={toggleMode}>
              {mode === 'dark' ? (
                <LightModeIcon sx={{ fontSize: 18 }} />
              ) : (
                <DarkModeIcon sx={{ fontSize: 18 }} />
              )}
            </IconButton>
          </Tooltip>
          <PersonAvatar name={user?.displayName || user?.username} size={28} />
        </Box>
        <Box sx={{ flexGrow: 1, minHeight: 0, overflow: 'hidden' }}>
          <Outlet context={ctx} />
        </Box>
      </Box>

      <Menu
        anchorEl={configAnchor}
        open={!!configAnchor}
        onClose={() => setConfigAnchor(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        slotProps={{ paper: { sx: { ml: 1, minWidth: 168 } } }}
      >
        {CONFIG_ITEMS.map((n) => (
          <MenuItem
            key={n.to}
            selected={loc.pathname.includes(`/${n.to}`)}
            onClick={() => {
              setConfigAnchor(null)
              nav(`/ws/${wsId}/${n.to}`)
            }}
          >
            <ListItemIcon sx={{ minWidth: 28, '& svg': { fontSize: 17 } }}>{n.icon}</ListItemIcon>
            <ListItemText primary={n.label} primaryTypographyProps={{ fontSize: 12.5 }} />
          </MenuItem>
        ))}
      </Menu>

      <Menu
        anchorEl={userAnchor}
        open={!!userAnchor}
        onClose={() => setUserAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { sx: { ml: 1, minWidth: 190 } } }}
      >
        <Box sx={{ px: 2, py: 1 }}>
          <Typography sx={{ fontSize: 12.5, fontWeight: 600 }} noWrap>
            {user?.displayName}
          </Typography>
          <Typography
            sx={{ fontFamily: MONO_FONT, fontSize: 10.5, color: 'text.secondary' }}
            noWrap
          >
            @{user?.username}
          </Typography>
        </Box>
        <Divider />
        <MenuItem
          onClick={() => {
            setUserAnchor(null)
            toggleMode()
          }}
        >
          <ListItemIcon sx={{ minWidth: 28, '& svg': { fontSize: 17 } }}>
            {mode === 'dark' ? <LightModeIcon /> : <DarkModeIcon />}
          </ListItemIcon>
          <ListItemText
            primary={mode === 'dark' ? '浅色模式' : '深色模式'}
            primaryTypographyProps={{ fontSize: 12.5 }}
          />
        </MenuItem>
        <MenuItem
          onClick={() => {
            setUserAnchor(null)
            logout()
          }}
        >
          <ListItemIcon sx={{ minWidth: 28, '& svg': { fontSize: 17 } }}>
            <LogoutIcon />
          </ListItemIcon>
          <ListItemText primary="退出登录" primaryTypographyProps={{ fontSize: 12.5 }} />
        </MenuItem>
      </Menu>
    </Box>
  )
}
