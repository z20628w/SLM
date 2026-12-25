<script setup lang="ts">
import type { StepRecord } from '@/types'
defineProps<{ steps: StepRecord[] }>()
</script>

<template>
  <ul class="timeline">
    <li v-for="s in steps" :key="s.index">
      <span class="step-idx">#{{ s.index }}</span> {{ s.action }}
      <div class="meta">
        <span v-if="s.url">URL: {{ s.url }}</span>
        <span v-if="s.dom_selector"> · 选择器 {{ s.dom_selector }}</span>
        <span v-if="s.dom_text"> · DOM「{{ s.dom_text }}」</span>
        <span v-if="s.network"> · {{ s.network.method }} {{ s.network.url }} → {{ s.network.status }} ({{ s.network.duration_ms }}ms)</span>
        <span v-if="s.screenshot"> · 截图 {{ s.screenshot }}</span>
        <span v-if="s.console_errors && s.console_errors.length"> · ⚠ console {{ s.console_errors.length }} 条</span>
      </div>
    </li>
  </ul>
</template>
