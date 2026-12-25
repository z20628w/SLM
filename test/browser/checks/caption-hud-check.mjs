// 「实时画面字幕跑起来时，遥测面板会不会动」的验收脚本（CDP 真驱动，真跑推理）。
//
// 用法：先起 server.mjs，然后  node caption-hud-check.mjs
//       结果写同目录 caption-hud-check.out
//
// 背景（2026-10-10 报障）：
//   用户问「为什么实时画面字幕运行的时候吞吐遥测这些不会动」。
//   根因：字幕台每帧调的是 runInference({ silent: true })，而 silent 这个开关
//   **同时关掉了两件不相干的事**：① 不进对话流（合理）② 不刷遥测面板（就是这个问题）。
//   M 里的 prompt/gen/tps/ttft 一直在更新，但没有任何一处去重绘 → 五块 canvas 全程定格。
//   修法：把「刷不刷面板」拆成独立的 hud 选项，字幕台传 hud:true。见 README 6.28。
//
// 摄像头用 Chrome 的假设备（--use-fake-device-for-media-stream），无头环境也能出画面。
// 模型选 lfm2.5-vl-450m：它是 12 台里挂了 caption 字幕台的（能力卡 apps 含 caption）。
//
// 断言分四组：
//   A 字幕台真的跑起来了（在出字幕）
//   B ★ 五块 canvas 面板全程都在重绘（本脚本的正面判据）
//   C 文字读数（#mGen / #mTps）也跟着变，且 gTag 出现过 LIVE
//   D silent 的契约没被破坏：对话区一个模型气泡都没多；且与对话推理互斥
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9241;
const TARGET = "http://127.0.0.1:8787/#/m/lfm2.5-vl-450m-onnx";
const OUT = [];
const FAIL = [];
let PASS = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profileDir = path.join(DIR, "_cap_profile");
let chrome = null;

const CANVASES = ["gauge", "chart", "jitter", "pipe", "ctxRing"];
const CANVAS_CN = {
  gauge: "解码速度表  #gauge",
  chart: "吞吐曲线    #chart",
  jitter: "token间隔抖动 #jitter",
  pipe: "推理阶段时序 #pipe",
  ctxRing: "上下文占用环 #ctxRing",
};

function ok(cond, label, detail) {
  OUT.push("  " + (cond ? "✔" : "✘") + " " + label + (detail ? "   " + detail : ""));
  if (cond) PASS++; else FAIL.push(label + (detail ? "  " + detail : ""));
  return cond;
}

async function waitJson(url, timeout = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch {}
    await sleep(250);
  }
  throw new Error("等待超时: " + url);
}

// 一次采完：五块画布指纹 + 全部文字读数 + 字幕台状态 + 对话区气泡数
const PROBE = `(()=>{
  const hash = (id) => {
    const c = document.getElementById(id);
    if (!c || !c.width || !c.height) return "empty";
    const d = c.toDataURL();
    let h = 0;
    for (let i = 0; i < d.length; i += 7) h = (h * 31 + d.charCodeAt(i)) | 0;
    return d.length + ":" + (h >>> 0).toString(16);
  };
  const cv = {};
  for (const id of ["gauge","chart","jitter","pipe","ctxRing"]) cv[id] = hash(id);
  const t = (id) => { const n = document.getElementById(id); return n ? (n.textContent || "").replace(/\\s+/g," ").trim() : null; };
  const st = window.__slm;
  return JSON.stringify({
    cv,
    m: { gen: st.M.gen, tps: +st.M.tps.toFixed(2), ttft: st.M.ttft == null ? null : Math.round(st.M.ttft), prompt: st.M.prompt },
    txt: { mGen: t("mGen"), mTps: t("mTps"), mTtft: t("mTtft"), gTag: t("gTag"), caption: t("caption"), camFps: t("camFps") },
    turnsAI: document.querySelectorAll(".turn.ai").length,
    capRows: document.querySelectorAll("#capList .cap-item").length,
    camRunning: !!st.camRunning,
    run: !!st.running,
  });
})()`;

try {
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  chrome = spawn(CHROME, [
    "--headless=new", "--enable-unsafe-webgpu", "--no-first-run", "--no-default-browser-check",
    "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    "--window-size=1600,900", `--remote-debugging-port=${CDP}`, `--user-data-dir=${profileDir}`,
    TARGET,
  ], { stdio: "ignore" });

  await waitJson(`http://127.0.0.1:${CDP}/json/version`);
  let page = null;
  for (let i = 0; i < 80 && !page; i++) {
    const list = await waitJson(`http://127.0.0.1:${CDP}/json/list`);
    page = list.find((t) => t.type === "page" && /127\.0\.0\.1:8787/.test(t.url));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("没找到页面 target");

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws error")); });
  let msgId = 0; const pending = new Map();
  const exceptions = [];
  const consoleErr = [];
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); return; }
    if (m.method === "Runtime.consoleAPICalled") {
      const t = m.params.type;
      if (t !== "error" && t !== "warning") return;
      const txt = (m.params.args || []).map((a) => a.value !== undefined ? a.value : (a.description || a.type)).join(" ");
      consoleErr.push(t + ": " + txt.slice(0, 200));
    }
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      exceptions.push(String(d.exception ? d.exception.description : d.text).split("\n").slice(0, 3).join("\n      "));
    }
  };
  const send = (method, params) => new Promise((res, rej) => {
    const id = ++msgId; pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  async function ev(expr) {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) return "<异常> " + (r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text);
    return r.result.value;
  }
  await send("Runtime.enable");
  await sleep(9000);

  // 摄像头权限：假设备 + fake-ui 已自动放行，这里确认页面上确实拿得到流
  const mediaOk = await ev("navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'");
  OUT.push("getUserMedia 可用 = " + mediaOk);

  await ev("(()=>{ const d=document.getElementById('device'); d.value='webgpu'; d.dispatchEvent(new Event('change')); return 1; })()");
  await ev("document.getElementById('btnLoad').click()");
  {
    const t0 = Date.now(); let last = "";
    while (Date.now() - t0 < 300000) {
      await sleep(2500);
      const s = String(await ev("(()=>{const n=document.getElementById('loadStatus'); return n?n.textContent:'';})()"));
      if (s !== last) { last = s; OUT.push("[load " + Math.round((Date.now() - t0) / 1000) + "s] " + s.replace(/\s+/g, " ").slice(0, 130)); }
      if (/加载完成|加载失败/.test(s)) break;
    }
  }
  OUT.push("");

  // 确认字幕台确实被挂载了（能力卡说这台有 caption）
  const capCard = await ev("(()=>{ const n=document.getElementById('capCard'); if(!n) return 'no-node'; const cs=getComputedStyle(n); return cs.display+'/'+cs.visibility+' h='+n.offsetHeight; })()");
  OUT.push("字幕台 #capCard = " + capCard);
  OUT.push("isVLM = " + await ev("window.__slm.isVLM"));
  OUT.push("");

  // 跑得快一点：帧间隔拉到最小、抓帧尺寸压小
  await ev("(()=>{ const a=document.getElementById('interval'); a.value='200'; a.dispatchEvent(new Event('input',{bubbles:true})); const b=document.getElementById('frameSize'); b.value='128'; b.dispatchEvent(new Event('input',{bubbles:true})); const c=document.getElementById('capMax'); c.value='5'; c.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()");
  await sleep(300);

  const base = JSON.parse(await ev(PROBE));
  OUT.push("开跑前：gTag=" + JSON.stringify(base.txt.gTag) + "  #mGen=" + JSON.stringify(base.txt.mGen) + "  对话气泡=" + base.turnsAI);
  OUT.push("");

  OUT.push("========== 启动实时画面字幕（Chrome 假摄像头）==========");
  await ev("document.getElementById('btnCam').click()");

  const samples = [base];
  const t0 = Date.now();
  let mutexChecked = false, mutexStatus = "", mutexRan = null;
  while (Date.now() - t0 < 170000) {
    await sleep(400);
    const s = JSON.parse(await ev(PROBE));
    samples.push(s);
    // 有了第一条字幕之后，顺手验一次互斥：字幕台跑着时不许开对话推理
    if (!mutexChecked && s.capRows > 0) {
      mutexChecked = true;
      await ev("document.getElementById('prompt').value='互斥测试'; document.getElementById('btnRun').click()");
      await sleep(500);
      mutexStatus = String(await ev("(()=>{const n=document.getElementById('runStatus');return n?n.textContent:'';})()"));
      mutexRan = JSON.parse(await ev(PROBE)).run;
    }
    if (s.capRows >= 4) break;
  }
  const tail = samples[samples.length - 1];
  OUT.push("  采样点 = " + samples.length + " 个（每 ~400ms 一采）");
  OUT.push("  字幕条数 = " + tail.capRows + "   当前字幕 = " + JSON.stringify((tail.txt.caption || "").slice(0, 60)));
  OUT.push("  camFps 行 = " + JSON.stringify(tail.txt.camFps));
  OUT.push("");

  // 逐面板统计"出现过多少种不同画面"
  const kinds = {};
  for (const id of CANVASES) kinds[id] = new Set(samples.map((s) => s.cv[id])).size;
  const txtKinds = {};
  for (const k of ["mGen", "mTps", "mTtft", "gTag"]) txtKinds[k] = new Set(samples.map((s) => s.txt[k])).size;
  const liveSeen = samples.some((s) => s.txt.gTag === "LIVE");
  const liveTimes = samples.filter((s) => s.txt.gTag === "LIVE").length;

  OUT.push("  画布面板            出现过的不同画面数（= 实际重绘次数）");
  for (const id of CANVASES) {
    const n = kinds[id];
    OUT.push("    " + CANVAS_CN[id].padEnd(20) + " " + String(n).padStart(3) + (n <= 1 ? "   ← ★ 全程未重绘" : ""));
  }
  OUT.push("");
  OUT.push("  文字读数            出现过的不同值个数");
  for (const k of Object.keys(txtKinds)) OUT.push("    " + k.padEnd(20) + " " + String(txtKinds[k]).padStart(3));
  OUT.push("  gTag 出现 LIVE 的采样点 = " + liveTimes + " / " + samples.length);
  OUT.push("");

  // 停止字幕台
  await ev("(()=>{ const b=document.getElementById('btnCamStop'); if(b) b.click(); return 1; })()");
  await sleep(1500);
  const after = JSON.parse(await ev(PROBE));
  OUT.push("  停止后：gTag=" + JSON.stringify(after.txt.gTag) + "  camRunning=" + after.camRunning + "  对话气泡=" + after.turnsAI);
  OUT.push("");

  OUT.push("========== 断言 ==========");
  OUT.push("  —— A 字幕台确实跑起来了 ——");
  ok(tail.capRows >= 3, "生成了至少 3 条字幕", "capRows=" + tail.capRows);
  ok(!!(tail.txt.caption && tail.txt.caption.length > 1), "「当前字幕」有内容", JSON.stringify((tail.txt.caption || "").slice(0, 40)));
  ok(tail.txt.mGen !== null && tail.txt.mGen !== "—", "#mGen 有读数", JSON.stringify(tail.txt.mGen));

  OUT.push("  —— B ★ 五块面板全程都在重绘（这就是报障的判据）——");
  for (const id of CANVASES) {
    const n = kinds[id];
    ok(n > 1, "★ " + CANVAS_CN[id] + " 在字幕运行期间有重绘", "不同画面 " + n + " 种");
  }

  OUT.push("  —— C 文字读数与状态标签 ——");
  ok(txtKinds.mGen > 1, "★ #mGen 读数在变", "出现 " + txtKinds.mGen + " 个不同值");
  ok(txtKinds.mTps > 1, "★ #mTps 读数在变", "出现 " + txtKinds.mTps + " 个不同值");
  ok(txtKinds.mTtft > 1, "★ #mTtft 读数在变（首 token 延迟也在刷新）", "出现 " + txtKinds.mTtft + " 个不同值");
  ok(liveSeen, "★ 字幕台在算的时候 #gTag 显示 LIVE", "LIVE 出现 " + liveTimes + " 次");
  ok(/DONE|IDLE|CUT/.test(String(after.txt.gTag || "")), "停止后 #gTag 回到 DONE/IDLE", JSON.stringify(after.txt.gTag));

  OUT.push("  —— D silent 契约与互斥 ——");
  ok(tail.turnsAI === 0, "★ 对话区一个模型气泡都没多（silent 的契约仍成立）", "气泡数 = " + tail.turnsAI);
  ok(mutexChecked, "互斥测试确实执行到了", mutexChecked ? "" : "没等到字幕");
  ok(/实时画面字幕正在跑/.test(mutexStatus), "★ 字幕台运行中点「开始推理」被拦住并给出原因", mutexStatus.slice(0, 70));
  ok(mutexRan === false, "★ 且对话推理确实没有真的启动", "running=" + mutexRan);

  OUT.push("");
  OUT.push("  未捕获异常 = " + exceptions.length + " 条");
  exceptions.slice(-4).forEach((x) => OUT.push("      → " + x));
  OUT.push("  console error/warn = " + consoleErr.length + " 条");
  consoleErr.slice(-6).forEach((x) => OUT.push("      → " + x));

  OUT.push("");
  OUT.push("========== 结论 ==========");
  if (!FAIL.length) OUT.push("  ✔ 全部 " + PASS + " 条断言通过");
  else { OUT.push("  ✘ " + FAIL.length + " 条未通过（通过 " + PASS + " 条）："); FAIL.forEach((f) => OUT.push("      - " + f)); }
} catch (e) {
  OUT.push("!! 异常: " + (e && e.stack ? e.stack : e));
  FAIL.push("脚本异常");
} finally {
  try { if (chrome) chrome.kill(); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
}

fs.writeFileSync(path.join(DIR, "caption-hud-check.out"), OUT.join("\n") + "\n", "utf8");
console.log("caption-hud-check done (" + (FAIL.length ? FAIL.length + " FAIL" : "all pass") + ")");
