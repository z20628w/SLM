// 「HUD 面板到底有没有在监测第 2 轮」的验收脚本（CDP 真驱动，跑真推理）。
//
// 用法：先起 server.mjs，然后  node hud-rounds-check.mjs
//       结果写同目录 hud-rounds-check.out
//
// 为什么要有这个脚本（2026-10-10）：
//   用户报「页面中的这些检测只能检测第一次提问，后面的提问就不会继续监测了」。
//   multiturn-check.mjs 已经证明**文字读数**（M.ttft / M.tps / #mGen / #mTps / #gTag）
//   在第 2、3 轮是活的 —— 但那只覆盖了数字，**没有覆盖 canvas 类面板**：
//   #gauge（吞吐仪表）/ #chart（吞吐曲线）/ #jitter（token 间隔抖动）/
//   #pipe（推理阶段时序）/ #ctxRing（上下文窗口占用环）全是画出来的，
//   文字不动它们照样可能是死的。
//   数字对、画面死，正是"看起来正常、其实没在监测"的典型形态。
//
// 所以本脚本换一种探针：**画布像素指纹**。
//   每次采样对每个 canvas 调 toDataURL() 取哈希 → 同一个阶段内哈希的种类数
//   就等于"这个面板实际重绘了几次"。第 2 轮若某个面板种类数 <= 1，
//   就是"只监测了第一次提问"的实锤，且能精确到是哪一块。
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9239;
const TARGET = "http://127.0.0.1:8787/#/m/qwen3.5-0.8b-onnx";
const OUT = [];
const FAIL = [];
let PASS = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profileDir = path.join(DIR, "_hr_profile");
let chrome = null;

const CANVASES = ["gauge", "chart", "jitter", "pipe", "ctxRing"];
const CANVAS_CN = {
  gauge: "吞吐仪表     #gauge",
  chart: "吞吐曲线     #chart",
  jitter: "token间隔抖动 #jitter",
  pipe: "推理阶段时序  #pipe",
  ctxRing: "上下文占用环  #ctxRing",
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

// 注入到页面里的探针：一次采完 5 块画布的指纹 + 全部文字读数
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
  const t = (id) => { const n = document.getElementById(id); return n ? (n.textContent || "").replace(/\\s+/g, " ").trim() : null; };
  const runs = Array.from(document.querySelectorAll("#runs .bar-row")).map((r) => r.textContent.replace(/\\s+/g," ").trim());
  const flow = document.getElementById("flowBar");
  return JSON.stringify({
    run: !!window.__slm.running,
    cv,
    m: { gen: window.__slm.M.gen, tps: +window.__slm.M.tps.toFixed(2), ttft: window.__slm.M.ttft == null ? null : Math.round(window.__slm.M.ttft), prompt: window.__slm.M.prompt, total: Math.round(window.__slm.M.total) },
    txt: { mGen: t("mGen"), mTps: t("mTps"), mTtft: t("mTtft"), mTotal: t("mTotal"), jitterInfo: t("jitterInfo"), gTag: t("gTag"), chatMeta: t("chatMeta"), runStatus: t("runStatus") },
    runs,
    flowClass: flow ? Array.from(flow.querySelectorAll(".fstep")).map((s) => s.className).join(" | ") : null,
  });
})()`;

function summarize(samples) {
  const kinds = {};
  for (const id of CANVASES) {
    kinds[id] = new Set(samples.map((s) => s.cv[id])).size;
  }
  const txtKinds = {};
  for (const k of ["mGen", "mTps", "mTtft", "mTotal", "jitterInfo", "gTag"]) {
    txtKinds[k] = new Set(samples.map((s) => s.txt[k])).size;
  }
  return { kinds, txtKinds };
}

try {
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  chrome = spawn(CHROME, [
    "--headless=new", "--enable-unsafe-webgpu", "--no-first-run", "--no-default-browser-check",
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
      consoleErr.push(t + ": " + txt.slice(0, 180));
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

  await ev("(()=>{ const d=document.getElementById('device'); d.value='webgpu'; d.dispatchEvent(new Event('change')); return 1; })()");
  await ev("(()=>{ const e=document.getElementById('maxTokens'); e.value='256'; e.dispatchEvent(new Event('input',{bubbles:true})); const c=document.getElementById('thinking'); c.checked=false; c.dispatchEvent(new Event('change')); return 1; })()");
  await ev("document.getElementById('btnLoad').click()");
  {
    const t0 = Date.now(); let last = "";
    while (Date.now() - t0 < 300000) {
      await sleep(2500);
      const s = String(await ev("(()=>{const n=document.getElementById('loadStatus'); return n?n.textContent:'';})()"));
      if (s !== last) { last = s; OUT.push("[load " + Math.round((Date.now() - t0) / 1000) + "s] " + s.replace(/\s+/g, " ").slice(0, 120)); }
      if (/加载完成|加载失败/.test(s)) break;
    }
  }
  OUT.push("");

  // 跑一轮，过程中按 ~500ms 采样；返回 { samples, final }
  async function run(tag, { clear, prompt }) {
    if (clear) {
      await ev("(()=>{ const b=document.getElementById('btnClear'); if(b) b.click(); return 1; })()");
      await sleep(800);
    }
    await ev("(()=>{ document.getElementById('prompt').value=" + JSON.stringify(prompt) + "; return 1; })()");
    await ev("(()=>{ document.getElementById('maxTokens').value='256'; const e2=document.getElementById('maxTokens'); e2.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()");
    await sleep(250);

    // 起跑前的基线采样
    const samples = [];
    samples.push(JSON.parse(await ev(PROBE)));

    const t0 = Date.now();
    await ev("document.getElementById('btnRun').click()");
    while (Date.now() - t0 < 200000) {
      await sleep(500);
      samples.push(JSON.parse(await ev(PROBE)));
      if (!samples[samples.length - 1].run && Date.now() - t0 > 3000) break;
    }
    await sleep(1500);
    samples.push(JSON.parse(await ev(PROBE)));
    const final = samples[samples.length - 1];

    OUT.push("  ===== " + tag + " =====");
    OUT.push("    prompt token = " + final.m.prompt + (final.m.prompt > 40 ? "   ← 带 history" : ""));
    OUT.push("    生成 = " + final.m.gen + " token · TTFT " + (final.m.ttft == null ? "null" : final.m.ttft + "ms") + " · " + final.m.tps + " tok/s · 总 " + final.m.total + "ms");
    OUT.push("    采样点 = " + samples.length + " 个（每 ~500ms 一采）");
    OUT.push("");
    OUT.push("    画布面板            本轮出现过的不同画面数（= 实际重绘次数）");
    const sum = summarize(samples);
    for (const id of CANVASES) {
      const n = sum.kinds[id];
      OUT.push("      " + CANVAS_CN[id].padEnd(20, " ") + " " + String(n).padStart(2, " ") + (n <= 1 ? "   ← ★ 全程未重绘" : ""));
    }
    OUT.push("");
    OUT.push("    文字读数            本轮出现过的不同值个数");
    for (const k of Object.keys(sum.txtKinds)) {
      OUT.push("      " + k.padEnd(20, " ") + " " + String(sum.txtKinds[k]).padStart(2, " "));
    }
    OUT.push("");
    OUT.push("    运行记录条数 = " + final.runs.length);
    if (final.runs.length) OUT.push("      最新一条: " + final.runs[0]);
    OUT.push("    #runs 全量:");
    final.runs.forEach((r, i) => OUT.push("      [" + i + "] " + r));
    OUT.push("");
    return { tag, samples, final, kinds: sum.kinds, txtKinds: sum.txtKinds };
  }

  OUT.push("========== 第 1 轮（history 为空）==========");
  const r1 = await run("第 1 轮", { clear: true, prompt: "用一句话介绍你自己。" });
  OUT.push("========== 第 2 轮（不清空 → 带 history）==========");
  const r2 = await run("第 2 轮", { clear: false, prompt: "再换一种说法。" });
  OUT.push("========== 第 3 轮（不清空 → history 更长）==========");
  const r3 = await run("第 3 轮", { clear: false, prompt: "再说一句。" });

  OUT.push("========== 断言：第 2/3 轮每个面板都必须还在重绘 ==========");
  const rounds = [["第1轮", r1], ["第2轮", r2], ["第3轮", r3]];
  for (const id of CANVASES) {
    const line = rounds.map(([n, r]) => n + "=" + r.kinds[id]).join("  ");
    ok(r1.kinds[id] > 1, "第1轮 " + CANVAS_CN[id] + " 有重绘", line);
    ok(r2.kinds[id] > 1, "★ 第2轮 " + CANVAS_CN[id] + " 有重绘（这就是「只监测第一次」的判据）", line);
    ok(r3.kinds[id] > 1, "★ 第3轮 " + CANVAS_CN[id] + " 有重绘", line);
  }
  OUT.push("");
  OUT.push("  —— 文字读数 ——");
  for (const k of ["mGen", "mTps", "mTtft", "mTotal", "jitterInfo"]) {
    ok(r2.txtKinds[k] > 1, "★ 第2轮 #" + k + " 读数在变", "第1轮=" + r1.txtKinds[k] + " 第2轮=" + r2.txtKinds[k] + " 第3轮=" + r3.txtKinds[k]);
  }
  OUT.push("");
  OUT.push("  —— 运行记录 ——");
  ok(r2.final.runs.length > r1.final.runs.length, "每跑一轮就多一条运行记录", r1.final.runs.length + " → " + r2.final.runs.length + " → " + r3.final.runs.length);
  ok(/^用一句话介绍你自己/.test(r1.final.runs[0] || "") === false && r1.final.runs[0] !== r2.final.runs[0], "第2轮记录与第1轮不是同一条", JSON.stringify(r2.final.runs[0]));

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

fs.writeFileSync(path.join(DIR, "hud-rounds-check.out"), OUT.join("\n") + "\n", "utf8");
console.log("hud-rounds-check done (" + (FAIL.length ? FAIL.length + " FAIL" : "all pass") + ")");
