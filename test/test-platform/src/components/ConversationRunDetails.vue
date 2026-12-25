<script setup lang="ts">
import { computed, ref } from 'vue'
import { roles } from '@/api/taskRouter'
import ConversationImage from './ConversationImage.vue'
import { imageKey } from '@/api/conversationImages'
import type { RunDetail } from '@/api/routerRunDetails'
import { replyParts } from '@/api/replyFiles'
import { formatMoney, type DisplayMoney } from '@/api/routerMoney'

const props = defineProps<{ detail: RunDetail; assistant?: string; modelIds?: string[]; view: DisplayMoney; conversationId: string; turnId: string }>()
const emit = defineEmits<{ openModel: [modelId: string] }>()
const intents: Record<string, string> = {
  routine: '日常处理', design: '方案比较与设计', diagnosis: '复杂排错', review: '技术审查',
  longform: '长文构思', batch: '批量文本', concept_image: '创意草图', marketing_image: '营销配图', video: '视频样片',
}

const steps = computed(() => props.detail.steps)
const runMode = computed(() => props.detail.mode)
const runPlanner = computed(() => props.detail.planner)
const outline = computed(() => props.detail.outline)
const documentResult = computed(() => props.detail.documentResult)
const completed = computed(() => steps.value.filter(step => step.state === '已完成').length)
const localCompleted = computed(() => steps.value.filter(step => step.state === '已完成' && step.executor === 'local').length)
const recommended = computed(() => steps.value.filter(step => step.model).length)
const hasEstimate = computed(() => steps.value.some(step => step.estimated))
const money = (value: string) => formatMoney(value, props.view, true)
const duration = (seconds: number) => seconds < 0.1 ? '小于 0.1 秒' : seconds.toFixed(1) + ' 秒'
const copyMessage = ref('')
const images = computed(() => steps.value.flatMap((step, index) => step.role === 'image' && (step.imageUrl || step.state === '已完成') ? [{
  url: step.imageUrl, error: step.imageError, number: index + 1, key: imageKey(props.conversationId, props.turnId, index),
}] : []))

async function copyDocument() {
  if (!documentResult.value) return
  try {
    await navigator.clipboard.writeText(documentResult.value.content)
    copyMessage.value = '全文已复制'
  } catch { copyMessage.value = '浏览器未允许复制，可选中下方正文后手动复制。' }
}
</script>

<template>
  <div class="run-detail">
    <ConversationImage v-for="image in images" :key="image.key" :storage-key="image.key" :source="image.url" :number="image.number" :error="image.error" />
    <details v-if="steps.length || detail.elapsedSeconds !== undefined" class="run-fold">
      <summary>
        <span>{{ runMode === 'preview' ? '分流详情' : '执行详情' }}</span>
        <span class="fold-meta">
          <template v-if="detail.directReply">直接回答 · </template><template v-else-if="steps.length">{{ steps.length }} 步 · </template>
          <template v-if="detail.elapsedSeconds !== undefined">总耗时 {{ duration(detail.elapsedSeconds) }} · </template>
          {{ hasEstimate ? '含估算' : '已计入' }} {{ money(detail.total) }}
        </span>
      </summary>
      <div class="run-body">
        <div class="summary"><span>{{ detail.directReply ? '本地对话模型' : '规划模型' }}<strong>Qwen3.5-{{ runPlanner }}</strong></span>
          <span v-if="detail.modelReused === true">模型加载<strong>复用已加载模型</strong></span>
          <span v-else-if="detail.modelReused === false && detail.loadSeconds !== undefined" title="从本地执行器开始读取模型权重时计起">本轮加载模型<strong>{{ duration(detail.loadSeconds) }}</strong></span>
          <span v-if="detail.firstTextSeconds !== undefined" title="从点击发送到页面收到第一段正文">首段文字等待<strong>{{ duration(detail.firstTextSeconds) }}</strong></span>
          <span v-if="detail.directReply && detail.replySeconds !== undefined">直接回答用时<strong>{{ duration(detail.replySeconds) }}</strong></span>
          <span v-if="!detail.directReply && detail.planningSeconds !== undefined" title="含上下文处理与任务拆解">本地拆解耗时<strong>{{ duration(detail.planningSeconds) }}</strong></span>
          <span v-if="steps.length">{{ outline ? (runMode === 'preview' ? '已推荐章节' : '已完成章节') : (runMode === 'preview' ? '已推荐步骤' : '完成步骤') }}<strong>{{ runMode === 'preview' ? recommended : completed }} / {{ steps.length }}</strong>
            <small v-if="runMode === 'hybrid'">本地完成 {{ localCompleted }} · 中转站完成 {{ completed - localCompleted }}</small></span>
          <span>{{ runMode === 'preview' || runMode === 'hybrid' ? '本次中转费用' : '已计入费用' }}<strong>{{ money(detail.total) }}</strong><small v-if="hasEstimate">含缺失用量的估算</small></span></div>
        <section v-if="outline" class="document-outline" aria-label="文档目录">
          <h4>{{ outline.title }}</h4>
          <p v-if="outline.brief" class="muted">{{ outline.brief }}</p>
          <details open>
            <summary>本地生成的目录（{{ outline.chapters.length }} 章）</summary>
            <ol><li v-for="(chapter, index) in outline.chapters" :key="index">{{ chapter }}</li></ol>
          </details>
        </section>
        <section v-if="documentResult" class="document-output" aria-label="合并后的全文">
          <div class="row-between"><h4>合并后的全文</h4><button type="button" class="btn" @click="copyDocument">复制全文</button></div>
          <span class="muted" aria-live="polite">{{ copyMessage }}</span>
          <pre tabindex="0" :aria-label="documentResult.title">{{ documentResult.content }}</pre>
        </section>
        <article v-for="(s, i) in steps" :key="i" class="step">
          <div class="step-head"><b>{{ i + 1 }}</b><h4>{{ s.chapter || s.task }}</h4><span class="badge" :class="s.state === '已完成' ? 'ok' : ['失败', '输出未完'].includes(s.state) ? 'fail' : 'det'">{{ s.state }}</span></div>
          <div class="details"><span>{{ roles[s.role] }}任务</span><span v-if="s.intent">{{ intents[s.intent] || s.intent }}</span>
            <span v-if="s.complexity">难度{{ s.complexity === 'complex' ? '较高' : '常规' }}</span>
            <span v-if="s.scope">{{ s.scope === 'broad' ? '影响面较广' : '范围集中' }}</span>
            <span>{{ s.deps.length ? '依赖步骤 ' + s.deps.join('、') : '独立步骤' }}</span></div>
          <dl v-if="s.model || s.executor || s.hybridExecutor || s.verification" class="recommendation">
            <template v-if="s.hybridExecutor && (runMode === 'preview' || !s.executor)">
              <dt>混合执行去向</dt><dd><strong>{{ s.hybridExecutor === 'local' ? `本地 · Qwen3.5-${runPlanner}` : '中转站' }}</strong><div v-if="s.hybridReason">{{ s.hybridReason }}</div></dd>
            </template>
            <template v-if="s.executor"><dt>{{ s.started ? '执行模型' : '计划分给' }}</dt><dd><strong>{{ s.executor === 'local' ? '本地' : '中转站' }} · {{ s.model || '尚未选到模型' }}</strong><span v-if="!s.started && s.state === '失败'">（未派发）</span></dd></template>
            <template v-else-if="s.model"><dt>{{ runMode === 'relay' ? '分配模型' : '中转参考模型' }}</dt><dd><strong>{{ s.model }}</strong></dd></template>
            <template v-if="s.reason"><dt>{{ runMode === 'preview' ? '中转选型理由' : '选择理由' }}</dt><dd>{{ s.reason }}</dd></template>
            <template v-if="s.fallback"><dt>改派经过</dt><dd>先由本地 {{ s.fallback.localModel }} 执行。{{ s.fallback.localReason }}<br>{{ s.fallback.message }}
              <details v-if="s.fallback.partialAnswer" class="fallback-draft"><summary>查看本地草稿<span v-if="s.fallback.outputLimit">（输出上限 {{ s.fallback.outputLimit }} token）</span></summary><pre>{{ s.fallback.partialAnswer }}</pre></details>
            </dd></template>
            <template v-if="s.verification"><dt>验证建议</dt><dd>{{ s.verification }}</dd></template>
            <template v-if="s.promptGuide"><dt>提问建议</dt><dd>{{ s.promptGuide }}</dd></template>
          </dl>
          <div v-if="s.model || s.charge != null" class="details">
            <span v-if="runMode === 'local' && ['已完成', '执行中', '输出未完'].includes(s.state)">执行模型 Qwen3.5-{{ runPlanner }}</span>
            <span v-if="s.executor === 'local'">本地执行，中转费用为零</span>
            <span v-else-if="s.estimate != null">{{ s.role === 'image' ? '每张预留' : ['preview', 'local'].includes(runMode) ? '中转参考估价' : '派发预估' }} {{ money(s.estimate) }}</span>
            <span v-else-if="s.role === 'video'">视频接口与计价待接入</span>
            <span v-else-if="s.role === 'image'">请填写输入、输出单价和每张预留金额</span>
            <span v-else>费用待定，模型报价未填全</span>
            <span v-if="s.charge != null && s.executor !== 'local'">{{ s.estimated ? (s.role === 'image' ? '用量不足，按预留估算' : '按预估计入') : (s.role === 'image' && s.usage ? '按返回用量计入' : '已计入') }} {{ money(s.charge) }}</span>
            <span v-if="s.usage">输入 {{ s.usage[0] }} / 输出 {{ s.usage[1] }} token</span></div>
          <details v-if="s.chapter && s.answer" class="chapter-answer" :open="!documentResult">
            <summary>本章正文</summary><pre>{{ s.answer }}</pre>
          </details>
          <p v-else-if="s.answer && assistant?.includes(s.answer) && replyParts(s.answer).some(part => part.kind === 'page')" class="muted">网页文件可在回复中打开。</p>
          <pre v-else-if="s.answer">{{ s.answer }}</pre>
          <section v-if="s.state === '输出未完'" class="draft">
            <template v-if="s.partialAnswer">
              <h4>{{ s.executor === 'relay' || runMode === 'relay' ? '中转站' : '本地' }}未完成的草稿</h4>
              <p class="muted">可先复制需要保留的内容，再按章节或小任务分别提交。</p>
              <pre>{{ s.partialAnswer }}</pre>
            </template>
            <p v-else class="muted">可把本步骤分成较短的小任务，逐项提交。</p>
          </section>
          <p v-else-if="s.error" role="alert" class="banner err">{{ s.error }}</p>
          <button v-if="s.deniedRowKey && s.model && modelIds?.includes(s.model)" type="button"
            class="settings-link" @click="s.model && emit('openModel', s.model)">检查此模型配置</button>
        </article>

      </div>
    </details>
  </div>
</template>

<style scoped>
.run-detail { --run-accent: #276e5d; margin-top: 8px; min-width: 0; color: #263b35; font-size: 13px; }
.run-detail:empty { display: none; }
.run-fold { border: 1px solid #d9e4de; border-radius: 10px; overflow: hidden; }
.run-fold > summary { display: flex; align-items: center; gap: 8px; padding: 8px 12px; color: #385d50; background: #f5f8f5; cursor: pointer; font-size: 12px; line-height: 1.5; }
.run-fold > summary::-webkit-details-marker { display: none; }
.run-fold > summary::before { content: ''; width: 6px; height: 6px; box-sizing: border-box; border: solid currentColor; border-width: 1.5px 1.5px 0 0; transform: rotate(45deg); }
.run-fold[open] > summary::before { transform: rotate(135deg); }
.fold-meta { margin-left: auto; text-align: right; font-variant-numeric: tabular-nums; color: #61746a; }
.run-body { padding: 0 12px 5px; }
.summary { display: flex; gap: 12px 22px; flex-wrap: wrap; padding: 10px 0; color: #65756e; font-size: 12px; }
.summary strong { display: block; font-size: 14px; color: #344b40; }
.summary small { display: block; }
.step { padding: 13px 0; border-top: 1px solid #e3eae4; }
.step-head { display: flex; align-items: center; gap: 8px; }
.step-head b { display: grid; place-items: center; flex: none; min-width: 20px; height: 20px; border-radius: 5px; font-size: 11px; color: var(--run-accent); background: #e9f1e9; }
.step-head h4 { flex: 1; overflow-wrap: anywhere; }
h4 { margin: 0; }
.details { display: flex; align-items: baseline; gap: 4px 12px; flex-wrap: wrap; margin: 6px 0 0; color: #62746a; font-size: 12px; }
.recommendation { display: grid; grid-template-columns: max-content minmax(0,1fr); gap: 6px 12px; padding: 9px 10px; background: #f6f8f5; border-radius: 6px; }
.recommendation dt, .muted { color: #60786a; }
.recommendation dd { margin: 0; overflow-wrap: anywhere; }
pre { font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; margin: 8px 0 0; line-height: 1.6; }
.draft, .document-outline, .document-output { margin-top: 12px; }
.document-outline ol { padding-left: 24px; }
.document-outline details, .chapter-answer, .fallback-draft { margin-top: 8px; }
.document-outline summary, .chapter-answer summary, .fallback-draft summary { color: var(--run-accent); width: fit-content; cursor: pointer; }
.document-output pre { max-height: 55vh; overflow: auto; }
.settings-link { color: var(--run-accent); }
.settings-link { padding: 0; font: inherit; border: 0; background: none; text-decoration: underline; cursor: pointer; }
@media (max-width: 500px) {
  .recommendation { grid-template-columns: 1fr; gap: 2px; }
  .recommendation dt:not(:first-child) { margin-top: 6px; }
}
</style>

