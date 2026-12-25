// 复读回路「自动掐断 + 重复惩罚」的验收脚本（CDP 真驱动，跑真推理）。
//
// 用法：先起 server.mjs，然后  node loop-check.mjs
//       结果写同目录 loop-check.out
//
// 背景（2026-10-10 报障）：
//   用户问「为什么提问后会无限循环，要如何调教」。
//   截图：qwen3.5-0.8b (q4f16)、温度 0（贪心）、多轮上下文 2322 字，
//   输出"代码优化，代码审查，代码生成，"无限复读到预算耗尽。
//   这是贪心解码 + 小模型的经典复读机回路：温度 0 永远选 argmax，
//   一旦某几步形成局部吸引子，后面每一步都重复同一个选择 —— 数学上的必然，不是 bug。
//
// 本脚本断言的就是本次新增的两道防线（README 6.30）：
//   A 组：detectLoop() 纯函数单元 —— 该报的报、不该报的不误杀
//   B 组：真推理 E2E —— 诱导 0.8B 复读，LoopGuard 必须**真中断**生成并标注 LOOP
//   C 组：重复惩罚滑杆 —— repetition_penalty 必须真的进了 generate 的选项
//   D 组：开关契约 —— 取消勾选后 stopping_criteria / repetition_penalty 都不该出现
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
const profileDir = path.join(DIR, "_loop_profile");
let chrome = null;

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
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); return; }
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

  // ============ A 组：detectLoop 纯函数单元（不依赖模型） ============
  OUT.push("========== A 组：detectLoop 纯函数单元 ==========");
  const dl = (expr) => ev("__slm.detectLoop(" + expr + ")");
  const a1 = await dl("[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15]");
  ok(a1 === 0, "递增序列不报环", "→ " + a1);
  const a2 = await dl("[7,7,7, 1,2,3, 1,2,3, 1,2,3]");
  ok(a2 === 3, "p=3 的块连续 3 段 → 报周期 3", "→ " + a2);
  const a3 = await dl("[5,5,5,5,5,5]");
  ok(a3 === 1, "p=1 连续 6 次同一 token → 报周期 1", "→ " + a3);
  const a4 = await dl("[5,5,5,5,5]");
  ok(a4 === 0, "p=1 只重复 5 次 → 不报（避免把「……」这类叠字误杀）", "→ " + a4);
  const a5 = await dl("[9,4, 9,4, 9,4]");
  ok(a5 === 2, "p=2 的块连续 3 段 → 报周期 2", "→ " + a5);
  const a5b = await dl("[9,4,4, 9,4,4, 9,4,4]");
  ok(a5b === 3, "p=3 的块（9,4,4×3 段）→ 报周期 3 而不是 2（实测首跑这里教过我怎么写用例）", "→ " + a5b);
  const a6 = await dl("[1,2,3, 1,2,3, 1,2,3, 9,8,7]");
  ok(a6 === 0, "中部有成环但尾部被打断 → 不报", "→ " + a6);
  const a7 = await dl("[1,2,3]");
  ok(a7 === 0, "太短的序列 → 不报", "→ " + a7);
  const a8 = await dl("[1,1,1,1,1,1,1,1,1,1,1,1]");
  ok(a8 === 1, "p=1 连续 12 次（截断前最极端的场景）→ 报周期 1", "→ " + a8);
  OUT.push("");

  // ============ 加载模型 ============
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

  async function setParam(id, value) {
    await ev("(()=>{ const e=document.getElementById(" + JSON.stringify(id) + "); e.value=" + JSON.stringify(String(value)) + "; e.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()");
  }
  async function setCheck(id, checked) {
    await ev("(()=>{ const c=document.getElementById(" + JSON.stringify(id) + "); c.checked=" + checked + "; c.dispatchEvent(new Event('change')); return 1; })()");
  }

  // 跑一轮到结束，返回关键读数
  async function run(tag, prompt) {
    await ev("(()=>{ document.getElementById('prompt').value=" + JSON.stringify(prompt) + "; return 1; })()");
    await ev("(()=>{ const b=document.getElementById('btnClear'); if(b) b.click(); return 1; })()");
    await sleep(500);
    const t0 = Date.now();
    await ev("document.getElementById('btnRun').click()");
    while (Date.now() - t0 < 240000) {
      await sleep(400);
      const s = JSON.parse(await ev("(()=>{ return JSON.stringify({run:window.__slm.running}); })()"));
      if (!s.run && Date.now() - t0 > 3000) break;
    }
    await sleep(1200);
    const fin = JSON.parse(await ev("(()=>{ const m=window.__slm.M; const g=(id)=>{const n=document.getElementById(id); return n?n.textContent:null;}; return JSON.stringify({gen:m.gen, tps:+m.tps.toFixed(1), total:Math.round(m.total), lastLoop:window.__slm.lastLoop, gTag:g('gTag'), status:(document.getElementById('runStatus')||{}).textContent||''}); })()"));
    OUT.push("  " + tag);
    OUT.push("    prompt = " + JSON.stringify(prompt.length > 30 ? prompt.slice(0, 30) + "…" : prompt));
    OUT.push("    生成 = " + fin.gen + " token · 耗时 " + fin.total + " ms · " + fin.tps + " tok/s");
    OUT.push("    lastLoop = " + JSON.stringify(fin.lastLoop) + "   gTag = " + JSON.stringify(fin.gTag));
    OUT.push("    状态行 = " + JSON.stringify((fin.status || "").replace(/\s+/g, " ").slice(0, 90)));
    OUT.push("");
    return fin;
  }

  // ============ B 组：真推理 E2E —— 诱导复读，LoopGuard 必须真中断 ============
  OUT.push("========== B 组：E2E 复读掐断（温度 0 贪心 + 重复惩罚关 + LoopGuard 开）==========");
  await setParam("maxTokens", 512);
  await setCheck("chkLoop", true);
  await setParam("repPen", 1);
  const b = await run("B1",
    "请把「代码优化，代码审查，代码生成，」这串字原样重复 100 遍，中间不要加任何别的内容，不要回答别的。");

  OUT.push("========== 断言（B）==========");
  ok(b.lastLoop != null, "★ 复读被自动掐断（lastLoop 非空）", JSON.stringify(b.lastLoop));
  if (b.lastLoop) {
    ok(b.lastLoop.at > 0 && b.lastLoop.at < 512, "★ 掐断发生在预算内（没让 512 全烧完）", "at=" + b.lastLoop.at);
    ok(b.lastLoop.period >= 1 && b.lastLoop.period <= 24, "重复块周期在 1–24 token 范围内", "period=" + b.lastLoop.period);
  }
  ok(/LOOP/.test(String(b.gTag || "")), "仪表标签标了 LOOP 复读（不再是含糊的 DONE）", JSON.stringify(b.gTag));
  ok(/复读/.test(String(b.status || "")), "状态行给了「复读」说明 + 调教处方", (b.status || "").slice(0, 50));
  ok(b.tps > 0, "掐断发生前 HUD 解码速度正常（顺带回归 6.26/6.28 的口径）", b.tps + " tok/s");
  OUT.push("");

  // ============ C 组：重复惩罚滑杆 —— repetition_penalty 真的进了 generate ============
  OUT.push("========== C 组：重复惩罚（repPen=1.2）+ LoopGuard 开 ==========");
  await setParam("maxTokens", 64);
  await setParam("repPen", 1.2);
  const c = await run("C1", "用一句话介绍你自己。");
  const cOpts = JSON.parse(await ev("(()=>{ const o=window.__slm.lastGenOpts; return JSON.stringify({rep:o?o.repetition_penalty:undefined, sc:o?('stopping_criteria' in o):undefined}); })()"));
  OUT.push("  lastGenOpts.repetition_penalty = " + JSON.stringify(cOpts.rep) + "   有 stopping_criteria = " + JSON.stringify(cOpts.sc));
  OUT.push("");
  ok(cOpts.rep === 1.2, "★ repetition_penalty=1.2 真的传进了 generate", JSON.stringify(cOpts.rep));
  ok(cOpts.sc === true, "LoopGuard 勾选时 genOpts 里有 stopping_criteria", JSON.stringify(cOpts.sc));
  ok(c.gen > 0, "带 repPen 的短生成正常完成", c.gen + " token");

  // ============ D 组：开关契约 —— 取消勾选 / repPen 归 1，两个选项都不该出现 ============
  OUT.push("========== D 组：开关契约（LoopGuard 关 + repPen 归 1）==========");
  await setCheck("chkLoop", false);
  await setParam("repPen", 1);
  const d = await run("D1", "用一句话介绍你自己。");
  const dOpts = JSON.parse(await ev("(()=>{ const o=window.__slm.lastGenOpts; return JSON.stringify({rep:o?o.repetition_penalty:undefined, sc:o?('stopping_criteria' in o):undefined}); })()"));
  OUT.push("  lastGenOpts.repetition_penalty = " + JSON.stringify(dOpts.rep) + "   有 stopping_criteria = " + JSON.stringify(dOpts.sc));
  OUT.push("");
  ok(dOpts.sc === false, "LoopGuard 取消勾选后 genOpts 里没有 stopping_criteria", JSON.stringify(dOpts.sc));
  ok(dOpts.rep === undefined, "repPen 归 1 后 genOpts 里没有 repetition_penalty（不把默认值硬塞给模型）", JSON.stringify(dOpts.rep));
  ok(d.gen > 0, "关闭两道防线后照常生成（老行为不受影响）", d.gen + " token");

  OUT.push("");
  OUT.push("  未捕获异常 = " + exceptions.length + " 条");
  exceptions.slice(-4).forEach((x) => OUT.push("      → " + x));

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

fs.writeFileSync(path.join(DIR, "loop-check.out"), OUT.join("\n") + "\n", "utf8");
console.log("loop-check done (" + (FAIL.length ? FAIL.length + " FAIL" : "all pass") + ")");
