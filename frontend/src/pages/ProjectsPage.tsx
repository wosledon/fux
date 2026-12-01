import { useCallback, useEffect, useState } from 'react'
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
  Autocomplete,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  IconButton,
  Tooltip,
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import NetworkCheckIcon from '@mui/icons-material/NetworkCheck'
import UploadFileIcon from '@mui/icons-material/UploadFile'
import FolderOpenOutlinedIcon from '@mui/icons-material/FolderOpenOutlined'
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward'
import RefreshIcon from '@mui/icons-material/Refresh'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import {
  get,
  post,
  del,
  type Project,
  type CliEntry,
  type CopilotInstruction,
  type CopilotImportResult,
  type FsBrowseResult,
  type RepoInspect,
} from '../api'
import type { WsCtx } from './WorkspaceLayout'
import { DeleteButton, PageHeader } from '../ui'
import { MONO_FONT } from '../theme'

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
  const [kind, setKind] = useState<'git' | 'local'>('local')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [localPath, setLocalPath] = useState('')
  const [defaultBranch, setDefaultBranch] = useState('main')
  const [branches, setBranches] = useState<string[]>([])
  const [inspect, setInspect] = useState<RepoInspect | null>(null)
  const [inspectLoading, setInspectLoading] = useState(false)
  const [inspectErr, setInspectErr] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [err, setErr] = useState('')
  const [testMsg, setTestMsg] = useState<Record<string, string>>({})
  const [importProject, setImportProject] = useState<Project | null>(null)
  const [importCliId, setImportCliId] = useState('')
  const [importOverwrite, setImportOverwrite] = useState(false)
  const [importBusy, setImportBusy] = useState(false)
  const [importErr, setImportErr] = useState('')
  const [importResult, setImportResult] = useState<CopilotImportResult | null>(null)
  const invalidate = () => qc.invalidateQueries({ queryKey: ['projects', wsId] })

  const resetCreate = () => {
    setName('')
    setKind('local')
    setRemoteUrl('')
    setLocalPath('')
    setDefaultBranch('main')
    setBranches([])
    setInspect(null)
    setInspectErr('')
    setInspectLoading(false)
    setErr('')
  }

  const openCreate = () => {
    resetCreate()
    setOpen(true)
  }

  const inspectSource = async (
    sourceKind: 'git' | 'local',
    payload: { path?: string; remoteUrl?: string },
  ) => {
    setInspectLoading(true)
    setInspect(null)
    setInspectErr('')
    setBranches([])
    try {
      const r = await post<RepoInspect>(`/projects/inspect?workspaceId=${wsId}`, {
        kind: sourceKind,
        ...payload,
      })
      if (!r.ok) {
        setInspectErr(r.error || '无法检测仓库')
        return
      }
      setInspect(r)
      setBranches(r.branches || [])
      if (r.defaultBranch) setDefaultBranch(r.defaultBranch)
      if (!name.trim()) {
        if (sourceKind === 'local' && r.path) {
          const base =
            r.path
              .replace(/[\\/]+$/, '')
              .split(/[\\/]/)
              .pop() || ''
          if (base && !base.endsWith(':')) setName(base)
        } else if (sourceKind === 'git') {
          const base = (r.remoteUrl || payload.remoteUrl || '')
            .replace(/\.git$/, '')
            .split(/[\\/:]/)
            .filter(Boolean)
            .pop()
          if (base) setName(base)
        }
      }
    } catch (e: any) {
      setInspectErr(e.message)
    } finally {
      setInspectLoading(false)
    }
  }

  const pickDirectory = (path: string) => {
    setLocalPath(path)
    void inspectSource('local', { path })
  }

  const create = async () => {
    setErr('')
    try {
      await post(`/workspaces/${wsId}/projects`, {
        name,
        kind,
        remoteUrl: kind === 'git' ? remoteUrl : undefined,
        localPath: kind === 'local' ? localPath : undefined,
        defaultBranch: defaultBranch.trim() || 'main',
      })
      invalidate()
      setOpen(false)
      resetCreate()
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
      <PageHeader
        title="项目"
        desc="本地目录可直接浏览选择并自动识别 Git 与分支；远程仓库在执行节点 clone。任务在独立分支的 worktree 中执行。"
        actions={
          isAdmin && (
            <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}>
              添加项目
            </Button>
          )
        }
      />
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
                <Chip label={p.kind === 'git' ? '远程仓库' : '本地目录'} variant="outlined" />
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
        <Box sx={{ mt: 3, p: 2, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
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

      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>添加项目</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2, pt: '12px !important' }}>
          <TextField label="项目名称 *" value={name} onChange={(e) => setName(e.target.value)} />
          <TextField
            select
            label="接入方式"
            value={kind}
            onChange={(e) => {
              const v = e.target.value as 'git' | 'local'
              setKind(v)
              setInspect(null)
              setInspectErr('')
              setBranches([])
              setDefaultBranch('main')
            }}
          >
            <MenuItem value="local">本地目录（直接使用，不 clone）</MenuItem>
            <MenuItem value="git">远程仓库（在执行节点 clone）</MenuItem>
          </TextField>

          {kind === 'local' ? (
            <>
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
                <TextField
                  fullWidth
                  label="项目目录"
                  value={localPath}
                  placeholder="点击浏览选择"
                  onClick={() => setPickerOpen(true)}
                  slotProps={{
                    input: { readOnly: true },
                    htmlInput: { style: { cursor: 'pointer' } },
                  }}
                />
                <Button
                  variant="outlined"
                  startIcon={<FolderOpenOutlinedIcon />}
                  onClick={() => setPickerOpen(true)}
                  sx={{ flexShrink: 0, mt: 0.25, whiteSpace: 'nowrap' }}
                >
                  浏览
                </Button>
              </Box>
              {inspectLoading ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <CircularProgress size={14} />
                  <Typography variant="caption" color="text.secondary">
                    正在检测目录与分支…
                  </Typography>
                </Box>
              ) : inspectErr ? (
                <Alert severity="warning" sx={{ py: 0.25 }}>
                  {inspectErr}
                </Alert>
              ) : inspect?.insideRepo ? (
                <Alert severity="warning" sx={{ py: 0.25 }}>
                  该目录位于 Git 仓库 {inspect.insideRepo} 中，请选择仓库根目录。
                </Alert>
              ) : inspect ? (
                <Box
                  sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: 1,
                    bgcolor: 'background.default',
                    p: 1.25,
                  }}
                >
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <AccountTreeIcon
                      sx={{
                        fontSize: 15,
                        color: inspect.isGitRepo ? 'primary.main' : 'text.secondary',
                      }}
                    />
                    <Typography sx={{ fontSize: 12, fontWeight: 600 }}>
                      {inspect.isGitRepo ? 'Git 仓库' : '非 Git 目录'}
                    </Typography>
                    {inspect.isGitRepo && inspect.currentBranch && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label={`当前 ${inspect.currentBranch}`}
                      />
                    )}
                  </Box>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ display: 'block', mt: 0.5, lineHeight: 1.6 }}
                  >
                    {inspect.isGitRepo
                      ? inspect.remoteUrl
                        ? `origin: ${inspect.remoteUrl}`
                        : '未配置 origin remote，任务将以本地 worktree 运行'
                      : '任务执行时会复制该目录并初始化 Git 仓库，适合普通本地目录。'}
                  </Typography>
                </Box>
              ) : null}
            </>
          ) : (
            <>
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
                <TextField
                  fullWidth
                  label="Remote URL"
                  value={remoteUrl}
                  onChange={(e) => setRemoteUrl(e.target.value)}
                  placeholder="https://github.com/o/r.git 或 git@…"
                />
                <Button
                  variant="outlined"
                  startIcon={<NetworkCheckIcon />}
                  disabled={!remoteUrl.trim() || inspectLoading}
                  onClick={() => void inspectSource('git', { remoteUrl })}
                  sx={{ flexShrink: 0, mt: 0.25, whiteSpace: 'nowrap' }}
                >
                  检测分支
                </Button>
              </Box>
              {inspectLoading ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <CircularProgress size={14} />
                  <Typography variant="caption" color="text.secondary">
                    正在检测远程仓库…
                  </Typography>
                </Box>
              ) : inspectErr ? (
                <Alert severity="warning" sx={{ py: 0.25 }}>
                  {inspectErr}
                </Alert>
              ) : inspect?.isGitRepo ? (
                <Typography variant="caption" color="text.secondary">
                  已检测到 {branches.length} 个分支，默认 {defaultBranch}。
                </Typography>
              ) : null}
            </>
          )}

          {(kind === 'git' || !!inspect?.isGitRepo) && (
            <Autocomplete
              freeSolo
              size="small"
              options={branches}
              value={defaultBranch}
              onChange={(_, v) => setDefaultBranch(v || '')}
              onInputChange={(_, v) => setDefaultBranch(v)}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label="默认分支"
                  helperText={
                    branches.length > 0
                      ? '任务分支将从这个分支创建，形如 fux/task-<任务短 ID>'
                      : '可手动填写分支名，或在检测后从列表选择'
                  }
                />
              )}
            />
          )}

          {err && <Alert severity="error">{err}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>取消</Button>
          <Button
            variant="contained"
            onClick={create}
            disabled={
              !name.trim() ||
              inspectLoading ||
              (kind === 'local' && !!inspect?.insideRepo) ||
              (kind === 'git' ? !remoteUrl.trim() : !localPath.trim())
            }
          >
            添加项目
          </Button>
        </DialogActions>
      </Dialog>

      <DirectoryPickerDialog
        open={pickerOpen}
        wsId={wsId}
        onClose={() => setPickerOpen(false)}
        onPick={pickDirectory}
      />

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

function DirectoryPickerDialog({
  open,
  wsId,
  onClose,
  onPick,
}: {
  open: boolean
  wsId: string
  onClose: () => void
  onPick: (path: string) => void
}) {
  const [data, setData] = useState<FsBrowseResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(
    async (path: string) => {
      setLoading(true)
      setError('')
      try {
        const r = await get<FsBrowseResult>(
          `/fs/browse?workspaceId=${wsId}&path=${encodeURIComponent(path)}`,
        )
        setData(r)
      } catch (e: any) {
        setError(e.message)
      } finally {
        setLoading(false)
      }
    },
    [wsId],
  )

  useEffect(() => {
    if (!open) return
    setData(null)
    void load('')
  }, [open, load])

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>选择项目目录</DialogTitle>
      <DialogContent sx={{ pt: '12px !important' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
          <Button
            size="small"
            variant="outlined"
            startIcon={<ArrowUpwardIcon />}
            disabled={!data?.parent || loading}
            onClick={() => data?.parent && void load(data.parent)}
            sx={{ flexShrink: 0 }}
          >
            上一级
          </Button>
          <Typography
            noWrap
            title={data?.path}
            sx={{
              flexGrow: 1,
              minWidth: 0,
              fontFamily: MONO_FONT,
              fontSize: 11,
              color: 'text.secondary',
            }}
          >
            {data?.path || '正在读取…'}
          </Typography>
          <Tooltip title="刷新">
            <span>
              <IconButton
                size="small"
                disabled={loading}
                onClick={() => void load(data?.path || '')}
                aria-label="刷新目录"
              >
                <RefreshIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </span>
          </Tooltip>
        </Box>

        <Box
          sx={{
            height: 340,
            border: '1px solid',
            borderColor: 'divider',
            borderRadius: 1,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {loading ? (
            <Box sx={{ flexGrow: 1, display: 'grid', placeItems: 'center' }}>
              <CircularProgress size={22} />
            </Box>
          ) : error ? (
            <Box sx={{ p: 2 }}>
              <Alert
                severity="error"
                action={
                  <Button color="inherit" size="small" onClick={() => void load(data?.path || '')}>
                    重试
                  </Button>
                }
              >
                {error}
              </Alert>
            </Box>
          ) : data && data.dirs.length > 0 ? (
            <List dense disablePadding>
              {data.dirs.map((d) => (
                <ListItemButton
                  key={d.path}
                  onClick={() => void load(d.path)}
                  sx={{ mx: 0, py: 0.85 }}
                >
                  <ListItemIcon sx={{ minWidth: 30 }}>
                    <FolderOutlinedIcon
                      sx={{
                        fontSize: 17,
                        color: d.isGit ? 'primary.main' : 'text.secondary',
                      }}
                    />
                  </ListItemIcon>
                  <ListItemText
                    primary={d.name}
                    primaryTypographyProps={{ fontSize: 13, noWrap: true }}
                  />
                  {d.isGit && (
                    <Chip
                      size="small"
                      label="Git"
                      color="primary"
                      variant="outlined"
                      sx={{ mr: 1 }}
                    />
                  )}
                  <ChevronRightIcon sx={{ fontSize: 16, color: 'text.disabled', flexShrink: 0 }} />
                </ListItemButton>
              ))}
            </List>
          ) : (
            <Box sx={{ flexGrow: 1, display: 'grid', placeItems: 'center', p: 2 }}>
              <Typography variant="caption" color="text.secondary">
                此目录下没有子目录
              </Typography>
            </Box>
          )}
        </Box>

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 1.5, flexWrap: 'wrap' }}>
          <Typography variant="caption" color="text.secondary">
            快速位置
          </Typography>
          {data?.home && (
            <Chip
              size="small"
              label="主目录"
              clickable
              onClick={() => void load(data.home || '')}
            />
          )}
          {data?.roots.map((root) => (
            <Chip key={root} size="small" label={root} clickable onClick={() => void load(root)} />
          ))}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button
          variant="contained"
          disabled={!data?.path || loading}
          onClick={() => {
            if (!data?.path) return
            onPick(data.path)
            onClose()
          }}
        >
          选择此目录
        </Button>
      </DialogActions>
    </Dialog>
  )
}
