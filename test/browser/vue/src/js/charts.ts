// @ts-nocheck
/* 指标与图表（来源：browser/index.html 2832-3579，原样搬运）
   速度表 / 上下文环 / 能力雷达 / 推理时序 / 抖动 / 吞吐曲线 / 体量 treemap + HUD 心跳。

   与单文件版的差异：单文件里 chart / gauge / 各画布引用 / tokenStamps / gaugeMax / peakTps 都
   因为「顶层 IIFE initTheme() 同步走到 applyTheme() 会顺带 draw*」而被迫提前到模块变量区声明，
   否则命中暂时性死区。模块化后 initTheme() 由 boot() 触发且 redraw=false（不画图），
   所有 draw* 都在 createApp().mount 之后、assignChartRefs() 填好画布引用才被调用，
   所以这些引用统一收在「let + assignChartRefs()」里，不再有 TDZ 风险。

   跨模块依赖：M / tokenStamps 供 infer.ts 写入与 run.ts 读取；running/lastLoop/lastTruncated
   供 drawGauge 读状态色；selected / MODELS / familyOf / applyModel / refreshSysInfo 供绘制与
   treemap 点击切模型；camBusy 供 gTag 显示 LIVE；tStart 供 drawPipe 计算耗时；hudDrawable 供心跳判定。 */
import { $, fmtMs, num, fmtBytes, setStatus } from "./dom";
import {
  selected, running, lastLoop, lastTruncated, setSelected, setLastLoop, setLastTruncated,
} from "./state";
import { MODELS, familyOf, applyModel, refreshSysInfo } from "./models";
import { camBusy } from "./caption";
import { tStart } from "./infer";

export let M = {
  ttft: null, total: 0, gen: 0, prompt: 0, tps: 0, e2e: 0,
};
export let tokenStamps = [];   // 每个生成 token 的时间戳（相对 tStart）

// 7 个画布引用：由 assignChartRefs() 在挂载后填，使各 draw* 在不依赖顶层执行序的前提下拿到元素
let gauge = null;
let chart = null;
let ctxRing = null;
let radarCv = null;
let pipeCv = null;
let jitterCv = null;
let treemapCv = null;

let gaugeMax = 10, peakTps = 0;

// HUD 是不是"真的画得出来"：主仪表与占用环都要求有可见尺寸。
// 原单文件里它写在 run 区（3913 行），但它读的 gauge / ctxRing 是**本模块**持有的画布引用，
// 所以模块化后归这里 —— run.ts 的心跳哨兵（hudPaintCount 停更探测）依赖它判断"画不动"，
// 验收脚本也是顺着这条链路确认 HUD 在真重绘。
export function hudDrawable() {
  return !!(gauge && gauge.clientWidth && ctxRing && ctxRing.clientWidth);
}

export function assignChartRefs() {
  gauge = $("gauge");
  chart = $("chart");
  ctxRing = $("ctxRing");
  radarCv = $("radar");
  pipeCv = $("pipe");
  jitterCv = $("jitter");
  treemapCv = $("treemap");
  // treemap 点击直接切模型：能切的只有"目录存在且已启用"的
  treemapCv.onclick = (e) => {
    const rect = treemapCv.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    for (const t of treemapHits) {
      if (x < t.x || x > t.x + t.w || y < t.y || y > t.y + t.h) continue;
      const m = (MODELS || []).find((mm) => mm.id === t.it.id);
      if (!m) return;
      if (!m.enabled || !m.exists) {
        setStatus($("modelStatus"), "warn", m.name + " 不可用（目录缺失或未启用），无法切换。");
        return;
      }
      setSelected(m);
      $("modelSelect").value = m.id;
      applyModel(m);
      refreshSysInfo();
      drawRadar(); drawTreemap();
      setStatus($("modelStatus"), "ok", "已通过体量图切换到 " + m.name);
      return;
    }
  };
}

// ---- 速度仪表盘（弧形表）----
export function paintMetrics() {
  $("mTtft").innerHTML = M.ttft == null ? "—" : fmtMs(M.ttft);
  $("mTps").innerHTML = M.tps > 0 ? num(M.tps, 1) + "<small>tok/s</small>" : "—";
  $("mE2e").innerHTML = M.e2e > 0 ? num(M.e2e, 1) + "<small>tok/s</small>" : "—";
  $("mGen").innerHTML = M.gen > 0 ? String(M.gen) + "<small>tok</small>" : "—";
  $("mPrompt").innerHTML = M.prompt > 0 ? String(M.prompt) + "<small>tok</small>" : "—";
  $("mTotal").innerHTML = M.total > 0 ? fmtMs(M.total) : "—";

  if (M.tps > peakTps) peakTps = M.tps;
  const want = Math.max(10, Math.ceil((peakTps * 1.25) / 5) * 5);
  if (want > gaugeMax) gaugeMax = want;
  drawGauge();
}

// ---- 弧形速度表 ----
// 注：量程自动上探（峰值涨了抬量程）在 paintMetrics() 里更新
function drawGauge() {
  if (!gauge || !gauge.clientWidth) return;
  const dpr = window.devicePixelRatio || 1;
  const w = gauge.clientWidth, h = gauge.clientHeight;
  if (gauge.width !== Math.round(w * dpr) || gauge.height !== Math.round(h * dpr)) {
    gauge.width = Math.round(w * dpr);
    gauge.height = Math.round(h * dpr);
  }
  const ctx = gauge.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const css = getComputedStyle(document.documentElement);
  const cA = css.getPropertyValue("--accent").trim() || "#6ea8fe";
  const cB = css.getPropertyValue("--accent-2").trim() || "#a78bfa";
  const cTrack = css.getPropertyValue("--panel-3").trim() || "#1b2330";
  const cMuted = css.getPropertyValue("--muted").trim() || "#76839a";
  const cText = css.getPropertyValue("--text").trim() || "#e8eef6";
  // 注意：本函数没有（也不该有）全局的 T —— 别的 draw* 函数各自 `const T = themeColors()`，
  // 那是它们**函数内**的局部变量，这里引用不到。下面这个 cErr 就是原有的 --err 取色。
  const cErr = css.getPropertyValue("--err").trim() || "#f87171";
  const mono = css.getPropertyValue("--mono");
  const sans = css.getPropertyValue("--sans");

  const cx = w / 2, cy = h * 0.56;
  // 半径同时受宽高约束：270° 量程最底点会到 cy + r，r 取值必须给下半圈留够空间
  const r = Math.max(26, Math.min(w / 2 - 16, h * 0.40));
  const A0 = Math.PI * 0.75, A1 = Math.PI * 2.25;   // 270° 量程
  const max = gaugeMax;
  const v = Math.max(0, Math.min(M.tps || 0, max));
  const frac = max > 0 ? v / max : 0;

  // 底轨
  ctx.lineCap = "round";
  ctx.lineWidth = 9;
  ctx.strokeStyle = cTrack;
  ctx.beginPath(); ctx.arc(cx, cy, r, A0, A1); ctx.stroke();

  // 刻度
  ctx.lineWidth = 1; ctx.strokeStyle = cTrack;
  for (let i = 0; i <= 10; i++) {
    const a = A0 + (A1 - A0) * i / 10;
    const r1 = r - 8, r2 = r - (i % 5 === 0 ? 14 : 11);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    ctx.stroke();
  }

  // 数值弧
  if (frac > 0.001) {
    const grad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    grad.addColorStop(0, cA); grad.addColorStop(1, cB);
    ctx.lineWidth = 9; ctx.lineCap = "round"; ctx.strokeStyle = grad;
    ctx.shadowColor = cA; ctx.shadowBlur = 12;
    ctx.beginPath(); ctx.arc(cx, cy, r, A0, A0 + (A1 - A0) * frac); ctx.stroke();
    ctx.shadowBlur = 0;
  }

  // 中心数值
  ctx.textAlign = "center";
  ctx.fillStyle = cText;
  ctx.font = "700 30px " + mono;
  ctx.fillText(M.tps > 0 ? M.tps.toFixed(1) : "—", cx, cy + 4);
  ctx.fillStyle = cMuted;
  ctx.font = "700 9.5px " + sans;
  ctx.fillText("TOK / S", cx, cy + 20);

  if ($("gPeak")) $("gPeak").textContent = peakTps > 0 ? peakTps.toFixed(1) : "—";
  if ($("gScale")) $("gScale").textContent = "0–" + max;
  if ($("gTag")) {
    // 结束态必须说清楚是"已完事"还是"被掐断"，别用 HOLD 这种两头都能解释的词。
    // 用户看到 HOLD + 一圈定格的仪表，第一反应就是"卡住了"——这正是本次报障的一部分。
    // ★ 字幕台也要算"正在推理"：它每帧都在真跑一次生成，仪表在动却挂着 DONE/IDLE 同样是撒谎。
    //   camBusy 只在 captionOnce() 这一帧真的在算时为 true，帧间隔的空档不会假装 LIVE。
    const inferring = running || camBusy;
    $("gTag").textContent = inferring
      ? "LIVE"
      : (M.tps > 0 ? (lastLoop ? "LOOP 复读" : (lastTruncated ? "CUT 截断" : "DONE")) : "IDLE");
    $("gTag").style.color = inferring ? cErr : "";
  }
}

/* ==========================================================================
   HUD 图表公共工具
   ========================================================================== */
// 统一处理 devicePixelRatio：所有 canvas 都必须走这一步，否则高分屏会糊。
// 返回 null 表示元素当前不可见（clientWidth 为 0，例如被折叠），调用方直接 return。
function fitCanvas(cv) {
  if (!cv || !cv.clientWidth || !cv.clientHeight) return null;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  return { c, w, h };
}
// 从 CSS 变量取色：主题一切换，canvas 里的颜色跟着变（深浅色都要能看）
export function themeColors() {
  const css = getComputedStyle(document.documentElement);
  const g = (k, d) => (css.getPropertyValue(k).trim() || d);
  return {
    accent: g("--accent", "#6ea8fe"), accent2: g("--accent-2", "#a78bfa"),
    glow: g("--glow", "#4dd8ff"),
    track: g("--panel-3", "#1b2330"), border: g("--border", "#232c3a"),
    muted: g("--muted", "#76839a"), text: g("--text", "#e8eef6"), text2: g("--text-2", "#b3c0d0"),
    ok: g("--ok", "#4ade80"), warn: g("--warn", "#fbbf24"), err: g("--err", "#f87171"),
    mono: g("--mono", "monospace"), sans: g("--sans", "sans-serif"),
  };
}
// 两个颜色之间线性插值（用于"越慢越红"的渐变），能吃 #rgb / #rrggbb / rgb()
function mixHex(a, b, t) {
  const parse = (s) => {
    s = String(s || "").trim();
    if (s.startsWith("#")) {
      if (s.length === 4) s = "#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
      return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
    }
    const m = s.match(/(\d+(?:\.\d+)?)/g);
    return m && m.length >= 3 ? [+m[0], +m[1], +m[2]] : [128, 128, 128];
  };
  const A = parse(a), B = parse(b);
  return "rgb(" + A.map((v, i) => Math.round(v + (B[i] - v) * Math.min(1, Math.max(0, t)))).join(",") + ")";
}
function fmtK(n) {
  if (n == null || !isFinite(n)) return "—";
  if (n < 1000) return String(Math.round(n));
  if (n < 1000000) return (n / 1000).toFixed(n < 10000 ? 1 : 0) + "K";
  return (n / 1000000).toFixed(1) + "M";
}
function roundRect(c, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
// 统一的空态：虚线框 + 居中提示，避免"一片空白不知道是坏了还是没数据"
function emptyCanvas(c, w, h, msg, T) {
  c.save();
  c.setLineDash([4, 4]);
  c.strokeStyle = T.border; c.lineWidth = 1;
  roundRect(c, 6.5, 6.5, Math.max(0, w - 13), Math.max(0, h - 13), 8);
  c.stroke();
  c.restore();
  c.fillStyle = T.muted; c.textAlign = "center"; c.textBaseline = "middle";
  c.font = "600 11px " + T.sans;
  c.fillText(msg, w / 2, h / 2);
  c.textBaseline = "alphabetic";
}
// 按宽度裁字，超长补省略号（treemap 的小格子必须裁，否则字会溢出格子）
function fitText(c, s, maxW, font) {
  c.font = font;
  if (c.measureText(s).width <= maxW) return s;
  let out = s;
  while (out.length > 1 && c.measureText(out + "…").width > maxW) out = out.slice(0, -1);
  return out + "…";
}

/* ==========================================================================
   ① 上下文窗口占用环
   分段全部是真实数据：输入 prompt token（含全部历史）/ 已生成 token / 剩余窗口。
   M.prompt 是"这一轮实际送进去的输入 token 总数"，所以它天然包含了多轮历史的开销——
   这正是"聊到第几轮会顶到窗口"最直观的一个数。
   ========================================================================== */
function drawCtxRing() {
  if (!ctxRing || !ctxRing.clientWidth) return;
  const fit = fitCanvas(ctxRing); if (!fit) return;
  const { c, w, h } = fit;
  const T = themeColors();
  const leg = $("ctxLegend");
  const ctxMax = selected && selected.ctx ? selected.ctx : 0;
  const cx = w / 2, cy = h / 2 + 2;
  const r = Math.max(22, Math.min(w / 2 - 18, h / 2 - 8));
  const lw = 12;

  c.lineWidth = lw; c.strokeStyle = T.track; c.lineCap = "butt";
  c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke();

  if (!ctxMax) {
    c.fillStyle = T.muted; c.textAlign = "center";
    c.font = "600 11px " + T.sans;
    c.fillText("未选择模型", cx, cy + 4);
    if (leg) leg.innerHTML = "";
    if ($("ctxHead")) $("ctxHead").textContent = "—";
    return;
  }

  const used = Math.max(0, (M.prompt || 0) + (M.gen || 0));
  const segs = [
    { v: M.prompt || 0, col: T.accent },
    { v: M.gen || 0, col: T.accent2 },
  ];
  let a0 = -Math.PI / 2;
  for (const s of segs) {
    const f = Math.min(1, s.v / ctxMax);
    if (f <= 0.0006) continue;
    const a1 = a0 + f * Math.PI * 2;
    c.lineWidth = lw; c.strokeStyle = s.col;
    c.shadowColor = s.col; c.shadowBlur = 12;
    c.beginPath(); c.arc(cx, cy, r, a0, a1); c.stroke();
    c.shadowBlur = 0;
    a0 = a1;
  }

  const pct = Math.min(100, (used / ctxMax) * 100);
  c.textAlign = "center";
  c.fillStyle = T.text; c.font = "700 23px " + T.mono;
  c.fillText(pct >= 10 ? pct.toFixed(0) + "%" : pct.toFixed(1) + "%", cx, cy + 2);
  c.fillStyle = T.muted; c.font = "600 9px " + T.sans;
  c.fillText(fmtK(used) + " / " + fmtK(ctxMax) + " TOK", cx, cy + 17);

  if ($("ctxHead")) {
    $("ctxHead").textContent = (ctxMax >= 8192 ? Math.round(ctxMax / 1024) + "K" : ctxMax) + " CTX";
  }
  if (leg) {
    leg.innerHTML = "";
    const add = (col, k, v) => {
      const sp = document.createElement("span");
      const i = document.createElement("i"); i.style.background = col;
      sp.appendChild(i);
      sp.appendChild(document.createTextNode(k + " "));
      const b = document.createElement("b"); b.textContent = v;
      sp.appendChild(b);
      leg.appendChild(sp);
    };
    add(T.accent, "输入", fmtK(M.prompt || 0));
    add(T.accent2, "生成", fmtK(M.gen || 0));
    add(T.track, "剩余", fmtK(Math.max(0, ctxMax - used)));
  }
}

/* ==========================================================================
   ② 模型能力雷达
   5 根轴全部取自模型清单的真实字段，没有任何估算：
     视觉 / 视频 / 语种 / 上下文 / 视觉 token 上限
   虚线多边形是同家族均值——一眼看出"这个档位在家族里算什么水平"。
   ========================================================================== */
function ctxScore(v) {
  if (!v) return 0;
  const lo = Math.log2(1024), hi = Math.log2(262144);   // 1K → 256K
  return Math.max(0, Math.min(1, (Math.log2(Math.max(1024, v)) - lo) / (hi - lo)));
}
function radarAxes(m) {
  if (!m) return [];
  const mods = m.modalities || [];
  return [
    { k: "视觉", v: m.hasVision ? 1 : 0 },
    { k: "视频", v: (mods.includes("video") || m.hasVideoToken) ? 1 : 0 },
    { k: "语种", v: Math.min(1, (m.langs || 0) / 12) },
    { k: "上下文", v: ctxScore(m.ctx) },
    { k: "视觉上限", v: m.maxImageTokens ? Math.min(1, m.maxImageTokens / 1024) : 0 },
  ];
}
export function drawRadar() {
  if (!radarCv || !radarCv.clientWidth) return;
  const fit = fitCanvas(radarCv); if (!fit) return;
  const { c, w, h } = fit;
  const T = themeColors();
  const leg = $("radarLegend");
  if (!selected) {
    emptyCanvas(c, w, h, "未选择模型", T);
    if (leg) leg.innerHTML = "";
    if ($("radarHead")) $("radarHead").textContent = "—";
    return;
  }
  const axes = radarAxes(selected);
  const n = axes.length;
  const cx = w / 2, cy = h / 2 + 3;
  const R = Math.max(22, Math.min(w / 2 - 36, h / 2 - 20));

  // 网格：同心 5 圈 + 辐条
  c.strokeStyle = T.border; c.lineWidth = 1;
  for (let ring = 1; ring <= 5; ring++) {
    c.beginPath();
    for (let i = 0; i <= n; i++) {
      const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
      const rr = (R * ring) / 5;
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
    }
    c.stroke();
  }
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
    c.beginPath(); c.moveTo(cx, cy);
    c.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    c.stroke();
  }

  const poly = (vals, col, fillAlpha, dash) => {
    c.save();
    if (dash) c.setLineDash(dash);
    c.beginPath();
    for (let i = 0; i <= n; i++) {
      const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
      const rr = R * Math.max(0, Math.min(1, vals[i % n]));
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
    }
    c.closePath();
    if (fillAlpha) { c.globalAlpha = fillAlpha; c.fillStyle = col; c.fill(); c.globalAlpha = 1; }
    c.strokeStyle = col; c.lineWidth = 1.6; c.stroke();
    c.restore();
  };

  // 家族均值对照（同家族、目录存在）
  const fam = familyOf(selected);
  const peers = (MODELS || []).filter((m) => familyOf(m) === fam && m.exists !== false);
  if (peers.length > 1) {
    const avg = new Array(n).fill(0);
    for (const p of peers) {
      const ax = radarAxes(p);
      for (let i = 0; i < n; i++) avg[i] += ax[i].v / peers.length;
    }
    poly(avg, T.muted, 0, [3, 3]);
  }

  const vals = axes.map((a) => a.v);
  const grad = c.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
  grad.addColorStop(0, T.glow);
  grad.addColorStop(1, T.accent2);
  poly(vals, grad, 0.18);

  // 顶点光点
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
    const rr = R * Math.max(0, Math.min(1, vals[i]));
    c.fillStyle = T.glow;
    c.shadowColor = T.glow; c.shadowBlur = 8;
    c.beginPath(); c.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 2.6, 0, Math.PI * 2); c.fill();
    c.shadowBlur = 0;
  }
  // 轴标签
  c.fillStyle = T.muted; c.font = "600 9px " + T.sans;
  c.textAlign = "center"; c.textBaseline = "middle";
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
    const lr = R + 13;
    c.fillText(axes[i].k, cx + Math.cos(a) * lr, cy + Math.sin(a) * lr);
  }
  c.textBaseline = "alphabetic";

  if ($("radarHead")) {
    $("radarHead").textContent = fam.replace(/\s*(家族|视觉|文本)\s*$/, "").trim() || "—";
  }
  if (leg) {
    leg.innerHTML = "";
    const s1 = document.createElement("span"); s1.textContent = "实心 = 当前模型"; leg.appendChild(s1);
    if (peers.length > 1) {
      const s2 = document.createElement("span"); s2.textContent = "虚线 = 家族均值"; leg.appendChild(s2);
    }
  }
}

/* ==========================================================================
   ③ 推理阶段时序
   只用两个真实可观测的阶段，不编造"图像编码耗时"这种测不到的段：
     PREFILL = 首 token 延迟（含图片编码 + 提示词预填充）
     DECODE  = 总耗时 − PREFILL
   解码段上叠每个 token 的刻度，token 疏密一眼可见（卡顿的直觉来源就在这里）。
   ========================================================================== */
function drawPipe() {
  if (!pipeCv || !pipeCv.clientWidth) return;
  const fit = fitCanvas(pipeCv); if (!fit) return;
  const { c, w, h } = fit;
  const T = themeColors();
  const info = $("pipeInfo");

  const elapsed = M.total > 0 ? M.total : (tStart ? performance.now() - tStart : 0);
  if (!M.gen || elapsed <= 0) {
    emptyCanvas(c, w, h, "等待推理 …", T);
    if (info) info.textContent = "等待推理 …";
    return;
  }
  const ttft = Math.max(0, M.ttft || 0);
  const dec = Math.max(1, elapsed - ttft);
  const x0 = 14, x1 = w - 14, bw = Math.max(24, x1 - x0);
  const y0 = 30, bh = 30;
  const wPre = Math.max(2, bw * (ttft / elapsed));

  roundRect(c, x0, y0, bw, bh, 7); c.fillStyle = T.track; c.fill();

  if (ttft > 0) {
    c.save();
    roundRect(c, x0, y0, wPre, bh, 7); c.clip();
    c.fillStyle = T.glow; c.shadowColor = T.glow; c.shadowBlur = 14;
    c.fillRect(x0, y0, wPre, bh);
    c.restore();
  }
  const g = c.createLinearGradient(x0 + wPre, 0, x1, 0);
  g.addColorStop(0, T.accent);
  g.addColorStop(1, T.accent2);
  c.save();
  roundRect(c, x0 + wPre, y0, bw - wPre, bh, 7); c.clip();
  c.fillStyle = g; c.fillRect(x0 + wPre, y0, bw - wPre, bh);
  for (const t of tokenStamps) {
    const px = x0 + bw * Math.min(1, t / elapsed);
    c.fillStyle = "rgba(255,255,255,.42)";
    c.fillRect(px, y0 + bh - 9, 1, 9);
  }
  c.restore();

  // 首 token 分隔线
  c.strokeStyle = "rgba(255,255,255,.5)"; c.lineWidth = 1;
  c.beginPath(); c.moveTo(x0 + wPre, y0 - 4); c.lineTo(x0 + wPre, y0 + bh + 4); c.stroke();

  c.font = "700 9.5px " + T.sans; c.fillStyle = T.muted;
  c.textAlign = "left";  c.fillText("PREFILL " + ttft.toFixed(0) + " ms", x0, y0 - 12);
  c.textAlign = "right"; c.fillText("DECODE " + M.gen + " tok · " + dec.toFixed(0) + " ms · " + (M.tps || 0).toFixed(1) + " tok/s", x1, y0 - 12);

  c.fillStyle = "rgba(255,255,255,.88)"; c.font = "700 9px " + T.mono;
  c.textAlign = "left";
  if (wPre > 78) c.fillText("首 token", x0 + 7, y0 + 19);
  c.textAlign = "right";
  if (bw - wPre > 96) c.fillText("逐 token 解码", x1 - 7, y0 + 19);

  c.fillStyle = T.muted; c.font = "600 9px " + T.mono;
  c.textAlign = "left";   c.fillText("0", x0, y0 + bh + 18);
  c.textAlign = "center"; c.fillText((elapsed / 2000).toFixed(2) + "s", x0 + bw / 2, y0 + bh + 18);
  c.textAlign = "right";  c.fillText((elapsed / 1000).toFixed(2) + "s", x1, y0 + bh + 18);
  c.textAlign = "left";

  if (info) info.textContent = "prefill " + ttft.toFixed(0) + " ms · decode " + M.gen + " tok";
}

/* ==========================================================================
   ④ 逐 token 间隔（抖动）
   累计曲线看的是"平均快慢"，这里看的是"稳不稳"。
   第 1 个间隔里包含 prefill，会把量纲拉爆，所以从第 2 个间隔开始画。
   ========================================================================== */
function drawJitter() {
  if (!jitterCv || !jitterCv.clientWidth) return;
  const fit = fitCanvas(jitterCv); if (!fit) return;
  const { c, w, h } = fit;
  const T = themeColors();
  const info = $("jitterInfo");

  const dts = [];
  for (let i = 2; i < tokenStamps.length; i++) dts.push(tokenStamps[i] - tokenStamps[i - 1]);
  if (dts.length < 2) {
    emptyCanvas(c, w, h, "等待推理 …", T);
    if (info) info.textContent = "—";
    return;
  }
  const srt = [...dts].sort((a, b) => a - b);
  const q = (p) => srt[Math.min(srt.length - 1, Math.floor(srt.length * p))];
  const p50 = q(0.5), p95 = q(0.95), mx = srt[srt.length - 1];
  const scale = Math.max(p95, 1);
  const padB = 13, padT = 6;
  const base = h - padB, avail = base - padT;
  const bw = w / dts.length;

  for (let i = 0; i < dts.length; i++) {
    const v = Math.min(1, dts[i] / scale);
    const bhh = Math.max(1, v * avail);
    c.fillStyle = mixHex(T.glow, T.err, v);
    c.fillRect(i * bw, base - bhh, Math.max(1, bw - 0.4), bhh);
  }
  // p95 参考线
  const y95 = base - Math.min(1, p95 / scale) * avail;
  c.save();
  c.setLineDash([3, 3]); c.strokeStyle = T.warn; c.lineWidth = 1;
  c.beginPath(); c.moveTo(0, y95); c.lineTo(w, y95); c.stroke();
  c.restore();

  c.fillStyle = T.muted; c.font = "600 9px " + T.mono; c.textAlign = "left";
  c.fillText("间隔 p50 " + p50.toFixed(1) + " ms · p95 " + p95.toFixed(1) + " ms · 最大 " + mx.toFixed(1) + " ms", 2, h - 2);

  if (info) info.textContent = "p50 " + p50.toFixed(1) + " ms";
}

/* ==========================================================================
   ⑤ 模型体量分布（treemap）
   面积 ∝ 磁盘占用。点击格子可直接切换模型——把"选模型"从下拉变成空间记忆。
   ========================================================================== */
function layoutTreemap(items, x, y, w, h, out) {
  if (!items.length || w <= 0 || h <= 0) return;
  if (items.length === 1) { out.push({ it: items[0], x, y, w, h }); return; }
  const total = items.reduce((s, i) => s + i.v, 0);
  if (total <= 0) return;
  let acc = 0, n = 0;
  while (n < items.length - 1) {
    if (n > 0 && acc + items[n].v >= total / 2) break;
    acc += items[n].v; n++;
  }
  if (n === 0) n = 1;
  const first = items.slice(0, n), rest = items.slice(n);
  const frac = first.reduce((s, i) => s + i.v, 0) / total;
  if (w >= h) {
    layoutTreemap(first, x, y, w * frac, h, out);
    layoutTreemap(rest, x + w * frac, y, w * (1 - frac), h, out);
  } else {
    layoutTreemap(first, x, y, w, h * frac, out);
    layoutTreemap(rest, x, y + h * frac, w, h * (1 - frac), out);
  }
}
const FAM_COLORS = ["#4dd8ff", "#a78bfa", "#34d399", "#fbbf24"];
function familyColor(f) {
  const i = ["Qwen3.5 家族", "LFM2.5-VL 视觉", "LFM2.5 文本"].indexOf(f);
  return FAM_COLORS[i >= 0 ? i : 3];
}
let treemapHits = [];
export function drawTreemap() {
  if (!treemapCv || !treemapCv.clientWidth) return;
  const fit = fitCanvas(treemapCv); if (!fit) return;
  const { c, w, h } = fit;
  const T = themeColors();
  const info = $("treemapInfo");
  treemapHits = [];

  const items = (MODELS || [])
    .filter((m) => m.total > 0)
    .map((m) => ({ id: m.id, name: m.name, v: m.total, fam: familyOf(m), usable: !!(m.enabled && m.exists) }))
    .sort((a, b) => b.v - a.v);
  if (!items.length) {
    emptyCanvas(c, w, h, "没有可统计的模型体积", T);
    if (info) info.textContent = "—";
    return;
  }
  const out = [];
  layoutTreemap(items, 2, 2, Math.max(1, w - 4), Math.max(1, h - 4), out);
  const totalBytes = items.reduce((s, i) => s + i.v, 0);

  for (const r of out) {
    const col = familyColor(r.fam);
    const bw2 = Math.max(0, r.w - 2), bh2 = Math.max(0, r.h - 2);
    c.globalAlpha = r.usable ? 0.16 : 0.06;
    c.fillStyle = col;
    roundRect(c, r.x + 1, r.y + 1, bw2, bh2, 4); c.fill();
    c.globalAlpha = r.usable ? 0.7 : 0.28;
    c.strokeStyle = col; c.lineWidth = 1;
    roundRect(c, r.x + 1, r.y + 1, bw2, bh2, 4); c.stroke();
    c.globalAlpha = 1;

    if (selected && selected.id === r.it.id) {
      c.save();
      c.strokeStyle = T.text; c.lineWidth = 2;
      c.shadowColor = col; c.shadowBlur = 12;
      roundRect(c, r.x + 1.5, r.y + 1.5, Math.max(0, r.w - 3), Math.max(0, r.h - 3), 4);
      c.stroke();
      c.restore();
    }
    if (r.w > 64 && r.h > 28) {
      c.textAlign = "left";
      c.fillStyle = T.text;
      c.fillText(fitText(c, r.it.name, r.w - 12, "700 10px " + T.sans), r.x + 6, r.y + 15);
      c.fillStyle = col; c.font = "600 9px " + T.mono;
      c.fillText(fmtBytes(r.it.v), r.x + 6, r.y + 27);
    } else if (r.w > 30 && r.h > 14) {
      c.textAlign = "left";
      c.fillStyle = col; c.font = "600 8.5px " + T.mono;
      c.fillText(fmtBytes(r.it.v), r.x + 4, r.y + 12);
    }
    treemapHits.push(r);
  }
  if (info) info.textContent = fmtBytes(totalBytes) + " · " + items.length + " 个模型";
}

let metricQueued = false;
let hudTick = 0;
// HUD 心跳：每完成一帧遥测重绘就 +1。
// 用途见 startHudWatch()：生成本身在推进、但这个计数不涨 = 画面真的冻住了。
export let hudPaintCount = 0;
export function queueMetrics() {
  if (metricQueued) return;
  metricQueued = true;
  requestAnimationFrame(() => {
    // ★ metricQueued 的复位不能和"可能抛异常的事"混在一起。
    //   原写法：metricQueued=false 之后连着调 4 个 draw*，中间任何一个抛，
    //   这一帧就断在那儿 —— 好在复位已经在前面，不会锁死；
    //   但后面的 draw* 全都不会执行，HUD 会"少一块"而且只报一次错。
    //   更要命的是 drawJitter 在最后：它一抛，同一帧里已经画好的也不受影响，
    //   但下一帧若在 paintMetrics 抛，就会一路静默下去，表现成
    //   「文字还在出，但吞吐遥测 / 抖动 / 解码速度全部定格」——极难对上号。
    //   这里逐个 try：一处坏掉不拖垮其余，且错误照常可见。
    metricQueued = false;
    try { paintMetrics(); } catch (e) { console.error("paintMetrics", e); }
    try { drawChart(); } catch (e) { console.error("drawChart", e); }
    try { drawPipe(); } catch (e) { console.error("drawPipe", e); }
    try { drawCtxRing(); } catch (e) { console.error("drawCtxRing", e); }
    // 抖动图是"一个 token 一根柱子"，maxTokens 拉满时每帧重画成本偏高，隔 3 帧刷一次即可
    if (++hudTick % 3 === 0) { try { drawJitter(); } catch (e) { console.error("drawJitter", e); } }
    // 只有"确实画得出来"才算一次心跳：画布被藏起来 / 尺寸为 0 时各 draw* 会静默早退，
    // 这时计数不该涨 —— 否则哨兵看不见"画面确实没在动"。
    if (hudDrawable()) hudPaintCount++;
  });
}

export function computeTps() {
  if (tokenStamps.length < 2) return 0;
  // 解码速度：排除首 token 延迟，用最近 N 个 token 的窗口
  const win = Math.min(24, tokenStamps.length);
  const from = tokenStamps.length - win;
  const dt = (tokenStamps[tokenStamps.length - 1] - tokenStamps[from]) / 1000;
  if (dt <= 0.001) return 0;
  return (win - 1) / dt;
}

export function resetMetrics() {
  M.ttft = null; M.total = 0; M.gen = 0; M.prompt = 0; M.tps = 0; M.e2e = 0;
  tokenStamps = [];
  peakTps = 0; gaugeMax = 10;
  setLastTruncated(false);   // 新一轮开始，先摘掉上一轮的「CUT 截断」标记
  setLastLoop(null);         // 同理，「LOOP 复读」标记只属于上一轮
  paintMetrics();
  queueMetrics();
}

// ---- 吞吐曲线 ----
function drawChart() {
  const dpr = window.devicePixelRatio || 1;
  const w = chart.clientWidth, h = chart.clientHeight;
  if (!w || !h) return;
  if (chart.width !== Math.round(w * dpr) || chart.height !== Math.round(h * dpr)) {
    chart.width = Math.round(w * dpr);
    chart.height = Math.round(h * dpr);
  }
  const ctx = chart.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const css = getComputedStyle(document.documentElement);
  const cLine = css.getPropertyValue("--accent").trim() || "#6ea8fe";
  const cLine2 = css.getPropertyValue("--accent-2").trim() || "#a78bfa";
  const cGrid = css.getPropertyValue("--border").trim() || "#232c3a";
  const cMuted = css.getPropertyValue("--muted").trim() || "#76839a";

  // 网格
  ctx.strokeStyle = cGrid; ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const y = Math.round((h - 18) * i / 3) + 0.5;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }

  // 计算瞬时速度序列
  const series = [];
  for (let i = 1; i < tokenStamps.length; i++) {
    const dt = (tokenStamps[i] - tokenStamps[i - 1]) / 1000;
    if (dt > 0) series.push(1 / dt);
  }
  // 5 点滑动平均
  const sm = [];
  for (let i = 0; i < series.length; i++) {
    const a = Math.max(0, i - 4);
    let s = 0, n = 0;
    for (let j = a; j <= i; j++) { s += series[j]; n++; }
    sm.push(s / n);
  }

  if (sm.length < 2) {
    ctx.fillStyle = cMuted; ctx.font = "11px " + css.getPropertyValue("--mono");
    ctx.fillText("等待 token ...", 8, h / 2);
    return;
  }
  // 只画最近 220 个点
  const pts = sm.slice(-220);
  const max = Math.max(...pts, 1);
  const px = (i) => (i / (pts.length - 1)) * w;
  const py = (v) => (h - 18) - (v / max) * (h - 26);

  // 填充
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, cLine + "55");
  grad.addColorStop(1, cLine + "00");
  ctx.beginPath();
  ctx.moveTo(px(0), h - 18);
  for (let i = 0; i < pts.length; i++) ctx.lineTo(px(i), py(pts[i]));
  ctx.lineTo(px(pts.length - 1), h - 18);
  ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();

  // 折线
  const lg = ctx.createLinearGradient(0, 0, w, 0);
  lg.addColorStop(0, cLine); lg.addColorStop(1, cLine2);
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const x = px(i), y = py(pts[i]);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.strokeStyle = lg; ctx.lineWidth = 1.8; ctx.lineJoin = "round"; ctx.stroke();

  // 峰值标注
  ctx.fillStyle = cMuted; ctx.font = "10px " + css.getPropertyValue("--mono");
  ctx.fillText(max.toFixed(0) + " tok/s", 6, 12);
  $("chartInfo").textContent = pts.length + " 采样 · 峰值 " + max.toFixed(1) + " · 当前 " + pts[pts.length - 1].toFixed(1) + " tok/s";
}

// resize 重绘：挂一次全局监听即可（事件触发时画布早已存在）
window.addEventListener("resize", () => {
  drawChart(); drawGauge(); drawCtxRing(); drawRadar(); drawPipe(); drawJitter(); drawTreemap();
});

// 集中导出：这 5 个绘图函数原本是本模块私有（只在 charts.ts 内部被调用），
// 但拆分后 theme.ts / models.ts / infer.ts / run.ts / route.ts / boot.ts 都要重绘它们
// （切主题、换模型、推理刷新点、换屏、启动首次绘制），所以在这里统一开出口。
export { drawGauge, drawCtxRing, drawPipe, drawJitter, drawChart };
