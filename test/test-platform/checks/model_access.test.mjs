import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import taskRouter from '../taskRouter.ts'
import { readBabelArkUsage } from '../babelArkUsage.ts'

const query = { baseUrl: 'https://api.babelark.ai/v1/', key: 'fixture-key', model: 'gpt-image-2.6' }

async function localCheck(t, upstream) {
  const transport = t.mock.method(globalThis, 'fetch', upstream)
  const server = createServer()
  taskRouter().configureServer({ middlewares: { use: handler => server.on('request', handler) } })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const send = (body = query, extraHeaders = {}, path = '/api/task-router/check-model') => new Promise((resolve, reject) => {
    const method = path === '/api/task-router/babelark-pricing' ? 'GET' : 'POST'
    const req = request({
      hostname: '127.0.0.1', port: server.address().port, path, method,
      headers: { 'content-type': 'application/json', ...extraHeaders },
    }, async res => {
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) })
    })
    req.on('error', reject)
    req.end(method === 'POST' ? JSON.stringify(body) : undefined)
  })
  return { send, transport }
}

test('检查精确 ID 并只返回当前密钥可见的两个预设图片 ID', async t => {
  const { send } = await localCheck(t, async (url, options) => {
    assert.equal(url, 'https://api.babelark.ai/v1/models')
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.headers.Authorization, 'Bearer fixture-key')
    assert.ok(options.signal instanceof AbortSignal)
    return Response.json({ data: [{ id: 'gpt-image-2.6-flare' }, { id: 'a-private-model' }] })
  })
  assert.deepEqual(await send(), { status: 200, body: { listed: false, availableImageModels: ['gpt-image-2.6-flare'] } })
  assert.equal((await send({ ...query, model: 'gpt-image-2.6-flare' })).body.listed, true)
})

test('保留目录拒绝状态并隐藏上游携带的敏感正文', async t => {
  const { send, transport } = await localCheck(t, () => Response.json({ message: 'fixture-key' }, { status: 403 }))
  const { status, body } = await send()
  assert.equal(status, 403)
  assert.match(body.error, /HTTP 403/)
  assert.doesNotMatch(body.error, /fixture-key/)
  assert.equal(transport.mock.callCount(), 1)
})

test('本机同源、指定中转地址及必填字段通过校验后才可查询', async t => {
  const { send, transport } = await localCheck(t, () => { throw new Error('不应联系上游') })
  assert.equal((await send({ ...query, baseUrl: 'https://example.com/v1' })).status, 400)
  assert.equal((await send({ ...query, key: '' })).status, 400)
  assert.equal((await send(query, { origin: 'https://example.com' })).status, 403)
  assert.equal(transport.mock.callCount(), 0)
})

const knownPrice = { model_name: 'gpt-image-2.6-flare', quota_type: 0, model_ratio: 2.5,
  completion_ratio: 6, cache_ratio: 0.25, enable_groups: ['default'] }

test('公开价格只取官方两个资源，精确区分报价、按次、缺项和阶梯计费', async t => {
  const { send, transport } = await localCheck(t, (url, options) => {
    assert.equal(new Headers(options.headers).has('Authorization'), false)
    assert.equal(options.redirect, 'error')
    if (url === 'https://api.babelark.ai/api/status') {
      return Response.json({ success: true, data: { usd_exchange_rate: 7.3, quota_per_unit: 500000 } })
    }
    assert.equal(url, 'https://api.babelark.ai/api/pricing')
    return Response.json({ success: true, group_ratio: { default: 1 }, data: [
      knownPrice, { ...knownPrice, model_name: 'call', quota_type: 1, model_price: 2 },
      { ...knownPrice, model_name: 'partial', model_ratio: null },
      { ...knownPrice, model_name: 'tiered', tiered_ratios: [{ threshold: 0, output_ratio: 10 }] },
      { ...knownPrice, model_name: 'group-only', enable_groups: ['vip'] },
      { ...knownPrice, model_name: 'special', billing_mode: 'expression' },
    ] })
  })
  const { status, body } = await send(null, { Authorization: 'Bearer local-only' }, '/api/task-router/babelark-pricing')
  assert.equal(status, 200)
  assert.deepEqual(body, { exchangeRate: 7.3, prices: {
    'gpt-image-2.6-flare': { kind: 'token', input: 36.5, output: 219, cache: 9.125 },
    call: { kind: 'per_call', amount: 14.6 }, partial: { kind: 'unavailable' },
    tiered: { kind: 'unavailable' }, 'group-only': { kind: 'unavailable' }, special: { kind: 'unavailable' },
  } })
  assert.equal(transport.mock.callCount(), 2)
})

test('缺少站方汇率时不发布换算价格，禁止跨来源触发查询', async t => {
  const { send, transport } = await localCheck(t, url => Response.json(url.endsWith('/status')
    ? { success: true, data: { quota_per_unit: 500000 } }
    : { success: true, data: [knownPrice], group_ratio: { default: 1 } }))
  const route = '/api/task-router/babelark-pricing'
  assert.equal((await send(null, { origin: 'https://example.com' }, route)).status, 403)
  assert.equal(transport.mock.callCount(), 0)
  const { status, body } = await send(null, {}, route)
  assert.equal(status, 502)
  assert.match(body.error, /换算数据/)
})

const usagePath = '/api/task-router/babelark-usage'
const usageQuery = { baseUrl: query.baseUrl, key: query.key, modelIds: ['fixture-model', 'fixture-free', 'fixture-missing'] }
const usagePayload = rows => Response.json({
  success: true, data: { object: 'token_usage', name: '私有令牌名称', daily_usage: rows, total_quota: 999 },
})

test('本月已用仅汇总当前密钥所选模型的有效美元明细，忽略未选模型、总计和无记录项', async t => {
  const { send } = await localCheck(t, (url, options) => {
    assert.equal(url.origin + url.pathname, 'https://api.babelark.ai/api/usage/token/')
    assert.equal(options.headers.Authorization, 'Bearer fixture-key')
    assert.equal(options.redirect, 'manual')
    const date = url.searchParams.get('startdate')
    return usagePayload([
      { date, model_name: 'fixture-model', quota: 0.045678 },
      { date, model_name: 'fixture-free', quota: 0 },
      { date, model_name: 'private-model', quota: 8 },
    ])
  })
  const result = await send(usageQuery, {}, usagePath)
  assert.equal(result.status, 200)
  const { startDate, endDate } = result.body
  assert.match(startDate, /^\d{4}-\d\d-01$/)
  assert.ok(endDate.startsWith(startDate.slice(0, 8)))
  assert.deepEqual(result.body, { startDate, endDate, spentUsd: {
    'fixture-model': endDate.endsWith('-31') ? 0.091356 : 0.045678, 'fixture-free': 0,
  } })
})

test('上海日期跨入 31 日分两段查询，任何一段失败均不发布部分累计', async t => {
  const spans = []
  let failFinal = false
  t.mock.method(globalThis, 'fetch', url => {
    const day = url.searchParams.get('startdate')
    const last = url.searchParams.get('enddate')
    spans.push([day, last])
    if (failFinal && last.endsWith('-31')) return new Response('fixture-key 私有模型', { status: 403 })
    return usagePayload([{ date: last, model_name: 'fixture-model', quota: day.endsWith('-01') ? 0.1 : 0.2 }])
  })
  const now = new Date('2026-12-30T16:05:00Z')
  const body = Buffer.from(JSON.stringify(usageQuery))
  const result = await readBabelArkUsage(body, now)
  assert.deepEqual(result, { status: 200, data: { startDate: '2026-12-01', endDate: '2026-12-31', spentUsd: { 'fixture-model': 0.3 } } })
  assert.deepEqual(spans, [['2026-12-01', '2026-12-30'], ['2026-12-31', '2026-12-31']])
  failFinal = true
  const failure = await readBabelArkUsage(body, now)
  assert.equal(failure.status, 403)
  assert.doesNotMatch(JSON.stringify(failure), /spentUsd|fixture-key|私有模型/)
})

test('用量查询拒绝外部来源、其他中转站、空密钥与无模型请求', async t => {
  const { send, transport } = await localCheck(t, () => { throw new Error('不应联系上游') })
  assert.equal((await send(usageQuery, { origin: 'https://site.example' }, usagePath)).status, 403)
  for (const change of [{ baseUrl: 'https://example.com/v1' }, { key: '' }, { key: 'a\r\nb' }, { modelIds: [] }, { modelIds: [1] }]) {
    assert.equal((await send({ ...usageQuery, ...change }, {}, usagePath)).status, 400)
  }
  assert.equal(transport.mock.callCount(), 0)
})

test('空明细保留未知，拒绝不完整、超出范围或无效金额的响应，也不跟随跳转', async t => {
  const date = '2026-12-02'
  const row = { date, model_name: 'fixture-model', quota: 0.5 }
  const options = [
    usagePayload([]), Response.json({ success: true, data: { object: 'token_usage', total_quota: 3 } }),
    usagePayload([{ ...row, quota: null }]), usagePayload([{ ...row, quota: -1 }]),
    usagePayload([{ ...row, date: '2026-12-03' }]), usagePayload([{ ...row, quota: 0.000000001 }]),
    new Response(null, { status: 302, headers: { Location: 'https://outside.example' } }),
    Response.json({ success: false, message: 'fixture-key' }),
  ]
  t.mock.method(globalThis, 'fetch', () => options.shift())
  const body = Buffer.from(JSON.stringify(usageQuery))
  const now = new Date(date + 'T03:00:00Z')
  assert.deepEqual((await readBabelArkUsage(body, now)).data, { startDate: '2026-12-01', endDate: date, spentUsd: {} })
  while (options.length) {
    const result = await readBabelArkUsage(body, now)
    assert.equal(result.status, 502)
    assert.doesNotMatch(JSON.stringify(result.data), /fixture-key|spentUsd|outside\.example/)
  }
})
