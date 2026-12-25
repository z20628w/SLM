interface UsageRequest { baseUrl: string; key: string; modelIds: string[] }
interface BabelArkUsage { startDate: string; endDate: string; spentUsd: Record<string, number> }

export async function readBabelArkUsage(query: UsageRequest, signal: AbortSignal): Promise<BabelArkUsage> {
  const response = await fetch('/api/task-router/babelark-usage', {
    method: 'POST', credentials: 'omit', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok) {
    const message = typeof result?.error === 'string' ? result.error : `查询返回 HTTP ${response.status}`
    throw new Error(query.key ? message.replaceAll(query.key, '••••') : message)
  }
  const date = /^\d{4}-\d{2}-\d{2}$/
  if (!date.test(result?.startDate) || !date.test(result?.endDate) || !result.spentUsd ||
      typeof result.spentUsd !== 'object' || Array.isArray(result.spentUsd)) throw new Error('用量数据格式异常，请重试。')
  const spentUsd: Record<string, number> = Object.create(null)
  for (const id of query.modelIds) {
    if (!Object.prototype.hasOwnProperty.call(result.spentUsd, id)) continue
    const usd = result.spentUsd[id]
    if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) throw new Error('模型用量金额无效，请重试。')
    spentUsd[id] = usd
  }
  return { startDate: result.startDate, endDate: result.endDate, spentUsd }
}
