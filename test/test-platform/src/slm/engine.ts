// 浏览器内 SLM 引擎：用 @huggingface/transformers（WebGPU）加载本地 ONNX 文本模型，生成测试计划。
// 复用 browser/ 推理应用已验证的模式（transformers.js 4.2.0，allowRemoteModels=false，dtype q4f16）。
// 库较大，动态 import，避免进入主包。
import type { Scenario, ProjectConfig, ReportCase } from '@/types'

export interface SlmModelOption {
  id: string
  /** 同源模型目录 URL（由本工程的 modelServe 中间件提供，对应 E:\SLM\model 下子目录） */
  url: string
  vision: boolean
  label: string
}

/** 可选模型（来自 E:\SLM\model 的本地 ONNX）。LFM2.5-2.6B 为纯文本，最适合做编排/计划。 */
export const SLM_MODELS: SlmModelOption[] = [
  {
    id: 'LFM2.5-2.6B-ONNX',
    url: '/models/Liquid/ONNX/LFM2.5-2.6B-ONNX',
    vision: false,
    label: 'LFM2.5-2.6B（纯文本，推荐）',
  },
  {
    id: 'Qwen3.5-2B-ONNX',
    url: '/models/Qwen/ONNX/Qwen3.5-2B-ONNX',
    vision: true,
    label: 'Qwen3.5-2B（视觉，可图）',
  },
]

export interface LoadedModel {
  option: SlmModelOption
  device: string
  tokenizer: any
  model: any
  processor: any
  dispose: () => Promise<void>
}

export interface ChatMsg {
  role: string
  content: string
}

export interface GenResult {
  text: string
  /** 生成是否在 max_new_tokens 处被截断 */
  truncated: boolean
  /** 实际生成的 token 数 */
  generated: number
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let TF: any = null

async function ensureTF(): Promise<any> {
  if (TF) return TF
  TF = await import('@huggingface/transformers')
  // 与浏览器推理应用一致：只走本地模型，不访问 HF hub
  TF.env.allowRemoteModels = false
  TF.env.allowLocalModels = true
  TF.env.useBrowserCache = true
  try {
    TF.env.backends.onnx.wasm.numThreads = Math.max(1, Math.min(16, navigator.hardwareConcurrency || 4))
  } catch {
    /* ignore */
  }
  return TF
}

export async function loadSlmModel(
  option: SlmModelOption,
  device: 'webgpu' | 'wasm',
  onProgress?: (pct: number, file: string) => void,
): Promise<LoadedModel> {
  const tf = await ensureTF()
  const files: Record<string, { loaded: number; total: number }> = {}
  let last = 0
  const progress = (p: any) => {
    if (!p || p.status !== 'progress' || !p.total) return
    files[p.file || p.name] = { loaded: p.loaded || 0, total: p.total }
    let loaded = 0
    let total = 0
    for (const k in files) {
      loaded += files[k].loaded
      total += files[k].total
    }
    const pct = total ? (loaded / total) * 100 : 0
    const now = performance.now()
    if (now - last > 150 && onProgress) {
      last = now
      onProgress(pct, p.file || p.name)
    }
  }

  const dtype = 'q4f16'
  let tokenizer: any
  let model: any
  let processor: any = null

  if (option.vision) {
    processor = await tf.AutoProcessor.from_pretrained(option.url, { progress_callback: progress })
    tokenizer = processor.tokenizer
    const Cls =
      tf.Qwen3_5ForConditionalGeneration && /qwen/i.test(option.id)
        ? tf.Qwen3_5ForConditionalGeneration
        : tf.AutoModelForImageTextToText
    model = await Cls.from_pretrained(option.url, { dtype, device, progress_callback: progress })
  } else {
    tokenizer = await tf.AutoTokenizer.from_pretrained(option.url, { progress_callback: progress })
    model = await tf.AutoModelForCausalLM.from_pretrained(option.url, {
      dtype,
      device,
      progress_callback: progress,
    })
  }

  return {
    option,
    device,
    tokenizer,
    model,
    processor,
    dispose: async () => {
      try {
        await model?.dispose?.()
      } catch {
        /* ignore */
      }
    },
  }
}

// 测试编排中心的系统提示（对应需求文档第 3.1 / 9 节：理解需求、拆解计划、选执行器/探针/断言）
// ★ 要求"压缩成单行 JSON"——带缩进的输出每两三个字符就吃一个 token，极易在 max_new_tokens 处截断。
const SYSTEM_PROMPT = `你是 SLM 跨端自动化测试平台的"测试编排中心"（对应需求文档第 3.1 / 9 节）。
你的职责：理解项目配置与场景，输出结构化测试计划。
你不直接替代执行器做真实动作，也不单独裁决核心业务数据（金额/状态等必须用接口、DOM、数据库等确定性证据判定）。
输出要求（必须全部满足）：
1. 只输出一个 JSON 对象，压缩成单行：不要换行、不要缩进、不要空格对齐、不要 markdown 代码块围栏、不要任何解释文字。
2. 结构固定为 {"summary":"...","steps":[{"side":"...","action":"..."}],"probes":[{"id":"...","type":"...","target":"...","action":"...","assert":"..."}],"assertions":[{"kind":"...","ref":"...","rule":"...","evidence_level":"..."}]}。
3. steps 的 side 取 c_side 或 b_side；probes 的 type 取 debounce|throttle|duplicate|network|data|permission|visual；assertions 的 kind 取 data|ui|interaction|permission|consistency，evidence_level 取 L1|L2|L3。
4. 控制篇幅：steps 不超过 8 条，probes 不超过 4 条，assertions 不超过 8 条，每条一句话。`

function fallbackChatML(messages: ChatMsg[]): string {
  // LFM2.5 的 chat template 含 {% generation %}，minijinja 不认 → 兜底手拼 ChatML（与 browser/infer.ts 同逻辑）
  let s = ''
  for (const m of messages) s += `<|im_start|>${m.role}\n${m.content}<|im_end|>\n`
  return s + '<|im_start|>assistant\n'
}

function buildPlanPrompt(scenario: Scenario, project: ProjectConfig | undefined): ChatMsg[] {
  const user =
    '项目配置：\n' +
    JSON.stringify(project ?? {}, null, 2) +
    '\n\n场景：\n' +
    JSON.stringify(scenario, null, 2) +
    '\n\n请基于以上生成测试计划（压缩单行 JSON）。'
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ]
}

async function toInputs(m: LoadedModel, promptText: string): Promise<any> {
  if (m.option.vision && m.processor) {
    // 纯文本请求走 processor 的 tokenizer 分支（与 browser/infer.ts 的无图路径一致）
    return m.processor.tokenizer(promptText, { return_tensors: 'pt' })
  }
  return m.tokenizer(promptText, { return_tensors: 'pt' })
}

/** 底层对话生成：返回全文 + 截断标记 + 生成 token 数 */
export async function chatGenerate(
  m: LoadedModel,
  messages: ChatMsg[],
  opts: { maxNewTokens?: number; onToken?: (t: string) => void } = {},
): Promise<GenResult> {
  const tf = TF
  const maxNewTokens = opts.maxNewTokens ?? 2048

  let promptText: string
  try {
    // Qwen3.5 默认开思考，思考链会把 max_new_tokens 吃光、正文一个字都没有（见 ../test/README.md 6.4 / 6.25）。
    // 这里显式关闭，保证测试计划 / 失败归因输出的是可解析的 JSON。
    const qwen = /qwen/i.test(m.option.id)
    promptText = m.tokenizer.apply_chat_template(messages, {
      add_generation_prompt: true,
      tokenize: false,
      ...(qwen ? { enable_thinking: false } : {}),
    } as any) as string
  } catch {
    promptText = fallbackChatML(messages)
  }

  const inputs = await toInputs(m, promptText)
  const inputLen = inputs.input_ids.dims[1]

  const streamer = new tf.TextStreamer(m.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: false,
    callback_function: (piece: string) => {
      if (opts.onToken) opts.onToken(piece)
    },
  })

  const genOpts: any = {
    ...inputs,
    max_new_tokens: maxNewTokens,
    streamer,
    do_sample: false,
    // 轻量重复惩罚：压复读回路的第一旋钮（与 browser/ 实测结论一致），贪心/采样都生效
    repetition_penalty: 1.05,
  }

  const out = await m.model.generate(genOpts)
  const generated = Math.max(0, out.dims[1] - inputLen)
  const allIds = Array.from(out.data as ArrayLike<number>, (x: number) => Number(x))
  const text = m.tokenizer.decode(allIds.slice(inputLen), { skip_special_tokens: true })
  return { text, truncated: generated >= maxNewTokens, generated }
}

/** 基于场景 + 项目配置，让本地模型产出结构化测试计划（JSON 字符串） */
export async function generatePlan(
  m: LoadedModel,
  scenario: Scenario,
  project: ProjectConfig | undefined,
  opts: { maxNewTokens?: number; onToken?: (t: string) => void } = {},
): Promise<GenResult> {
  return chatGenerate(m, buildPlanPrompt(scenario, project), opts)
}

/** 截断续写：把已输出的部分作为 assistant 消息回填，让模型从中断处继续（不重复已输出内容） */
export async function continuePlan(
  m: LoadedModel,
  scenario: Scenario,
  project: ProjectConfig | undefined,
  partial: string,
  opts: { maxNewTokens?: number; onToken?: (t: string) => void } = {},
): Promise<GenResult> {
  const messages = [
    ...buildPlanPrompt(scenario, project),
    { role: 'assistant', content: partial },
    {
      role: 'user',
      content:
        '你的上一条输出在中途被截断了。请从中断处继续输出剩余内容：不要重复任何已输出的字符，不要重新开始，不要输出解释，直接接着写完这个 JSON。',
    },
  ]
  return chatGenerate(m, messages, opts)
}

/** 尝试把模型输出的文本解析为计划对象；失败则原样返回文本 */
export function parsePlan(text: string): { ok: boolean; data?: any; raw: string } {
  const raw = text.trim()
  try {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      const json = raw.slice(start, end + 1)
      return { ok: true, data: JSON.parse(json), raw }
    }
  } catch {
    /* ignore */
  }
  return { ok: false, raw }
}

// 失败归因中心的系统提示（对应需求文档第 3.1 / 12 节：在确定性证据之上做机理级二次归因）
// 同样强制单行 JSON——避免缩进导致 token 浪费与截断。
const FAILURE_SYSTEM_PROMPT = `你是 SLM 跨端自动化测试平台的"失败归因中心"（对应需求文档第 3.1 / 12 节）。
给定一份失败用例报告（含失败断言、确定性证据、执行器已做的规则分类），请作为资深测试架构师做二次归因。
你不直接替代执行器的确定性判定，而是在其基础上补充机理分析与排查建议。
输出要求（必须全部满足）：
1. 只输出一个 JSON 对象，压缩成单行：不要换行、不要缩进、不要空格对齐、不要 markdown 代码块、不要解释文字。
2. 结构固定为 {"root_cause":"...","mechanism":"...","suspected_layers":["..."],"confidence":"high|medium|low","next_steps":["..."]}。
3. suspected_layers 用代码式层名（如 c_side_api / b_side_ui_formatting / payment_gateway / concurrency）；next_steps 不超过 5 条，每条一句可执行动作。`

/** SLM 二次归因的结果结构 */
export interface Attribution {
  root_cause: string
  mechanism: string
  suspected_layers: string[]
  confidence: 'high' | 'medium' | 'low'
  next_steps: string[]
}

/** 让本地模型对一条失败用例做二次归因（在确定性证据之上补充机理分析） */
export async function attributeFailure(
  m: LoadedModel,
  report: ReportCase,
  scenario: Scenario | undefined,
  opts: { maxNewTokens?: number; onToken?: (t: string) => void } = {},
): Promise<GenResult> {
  const evidence = report.failure ? JSON.stringify(report.failure.evidence) : '{}'
  const user =
    '失败用例：' +
    report.id +
    '（项目 ' +
    report.project +
    '，场景 ' +
    report.scenario +
    '）\n' +
    '执行器规则分类：\n' +
    JSON.stringify(report.failure?.classification ?? []) +
    '\n' +
    '确定性证据：\n' +
    evidence +
    '\n' +
    (scenario ? '场景步骤：\n' + JSON.stringify(scenario.steps) + '\n' : '') +
    '失败断言：\n' +
    JSON.stringify(report.assertions.filter((a) => a.result === 'fail')) +
    '\n\n请做二次归因（压缩单行 JSON）。'
  return chatGenerate(
    m,
    [
      { role: 'system', content: FAILURE_SYSTEM_PROMPT },
      { role: 'user', content: user },
    ],
    opts,
  )
}
