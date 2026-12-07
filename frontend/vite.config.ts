import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

function runtimeAssets(): Plugin {
  const runtimeDir = fileURLToPath(new URL('./dist/runtime', import.meta.url))
  const contentTypes: Record<string, string> = {
    '.json': 'application/json; charset=utf-8',
    '.ps1': 'text/plain; charset=utf-8',
    '.sh': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.exe': 'application/octet-stream',
  }

  return {
    name: 'fux-runtime-assets',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const pathname = (req.url || '').split('?')[0]
        if (pathname !== '/runtime' && !pathname.startsWith('/runtime/')) return next()

        try {
          const relative =
            pathname === '/runtime' ? 'manifest.json' : pathname.slice('/runtime/'.length)
          const filePath = resolve(runtimeDir, decodeURIComponent(relative || 'manifest.json'))
          if (!filePath.startsWith(`${runtimeDir}${sep}`)) return next()

          const body = await readFile(filePath)
          res.statusCode = 200
          res.setHeader(
            'Content-Type',
            contentTypes[extname(filePath)] || 'application/octet-stream',
          )
          res.setHeader('Content-Length', body.length)
          res.setHeader('Cache-Control', 'no-store')
          res.end(body)
        } catch {
          next()
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), runtimeAssets()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom', 'react-router-dom'],
          'mui-vendor': [
            '@mui/material',
            '@mui/icons-material',
            '@emotion/react',
            '@emotion/styled',
          ],
          'query-vendor': ['@tanstack/react-query'],
          'markdown-vendor': ['react-markdown', 'remark-gfm'],
          'dnd-vendor': ['@dnd-kit/core', '@dnd-kit/utilities'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8080', changeOrigin: true, ws: true },
    },
  },
})
