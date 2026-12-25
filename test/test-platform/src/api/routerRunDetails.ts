import type { DocumentOutline, DocumentResult, Executor, RunRequest, Step } from './taskRouter'

export interface RunStep extends Step {
  state: string
  executor?: Executor
  started?: boolean
  model?: string
  deniedRowKey?: number
  fallback?: { localModel: string; localReason?: string; message: string; partialAnswer?: string; outputLimit?: number }
  estimate?: string | null
  reason?: string
  promptGuide?: string
  answer?: string
  imageUrl?: string
  imageError?: string
  partialAnswer?: string
  outputLimit?: number
  usage?: [number, number] | null
  charge?: string
  estimated?: boolean
  error?: string
}

export interface RunTiming {
  elapsedSeconds?: number
  loadSeconds?: number
  modelReused?: boolean
  directReply?: boolean
  firstTextSeconds?: number
  replySeconds?: number
  planningSeconds?: number
}

export interface RunDetail extends RunTiming {
  mode: RunRequest['mode']
  planner: string
  total: string
  outline?: DocumentOutline
  documentResult?: DocumentResult
  steps: RunStep[]
  progress?: { seconds: number; message: string }[]
}

export function textOnly(text: string, secret = '') {
  const safe = secret ? text.replaceAll(secret, '••••') : text
  return safe.replace(/data:[\w.+/-]+(?:;[\w=.+-]+)*;base64,[A-Za-z0-9+/=]+/gi, '〔已省略文件数据〕')
}

const stepTextFields = [
  'model', 'reason', 'promptGuide', 'answer', 'error', 'imageError', 'partialAnswer', 'chapter',
  'hybridReason', 'verification', 'intent', 'charge', 'estimate',
] as const

/** 拷贝执行界面实际使用的字段。请求配置和凭据不属于聊天记录。 */
export function snapshotRunDetail(raw: RunDetail, secret = ''): RunDetail {
  const clean = (value: string) => textOnly(value, secret)
  const steps = raw.steps.map(source => {
    const step: RunStep = { role: source.role, task: clean(source.task), state: clean(source.state), deps: [...source.deps] }
    for (const key of stepTextFields) {
      const value = source[key]
      if (typeof value === 'string') step[key] = clean(value)
    }
    if (source.usage) step.usage = [source.usage[0], source.usage[1]]
    step.scope = source.scope
    step.complexity = source.complexity
    step.executor = source.executor
    step.hybridExecutor = source.hybridExecutor
    step.started = source.started
    step.estimated = source.estimated
    step.deniedRowKey = source.deniedRowKey
    step.outputLimit = source.outputLimit
    step.imageUrl = source.imageUrl
    if (source.fallback) {
      const f = source.fallback
      step.fallback = { localModel: clean(f.localModel), message: clean(f.message), localReason: f.localReason && clean(f.localReason),
        partialAnswer: f.partialAnswer && clean(f.partialAnswer), outputLimit: f.outputLimit }
    }
    return step
  })
  const detail: RunDetail = { mode: raw.mode, planner: clean(raw.planner), total: raw.total, steps }
  if (Array.isArray(raw.progress)) detail.progress = raw.progress.filter(item => item &&
    Number.isFinite(item.seconds) && item.seconds >= 0 && typeof item.message === 'string')
    .map(item => ({ seconds: item.seconds, message: clean(item.message) }))
  for (const field of ['elapsedSeconds', 'loadSeconds', 'firstTextSeconds', 'replySeconds', 'planningSeconds'] as const) {
    const value = raw[field]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) detail[field] = value
  }
  if (typeof raw.modelReused === 'boolean') detail.modelReused = raw.modelReused
  if (raw.directReply === true) detail.directReply = true
  if (raw.outline) detail.outline = { title: clean(raw.outline.title), brief: raw.outline.brief && clean(raw.outline.brief),
    chapters: raw.outline.chapters.map(clean) }
  if (raw.documentResult) detail.documentResult = { title: clean(raw.documentResult.title), content: clean(raw.documentResult.content) }
  return detail
}

type StoredStep = Omit<RunStep, 'imageUrl'> & { answerRange?: [number, number] }
type StoredDetail = Omit<RunDetail, 'steps'> & { steps: StoredStep[]; documentTitle?: string }

export function packRunDetail(detail: RunDetail, assistant: string): StoredDetail {
  const steps = detail.steps.map(({ imageUrl, ...fields }): StoredStep => {
    const step: StoredStep = { ...fields }
    // 原图单独存入 IndexedDB，文字记录中不写入 Base64 或带签名的链接。
    const start = step.answer ? assistant.indexOf(step.answer) : -1
    if (start >= 0 && step.answer) {
      step.answerRange = [start, step.answer.length]
      delete step.answer
    }
    return step
  })
  const stored: StoredDetail = { ...detail, steps }
  if (detail.documentResult?.content === assistant) {
    stored.documentTitle = detail.documentResult.title
    delete stored.documentResult
  }
  return stored
}

export function readRunDetail(raw: StoredDetail | undefined, assistant: string): RunDetail | undefined {
  if (!raw || !['local', 'relay', 'preview', 'hybrid'].includes(raw.mode) || typeof raw.planner !== 'string'
    || typeof raw.total !== 'string' || !Number.isFinite(Number(raw.total))
    || (raw.planningSeconds !== undefined && !Number.isFinite(raw.planningSeconds)) || !Array.isArray(raw.steps)) return
  try {
    const steps = raw.steps.map(step => {
      if (!['text', 'code', 'analysis', 'image', 'video'].includes(step.role) || !Array.isArray(step.deps)) throw new Error()
      const value = { ...step, imageUrl: undefined }
      if (value.imageError === '此轮生成过图片。原图仅在生成时的页面中提供。') delete value.imageError
      if (step.answerRange) {
        const [offset, size] = step.answerRange
        if (!Number.isInteger(offset) || !Number.isInteger(size) || offset < 0 || size < 0 || offset + size > assistant.length) throw new Error()
        value.answer = assistant.slice(offset, offset + size)
      }
      return value
    })
    return snapshotRunDetail({ ...raw, steps, documentResult: raw.documentTitle === undefined
      ? raw.documentResult : { title: raw.documentTitle, content: assistant } })
  } catch {
    // 可选详情损坏时，仍显示原有的用户问题和助手正文。
    return undefined
  }
}

