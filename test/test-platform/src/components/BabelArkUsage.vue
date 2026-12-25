<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { readBabelArkUsage } from '@/api/babelArkUsage'
import { formatUsdUsage, validRate, type Currency } from '@/api/routerMoney'

const props = defineProps<{
  baseUrl: string; accessKey: string; hasKey: boolean; modelIds: string[]; currency: Currency; rate?: number
}>()
const emit = defineEmits<{ confirmKey: [] }>()
const ids = computed(() => [...new Set(props.modelIds.map(id => id.trim()).filter(Boolean))])
const usage = ref<Awaited<ReturnType<typeof readBabelArkUsage>>>()
const loading = ref(false)
const error = ref('')
let controller: AbortController | undefined
let timer: number | undefined
function clear() {
  window.clearTimeout(timer)
  controller?.abort()
  controller = undefined
  usage.value = undefined
  loading.value = false
  error.value = ''
}
async function refresh() {
  if (loading.value || !ids.value.length) return
  if (!props.accessKey) { emit('confirmKey'); return }
  window.clearTimeout(timer)
  const request = new AbortController()
  controller = request
  loading.value = true
  error.value = ''
  try {
    const result = await readBabelArkUsage({ baseUrl: props.baseUrl, key: props.accessKey, modelIds: ids.value }, request.signal)
    if (!request.signal.aborted) usage.value = result
  } catch (e) {
    if (!request.signal.aborted) {
      usage.value = undefined
      error.value = (e as Error).message
    }
  } finally {
    if (controller === request) { controller = undefined; loading.value = false }
  }
}
watch([() => props.baseUrl, () => props.accessKey, () => JSON.stringify(ids.value)], ([url, key], old) => {
  clear()
  if (!key || !ids.value.length) return
  if (old?.[0] === url && old[1] === key) timer = window.setTimeout(refresh, 600)
  else void refresh()
}, { immediate: true })
onBeforeUnmount(clear)
</script>

<template>
  <section class="usage" aria-label="BabelArk 本月用量与额度">
    <div class="quota-line"><strong>模型月额度</strong><span>站方未公开</span>
      <a href="https://api.babelark.ai/console/token" target="_blank" rel="noopener noreferrer">令牌管理 ↗</a>
    </div>
    <details>
      <summary>当前密钥本月已用金额<span v-if="usage">{{ usage.startDate }} 至 {{ usage.endDate }}</span></summary>
      <p v-if="!hasKey">填写 BabelArk API 密钥后可按模型查看。</p>
      <p v-else-if="!ids.length">请在模型目录中填入完整模型 ID。</p>
      <template v-else>
        <div class="usage-actions">
          <span aria-live="polite">{{ loading ? '正在读取本月用量…' : error || (!accessKey ? '输完密钥后离开输入框即可查询。' : '') }}</span>
          <button type="button" :disabled="loading" @click="refresh">{{ error ? '重试用量查询' : '刷新本月用量' }}</button>
        </div>
        <template v-if="usage">
          <p v-if="currency === 'CNY' && !validRate(rate)">暂无站方汇率，已用金额按接口返回的美元显示。</p>
          <table><thead><tr><th scope="col">模型 ID</th><th scope="col">本月已用（{{ currency === 'USD' || !validRate(rate) ? '美元' : '人民币元' }}）</th></tr></thead>
            <tbody><tr v-for="id in ids" :key="id"><th scope="row">{{ id }}</th>
              <td>{{ usage.spentUsd[id] === undefined ? '本期未返回记录' : formatUsdUsage(usage.spentUsd[id], currency, rate) }}</td>
            </tr></tbody>
          </table>
        </template>
      </template>
    </details>
  </section>
</template>

<style scoped>
.usage { border: 1px solid #dce3db; border-radius: 8px; margin-top: 14px; padding: 10px 12px; font-size: 12px; color: #435d50; }
.quota-line, .usage-actions { display: flex; align-items: baseline; flex-wrap: wrap; gap: 5px 10px; }
a, button { color: #24634f; }
a { margin-left: auto; }
details { margin-top: 7px; }
summary, button { cursor: pointer; }
summary span { margin-left: 8px; color: #607468; font-size: 11px; }
.usage-actions { justify-content: space-between; margin: 6px 0; }
p { margin: 6px 0; }
button { font: inherit; border: 0; padding: 2px 0; background: transparent; text-decoration: underline; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 4px 0; text-align: left; border-bottom: 1px solid #e6ebe5; overflow-wrap: anywhere; }
tbody th { font-weight: normal; }
td, th:last-child { text-align: right; }
</style>
