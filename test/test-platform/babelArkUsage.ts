import { readLimitedJson } from './readLimitedJson.ts'

export const babelArkBase = 'https://api.babelark.ai/v1'
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})
const failure = (status: number, error: string) => ({ status, data: { error } })

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// 仅累加有明确日期、完整模型 ID 与六位美元精度的明细。缺少记录的模型保持缺项。
function addUsage(payload: unknown, start: string, end: string, requested: Set<string>, totals: Map<string, number>) {
  if (!isObject(payload) || payload.success !== true || !isObject(payload.data)
    || payload.data.object !== 'token_usage' || !Array.isArray(payload.data.daily_usage)) return false
  for (const row of payload.data.daily_usage) {
    if (!isObject(row) || typeof row.model_name !== 'string' || !row.model_name.trim()
      || typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || row.date < start || row.date > end
      || typeof row.quota !== 'number' || !Number.isFinite(row.quota) || row.quota < 0
      || Number(row.quota.toFixed(6)) !== row.quota) return false
    if (!requested.has(row.model_name)) continue
    const micros = Math.round(row.quota * 1_000_000)
    const sum = (totals.get(row.model_name) ?? 0) + micros
    if (!Number.isSafeInteger(sum)) return false
    totals.set(row.model_name, sum)
  }
  return true
}

/** 按上海日期查询当前密钥在本月的已用美元。只向固定官方地址传密钥，且不跟随重定向。 */
export async function readBabelArkUsage(body: Buffer, now = new Date()) {
  let input: unknown
  try { input = JSON.parse(body.toString('utf8')) }
  catch { return failure(400, '用量查询需要有效的 JSON') }
  if (!isObject(input) || typeof input.baseUrl !== 'string' || input.baseUrl.trim().replace(/\/+$/, '') !== babelArkBase) {
    return failure(400, '此用量查询仅支持 BabelArk 官方 API 根地址')
  }
  if (typeof input.key !== 'string' || !input.key.trim() || /[\r\n]/.test(input.key)) return failure(400, '请填写有效的 API 密钥')
  if (!Array.isArray(input.modelIds) || !input.modelIds.length
    || !input.modelIds.every(id => typeof id === 'string' && id === id.trim() && id.length > 0)) {
    return failure(400, '请提供要查询的完整模型 ID')
  }
  const requested = new Set<string>(input.modelIds)
  const endDate = dateFormat.format(now)
  const month = endDate.slice(0, 8)
  const startDate = month + '01'
  // 官方文档规定单次查询最多 30 天，两端都计入，31 日另查以免重复。
  const ranges = endDate.endsWith('-31') ? [[startDate, month + '30'], [endDate, endDate]] : [[startDate, endDate]]
  const totals = new Map<string, number>()
  const signal = AbortSignal.timeout(12000)
  try {
    for (const [start, end] of ranges) {
      const url = new URL('/api/usage/token/', babelArkBase)
      url.searchParams.set('startdate', start)
      url.searchParams.set('enddate', end)
      const response = await fetch(url, {
        headers: { Authorization: 'Bearer ' + input.key.trim(), Accept: 'application/json' }, redirect: 'manual', signal,
      })
      if (!response.ok) {
        await response.body?.cancel()
        const status = [401, 403, 429].includes(response.status) ? response.status : 502
        return failure(status, `BabelArk 用量接口返回 HTTP ${response.status}，请核对密钥权限或稍后重试。`)
      }
      if (!addUsage(await readLimitedJson(response), start, end, requested, totals)) {
        return failure(502, 'BabelArk 未返回可核对的每日用量明细')
      }
    }
    const spentUsd = Object.fromEntries(Array.from(totals, ([id, micros]) => [id, micros / 1_000_000]))
    return { status: 200, data: { startDate, endDate, spentUsd } }
  } catch {
    return failure(signal.aborted ? 504 : 502, signal.aborted ? 'BabelArk 用量查询超时' : '未能读取完整的 BabelArk 用量数据')
  }
}
