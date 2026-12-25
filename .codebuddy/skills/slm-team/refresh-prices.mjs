import { readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { loadBabelArkPricing } from '../../../test/test-platform/babelArkPricing.ts'
import { resolveReferencePrice } from '../../../test/test-platform/src/api/babelArkPricing.ts'

const catalog = JSON.parse(await readFile(new URL('../../../test/python/router_demo/models.example.json', import.meta.url), 'utf8'))
const { prices } = await loadBabelArkPricing(AbortSignal.timeout(20000))
const quotes = {}
for (const { id } of catalog) {
  const { sourceId, price } = resolveReferencePrice(prices, id)
  quotes[id] = { sourceId, ...price }
}
const target = new URL('prices.json', import.meta.url)
const temporary = new URL(`prices-${randomUUID()}.tmp`, import.meta.url)
await writeFile(temporary, JSON.stringify({ date: new Date().toISOString(), quotes }, null, 2) + '\n')
await rename(temporary, target)
console.log('已更新七个候选模型的默认组人民币参考价。')
