// 开发期 mock 执行器 API（Vite 插件，位于 src 之外，由 tsconfig.node 提供 node 类型）
// 用 ssrLoadModule 直接加载 src/data/*.ts 作为单一数据源，
// 让前端在开发期也走真正的 fetch('/api/...')，而不是 import mock 模块。
// 接真实执行器后端时：设置 VITE_API_BASE_URL，本中间件自动让位（前端请求发往真实后端）。
import type { Plugin, ViteDevServer, Connect } from 'vite'

function send(res: import('node:http').ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(body)
}

/** 读取 POST 请求体（JSON），解析失败返回空对象 */
function readBody(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let data = ''
    req.on('data', (chunk) => {
      data += chunk
      if (data.length > 1_000_000) req.destroy()
    })
    req.on('end', () => {
      if (!data) return resolve({})
      try {
        resolve(JSON.parse(data) as Record<string, unknown>)
      } catch {
        resolve({})
      }
    })
    req.on('error', () => resolve({}))
  })
}

export default function apiMock(): Plugin {
  return {
    name: 'slm-api-mock',
    configureServer(server: ViteDevServer) {
      // 执行器模拟产生的新报告（内存留存，开发期进程存活期间可见，并被 GET /api/reports 暴露）
      const createdReports: any[] = []

      const handler: Connect.NextHandleFunction = async (req, res) => {
        try {
          const url = (req.url || '/').split('?')[0]
          const method = (req.method || 'GET').toUpperCase()
          const parts = url.split('/').filter(Boolean) // e.g. ['projects','mall-A']

          const projectsMod = await server.ssrLoadModule('/src/data/projects.ts')
          const scenariosMod = await server.ssrLoadModule('/src/data/scenarios.ts')
          const reportsMod = await server.ssrLoadModule('/src/data/reports.ts')

          // 项目配置
          if (parts[0] === 'projects') {
            if (parts.length === 1) return send(res, 200, projectsMod.projects)
            const proj = projectsMod.getProject(parts[1])
            return proj ? send(res, 200, proj) : send(res, 404, { error: 'project not found' })
          }

          // 场景 / 触发执行
          if (parts[0] === 'scenarios') {
            if (parts.length === 1) return send(res, 200, scenariosMod.scenarios)
            const scenario = scenariosMod.getScenario(parts[1])
            if (!scenario) return send(res, 404, { error: 'scenario not found' })
            if (parts[2] === 'runs' && method === 'POST') {
              const body = await readBody(req)
              const created = simulateReport(scenario, projectsMod, body)
              createdReports.unshift(created)
              return send(res, 200, {
                run_id: `run-${Date.now()}`,
                status: 'completed',
                scenario_id: scenario.id,
                report_id: created.id,
              })
            }
            return send(res, 200, scenario)
          }

          // 探针
          if (parts[0] === 'probes') {
            if (parts.length === 1) return send(res, 200, scenariosMod.probes)
            const probe = scenariosMod.getProbe(parts[1])
            return probe ? send(res, 200, probe) : send(res, 404, { error: 'probe not found' })
          }

          // 报告 / 证据链（新生成的排在最前）
          if (parts[0] === 'reports') {
            if (parts.length === 1) return send(res, 200, [...createdReports, ...reportsMod.reports])
            const id = parts[1]
            const created = createdReports.find((r: { id: string }) => r.id === id)
            if (created) return send(res, 200, created)
            const report = reportsMod.getReport(id)
            return report ? send(res, 200, report) : send(res, 404, { error: 'report not found' })
          }

          return send(res, 404, { error: 'unknown api path' })
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          return send(res, 500, { error: msg })
        }
      }

      server.middlewares.use('/api', handler)
    },
  }
}

/**
 * 模拟执行器：基于场景配置确定性地"跑"一遍，产出一份可信报告（含证据链 + 失败归因）。
 * 规则（与既有 ORDER-001 一致）：mall-A 的 B 端金额 UI 格式化断言必失败，其余确定性通过。
 * 真实后端接入后，这部分逻辑由 Playwright / API Driver 真实执行替代。
 */
function simulateReport(scenario: any, projectsMod: any, body: Record<string, unknown>): any {
  const proj = projectsMod.getProject(scenario.project)
  const version =
    scenario.project === 'mall-A' ? '1.28.0' : scenario.project === 'ticket-B' ? '2.4.0' : '1.0.0'

  const assertions = scenario.asserts.map((a: any, i: number) => {
    const isAmountFmtBug = /ui_amount_format/i.test(a.ref)
    const result = isAmountFmtBug ? 'fail' : 'pass'
    const sources =
      a.ref === 'b_side_order_amount_consistent'
        ? [
            { source_type: 'c_api', path: '/api/order/detail', value: scenario.data?.expected_amount ?? 0 },
            { source_type: 'b_api', path: '/api/admin/order/detail', value: scenario.data?.expected_amount ?? 0 },
            { source_type: 'expected', value: scenario.data?.expected_amount ?? 0 },
          ]
        : [{ source_type: 'expected', value: scenario.data?.expected_amount ?? '—' }]
    return {
      id: `AX-${i + 1}`,
      name: a.ref,
      rule: a.ref,
      sources,
      result,
      confidence: 'deterministic',
    }
  })

  const failed = assertions.filter((a: any) => a.result === 'fail')
  const steps = scenario.steps.map((st: any, i: number) => ({
    index: i + 1,
    action: st.action,
    dom_text: st.action,
  }))

  const failure =
    failed.length > 0
      ? {
          case_id: scenario.id,
          failure_type: 'data_display_inconsistency',
          severity: 'high',
          evidence: {
            c_api_amount: scenario.data?.expected_amount ?? 0,
            b_api_amount: scenario.data?.expected_amount ?? 0,
            b_ui_amount_text: String(scenario.data?.expected_amount ?? 0),
            expected_ui_amount_text: '¥' + Number(scenario.data?.expected_amount ?? 0).toFixed(2),
          },
          classification: assertions.map((a: any) => ({ rule: a.rule, result: a.result })),
          suspected_layer: ['b_side_ui_formatting'],
          not_suspected: ['c_side_api', 'b_side_api', 'payment_gateway'],
          suggested_next_steps: [
            '检查 B 端前端金额格式化函数',
            '对比列表页与详情页是否使用不同格式化实现',
            '增加金额格式快照测试',
          ],
          confidence: 'high',
        }
      : undefined

  const id = 'R-' + scenario.id + '-' + Date.now().toString(36).toUpperCase()
  return {
    id,
    project: scenario.project,
    version,
    environment: scenario.environment,
    executor: proj ? 'playwright-web-driver' : 'playwright-web-driver',
    time: new Date().toISOString(),
    scenario: scenario.id,
    steps,
    assertions,
    failure,
    evidence_level: 'L1',
    blocking: failed.length > 0,
    human_review_required: false,
    plan: body && body.plan ? body.plan : undefined,
  }
}
