// @ts-nocheck
/* 运行环境预检：在用户点「加载模型」之前就说清楚本机后端能不能跑。

   为什么需要它：本机 12 个 ONNX 模型全部是 q4f16 / q4 块量化档，
   只有 WebGPU EP 带 GatherBlockQuantized 内核；WASM 后端没有这个算子。
   在拿不到 WebGPU 适配器的环境（预览面板 / 无头浏览器 / 无独显机器）里，
   12 个模型点下去必失败，且失败信息很长很吓人。与其让用户逐个试，
   不如启动时探一次，把结论摆在「运行环境」卡片上。

   注意：探测只读取能力、不修改 #device 的 value —— 历史验收脚本会显式设置设备，
   自动改值会让「我明明选了 WASM」的断言失真。 */
import { $, setStatus } from "./dom";
import { selected } from "./state";

export const PREFLIGHT = { webgpu: null, wasmThreads: false, checked: false };

export function paintPreflight() {
  const box = $("envProbe");
  if (!box || PREFLIGHT.webgpu === null) return;
  // 抠图模型是单文件 ONNX，在「抠图 / 透明 PNG」面板走 onnxruntime-web WASM，
  // 不依赖 WebGPU 块量化内核；沿用对话模型的预检文案会误导用户。
  if (selected && selected.type === "image-matting") {
    setStatus(box, "ok",
      "抠图模型走 onnxruntime-web（WASM），在「抠图 / 透明 PNG」面板上传图片即可推理，无需点「加载模型」。");
    return;
  }
  if (PREFLIGHT.webgpu) {
    setStatus(box, "ok",
      "运行环境预检：WebGPU 适配器可用 ✓\n本机模型是块量化档（q4f16 / q4），只有 WebGPU 带对应内核，可以直接加载。");
  } else {
    const isoHint = PREFLIGHT.wasmThreads ? "" : "（当前页面未开启跨源隔离，WASM 只能单线程）";
    setStatus(box, "warn",
      "运行环境预检：没有可用的 WebGPU 适配器 ⚠\n" +
      "本机 12 个模型都是块量化档（q4f16 / q4），只有 WebGPU 带 GatherBlockQuantized 内核，" +
      "WASM 后端不支持，切过去也一样加载失败 " + isoHint + "。\n" +
      "→ 若要用浏览器真推理，请用带显卡的桌面 Chrome / Edge 直接打开本页；\n" +
      "→ 当前环境可正常浏览模型清单 / 参数 / 图表，推理请走 Node 或 Python 通道。");
  }
}

export async function runPreflight() {
  if (PREFLIGHT.checked) return PREFLIGHT;
  PREFLIGHT.checked = true;
  PREFLIGHT.wasmThreads = !!globalThis.crossOriginIsolated;

  let adapter = null;
  try {
    if (navigator.gpu) adapter = await navigator.gpu.requestAdapter();
  } catch {}
  PREFLIGHT.webgpu = !!adapter;

  paintPreflight();
  return PREFLIGHT;
}
