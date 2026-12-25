<script setup lang="ts">
import { computed } from 'vue'
import { usePlatform } from '@/stores/platform'
import EvidenceBadge from '@/components/EvidenceBadge.vue'
import TrendChart from '@/components/TrendChart.vue'

const p = usePlatform()

// 按日聚合：执行总数 / 失败数 / 通过率（供失败趋势图使用）
const trend = computed(() => {
  const map = new Map<string, { total: number; failed: number }>()
  for (const r of p.reports) {
    const d = r.time.slice(0, 10)
    const e = map.get(d) ?? { total: 0, failed: 0 }
    e.total++
    if (r.failure) e.failed++
    map.set(d, e)
  }
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([date, v]) => ({
      date,
      total: v.total,
      failed: v.failed,
      passRate: v.total ? Math.round(((v.total - v.failed) / v.total) * 100) : 0,
    }))
})
</script>

<template>
  <div class="grid grid-5">
    <div class="stat"><div class="num">{{ p.total }}</div><div class="lbl">用例总数</div></div>
    <div class="stat"><div class="num" style="color: var(--ok)">{{ p.passRate }}%</div><div class="lbl">通过率</div></div>
    <div class="stat"><div class="num" style="color: var(--fail)">{{ p.failed }}</div><div class="lbl">失败用例</div></div>
    <div class="stat"><div class="num">{{ p.blocking }}</div><div class="lbl">阻塞发布</div></div>
    <div class="stat"><div class="num" style="color: var(--warn)">{{ p.humanReview }}</div><div class="lbl">需人工复核</div></div>
  </div>

  <div class="card">
    <div class="row-between">
      <h3>失败趋势（按日）</h3>
      <span style="color: var(--muted); font-size: 12px">共 {{ trend.length }} 天 · {{ p.total }} 次执行</span>
    </div>
    <TrendChart :data="trend" />
  </div>

  <div class="grid grid-2">
    <div class="card">
      <h3>证据级别分布</h3>
      <div class="kv">
        <dt><EvidenceBadge level="L1" /> 确定性</dt><dd>{{ p.levelDist.L1 }}</dd>
        <dt><EvidenceBadge level="L2" /> 证据型</dt><dd>{{ p.levelDist.L2 }}</dd>
        <dt><EvidenceBadge level="L3" /> 推测型</dt><dd>{{ p.levelDist.L3 }}</dd>
      </div>
      <p style="color: var(--muted); font-size: 12px; margin: 10px 0 0">
        发布门禁只能依赖 L1/L2（文档第 8、18 节）。
      </p>
    </div>
    <div class="card">
      <h3>各项目用例数</h3>
      <div class="kv">
        <template v-for="(n, proj) in p.reportsByProject" :key="proj">
          <dt>{{ proj }}</dt>
          <dd>{{ n }}</dd>
        </template>
      </div>
    </div>
  </div>

  <div class="card">
    <h3>最近报告</h3>
    <table>
      <thead>
        <tr><th>用例</th><th>项目</th><th>版本</th><th>结果</th><th>证据级别</th><th>阻塞</th></tr>
      </thead>
      <tbody>
        <tr v-for="r in p.reports" :key="r.id" class="row-link" @click="$router.push('/reports/' + r.id)">
          <td>{{ r.id }}</td>
          <td>{{ r.project }}</td>
          <td>{{ r.version }}</td>
          <td><span class="badge" :class="r.failure ? 'fail' : 'ok'">{{ r.failure ? '失败' : '通过' }}</span></td>
          <td><EvidenceBadge :level="r.evidence_level" /></td>
          <td>{{ r.blocking ? '是' : '否' }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
