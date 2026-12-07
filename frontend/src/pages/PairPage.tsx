import { useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { Alert, Box, Button, CircularProgress, Paper, Typography } from '@mui/material'
import { useAuth } from '../auth'
import { post } from '../api'
import { Logo } from '../ui'

export default function PairPage() {
  const { user, loading } = useAuth()
  const [params] = useSearchParams()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const state = params.get('state') || ''
  const name = params.get('name') || 'fux-node'
  const callback = params.get('callback') || ''
  const next = `/pair?${params.toString()}`

  if (loading) {
    return (
      <Box sx={{ display: 'grid', placeItems: 'center', minHeight: '100dvh' }}>
        <CircularProgress />
      </Box>
    )
  }
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />

  let callbackUrl: URL | null = null
  try {
    const parsed = new URL(callback)
    if (
      parsed.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
    ) {
      callbackUrl = parsed
    }
  } catch {
    callbackUrl = null
  }

  const authorize = async () => {
    setErr('')
    if (!state || !callbackUrl) {
      setErr('授权链接无效，请重新运行 fux-runtime join --base-url。')
      return
    }
    setBusy(true)
    try {
      const pairing = await post<{ code: string }>('/nodes/pairing-codes', { expiresHours: 1 })
      callbackUrl.searchParams.set('state', state)
      callbackUrl.searchParams.set('code', pairing.code)
      window.location.assign(callbackUrl.toString())
    } catch (e: any) {
      setErr(e.message || '授权失败')
      setBusy(false)
    }
  }

  return (
    <Box
      sx={{
        minHeight: '100dvh',
        display: 'grid',
        placeItems: 'center',
        p: 2,
        bgcolor: 'background.default',
      }}
    >
      <Paper sx={{ p: 4, width: '100%', maxWidth: 460, borderRadius: 1 }}>
        <Logo size={30} />
        <Typography variant="h5" sx={{ mt: 3, fontWeight: 700 }}>
          授权执行节点
        </Typography>
        <Typography color="text.secondary" sx={{ mt: 1, lineHeight: 1.7 }}>
          节点 <strong>{name}</strong> 正在请求加入此 Fux 控制面。授权后节点将归属于当前账号，
          仅本人可查看和删除；确认后 runtime 会自动连接并上线。
        </Typography>
        <Alert severity="info" sx={{ mt: 2 }}>
          这是唯一一次授权确认，无需再到节点页批准。
        </Alert>
        {err && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {err}
          </Alert>
        )}
        <Button
          variant="contained"
          size="large"
          fullWidth
          sx={{ mt: 3 }}
          disabled={busy || !state || !callbackUrl}
          onClick={() => void authorize()}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {busy ? '正在授权…' : '授权此节点'}
        </Button>
      </Paper>
    </Box>
  )
}
