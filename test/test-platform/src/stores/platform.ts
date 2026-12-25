import { defineStore } from 'pinia'
import { api } from '@/api/platform'
import type { EvidenceLevel, ReportCase, ProjectConfig, Scenario, Probe } from '@/types'

// 数据不再直接 import mock，改为通过执行器 API（src/api/platform.ts）拉取。
// 开发期 API 由 vite mock 中间件提供，生产期由真实执行器后端提供（VITE_API_BASE_URL）。
export const usePlatform = defineStore('platform', {
  state: () => ({
    projects: [] as ProjectConfig[],
    scenarios: [] as Scenario[],
    probes: [] as Probe[],
    reports: [] as ReportCase[],
    loading: false,
    error: null as string | null,
    _loaded: false,
  }),
  getters: {
    total: (s) => s.reports.length,
    failed: (s) => s.reports.filter((r) => !!r.failure).length,
    passRate: (s) => {
      const f = s.reports.filter((r) => !!r.failure).length
      return s.reports.length ? Math.round(((s.reports.length - f) / s.reports.length) * 100) : 0
    },
    blocking: (s) => s.reports.filter((r) => r.blocking).length,
    humanReview: (s) => s.reports.filter((r) => r.human_review_required).length,
    levelDist: (s): Record<EvidenceLevel, number> => {
      const d: Record<EvidenceLevel, number> = { L1: 0, L2: 0, L3: 0 }
      for (const r of s.reports) d[r.evidence_level]++
      return d
    },
    reportsByProject: (s): Record<string, number> => {
      const d: Record<string, number> = {}
      for (const r of s.reports) d[r.project] = (d[r.project] || 0) + 1
      return d
    },
  },
  actions: {
    /** 从执行器 API 拉取全部集合（不关心 _loaded 幂等，供 init 与 refresh 共用） */
    async fetchAll(): Promise<void> {
      this.loading = true
      this.error = null
      try {
        const [projects, scenarios, probes, reports] = await Promise.all([
          api.listProjects(),
          api.listScenarios(),
          api.listProbes(),
          api.listReports(),
        ])
        this.projects = projects
        this.scenarios = scenarios
        this.probes = probes
        this.reports = reports
      } catch (e) {
        this.error = e instanceof Error ? e.message : String(e)
      } finally {
        this.loading = false
      }
    },
    /** 首次拉取；已加载或正在加载则幂等返回 */
    async init(): Promise<void> {
      if (this._loaded || this.loading) return
      await this.fetchAll()
      this._loaded = true
    },
    /** 视图在 setup 时调用，确保数据已就绪（深链直接打开详情页也不会误报"未找到"） */
    ensure(): Promise<void> {
      return this.init()
    },
    /** 重新拉取全部集合（例如触发一次场景执行、生成了新报告后刷新大盘与列表） */
    async refresh(): Promise<void> {
      await this.fetchAll()
      this._loaded = true
    },
  },
})
