// @ts-nocheck
/* 实时画面字幕台（来源：browser/index.html 4283-4546 + 5383-5400，原样搬运）
   grabFrame / captionOnce / camLoop / capSummary / capReady / capStart / stopCamera / renderCapList。

   与单文件版的差异：原文件把相机状态（camStream / camRunning / camBusy / camTimer /
   camCount / camT0 / capItems / capFileUrl / capPaused）上移到「模块变量区」是因为顶层 IIFE
   会同步走到 drawGauge() 读 camBusy。模块化后没有顶层同步画图，这些状态统一留在
   本模块（camBusy / camRunning 以 export let 暴露给 charts / run 只读）。顶层 DOM 绑定
   改由 boot.ts 在挂载后接线。 */
import { $, el, setStatus } from "./dom";
import { RawImage, needTF } from "./tf";
import { model, isVLM, running } from "./state";
import { M } from "./charts";
import { runInference } from "./infer";
import { paintCapHow } from "./guide";

export let camStream = null, camRunning = false, camBusy = false, camTimer = null,
    camCount = 0, camT0 = 0, capItems = [], capFileUrl = null, capPaused = false;

function grabFrame() {
  const v = $("cam"), c = $("camCanvas");
  if (!v || !v.videoWidth) return null;
  const target = Math.max(64, parseInt($("frameSize").value, 10) || 320);
  const sc = target / Math.max(v.videoWidth, v.videoHeight);
  c.width = Math.max(64, Math.round(v.videoWidth * sc));
  c.height = Math.max(64, Math.round(v.videoHeight * sc));
  c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
  return c;
}

async function captionOnce() {
  const v = $("cam");
  // 还没出画面就跳过这一轮：视频文件刚打开时 videoWidth 为 0，硬画只会得到一张空白帧
  if (!v || v.readyState < 2 || !v.videoWidth) return;
  const canvas = grabFrame();
  if (!canvas) return;
  const raw = RawImage.fromCanvas(canvas);
  const t0 = performance.now();
  const text = await runInference({
    text: CAP_PROMPT, images: [raw], maxTokens: 64, temperature: 0, topP: 0.9,
    thinking: false, tools: null,
    silent: true,     // 不进对话流（不追加气泡、不喂解析器）
    hud: true,        // 但要刷遥测：字幕台是在跑真推理，仪表就该跟着动
  });
  const dt = ((performance.now() - t0) / 1000).toFixed(1);
  const line = ((text || "").trim() || "(空)").replace(/\s*\n+\s*/g, " ");
  camCount++;
  const now = $("caption");
  now.className = "cap-now";
  now.textContent = line;

  const max = Math.max(5, parseInt($("capMax").value, 10) || 20);
  capItems.unshift({ t: new Date().toLocaleTimeString("zh-CN", { hour12: false }), text: line });
  if (capItems.length > max) capItems.length = max;   // 条数上限，超出丢最老的
  renderCapList();

  const elapsed = (performance.now() - camT0) / 1000;
  $("camFps").textContent = "已生成 " + camCount + " 条 · 本帧 " + dt + "s · " +
    (M.tps ? M.tps.toFixed(1) : "—") + " tok/s · 平均每 " + (elapsed / camCount).toFixed(1) + "s 一条";
}

async function camLoop() {
  if (!camRunning) return;
  // 「总结这一整段」抽帧时挂起：那会儿视频正在被 seek，抓到的不是当前画面
  if (!camBusy && !capPaused) {
    camBusy = true;
    try { await captionOnce(); }
    catch (e) { console.error(e); setStatus($("camStatus"), "err", "字幕生成失败：\n" + (e.message || e)); }
    finally { camBusy = false; }
  }
  const interval = Math.max(200, parseInt($("interval").value, 10) || 1500);
  camTimer = setTimeout(camLoop, interval);
}

// ============================ 总结这一整段 ============================
// 逐帧字幕回答的是「这一帧写了什么」，这个按钮回答的是「这一整段讲了什么」。
// 做法：把整段视频等间隔抽 N 帧，**一次性**当多图送进去，让它综合着说 —— 而不是把 N 条单帧字幕拼起来。
//
// 为什么不直接让用户去提问区用「视频（抽帧）」：那条路确实存在且能用，
// 但要求用户**重新选一次文件**、再自己写提示词。刚在字幕台看完一段视频的人，不该被支使去绕一圈。
// 所以这里就着已经载入的那份视频直接抽帧，结果显示在字幕台里。
//
// 抽帧尺寸沿用「抓帧长边」：整帧 1080p × 8 帧的视觉 token 会撑爆小模型，必须降采样。
// 提示词刻意**不列编号问题**：450M 这类小模型会照抄题目再逐条答（实测复述出「1) 这段视频…？」），
// 白白吃掉 token 还显得不专业。直接要结论，并明确禁止逐张描述。
const CAP_SUM_PROMPT =
  "下面是同一段视频按时间顺序抽出的若干张画面。请综合全部画面，直接给出这段视频的整体描述：\n" +
  "它讲了什么、画面随时间有哪些主要变化、值得点出来的文字/物体/人物。\n" +
  "要求：不要复述题目，不要逐张描述单张图，不要提抽了几张，直接给结论。";

async function capSummary() {
  const box = $("capSumOut");
  const btn = $("btnCapSum");
  if (!capReady()) return;
  const v = $("cam");

  // 摄像头是实时流：没有"整段"，只能总结"到目前为止"——而那正是字幕历史在干的事
  if (v && v.srcObject) {
    setStatus($("camStatus"), "warn", "当前信号源是**摄像头实时流**，没有「整段」可总结。\n" +
      "想总结一整段，请点「用本地视频当信号源」选一个本地视频文件，再点「总结这一整段」。");
    return;
  }
  const dur = v && isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
  if (!v || !v.src || !dur) {
    setStatus($("camStatus"), "warn", "还没载入视频。先点「用本地视频当信号源」选一个文件，再点「总结这一整段」。");
    return;
  }

  const n = Math.max(2, Math.min(16, parseInt($("sumFrames").value, 10) || 8));
  const say = (txt) => { if (box) { box.hidden = false; box.innerHTML = ""; box.appendChild(el("div", "busy", txt)); } };

  if (btn) btn.disabled = true;
  capPaused = true;
  const wasPlaying = !v.paused;
  const tBack = v.currentTime;
  v.pause();
  say("正在从整段视频里等间隔抽 " + n + " 帧 …");
  try {
    const target = Math.max(64, parseInt($("frameSize").value, 10) || 320);
    const c = document.createElement("canvas");
    const frames = [];
    for (let i = 0; i < n; i++) {
      const t = dur * (i + 0.5) / n;
      v.currentTime = Math.min(t, Math.max(0, dur - 0.05));
      await new Promise((r) => { v.onseeked = r; setTimeout(r, 3000); });
      if (!v.videoWidth || !v.videoHeight) throw new Error("读不到视频尺寸（可能尚未解码完成）。");
      const sc = target / Math.max(v.videoWidth, v.videoHeight);
      c.width = Math.max(64, Math.round(v.videoWidth * sc));
      c.height = Math.max(64, Math.round(v.videoHeight * sc));
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
      // 画布被跨域视频污染时这行会抛 SecurityError —— 正好当检测
      frames.push(await RawImage.read(c));
    }

    say("已抽 " + frames.length + " 帧，模型正在综合整段 …");
    setStatus($("camStatus"), "info", "已按等间隔抽好 " + frames.length + " 帧（覆盖整段 " + dur.toFixed(1) + " 秒），正在让模型综合整段 …");
    const maxTokens = Math.max(160, parseInt($("maxTokens").value, 10) || 256);
    const txt = await runInference({
      text: CAP_SUM_PROMPT, images: frames, maxTokens,
      temperature: 0, topP: 0.9, thinking: false, tools: null,
      silent: true,     // 不进对话流（这是字幕台的产物）
      hud: true,        // 但要刷遥测：它也是一次真推理
    });
    const line = (txt || "").trim() || "(模型没给出内容)";
    if (box) {
      box.hidden = false;
      box.innerHTML = "";
      box.appendChild(el("div", "hd", "整段总结 · 等间隔抽 " + n + " 帧 · 覆盖 0–" + dur.toFixed(1) + "s · " + c.width + "×" + c.height));
      box.appendChild(document.createTextNode(line));
    }
    setStatus($("camStatus"), "ok", "整段总结完成：等间隔抽 " + frames.length + " 帧、覆盖整段 " + dur.toFixed(1) + " 秒。\n" +
      "注意这是**一次综合回答**，不是把刚才那些单帧字幕拼在一起 —— 两者的立足点不同。");
  } catch (e) {
    console.error(e);
    const msg = e && e.message ? e.message : String(e);
    const cors = /security|tainted|origin|insecure/i.test(msg);
    setStatus($("camStatus"), "err", "整段总结失败：" + msg + (cors ? "\n（画布被跨域视频污染了，请改用本地文件。）" : ""));
    say("总结失败，原因见上方提示。");
  } finally {
    capPaused = false;
    try { v.currentTime = tBack; } catch (_) {}
    if (wasPlaying) { try { await v.play(); } catch (_) {} }
    if (btn) btn.disabled = false;
  }
}

// 开采集前的公共闸门：必须已加载模型 + 有视觉塔
function capReady() {
  if (!needTF($("camStatus"))) return false;
  if (!model) { setStatus($("camStatus"), "warn", "请先在侧栏「运行环境」里加载一个带视觉塔的模型。"); return false; }
  if (!isVLM) { setStatus($("camStatus"), "warn", "当前模型没有视觉编码器，做不了画面字幕。"); return false; }
  // 互斥：字幕台和对话推理会共用同一个 M（遥测面板的读数来源）。
  // 两边同时跑，M 会被互相踩 —— 屏幕上看到的 tok/s、TTFT 到底是谁的说不清。
  // 放在这里拦，是因为两个入口（摄像头 / 本地视频）都先过 capReady()，且都还没产生副作用。
  if (running) {
    setStatus($("camStatus"), "warn", "对话推理正在进行。等它跑完（或点「停止」）再开字幕台 —— " +
      "两边同时跑会争同一张显存，而且遥测数字会被轮流覆盖，看不出到底是谁的。");
    return false;
  }
  return true;
}
function capStart(label) {
  $("btnCam").disabled = true;
  $("btnCamStop").disabled = false;
  const now = $("caption");
  now.className = "cap-now idle";
  now.textContent = "正在等待第一帧 ...";
  $("camPlaceholder").style.display = "none";
  camRunning = true; camCount = 0; camT0 = performance.now();
  setStatus($("camStatus"), "ok", label + "，正在逐帧生成字幕（帧间隔 " +
    (parseInt($("interval").value, 10) || 1500) + " ms）。");
  paintCapHow();
  camLoop();
}

export async function onBtnCam() {
  if (!capReady()) return;
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false,
    });
  } catch (e) {
    setStatus($("camStatus"), "err", "无法访问摄像头：" + (e.message || e) +
      "\n\n常见原因：浏览器没给权限、页面不是 localhost/https、或被别的程序占用。" +
      "\n不想折腾权限的话，也可以改用旁边的「用本地视频当信号源」。");
    return;
  }
  const v = $("cam");
  if (capFileUrl) { URL.revokeObjectURL(capFileUrl); capFileUrl = null; }
  v.removeAttribute("src");
  v.srcObject = camStream;
  v.style.display = "block";
  capStart("摄像头已开启");
}

export function onBtnCamFile() { $("capFile").click(); }
export async function onCapFile(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = "";                 // 允许重复选同一个文件
  if (!f) return;
  if (!capReady()) return;
  const v = $("cam");
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  if (capFileUrl) URL.revokeObjectURL(capFileUrl);
  capFileUrl = URL.createObjectURL(f);
  v.srcObject = null;
  v.src = capFileUrl;
  v.loop = true;                       // 循环播放，字幕台可以一直跑
  v.style.display = "block";
  try { await v.play(); } catch (_) {}
  capStart("本地视频「" + f.name + "」已循环播放");
}

// reason：可选。调用方（切模型 / 换屏）把"为什么停"讲清楚，
// 否则状态栏会一直留着上一台的"正在逐帧生成字幕"，看起来像还在跑。
// （导出：workbench.applyWorkbench 切到不支持字幕的型号时、route 切模型时、boot 的「模型索引」按钮都要停它）
export function stopCamera(reason) {
  camRunning = false; camBusy = false;
  if (camTimer) { clearTimeout(camTimer); camTimer = null; }
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  const v = $("cam");
  if (v) {
    try { v.pause(); } catch (_) {}
    v.srcObject = null;
    v.removeAttribute("src");          // 不摘 src 的话视频会继续在后台解码，白烧 CPU
    try { v.load(); } catch (_) {}
    v.style.display = "none";
  }
  if (capFileUrl) { URL.revokeObjectURL(capFileUrl); capFileUrl = null; }
  const ph = $("camPlaceholder");
  if (ph) ph.style.removeProperty("display");   // 回到 CSS 的 grid 居中
  if ($("btnCam")) $("btnCam").disabled = false;  // 同上：始终可点，由 capReady() 解释
  if ($("btnCamStop")) $("btnCamStop").disabled = true;
  if (reason) setStatus($("camStatus"), "info", reason);
  paintCapHow();
}
export function onBtnCamStop() {
  stopCamera();
  setStatus($("camStatus"), "info", "已停止采集，本轮共生成 " + camCount + " 条字幕（历史保留）。");
  $("camFps").textContent = "—";
}
export function onBtnCapClear() {
  capItems = [];
  renderCapList();
  const now = $("caption");
  now.className = "cap-now idle";
  now.textContent = camRunning ? "正在等待第一帧 ..." : "字幕会显示在这里。";
  camCount = 0; camT0 = performance.now();
  $("camFps").textContent = "—";
  setStatus($("camStatus"), "info", "字幕历史已清空。");
}
export function onCapMax(e) { $("vCapMax").textContent = e.target.value + " 条"; }
export function onSumFrames(e) { $("vSumFrames").textContent = e.target.value + " 帧"; }
export function onBtnCapSum() { capSummary(); }

// 「实时画面字幕」的提问。presets.ts 那条同名预设用的就是这一句 —— 必须只有一处真相。
// （本模块的 captionOnce() 用；presets.ts import；boot 不外泄它。）
export const CAP_PROMPT = "用一行中文字幕描述当前画面。只输出字幕文本，不要任何解释。";

// ---- 字幕台历史列表 ----
export function renderCapList() {
  const box = $("capList");
  if (!box) return;
  box.innerHTML = "";
  if (!capItems.length) {
    box.appendChild(el("div", "empty", "还没有字幕记录"));
    paintCapHow();
    return;
  }
  for (const it of capItems) {
    const row = el("div", "cap-item");
    row.appendChild(el("time", null, it.t));
    row.appendChild(el("div", null, it.text));
    box.appendChild(row);
  }
  paintCapHow();
}
