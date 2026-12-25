// SLM 跨端自动化测试平台 —— 前端控制台 MVP 的类型定义
// 对应需求文档第 4（接入配置）、5/6（场景/探针）、7（证据链）、8（证据级别）、10（平台抽象）、12（失败归因）节

/** 证据级别：L1 确定性通过 / L2 证据型通过（含模型辅助）/ L3 推测型（仅风险提示） */
export type EvidenceLevel = 'L1' | 'L2' | 'L3'

/** 平台抽象对象（文档第 10 节） */
export interface Account {
  role: string
  account: string
}

export interface BusinessObject {
  name: string
  c_side: string
  b_side: string
  fields: string[]
  state_machine: string[]
  amount_rules?: {
    precision: number
    currency: string
    ui_format: string
  }
}

export interface ProjectConfig {
  id: string
  name: string
  environments: string[]
  c_side: { type: string; api_base?: string; test_account?: string }
  b_side: { type: string; url?: string; test_accounts?: Record<string, string> }
  business_objects: BusinessObject[]
}

/** 场景配置（文档第 5/6 节） */
export interface ScenarioStep {
  id: string
  side: string
  action: string
}

export type AssertKind = 'data' | 'ui' | 'interaction' | 'permission' | 'consistency'

export interface ScenarioAssertRef {
  kind: AssertKind
  ref: string
}

export interface Scenario {
  id: string
  name: string
  project: string
  environment: string
  business_object: string
  preconditions: string[]
  data: Record<string, unknown>
  steps: ScenarioStep[]
  asserts: ScenarioAssertRef[]
  evidence: string[]
}

/** 探针配置（文档第 6 节：防抖/节流/重复提交） */
export interface Probe {
  id: string
  name: string
  target: { side: string; page: string; element: string }
  action: { click_count: number; interval_ms?: number }
  collect: string[]
  asserts: string[]
  /** 实测计数（mock） */
  result: {
    click_count: number
    create_requests: number
    payment_requests: number
    orders_created: number
    duplicate: boolean
  }
}

/** 断言（文档第 7 节） */
export type AssertResult = 'pass' | 'fail'

export interface AssertionSource {
  source_type: string
  path?: string
  value: string | number
}

export interface Assertion {
  id: string
  name: string
  rule: string
  sources: AssertionSource[]
  result: AssertResult
  evidence?: string[]
  confidence: 'deterministic' | 'model_assisted'
  model_input?: string[]
  model_output?: { result: string; explanation: string }
  human_review_required?: boolean
}

/** 步骤证据（文档第 7 节：每条用例报告必须包含的字段） */
export interface StepRecord {
  index: number
  action: string
  url?: string
  dom_selector?: string
  dom_text?: string
  network?: { method: string; url: string; status: number; duration_ms: number }
  screenshot?: string
  console_errors?: string[]
}

/** 失败归因（文档第 12 节） */
export interface FailureClassification {
  rule: string
  result: AssertResult
}

export interface FailureReport {
  case_id: string
  failure_type: string
  severity: 'low' | 'medium' | 'high'
  evidence: Record<string, string | number>
  classification: FailureClassification[]
  suspected_layer: string[]
  not_suspected: string[]
  suggested_next_steps: string[]
  confidence: 'high' | 'medium' | 'low'
}

/** 报告（文档第 7 节） */
export interface ReportCase {
  id: string
  project: string
  version: string
  environment: string
  executor: string
  time: string
  scenario: string
  steps: StepRecord[]
  assertions: Assertion[]
  failure?: FailureReport
  evidence_level: EvidenceLevel
  blocking: boolean
  human_review_required: boolean
  /** 本次执行依据的 SLM 编排计划（运行场景时由浏览器内 SLM 生成并随 run 请求提交执行器） */
  plan?: unknown
}
