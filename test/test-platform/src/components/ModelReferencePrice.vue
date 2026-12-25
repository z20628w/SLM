<script setup lang="ts">
import { computed } from 'vue'
import { resolveReferencePrice, type ReferencePrice } from '@/api/babelArkPricing'
import { formatMoney, type DisplayMoney } from '@/api/routerMoney'

const props = defineProps<{ modelId: string; prices: Record<string, ReferencePrice>; view: DisplayMoney }>()
const reference = computed(() => resolveReferencePrice(props.prices, props.modelId))
const price = computed(() => reference.value.price)
const money = (amount: number) => formatMoney(amount, props.view)
</script>

<template>
  <div class="reference">
    <span v-if="reference.sourceId !== modelId">参考报价来源 <a :href="'https://api.babelark.ai/models/' + encodeURIComponent(reference.sourceId)"
      target="_blank" rel="noopener noreferrer">{{ reference.sourceId }}</a></span>
    <template v-if="price?.kind === 'token'">
      <span>默认组参考价（{{ view.currency === 'USD' ? '美元' : '元' }} / 百万 token）</span>
      <span>输入 {{ money(price.input) }}</span>
      <span>输出 {{ money(price.output) }}</span>
      <span v-if="price.cache !== undefined">缓存读取 {{ money(price.cache) }}</span>
    </template>
    <span v-else-if="price?.kind === 'per_call'">默认组参考价 {{ money(price.amount) }} / 次（按次计价）</span>
    <span v-else-if="price">默认组缺少可直接换算的报价，请查阅站方计费说明。</span>
    <span v-else>公开目录未列出 {{ reference.sourceId }} 的报价，可按账号实际报价手动填写。</span>
  </div>
</template>

<style scoped>
.reference { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 7px 0; font-size: 12px; }
</style>
