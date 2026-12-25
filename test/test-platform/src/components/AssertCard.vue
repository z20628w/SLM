<script setup lang="ts">
import type { Assertion } from '@/types'
defineProps<{ a: Assertion }>()
</script>

<template>
  <div class="card">
    <div style="display: flex; justify-content: space-between; align-items: center">
      <strong>{{ a.id }} · {{ a.name }}</strong>
      <span class="badge" :class="a.result === 'pass' ? 'ok' : 'fail'">{{ a.result === 'pass' ? '通过' : '失败' }}</span>
    </div>
    <p style="margin: 8px 0; color: var(--muted)"><code>{{ a.rule }}</code></p>
    <div v-if="a.sources.length">
      <div v-for="s in a.sources" :key="s.source_type" class="kv" style="margin-bottom: 6px">
        <dt>{{ s.source_type }}<span v-if="s.path"> · {{ s.path }}</span></dt>
        <dd><code>{{ s.value }}</code></dd>
      </div>
    </div>
    <div style="margin-top: 8px">
      <span class="badge" :class="a.confidence === 'deterministic' ? 'det' : 'model'">
        {{ a.confidence === 'deterministic' ? '确定性' : '模型辅助' }}
      </span>
      <span v-if="a.human_review_required" class="badge warn" style="margin-left: 6px">需人工复核</span>
    </div>
  </div>
</template>
