// @ts-nocheck
/* transformers.js 动态导入（来源：browser/index.html 1590-1626）

   与单文件版的唯一结构差异：原来的「顶层 await import(CDN)」改成了 loadTF() 异步函数，
   由 boot() 触发但不阻塞挂载。原因：Vite 模式下 #app 是空壳，要等 CDN 导入完才挂载的话，
   CDN 不通时连页面骨架都没有了 —— 那正好违背了下面这段注释里
   「CDN 不通时页面骨架仍然完整可用」的设计初衷。
   语义等价点：needTF() 闸门照旧把关「加载模型 / 推理」；MODEL_CLASSES / env 配置照旧
   在导入成功后立即就位。 */
import { setStatus } from "./dom";

let TF_LOADING = false;
let TF_FAILED = false;
export let TF_READY = false;

export let env, AutoProcessor, AutoTokenizer, AutoModelForCausalLM, AutoModelForImageTextToText,
    Qwen3_5ForConditionalGeneration, Lfm2VlForConditionalGeneration,
    RawImage, TextStreamer, Tensor, cat, InterruptableStoppingCriteria;

export let MODEL_CLASSES = { qwen3_5: undefined, lfm2_vl: undefined };

// 并发调用共享同一个 promise：boot 在后台起一次，loader 里再 await 一次时拿到的就是
// 「这一次加载」，会真的等到它落定 —— 而不是立刻返回。
// （旧写法 `if (TF_READY || TF_LOADING) return;` 会让后续 await 在加载中时形同空转，
//   于是"等它下完再继续"这件事根本做不到 —— 只能弹一句"请稍候再试"然后什么都不干。）
let TF_PROMISE = null;
export function loadTF() {
  if (TF_PROMISE) return TF_PROMISE;
  TF_PROMISE = (async () => {
  if (TF_READY || TF_LOADING) return;
  TF_LOADING = true;
  try {
    const TF = await import(/* @vite-ignore */ "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0");
    ({ env, AutoProcessor, AutoTokenizer, AutoModelForCausalLM, AutoModelForImageTextToText,
       Qwen3_5ForConditionalGeneration, Lfm2VlForConditionalGeneration,
       RawImage, TextStreamer, Tensor, cat, InterruptableStoppingCriteria } = TF);
    MODEL_CLASSES = {
      qwen3_5: Qwen3_5ForConditionalGeneration,
      lfm2_vl: Lfm2VlForConditionalGeneration,
    };
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.useBrowserCache = true;
    env.backends.onnx.wasm.numThreads = Math.max(1, Math.min(16, navigator.hardwareConcurrency || 4));
    TF_READY = true;
  } catch (e) {
    TF_FAILED = true;
    console.error("transformers.js 加载失败：", e);
  } finally {
    TF_LOADING = false;
  }
  })();
  return TF_PROMISE;
}

// 需要 transformers.js 的动作统一走这个闸门
export function needTF(node) {
  if (TF_READY) return true;
  // 还在下载中就别说"取不到"——那会把一次正常的慢加载误导成网络故障
  setStatus(node, TF_LOADING ? "info" : "err", TF_LOADING
    ? "正在从 CDN 加载 transformers.js，请稍候再试。"
    : "加载不到 transformers.js —— 本页把推理库放在 CDN（jsdelivr）上，当前网络取不到。\n" +
      "页面骨架（模型清单 / 档位 / 主题 / 图表）不受影响，但「加载模型」与「推理」不可用。\n" +
      "排查：换个网络或代理重试；或把库下载到本机改成本地路径。");
  return false;
}
