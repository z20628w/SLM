import type { Scenario, Probe } from '@/types'

// 文档第 5/6 节示例：场景与探针都是配置/半生成式，不写死函数
export const scenarios: Scenario[] = [
  {
    id: 'order_cross_check',
    name: 'C端下单后B端订单一致性',
    project: 'mall-A',
    environment: 'test',
    business_object: 'order',
    preconditions: [
      'C端测试账号可登录',
      'B端测试账号可登录',
      '测试商品库存充足',
      '测试优惠券有效',
    ],
    data: {
      user: 'c_user_001',
      sku: 'sku_1001',
      quantity: 1,
      coupon: 'coupon_001',
      expected_amount: 99.9,
    },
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
      { kind: 'consistency', ref: 'c_side_amount_consistent' },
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

// 防抖/节流/重复提交探针（文档第 6 节）
export const probes: Probe[] = [
  {
    id: 'pay_button_debounce',
    name: '支付按钮防抖',
    target: { side: 'c_side', page: 'order_submit', element: 'pay_button' },
    action: { click_count: 10, interval_ms: 100 },
    collect: [
      'button_disabled_after_first_click',
      'loading_shown',
      'create_order_requests',
      'payment_requests',
      'orders_created',
      'duplicate_orders',
    ],
    asserts: [
      'orders_created == 1',
      'duplicate_orders == 0',
      'create_order_requests <= 1',
      'payment_requests <= 1',
      'button_disabled_after_first_click == true',
    ],
    // mock：健康实现 —— 连点 10 次只产生 1 单
    result: { click_count: 10, create_requests: 1, payment_requests: 1, orders_created: 1, duplicate: false },
  },
  {
    id: 'b_side_refund_button_debounce',
    name: 'B端退款按钮防抖',
    target: { side: 'b_side', page: 'order_detail', element: 'refund_button' },
    action: { click_count: 5 },
    collect: ['refund_request_count'],
    asserts: ['refund_request_count == 1'],
    // mock：存在重复提交 bug（平台自检应抓到）
    result: { click_count: 5, create_requests: 3, payment_requests: 0, orders_created: 3, duplicate: true },
  },
]

export function getScenario(id: string): Scenario | undefined {
  return scenarios.find((s) => s.id === id)
}
export function getProbe(id: string): Probe | undefined {
  return probes.find((p) => p.id === id)
}
