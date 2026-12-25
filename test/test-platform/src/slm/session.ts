// 浏览器内 SLM 的共享会话：整个前端只加载一次模型，多个视图（编排 / 归因 / 运行）共用。
//
// 重要：重型模型对象（transformers.js 的 model / tokenizer / processor）不能放进 Vue reactive——
// reactive 会深度代理它们，破坏库内部的状态机与函数调用。因此用模块级变量保存模型本体，
// reactive 只持有 UI 状态（全部为原始值），视图通过 getLoadedModel() 拿到真实模型。
import { reactive } from 'vue'
import { loadSlmModel, SLM_MODELS, type LoadedModel, type SlmModelOption } from './engine'

let model: LoadedModel | null = null

export const slmSession = reactive({
  modelId: SLM_MODELS[0].id,
  device: 'webgpu' as 'webgpu' | 'wasm',
  /** 是否已加载可用模型（reactive 镜像，非模型本体） */
  loaded: false,
  loading: false,
  statusText: '未加载模型',
  statusKind: 'info' as 'info' | 'ok' | 'err' | 'warn',
  progressPct: null as number | null,
  progressFile: '',
})

export function getLoadedModel(): LoadedModel | null {
  return model
}

export async function loadSlm(): Promise<void> {
  if (slmSession.loading || model) return
  const opt = SLM_MODELS.find((m) => m.id === slmSession.modelId) as SlmModelOption
  slmSession.loading = true
  slmSession.progressPct = 0
  slmSession.progressFile = ''
  slmSession.statusKind = 'info'
  slmSession.statusText = `正在加载 ${opt.label}（${slmSession.device} / q4f16）…`
  try {
    model = await loadSlmModel(opt, slmSession.device, (pct, file) => {
      slmSession.progressPct = Math.round(pct)
      slmSession.progressFile = file
    })
    slmSession.loaded = true
    slmSession.statusKind = 'ok'
    slmSession.statusText = `模型已就绪：${opt.label}（${slmSession.device}）`
  } catch (e) {
    slmSession.statusKind = 'err'
    slmSession.statusText = '加载失败：' + (e instanceof Error ? e.message : String(e))
  } finally {
    slmSession.loading = false
    slmSession.progressPct = null
  }
}

export async function unloadSlm(): Promise<void> {
  if (model) {
    try {
      await model.dispose()
    } catch {
      /* ignore */
    }
    model = null
  }
  slmSession.loaded = false
  slmSession.statusKind = 'info'
  slmSession.statusText = '已卸载，显存已释放。'
}
