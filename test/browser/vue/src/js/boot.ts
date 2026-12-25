// @ts-nocheck
/* 启动装配（唯一入口）：由 main.ts 在 createApp(App).mount('#app') **之后**调用。

   为什么必须有一层 boot：
     原单文件把 $(...).onclick / addEventListener 直接铺在 <script type="module"> 的顶层。
     Vite 模式下 #app 是空壳，模块求值期这些 $() 全部拿到 null，所以绑定必须挪到
     「Vue 挂载完成、元素已经真的在 DOM 里」之后 —— 也就是本文件。

   本文件按【原单文件的行号顺序】重放所有顶层副作用，行为与单文件版逐条对齐：
     1746  btnTheme          2084 btnLoad        2215 btnUnload     2228-2237 参数滑块
     2253-2261 模型信息弹窗   2267 thinking       2277/2284 prompt   2285-2286 字幕/抓帧滑块
     2312-2351 媒体输入       2365 btnGrab        2400 btnToolSample
     3986 worker-error       4013 btnRun         4173 btnStop       4191 btnClear
     4203 btnCopy            4212 btnExport      4281 btnClearRuns
     4468-4546 字幕台按钮     5189 跳转委托       5284/5286 wallSearch
     5402 btnHome            5403 hashchange     5405-5417 启动绘制 + 路由
     5435-5466 window.__slm 调试出口

   另外两件原属于「模块顶层」的事也收在这里：
     · theme.initTheme()   —— 原来是一个顶层 IIFE，这里显式调用（它只写 <html data-theme>，不画图）
     · chat/charts 的元素引用补齐（assignChatRefs / assignChartRefs）—— 挂载后才能取到节点 */
import { $, el, pad2, setStatus } from "./dom";
import { applyTheme, initTheme, onBtnTheme } from "./theme";
import { onBtnLoad, onBtnUnload } from "./loader";
import {
  openModelInfo, closeModelInfo, checkThinkingWarn, switchMedia,
  pickImages, loadVideo, grabFrames, fillToolSample,
} from "./params";
import {
  onBtnRun, onBtnStop, onBtnClear, onBtnCopy, onBtnExport, onSlmWorkerError,
} from "./run";
import { clearRuns } from "./runs";
import {
  onBtnCam, onBtnCamFile, onCapFile, onBtnCamStop, onBtnCapClear,
  onCapMax, onSumFrames, onBtnCapSum, stopCamera, renderCapList, camRunning,
} from "./caption";
import { paintGuide, jumpTo } from "./guide";
import { onMattingFileChange, onBtnMatting, onBtnMattingDownload, releaseMatting } from "./matting";
import { buildIndexWall, setWallQuery } from "./wall";
import { buildApps, pickWorkMode, appSet, workMode } from "./workbench";
import { buildPresets } from "./presets";
import { route, navHome } from "./route";
import { loadTF } from "./tf";
import { runPreflight } from "./preflight";
import { MODELS, loadModelList, refreshSysInfo } from "./models";
import {
  paintMetrics, drawChart, drawGauge, drawCtxRing, drawRadar,
  drawPipe, drawJitter, drawTreemap, assignChartRefs, M, hudPaintCount,
} from "./charts";
import { assignChatRefs, renderChat, renderTruncNote } from "./chat";
import {
  model, tokenizer, processor, selected, running, isVLM,
  lastLoop, lastGenOpts, detectLoop,
} from "./state";

// 小工具：元素不存在时不要静默失败，把「哪个 id 没接线」说清楚
function bind(id, prop, fn) {
  const n = $(id);
  if (!n) { console.warn("[boot] 找不到 #" + id + "，" + prop + " 未接线"); return; }
  n[prop] = fn;
}
function listen(id, type, fn) {
  const n = $(id);
  if (!n) { console.warn("[boot] 找不到 #" + id + "，" + type + " 监听未接线"); return; }
  n.addEventListener(type, fn);
}

function drawAll() {
  drawChart(); drawGauge(); drawCtxRing(); drawRadar(); drawPipe(); drawJitter(); drawTreemap();
}

function wireDom() {
  // ---- 1746 主题 ----
  bind("btnTheme", "onclick", onBtnTheme);

  // ---- 2084 / 2215 加载 / 卸载模型 ----
  bind("btnLoad", "onclick", onBtnLoad);
  bind("btnUnload", "onclick", onBtnUnload);

  // ---- 2228-2237 生成参数滑块 ----
  bind("maxTokens", "oninput", (e) => { $("vMax").textContent = e.target.value; });
  bind("temperature", "oninput", (e) => {
    const v = parseFloat(e.target.value);
    $("vTemp").textContent = v === 0 ? "0 贪心" : v.toFixed(2);
  });
  bind("topP", "oninput", (e) => { $("vTopP").textContent = parseFloat(e.target.value).toFixed(2); });
  bind("repPen", "oninput", (e) => {
    const v = parseFloat(e.target.value);
    $("vRepPen").textContent = v === 1 ? "1.00 关" : v.toFixed(2);
  });

  // ---- 2253-2261 「模型信息」弹窗：打开 / 关闭 / 点背板关 / Esc 关 ----
  bind("btnModelInfo", "onclick", openModelInfo);
  bind("miClose", "onclick", closeModelInfo);
  listen("modelInfoModal", "click", (e) => {
    if (e.target === $("modelInfoModal")) closeModelInfo();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModelInfo();
  });

  // ---- 2267 思考模式风险提示 ----
  listen("thinking", "change", checkThinkingWarn);

  // ---- 2277 / 2284 提问框：Enter 发送 / Shift+Enter 换行；输入即刷新引导层 ----
  listen("prompt", "keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (!$("btnRun").disabled) $("btnRun").click();
  });
  listen("prompt", "input", () => paintGuide());

  // ---- 2285 / 2286 字幕台滑块 ----
  bind("interval", "oninput", (e) => { $("vInterval").textContent = e.target.value + " ms"; });
  bind("frameSize", "oninput", (e) => { $("vFrame").textContent = e.target.value + " px"; });

  // ---- 2312-2351 媒体输入：图片多选 / 分段 / 抽帧数 / 本地视频 / 在线地址 ----
  bind("image", "onchange", pickImages);
  bind("segImage", "onclick", () => { if (!$("segImage").disabled) switchMedia("image"); });
  bind("segVideo", "onclick", () => { if (!$("segVideo").disabled) switchMedia("video"); });
  bind("frames", "oninput", (e) => { $("vFrames").textContent = e.target.value; });
  bind("btnVidFile", "onclick", () => $("videoFile").click());
  bind("videoFile", "onchange", (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    loadVideo(URL.createObjectURL(f), f.name);
  });
  bind("btnVidUrl", "onclick", () => {
    const inp = $("videoUrl");
    inp.hidden = !inp.hidden;
    if (!inp.hidden) {
      inp.focus();
      setStatus($("runStatus"), "info", "填好地址后按回车载入。在线视频需目标站允许跨域，否则抽帧会被画布安全策略拦下。");
    }
  });
  bind("videoUrl", "onkeydown", (e) => {
    if (e.key !== "Enter") return;
    const u = $("videoUrl").value.trim();
    if (u) loadVideo(u, u);
  });
  bind("btnGrab", "onclick", grabFrames);
  bind("btnToolSample", "onclick", fillToolSample);

  // ---- 3986 Worker 异常兜底 ----
  window.addEventListener("slm-worker-error", onSlmWorkerError);

  // ---- 4013-4212 对话推理控制 ----
  bind("btnRun", "onclick", onBtnRun);
  bind("btnStop", "onclick", onBtnStop);
  bind("btnClear", "onclick", onBtnClear);
  bind("btnCopy", "onclick", onBtnCopy);
  bind("btnExport", "onclick", onBtnExport);
  bind("btnClearRuns", "onclick", clearRuns);

  // ---- 抠图 / 透明 PNG 面板（单文件 ONNX 分割模型） ----
  bind("mattingFile", "onchange", onMattingFileChange);
  bind("btnMatting", "onclick", onBtnMatting);
  bind("btnMattingDownload", "onclick", onBtnMattingDownload);

  // ---- 4468-4546 实时画面字幕台 ----
  bind("btnCam", "onclick", onBtnCam);
  bind("btnCamFile", "onclick", onBtnCamFile);
  bind("capFile", "onchange", onCapFile);
  bind("btnCamStop", "onclick", onBtnCamStop);
  bind("btnCapClear", "onclick", onBtnCapClear);
  bind("capMax", "oninput", onCapMax);
  bind("sumFrames", "oninput", onSumFrames);
  bind("btnCapSum", "onclick", onBtnCapSum);

  // ---- 5189 步骤条 / 原因条里的可点文字：事件委托（内容动态重写，不能逐个绑）----
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-jump], [data-goto]");
    if (!t) return;
    e.preventDefault();
    jumpTo(t.getAttribute("data-jump") || t.getAttribute("data-goto"));
  });

  // ---- 5284 / 5286 索引墙搜索框：输入过滤，Esc 一键清空 ----
  bind("wallSearch", "oninput", (e) => setWallQuery(e.target.value.trim()));
  bind("wallSearch", "onkeydown", (e) => {
    if (e.key !== "Escape") return;
    e.target.value = "";
    setWallQuery("");
  });

  // ---- 5402 / 5403 返回索引墙 + hash 路由 ----
  bind("btnHome", "onclick", () => { stopCamera(); navHome(); });
  window.addEventListener("hashchange", () => { route(); });
}

// ============================ 调试出口 ============================
// 说明见原文件 5419-5434：模块作用域里的东西（$ / model / M / drawGauge …）在浏览器里
// 完全不外泄，Console 里访问只会得到 ReferenceError，且被 DevTools 标成「评估 (行号)」，
// 看起来活像页面自己报的错。这里显式开一扇门。
//   $("gPeak")            → 取元素
//   __slm.drawGauge()     → 重画速度表
//   __slm.M / __slm.model → 当前指标 / 当前模型（必须是 getter：它们是 let 绑定、值会变，
//                            写成普通属性只会存下此刻的快照，那时 model 还是 null）
function exposeDebugApi() {
  window.$ = $;
  window.__slm = {
    $, el, pad2,
    paintMetrics, paintGuide, applyTheme,
    drawGauge, drawChart, drawCtxRing, drawRadar, drawPipe, drawJitter, drawTreemap,
    route,
    buildApps, pickWorkMode, buildPresets,
    renderTruncNote,     // 截断标记（验收脚本要能单独驱动它）
    releaseMatting,      // 切换模型时释放抠图会话与结果 URL
    get M() { return M; },
    get model() { return model; },
    get tokenizer() { return tokenizer; },
    get processor() { return processor; },
    get selected() { return selected; },
    get MODELS() { return MODELS; },
    get running() { return running; },
    get isVLM() { return isVLM; },
    // 字幕台是否在跑：验收脚本靠它判断状态，也用于与对话推理的互斥说明
    get camRunning() { return camRunning; },
    // 遥测心跳计数：验收脚本用它判断 HUD 有没有真的在重绘（配合 startHudWatch 的停更哨兵）
    get hudPaintCount() { return hudPaintCount; },
    // 复读回路掐断（README 6.30）：lastLoop 为 null 或 { at, period }；
    // lastGenOpts 是最近一次 generate 真正用的选项（验收用它核对 repetition_penalty 已生效）
    get lastLoop() { return lastLoop; },
    get lastGenOpts() { return lastGenOpts; },
    detectLoop,
    // 「模型信息」弹窗（页面减重）：静态数据集中到这里，验收脚本驱动开合
    openModelInfo, closeModelInfo,
    // 装配结果（每模型台子长什么样）—— 验收脚本靠这两个对账，必须是 getter：
    // appSet / workMode 都是 let 绑定，换模型时会整个换掉。
    get appSet() { return appSet; },
    get workMode() { return workMode; },
  };
}

export async function boot() {
  // 主题定色（不画图，画交给下面的启动块）—— 原来是 theme.ts 里的顶层 IIFE
  initTheme();

  // 挂载后才能取到的节点引用
  assignChatRefs();
  assignChartRefs();

  wireDom();
  exposeDebugApi();

  // ============================ 启动 ============================
  // 先把首帧画出来：mount 已经完成，骨架此刻就在屏幕上 —— 这一步不依赖 transformers.js。
  paintMetrics();
  refreshSysInfo();
  renderChat();
  renderCapList();
  drawAll();

  // 模型清单与 transformers.js 【并行】起步，谁也不等谁：
  //   清单走本地 8787，几十毫秒就有；TF 要下 CDN，几秒甚至失败。
  //   ★ 绝不能让清单排在 TF 之后 —— 我曾写成 `await loadTF(); loadModelList();`，
  //     结果 CDN 一慢，索引墙与下拉全是空的：snap-capture 等 8 秒连一个模型都没拿到。
  //     那正好违背了 tf.ts 顶部"CDN 不通时页面骨架仍然完整可用"这条初衷。
  // TF 就绪这件事由用它的人自己负责：loader.onBtnLoad 里 `await loadTF()` 再走 needTF() 闸门
  // （原单文件是顶层 await，点得到按钮时 TF 必然已就绪；模块化后改成后台加载，
  //   于是必须让按钮"等一下"而不是弹一句"请稍候再试"就什么都不干 —— loop-check 9 FAIL 就是这么来的）。
  const tfDone = loadTF();
  // 运行环境预检（异步）：探 WebGPU 适配器，把"能不能真推理"提前写在「运行环境」卡上，
  // 免得用户在无适配器的环境里把 12 个模型逐个点一遍、逐个失败。不阻塞任何东西。
  runPreflight();
  // 模型清单到位后，雷达 / 体量图 / 上下文环才有真实数据可画（它们都依赖 selected 与 MODELS）。
  // 清单位就绪 → 再走路由决定进「索引墙」还是某个模型的「专属工作台」。
  loadModelList()
    .then(() => route())
    .then(() => { drawAll(); })
    .catch((e) => { console.error("[boot] 启动流程出错", e); });

  // 等 TF 落定只为补一次系统信息（ONNX 线程数要 TF_READY 才有值）；失败也不影响上面那条链。
  await tfDone;
  refreshSysInfo();
}
