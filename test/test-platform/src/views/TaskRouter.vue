<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import defaults from '../../../python/router_demo/models.example.json'
import ModelReferencePrice from '@/components/ModelReferencePrice.vue'
import ChatIcon from '@/components/ChatIcon.vue'
import CurrencyAmountInput from '@/components/CurrencyAmountInput.vue'
import BabelArkUsage from '@/components/BabelArkUsage.vue'
import { currencyView, formatMoney, validRate, type Currency, type ExchangeQuote } from '@/api/routerMoney'
import ChatVisual from '@/components/ChatVisual.vue'
import ConversationRunDetails from '@/components/ConversationRunDetails.vue'
import ConversationReply from '@/components/ConversationReply.vue'
import ConversationProgress from '@/components/ConversationProgress.vue'
import RelayModelPicker from '@/components/RelayModelPicker.vue'
import type { RunDetail, RunStep, RunTiming } from '@/api/routerRunDetails'
import { readBabelArkPrices, resolveReferencePrice } from '@/api/babelArkPricing'
import { useRouterConversations } from '@/api/routerConversations'
import { imageKey, saveImage } from '@/api/conversationImages'
import { checkModelVisibility, ModelNotReadyError, prepareLocalModel, profiles, roles, runTask, type DocumentOutline, type DocumentResult, type ModelRow, type Profile, type Role, type RunRequest } from '@/api/taskRouter'

type EditableModel = ModelRow & { rowKey: number }
const storage = 'slm.task-router.config.v1'
const examples = {
  分章写作: '帮我设计一份3d游戏开发文档',
  混合分流: '分别交付两项结果：把“订单已创建”翻译成英文；比较集中式与分布式订单处理方案，列出各自的取舍。',
  日常开发: '只改订单列表中的金额格式，保留两位小数。先验证该模块的金额格式单测。',
  方案比较: '产品需求还没定，请为活动报名流程给出两种方案，比较取舍，等我选定后再开发。',
  复杂排错: '多模块升级后偶发订单状态不同步，原因仍未定位。请根据现有线索区分已知事实、假设和待验证项，提出排查和回归范围。',
  商品配图: '生成一张保温杯的商品营销配图，主体居中，淡蓝背景，右侧留白给宣传文案。',
  开发文档: '帮我设计一份3D游戏开发文档',
}
const suggestions = [
  { name: '分章写作', description: '起草一份游戏开发文档', icon: 'pen', color: 'mint' },
  { name: '方案比较', description: '比较两种活动报名方案', icon: 'layers', color: 'sand' },
  { name: '日常开发', description: '调整订单金额的显示格式', icon: 'code', color: 'lilac' },
] as const
const presets = defaults as ModelRow[]
function presetFor(row: ModelRow) {
  return presets.find(p => p.profile && p.profile === row.profile)
}
let nextKey = 0
function editable(row: ModelRow): EditableModel {
  const match = presets.find(p => p.id === row.id)
  return { ...row, profile: row.profile ?? match?.profile ?? 'general', roles: [...row.roles], rowKey: ++nextKey }
}
const catalog = ref<EditableModel[]>(presets.map(editable))
const missingPresets = computed(() => presets.filter(p => !catalog.value.some(row => row.id.trim() === p.id)))
function addPresets() {
  catalog.value.push(...missingPresets.value.map(editable))
  notice.value = ''
}
function newModel() {
  catalog.value.push(editable({ id: '', roles: ['text'], input_per_million: null, output_per_million: null }))
}
function isMedia(profile?: Profile) {
  return profile === 'flare' || profile === 'sunburst' || profile === 'seedance'
}
function availableRoles(profile?: Profile): Role[] {
  if (isMedia(profile)) return [profile === 'seedance' ? 'video' : 'image']
  if (!profile || profile === 'general') return Object.keys(roles) as Role[]
  return ['text', 'code', 'analysis']
}
function changeProfile(row: EditableModel) {
  const preset = presetFor(row)
  if (preset) row.roles = [...preset.roles]
}
const babelArkUrl = 'https://api.babelark.ai/v1'
const baseUrl = ref(babelArkUrl)
const isBabelArk = computed(() => baseUrl.value.trim().replace(/\/+$/, '') === babelArkUrl)
const babelArkImages = new Set(['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'])
function hasModelId(id: string) {
  return catalog.value.some(row => row.id.trim() === id)
}
function useImageId(row: EditableModel, id: string) {
  if (hasModelId(id)) return
  row.id = id
  if (row.roles.length === 1 && row.roles[0] === 'image') row.profile = presets.find(p => p.id === id)?.profile ?? row.profile
  notice.value = '已更新本行，点「保存配置」可保留此次修改。'
}
const key = ref('')
const usageKey = ref('')
watch([key, baseUrl], () => { usageKey.value = '' }, { flush: 'sync' })
function confirmUsageKey() {
  if (isBabelArk.value) usageKey.value = key.value.trim()
}
const budget = ref<number | ''>(0.05)
const planner = ref('2b')
const plannerPreference = 'slm.task-router.planner'
try {
  const saved = sessionStorage.getItem(plannerPreference)
  if (saved && ['0.8b', '2b', '4b'].includes(saved)) planner.value = saved
} catch { /* 无会话存储时仍可在当前页面切换。 */ }
const modelReady = ref(false)
const loadingModel = ref('')
const modelIssue = ref('')
let requestedModel = planner.value
let leaseTimer: number
let modelRequest: AbortController | undefined

async function activateModel(model: string) {
  modelRequest?.abort()
  const request = modelRequest = new AbortController()
  requestedModel = model
  loadingModel.value = model
  modelReady.value = false
  modelIssue.value = ''
  // 加载期间输入框保持可用，主动把焦点交给它，避免误以为"点不进/无法输入提示词"。
  void nextTick(() => taskInput.value?.focus())
  try {
    const ready = await prepareLocalModel(model, request.signal)
    if (ready !== model) throw new Error('模型尚未就绪')
    if (!request.signal.aborted) {
      planner.value = model
      modelReady.value = true
      try { sessionStorage.setItem(plannerPreference, model) } catch { /* 保留本页选择。 */ }
    }
  } catch (e) {
    if (!request.signal.aborted) modelIssue.value = (e as Error).message
  } finally {
    if (modelRequest === request) loadingModel.value = ''
  }
}

async function renewVisibleModel() {
  if (document.hidden || busy.value || loadingModel.value || !modelReady.value) return
  modelRequest?.abort()
  const request = modelRequest = new AbortController()
  try {
    const ready = await prepareLocalModel(planner.value, request.signal, true)
    if (request.signal.aborted || busy.value || ready === planner.value) return
    if (!ready) { void activateModel(planner.value); return }
    modelReady.value = false
    modelIssue.value = '其他会话已切换模型'
  } catch {
    if (!request.signal.aborted && !busy.value) {
      modelReady.value = false
      modelIssue.value = '暂时无法确认模型状态'
    }
  }
}
function choosePlanner(event: Event) {
  const select = event.target as HTMLSelectElement
  const target = select.value
  select.value = planner.value
  void activateModel(target)
}
onMounted(() => {
  void activateModel(planner.value)
  leaseTimer = window.setInterval(renewVisibleModel, 60000)
  document.addEventListener('visibilitychange', renewVisibleModel)
})
onBeforeUnmount(() => {
  modelRequest?.abort()
  window.clearInterval(leaseTimer)
  document.removeEventListener('visibilitychange', renewVisibleModel)
})
const mode = ref<RunRequest['mode']>('local')
const usesRelay = computed(() => mode.value === 'hybrid' || mode.value === 'relay')
const relayModelIds = ref<string[]>()
const relayOptions = computed(() => {
  const options = new Map<string, { id: string; detail: string; disabled: boolean }>()
  for (const row of catalog.value) {
    const id = row.id.trim()
    if (!id || options.has(id)) continue
    const disabled = !row.roles.some(role => role !== 'video')
    const fit = presetFor(row)?.description
    const capabilities = row.roles.map(role => role === 'video' ? '视频（仅预览）' : roles[role]).join('、')
    const detail = disabled ? (row.roles.includes('video') ? '视频 · 仅支持预览' : '请配置模型能力')
      : [capabilities, fit].filter(Boolean).join(' · ')
    options.set(id, { id, detail, disabled })
  }
  return [...options.values()]
})
const selectionIssue = computed(() => {
  const ids = relayModelIds.value
  if (!usesRelay.value || ids === undefined) return ''
  if (!ids.length) return '请勾选中转模型，或切换为自动选择。'
  if (ids.some(id => !relayOptions.value.some(row => row.id === id && !row.disabled))) {
    return '已选的模型已移除或不可执行，请重新选择中转模型。'
  }
  return ''
})
const modeNames: Record<RunRequest['mode'], string> = {
  local: '本地执行', hybrid: '混合执行', relay: '中转站执行', preview: '只看分流',
}
const task = ref('')
const { conversations, activeConversation, storageError, selectConversation, newConversation,
  historyFor, requestFor, beginTurn, finishTurn } = useRouterConversations()
const historyPanel = ref<HTMLElement>()
const taskInput = ref<HTMLTextAreaElement>()
const contextCount = computed(() => historyFor(activeConversation.value.id).length)
const orderedConversations = computed(() => [...conversations.value].sort((a, b) =>
  (b.turns[b.turns.length - 1]?.createdAt ?? Infinity) - (a.turns[a.turns.length - 1]?.createdAt ?? Infinity)))
const modelIds = computed(() => catalog.value.map(row => row.id.trim()))
const narrow = window.matchMedia('(max-width: 740px)')
const listOpen = ref(!narrow.matches)
const sampleMenu = ref<HTMLDetailsElement>()
const drafts = new Map<string, string>()
function updateList() { listOpen.value = !narrow.matches }
function dismissExamples(event: PointerEvent) {
  if (sampleMenu.value?.open && !sampleMenu.value.contains(event.target as Node)) sampleMenu.value.open = false
}
function closeMenus(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (sampleMenu.value?.open) {
    sampleMenu.value.open = false
    sampleMenu.value.querySelector('summary')?.focus()
  } else if (narrow.matches && listOpen.value) listOpen.value = false
}
onMounted(() => {
  narrow.addEventListener('change', updateList)
  document.addEventListener('keydown', closeMenus)
  document.addEventListener('pointerdown', dismissExamples)
})
onBeforeUnmount(() => {
  narrow.removeEventListener('change', updateList)
  document.removeEventListener('keydown', closeMenus)
  document.removeEventListener('pointerdown', dismissExamples)
})
function fillMessage(value: string) {
  task.value = value
  if (sampleMenu.value) sampleMenu.value.open = false
  void nextTick(() => taskInput.value?.focus())
}
function onComposerKey(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (event.repeat || !task.value.trim() || busy.value) return
  if (!modelReady.value) {
    error.value = loadingModel.value
      ? '本地模型仍在加载，消息已保留，加载完成后再按 Enter 发送。'
      : '本地模型尚未就绪，请点下方「重新启用」后再试。'
    return
  }
  void start()
}
const stickToBottom = ref(true)
const liveReply = ref('')
function trackScroll() {
  const panel = historyPanel.value
  if (panel) stickToBottom.value = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80
}
function scrollLatest() {
  if (historyPanel.value) historyPanel.value.scrollTop = historyPanel.value.scrollHeight
}
watch(() => [activeConversation.value.id, historyPanel.value, liveReply.value, activeConversation.value.turns.length,
  activeConversation.value.turns[activeConversation.value.turns.length - 1]?.status], () => {
  if (stickToBottom.value) scrollLatest()
}, { flush: 'post' })
const tab = ref<'run' | 'settings'>('run')
const notice = ref('')
const error = ref('')
try {
  const saved = JSON.parse(localStorage.getItem(storage) || 'null')
  if (saved && typeof saved.baseUrl === 'string' && Array.isArray(saved.catalog)) {
    // 旧版原样保存的三条演示价可直接升级，用户填写过的清单保留。
    const previousDefaults = [
      { id: 'demo-text', roles: ['text'], input_per_million: 0.5, output_per_million: 1.5 },
      { id: 'demo-code', roles: ['code', 'text'], input_per_million: 2, output_per_million: 6 },
      { id: 'demo-reason', roles: ['analysis', 'code', 'text'], input_per_million: 6, output_per_million: 18 },
    ]
    const original = JSON.stringify(saved.catalog) === JSON.stringify(previousDefaults)
    if (!original) catalog.value = saved.catalog.map(editable)
    baseUrl.value = saved.baseUrl
    budget.value = saved.budget ?? 0.05
  }
} catch { notice.value = '无法读取已保存的配置，已载入预设模型。' }

const publicPrices = ref<Awaited<ReturnType<typeof readBabelArkPrices>>>()
const priceLoading = ref(false)
const priceError = ref('')
let priceController: AbortController | undefined
let pendingPrices: Promise<void> | undefined
function refreshPublicPrices() {
  if (pendingPrices) return pendingPrices
  priceLoading.value = true
  priceError.value = ''
  priceController = new AbortController()
  const signal = priceController.signal
  pendingPrices = readBabelArkPrices(signal).then(data => {
    if (!signal.aborted) publicPrices.value = data
  }).catch((e: Error) => {
    if (!signal.aborted) {
      publicPrices.value = undefined
      priceError.value = e.message
    }
  }).finally(() => {
    priceLoading.value = false
    pendingPrices = undefined
  })
  return pendingPrices
}
watch(() => isBabelArk.value && (tab.value === 'settings' || mode.value !== 'local'), needed => {
  if (needed && !publicPrices.value) void refreshPublicPrices()
}, { immediate: true })
onBeforeUnmount(() => priceController?.abort())

const moneyStorage = 'slm.task-router.display-currency.v1'
const preferredCurrency = ref<Currency>('CNY')
const exchangeQuote = ref<ExchangeQuote>()
try {
  const saved = JSON.parse(localStorage.getItem(moneyStorage) || 'null')
  if (saved?.currency === 'USD') preferredCurrency.value = 'USD'
  if (validRate(saved?.quote?.rate) && Number.isSafeInteger(saved.quote.checkedAt) &&
      saved.quote.checkedAt > 0 && saved.quote.checkedAt <= Date.now()) exchangeQuote.value = saved.quote
} catch { /* 浏览器存储不可用时，本页仍能切换币种。 */ }
const moneyView = computed(() => currencyView(preferredCurrency.value, exchangeQuote.value?.rate))
const currencyUnit = computed(() => moneyView.value.currency === 'USD' ? '美元' : '元')
const missingRate = computed(() => preferredCurrency.value === 'USD' && !exchangeQuote.value)
const rateInfo = computed(() => {
  const quote = exchangeQuote.value
  if (!quote) return ''
  const time = new Date(quote.checkedAt).toLocaleString('zh-CN', { hour12: false })
  return `按 BabelArk 汇率折算，1 美元 = ${quote.rate} 元（获取于 ${time}）。`
})
watch(publicPrices, prices => {
  if (validRate(prices?.exchangeRate)) exchangeQuote.value = { rate: prices.exchangeRate, checkedAt: Date.now() }
}, { immediate: true, flush: 'sync' })
watch([preferredCurrency, exchangeQuote], () => {
  try { localStorage.setItem(moneyStorage, JSON.stringify({ currency: preferredCurrency.value, quote: exchangeQuote.value })) }
  catch { /* 页面内的显示选择仍然有效。 */ }
}, { flush: 'sync' })
watch(preferredCurrency, currency => {
  if (currency === 'USD' && !publicPrices.value && !priceLoading.value) void refreshPublicPrices()
}, { immediate: true })

// 只把用户输入写入配置。自动单价随站点、完整模型 ID 和最新目录变化。
function effectivePrice(row: ModelRow, field: 'input_per_million' | 'output_per_million') {
  if (typeof row[field] === 'number') return row[field]
  const price = isBabelArk.value && publicPrices.value
    ? resolveReferencePrice(publicPrices.value.prices, row.id.trim()).price : undefined
  if (price?.kind !== 'token' || !row.roles.some(role => role !== 'video')) return null
  return field === 'input_per_million' ? price.input : price.output
}

const modelCheck = ref<{ rowKey: number; pending: boolean; message: string }>()
let checkController: AbortController | undefined
function clearModelCheck() {
  checkController?.abort()
  checkController = undefined
  modelCheck.value = undefined
}
// 查询结果只对应当前密钥、地址和模型；编辑配置时取消尚未完成的查询。
watch([baseUrl, key, () => catalog.value.map(row => row.id)], clearModelCheck, { flush: 'sync' })
onBeforeUnmount(clearModelCheck)

async function checkImageModel(row: EditableModel) {
  clearModelCheck()
  const model = row.id.trim()
  if (!key.value.trim() || !model) {
    modelCheck.value = { rowKey: row.rowKey, pending: false, message: '请先填写 API 密钥和模型 ID。' }
    return
  }
  const request = new AbortController()
  checkController = request
  modelCheck.value = { rowKey: row.rowKey, pending: true, message: '' }
  let message: string
  try {
    const result = await checkModelVisibility({ baseUrl: baseUrl.value.trim(), key: key.value.trim(), model }, request.signal)
    message = result.listed ? `当前密钥的目录列出了 ${model}。实际出图权限以生成接口回复为准。` :
      `当前密钥的目录未列出 ${model}。` + (result.availableImageModels.length ? `目录中可见的图片模型有 ${result.availableImageModels.join('、')}。` : '')
  } catch (e) {
    message = (e as Error).message
  }
  if (request.signal.aborted) return
  checkController = undefined
  modelCheck.value = { rowKey: row.rowKey, pending: false, message }
}

async function openModelRow(id: string) {
  const row = catalog.value.find(item => item.id.trim() === id)
  if (!row) return
  tab.value = 'settings'
  await nextTick()
  document.getElementById('router-model-' + row.rowKey)?.focus()
}

function validateBudget() {
  if (typeof budget.value !== 'number' || !Number.isFinite(budget.value) || budget.value < 0) throw new Error('请填写有效的单次预算')
}
function validateConfig(forRelay: boolean, allowEmptyCatalog = false, models = catalog.value) {
  validateBudget()
  if (!allowEmptyCatalog && !models.length) throw new Error('请添加至少一个中转模型')
  const ids = new Set<string>()
  for (const row of models) {
    if (!row.id.trim() || ids.has(row.id.trim())) throw new Error('每行都需要唯一的模型 ID')
    ids.add(row.id.trim())
    if (!row.roles.length) throw new Error(`请为 ${row.id} 选择能力`)
    if (row.roles.some(role => !availableRoles(row.profile).includes(role))) throw new Error(`${row.id} 的可接任务与所选模型用途不符`)
    if (![row.input_per_million, row.output_per_million].every(n => n === null || n === '' || (typeof n === 'number' && Number.isFinite(n) && n >= 0))) {
      throw new Error(`${row.id} 的单价须为非负数，未知可留空`)
    }
    const reserve = row.image_reserve_cny
    if (row.roles.includes('image') && reserve != null && reserve !== '' &&
      (typeof reserve !== 'number' || !Number.isFinite(reserve) || reserve <= 0)) {
      throw new Error(`${row.id} 每张预留金额须大于零，未知可留空`)
    }
  }
  if (forRelay && (!baseUrl.value.trim() || !key.value.trim())) throw new Error('中转执行需要 API 根地址和密钥')
  if (baseUrl.value.trim()) {
    let url: URL
    try { url = new URL(baseUrl.value.trim()) } catch { throw new Error('API 根地址格式无效') }
    if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
      throw new Error('请填写 HTTPS API 根地址，本机可使用 HTTP。密钥填入单独字段。')
    }
  }
  if (forRelay && [...ids].some(id => id.startsWith('demo-'))) throw new Error('请将示例模型 ID 换成中转站真实模型 ID')
}
function rows(includePublicPrices = false): ModelRow[] {
  return catalog.value.map(row => ({ id: row.id.trim(), profile: row.profile, roles: [...row.roles],
    input_per_million: includePublicPrices ? effectivePrice(row, 'input_per_million') : (row.input_per_million === '' ? null : row.input_per_million),
    output_per_million: includePublicPrices ? effectivePrice(row, 'output_per_million') : (row.output_per_million === '' ? null : row.output_per_million),
    image_reserve_cny: row.image_reserve_cny === '' ? null : row.image_reserve_cny }))
}
function save() {
  error.value = ''
  notice.value = ''
  try {
    validateConfig(false, true)
    localStorage.setItem(storage, JSON.stringify({ baseUrl: baseUrl.value.trim(), budget: budget.value, catalog: rows() }))
    notice.value = '配置已保存到此浏览器。密钥仅在当前页面使用。'
  } catch (e) { error.value = (e as Error).message }
}
const busy = ref(false)
const phase = ref('')
const steps = ref<RunStep[]>([])
const outline = ref<DocumentOutline>()
const documentResult = ref<DocumentResult>()
function imageSource(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  if (/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i.test(value)) return value
  try {
    const url = new URL(value)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch { /* 服务返回的地址无法解析时，在对应步骤提示。 */ }
}
const total = ref('0')
const runMode = ref<RunRequest['mode']>('preview')
const runPlanner = ref('')
const timing = ref<RunTiming>({})
const runningTurn = ref('')
const progress = ref<NonNullable<RunDetail['progress']>>([])
watch(() => progress.value.length, () => { if (stickToBottom.value) scrollLatest() }, { flush: 'post' })
const runDetail = computed<RunDetail>(() => ({ mode: runMode.value, planner: runPlanner.value,
  total: total.value, ...timing.value, outline: outline.value, progress: progress.value,
  documentResult: documentResult.value, steps: steps.value }))
const liveStep = computed(() => steps.value.find(step => step.state === '执行中'))
const footerText = computed(() => {
  if (mode.value === 'local') return '本轮在本地运行'
  if (mode.value === 'preview') return '仅预览分工和费用'
  return `本次中转预算 ${formatMoney(budget.value, moneyView.value)}`
})
const clockFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
function turnTime(time: number) { return clockFormat.format(time) }
let controller: AbortController | undefined
onBeforeUnmount(() => controller?.abort())

function changeConversation(id?: string) {
  if (busy.value) return
  drafts.set(activeConversation.value.id, task.value)
  if (id) selectConversation(id)
  else newConversation()
  task.value = id ? drafts.get(id) || '' : ''
  tab.value = 'run'
  if (narrow.matches) listOpen.value = false
  stickToBottom.value = true
  phase.value = error.value = notice.value = ''
  steps.value = []
  outline.value = undefined
  documentResult.value = undefined
  void nextTick(() => { scrollLatest(); taskInput.value?.focus() })
}

function turnOutput(userMessage: string) {
  if (runMode.value === 'preview') {
    return steps.value.map((step, index) => {
      const model = step.hybridExecutor === 'local' ? `Qwen3.5-${runPlanner.value}` : step.model
      return `${index + 1}. ${step.task}${model ? '（' + model + '）' : ''}`
    }).join('\n')
  }
  if (documentResult.value) return documentResult.value.content
  return steps.value.filter(step => step.state === '已完成').map(step => {
    const answer = step.answer?.trim() || ''
    const includeTask = steps.value.length > 1 || (step.role === 'image' && step.task.trim() !== userMessage)
    return includeTask ? [step.task, answer].filter(Boolean).join('\n') : answer
  }).join('\n\n')
}

async function start() {
  if (busy.value || !modelReady.value) return
  error.value = notice.value = ''
  if (!task.value.trim()) { error.value = '请输入任务'; return }
  if (selectionIssue.value) return
  const userMessage = task.value.trim()
  const conversationId = activeConversation.value.id
  const secret = key.value.trim()
  const redact = (message: string) => secret ? message.replaceAll(secret, '••••') : message
  let request: ReturnType<typeof requestFor>
  try { request = requestFor(conversationId, userMessage) }
  catch (e) { error.value = (e as Error).message; return }
  const turnId = beginTurn(conversationId, redact(userMessage), request.retryOf)
  try {
    // 混合模式到具体步骤需要中转时才校验中转配置。本地步骤可以先交付。
    if (mode.value === 'hybrid') validateBudget()
    else {
      const selected = mode.value === 'relay' ? relayModelIds.value : undefined
      const models = selected ? catalog.value.filter(row => selected.includes(row.id.trim())) : catalog.value
      validateConfig(mode.value === 'relay', mode.value === 'preview' || mode.value === 'local', models)
    }
  } catch (e) {
    error.value = (e as Error).message
    finishTurn(conversationId, turnId, { status: 'failed', assistant: error.value }, secret)
    tab.value = 'settings'
    return
  }
  busy.value = true
  const submittedAt = performance.now()
  const imageWrites: Promise<void>[] = []
  progress.value = []
  function record(message: string) {
    progress.value.push({ seconds: (performance.now() - submittedAt) / 1000, message: redact(message) })
  }
  let partialReply = ''
  runningTurn.value = turnId
  stickToBottom.value = true
  task.value = ''
  void nextTick(() => taskInput.value?.focus())
  steps.value = []
  outline.value = undefined
  documentResult.value = undefined
  total.value = '0'
  timing.value = {}
  runPlanner.value = planner.value.toUpperCase()
  runMode.value = mode.value
  phase.value = '正在连接本地执行器'
  record(phase.value)
  controller = new AbortController()
  try {
    if (isBabelArk.value && (runMode.value === 'preview' || (usesRelay.value && key.value.trim()))) {
      if (pendingPrices || (!publicPrices.value && !priceError.value)) {
        phase.value = '正在读取中转站公开报价'
        record(phase.value)
        await refreshPublicPrices()
      }
    }
    await runTask({ task: request.task, history: request.history, planner: planner.value, requireReady: true, mode: mode.value, catalog: rows(true),
      ...(usesRelay.value && relayModelIds.value ? { relayModelIds: [...relayModelIds.value] } : {}),
      baseUrl: usesRelay.value ? baseUrl.value.trim() : '', key: usesRelay.value ? key.value.trim() : '',
      budget: budget.value }, controller.signal, event => {
      if (event.type === 'phase') { phase.value = event.message; record(event.message) }
      if (event.type === 'modelReady') {
        record(`本地模型 Qwen3.5-${runPlanner.value} 已就绪`)
        timing.value.loadSeconds = event.loadSeconds
        timing.value.modelReused = event.reused
      }
      if (event.type === 'plan') {
        timing.value.directReply = event.directReply
        timing.value.planningSeconds = event.planningSeconds
        steps.value = event.steps.map(s => ({ ...s, state: '等待分配' }))
        if (!event.directReply) event.steps.forEach((s, index) => record(`计划第 ${index + 1} 步 · ${s.task.slice(0, 140)}`))
        outline.value = event.document
        if (event.directReply) phase.value = '本地模型正在直接回答'
        else phase.value = runMode.value === 'preview' ? '正在选择模型' : '正在分配并执行'
      }
      if (event.type === 'documentResult') documentResult.value = { title: event.title, content: event.content }
      if (event.type === 'complete') {
        timing.value.replySeconds = event.replySeconds
        if (outline.value && runMode.value !== 'preview' && !documentResult.value) {
          throw new Error('未收到合并后的全文，已返回的章节可在下方查看。')
        }
      }
      if (!('number' in event)) return
      const step = steps.value[event.number - 1]
      if (event.type === 'route') {
        const where = runMode.value === 'preview' ? '推荐' : event.executor === 'local' ? '本地' :
          runMode.value === 'local' ? '中转候选' : '中转站'
        record(`第 ${event.number} 步 · ${where}${event.model ? ' ' + event.model : ''}。${event.reason || ''}`)
      }
      if (event.type === 'replyDelta' && timing.value.directReply && step?.state === '执行中') {
        partialReply += event.text
        liveReply.value = redact(partialReply)
        if (timing.value.firstTextSeconds === undefined && partialReply.trim()) {
          timing.value.firstTextSeconds = (performance.now() - submittedAt) / 1000
        }
      }
      if (event.type === 'replyDeltaReset' || event.type === 'fallback' || event.type === 'failed') {
        partialReply = ''
        liveReply.value = ''
      }
      if (event.type === 'route') Object.assign(step, { state: runMode.value === 'preview' ? '已推荐' : '等待派发',
        executor: event.executor, started: false, model: event.model, estimate: event.estimate, reason: event.reason,
        verification: event.verification || step.verification, promptGuide: event.promptGuide })
      if (event.type === 'start') {
        record(`第 ${event.number} 步开始执行`)
        step.started = true
        step.state = '执行中'
      }
      if (event.type === 'fallback') {
        record(`第 ${event.number} 步改派中转站。${event.message}`)
        phase.value = '正在改派中转模型'
        step.fallback = { localModel: step.model || `Qwen3.5-${runPlanner.value}`, localReason: step.reason, message: event.message,
          partialAnswer: event.partialAnswer, outputLimit: event.outputLimit }
        step.state = '等待改派'
      }
      if (event.type === 'result' || event.type === 'failed') {
        Object.assign(step, { charge: event.charge, estimated: event.estimated, usage: event.usage })
        if (event.total !== undefined) total.value = event.total
      }
      if (event.type === 'failed') {
        record(`第 ${event.number} 步未完成。${event.message}`)
        const truncated = event.outputLimit !== undefined || event.partialAnswer !== undefined
        Object.assign(step, { state: truncated ? '输出未完' : '失败', error: event.message,
          partialAnswer: event.partialAnswer, outputLimit: event.outputLimit })
        if (isBabelArk.value && step.role === 'image' && /\bHTTP\s+403\b/i.test(event.message)) {
          step.deniedRowKey = catalog.value.find(row => row.id.trim() === step.model)?.rowKey
        }
      }
      if (event.type === 'result') {
        record(`第 ${event.number} 步已返回结果`)
        if (timing.value.directReply) liveReply.value = redact(event.answer)
        Object.assign(step, { state: '已完成', answer: event.answer })
        if (step.role === 'image') {
          step.imageUrl = imageSource(event.image?.url)
          if (!step.imageUrl) step.imageError = '中转站返回的图片地址或格式无法展示。'
          else imageWrites.push(saveImage(imageKey(conversationId, turnId, event.number - 1), step.imageUrl)
            .catch(() => { step.imageError = '原图未能保存到浏览器，请在刷新前保存原图。' }))
        }
      }
    })
    const preview = runMode.value === 'preview'
    await Promise.all(imageWrites)
    timing.value.elapsedSeconds = (performance.now() - submittedAt) / 1000
    record(preview ? '分流预览完成' : '运行完成')
    finishTurn(conversationId, turnId, { status: preview ? 'preview' : 'complete', assistant: redact(turnOutput(userMessage)), detail: runDetail.value }, secret)
    phase.value = preview ? '分流预览完成' : '运行完成'
  } catch (e) {
    await Promise.all(imageWrites)
    timing.value.elapsedSeconds = (performance.now() - submittedAt) / 1000
    record('运行中止')
    if (e instanceof ModelNotReadyError) {
      if (!task.value) task.value = userMessage
      void activateModel(planner.value)
    }
    phase.value = '运行中止'
    const truncatedStep = steps.value.findIndex(step => step.state === '输出未完')
    if (truncatedStep >= 0) {
      const step = steps.value[truncatedStep]
      const limit = step.outputLimit === undefined ? '' : `（${step.outputLimit} 个 token）`
      if (step.executor === 'relay' || runMode.value === 'relay') {
        error.value = `第 ${truncatedStep + 1} 步的中转回复未完成。${step.error || '请查看该步草稿。'}`
      } else {
        error.value = `第 ${truncatedStep + 1} 步的回答写到本地模型单步输出上限${limit}，本次运行已停止。`
      }
    } else {
      const message = (e as Error).message
      error.value = steps.value.some(step => step.error === message) ? '' : message
    }
    for (const step of steps.value) {
      if (['等待派发', '等待分配', '等待改派'].includes(step.state)) step.state = runMode.value === 'preview' ? '未推荐' : '未派发'
      if (step.state === '执行中') step.state = '结果未知'
    }
    finishTurn(conversationId, turnId, { status: 'failed',
      assistant: redact(controller.signal.aborted ? '连接已中断。' : error.value || (e as Error).message || '运行中止'),
      detail: runDetail.value }, secret)
    error.value = ''
  } finally { busy.value = false; controller = undefined; runningTurn.value = ''; liveReply.value = '' }
}
</script>


<template>
  <div class="workspace" :class="{ 'list-visible': listOpen }">
    <button v-if="listOpen" type="button" class="list-scrim" aria-label="关闭会话列表" @click="listOpen = false"></button>
    <aside v-if="listOpen" class="chat-sidebar" aria-label="会话侧栏">
      <div class="workspace-id">
        <span class="brand-icon"><ChatIcon name="brand" :size="25" /></span>
        <div><strong>SLM 协作台</strong><small>本地工作空间</small></div>
        <button type="button" class="icon-button narrow-close" aria-label="收起侧栏" @click="listOpen = false"><ChatIcon name="close" /></button>
      </div>
      <button class="new-chat" type="button" :disabled="busy" @click="changeConversation()"><ChatIcon name="plus" :size="17" />新建对话</button>
      <h2 class="list-heading">会话记录</h2>
      <nav class="chat-list" aria-label="会话列表">
        <button v-for="item in orderedConversations" :key="item.id" type="button" class="chat-link"
          :aria-current="item.id === activeConversation.id ? 'true' : undefined" :disabled="busy" :title="item.title" @click="changeConversation(item.id)">
          <ChatIcon name="chat" :size="16" /><span>{{ item.title }}</span>
        </button>
      </nav>
      <footer class="sidebar-foot"><RouterLink to="/dashboard"><ChatIcon name="layout" :size="17" />返回测试台</RouterLink></footer>
    </aside>
    <section class="chat-stage" aria-label="任务分流">
      <header class="chat-header">
        <button type="button" class="icon-button" aria-label="会话列表" :aria-expanded="listOpen" title="展开或收起会话列表" @click="listOpen = !listOpen"><ChatIcon name="panel" /></button>
        <span class="header-divider"></span>
        <h2>{{ tab === 'settings' ? '中转站与模型' : activeConversation.title }}</h2>
        <select v-model="preferredCurrency" class="currency-select" aria-label="价格显示币种" :title="rateInfo || '价格显示币种'">
          <option value="CNY">¥ 人民币</option><option value="USD">$ 美元</option>
        </select>
        <button v-if="tab === 'run'" type="button" class="header-action" :disabled="busy" @click="tab = 'settings'">
          <ChatIcon name="sliders" :size="16" />中转站与模型
        </button>
        <button v-else type="button" class="header-action" @click="tab = 'run'"><ChatIcon name="back" :size="16" />返回对话</button>
      </header>
      <p v-if="missingRate" class="currency-status" role="status">
        {{ priceLoading ? '正在读取 BabelArk 汇率' : '尚未取得 BabelArk 汇率' }}，报价和任务账单暂以人民币显示。
        <button v-if="!priceLoading" type="button" class="settings-link" @click="refreshPublicPrices">重试汇率</button>
      </p>
      <p v-if="error" class="chat-alert" role="alert">{{ error }}</p>
      <p v-if="storageError" class="chat-alert" role="alert">{{ storageError }}</p>
      <div v-if="tab === 'settings'" class="settings-scroll">
        <section class="card config-card">
      <form @submit.prevent="save" @input="notice = ''">
        <fieldset :disabled="busy">
          <h3>中转站配置</h3>
          <div class="fields">
            <label>API 根地址<input v-model="baseUrl" type="url" placeholder="https://api.babelark.ai/v1"></label>
            <label>API 密钥<input v-model="key" type="password" autocomplete="off" placeholder="仅在本次页面会话使用" @change="confirmUsageKey"></label>
            <label>单次预算（{{ currencyUnit }}）<CurrencyAmountInput v-model="budget" :view="moneyView" required /></label>
          </div>
          <button v-if="!baseUrl.trim()" type="button" class="settings-link" @click="baseUrl = babelArkUrl">使用 BabelArk 中转站</button>
          <BabelArkUsage v-if="isBabelArk" :base-url="babelArkUrl" :access-key="usageKey" :has-key="!!key.trim()"
            :model-ids="modelIds" :currency="preferredCurrency" :rate="exchangeQuote?.rate" @confirm-key="confirmUsageKey" />
          <div class="row-between section-title"><h3>模型目录</h3>
            <div class="model-actions">
              <button v-if="missingPresets.length" class="btn" type="button" @click="addPresets">补入预设模型（{{ missingPresets.length }}）</button>
              <button class="btn" type="button" @click="newModel">添加模型</button>
            </div>
          </div>
          <p class="muted">输入和输出单价按{{ currencyUnit }} / 百万 token 显示。{{ rateInfo }}</p>
          <div v-if="isBabelArk" class="price-reference">
            <a href="https://api.babelark.ai/models" target="_blank" rel="noopener noreferrer">BabelArk 官方模型目录</a>
            <button type="button" class="settings-link" :disabled="priceLoading" @click="refreshPublicPrices">
              {{ priceLoading ? '正在读取公开报价…' : '刷新公开报价' }}
            </button>
            <span v-if="publicPrices">已匹配的 token 单价自动填入。可手动改价，清空后恢复参考价。</span>
            <span v-if="priceError" role="alert">{{ priceError }}。可手动填写单价。</span>
          </div>
          <article v-for="(row, i) in catalog" :key="row.rowKey" class="model-entry">
            <div class="model-row" :class="{ 'image-row': row.roles.includes('image') }">
              <label>模型 ID<input :id="'router-model-' + row.rowKey" v-model="row.id" required spellcheck="false" :aria-label="`模型 ID ${i + 1}`"></label>
              <template v-if="row.roles.some(role => role !== 'video')">
                <label>输入单价<CurrencyAmountInput :model-value="effectivePrice(row, 'input_per_million')" :view="moneyView"
                  placeholder="待填" @update:model-value="row.input_per_million = $event" /></label>
                <label>输出单价<CurrencyAmountInput :model-value="effectivePrice(row, 'output_per_million')" :view="moneyView"
                  placeholder="待填" @update:model-value="row.output_per_million = $event" /></label>
              </template>
              <span v-else class="media-note">视频生成接口待接入，可预览选型</span>
              <label v-if="row.roles.includes('image')">每张预留（{{ currencyUnit }}）<CurrencyAmountInput v-model="row.image_reserve_cny" :view="moneyView" placeholder="待填" /></label>
              <button type="button" class="btn" :aria-label="`移除模型 ${i + 1}`" @click="catalog.splice(i, 1)">移除</button>
            </div>
            <template v-if="row.roles.includes('image')">
              <p class="muted">每步生成一张。按每张预留金额检查预算，有用量时按单价计算，实际费用可能超过预留。</p>
              <template v-if="isBabelArk">
                <div v-if="row.id.trim() === 'gpt-image-2.6'" class="model-correction">
                  <p>BabelArk 公开目录未列出 gpt-image-2.6。请选择这行要使用的完整 ID，然后保存配置。</p>
                  <div class="price-reference">
                    <button v-for="id in babelArkImages" :key="id" type="button" class="btn" :disabled="hasModelId(id)"
                      @click="useImageId(row, id)">{{ hasModelId(id) ? id + '（已在目录中）' : '使用 ' + id }}</button>
                  </div>
                </div>
                <button type="button" class="settings-link model-check" :disabled="modelCheck?.rowKey === row.rowKey && modelCheck.pending"
                  @click="checkImageModel(row)">{{ modelCheck?.rowKey === row.rowKey && modelCheck.pending ? '正在查询模型目录…' : '检查密钥可见模型' }}</button>
                <p v-if="modelCheck?.rowKey === row.rowKey && modelCheck.message" class="muted" aria-live="polite">{{ modelCheck.message }}</p>
              </template>
            </template>
            <ModelReferencePrice v-if="isBabelArk && publicPrices && row.id.trim()" :view="moneyView"
              :model-id="row.id.trim()" :prices="publicPrices.prices" />
            <p v-if="presetFor(row)?.description" class="fit">{{ presetFor(row)?.description }}</p>
            <details class="model-options">
              <summary>能力与提问建议</summary>
              <div class="model-options-body">
                <label>选型策略<select v-model="row.profile" @change="changeProfile(row)">
                  <option v-for="(name, profile) in profiles" :key="profile" :value="profile">{{ name }}</option>
                </select></label>
                <fieldset class="abilities"><legend>可接任务</legend><label v-for="role in availableRoles(row.profile)" :key="role">
                  <input v-model="row.roles" type="checkbox" :value="role">{{ roles[role] }}</label>
                </fieldset>
              </div>
              <p v-if="presetFor(row)?.guidance" class="muted">{{ presetFor(row)?.guidance }}</p>
            </details>
          </article>
          <div class="actions"><button type="submit" class="btn primary">保存配置</button><span role="status" class="muted">{{ notice }}</span></div>
        </fieldset>
      </form>
        </section>
      </div>
      <template v-else>
        <div ref="historyPanel" class="chat-scroll" role="region" aria-label="对话记录" tabindex="0" @scroll.passive="trackScroll">
          <div v-if="!activeConversation.turns.length" class="welcome">
            <div class="welcome-hero">
              <div><h1>今天，想完成什么？</h1>
                <p>把任务交给助手，一起写作、分析和开发。</p>
              </div>
              <ChatVisual class="welcome-visual" />
            </div>
            <div class="suggestions">
              <button v-for="item in suggestions" :key="item.name" type="button" class="suggestion" @click="fillMessage(examples[item.name])">
                <span class="suggestion-icon" :class="item.color"><ChatIcon :name="item.icon" :size="19" /></span>
                <ChatIcon name="diagonal" class="suggestion-arrow" :size="14" />
                <strong>{{ item.name }}</strong><small>{{ item.description }}</small>
              </button>
            </div>
          </div>
          <div v-else class="thread">
            <article v-for="turn in activeConversation.turns" :key="turn.id" class="conversation-turn" :data-status="turn.status">
              <div class="message user-message">
                <div class="speaker"><strong>你</strong><time :datetime="new Date(turn.createdAt).toISOString()">{{ turnTime(turn.createdAt) }}</time></div>
                <p class="bubble">{{ turn.user }}</p>
              </div>
              <div class="message assistant-message">
                <div class="speaker"><span class="assistant-mark"><ChatIcon name="brand" :size="18" /></span><strong>协作助手</strong>
                  <span v-if="turn.status === 'preview'" class="turn-kind">分流预览</span><span v-else-if="turn.status === 'failed'" class="turn-kind failed">运行中止</span>
                </div>
                <div class="reply-body">
                  <p v-if="turn.status === 'running'" class="phase"><span class="pulse"></span>{{ turn.id === runningTurn ? phase : '正在处理' }}
                    <span v-if="turn.id === runningTurn && liveStep && !timing.directReply"> · {{ liveStep.chapter || liveStep.task }}</span>
                  </p>
                  <ConversationProgress :entries="turn.id === runningTurn ? progress : turn.detail?.progress" :running="turn.id === runningTurn" />
                  <ConversationReply v-if="turn.assistant && turn.status === 'complete'" :answer="turn.assistant"
                    :conversation-id="activeConversation.id" :turn-id="turn.id" />
                  <div v-else-if="turn.assistant" class="assistant-text">{{ turn.assistant }}</div>
                  <div v-else-if="turn.id === runningTurn && liveReply" class="assistant-text">{{ liveReply }}</div>
                  <ConversationRunDetails v-if="turn.detail || (turn.id === runningTurn && steps.length)"
                    :conversation-id="activeConversation.id" :turn-id="turn.id"
                    :detail="turn.detail || runDetail" :assistant="turn.assistant" :view="moneyView" :model-ids="modelIds" @open-model="openModelRow" />
                  <button v-if="turn.status === 'preview' || turn.status === 'failed'" class="refill" type="button" :disabled="busy" @click="fillMessage(activeConversation.turns.find(item => item.id === turn.retryOf)?.user || turn.user)">
                    <ChatIcon name="redo" :size="13" />重新填入
                  </button>
                </div>
              </div>
            </article>
          </div>
        </div>
        <footer class="composer-dock">
          <form class="composer" @submit.prevent="start">
            <textarea ref="taskInput" v-model="task" rows="2" maxlength="4000" aria-label="任务内容"
              :placeholder="activeConversation.turns.length ? '继续这个对话…' : '输入任务，或直接向助手提问…'" @keydown="onComposerKey"></textarea>
            <div class="composer-toolbar">
              <div class="composer-options">
                <label class="select-tool"><ChatIcon name="device" :size="15" />
                  <select :value="modelReady ? planner : ''" aria-label="本地规划模型" :disabled="busy || !!loadingModel" @change="choosePlanner">
                    <option v-if="!modelReady" value="" disabled>{{ loadingModel ? '加载 ' + loadingModel.toUpperCase() + '…' : '选择模型' }}</option>
                    <option v-for="id in ['0.8b', '2b', '4b']" :key="id" :value="id">Qwen3.5-{{ id.toUpperCase() }}</option>
                  </select><ChatIcon name="chevron" :size="13" />
                </label>
                <label class="select-tool mode-tool"><select v-model="mode" aria-label="执行方式" :disabled="busy">
                  <option v-for="(name, value) in modeNames" :key="value" :value="value">{{ name }}</option>
                </select><ChatIcon name="chevron" :size="13" /></label>
                <RelayModelPicker v-if="usesRelay" v-model="relayModelIds" :options="relayOptions" :busy="busy" :hybrid="mode === 'hybrid'" />
                <details ref="sampleMenu" class="sample-menu">
                  <summary aria-label="任务示例" title="任务示例"><ChatIcon name="ideas" :size="16" /><span>示例</span></summary>
                  <div class="sample-popover">
                    <button v-for="(content, name) in examples" :key="name" type="button" @click="fillMessage(content)">{{ name }}</button>
                  </div>
                </details>
              </div>
              <button type="submit" class="send" aria-label="发送消息" :disabled="!modelReady || busy || !task.trim() || !!selectionIssue"><ChatIcon name="arrow" :size="16" /><span>发送</span></button>
            </div>
          </form>
          <div class="composer-note">
            <span v-if="loadingModel" role="status">正在加载 Qwen3.5-{{ loadingModel.toUpperCase() }}，可以先输入消息</span>
            <span v-else-if="modelIssue" role="alert">{{ modelIssue }} <button type="button" class="settings-link" @click="activateModel(requestedModel)">重新启用 {{ requestedModel.toUpperCase() }}</button></span>
            <span v-else-if="selectionIssue" class="selection-issue" role="alert">{{ selectionIssue }}</span>
            <span v-else><i></i>本地模型已就绪 · {{ footerText }}<template v-if="contextCount"> · 可参考 {{ contextCount }} 轮对话</template></span>
            <span class="shortcut">Enter 发送<span> · </span>Shift + Enter 换行</span>
          </div>
          <span class="visually-hidden" role="status">{{ phase }}</span>
        </footer>
      </template>
    </section>
  </div>
</template>

<style scoped>
.currency-select { margin-left: auto; flex-shrink: 0; width: auto; min-width: 75px; color: #42574c; background: white; border: 1px solid #dbe1d8; border-radius: 7px; padding: 5px; font: inherit; font-size: 12px; cursor: pointer; }
.currency-select + .header-action { margin-left: 0; }
.currency-status { margin: 0; padding: 7px 16px; color: #735517; background: #fff9e8; font-size: 12px; }
.config-card fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
.config-card label, .config-card legend { font-size: 12px; font-weight: 600; }
.config-card input:not([type=checkbox]), .config-card select { display: block; width: 100%; font: inherit; font-size: 14px; font-weight: 400; margin-top: 5px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; background: white; color: var(--text); }
.actions { margin-top: 16px; align-items: flex-end; }
.fields { display: grid; grid-template-columns: 2fr 1.6fr 1fr; gap: 14px; }
.muted { color: var(--muted); font-size: 12px; }
p.muted { margin: 10px 0 0; }
.section-title { margin-top: 25px; }
.row-between h3 { margin: 0; }
.settings-link { padding: 0 3px; font: inherit; color: var(--primary); background: none; border: 0; text-decoration: underline; cursor: pointer; }
.model-entry { padding: 14px 0; border-bottom: 1px solid var(--border); }
.model-row { display: grid; grid-template-columns: minmax(200px,2.4fr) minmax(76px,1fr) minmax(76px,1fr) auto; gap: 12px; align-items: end; }
.image-row { grid-template-columns: minmax(190px,2fr) repeat(3,minmax(80px,1fr)) auto; }
.price-reference { display: flex; align-items: baseline; gap: 4px 12px; flex-wrap: wrap; font-size: 12px; margin: 6px 0; }
.price-reference a { color: var(--primary); }
.price-reference button:disabled { opacity: .5; cursor: default; }
.model-correction { margin-top: 8px; padding: 8px 12px; border-left: 3px solid var(--primary); background: var(--bg); font-size: 13px; }
.model-correction p { margin: 0; }
.model-check { margin-top: 8px; font-size: 12px; }
.media-note { grid-column: span 2; align-self: center; color: var(--muted); font-size: 12px; }
.fit { margin: 7px 0 0; }
.model-options { margin-top: 6px; font-size: 12px; }
.model-options summary { color: var(--primary); width: fit-content; cursor: pointer; }
.model-options-body { gap: 24px; align-items: flex-end; margin-top: 8px; }
.abilities label { display: inline-flex; align-items: center; margin: 5px 4px 5px 0; font-weight: 400; }

@media(max-width: 900px) { .fields, .model-row { grid-template-columns: repeat(2,minmax(0,1fr)); } .media-note { grid-column: auto; } }
@media(max-width: 650px) { .fields, .model-row { grid-template-columns: 1fr; } }
</style>
<style scoped src="./ChatRoom.css"></style>
