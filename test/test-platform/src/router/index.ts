import { createRouter, createWebHashHistory } from 'vue-router'
import Dashboard from '@/views/Dashboard.vue'
import Projects from '@/views/Projects.vue'
import ProjectDetail from '@/views/ProjectDetail.vue'
import Scenarios from '@/views/Scenarios.vue'
import ScenarioDetail from '@/views/ScenarioDetail.vue'
import Reports from '@/views/Reports.vue'
import ReportDetail from '@/views/ReportDetail.vue'
import SlmPlanner from '@/views/SlmPlanner.vue'

const routes = [
  { path: '/task-file/:chat/:turn/:file', name: 'reply-file', component: () => import('@/views/ReplyFile.vue') },
  { path: '/', redirect: '/dashboard' },
  { path: '/dashboard', component: Dashboard, meta: { title: '质量大盘' } },
  { path: '/projects', component: Projects, meta: { title: '项目配置' } },
  { path: '/projects/:id', component: ProjectDetail, meta: { title: '项目详情' } },
  { path: '/scenarios', component: Scenarios, meta: { title: '场景编排' } },
  { path: '/scenarios/:id', component: ScenarioDetail, meta: { title: '场景详情' } },
  { path: '/reports', component: Reports, meta: { title: '报告中心' } },
  { path: '/reports/:id', component: ReportDetail, meta: { title: '报告详情' } },
  { path: '/slm', component: SlmPlanner, meta: { title: 'SLM 编排' } },
  { path: '/task-router', component: () => import('@/views/TaskRouter.vue'), meta: { title: '任务分流' } },
]

export default createRouter({
  history: createWebHashHistory(),
  routes,
})
