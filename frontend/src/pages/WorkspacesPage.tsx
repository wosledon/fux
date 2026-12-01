import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import LogoutIcon from '@mui/icons-material/Logout'
import AddIcon from '@mui/icons-material/Add'
import GroupAddIcon from '@mui/icons-material/GroupAdd'
import ArrowForwardIcon from '@mui/icons-material/ArrowForward'
import LightModeIcon from '@mui/icons-material/LightMode'
import DarkModeIcon from '@mui/icons-material/DarkMode'
import { get, post, type Workspace } from '../api'
import { useAuth } from '../auth'
import { useColorMode } from '../ThemeModeProvider'
import { EmptyState, Logo, PersonAvatar, useToast } from '../ui'
import { DISPLAY_FONT, MONO_FONT, SIGNAL } from '../theme'

const ROLE_LABEL: Record<string, string> = { owner: '所有者', admin: '管理员', member: '成员' }

export default function WorkspacesPage() {
  const { user, logout } = useAuth()
  const nav = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const { mode, toggleMode } = useColorMode()
  const { data = [] } = useQuery({
    queryKey: ['workspaces'],
    queryFn: () => get<{ workspace: Workspace; role: string }[]>('/workspaces'),
  })
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [inviteOpen, setInviteOpen] = useState(false)
  const [code, setCode] = useState('')
  const [err, setErr] = useState('')

  const create = async () => {
    try {
      const ws = await post<Workspace>('/workspaces', { name })
      qc.invalidateQueries({ queryKey: ['workspaces'] })
      setOpen(false)
      setName('')
      toast('工作区已创建', 'success')
      nav(`/ws/${ws.id}`)
    } catch (e: any) {
      setErr(e.message)
    }
  }
  const accept = async () => {
    setErr('')
    try {
      const ws = await post<Workspace>(`/invitations/${code.trim()}/accept`)
      toast('已加入工作区', 'success')
      nav(`/ws/${ws.id}`)
    } catch (e: any) {
      setErr(e.message)
    }
  }

  return (
    <Box
      sx={{
        height: '100dvh',
        display: 'flex',
        flexDirection: 'column',
        bgcolor: 'background.default',
        overflow: 'hidden',
      }}
    >
      <Box
        component="header"
        sx={{
          height: 60,
          px: { xs: 2, md: 4 },
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          bgcolor: 'background.paper',
          borderBottom: '1px solid',
          borderColor: 'divider',
        }}
      >
        <Logo size={26} />
        <Box sx={{ flexGrow: 1 }} />
        <Box sx={{ display: { xs: 'none', sm: 'flex' }, alignItems: 'center', gap: 1, mr: 0.5 }}>
          <PersonAvatar name={user?.displayName || user?.username} size={26} />
          <Box>
            <Typography sx={{ fontSize: 12, fontWeight: 600, lineHeight: 1.3 }}>
              {user?.displayName}
            </Typography>
            <Typography
              sx={{ fontFamily: MONO_FONT, fontSize: 10, color: 'text.secondary', lineHeight: 1.3 }}
            >
              @{user?.username}
            </Typography>
          </Box>
        </Box>
        <Tooltip title={mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'}>
          <IconButton aria-label="切换明暗主题" onClick={toggleMode} size="small">
            {mode === 'dark' ? (
              <LightModeIcon fontSize="small" />
            ) : (
              <DarkModeIcon fontSize="small" />
            )}
          </IconButton>
        </Tooltip>
        <Tooltip title="退出登录">
          <IconButton onClick={logout} size="small">
            <LogoutIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>

      <Box sx={{ flexGrow: 1, overflowY: 'auto' }}>
        <Box
          sx={{
            maxWidth: 1120,
            mx: 'auto',
            width: '100%',
            px: { xs: 2, md: 4 },
            py: { xs: 5, md: 9 },
          }}
        >
          <Box
            sx={{
              display: 'flex',
              alignItems: { xs: 'flex-start', sm: 'flex-end' },
              flexDirection: { xs: 'column', sm: 'row' },
              gap: 2.5,
              pb: 3,
              borderBottom: '1px solid',
              borderColor: 'divider',
            }}
          >
            <Box sx={{ flexGrow: 1 }}>
              <Typography variant="h2" sx={{ fontSize: { xs: 32, md: 40 } }}>
                工作区
              </Typography>
              <Typography color="text.secondary" sx={{ mt: 1, fontSize: 14, maxWidth: 560 }}>
                每个工作区是一间独立的工作台：项目、智能体、看板与交付都在其中运转。
              </Typography>
            </Box>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <Button
                variant="contained"
                startIcon={<AddIcon />}
                onClick={() => {
                  setOpen(true)
                  setErr('')
                }}
              >
                新建工作区
              </Button>
              <Button
                variant="outlined"
                startIcon={<GroupAddIcon />}
                onClick={() => {
                  setInviteOpen(true)
                  setErr('')
                }}
              >
                接受邀请
              </Button>
            </Box>
          </Box>

          <Box
            sx={{
              mt: 2,
              mb: 2.5,
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              color: 'text.secondary',
            }}
          >
            <Box sx={{ width: 5, height: 5, bgcolor: SIGNAL }} />
            <Typography sx={{ fontFamily: MONO_FONT, fontSize: 10.5 }}>
              {data.length} 个工作区可用
            </Typography>
          </Box>

          {data.length === 0 ? (
            <Box sx={{ border: '1px dashed', borderColor: 'divider', borderRadius: 1 }}>
              <EmptyState
                title="还没有工作区"
                desc="创建第一个工作区，添加项目与智能体，让看板自己跑起来。"
                action={
                  <Button variant="contained" startIcon={<AddIcon />} onClick={() => setOpen(true)}>
                    新建工作区
                  </Button>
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
              {data.map(({ workspace: w, role }) => (
                <Box
                  key={w.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => nav(`/ws/${w.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      nav(`/ws/${w.id}`)
                    }
                  }}
                  sx={{
                    position: 'relative',
                    p: 2.5,
                    bgcolor: 'background.paper',
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: 1,
                    cursor: 'pointer',
                    transition: 'border-color .15s, box-shadow .15s',
                    '&::before': {
                      content: '""',
                      position: 'absolute',
                      left: -1,
                      right: -1,
                      top: -1,
                      height: 2,
                      bgcolor: 'transparent',
                      transition: 'background-color .15s',
                    },
                    '&:hover, &:focus-visible': {
                      borderColor: 'text.primary',
                      '&::before': { bgcolor: 'primary.main' },
                      '& .ws-enter': { color: 'primary.main' },
                      '& .ws-arrow': { transform: 'translateX(3px)' },
                    },
                    '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
                  }}
                >
                  <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
                    <Box
                      sx={{
                        width: 40,
                        height: 40,
                        borderRadius: 1,
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0,
                        bgcolor: 'action.selected',
                        border: '1px solid',
                        borderColor: 'divider',
                        color: 'text.primary',
                        fontFamily: DISPLAY_FONT,
                        fontWeight: 700,
                        fontSize: 18,
                      }}
                    >
                      {w.name.slice(0, 1)}
                    </Box>
                    <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                      <Typography
                        variant="h6"
                        sx={{
                          fontSize: 19,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {w.name}
                      </Typography>
                      <Typography sx={{ mt: 0.5, fontSize: 11.5, color: 'text.secondary' }}>
                        创建于 {w.createdAt?.slice(0, 10)}
                      </Typography>
                    </Box>
                    <Chip
                      size="small"
                      label={ROLE_LABEL[role] || role}
                      color={role === 'owner' ? 'primary' : 'default'}
                      variant="outlined"
                    />
                  </Box>
                  <Box
                    sx={{
                      mt: 3,
                      pt: 1.5,
                      borderTop: '1px solid',
                      borderColor: 'divider',
                      display: 'flex',
                      alignItems: 'center',
                    }}
                  >
                    <Typography
                      className="ws-enter"
                      sx={{ fontSize: 12, fontWeight: 600, color: 'text.secondary' }}
                    >
                      进入工作区
                    </Typography>
                    <Box sx={{ flexGrow: 1 }} />
                    <ArrowForwardIcon
                      className="ws-arrow"
                      sx={{
                        fontSize: 16,
                        color: 'text.secondary',
                        transition: 'transform .15s, color .15s',
                      }}
                    />
                  </Box>
                </Box>
              ))}
            </Box>
          )}

          <Box sx={{ mt: 6, pt: 2, borderTop: '1px solid', borderColor: 'divider' }}>
            <Typography sx={{ fontFamily: MONO_FONT, fontSize: 10, color: 'text.secondary' }}>
              工作区之间完全隔离：成员、项目、智能体、凭据互不可见
            </Typography>
          </Box>
        </Box>
      </Box>

      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>新建工作区</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            label="名称"
            value={name}
            onChange={(e) => setName(e.target.value)}
            sx={{ mt: 1 }}
            onKeyDown={(e) => e.key === 'Enter' && name.trim() && create()}
          />
          {err && (
            <Typography color="error" sx={{ mt: 1, fontSize: 13 }}>
              {err}
            </Typography>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setOpen(false)}>取消</Button>
          <Button variant="contained" disabled={!name.trim()} onClick={create}>
            创建工作区
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={inviteOpen} onClose={() => setInviteOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>接受邀请</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            label="邀请码"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            sx={{ mt: 1 }}
          />
          {err && (
            <Typography color="error" sx={{ mt: 1, fontSize: 13 }}>
              {err}
            </Typography>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setInviteOpen(false)}>取消</Button>
          <Button variant="contained" disabled={!code.trim()} onClick={accept}>
            加入工作区
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
