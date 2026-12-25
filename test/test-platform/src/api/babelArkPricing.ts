export type ReferencePrice =
  | { kind: 'token'; input: number; output: number; cache?: number }
  | { kind: 'per_call'; amount: number }
  | { kind: 'unavailable' }

interface PublicPrices {
  exchangeRate: number
  prices: Record<string, ReferencePrice>
}

// 仅这三个调用型号使用用户指定的同名公开价，用量查询仍使用原始 ID。
const referenceIds = new Map([
  ['claude-fable-5-2-dev', 'claude-fable-5-2'],
  ['claude-opus-5-5-dev', 'claude-opus-5-5'],
  ['claude-sonnet-5-5-dev', 'claude-sonnet-5-5'],
])

export function resolveReferencePrice(prices: PublicPrices['prices'], modelId: string) {
  const sourceId = referenceIds.get(modelId) ?? modelId
  const price = Object.prototype.hasOwnProperty.call(prices, sourceId) ? prices[sourceId] : undefined
  return { sourceId, price }
}

/** BabelArk 公开默认组报价由本机服务折算为人民币。 */
export async function readBabelArkPrices(signal: AbortSignal): Promise<PublicPrices> {
  const response = await fetch('/api/task-router/babelark-pricing', { signal, cache: 'no-store', credentials: 'omit' })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error || `公开报价查询返回 HTTP ${response.status}`)
  if (!(typeof body?.exchangeRate === 'number' && body.exchangeRate > 0) ||
      !body.prices || typeof body.prices !== 'object' || Array.isArray(body.prices)) throw new Error('公开报价格式异常，请刷新报价')
  return { exchangeRate: body.exchangeRate, prices: Object.assign(Object.create(null), body.prices) }
}
