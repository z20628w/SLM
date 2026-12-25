import { readLimitedJson } from './readLimitedJson.ts'

const origin = 'https://api.babelark.ai'

type ModelPrice = { kind: 'token'; input: number; output: number; cache?: number }
  | { kind: 'per_call'; amount: number } | { kind: 'unavailable' }
type Row = Record<string, unknown>

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function pricedRow(row: Row, unitCny: number, perMillionCny: number): ModelPrice {
  if (!Array.isArray(row.enable_groups) || !row.enable_groups.includes('default')) return { kind: 'unavailable' }
  if ((row.tiered_ratios != null && !(Array.isArray(row.tiered_ratios) && row.tiered_ratios.length === 0))
    || row.billing_expr || row.billing_expression || row.image_token_per_image
    || (row.billing_mode && row.billing_mode !== 'ratio' && row.billing_mode !== 'per_call')) {
    return { kind: 'unavailable' }
  }
  if (row.quota_type === 1 && finite(row.model_price)) {
    const amount = row.model_price * unitCny
    if (finite(amount)) return { kind: 'per_call', amount }
  }
  if (row.quota_type === 0 && finite(row.model_ratio) && finite(row.completion_ratio)) {
    const input = row.model_ratio * perMillionCny
    const output = input * row.completion_ratio
    if (!finite(input) || !finite(output)) return { kind: 'unavailable' }
    const price: ModelPrice = { kind: 'token', input, output }
    if (row.cache_ratio != null) {
      if (!finite(row.cache_ratio) || !finite(input * row.cache_ratio)) return { kind: 'unavailable' }
      price.cache = input * row.cache_ratio
    }
    return price
  }
  return { kind: 'unavailable' }
}

async function readPublicJson<T>(path: string, signal: AbortSignal) {
  const response = await fetch(origin + path, { redirect: 'error', signal, headers: { Accept: 'application/json' } })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error(`BabelArk 公开数据接口 ${path} 返回 HTTP ${response.status}`)
  }
  try { return await readLimitedJson(response) as T }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('BabelArk 公开数据格式无效')
    throw error
  }
}

export async function loadBabelArkPricing(signal: AbortSignal) {
  const [catalog, status] = await Promise.all([
    readPublicJson<{ success?: unknown; data?: Row[]; group_ratio?: Row }>('/api/pricing', signal),
    readPublicJson<{ success?: unknown; data?: Row }>('/api/status', signal),
  ])
  const exchangeRate = status?.data?.usd_exchange_rate
  const quotaPerUnit = status?.data?.quota_per_unit
  const defaultRatio = catalog?.group_ratio?.default
  if (status?.success !== true || !finite(exchangeRate) || exchangeRate === 0 || !finite(quotaPerUnit) || quotaPerUnit === 0
    || catalog?.success !== true || !Array.isArray(catalog.data) || !catalog.data.length || !finite(defaultRatio)) {
    throw new Error('BabelArk 未提供完整的公开价目表、默认组倍率或换算数据')
  }
  const unitCny = exchangeRate * defaultRatio
  // 站方额度折算为美元后，再把默认组单价统一换成人民币。
  const perMillionCny = 1_000_000 / quotaPerUnit * unitCny
  const prices: Record<string, ModelPrice> = Object.create(null)
  for (const row of catalog.data) {
    if (typeof row?.model_name !== 'string' || !row.model_name) throw new Error('BabelArk 模型价目表缺少模型 ID')
    prices[row.model_name] = prices[row.model_name] ? { kind: 'unavailable' } : pricedRow(row, unitCny, perMillionCny)
  }
  return { exchangeRate, prices }
}
