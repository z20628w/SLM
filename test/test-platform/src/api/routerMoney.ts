export type Currency = 'CNY' | 'USD'
export interface DisplayMoney { currency: Currency; exchangeRate: number }
export interface ExchangeQuote { rate: number; checkedAt: number }

export function validRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function currencyView(preferred: Currency, rate?: number): DisplayMoney {
  return preferred === 'USD' && validRate(rate)
    ? { currency: 'USD', exchangeRate: rate }
    : { currency: 'CNY', exchangeRate: 1 }
}

/** 金额以人民币存储，只有用户在美元输入框主动修改数值时才反向换算。 */
export function fromDisplay(value: number, view: DisplayMoney) {
  return view.currency === 'USD' ? Number((value * view.exchangeRate).toPrecision(15)) : value
}

export function toDisplay(cny: number, view: DisplayMoney) {
  return view.currency === 'USD' ? Number((cny / view.exchangeRate).toPrecision(15)) : cny
}

const decimal = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 12 })
function formatAmount(value: number, currency: Currency, fixed: boolean) {
  if (!Number.isFinite(value)) return '待填写'
  const symbol = currency === 'USD' ? '$' : '¥'
  // 微额费用换算后可能不足百万分之一美元，仍保留其有效数字。
  if (fixed && (value === 0 || Math.abs(value) >= 0.000001)) return symbol + value.toFixed(6)
  return symbol + decimal.format(value)
}

export function formatMoney(cny: number | string, view: DisplayMoney, fixed = false) {
  return cny === '' ? '待填写' : formatAmount(toDisplay(Number(cny), view), view.currency, fixed)
}

/** 已用金额的原始单位为美元，人民币显示必须有站方汇率。 */
export function formatUsdUsage(usd: number, currency: Currency, rate?: number) {
  if (currency === 'CNY' && validRate(rate)) return formatAmount(usd * rate, 'CNY', false)
  return formatAmount(usd, 'USD', false)
}
