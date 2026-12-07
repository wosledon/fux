import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Routes, Route, Navigate, useParams, useNavigate } from 'react-router-dom'
import { Box, CircularProgress, Button, Typography, Paper } from '@mui/material'
import { useAuth } from './auth'
import { post } from './api'
import LoginPage from './pages/LoginPage'
import WorkspacesPage from './pages/WorkspacesPage'
import WorkspaceLayout from './pages/WorkspaceLayout'

const BoardPage = lazy(() => import('./pages/BoardPage'))
const ProjectsPage = lazy(() => import('./pages/ProjectsPage'))
const TaskTypesPage = lazy(() => import('./pages/TaskTypesPage'))
const AgentsPage = lazy(() => import('./pages/AgentsPage'))
const WorkflowsPage = lazy(() => import('./pages/WorkflowsPage'))
const WorkflowEditorPage = lazy(() => import('./pages/WorkflowEditorPage'))
const CliEntriesPage = lazy(() => import('./pages/CliEntriesPage'))
const SkillsPage = lazy(() => import('./pages/SkillsPage'))
const McpPage = lazy(() => import('./pages/McpPage'))
const MembersPage = lazy(() => import('./pages/MembersPage'))
const NodesPage = lazy(() => import('./pages/NodesPage'))
const AssistantPage = lazy(() => import('./pages/AssistantPage'))
const InboxPage = lazy(() => import('./pages/InboxPage'))
const TaskPage = lazy(() => import('./pages/TaskPage'))
const PairPage = lazy(() => import('./pages/PairPage'))
const FeishuSetupPage = lazy(() => import('./pages/FeishuSetupPage'))

function PageLoader() {
  return (
    <Box sx={{ display: 'grid', placeItems: 'center', height: '100%', minHeight: 240 }}>
      <CircularProgress />
    </Box>
  )
}

function LazyPage({ children }: { children: ReactNode }) {
  return <Suspense fallback={<PageLoader />}>{children}</Suspense>
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  if (loading) return <PageLoader />
  if (!user) return <Navigate to="/login" replace />
  return <>{children}</>
}

function InviteAccept() {
  const { code } = useParams()
  const nav = useNavigate()
  const { user } = useAuth()
  const [err, setErr] = useState('')
  const accept = async () => {
    try {
      const ws = await post(`/invitations/${code}/accept`)
      nav(`/ws/${ws.id}`)
    } catch (e: any) {
      setErr(e.message)
    }
  }
  if (!user) return <Navigate to={`/login?next=/invite/${code}`} replace />
  return (
    <Box sx={{ display: 'grid', placeItems: 'center', height: '100%' }}>
      <Paper sx={{ p: 4, textAlign: 'center' }}>
        <Typography variant="h6" gutterBottom>
          接受工作区邀请
        </Typography>
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          邀请码：{code}
        </Typography>
        {err && (
          <Typography color="error" sx={{ mb: 1 }}>
            {err}
          </Typography>
        )}
        <Button variant="contained" onClick={accept}>
          加入工作区
        </Button>
      </Paper>
    </Box>
  )
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/feishu-setup"
        element={
          <LazyPage>
            <FeishuSetupPage />
          </LazyPage>
        }
      />
      <Route
        path="/pair"
        element={
          <LazyPage>
            <PairPage />
          </LazyPage>
        }
      />
      <Route path="/invite/:code" element={<InviteAccept />} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <WorkspacesPage />
          </RequireAuth>
        }
      />
      <Route
        path="/ws/:wsId"
        element={
          <RequireAuth>
            <WorkspaceLayout />
          </RequireAuth>
        }
      >
        <Route
          index
          element={
            <LazyPage>
              <BoardPage />
            </LazyPage>
          }
        />
        <Route
          path="assistant"
          element={
            <LazyPage>
              <AssistantPage />
            </LazyPage>
          }
        />
        <Route
          path="inbox"
          element={
            <LazyPage>
              <InboxPage />
            </LazyPage>
          }
        />
        <Route
          path="tasks/:taskId"
          element={
            <LazyPage>
              <TaskPage />
            </LazyPage>
          }
        />
        <Route
          path="projects"
          element={
            <LazyPage>
              <ProjectsPage />
            </LazyPage>
          }
        />
        <Route
          path="types"
          element={
            <LazyPage>
              <TaskTypesPage />
            </LazyPage>
          }
        />
        <Route
          path="agents"
          element={
            <LazyPage>
              <AgentsPage />
            </LazyPage>
          }
        />
        <Route
          path="workflows"
          element={
            <LazyPage>
              <WorkflowsPage />
            </LazyPage>
          }
        />
        <Route
          path="workflows/new"
          element={
            <LazyPage>
              <WorkflowEditorPage />
            </LazyPage>
          }
        />
        <Route
          path="workflows/:wfId"
          element={
            <LazyPage>
              <WorkflowEditorPage />
            </LazyPage>
          }
        />
        <Route
          path="clis"
          element={
            <LazyPage>
              <CliEntriesPage />
            </LazyPage>
          }
        />
        <Route
          path="skills"
          element={
            <LazyPage>
              <SkillsPage />
            </LazyPage>
          }
        />
        <Route
          path="mcp"
          element={
            <LazyPage>
              <McpPage />
            </LazyPage>
          }
        />
        <Route
          path="members"
          element={
            <LazyPage>
              <MembersPage />
            </LazyPage>
          }
        />
        <Route
          path="nodes"
          element={
            <LazyPage>
              <NodesPage />
            </LazyPage>
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
