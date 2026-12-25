import { computed, getCurrentScope, onScopeDispose, ref } from 'vue'
import type { HistoryPair } from './taskRouter'
import { packRunDetail, readRunDetail, snapshotRunDetail, textOnly, type RunDetail } from './routerRunDetails.ts'

type TurnStatus = 'running' | 'complete' | 'preview' | 'failed'
export interface ConversationTurn extends HistoryPair {
  id: string
  retryOf?: string
  createdAt: number
  status: TurnStatus
  detail?: RunDetail
}
export interface RouterConversation {
  id: string
  title: string
  turns: ConversationTurn[]
}

const prefix = 'slm.task-router.conversations.v1.'
const turnPrefix = prefix + 'turn.'
const selectionKey = prefix + 'selected'
export function savedReply(conversationId: string, turnId: string): string {
  if (![conversationId, turnId].every(id => /^[a-f0-9]{32}$/.test(id))) return ''
  try {
    const record = JSON.parse(localStorage.getItem(turnPrefix + conversationId + '.' + turnId) || 'null')
    return record?.status === 'complete' && typeof record.assistant === 'string' ? record.assistant : ''
  } catch { return '' }
}
const emptyConversation = (id: string): RouterConversation => ({ id, title: '新对话', turns: [] })
const maxHistoryChars = 6000
const maxHistoryTurns = 6
const previewLabel = '【分流预览，步骤尚未执行】\n'
const localImageBlocked = '本地模型只能处理文本，图片生成请选择混合执行或中转站执行。已展示模型推荐，所有步骤均未派发。'
const retryCommand = /^(?:请|帮我)?(?:重新(?:试(?:一[次下])?|生成|执行)|重试(?:一[次下])?|再试(?:一[次下]|试)?|再来一次)(?:吧|啊)?[。！!\s]*$/u
const configNotice = /^(?:我)?(?:配置|设置|预算|模型|密钥)?(?:已(?:经)?|刚刚?)?(?:调整|修改|设置|配置|切换|改|换)(?:好|完)?了(?:配置|设置|预算|模型|密钥)?[。！!\s]*$/u
const modeNotice = /^(?:我)?(?:现在)?(?:已经|刚刚|已|刚)?(?:打开|开启|启用|切换|选择|切|选|开)(?:了|成|到|为)?(?:混合|中转站?)(?:执行)?(?:模式)?了?[。！!\s]*$/u

function isRetryCommand(message: string) {
  const clauses = message.trim().split(/[，,。]+/u).map(part => part.trim()).filter(Boolean)
  return (clauses.length === 1 || (clauses.length === 2 && configNotice.test(clauses[0]))) &&
    retryCommand.test(clauses[clauses.length - 1] ?? '')
}

function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

function excerpt(chars: string[], limit: number) {
  if (chars.length <= limit) return chars.join('')
  const head = Math.ceil((limit - 1) / 2)
  return chars.slice(0, head).join('') + '…' + chars.slice(chars.length - (limit - 1 - head)).join('')
}

function contextFor(turns: ConversationTurn[]): HistoryPair[] {
  const history: HistoryPair[] = []
  let remaining = maxHistoryChars
  let newerAttempt = false
  for (let i = turns.length - 1; i >= 0 && history.length < maxHistoryTurns && remaining > 1; i--) {
    const turn = turns[i]
    if (turn.status === 'running' || !turn.user.trim() || !turn.assistant.trim()) continue
    const plan = turn.detail
    const blocked = turn.status === 'failed' && (plan ? plan.mode === 'local' &&
      plan.steps.some(step => step.role === 'image') &&
      plan.steps.every(step => step.role !== 'video' && !step.started && step.state === '未派发')
      : turn.assistant === localImageBlocked)
    const pending = blocked && !newerAttempt
    if (turn.status === 'failed' || turn.detail?.steps.some(step => step.role === 'image')) newerAttempt = true
    const source = turn.retryOf && turns.find(item => item.id === turn.retryOf)
    const user = Array.from(source ? source.user : turn.user)
    const assistant = Array.from(turn.status === 'failed'
      ? (blocked ? '本地执行未派发图片任务。' : '此轮未取得完整结果。') : turn.assistant)
    // 先给预览标记留出空间。剩余空间过小时，整轮舍弃，避免截掉标记或只留下省略号。
    const label = turn.status === 'preview' ? previewLabel : ''
    const available = remaining - label.length
    if (available < Math.min(user.length, 2) + Math.min(assistant.length, 2)) break
    const userLimit = Math.min(user.length, Math.max(available - assistant.length, Math.floor(available / 2)))
    const reply = excerpt(assistant, available - userLimit)
    history.unshift({ user: excerpt(user, userLimit), assistant: label + reply,
      ...(pending && userLimit >= user.length ? { pendingLocalImage: true as const } : {}) })
    remaining = Math.max(0, available - user.length - assistant.length)
  }
  return history
}

type TurnReply = { status: Exclude<TurnStatus, 'running'>; assistant: string; detail?: RunDetail }

export function useRouterConversations() {
  const conversations = ref<RouterConversation[]>([])
  const storageError = ref('')
  const activeId = ref('')
  const activeConversation = computed(() => conversations.value.find(item => item.id === activeId.value)!)

  function ensureConversation(id: string) {
    const existing = conversations.value.find(item => item.id === id)
    if (existing) return existing
    conversations.value.unshift(emptyConversation(id))
    return conversations.value[0]
  }

  function applyTurn(conversationId: string, turn: ConversationTurn) {
    const conversation = ensureConversation(conversationId)
    const position = conversation.turns.findIndex(item => item.id === turn.id)
    if (position >= 0) conversation.turns[position] = turn
    else {
      conversation.turns.push(turn)
      conversation.turns.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    }
    const first = conversation.turns[0].user.replace(/\s+/g, ' ').trim()
    conversation.title = excerpt(Array.from(first), 28) || '新对话'
  }

  function readTurn(key: string, value: string, live = false) {
    try {
      const record = JSON.parse(value)
      const [conversationId, turnId] = key.slice(turnPrefix.length).split('.')
      if (!conversationId || !turnId || typeof record?.user !== 'string' || typeof record.assistant !== 'string' ||
        !Number.isFinite(record.createdAt) || !['complete', 'preview', 'failed', 'running'].includes(record.status)) {
        throw new Error()
      }
      // 重新打开页面后无法接回旧的执行流，保留其问题，避免把未收齐的回答当作记忆。
      const interrupted = record.status === 'running' && !live
      const assistant = interrupted ? '未收到此轮的最终结果。' : textOnly(record.assistant)
      applyTurn(conversationId, { id: turnId, createdAt: record.createdAt, user: textOnly(record.user),
        retryOf: typeof record.retryOf === 'string' ? record.retryOf : undefined,
        status: interrupted ? 'failed' : record.status, assistant, detail: readRunDetail(record.detail, assistant) })
    } catch {
      storageError.value = '部分对话记录无法读取。'
    }
  }

  // 各标签页独立选择会话，新开的入口可继续上次使用的对话。
  try { activeId.value = globalThis.sessionStorage?.getItem(selectionKey) || '' }
  catch { /* 浏览器禁用会话存储时，继续使用下方本地存储。 */ }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(turnPrefix)) {
        const value = localStorage.getItem(key)
        if (value !== null) readTurn(key, value)
      }
    }
    conversations.value.sort((a, b) => b.turns[b.turns.length - 1].createdAt - a.turns[a.turns.length - 1].createdAt)
    activeId.value ||= localStorage.getItem(selectionKey) || conversations.value[0]?.id || newId()
  } catch {
    storageError.value = '无法读取浏览器对话记录，本页仍可继续对话。'
    activeId.value ||= newId()
  }
  ensureConversation(activeId.value)
  function rememberInTab(id: string) {
    try { globalThis.sessionStorage?.setItem(selectionKey, id) }
    catch { /* 此标签页无法写入时，仍可从最近使用的入口恢复。 */ }
  }
  rememberInTab(activeId.value)

  function persist(key: string, value: string) {
    try {
      localStorage.setItem(key, value)
      return true
    } catch {
      storageError.value = '浏览器未能保存对话。请检查可用空间和存储权限，刷新后部分消息可能丢失。'
      return false
    }
  }

  function selectConversation(id: string) {
    if (!conversations.value.some(item => item.id === id)) return
    activeId.value = id
    conversations.value = conversations.value.filter(item => item.id === id || item.turns.length)
    rememberInTab(id)
    persist(selectionKey, id)
  }
  function newConversation() {
    if (activeConversation.value.turns.length) {
      const conversation = ensureConversation(newId())
      selectConversation(conversation.id)
    }
    return activeConversation.value.id
  }
  function historyFor(id: string) {
    return contextFor(conversations.value.find(item => item.id === id)?.turns ?? [])
  }
  function requestFor(id: string, message: string): { task: string; history: HistoryPair[]; retryOf?: string } {
    const turns = conversations.value.find(item => item.id === id)?.turns ?? []
    if (!isRetryCommand(message)) return { task: message, history: contextFor(turns) }
    for (let index = turns.length - 1; index >= 0; index--) {
      const turn = turns[index]
      if (turn.status === 'running') throw new Error('上一轮仍在执行，请等结果返回后再重试。')
      if (turn.status === 'failed' && turn.detail?.steps.some(step => step.state === '已完成')) {
        throw new Error('上一轮已有部分步骤完成。请指定需要重试的步骤，以免重复执行已完成的部分。')
      }
      if (turn.retryOf) {
        index = turns.findIndex(item => item.id === turn.retryOf)
        if (index < 0) break
      } else if (isRetryCommand(turn.user) || modeNotice.test(turn.user) || configNotice.test(turn.user)) continue
      const source = turns[index]
      return { task: source.user, history: contextFor(turns.slice(0, index)), retryOf: source.id }
    }
    throw new Error('当前对话还没有可重试的任务，请先发送任务内容。')
  }

  // 每轮独立保存，切换会话或从另一个标签页完成一轮时，不会覆盖其他轮次。
  function storeTurn(id: string, turn: ConversationTurn) {
    applyTurn(id, turn)
    const detail = turn.detail && packRunDetail(turn.detail, turn.assistant)
    const key = turnPrefix + id + '.' + turn.id
    const saved = persist(key, JSON.stringify({ ...turn, detail }))
    // 存储空间紧张时优先保住本轮回复，下次仍能继续追问。
    if (!saved && detail && persist(key, JSON.stringify({ ...turn, detail: undefined }))) {
      storageError.value = '对话文字已保存。浏览器可用空间不足，本轮执行详情仅在当前页面保留。'
    }
  }
  function beginTurn(id: string, user: string, retryOf?: string) {
    const conversation = conversations.value.find(item => item.id === id)
    if (!conversation) throw new Error('找不到要继续的对话')
    const last = conversation.turns[conversation.turns.length - 1]
    const turnId = newId()
    storeTurn(id, { id: turnId, createdAt: Math.max(Date.now(), (last?.createdAt ?? 0) + 1),
      user: textOnly(user), retryOf, assistant: '', status: 'running' })
    persist(selectionKey, activeId.value)
    return turnId
  }
  function finishTurn(id: string, turnId: string, reply: TurnReply, secret = '') {
    const turn = conversations.value.find(item => item.id === id)?.turns.find(item => item.id === turnId)
    if (!turn || turn.status !== 'running') return
    storeTurn(id, { ...turn, status: reply.status, assistant: textOnly(reply.assistant, secret),
      detail: reply.detail && snapshotRunDetail(reply.detail, secret) })
  }

  if (typeof window !== 'undefined' && getCurrentScope()) {
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === localStorage && event.key?.startsWith(turnPrefix) && event.newValue !== null) {
        readTurn(event.key, event.newValue, true)
      }
    }
    window.addEventListener('storage', onStorage)
    onScopeDispose(() => window.removeEventListener('storage', onStorage))
  }
  return { conversations, activeConversation, storageError, selectConversation, newConversation, historyFor, requestFor, beginTurn, finishTurn }
}
