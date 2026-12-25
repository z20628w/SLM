// @ts-nocheck
/* 加载 / 卸载模型（来源：browser/index.html 2075-2226，原样搬运）
   顶层 btnLoad / btnUnload 的 onclick 绑定移到了 boot.ts（mount 后重放），这里只导出处理器。
   原文件里直接对 isVLM / currentArch / processor / model / tokenizer / loadedDtype 的赋值，
   模块化后这些变量归 state.ts，改走 setter（setIsVLM / setCurrentArch / setProcessor /
   setModel / setTokenizer / setLoadedDtype / resetModelRefs）。 */
import { $, setStatus, setState, fmtBytes } from "./dom";
import {
  MODEL_CLASSES, AutoProcessor, AutoModelForImageTextToText,
  AutoModelForCausalLM, AutoTokenizer, needTF, loadTF,
} from "./tf";
import {
  selected, model, setIsVLM, setCurrentArch, setProcessor, setModel,
  setTokenizer, setLoadedDtype, resetModelRefs,
} from "./state";
import { stopCamera } from "./caption";
import { refreshSysInfo } from "./models";
import { paintGuide } from "./guide";

function setProgress(pct, txt) {
  const box = $("loadProgress");
  if (pct == null) { box.hidden = true; return; }
  box.hidden = false;
  $("loadBar").style.width = Math.max(0, Math.min(100, pct)) + "%";
  $("loadTxt").textContent = txt || "";
}

export async function onBtnLoad() {
  // transformers.js 还在下载中就等它落定，而不是弹一句"请稍候再试"然后什么都不干。
  // （原单文件是顶层 `await import(CDN)`，点得到这个按钮时 TF 必然已就绪；
  //   模块化后为了"CDN 不通也要有骨架"改成了后台加载，于是这里必须自己等一下 ——
  //   loop-check 就是在 TF 还没下完时点的「加载模型」，被 needTF 拦下 → 整轮 0 token。）
  await loadTF();
  if (!needTF($("loadStatus"))) return;
  if (!selected) { setStatus($("loadStatus"), "warn", "请先选择一个模型。"); return; }
  // 抠图模型是单文件 ONNX，不走 transformers.js 的 AutoProcessor / AutoModel，
  // 在「抠图 / 透明 PNG」面板上传图片时按需加载；这里直接拦截，避免误报 processor_config.json 404。
  if (selected.type === "image-matting") {
    setStatus($("loadStatus"), "warn",
      "抠图模型不需要点「加载模型」。请到中列「抠图 / 透明 PNG」面板上传图片，点「开始抠图」时会自动加载 ONNX 权重。");
    return;
  }
  const dtSel = $("dtype");
  if (dtSel.disabled || !dtSel.value) {
    setStatus($("loadStatus"), "warn", "这个模型没有可用的量化档（onnx/ 目录下没扫到文件），无法加载。");
    return;
  }
  const device = $("device").value;
  const dtype = dtSel.value;

  // ---- 外部数据（.onnx_data）兜底 ------------------------------------------
  const extFiles = (!selected.declaresExternalData && (selected.dataFiles || []).length)
    ? selected.dataFiles : [];
  const session_options = extFiles.length
    ? { externalData: extFiles.map((f) => ({ path: f, data: "onnx/" + f })) }
    : undefined;

  $("btnLoad").disabled = true;
  setState("busy", "正在加载 ...");
  setStatus($("loadStatus"), "info", "正在加载 " + selected.name + "（" + device + " / " + dtype + "）...");
  setProgress(0, "准备中");

  const files = {};
  let lastPaint = 0;
  const onProgress = (p) => {
    if (!p || !p.status) return;
    if (p.status === "progress" && p.total) {
      files[p.file || p.name] = { loaded: p.loaded || 0, total: p.total };
      let loaded = 0, total = 0;
      for (const k in files) { loaded += files[k].loaded; total += files[k].total; }
      const pct = total ? (loaded / total) * 100 : 0;
      const now = performance.now();
      if (now - lastPaint > 120) {
        lastPaint = now;
        setProgress(pct, fmtBytes(loaded) + " / " + fmtBytes(total) + "  ·  " + pct.toFixed(0) + "%");
      }
    }
  };

  const t0 = performance.now();
  try {
    setIsVLM(!!selected.hasVision);
    let arch = "unknown";
    try {
      const cfg = await (await fetch(selected.url + "/config.json")).json();
      arch = cfg.model_type || "unknown";
      window.__cfg = cfg;
    } catch {}
    setCurrentArch(arch);

    if (selected.hasVision) {
      const proc = await AutoProcessor.from_pretrained(selected.url, { progress_callback: onProgress });
      setStatus($("loadStatus"), "info", "处理器就绪，正在加载权重 ...");
      const Cls = MODEL_CLASSES[arch] || AutoModelForImageTextToText;
      const mdl = await Cls.from_pretrained(selected.url, { dtype, device, progress_callback: onProgress, session_options });
      setProcessor(proc);
      setModel(mdl);
      setTokenizer(proc.tokenizer);
      window.__cls = Cls.name;
    } else {
      const tok = await AutoTokenizer.from_pretrained(selected.url, { progress_callback: onProgress });
      setStatus($("loadStatus"), "info", "词表就绪，正在加载权重 ...");
      const mdl = await AutoModelForCausalLM.from_pretrained(selected.url, { dtype, device, progress_callback: onProgress, session_options });
      setProcessor(null);
      setModel(mdl);
      setTokenizer(tok);
      window.__cls = "AutoModelForCausalLM";
    }
    setLoadedDtype(dtype);

    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    setProgress(null);
    const extras = [];
    if (window.__cfg) {
      const c = window.__cfg;
      if (c.max_position_embeddings) extras.push("上下文 " + c.max_position_embeddings);
      if (c.num_hidden_layers) extras.push("层数 " + c.num_hidden_layers);
      if (c.vocab_size) extras.push("词表 " + c.vocab_size);
    }
    setStatus($("loadStatus"), "ok",
      "加载完成，耗时 " + dt + " 秒。\n架构 " + arch + "  →  " + window.__cls +
      (extras.length ? "\n" + extras.join("  ·  ") : ""));

    setState("on", "模型已就绪");
    $("btnRun").disabled = false;
    $("btnUnload").disabled = false;
    $("btnCam").disabled = false;   // 字幕台不去 disable 它，能不能跑交给 capReady() 判断并解释
    refreshSysInfo();
    paintGuide();
  } catch (e) {
    console.error(e);
    setProgress(null);
    let hint = "";
    const msg = String(e.message || e);
    // 块量化内核缺失：本机 12 个模型都是 q4f16 / q4 块量化档，只有 WebGPU EP 带
    // GatherBlockQuantized 内核；WASM 后端没有这个算子。这时候劝用户「切 WASM 再试」
    // 是有害的 —— 切过去必然再失败一次。这里改成如实说明并给出可执行的出路。
    if (/GatherBlockQuantized|Kernel not found|Could not find an implementation|ERROR_CODE:\s*9/i.test(msg)) {
      hint += "\n\n提示：当前浏览器后端缺少块量化内核（GatherBlockQuantized）。本机模型都是 q4f16 / q4 量化档，" +
        "只有 WebGPU 能加载；WASM 后端不支持这个算子，切过去同样会失败。\n" +
        "请改用带显卡的桌面 Chrome / Edge 打开 http://localhost:8787（不要用预览面板或无头浏览器）。\n" +
        "只想验证模型本身的话，可以用本项目的 Node（node/*.mjs）或 Python（python/）通道。";
    } else if (device === "webgpu") {
      hint += "\n\n提示：WebGPU 初始化失败。如果当前环境没有可用的 GPU 适配器，可把「计算设备」切到 WASM 再试（仅限非块量化档）。";
    }
    if (/not found|Unable to|no such file|404/i.test(msg)) {
      hint += "\n\n提示：当前选的量化档（" + dtype + "）在模型目录里可能不存在。\n" +
        "本机 Qwen3.5 与 LFM2.5 都是 q4f16 档，请把「权重量化档」改回 q4f16。";
    }
    if (/MountedFiles|Failed to load external data file/i.test(msg)) {
      hint += "\n\n提示：这个模型的权重被拆成了外部的 .onnx_data，但没被递进 ORT。\n" +
        "正常情况下页面会在加载前把 onnx/ 目录里实际存在的 .onnx_data 自动登记好，\n" +
        "若仍报此错，按顺序查：\n" +
        "  ① onnx/ 目录里到底有没有 .onnx_data（权重是否下全）；\n" +
        "  ② 文件名是否等于 .onnx 内部 protobuf 记录的 location —— 跑 node/onnxrefs.mjs；\n" +
        "  ③ 该模型 config.json 里是否声明了 transformers.js_config.use_external_data_format。";
    }
    setState("err", "加载失败");
    setStatus($("loadStatus"), "err", "加载失败：\n" + (e.message || e) + hint);
  } finally {
    $("btnLoad").disabled = false;
    paintGuide();
  }
}

export async function onBtnUnload() {
  stopCamera();
  try { if (model && model.dispose) await model.dispose(); } catch {}
  resetModelRefs();
  $("btnRun").disabled = true;
  $("btnUnload").disabled = true;
  setState("", "未加载模型");
  setStatus($("loadStatus"), "info", "已卸载，显存已释放。");
  refreshSysInfo();
  paintGuide();
}
