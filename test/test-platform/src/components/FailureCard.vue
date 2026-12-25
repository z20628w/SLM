<script setup lang="ts">
import type { FailureReport } from '@/types'
defineProps<{ f: FailureReport }>()
</script>

<template>
  <div class="fail-card">
    <h4>{{ f.failure_type }} · 严重度 {{ f.severity }} · 置信度 {{ f.confidence }}</h4>
    <div class="kv" style="margin-bottom: 10px">
      <dt>证据</dt>
      <dd>
        <code v-for="(v, k) in f.evidence" :key="String(k)">{{ k }} = {{ v }}；</code>
      </dd>
    </div>
    <div style="margin-bottom: 8px">
      <strong>分类：</strong>
      <span v-for="c in f.classification" :key="c.rule" class="badge" :class="c.result === 'pass' ? 'ok' : 'fail'" style="margin-right: 6px">{{ c.rule }} → {{ c.result }}</span>
    </div>
    <div style="margin-bottom: 8px">
      <strong>疑似层：</strong>
      <span v-for="l in f.suspected_layer" :key="l" class="chip sus">{{ l }}</span>
      <strong style="margin-left: 10px">排除：</strong>
      <span v-for="l in f.not_suspected" :key="l" class="chip not">{{ l }}</span>
    </div>
    <div>
      <strong>建议：</strong>
      <ul style="margin: 4px 0 0">
        <li v-for="s in f.suggested_next_steps" :key="s">{{ s }}</li>
      </ul>
    </div>
  </div>
</template>
