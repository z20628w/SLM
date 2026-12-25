import assert from 'node:assert/strict'
import test from 'node:test'
import { currencyView, formatMoney, fromDisplay, toDisplay } from '../src/api/routerMoney.ts'

test('人民币和美元显示、输入换算共享同一基准，零值和微额费用可见', () => {
  const yuan = currencyView('CNY', 7.3)
  const usd = currencyView('USD', 7.3)
  assert.equal(toDisplay(36.5, usd), 5)
  assert.equal(fromDisplay(0.1, usd), 0.73)
  assert.equal(fromDisplay(1.2345678912345, yuan), 1.2345678912345)
  assert.equal(formatMoney('0', usd, true), '$0.000000')
  assert.equal(formatMoney('0.073', usd, true), '$0.010000')
  assert.equal(formatMoney(0.00000073, usd, true), '$0.0000001')
  assert.equal(formatMoney(9.125, usd), '$1.25')
  assert.equal(formatMoney('', usd), '待填写')
})

test('缺少可信汇率时价格保留人民币标记', () => {
  for (const invalid of [undefined, NaN, Infinity, 0, -7, '7.3']) {
    const view = currencyView('USD', invalid)
    assert.equal(view.currency, 'CNY')
    assert.equal(formatMoney(7.3, view), '¥7.3')
  }
})
