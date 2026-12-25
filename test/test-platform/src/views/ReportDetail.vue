<script setup lang="ts">
import { ref } from 'vue'
import { useRoute } from 'vue-router'
import { usePlatform } from '@/stores/platform'
import StepTimeline from '@/components/StepTimeline.vue'
import AssertCard from '@/components/AssertCard.vue'
import FailureCard from '@/components/FailureCard.vue'
import EvidenceBadge from '@/components/EvidenceBadge.vue'
import { slmSession, getLoadedModel, loadSlm } from '@/slm/session'
import { attributeFailure, parsePlan, type Attribution } from '@/slm/engine'
import type { ReportCase, Scenario } from '@/types'

const route = useRoute()
const p = usePlatform()
p.ensure()
const r = p.reports.find((x) => x.id === route.params.id) as ReportCase | undefined
const scenario = r ? (p.scenarios.find((s) => s.id === r.scenario) as Scenario | undefined) : undefined

// SLM 增强归因：在确定性证据之上做机理级二次归因（对应需求文档第 3.1 / 12 节）
const attrRaw = ref('')
const attr = ref<Attribution | null>(null)
const attrBusy = ref(false)

async function runAttribution() {
  if (!r || !r.failure) return
  if (!getLoadedModel()) {
    await loadSlm()
  }
  const m = getLoadedModel()
  if (!m) return
  attrBusy.value = true
  attrRaw.value = ''
  attr.value = null
  try {
    const res = await attributeFailure(m, r, scenario, {
      maxNewTokens: 1024,
      onToken: (t) => {
        attrRaw.value += t
      },
    })
    const parsed = parsePlan(attrRaw.value)
    attr.value = parsed.ok ? (parsed.data as Attribution) : null
    if (res.truncated) {
      slmSession.statusKind = 'warn'
      slmSession.statusText = `归因输出在 ${res.generated} token 处被截断，结论可能不完整。`
    }
  } catch (e) {
    slmSession.statusKind = 'err'
    slmSession.statusText = '归因失败：' + (e instanceof Error ? e.message : String(e))
  } finally {
    attrBusy.value = false
  }
}
</script>

<template>
  <div v-if="p.loading" class="card">加载中…</div>
  <div v-else-if="r">
    <router-link to="/reports">← 返回报告列表</router-link>
    <div class="card">
      <h3>
        {{ r.id }}
        <span class="badge" :class="r.failure ? 'fail' : 'ok'">{{ r.failure ? '失败' : '通过' }}</span>
        <EvidenceBadge :level="r.evidence_level" />
      </h3>
      <div class="kv">
        <dt>项目 / 版本</dt><dd>{{ r.project }} · {{ r.version }} · {{ r.environment }}</dd>
        <dt>场景</dt><dd>{{ r.scenario }}</dd>
        <dt>执行器</dt><dd>{{ r.executor }}</dd>
        <dt>时间</dt><dd>{{ r.time }}</dd>
        <dt>阻塞发布</dt><dd>{{ r.blocking ? '是' : '否' }}</dd>
        <dt>人工复核</dt><dd>{{ r.human_review_required ? '是' : '否' }}</dd>
      </div>
    </div>

    <div class="card">
      <h3>可信证据链 · 步骤（{{ r.steps.length }}）</h3>
      <StepTimeline :steps="r.steps" />
    </div>

    <div class="card">
      <h3>断言（{{ r.assertions.length }}）</h3>
      <AssertCard v-for="a in r.assertions" :key="a.id" :a="a" />
    </div>

    <div class="card" v-if="r.failure">
      <h3>失败归因</h3>
      <FailureCard :f="r.failure" />
    </div>

    <div class="card" v-if="r.plan">
      <h3>本次执行依据 · SLM 编排计划</h3>
      <p style="color: var(--muted)">运行场景时由浏览器内 SLM 生成，已随 run 请求提交执行器作为编排依据。</p>
      <pre style="max-height: 360px; overflow: auto; white-space: pre-wrap; background: #f7f9fc; border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; font-size: 12.5px">{{ JSON.stringify(r.plan, null, 2) }}</pre>
    </div>

    <div class="card" v-if="r.failure">
      <div class="row-between">
        <h3>SLM 增强归因</h3>
        <button class="btn primary" :disabled="attrBusy || slmSession.loading" @click="runAttribution">
          {{ slmSession.loading ? '模型加载中…' : getLoadedModel() ? '用 SLM 重新归因' : '加载模型并归因' }}
        </button>
      </div>
      <p v-if="!getLoadedModel() && !slmSession.loading" class="run-msg">
        尚未加载本地模型，点上方按钮会在本页就地加载（WebGPU / q4f16）。执行器的确定性归因见上方卡片。
      </p>
      <div v-if="attr" class="fail-card" style="border-left-color: var(--warn); background: var(--warn-soft)">
        <h4>SLM 二次归因 · 置信度 {{ attr.confidence }}</h4>
        <p><strong>根因：</strong>{{ attr.root_cause }}</p>
        <p><strong>机理：</strong>{{ attr.mechanism }}</p>
        <div style="margin: 6px 0">
          <strong>疑似层：</strong>
          <span v-for="l in attr.suspected_layers" :key="l" class="chip sus">{{ l }}</span>
        </div>
        <div>
          <strong>建议：</strong>
          <ul style="margin: 4px 0 0"><li v-for="s in attr.next_steps" :key="s">{{ s }}</li></ul>
        </div>
      </div>
      <pre v-else-if="attrRaw" style="max-height: 320px; overflow: auto; white-space: pre-wrap; background: #f7f9fc; border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; font-size: 12.5px">{{ attrRaw }}</pre>
      <p
        v-if="(slmSession.statusKind === 'err' || slmSession.statusKind === 'warn') && slmSession.statusText"
        class="run-msg"
        :style="{ color: slmSession.statusKind === 'err' ? 'var(--fail)' : 'var(--warn)' }"
      >
        {{ slmSession.statusText }}
      </p>
    </div>
  </div>
  <div v-else class="card">未找到报告 {{ route.params.id }}</div>
</template>
