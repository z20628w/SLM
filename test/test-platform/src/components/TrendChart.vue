<script setup lang="ts">
// 失败趋势图：内联 SVG，零第三方依赖。
// 左侧柱状为「执行总数」，右侧柱状为「失败数」，绿色折线为「通过率 %」。
import { computed } from 'vue'

interface TrendPoint {
  /** YYYY-MM-DD */
  date: string
  total: number
  failed: number
  /** 通过率百分比 */
  passRate: number
}

const props = defineProps<{ data: TrendPoint[] }>()

const W = 680
const H = 240
const PL = 44
const PR = 16
const PT = 18
const PB = 44

const areaW = W - PL - PR
const areaH = H - PT - PB

const maxTotal = computed(() => Math.max(1, ...props.data.map((d) => d.total)))
const band = computed(() => (props.data.length ? areaW / props.data.length : areaW))
const barW = computed(() => Math.min(26, Math.max(6, band.value * 0.28)))

function xOf(i: number): number {
  return PL + band.value * i + band.value / 2
}
/** 数量 → y（数值越大越靠上） */
function yOfCount(v: number): number {
  return H - PB - (v / maxTotal.value) * areaH
}
/** 通过率（0-100）→ y */
function yOfRate(r: number): number {
  return PT + (1 - r / 100) * areaH
}

const bars = computed(() =>
  props.data.map((d, i) => {
    const cx = xOf(i)
    return {
      key: d.date,
      totalX: cx - barW.value - 2,
      failedX: cx + 2,
      totalY: yOfCount(d.total),
      failedY: yOfCount(d.failed),
      totalH: (d.total / maxTotal.value) * areaH,
      failedH: (d.failed / maxTotal.value) * areaH,
      labelX: cx,
      label: d.date.slice(5),
    }
  }),
)

const ratePoints = computed(() =>
  props.data.map((d, i) => `${xOf(i)},${yOfRate(d.passRate)}`).join(' '),
)

const gridY = computed(() => {
  const ticks = 4
  return Array.from({ length: ticks + 1 }, (_, k) => {
    const v = (maxTotal.value / ticks) * k
    return { y: yOfCount(v), v: Math.round(v * 10) / 10, k }
  })
})
</script>

<template>
  <div v-if="!data.length" class="dim">暂无数据</div>
  <div v-else class="trend">
    <svg :viewBox="`0 0 ${W} ${H}`" width="100%" height="240" role="img" aria-label="失败趋势">
      <!-- 横向网格与刻度 -->
      <g>
        <line
          v-for="g in gridY"
          :key="'grid-' + g.k"
          :x1="PL"
          :x2="W - PR"
          :y1="g.y"
          :y2="g.y"
          stroke="#e3e8ef"
          stroke-width="1"
        />
        <text
          v-for="g in gridY"
          :key="'tick-' + g.k"
          :x="PL - 8"
          :y="g.y + 4"
          text-anchor="end"
          font-size="10"
          fill="#6b7686"
        >
          {{ g.v }}
        </text>
      </g>

      <!-- 分组柱状：总数 / 失败数 -->
      <g>
        <template v-for="b in bars" :key="b.key">
          <rect :x="b.totalX" :y="b.totalY" :width="barW" :height="b.totalH" rx="3" fill="#2f6fed" />
          <rect :x="b.failedX" :y="b.failedY" :width="barW" :height="b.failedH" rx="3" fill="#d6453d" />
        </template>
      </g>

      <!-- 通过率折线 -->
      <polyline
        v-if="data.length > 1"
        :points="ratePoints"
        fill="none"
        stroke="#1f9d57"
        stroke-width="2"
      />

      <!-- x 轴日期标签 -->
      <text
        v-for="b in bars"
        :key="'label-' + b.key"
        :x="b.labelX"
        :y="H - PB + 16"
        text-anchor="middle"
        font-size="10"
        fill="#6b7686"
      >
        {{ b.label }}
      </text>
    </svg>
    <div class="legend">
      <span><i style="background: #2f6fed"></i>执行总数</span>
      <span><i style="background: #d6453d"></i>失败数</span>
      <span><i style="background: #1f9d57"></i>通过率</span>
    </div>
  </div>
</template>

<style scoped>
.trend { width: 100%; }
.legend { display: flex; gap: 16px; margin-top: 8px; font-size: 12px; color: var(--muted); }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 5px; }
.dim { color: var(--muted); }
</style>
