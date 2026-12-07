import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  Alert,
  Box,
  Button,
  Divider,
  IconButton,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import LightModeIcon from '@mui/icons-material/LightMode'
import DarkModeIcon from '@mui/icons-material/DarkMode'
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline'
import { API, get } from '../api'
import { useAuth } from '../auth'
import { useColorMode } from '../ThemeModeProvider'
import { Logo } from '../ui'
import { DISPLAY_FONT, MONO_FONT, SIGNAL } from '../theme'

const STATIONS = [
  { label: '规划', detail: '定义目标', state: 'done' },
  { label: '执行', detail: '智能体工作中', state: 'active' },
  { label: '审核', detail: '等待你判断', state: 'idle' },
  { label: '交付', detail: '合并即完成', state: 'idle' },
]

function FlowSchematic() {
  return (
    <Box sx={{ mt: { lg: 7, xl: 8 }, maxWidth: 560 }}>
      <Box
        sx={{
          position: 'relative',
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          justifyItems: 'center',
          pt: 0,
        }}
      >
        <Box
          sx={{
            position: 'absolute',
            left: '12.5%',
            right: '12.5%',
            top: 8,
            height: '1px',
            bgcolor: 'divider',
          }}
        />
        <Box
          sx={{
            position: 'absolute',
            left: '12.5%',
            width: '25%',
            top: 8,
            height: '1px',
            bgcolor: 'primary.main',
            transformOrigin: 'left center',
            animation: 'fuxTrace 1.2s cubic-bezier(.22,.8,.3,1) both',
          }}
        />
        {STATIONS.map((s) => (
          <Box
            key={s.label}
            sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}
          >
            <Box
              sx={{
                width: 17,
                height: 17,
                border: '1px solid',
                borderColor: s.state === 'idle' ? 'divider' : 'primary.main',
                bgcolor:
                  s.state === 'done'
                    ? 'text.primary'
                    : s.state === 'active'
                      ? 'primary.main'
                      : 'background.default',
                outline: '4px solid',
                outlineColor: 'background.default',
                position: 'relative',
                zIndex: 1,
                ...(s.state === 'active'
                  ? { animation: 'fuxSignal 2.4s ease-in-out infinite' }
                  : {}),
              }}
            />
            <Typography sx={{ mt: 1.5, fontSize: 12.5, fontWeight: 600 }}>{s.label}</Typography>
            <Typography
              sx={{
                mt: 0.25,
                fontSize: 10.5,
                color: s.state === 'active' ? 'primary.main' : 'text.secondary',
              }}
            >
              {s.detail}
            </Typography>
          </Box>
        ))}
      </Box>
      <Box
        sx={{
          mt: 3.5,
          pt: 1.5,
          borderTop: '1px solid',
          borderColor: 'divider',
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          flexWrap: 'wrap',
        }}
      >
        <Box sx={{ width: 5, height: 5, bgcolor: 'primary.main' }} />
        <Typography sx={{ fontFamily: MONO_FONT, fontSize: 10.5, color: 'text.secondary' }}>
          任务 #F27A 已由 Mira 认领
        </Typography>
        <Box sx={{ flexGrow: 1 }} />
        <Typography sx={{ fontFamily: MONO_FONT, fontSize: 10.5, color: 'text.secondary' }}>
          运行 14:32
        </Typography>
      </Box>
    </Box>
  )
}

export default function LoginPage() {
  const { login, register, feishuExchange } = useAuth()
  const { mode, toggleMode } = useColorMode()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const [tab, setTab] = useState(0)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const exchangedRef = useRef(false)
  const nextParam = params.get('next')
  const next = nextParam?.startsWith('/') && !nextParam.startsWith('//') ? nextParam : '/'
  const feishuCode = params.get('feishu_code')
  const feishuError = params.get('feishu_error')
  const { data: feishuConfig } = useQuery({
    queryKey: ['feishu-config'],
    queryFn: () => get<{ enabled: boolean }>('/auth/feishu/config'),
  })

  useEffect(() => {
    if (feishuError) setErr(feishuError)
    if (!feishuCode || exchangedRef.current) return
    exchangedRef.current = true
    setBusy(true)
    feishuExchange(feishuCode)
      .then(() => nav(next, { replace: true }))
      .catch((e: any) => setErr(e.message || '飞书登录失败'))
      .finally(() => setBusy(false))
  }, [feishuCode, feishuError, feishuExchange, nav, next])

  const submit = async () => {
    setErr('')
    setBusy(true)
    try {
      if (tab === 0) await login(username, password)
      else await register(username, password, displayName || undefined)
      nav(next, { replace: true })
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Box
      sx={{
        minHeight: '100dvh',
        display: 'flex',
        bgcolor: 'background.default',
      }}
    >
      <Box
        sx={{
          flex: 1,
          display: { xs: 'none', lg: 'flex' },
          flexDirection: 'column',
          px: { lg: 7, xl: 11 },
          py: 5,
          minWidth: 0,
        }}
      >
        <Logo size={28} />
        <Box sx={{ my: 'auto', maxWidth: 660, py: 6 }}>
          <Typography
            variant="h1"
            sx={{ fontSize: { lg: 52, xl: 64 }, lineHeight: 1.04, letterSpacing: '-0.038em' }}
          >
            把重复交给流程，
            <br />
            把判断留给你。
          </Typography>
          <Typography
            sx={{
              mt: 3,
              maxWidth: 520,
              color: 'text.secondary',
              fontSize: 15,
              lineHeight: 1.85,
            }}
          >
            Fux
            把任务变成可执行的流程：智能体认领、执行、交付，过程实时可见。你定义目标，也保留最后一道判断。
          </Typography>
          <FlowSchematic />
          <Box
            sx={{
              mt: 6,
              pt: 2,
              borderTop: '1px solid',
              borderColor: 'divider',
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 2,
              maxWidth: 520,
            }}
          >
            {[
              { k: '部署', v: '本地控制面' },
              { k: '协议', v: 'ACP / JSON-RPC' },
              { k: '交付', v: 'Git 原生' },
            ].map((r) => (
              <Box key={r.k}>
                <Typography sx={{ fontSize: 10.5, color: 'text.secondary' }}>{r.k}</Typography>
                <Typography
                  sx={{ mt: 0.5, fontFamily: MONO_FONT, fontSize: 11.5, color: 'text.primary' }}
                >
                  {r.v}
                </Typography>
              </Box>
            ))}
          </Box>
        </Box>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Typography sx={{ fontFamily: MONO_FONT, fontSize: 9.5, color: 'text.secondary' }}>
            Fux / 本地控制面
          </Typography>
          <Typography sx={{ fontSize: 10.5, color: 'text.secondary' }}>自驱动 AI 工作台</Typography>
        </Box>
      </Box>

      <Box
        sx={{
          width: { xs: '100%', lg: 452 },
          flexShrink: 0,
          borderLeft: { lg: '1px solid' },
          borderColor: 'divider',
          bgcolor: 'background.paper',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
        }}
      >
        <Tooltip title={mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'}>
          <IconButton
            aria-label="切换明暗主题"
            onClick={toggleMode}
            sx={{ position: 'absolute', top: 16, right: 16, zIndex: 2 }}
          >
            {mode === 'dark' ? (
              <LightModeIcon fontSize="small" />
            ) : (
              <DarkModeIcon fontSize="small" />
            )}
          </IconButton>
        </Tooltip>

        <Box
          sx={{
            m: 'auto',
            width: '100%',
            maxWidth: 364,
            px: 3,
            py: { xs: 7, lg: 6 },
          }}
        >
          <Box sx={{ display: { xs: 'block', lg: 'none' }, mb: 4 }}>
            <Logo size={28} />
            <Typography
              variant="h4"
              sx={{ mt: 4, fontSize: 28, lineHeight: 1.16, letterSpacing: '-0.03em' }}
            >
              把重复交给流程，
              <br />
              把判断留给你。
            </Typography>
          </Box>

          <Typography variant="h5" sx={{ fontSize: 22 }}>
            {tab === 0 ? '欢迎回来' : '创建工作台账号'}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75, lineHeight: 1.7 }}>
            {tab === 0 ? '继续处理看板上的任务与交付。' : '账号保存在本地控制面，不会上传云端。'}
          </Typography>

          <Tabs
            value={tab}
            onChange={(_, v) => {
              setTab(v)
              setErr('')
            }}
            variant="fullWidth"
            sx={{ mt: 3, mb: 2.5, borderBottom: '1px solid', borderColor: 'divider' }}
          >
            <Tab label="登录" />
            <Tab label="注册" />
          </Tabs>

          <Box
            component="form"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy && username && password) void submit()
            }}
            sx={{ display: 'grid', gap: 1.75 }}
          >
            <TextField
              label="用户名"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
              autoComplete="username"
              fullWidth
            />
            <TextField
              label="密码（至少 8 位）"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={tab === 0 ? 'current-password' : 'new-password'}
              fullWidth
            />
            {tab === 1 && (
              <TextField
                label="昵称（可选）"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                autoComplete="nickname"
                fullWidth
              />
            )}
            {err && (
              <Alert severity="error" sx={{ py: 0.25 }}>
                {err}
              </Alert>
            )}
            <Button
              type="submit"
              variant="contained"
              size="large"
              disabled={busy || !username || !password}
              sx={{ mt: 0.5, height: 44 }}
            >
              {busy ? '请稍候…' : tab === 0 ? '进入工作台' : '注册并进入'}
            </Button>
          </Box>

          {feishuConfig?.enabled && (
            <Box sx={{ mt: 3 }}>
              <Divider sx={{ mb: 2 }}>
                <Typography variant="caption" color="text.secondary">
                  或
                </Typography>
              </Divider>
              <Button
                variant="outlined"
                size="large"
                fullWidth
                startIcon={<ChatBubbleOutlineIcon />}
                href={`${API}/auth/feishu/login?next=${encodeURIComponent(next)}`}
                sx={{ height: 44 }}
              >
                飞书登录
              </Button>
            </Box>
          )}

          <Box
            sx={{
              mt: 4,
              pt: 2,
              borderTop: '1px solid',
              borderColor: 'divider',
              display: 'flex',
              alignItems: 'center',
              gap: 1,
            }}
          >
            <Box sx={{ width: 5, height: 5, bgcolor: 'success.main', flexShrink: 0 }} />
            <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>
              本地部署，数据不离开你的机器
            </Typography>
            <Box sx={{ flexGrow: 1 }} />
            <Box sx={{ width: 14, height: 2, bgcolor: SIGNAL }} />
          </Box>
        </Box>

        <Box
          sx={{
            px: 3,
            py: 2,
            borderTop: '1px solid',
            borderColor: 'divider',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: 11, color: 'text.secondary' }}>
            Fux · AI 工作台
          </Typography>
          <Typography sx={{ fontFamily: MONO_FONT, fontSize: 9.5, color: 'text.secondary' }}>
            本地运行
          </Typography>
        </Box>
      </Box>
    </Box>
  )
}
