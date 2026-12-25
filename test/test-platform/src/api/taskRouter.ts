export const roles = { text: '文本', code: '代码', analysis: '分析', image: '图片', video: '视频' } as const
export type Role = keyof typeof roles
export const profiles = {
  general: '通用模型', fable: 'Fable · 构思与方案', opus: 'Opus · 复杂排错与评审',
  sonnet: 'Sonnet · 日常开发', deepseek: 'DeepSeek · 编程与文本',
  flare: 'Flare · 创意草图', sunburst: 'Sunburst · 商品与营销视觉', seedance: 'Seedance · 短视频',
} as const
export type Profile = keyof typeof profiles
export type Executor = 'local' | 'relay'
export interface ModelRow {
  id: string
  roles: Role[]
  profile?: Profile
  description?: string
  guidance?: string
  input_per_million: number | '' | null
  output_per_million: number | '' | null
  image_reserve_cny?: number | '' | null
}
export interface HistoryPair { user: string; assistant: string; pendingLocalImage?: true }
export interface RunRequest {
  requireReady?: boolean
  task: string
  history?: HistoryPair[]
  planner: string
  mode: 'preview' | 'local' | 'hybrid' | 'relay'
  baseUrl: string
  key: string
  budget: number | ''
  catalog: ModelRow[]
  /** 手动选中的完整中转模型 ID。省略时使用整个目录自动分配。 */
  relayModelIds?: string[]
}

export class ModelNotReadyError extends Error {}

export async function prepareLocalModel(planner: string, signal: AbortSignal, existingOnly = false): Promise<string | null> {
  const res = await fetch('/api/task-router/prepare', { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planner, existingOnly }) })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '未能连接本地执行器')
  return data.readyModel
}
export interface Step {
  role: Role
  task: string
  deps: number[]
  intent?: string
  complexity?: 'routine' | 'complex'
  scope?: 'narrow' | 'broad'
  verification?: string
  chapter?: string
  hybridExecutor?: Executor
  hybridReason?: string
}
export interface DocumentOutline { title: string; chapters: string[]; brief?: string }
export interface DocumentResult { title: string; content: string }
interface ModelVisibility { listed: boolean; availableImageModels: string[] }

/** 只向本机接口提交当前配置，用密钥读取 BabelArk 的可见模型目录。 */
export async function checkModelVisibility(request: { baseUrl: string; key: string; model: string }, signal: AbortSignal): Promise<ModelVisibility> {
  const response = await fetch('/api/task-router/check-model', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error || `模型目录查询返回 HTTP ${response.status}`)
  if (typeof body?.listed !== 'boolean' || !Array.isArray(body.availableImageModels) ||
      !body.availableImageModels.every((id: unknown) => typeof id === 'string')) throw new Error('模型目录格式异常，请重新查询')
  return body
}

interface StepBilling { usage: [number, number] | null; charge: string; estimated: boolean; total: string }
type RunEvent =
  | { type: 'phase' | 'error'; message: string }
  | { type: 'modelReady'; loadSeconds: number; reused: boolean }
  | { type: 'plan'; steps: Step[]; directReply?: boolean; planningSeconds?: number; document?: DocumentOutline }
  | ({ type: 'documentResult' } & DocumentResult)
  | { type: 'route'; number: number; executor?: Executor; model: string; estimate: string | null; reason: string; verification: string; promptGuide: string }
  | { type: 'start'; number: number }
  | { type: 'replyDelta'; number: number; text: string }
  | { type: 'replyDeltaReset'; number: number }
  | { type: 'fallback'; number: number; message: string; partialAnswer?: string; outputLimit?: number }
  | ({ type: 'result'; number: number; answer: string; image?: { url: string } } & StepBilling)
  | ({ type: 'failed'; number: number; message: string; partialAnswer?: string; outputLimit?: number } & Partial<StepBilling>)
  | { type: 'complete'; replySeconds?: number }

/** GPU 和中转密钥仅交给本机同源接口。逐行事件可跨多个网络分块。 */
export async function runTask(request: RunRequest, signal: AbortSignal, receive: (event: RunEvent) => void) {
  const response = await fetch('/api/task-router/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request), signal,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    if (body.code === 'model_not_ready') throw new ModelNotReadyError(body.error)
    throw new Error(body.error || `接口返回 HTTP ${response.status}`)
  }
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    throw new Error('未连接本机分流服务，请通过测试台的 npm run dev 或 npm run preview 打开页面')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  // 图片可能以较长的 Base64 行返回，只在一整行到齐时合并。
  const pending: string[] = []
  let complete = false
  let failure: string | undefined
  try {
    while (true) {
      const { value, done } = await reader.read()
      const lines = decoder.decode(value, { stream: !done }).split('\n')
      const tail = done ? '' : lines.pop()
      for (const part of lines) {
        pending.push(part)
        const line = pending.join('')
        pending.length = 0
        if (!line.trim()) continue
        const event = JSON.parse(line) as RunEvent
        if (event.type === 'error') {
          // 服务端关闭流时才释放 GPU 执行槽，等到这时再让页面接受下一次提交。
          failure = event.message || '执行失败'
          continue
        }
        receive(event)
        if (event.type === 'complete') complete = true
      }
      if (tail) pending.push(tail)
      if (done) break
    }
    if (failure) throw new Error(failure)
    if (!complete) throw new Error('执行连接提前结束，请核对已发出的调用')
  } finally {
    reader.releaseLock()
  }
}
