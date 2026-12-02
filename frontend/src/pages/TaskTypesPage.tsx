import { useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box,
  Button,
  Table,
  TableHead,
  TableRow,
  TableCell,
  TableBody,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  MenuItem,
  Alert,
  IconButton,
  Tooltip,
  Checkbox,
  FormControlLabel,
  Divider,
  Paper,
  Typography,
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import EditIcon from '@mui/icons-material/Edit'
import DeleteIcon from '@mui/icons-material/Delete'
import {
  get,
  post,
  patch,
  del,
  parseJson,
  type TaskType,
  type TaskTypeVariable,
  type TaskTypeDefaults,
  type Project,
  type Agent,
  type Lane,
} from '../api'
import type { WsCtx } from './WorkspaceLayout'
import { DeleteButton, PageHeader } from '../ui'

export default function TaskTypesPage() {
  const { wsId, role } = useOutletContext<WsCtx>()
  const qc = useQueryClient()
  const isAdmin = role === 'owner' || role === 'admin'
  const { data: types = [] } = useQuery({
    queryKey: ['types', wsId],
    queryFn: () => get<TaskType[]>(`/workspaces/${wsId}/task-types`),
  })
  const { data: projects = [] } = useQuery({
    queryKey: ['projects', wsId],
    queryFn: () => get<Project[]>(`/workspaces/${wsId}/projects`),
  })
  const { data: agents = [] } = useQuery({
    queryKey: ['agents', wsId],
    queryFn: () => get<Agent[]>(`/workspaces/${wsId}/agents`),
  })
  const { data: boardData } = useQuery({
    queryKey: ['board', wsId],
    queryFn: () => get<{ board: { id: string }; lanes: Lane[] }>(`/workspaces/${wsId}/board`),
  })
  const [editing, setEditing] = useState<TaskType | 'new' | null>(null)
  const invalidate = () => qc.invalidateQueries({ queryKey: ['types', wsId] })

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
        title="任务类型"
        desc="把常用任务结构固化为模板：配置变量与默认执行上下文，建卡时实时预览并一键生成。"
        actions={
          isAdmin && (
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => setEditing('new')}>
              新建类型
            </Button>
          )
        }
      />
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>名称</TableCell>
            <TableCell>标题模板</TableCell>
            <TableCell>变量</TableCell>
            <TableCell>默认属性</TableCell>
            <TableCell />
          </TableRow>
        </TableHead>
        <TableBody>
          {types.map((taskType) => {
            const variables = parseJson<TaskTypeVariable[]>(taskType.variablesSchema, [])
            const defaults = parseJson<TaskTypeDefaults>(taskType.defaults, {})
            const defaultLabels = [
              defaults.projectId ? `项目 ${defaults.projectId.slice(0, 8)}` : '',
              defaults.priority ? `P${defaults.priority}` : '',
              defaults.assigneeAgentId ? '指定智能体' : '',
              defaults.laneId ? '指定入口泳道' : '',
              defaults.tags?.length ? `标签 ${defaults.tags.join('/')}` : '',
            ].filter(Boolean)
            return (
              <TableRow key={taskType.id} hover>
                <TableCell>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <span>{taskType.icon || '📋'}</span>
                    <Typography variant="body2" fontWeight={650}>
                      {taskType.name}
                    </Typography>
                  </Box>
                </TableCell>
                <TableCell>
                  <code>{taskType.titleTemplate}</code>
                </TableCell>
                <TableCell>
                  {variables.map((variable) => variable.label || variable.name).join(', ') || '—'}
                </TableCell>
                <TableCell>{defaultLabels.join(' · ') || '—'}</TableCell>
                <TableCell align="right">
                  {isAdmin && (
                    <>
                      <Tooltip title="编辑">
                        <IconButton size="small" onClick={() => setEditing(taskType)}>
                          <EditIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <DeleteButton
                        title="删除类型"
                        onDelete={() => del(`/task-types/${taskType.id}`)}
                      />
                    </>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
      {editing && (
        <TypeDialog
          key={editing === 'new' ? 'new' : editing.id}
          taskType={editing === 'new' ? null : editing}
          wsId={wsId}
          projects={projects}
          agents={agents}
          lanes={(boardData?.lanes || []).filter((lane) =>
            ['planning', 'ready'].includes(lane.kind),
          )}
          onClose={() => setEditing(null)}
          onSaved={() => {
            invalidate()
            setEditing(null)
          }}
        />
      )}
    </Box>
  )
}

function renderTemplate(template: string, values: Record<string, string>) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? `{{${key}}}`)
}

function TypeDialog({
  taskType,
  wsId,
  projects,
  agents,
  lanes,
  onClose,
  onSaved,
}: {
  taskType: TaskType | null
  wsId: string
  projects: Project[]
  agents: Agent[]
  lanes: Lane[]
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState(taskType?.name || '')
  const [icon, setIcon] = useState(taskType?.icon || '📋')
  const [titleTemplate, setTitleTemplate] = useState(taskType?.titleTemplate || '{{title}}')
  const [contentTemplate, setContentTemplate] = useState(taskType?.contentTemplate || '')
  const [variables, setVariables] = useState<TaskTypeVariable[]>(() =>
    taskType
      ? parseJson<TaskTypeVariable[]>(taskType.variablesSchema, [])
      : [{ name: 'title', label: '标题', required: true }],
  )
  const initialDefaults = taskType ? parseJson<TaskTypeDefaults>(taskType.defaults, {}) : {}
  const [projectId, setProjectId] = useState(initialDefaults.projectId || '')
  const [priority, setPriority] = useState(initialDefaults.priority ?? 0)
  const [tags, setTags] = useState((initialDefaults.tags || []).join(', '))
  const [assigneeAgentId, setAssigneeAgentId] = useState(initialDefaults.assigneeAgentId || '')
  const [laneId, setLaneId] = useState(initialDefaults.laneId || '')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const names = new Set(variables.map((variable) => variable.name.trim()))
  const invalidVariable = variables.some(
    (variable) => !variable.name.trim() || names.size !== variables.length,
  )
  const previewValues = Object.fromEntries(
    variables.map((variable) => [
      variable.name,
      variable.default == null
        ? `示例${variable.label || variable.name}`
        : String(variable.default),
    ]),
  )
  const previewTitle = renderTemplate(titleTemplate, previewValues)
  const previewContent = renderTemplate(contentTemplate, previewValues)

  const updateVariable = (index: number, next: Partial<TaskTypeVariable>) => {
    setVariables((current) =>
      current.map((variable, variableIndex) =>
        variableIndex === index ? { ...variable, ...next } : variable,
      ),
    )
  }

  const save = async () => {
    setErr('')
    setBusy(true)
    try {
      const defaults: TaskTypeDefaults = {
        projectId: projectId || undefined,
        priority,
        tags: tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        assigneeAgentId: assigneeAgentId || undefined,
        laneId: laneId || undefined,
      }
      const body = {
        name: name.trim(),
        icon,
        titleTemplate,
        contentTemplate,
        variablesSchema: variables,
        defaults,
      }
      if (taskType) await patch(`/task-types/${taskType.id}`, body)
      else await post(`/workspaces/${wsId}/task-types`, body)
      onSaved()
    } catch (error: any) {
      setErr(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle>{taskType ? '编辑任务类型' : '新建任务类型'}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2, pt: '12px !important' }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '80px 1fr' }, gap: 1.5 }}>
          <TextField label="图标" value={icon} onChange={(event) => setIcon(event.target.value)} />
          <TextField
            label="名称 *"
            value={name}
            onChange={(event) => setName(event.target.value)}
            fullWidth
          />
        </Box>
        <TextField
          label="标题模板"
          value={titleTemplate}
          onChange={(event) => setTitleTemplate(event.target.value)}
          helperText="支持 {{变量名}}，变量值不会被二次展开"
        />
        <TextField
          label="内容（提示词）模板"
          value={contentTemplate}
          onChange={(event) => setContentTemplate(event.target.value)}
          multiline
          minRows={5}
        />

        <Divider />
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
            变量定义
          </Typography>
          <Button
            size="small"
            startIcon={<AddIcon />}
            onClick={() =>
              setVariables((current) => [
                ...current,
                { name: `var${current.length + 1}`, label: `变量 ${current.length + 1}` },
              ])
            }
          >
            添加变量
          </Button>
        </Box>
        {variables.map((variable, index) => (
          <Paper key={index} variant="outlined" sx={{ p: 1.5, display: 'grid', gap: 1.5 }}>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr 80px' },
                gap: 1,
              }}
            >
              <TextField
                size="small"
                label="变量 key"
                value={variable.name}
                onChange={(event) => updateVariable(index, { name: event.target.value })}
              />
              <TextField
                size="small"
                label="显示名称"
                value={variable.label || ''}
                onChange={(event) => updateVariable(index, { label: event.target.value })}
              />
              <FormControlLabel
                label="必填"
                control={
                  <Checkbox
                    size="small"
                    checked={!!variable.required}
                    onChange={(event) => updateVariable(index, { required: event.target.checked })}
                  />
                }
              />
            </Box>
            <TextField
              size="small"
              label="说明"
              value={variable.description || ''}
              onChange={(event) => updateVariable(index, { description: event.target.value })}
            />
            <Box
              sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}
            >
              <TextField
                size="small"
                label="默认值"
                value={variable.default == null ? '' : String(variable.default)}
                onChange={(event) =>
                  updateVariable(index, { default: event.target.value || undefined })
                }
              />
              <TextField
                size="small"
                label="选项（逗号分隔）"
                value={(variable.options || []).join(', ')}
                onChange={(event) =>
                  updateVariable(index, {
                    options: event.target.value
                      .split(',')
                      .map((option) => option.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Box>
            <Box>
              <Button
                size="small"
                color="error"
                startIcon={<DeleteIcon />}
                onClick={() =>
                  setVariables((current) =>
                    current.filter((_, variableIndex) => variableIndex !== index),
                  )
                }
              >
                删除变量
              </Button>
            </Box>
          </Paper>
        ))}
        {invalidVariable && <Alert severity="warning">变量 key 不能为空或重复。</Alert>}

        <Divider />
        <Typography variant="subtitle2">默认执行上下文</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5 }}>
          <TextField
            select
            size="small"
            label="默认项目"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <MenuItem value="">不关联项目</MenuItem>
            {projects.map((project) => (
              <MenuItem key={project.id} value={project.id}>
                {project.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="默认优先级"
            value={priority}
            onChange={(event) => setPriority(Number(event.target.value))}
          >
            <MenuItem value={0}>普通</MenuItem>
            <MenuItem value={1}>P1</MenuItem>
            <MenuItem value={2}>P2</MenuItem>
            <MenuItem value={3}>P3</MenuItem>
          </TextField>
          <TextField
            select
            size="small"
            label="默认指派智能体"
            value={assigneeAgentId}
            onChange={(event) => setAssigneeAgentId(event.target.value)}
          >
            <MenuItem value="">自动匹配</MenuItem>
            {agents.map((agent) => (
              <MenuItem key={agent.id} value={agent.id}>
                {agent.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="入口泳道"
            value={laneId}
            onChange={(event) => setLaneId(event.target.value)}
          >
            <MenuItem value="">默认规划泳道</MenuItem>
            {lanes.map((lane) => (
              <MenuItem key={lane.id} value={lane.id}>
                {lane.name}
              </MenuItem>
            ))}
          </TextField>
        </Box>
        <TextField
          size="small"
          label="默认标签（逗号分隔）"
          value={tags}
          onChange={(event) => setTags(event.target.value)}
        />

        <Paper variant="outlined" sx={{ p: 1.5, bgcolor: 'background.default' }}>
          <Typography variant="caption" color="text.secondary">
            实时预览
          </Typography>
          <Typography variant="body2" fontWeight={650} sx={{ mt: 0.5 }}>
            {previewTitle || '等待填写标题'}
          </Typography>
          {previewContent && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: 'block', mt: 0.5, whiteSpace: 'pre-wrap' }}
            >
              {previewContent}
            </Typography>
          )}
        </Paper>
        {err && <Alert severity="error">{err}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          取消
        </Button>
        <Button
          variant="contained"
          onClick={save}
          disabled={busy || !name.trim() || invalidVariable}
        >
          保存
        </Button>
      </DialogActions>
    </Dialog>
  )
}
