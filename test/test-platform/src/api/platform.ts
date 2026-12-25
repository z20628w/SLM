// 执行器 API 客户端 —— 按需求文档的契约暴露（文档第 4/5/6/7/10/12 节）
// 组件/store 只依赖这里的函数，不直接碰 src/data；将来切真实后端无需改业务代码。
import { getJson, postJson } from './http'
import type { ProjectConfig, Scenario, Probe, ReportCase } from '@/types'

/** 触发一次场景执行后，执行器返回的运行句柄 */
export interface RunHandle {
  run_id: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  scenario_id: string
  report_id?: string
}

export const api = {
  // 项目配置（文档第 4/10 节）
  listProjects: () => getJson<ProjectConfig[]>('/api/projects'),
  getProject: (id: string) => getJson<ProjectConfig>(`/api/projects/${id}`),

  // 场景与探针（文档第 5/6 节）
  listScenarios: () => getJson<Scenario[]>('/api/scenarios'),
  getScenario: (id: string) => getJson<Scenario>(`/api/scenarios/${id}`),
  listProbes: () => getJson<Probe[]>('/api/probes'),
  getProbe: (id: string) => getJson<Probe>(`/api/probes/${id}`),

  // 报告 / 证据链（文档第 7/8/12 节）
  listReports: () => getJson<ReportCase[]>('/api/reports'),
  getReport: (id: string) => getJson<ReportCase>(`/api/reports/${id}`),

  // 触发执行器执行场景（文档第 3.2 执行层；MVP 由后端接 Playwright / API Driver）
  // body 可携带浏览器内 SLM 生成的编排计划，作为执行器编排依据
  triggerRun: (scenarioId: string, body?: Record<string, unknown>) =>
    postJson<RunHandle>(`/api/scenarios/${scenarioId}/runs`, body ?? {}),
}
