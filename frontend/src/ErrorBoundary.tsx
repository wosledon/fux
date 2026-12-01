import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Alert, Box, Button, Container, Typography } from '@mui/material'

export default class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Fux 页面异常', error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <Container maxWidth="sm">
        <Box sx={{ minHeight: '100dvh', display: 'grid', alignContent: 'center', gap: 2 }}>
          <Alert severity="error">页面遇到了意外错误，你的数据不会因此丢失。</Alert>
          <Typography variant="h5">无法继续渲染当前页面</Typography>
          <Typography color="text.secondary" sx={{ wordBreak: 'break-word' }}>
            {this.state.error.message}
          </Typography>
          <Box>
            <Button variant="contained" onClick={() => window.location.reload()}>
              重新加载
            </Button>
          </Box>
        </Box>
      </Container>
    )
  }
}
