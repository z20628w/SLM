<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from 'vue'
import { usePlatform } from '@/stores/platform'
import {
  SLM_MODELS,
  generatePlan,
  continuePlan,
  parsePlan,
} from '@/slm/engine'
import { slmSession, getLoadedModel, loadSlm, unloadSlm } from '@/slm/session'

const p = usePlatform()
p.ensure()

const scenarioId = ref('')
const maxTokens = ref(2048)

const scenarioOptions = computed(() => p.scenarios)
const selectedScenario = computed(() =>
  p.scenarios.find((s) => s.id === scenarioId.value),
)
const selectedProject = computed(() =>
  p.projects.find((pr) => pr.id === selectedScenario.value?.project),
)

const generating = ref(false)
const planRaw = ref('')
const planJson = ref<any>(null)
const truncated = ref(false)
const genCount = ref(0)

async function onLoad() {
  await loadSlm()
}

function finishGen(res: { text: string; truncated: boolean; generated: number }) {
  genCount.value = res.generated
  truncated.value = res.truncated
  const parsed = parsePlan(planRaw.value)
  planJson.value = parsed.ok ? parsed.data : null
  if (res.truncated) {
    slmSession.statusKind = 'warn'
    slmSession.statusText = `输出在 ${res.generated} token 处被截断，可点「继续生成」接着写。`
  } else {
    slmSession.statusKind = 'ok'
    slmSession.statusText = `测试计划已生成（${res.generated} tokens）。`
  }
}

async function onGenerate() {
  const m = getLoadedModel()
  if (!m) {
    slmSession.statusKind = 'warn'
    slmSession.statusText = '请先加载模型。'
    return
  }
  if (!selectedScenario.value) {
    slmSession.statusKind = 'warn'
    slmSession.statusText = '请先选择一个场景。'
    return
  }
  generating.value = true
  planRaw.value = ''
  planJson.value = null
  truncated.value = false
  slmSession.statusKind = 'info'
  slmSession.statusText = '正在生成测试计划…'
  try {
    const res = await generatePlan(m, selectedScenario.value, selectedProject.value, {
      maxNewTokens: maxTokens.value,
      onToken: (t) => {
        planRaw.value += t
      },
    })
    finishGen(res)
  } catch (e) {
    slmSession.statusKind = 'err'
    slmSession.statusText = '生成失败：' + (e instanceof Error ? e.message : String(e))
  } finally {
    generating.value = false
  }
}

async function onContinue() {
  const m = getLoadedModel()
  if (!m || !selectedScenario.value || generating.value) return
  generating.value = true
  slmSession.statusKind = 'info'
  slmSession.statusText = '正在从中断处继续生成…'
  try {
    const res = await continuePlan(
      m,
      selectedScenario.value,
      selectedProject.value,
      planRaw.value,
      {
        maxNewTokens: maxTokens.value,
        onToken: (t) => {
          planRaw.value += t
        },
      },
    )
    finishGen(res)
  } catch (e) {
    slmSession.statusKind = 'err'
    slmSession.statusText = '续写失败：' + (e instanceof Error ? e.message : String(e))
  } finally {
    generating.value = false
  }
}

async function onUnload() {
  await unloadSlm()
}

onBeforeUnmount(() => {
  // 共享会话在整站生命周期内保持加载；此处不主动卸载，避免其他视图正在使用时被释放。
})
</script>

<template>
  <div class="grid grid-2">
    <div class="card">
      <h3>SLM 编排中心</h3>
      <p class="dim">
        浏览器内运行（WebGPU）的本地 ONNX 小模型，按需求文档第 3.1 / 9 节生成结构化测试计划。
        模型来自 <code>E:\SLM\model</code>，由本工程 dev 服务同源暴露，无需另起 8787。
      </p>

      <label class="fld">场景</label>
      <select v-model="scenarioId" :disabled="generating">
        <option value="">— 选择场景 —</option>
        <option v-for="s in scenarioOptions" :key="s.id" :value="s.id">
          {{ s.name }}（{{ s.id }}）
        </option>
      </select>

      <label class="fld">模型</label>
      <select v-model="slmSession.modelId" :disabled="slmSession.loading || slmSession.loaded">
        <option v-for="m in SLM_MODELS" :key="m.id" :value="m.id">{{ m.label }}</option>
      </select>

      <label class="fld">计算设备</label>
      <select v-model="slmSession.device" :disabled="slmSession.loading || slmSession.loaded">
        <option value="webgpu">WebGPU（推荐）</option>
        <option value="wasm">WASM（WebGPU 不可用时的兜底）</option>
      </select>

      <label class="fld">单次最大生成（tokens，截断可续写）</label>
      <select v-model.number="maxTokens" :disabled="generating">
        <option :value="1024">1024</option>
        <option :value="2048">2048（默认）</option>
        <option :value="4096">4096</option>
      </select>

      <div class="row-actions">
        <button class="btn primary" :disabled="slmSession.loading || slmSession.loaded" @click="onLoad">
          {{ slmSession.loading ? '加载中…' : '加载模型' }}
        </button>
        <button class="btn primary" :disabled="generating || !slmSession.loaded" @click="onGenerate">
          {{ generating ? '生成中…' : '▶ 生成测试计划' }}
        </button>
        <button v-if="truncated && !generating" class="btn warn" @click="onContinue">
          ↻ 继续生成
        </button>
        <button class="btn" :disabled="!slmSession.loaded" @click="onUnload">卸载</button>
      </div>

      <div v-if="slmSession.progressPct !== null" class="bar">
        <div class="fill" :style="{ width: slmSession.progressPct + '%' }"></div>
      </div>
      <div v-if="slmSession.progressFile" class="dim small">{{ slmSession.progressFile }}</div>

      <div class="status" :class="slmSession.statusKind">{{ slmSession.statusText }}</div>
    </div>

    <div class="card">
      <h3>测试计划</h3>
      <div v-if="selectedScenario" class="kv" style="margin-bottom: 10px">
        <dt>场景</dt><dd>{{ selectedScenario.name }}（{{ selectedScenario.id }}）</dd>
        <dt>项目</dt><dd>{{ selectedProject?.name || selectedScenario.project }}</dd>
      </div>

      <div v-if="planJson" class="plan">
        <p><b>目标：</b>{{ planJson.summary }}</p>
        <template v-if="planJson.steps?.length">
          <h4>步骤</h4>
          <ol><li v-for="(s, i) in planJson.steps" :key="i"><span class="tag">{{ s.side }}</span> {{ s.action }}</li></ol>
        </template>
        <template v-if="planJson.probes?.length">
          <h4>探针</h4>
          <table>
            <thead><tr><th>ID</th><th>类型</th><th>目标</th><th>操作</th><th>预期</th></tr></thead>
            <tbody>
              <tr v-for="(pb, i) in planJson.probes" :key="i">
                <td><code>{{ pb.id }}</code></td>
                <td>{{ pb.type }}</td>
                <td>{{ pb.target }}</td>
                <td>{{ pb.action }}</td>
                <td>{{ pb.assert }}</td>
              </tr>
            </tbody>
          </table>
        </template>
        <template v-if="planJson.assertions?.length">
          <h4>断言</h4>
          <table>
            <thead><tr><th>类型</th><th>引用</th><th>规则</th><th>证据级别</th></tr></thead>
            <tbody>
              <tr v-for="(a, i) in planJson.assertions" :key="i">
                <td><span class="tag">{{ a.kind }}</span></td>
                <td><code>{{ a.ref }}</code></td>
                <td>{{ a.rule }}</td>
                <td><span class="badge" :class="'L' + a.evidence_level">{{ a.evidence_level }}</span></td>
              </tr>
            </tbody>
          </table>
        </template>
      </div>
      <pre v-else-if="planRaw" class="plan-raw">{{ planRaw }}</pre>
      <p v-else class="dim">选择场景并加载模型后，点「生成测试计划」。</p>
    </div>
  </div>
</template>

<style scoped>
.fld { display: block; margin: 12px 0 4px; color: var(--muted); font-size: 12.5px; }
select { width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: #fff; font-size: 13.5px; }
.row-actions { display: flex; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
.bar { height: 8px; background: var(--bg); border-radius: 999px; overflow: hidden; margin-top: 12px; }
.fill { height: 100%; background: var(--primary); transition: width .2s; }
.status { margin-top: 10px; padding: 8px 10px; border-radius: 8px; font-size: 13px; }
.status.info { background: var(--primary-soft); color: var(--primary); }
.status.ok { background: var(--ok-soft); color: var(--ok); }
.status.err { background: var(--fail-soft); color: var(--fail); }
.status.warn { background: var(--warn-soft); color: var(--warn); }
.btn.warn { background: var(--warn); color: #fff; border-color: var(--warn); }
.plan h4 { margin: 14px 0 6px; font-size: 13.5px; }
.plan-raw { max-height: 460px; overflow: auto; white-space: pre-wrap; }
.dim { color: var(--muted); }
.small { font-size: 11.5px; }
</style>
