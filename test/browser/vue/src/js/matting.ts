// @ts-nocheck
/* 抠图 / 透明 PNG 面板：单文件 ONNX 前景分割
   与对话模型（transformers.js）完全解耦：这里用 onnxruntime-web 直接加载
   E:\SLM\model\Matting\ONNX\<模型>\<权重>.onnx，输出 alpha 掩码并合成透明 PNG。 */
import { $, setStatus } from "./dom";
import { selected } from "./state";

// 运行时随项目放在 public/ort/（来自本机 onnxruntime-web 1.26.0-dev），
// 由 8787 服务同源提供，不依赖外网 CDN。
const ORT_BASE = "/ort/";
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let ORT = null;
let ORT_PROMISE = null;
let busy = false;
let currentFile = null;
let resultUrl = null;
let originUrl = null;

function loadORT() {
  if (ORT_PROMISE) return ORT_PROMISE;
  ORT_PROMISE = (async () => {
    ORT = await import(/* @vite-ignore */ ORT_BASE + "ort.min.mjs");
    ORT.env.wasm.wasmPaths = ORT_BASE;
    // 多线程 WASM 需要 COOP/COEP 跨源隔离，当前 8787 服务未设置这些响应头，
    // 故仅在 crossOriginIsolated 时开启多线程，避免直接报 SharedArrayBuffer 不可用。
    ORT.env.wasm.numThreads = globalThis.crossOriginIsolated
      ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2)) : 1;
    return ORT;
  })();
  return ORT_PROMISE;
}

function releaseResult() {
  if (resultUrl) { URL.revokeObjectURL(resultUrl); resultUrl = null; }
  if (originUrl) { URL.revokeObjectURL(originUrl); originUrl = null; }
  $("btnMattingDownload").disabled = true;
}

export function releaseMatting() {
  releaseResult();
  currentFile = null;
  busy = false;
  if ($("mattingCanvas")) {
    const c = $("mattingCanvas");
    c.width = 1; c.height = 1;
    c.getContext("2d").clearRect(0, 0, 1, 1);
  }
  if ($("mattingOrigin")) $("mattingOrigin").removeAttribute("src");
  if ($("btnMatting")) $("btnMatting").disabled = true;
  if ($("mattingFile")) $("mattingFile").value = "";
  if ($("mattingStatus")) setStatus($("mattingStatus"), null, "");
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("无法解码这张图片，请换一张 JPG / PNG / WebP。")); };
    img.src = url;
  });
}

function toNCHW(img, size, normalize) {
  const c = document.createElement("canvas");
  c.width = size; c.height = size;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  const out = new Float32Array(3 * size * size);
  const plane = size * size;
  for (let i = 0; i < plane; i++) {
    for (let ch = 0; ch < 3; ch++) {
      const v = data[i * 4 + ch] / 255;
      let x = v;
      if (normalize === "imagenet") x = (v - MEAN[ch]) / STD[ch];
      else if (normalize === "half") x = v * 2 - 1;
      out[ch * plane + i] = x;
    }
  }
  return out;
}

function extractMask(tensor, maskNorm) {
  const dims = tensor.dims || [];
  const h = dims[dims.length - 2] || 0;
  const w = dims[dims.length - 1] || 0;
  const data = tensor.data;
  const total = h * w;
  // U2Net 系偶有 [1,2,H,W] 输出：第 0 通道背景、第 1 通道前景
  const offset = dims.length === 4 && dims[1] === 2 ? total : 0;
  const mask = new Float32Array(total);
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < total; i++) {
    const v = Number(data[offset + i]) || 0;
    mask[i] = v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (maskNorm === "minmax") {
    const span = max - min;
    if (span > 1e-6) for (let i = 0; i < total; i++) mask[i] = (mask[i] - min) / span;
    else mask.fill(0);
  } else {
    for (let i = 0; i < total; i++) mask[i] = Math.max(0, Math.min(1, mask[i]));
  }
  return { mask, w, h };
}

function resizeMask(mask, sw, sh, dw, dh) {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, (y + 0.5) * sh / dh - 0.5);
    const y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(sh - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, (x + 0.5) * sw / dw - 0.5);
      const x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(sw - 1, x0 + 1), fx = sx - x0;
      const a = mask[y0 * sw + x0] * (1 - fx) + mask[y0 * sw + x1] * fx;
      const b = mask[y1 * sw + x0] * (1 - fx) + mask[y1 * sw + x1] * fx;
      out[y * dw + x] = a * (1 - fy) + b * fy;
    }
  }
  return out;
}

async function createSession(m, backend) {
  const ort = await loadORT();
  const cfg = m.matting;
  if (!cfg || !cfg.file) throw new Error("这个模型没有登记 ONNX 权重文件名。");
  const url = m.url + "/" + cfg.file;
  // 标准卷积抠图模型可直接跑在 WebGPU；仅在显式指定或自动回退时使用 WASM。
  const wantGpu = backend === "webgpu" || backend === "auto";
  if (wantGpu) {
    setStatus($("mattingStatus"), "info", "正在以 WebGPU 加载 " + cfg.file + " ...");
    try {
      const s = await ort.InferenceSession.create(url, { executionProviders: ["webgpu"] });
      return { session: s, backend: "webgpu" };
    } catch (e) {
      if (backend === "webgpu") throw e;
      console.warn("WebGPU 不可用，回退 WASM：", e);
    }
  }
  setStatus($("mattingStatus"), "info", "正在以 WASM 加载 " + cfg.file + " ...");
  const s = await ort.InferenceSession.create(url, { executionProviders: ["wasm"] });
  return { session: s, backend: "wasm" };
}

export async function onMattingFileChange() {
  const file = $("mattingFile").files && $("mattingFile").files[0];
  releaseResult();
  if (!file) { currentFile = null; $("btnMatting").disabled = true; return; }
  currentFile = file;
  $("btnMatting").disabled = false;
  const img = await readImage(file);
  if (originUrl) URL.revokeObjectURL(originUrl);
  originUrl = URL.createObjectURL(file);
  $("mattingOrigin").src = originUrl;
  setStatus($("mattingStatus"), "info", "已选 " + file.name + "（" + img.naturalWidth + "×" + img.naturalHeight + "），点「开始抠图」。");
}

export async function onBtnMatting() {
  if (busy) return;
  const m = selected;
  if (!m || m.type !== "image-matting") {
    setStatus($("mattingStatus"), "warn", "请先选择一个「抠图 / 分割模型」。");
    return;
  }
  if (!currentFile) { setStatus($("mattingStatus"), "warn", "请先选择一张图片。"); return; }
  busy = true;
  $("btnMatting").disabled = true;
  releaseResult();
  // 先清掉上一轮的成功/失败文案，避免模型加载期间界面看起来"没反应"。
  setStatus($("mattingStatus"), "info", "正在准备模型与图片 ...");
  const t0 = performance.now();
  let sess = null;
  let backendUsed = "wasm";
  try {
    const backend = $("mattingBackend") ? $("mattingBackend").value : "auto";
    const created = await createSession(m, backend);
    sess = created.session;
    backendUsed = created.backend;
    const cfg = m.matting;
    const normSel = $("mattingNorm").value;
    const maskSel = $("mattingMaskNorm").value;
    const normalize = normSel === "auto" ? (cfg.normalize || "imagenet") : normSel;
    const maskNorm = maskSel === "auto" ? (cfg.maskNorm || "minmax") : maskSel;
    let size = cfg.size || 320;
    const meta = sess.inputMetadata && sess.inputMetadata[sess.inputNames[0]];
    const dims = meta && meta.dimensions;
    if (Array.isArray(dims) && dims.length === 4 && Number(dims[3]) > 0) size = Number(dims[3]);

    let img = await readImage(currentFile);
    // 超大照片（如手机 4000×3000）合成 RGBA 会占上百 MB，连同 WASM 堆一起容易触发 bad_alloc；
    // 长边超过 2048 时先等比缩到 2048，抠图精度基本无损。
    const maxSide = 2048;
    if (Math.max(img.naturalWidth, img.naturalHeight) > maxSide) {
      const ratio = maxSide / Math.max(img.naturalWidth, img.naturalHeight);
      const sc = document.createElement("canvas");
      sc.width = Math.round(img.naturalWidth * ratio);
      sc.height = Math.round(img.naturalHeight * ratio);
      sc.getContext("2d").drawImage(img, 0, 0, sc.width, sc.height);
      img = sc;
    }
    const label = backendUsed === "webgpu" ? "WebGPU" : "WASM";
    setStatus($("mattingStatus"), "info", "正在推理（" + size + "×" + size + " · " + label + "）...");
    const input = toNCHW(img, size, normalize);
    const inputName = sess.inputNames[0];
    const ort = await loadORT();
    const out = await sess.run({ [inputName]: new ort.Tensor("float32", input, [1, 3, size, size]) });
    const first = out[sess.outputNames[0]];
    const { mask, w, h } = extractMask(first, maskNorm);
    // 缩放后 img 可能是 canvas，统一用 width/height（未缩放的 Image 元素二者等于 naturalWidth）
    const srcW = img.width, srcH = img.height;
    const alpha = resizeMask(mask, w, h, srcW, srcH);

    const c = document.createElement("canvas");
    c.width = srcW; c.height = srcH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const frame = ctx.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < alpha.length; i++) frame.data[i * 4 + 3] = Math.round(alpha[i] * 255);
    ctx.putImageData(frame, 0, 0);

    const canvas = $("mattingCanvas");
    canvas.width = c.width; canvas.height = c.height;
    canvas.getContext("2d").drawImage(c, 0, 0);
    resultUrl = await new Promise((res) => c.toBlob((b) => res(b ? URL.createObjectURL(b) : null), "image/png"));
    $("btnMattingDownload").disabled = !resultUrl;
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    setStatus($("mattingStatus"), "ok", "抠图完成，耗时 " + dt + " 秒 · " + c.width + "×" + c.height + " 透明 PNG · " + label + "。");
  } catch (e) {
    console.error(e);
    const msg = String(e.message || e);
    const oom = /bad_alloc|OrtRun|out of memory|memory access|allocation failed/i.test(msg);
    const gpuKernel = backendUsed === "webgpu" &&
      /not yet supported|not allowed to be called recursively|not implemented/i.test(msg);
    setStatus($("mattingStatus"), "err", "抠图失败：" + msg +
      (gpuKernel
        ? "\n当前 onnxruntime-web 的 WebGPU 后端不支持这个模型的部分算子（MaxPool ceil / Cast / Transpose / Gather 等），" +
          "请把「推理后端」切回 WASM —— 这是已实测可用的路径。"
        : oom
          ? "\n这是浏览器" + (backendUsed === "webgpu" ? " GPU 显存/缓冲区" : " WASM 内存") +
            "不足（不是模型损坏）。请刷新页面释放资源、关闭其它加载了大模型的标签页；" +
            "BiRefNet（927.6 MB）建议改用服务器部署。"
          : "\n如果是加载超时，可先用 u2netp（4.4 MB）或 silueta（42.1 MB）验证流程。"));
  } finally {
    // 单张抠图结束后立刻释放 ONNX session，归还 WASM 堆 / GPU 资源，
    // 避免多次推理或切换大模型后累积内存导致下一次 OrtRun() std::bad_alloc。
    if (sess) { try { sess.release(); } catch {} }
    busy = false;
    $("btnMatting").disabled = !currentFile;
  }
}

export function onBtnMattingDownload() {
  if (!resultUrl || !currentFile) return;
  const a = document.createElement("a");
  a.href = resultUrl;
  a.download = currentFile.name.replace(/\.[^.]+$/, "") + "-transparent.png";
  a.click();
}
