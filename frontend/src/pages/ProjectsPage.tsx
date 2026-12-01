import { useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box,
  Typography,
  Button,
  Table,
  TableHead,
  TableRow,
  TableCell,
  TableBody,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  MenuItem,
  Alert,
  Checkbox,
  CircularProgress,
  FormControlLabel,
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import NetworkCheckIcon from '@mui/icons-material/NetworkCheck'
import UploadFileIcon from '@mui/icons-material/UploadFile'
import {
  get,
  post,
  del,
  type Project,
  type CliEntry,
  type CopilotInstruction,
  type CopilotImportResult,
} from '../api'
import type { WsCtx } from './WorkspaceLayout'
import { DeleteButton } from '../ui'

export default function ProjectsPage() {
  const { wsId, role } = useOutletContext<WsCtx>()
  const qc = useQueryClient()
  const isAdmin = role === 'owner' || role === 'admin'
  const { data: projects = [] } = useQuery({
    queryKey: ['projects', wsId],
    queryFn: () => get<Project[]>(`/workspaces/${wsId}/projects`),
  })
  const { data: clis = [] } = useQuery({
    queryKey: ['clis', wsId],
    queryFn: () => get<CliEntry[]>(`/cli-entries?workspaceId=${wsId}`),
  })
  const { data: instructions = [] } = useQuery({
    queryKey: ['copilot-instructions', wsId],
    queryFn: () => get<CopilotInstruction[]>(`/workspaces/${wsId}/copilot/instructions`),
  })
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'git' | 'local'>('git')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [localPath, setLocalPath] = useState('')
  const [defaultBranch, setDefaultBranch] = useState('main')
  const [err, setErr] = useState('')
  const [testMsg, setTestMsg] = useState<Record<string, string>>({})
  const [importProject, setImportProject] = useState<Project | null>(null)
  const [importCliId, setImportCliId] = useState('')
  const [importOverwrite, setImportOverwrite] = useState(false)
  const [importBusy, setImportBusy] = useState(false)
  const [importErr, setImportErr] = useState('')
  const [importResult, setImportResult] = useState<CopilotImportResult | null>(null)
  const invalidate = () => qc.invalidateQueries({ queryKey: ['projects', wsId] })

  const create = async () => {
    setErr('')
    try {
      await post(`/workspaces/${wsId}/projects`, {
        name,
        kind,
        remoteUrl: remoteUrl || undefined,
        localPath: localPath || undefined,
        defaultBranch,
      })
      invalidate()
      setOpen(false)
      setName('')
      setRemoteUrl('')
      setLocalPath('')
    } catch (e: any) {
      setErr(e.message)
    }
  }
  const test = async (id: string) => {
    setTestMsg((m) => ({ ...m, [id]: '测试中…' }))
    const r = await post<{
      ok: boolean
      message?: string
      defaultBranch?: string
      isGitRepo?: boolean
    }>(`/projects/${id}/test-connection`)
    setTestMsg((m) => ({
      ...m,
      [id]: r.ok
        ? `连接正常${r.defaultBranch ? `（默认分支 ${r.defaultBranch}）` : ''}${r.isGitRepo === false ? '（非 git 目录，将用工作副本）' : ''}`
        : `失败：${r.message}`,
    }))
  }
  const openImport = (project: Project) => {
    setImportProject(project)
    setImportCliId(clis.find((cli) => cli.id === 'cli-copilot')?.id || clis[0]?.id || '')
    setImportOverwrite(false)
    setImportErr('')
    setImportResult(null)
  }
  const closeImport = () => {
    if (importBusy) return
    setImportProject(null)
    setImportResult(null)
    setImportErr('')
  }
  const runImport = async () => {
    if (!importProject) return
    setImportBusy(true)
    setImportErr('')
    try {
      const result = await post<CopilotImportResult>(`/workspaces/${wsId}/copilot/import`, {
        projectId: importProject.id,
        cliEntryId: importCliId || undefined,
        overwrite: importOverwrite,
      })
      setImportResult(result)
      qc.invalidateQueries({ queryKey: ['copilot-instructions', wsId] })
      qc.invalidateQueries({ queryKey: ['skills', wsId] })
      qc.invalidateQueries({ queryKey: ['agents', wsId] })
    } catch (e: any) {
      setImportErr(e.message)
    } finally {
      setImportBusy(false)
    }
  }

  return (
    <Box
      sx={{
        p: { xs: 2, md: 3.5 },
        overflowY: 'auto',
        height: '100%',
        width: '100%',
        maxWidth: 1500,
        mx: 'auto',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 2 }}>
        <Typography variant="h6" fontWeight={700} sx={{ flexGrow: 1 }}>
          项目
        </Typography>
        {isAdmin && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setOpen(true)}>
            添加项目
          </Button>
        )}
      </Box>
      <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 2 }}>
        支持 git 仓库（任意 remote）与本地目录。git 认证/代理由用户在执行节点本地配置，Fux 只调用
        git CLI。任务在独立分支 fux/task-&lt;id&gt; 的 worktree 中执行。
      </Typography>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>名称</TableCell>
            <TableCell>类型</TableCell>
            <TableCell>地址</TableCell>
            <TableCell>默认分支</TableCell>
            <TableCell>连接</TableCell>
            <TableCell />
          </TableRow>
        </TableHead>
        <TableBody>
          {projects.map((p) => (
            <TableRow key={p.id} hover>
              <TableCell>{p.name}</TableCell>
              <TableCell>
                <Chip label={p.kind} variant="outlined" />
              </TableCell>
              <TableCell>
                <code>{p.remoteUrl || p.localPath}</code>
              </TableCell>
              <TableCell>{p.defaultBranch}</TableCell>
              <TableCell>
                <Button size="small" startIcon={<NetworkCheckIcon />} onClick={() => test(p.id)}>
                  测试
                </Button>
                {testMsg[p.id] && (
                  <Typography
                    variant="caption"
                    display="block"
                    color={
                      testMsg[p.id].startsWith('连接')
                        ? 'success.main'
                        : testMsg[p.id] === '测试中…'
                          ? 'text.secondary'
                          : 'error.main'
                    }
                  >
                    {testMsg[p.id]}
                  </Typography>
                )}
              </TableCell>
              <TableCell align="right">
                <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.5 }}>
                  {isAdmin && (
                    <Button
                      size="small"
                      startIcon={<UploadFileIcon />}
                      onClick={() => openImport(p)}
                    >
                      Copilot
                    </Button>
                  )}
                  {isAdmin && (
                    <DeleteButton title="删除项目" onDelete={() => del(`/projects/${p.id}`)} />
                  )}
                </Box>
              </TableCell>
            </TableRow>
          ))}
          {projects.length === 0 && (
            <TableRow>
              <TableCell colSpan={6}>
                <Typography color="text.secondary">暂无项目</Typography>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>

      {instructions.length > 0 && (
        <Box sx={{ mt: 3, p: 2, border: '1px solid', borderColor: 'divider', borderRadius: 2 }}>
          <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 1 }}>
            已导入 Copilot 指令（{instructions.length}）
          </Typography>
          <Box sx={{ display: 'grid', gap: 0.75, maxHeight: 240, overflowY: 'auto' }}>
            {instructions.map((item) => (
              <Box key={item.id} sx={{ display: 'flex', gap: 1, alignItems: 'baseline' }}>
                <Typography variant="body2" fontWeight={600}>
                  {projects.find((project) => project.id === item.projectId)?.name ||
                    item.projectId}
                  {' / '}
                  {item.name}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ wordBreak: 'break-all' }}
                >
                  {item.sourcePath}
                  {item.applyTo ? ` · ${item.applyTo}` : ''}
                </Typography>
              </Box>
            ))}
          </Box>
        </Box>
      )}

      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>添加项目</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2, pt: '12px !important' }}>
          <TextField label="名称 *" value={name} onChange={(e) => setName(e.target.value)} />
          <TextField
            select
            label="类型"
            value={kind}
            onChange={(e) => setKind(e.target.value as any)}
          >
            <MenuItem value="git">git 仓库（remote URL）</MenuItem>
            <MenuItem value="local">本地目录</MenuItem>
          </TextField>
          {kind === 'git' ? (
            <TextField
              label="Remote URL *"
              value={remoteUrl}
              onChange={(e) => setRemoteUrl(e.target.value)}
              placeholder="https://github.com/o/r.git 或 git@…"
            />
          ) : (
            <TextField
              label="本地路径 *"
              value={localPath}
              onChange={(e) => setLocalPath(e.target.value)}
              placeholder="E:\repos\my-project"
            />
          )}
          <TextField
            label="默认分支"
            value={defaultBranch}
            onChange={(e) => setDefaultBranch(e.target.value)}
          />
          {err && <Alert severity="error">{err}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>取消</Button>
          <Button
            variant="contained"
            onClick={create}
            disabled={!name.trim() || (kind === 'git' ? !remoteUrl.trim() : !localPath.trim())}
          >
            添加
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!importProject} onClose={closeImport} fullWidth maxWidth="sm">
        <DialogTitle>
          导入 Copilot .github 配置{importProject ? ` · ${importProject.name}` : ''}
        </DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2, pt: '12px !important' }}>
          {!importResult ? (
            <>
              <Typography variant="body2" color="text.secondary">
                扫描项目中的 copilot-instructions.md、instructions、agents 与 skills。指令会注入到非
                Copilot CLI 的任务提示词；Copilot CLI 继续使用原生 .github 读取。
              </Typography>
              <TextField
                select
                label="导入智能体使用的 CLI"
                value={importCliId}
                onChange={(event) => setImportCliId(event.target.value)}
              >
                {clis.map((cli) => (
                  <MenuItem key={cli.id} value={cli.id}>
                    {cli.name}
                  </MenuItem>
                ))}
              </TextField>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={importOverwrite}
                    onChange={(event) => setImportOverwrite(event.target.checked)}
                  />
                }
                label="覆盖同名智能体的提示词、模型与推理强度"
              />
              {importErr && <Alert severity="error">{importErr}</Alert>}
            </>
          ) : (
            <>
              <Alert severity="success">Copilot 配置导入完成</Alert>
              <Typography variant="body2">
                指令 {importResult.instructions} 条 · SKILL {importResult.skills} 个 · 智能体{' '}
                {importResult.agents} 个
              </Typography>
              {importResult.warnings.length > 0 && (
                <Alert severity="warning">
                  <Box component="ul" sx={{ m: 0, pl: 2 }}>
                    {importResult.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </Box>
                </Alert>
              )}
            </>
          )}
        </DialogContent>
        <DialogActions>
          {!importResult ? (
            <>
              <Button onClick={closeImport} disabled={importBusy}>
                取消
              </Button>
              <Button
                variant="contained"
                onClick={runImport}
                disabled={importBusy || !importProject}
                startIcon={importBusy ? <CircularProgress size={16} color="inherit" /> : undefined}
              >
                开始导入
              </Button>
            </>
          ) : (
            <Button variant="contained" onClick={closeImport}>
              完成
            </Button>
          )}
        </DialogActions>
      </Dialog>
    </Box>
  )
}
