// 真实执行器后端（最小桩）——独立 Node 进程，替代 Vite 开发期的 apiMock 中间件。
//
// 用法：
//   node executor/server.mjs                 # 默认 8788
//   set VITE_API_BASE_URL=http://localhost:8788 && npm run dev   # 前端改指向本服务
//
// 契约与 apiMock.ts 完全一致（GET /api/{projects,scenarios,probes,reports} + POST /api/scenarios/:id/runs）。
// 说明：本文件是 .mjs（原生 ESM），不参与前端的 vue-tsc 类型检查。
import http from 'node:http'

const PORT = Number(process.env.PORT || 8788)

// ---------------------------------------------------------------------------
// 桩数据集：真实后端应由配置中心 / 数据库提供。此处仅保留与前端 src/data 对齐的最小集，
// 目的是让前端能在"真实后端"模式下完整跑通，而非替代业务数据。
// ---------------------------------------------------------------------------
const projects = [
  {
    id: 'mall-A',
    name: '商城 A',
    environments: ['test', 'staging'],
    c_side: { type: 'miniapp', api_base: 'https://c.example.test', test_account: 'c_user_001' },
    b_side: {
      type: 'web_admin',
      url: 'https://admin.example.test',
      test_accounts: { admin: 'admin_001', operator: 'operator_001', finance: 'finance_001', readonly: 'readonly_001' },
    },
    business_objects: [
      {
        name: 'order',
        c_side: 'miniapp',
        b_side: 'web_admin',
        fields: ['order_id', 'user_id', 'amount', 'status', 'created_at'],
        state_machine: ['CREATED', 'PAID', 'SHIPPED', 'RECEIVED', 'CLOSED'],
        amount_rules: { precision: 2, currency: 'CNY', ui_format: '¥{amount}' },
      },
    ],
  },
  {
    id: 'ticket-B',
    name: '工单系统 B',
    environments: ['test'],
    c_side: { type: 'h5', api_base: 'https://c-ticket.example.test', test_account: 'c_user_002' },
    b_side: {
      type: 'web_admin',
      url: 'https://admin-ticket.example.test',
      test_accounts: { admin: 'admin_002', agent: 'agent_001' },
    },
    business_objects: [
      {
        name: 'ticket',
        c_side: 'h5',
        b_side: 'web_admin',
        fields: ['ticket_id', 'user_id', 'status', 'priority'],
        state_machine: ['OPEN', 'PROCESSING', 'RESOLVED', 'CLOSED'],
      },
    ],
  },
]

const scenarios = [
  {
    id: 'order_cross_check',
    name: 'C端下单后B端订单一致性',
    project: 'mall-A',
    environment: 'test',
    business_object: 'order',
    preconditions: ['C端测试账号可登录', 'B端测试账号可登录', '测试商品库存充足', '测试优惠券有效'],
    data: { user: 'c_user_001', sku: 'sku_1001', quantity: 1, coupon: 'coupon_001', expected_amount: 99.9 },
    steps: [
      { id: 's1', side: 'c_side', action: 'c_side.login' },
      { id: 's2', side: 'c_side', action: 'c_side.create_order' },
      { id: 's3', side: 'c_side', action: 'c_side.pay' },
      { id: 's4', side: 'b_side', action: 'b_side.login' },
      { id: 's5', side: 'b_side', action: 'b_side.search_order_by_order_id' },
      { id: 's6', side: 'b_side', action: 'b_side.open_order_detail' },
    ],
    asserts: [
      { kind: 'data', ref: 'order_exists_in_b_side' },
      { kind: 'consistency', ref: 'c_side_status_consistent' },
      { kind: 'consistency', ref: 'b_side_status_consistent' },
      { kind: 'consistency', ref: 'b_side_amount_consistent' },
      { kind: 'ui', ref: 'b_side_ui_amount_format_correct' },
      { kind: 'interaction', ref: 'pay_button_disabled_after_first_click' },
      { kind: 'interaction', ref: 'rapid_click_does_not_create_duplicate_orders' },
    ],
    evidence: ['screenshots', 'network_requests', 'api_responses', 'dom_text', 'console_logs'],
  },
  {
    id: 'ticket_create_check',
    name: 'C端提交工单后B端可见性',
    project: 'ticket-B',
    environment: 'test',
    business_object: 'ticket',
    preconditions: ['C端测试账号可登录', 'B端 agent 账号可登录'],
    data: { user: 'c_user_002', priority: 'high' },
    steps: [
      { id: 't1', side: 'c_side', action: 'c_side.login' },
      { id: 't2', side: 'c_side', action: 'c_side.create_ticket' },
      { id: 't3', side: 'b_side', action: 'b_side.login' },
      { id: 't4', side: 'b_side', action: 'b_side.search_ticket' },
    ],
    asserts: [
      { kind: 'data', ref: 'ticket_exists_in_b_side' },
      { kind: 'ui', ref: 'b_side_ticket_visible' },
    ],
    evidence: ['screenshots', 'api_responses', 'dom_text'],
  },
]

const probes = [
  {
    id: 'pay_button_debounce',
    name: '支付按钮防抖',
    target: { side: 'c_side', page: 'order_submit', element: 'pay_button' },
    action: { click_count: 10, interval_ms: 100 },
    collect: ['button_disabled_after_first_click', 'loading_shown', 'create_order_requests', 'payment_requests', 'orders_created', 'duplicate_orders'],
    asserts: ['orders_created == 1', 'duplicate_orders == 0', 'create_order_requests <= 1', 'payment_requests <= 1', 'button_disabled_after_first_click == true'],
    result: { click_count: 10, create_requests: 1, payment_requests: 1, orders_created: 1, duplicate: false },
  },
  {
    id: 'b_side_refund_button_debounce',
    name: 'B端退款按钮防抖',
    target: { side: 'b_side', page: 'order_detail', element: 'refund_button' },
    action: { click_count: 5 },
    collect: ['refund_request_count'],
    asserts: ['refund_request_count == 1'],
    result: { click_count: 5, create_requests: 3, payment_requests: 0, orders_created: 3, duplicate: true },
  },
]

/** 运行产生的新报告（内存留存，进程重启即丢失；真实后端应落库） */
const createdReports = []

// ---------------------------------------------------------------------------
// 执行逻辑
// ---------------------------------------------------------------------------

/**
 * 可选的真实烟测：仅当 PLAYWRIGHT=1 且能 import 到 playwright 时执行。
 * 没装 Playwright 或没配目标地址时返回 null，由调用方降级为模拟执行。
 */
async function maybeRealSmoke(scenario, project) {
  if (process.env.PLAYWRIGHT !== '1') return null
  let pw
  try {
    pw = await import('playwright')
  } catch {
    console.warn('[executor] Playwright 不可用，降级为模拟执行')
    return null
  }
  const target = process.env.TARGET_URL || project?.b_side?.url
  if (!target) {
    console.warn('[executor] 未配置 TARGET_URL，降级为模拟执行')
    return null
  }
  try {
    const browser = await pw.chromium.launch()
    const page = await browser.newPage()
    const t0 = Date.now()
    const resp = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 15000 })
    const title = await page.title()
    await browser.close()
    return {
      index: 0,
      action: 'playwright.smoke',
      url: target,
      dom_text: title,
      network: { method: 'GET', url: target, status: resp ? resp.status() : 0, duration_ms: Date.now() - t0 },
    }
  } catch (e) {
    return {
      index: 0,
      action: 'playwright.smoke',
      url: target,
      dom_text: 'smoke failed',
      console_errors: [String(e && e.message ? e.message : e)],
    }
  }
}

/** 模拟执行：与 apiMock 的 simulateReport 规则一致（mall-A 的金额 UI 格式化断言必失败） */
function simulateReport(scenario, project, body, smokeStep) {
  const version = scenario.project === 'mall-A' ? '1.28.0' : scenario.project === 'ticket-B' ? '2.4.0' : '1.0.0'
  const expected = scenario.data?.expected_amount ?? 0

  const assertions = scenario.asserts.map((a, i) => {
    const isAmountFmtBug = /ui_amount_format/i.test(a.ref)
    return {
      id: `AX-${i + 1}`,
      name: a.ref,
      rule: a.ref,
      sources: [{ source_type: 'expected', value: expected }],
      result: isAmountFmtBug ? 'fail' : 'pass',
      confidence: 'deterministic',
    }
  })

  const failed = assertions.filter((a) => a.result === 'fail')
  let steps = scenario.steps.map((st, i) => ({ index: i + 1, action: st.action, dom_text: st.action }))
  if (smokeStep) steps = [{ ...smokeStep, index: 1 }, ...steps.map((s) => ({ ...s, index: s.index + 1 }))]

  const failure =
    failed.length > 0
      ? {
          case_id: scenario.id,
          failure_type: 'data_display_inconsistency',
          severity: 'high',
          evidence: {
            c_api_amount: expected,
            b_api_amount: expected,
            b_ui_amount_text: String(expected),
            expected_ui_amount_text: '¥' + Number(expected).toFixed(2),
          },
          classification: assertions.map((a) => ({ rule: a.rule, result: a.result })),
          suspected_layer: ['b_side_ui_formatting'],
          not_suspected: ['c_side_api', 'b_side_api', 'payment_gateway'],
          suggested_next_steps: ['检查 B 端前端金额格式化函数', '对比列表页与详情页格式化实现', '增加金额格式快照测试'],
          confidence: 'high',
        }
      : undefined

  return {
    id: 'R-' + scenario.id + '-' + Date.now().toString(36).toUpperCase(),
    project: scenario.project,
    version,
    environment: scenario.environment,
    executor: smokeStep ? 'playwright-smoke+simulate' : 'mock-executor',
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

// ---------------------------------------------------------------------------
// HTTP 服务
// ---------------------------------------------------------------------------
function send(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = ''
    req.on('data', (c) => {
      data += c
      if (data.length > 1_000_000) req.destroy()
    })
    req.on('end', () => {
      if (!data) return resolve({})
      try {
        resolve(JSON.parse(data))
      } catch {
        resolve({})
      }
    })
    req.on('error', () => resolve({}))
  })
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    })
    return res.end()
  }

  const url = (req.url || '/').split('?')[0]
  const method = (req.method || 'GET').toUpperCase()
  const parts = url.split('/').filter(Boolean)
  // 注意：本服务直接监听根路径，请求是 /api/projects 这种完整形式，
  // 不像 Vite 中间件那样会把挂载前缀 /api 剥掉，所以这里手动去掉 'api' 前缀。
  const seg = parts[0] === 'api' ? parts.slice(1) : parts

  try {
    if (seg[0] === 'projects') {
      if (seg.length === 1) return send(res, 200, projects)
      const p = projects.find((x) => x.id === seg[1])
      return p ? send(res, 200, p) : send(res, 404, { error: 'project not found' })
    }

    if (seg[0] === 'scenarios') {
      if (seg.length === 1) return send(res, 200, scenarios)
      const s = scenarios.find((x) => x.id === seg[1])
      if (!s) return send(res, 404, { error: 'scenario not found' })
      if (seg[2] === 'runs' && method === 'POST') {
        const body = await readBody(req)
        const project = projects.find((x) => x.id === s.project)
        const smokeStep = await maybeRealSmoke(s, project)
        const created = simulateReport(s, project, body, smokeStep)
        createdReports.unshift(created)
        console.log(`[executor] run ${s.id} -> ${created.id} (${created.failure ? 'FAILED' : 'PASSED'})`)
        return send(res, 200, {
          run_id: `run-${Date.now()}`,
          status: 'completed',
          scenario_id: s.id,
          report_id: created.id,
        })
      }
      return send(res, 200, s)
    }

    if (seg[0] === 'probes') {
      if (seg.length === 1) return send(res, 200, probes)
      const pr = probes.find((x) => x.id === seg[1])
      return pr ? send(res, 200, pr) : send(res, 404, { error: 'probe not found' })
    }

    if (seg[0] === 'reports') {
      if (seg.length === 1) return send(res, 200, createdReports)
      const r = createdReports.find((x) => x.id === seg[1])
      return r ? send(res, 200, r) : send(res, 404, { error: 'report not found' })
    }

    return send(res, 404, { error: 'unknown api path' })
  } catch (e) {
    return send(res, 500, { error: String(e && e.message ? e.message : e) })
  }
})

server.listen(PORT, () => {
  console.log(`[executor] 真实执行器后端桩已启动: http://localhost:${PORT}/api`)
  console.log(`[executor] 前端接入: set VITE_API_BASE_URL=http://localhost:${PORT} && npm run dev`)
  console.log(`[executor] 可选真实烟测: PLAYWRIGHT=1 TARGET_URL=https://... node executor/server.mjs`)
})
