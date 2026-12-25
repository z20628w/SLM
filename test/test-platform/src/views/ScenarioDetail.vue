<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { usePlatform } from '@/stores/platform'
import { api } from '@/api/platform'
import { slmSession, getLoadedModel } from '@/slm/session'
import { generatePlan, parsePlan } from '@/slm/engine'
import type { Scenario, ProjectConfig } from '@/types'

const route = useRoute()
const router = useRouter()
const p = usePlatform()
p.ensure()
const s = p.scenarios.find((x) => x.id === route.params.id) as Scenario | undefined
const project = s ? (p.projects.find((pr) => pr.id === s.project) as ProjectConfig | undefined) : undefined

// 演示"触发执行器执行场景"这一 API 表面（文档第 3.2 执行层）
const running = ref(false)
const runMsg = ref('')

// 浏览器内 SLM 编排计划预览
const planRaw = ref('')
const planJson = ref<any>(null)
const planning = ref(false)

async function generatePlanPreview() {
  const m = getLoadedModel()
  if (!m || !s) {
    runMsg.value = '请先在「SLM 编排」页加载模型。'
    return
  }
  planning.value = true
  planRaw.value = ''
  planJson.value = null
  runMsg.value = 'SLM 编排中…'
  try {
    const res = await generatePlan(m, s, project, {
      maxNewTokens: 2048,
      onToken: (t) => {
        planRaw.value += t
      },
    })
    const parsed = parsePlan(planRaw.value)
    planJson.value = parsed.ok ? parsed.data : null
    runMsg.value = parsed.ok ? '已生成 SLM 编排计划（下方预览）。' : '计划已生成（非标准 JSON，见下方原文）。'
    if (res.truncated) {
      runMsg.value += `（输出在 ${res.generated} token 处截断，可能不完整）`
    }
  } catch (e) {
    runMsg.value = '生成失败：' + (e instanceof Error ? e.message : String(e))
  } finally {
    planning.value = false
  }
}

async function runScenario() {
  if (!s) return
  running.value = true
  runMsg.value = ''
  try {
    // 若已加载浏览器内 SLM，先用它编排计划，再随 run 请求提交执行器（文档第 3.1 编排 → 3.2 执行）
    let planBody: Record<string, unknown> = {}
    const m = getLoadedModel()
    if (m) {
      runMsg.value = 'SLM 编排中…'
      const res = await generatePlan(m, s, project, { maxNewTokens: 2048 })
      const parsed = parsePlan(res.text)
      if (parsed.ok) planBody = { plan: parsed.data }
      runMsg.value = '已生成 SLM 计划，触发执行器…'
    }
    const handle = await api.triggerRun(s.id, planBody)
    await p.refresh()
    runMsg.value = `已触发执行：${handle.run_id}（状态 ${handle.status}）`
    if (handle.report_id) {
      router.push('/reports/' + handle.report_id)
    }
  } catch (e) {
    runMsg.value = '触发失败：' + (e instanceof Error ? e.message : String(e))
  } finally {
    running.value = false
  }
}
</script>

<template>
  <div v-if="p.loading" class="card">加载中…</div>
  <div v-else-if="s">
    <router-link to="/scenarios">← 返回场景列表</router-link>
    <div class="card">
      <div class="row-between">
        <h3>{{ s.name }} <span class="tag">{{ s.id }}</span></h3>
        <button class="btn" :disabled="running || planning || !slmSession.loaded" @click="generatePlanPreview">
          {{ planning ? '编排中…' : '🧠 SLM 生成计划' }}
        </button>
        <button class="btn primary" :disabled="running" @click="runScenario">
          {{ running ? '执行中…' : '▶ 运行此场景' }}
        </button>
      </div>
      <p v-if="runMsg" class="run-msg">{{ runMsg }}</p>
      <p style="color: var(--muted)">项目 {{ s.project }} · {{ s.environment }} · 业务对象 {{ s.business_object }}</p>
      <strong>前置条件</strong>
      <ul><li v-for="c in s.preconditions" :key="c">{{ c }}</li></ul>
      <strong>测试数据</strong>
      <pre>{{ JSON.stringify(s.data, null, 2) }}</pre>
    </div>
    <div class="card" v-if="planJson || planRaw">
      <h3>SLM 编排计划预览</h3>
      <p v-if="planJson"><b>目标：</b>{{ planJson.summary }}</p>
      <template v-if="planJson && planJson.steps && planJson.steps.length">
        <h4 style="margin: 14px 0 6px; font-size: 13.5px">步骤</h4>
        <ol>
          <li v-for="(st, i) in planJson.steps" :key="i">
            <span class="tag">{{ st.side }}</span> {{ st.action }}
          </li>
        </ol>
      </template>
      <pre v-if="!planJson && planRaw" style="max-height: 360px; overflow: auto; white-space: pre-wrap; background: #f7f9fc; border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; font-size: 12.5px">{{ planRaw }}</pre>
    </div>
    <div class="card">
      <h3>步骤（{{ s.steps.length }}）</h3>
      <ol class="timeline">
        <li v-for="st in s.steps" :key="st.id">
          <span class="step-idx">{{ st.side }}</span> {{ st.action }}
        </li>
      </ol>
    </div>
    <div class="card">
      <h3>断言（{{ s.asserts.length }}）</h3>
      <table>
        <thead><tr><th>类型</th><th>引用</th></tr></thead>
        <tbody>
          <tr v-for="a in s.asserts" :key="a.ref">
            <td><span class="tag">{{ a.kind }}</span></td>
            <td><code>{{ a.ref }}</code></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="card">
      <h3>证据采集</h3>
      <span v-for="e in s.evidence" :key="e" class="tag">{{ e }}</span>
    </div>
  </div>
  <div v-else class="card">未找到场景 {{ route.params.id }}</div>
</template>
