import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  Paper,
  Tooltip,
  Typography,
} from '@mui/material'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import CheckIcon from '@mui/icons-material/Check'
import { get } from '../api'
import { Logo, useToast } from '../ui'
import { MONO_FONT } from '../theme'

export default function FeishuSetupPage() {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  const { data, isLoading, error } = useQuery({
    queryKey: ['feishu-config'],
    queryFn: () => get<{ enabled: boolean; callbackUrl: string }>('/auth/feishu/config'),
  })

  const copy = async () => {
    if (!data?.callbackUrl) return
    try {
      await navigator.clipboard.writeText(data.callbackUrl)
      setCopied(true)
      toast('回调地址已复制', 'success')
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast('复制失败，请手动选择文本', 'error')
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
      <Paper sx={{ p: 4, width: '100%', maxWidth: 620, borderRadius: 1 }}>
        <Logo size={30} />
        <Typography variant="h5" sx={{ mt: 3, fontWeight: 700 }}>
          飞书登录配置
        </Typography>
        <Typography color="text.secondary" sx={{ mt: 1, lineHeight: 1.7 }}>
          将下方回调地址填入飞书开放平台网页应用的「重定向 URL」配置中。
        </Typography>

        {isLoading ? (
          <Box sx={{ display: 'grid', placeItems: 'center', py: 5 }}>
            <CircularProgress />
          </Box>
        ) : error ? (
          <Alert severity="error" sx={{ mt: 3 }}>
            无法获取回调地址，请确认控制面已启动。
          </Alert>
        ) : (
          <>
            <Box
              sx={{
                mt: 3,
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                p: 1.25,
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                bgcolor: 'background.default',
              }}
            >
              <Typography
                sx={{
                  flexGrow: 1,
                  minWidth: 0,
                  fontFamily: MONO_FONT,
                  fontSize: 12,
                  wordBreak: 'break-all',
                }}
              >
                {data?.callbackUrl}
              </Typography>
              <Tooltip title={copied ? '已复制' : '复制回调地址'}>
                <IconButton onClick={() => void copy()} disabled={!data?.callbackUrl}>
                  {copied ? <CheckIcon color="success" /> : <ContentCopyIcon />}
                </IconButton>
              </Tooltip>
            </Box>
            <Alert severity={data?.enabled ? 'success' : 'info'} sx={{ mt: 2 }}>
              {data?.enabled
                ? '飞书登录已配置，可在登录页使用「飞书登录」。'
                : '飞书凭据尚未配置，请在 fux.toml 的 [feishu] 中填写 app_id 和 app_secret 后重启控制面。'}
            </Alert>
            <Button
              variant="outlined"
              fullWidth
              sx={{ mt: 3 }}
              onClick={() => void copy()}
              disabled={!data?.callbackUrl}
            >
              复制回调地址
            </Button>
          </>
        )}
      </Paper>
    </Box>
  )
}
