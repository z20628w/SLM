// 「说一半就停 + 遥测不动」的诊断与验收脚本（CDP 真驱动，跑真推理）。
//
// 用法：先起 server.mjs，然后  node trunc-check.mjs
//       结果写同目录 trunc-check.out
//
// 用户报的现象（2026-10-10）：
//   问「你能干什么，你的能力边界是什么」→ 思考块 963 字，停在半句
//   `I can write code (but not always in`，正文一个字都没有；
//   同时「吞吐遥测 / token 间隔抖动 / 解码速度」全部定格。
//
// 本脚本两头都干：
//   诊断 —— 用实测数字回答
//     Q1 是不是 max_new_tokens 被思考链吃光？（对比 256 与 1024 两档）
//     Q2 关掉「思考模式」有没有用？（enable_thinking=false 是否真被模板认）
//     Q3 HUD 是「因为生成结束所以静止」，还是「生成还在跑但 HUD 被锁死」？
//   验收 —— 断言修复真的生效
//     A1 勾上「思考模式」→ 参数区立刻出现风险提示
//     A2 被掐断时：气泡里出现 .trunc-note（可见），runStatus 变 warn，且给了 2 个按钮
//     A3 点「关掉思考模式重跑」→ 正文真的出来（> 0 字），且不再出现截断标记
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9236;
const MODEL = "qwen3.5-0.8b-onnx";
const TARGET = "http://127.0.0.1:8787/#/m/" + MODEL;
const PROMPT = "你能干什么，你的能力边界是什么";
const OUT = [];
const FAIL = [];
let PASS = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profileDir = path.join(DIR, "_trunc_profile");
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

  let msgId = 0;
  const pending = new Map();
  const exceptions = [];
  ws.onmessage = (evt) => {
    let m; try { m = JSON.parse(evt.data); } catch { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      return;
    }
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      exceptions.push(String(d.exception ? d.exception.description : d.text).split("\n").slice(0, 4).join("\n        "));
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
  await send("Log.enable");
  await sleep(9000);

  // ---- 采样：生成进度 + HUD 显示值 ----
  const SAMPLE = `(() => {
    const slm = window.__slm;
    const g = (id) => { const n = document.getElementById(id); return n ? n.textContent.trim() : null; };
    const chat = document.getElementById('chat');
    const ai = chat ? [...chat.querySelectorAll('.turn.ai')] : [];
    const last = ai[ai.length - 1] || null;
    const tb = last ? last.querySelector('.think-body') : null;
    const to = last ? last.querySelector('.text-out') : null;
    const tc = last ? last.querySelector('.think-head .dim') : null;
    return JSON.stringify({
      running: slm.running,
      gen: slm.M.gen, tps: +(slm.M.tps || 0).toFixed(1), ms: Math.round(slm.M.total || 0),
      thinkLen: tb ? tb.textContent.length : -1,
      outLen: to ? to.textContent.length : -1,
      thinkLabel: tc ? tc.textContent.trim() : null,
      hudGen: g('mGen'), hudTps: g('mTps'), hudTtft: g('mTtft'), hudTotal: g('mTotal'),
      hudTag: g('gTag'), hudPeak: g('gPeak'),
      hudChart: g('chartInfo'), hudJitter: g('jitterInfo'), hudPipe: g('pipeInfo'),
    });
  })()`;

  // ---- 断言用：读截断标记与状态条 ----
  const UI = `(() => {
    const chat = document.getElementById('chat');
    const ai = chat ? [...chat.querySelectorAll('.turn.ai')] : [];
    const last = ai[ai.length - 1] || null;
    const n = last ? last.querySelector('.trunc-note') : null;
    const to = last ? last.querySelector('.text-out') : null;
    const st = document.getElementById('runStatus');
    return JSON.stringify({
      hasNote: !!n,
      noteVisible: n ? (n.hidden === false && n.offsetHeight > 0) : null,
      noteText: n ? n.textContent.replace(/\\s+/g, ' ').trim().slice(0, 220) : null,
      noteButtons: n ? [...n.querySelectorAll('button')].map((b) => b.textContent.trim()) : [],
      runStatusClass: st ? st.className : null,
      runStatusText: st ? st.textContent.replace(/\\s+/g, ' ').trim().slice(0, 260) : null,
      hudTag: (document.getElementById('gTag') || {}).textContent || null,
      outLen: to ? to.textContent.length : -1,
      thinkLen: last && last.querySelector('.think-body') ? last.querySelector('.think-body').textContent.length : -1,
    });
  })()`;

  const snap = async () => JSON.parse(await ev(SAMPLE));
  const ui = async () => JSON.parse(await ev(UI));

  // ============================================================
  OUT.push("================ 一、页面默认值 ================");
  OUT.push("  模型                    = " + await ev("(()=>{const s=window.__slm.selected; return s? s.id : '空';})()"));
  OUT.push("  最大新 token            = " + await ev("document.getElementById('maxTokens').value"));
  OUT.push("  温度                    = " + await ev("document.getElementById('temperature').value"));
  OUT.push("  ★ 思考模式 checkbox     = " + await ev("document.getElementById('thinking').checked") + "   ← false = 默认不带思考");

  // ---- A1：勾上思考模式要有风险提示 ----
  OUT.push("");
  OUT.push("================ 二、验收 A1：勾上「思考模式」立刻提示风险 ================");
  await ev("(()=>{const c=document.getElementById('thinking'); c.checked=false; c.dispatchEvent(new Event('change')); return 1;})()");
  await sleep(250);
  const warnOff = String(await ev("(()=>{const n=document.getElementById('thinkWarn'); return n? n.textContent : '';})()"));
  const warnOffCls = String(await ev("(()=>{const n=document.getElementById('thinkWarn'); return n? n.className : '';})()"));
  ok(warnOff.trim() === "" && !/show/.test(warnOffCls), "思考关 → 提示为空", JSON.stringify(warnOff.slice(0, 40)));
  await ev("(()=>{const c=document.getElementById('thinking'); c.checked=true; c.dispatchEvent(new Event('change')); return 1;})()");
  await sleep(250);
  const warnOn = String(await ev("(()=>{const n=document.getElementById('thinkWarn'); return n? n.textContent : '';})()"));
  const warnOnCls = String(await ev("(()=>{const n=document.getElementById('thinkWarn'); return n? n.className : '';})()"));
  ok(warnOn.trim().length > 20 && /show/.test(warnOnCls), "思考开 → 出现风险提示", JSON.stringify(warnOn.replace(/\s+/g, " ").slice(0, 120)));
  ok(warnOn.length > 0 && (await ev("(()=>{const n=document.getElementById('thinkWarn'); return n? n.offsetHeight : 0;})()")) > 0, "提示真的可见（offsetHeight > 0）");

  const hasGpu = await ev("(async()=>{ try { if(!navigator.gpu) return false; const a = await navigator.gpu.requestAdapter(); return !!a; } catch(e){ return false; } })()");
  const device = hasGpu ? "webgpu" : "wasm";
  OUT.push("  实际使用设备            = " + device);
  await ev("(()=>{ const d=document.getElementById('device'); d.value='" + device + "'; d.dispatchEvent(new Event('change')); return 1; })()");

  // ---- 加载 ----
  OUT.push("");
  OUT.push("================ 三、加载模型 ================");
  await ev("document.getElementById('btnLoad').click()");
  {
    const t0 = Date.now(); let last = "";
    while (Date.now() - t0 < 300000) {
      await sleep(2500);
      const s = String(await ev("(()=>{const n=document.getElementById('loadStatus'); return n?n.textContent:'';})()"));
      if (s !== last) { last = s; OUT.push("  [" + Math.round((Date.now() - t0) / 1000) + "s] " + s.replace(/\s+/g, " ").slice(0, 160)); }
      if (/加载完成|加载失败/.test(s)) break;
    }
  }

  // ---------- 一次推理 ----------
  async function prepare({ think, max }) {
    await ev("(()=>{ if (window.__slm.running) return 'running'; const b=document.getElementById('btnClear'); if(b) b.click(); return 1; })()");
    await sleep(600);
    await ev("(()=>{ const e=document.getElementById('maxTokens'); e.value='" + max + "'; e.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()");
    await ev("(()=>{ const c=document.getElementById('thinking'); c.checked=" + (think ? "true" : "false") + "; c.dispatchEvent(new Event('change')); return 1; })()");
    await ev("(()=>{ document.getElementById('prompt').value=" + JSON.stringify(PROMPT) + "; return 1; })()");
    await sleep(300);
  }

  async function runOnce(tag, { think, max, waitMs = 150000, keepTimeline = true }) {
    OUT.push("");
    OUT.push("---------------- " + tag + " ----------------");
    await prepare({ think, max });
    OUT.push("  实参：最大新 token=" + max + " · 思考模式=" + (think ? "开" : "关") + " · 设备=" + device);

    const excBefore = exceptions.length;
    const t0 = Date.now();
    await ev("document.getElementById('btnRun').click()");

    const timeline = [];
    let prev = null, hudFrozen = 0;
    while (Date.now() - t0 < waitMs) {
      await sleep(700);
      let s; try { s = await snap(); } catch { break; }
      const key = [s.running, s.gen, s.thinkLen, s.outLen, s.hudGen, s.hudTps, s.hudJitter].join("|");
      if (key !== prev) {
        prev = key;
        timeline.push("    [" + String(Math.round((Date.now() - t0) / 1000)).padStart(3) + "s] "
          + "gen=" + String(s.gen).padEnd(4) + " tps=" + String(s.tps).padEnd(5)
          + " 思考=" + String(s.thinkLen).padEnd(5) + " 正文=" + String(s.outLen).padEnd(5)
          + " | HUD: 生成=" + String(s.hudGen).padEnd(4) + " 速度=" + String(s.hudTps).padEnd(6)
          + " 抖动=" + String(s.hudJitter).padEnd(12) + " 状态=" + s.hudTag);
      }
      if (s.running && s.gen > 0 && s.hudGen && s.hudGen !== "—") {
        const h = parseInt(String(s.hudGen).replace(/[^\d]/g, ""), 10);
        if (isFinite(h) && h < s.gen - 30) hudFrozen++; else hudFrozen = 0;
      }
      if (!s.running && Date.now() - t0 > 3000) break;
    }
    await sleep(1400);

    if (keepTimeline) {
      OUT.push("  --- 采样时间线（只在变化时记一行） ---");
      timeline.forEach((l) => OUT.push(l));
    }
    const fin = await snap();
    const u = await ui();
    OUT.push("  --- 结束态 ---");
    OUT.push("  M.gen（真实生成 token）  = " + fin.gen + " / max_new_tokens=" + max + (fin.gen >= max ? "   ← ★ 打满上限" : ""));
    OUT.push("  思考块字符数（DOM 实测） = " + fin.thinkLen + "（标签：" + fin.thinkLabel + "）");
    OUT.push("  正文字符数（DOM 实测）   = " + fin.outLen + (fin.outLen === 0 ? "   ← ★ 一个字都没有" : ""));
    OUT.push("  解码速度 = " + fin.tps + " tok/s   首token=" + fin.hudTtft + "   总耗时=" + fin.hudTotal);
    OUT.push("  HUD 生成读数             = " + fin.hudGen + "   速度=" + fin.hudTps + "   抖动=" + fin.hudJitter);
    OUT.push("  速度表状态标签 gTag      = " + JSON.stringify(fin.hudTag) + (fin.hudTag === "HOLD" ? "   ← 含糊：看着像暂停" : ""));
    OUT.push("  runStatus                = [" + u.runStatusClass + "] " + u.runStatusText);
    OUT.push("  .trunc-note 可见         = " + u.noteVisible + "   按钮=" + JSON.stringify(u.noteButtons));
    if (u.noteText) OUT.push("  标记文案                 = " + u.noteText);
    OUT.push("  本次新增未捕获异常       = " + (exceptions.length - excBefore) + " 条");
    for (let i = excBefore; i < exceptions.length; i++) OUT.push("      → " + exceptions[i]);
    OUT.push("  「生成还在跑、HUD 却不动」连续次数 = " + hudFrozen + (hudFrozen > 5 ? "   ← ★ HUD 被锁死" : "   （未锁死）"));
    return { fin, u };
  }

  // ---- Q2：页面默认档（思考关）作为基线 ----
  const q2 = await runOnce("Q2  页面默认（思考=关 · max=256）", { think: false, max: 256, keepTimeline: false });
  OUT.push("  【判读】思考关 → 思考块 0 字、正文 " + q2.fin.outLen + " 字；这是正常路径。");

  // ---- Q1-a + A2：复刻用户截图，断言截断标记 ----
  OUT.push("");
  OUT.push("================ 四、验收 A2：复刻截图 + 断言截断标记 ================");
  const q1a = await runOnce("Q1-a  复刻截图（思考=开 · max=256）", { think: true, max: 256 });
  ok(q1a.fin.gen >= 256, "打满 max_new_tokens=256（说明是被预算掐断，不是模型自己收尾）", "gen=" + q1a.fin.gen);
  ok(q1a.fin.outLen === 0, "正文为 0 字（复刻用户截图的现象）");
  ok(q1a.fin.thinkLen > 0, "思考块确实有内容（停在半句）", "思考块 " + q1a.fin.thinkLen + " 字");
  ok(q1a.u.noteVisible === true, "★ 气泡里出现 .trunc-note 且可见");
  ok(q1a.u.noteButtons.length === 2, "标记给了 2 个一键按钮", JSON.stringify(q1a.u.noteButtons));
  ok(/warn/.test(q1a.u.runStatusClass), "runStatus 变成 warn（不再是 ok）", "class=" + q1a.u.runStatusClass);
  ok(!/^完成/.test(q1a.u.runStatusText), "runStatus 不再谎报「完成」");
  ok(/CUT/.test(String(q1a.fin.hudTag)), "★ 速度表状态标签显示 CUT 截断（旧值是含糊的 HOLD）", JSON.stringify(q1a.fin.hudTag));

  // ---- A3：点「关掉思考模式重跑」，断言正文真的出来 ----
  OUT.push("");
  OUT.push("================ 五、验收 A3：一键修正真的能救回来 ================");
  const btnClicked = await ev("(()=>{const b=document.querySelector('#chat .turn.ai:last-child .trunc-note button'); if(!b) return '没找到按钮'; const t=b.textContent.trim(); b.click(); return t;})()");
  OUT.push("  点击的按钮               = " + btnClicked);
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 150000) {
      await sleep(900);
      const r = await ev("window.__slm.running");
      if (r === false && Date.now() - t0 > 4000) break;
    }
  }
  await sleep(1500);
  const u3 = await ui();
  OUT.push("  重跑后 thinking.checked  = " + await ev("document.getElementById('thinking').checked") + "   ← 应为 false");
  OUT.push("  重跑后正文长度           = " + u3.outLen);
  OUT.push("  重跑后 .trunc-note 可见  = " + u3.noteVisible);
  OUT.push("  重跑后 gTag 状态标签     = " + JSON.stringify(u3.hudTag));
  OUT.push("  重跑后 runStatus         = [" + u3.runStatusClass + "] " + u3.runStatusText);
  ok((await ev("document.getElementById('thinking').checked")) === false, "按钮把「思考模式」关掉了");
  ok(u3.outLen > 0, "★ 重跑后正文 > 0 字（答案真的出来了）", "正文 " + u3.outLen + " 字");
  ok(u3.noteVisible !== true, "重跑后不再出现截断标记");
  ok(/DONE/.test(String(u3.hudTag)), "★ 正常跑完时状态标签显示 DONE（不再是含糊的 HOLD）", JSON.stringify(u3.hudTag));

  // ---- Q1-b：证明「光抬预算」对 0.8B 不够 ----
  OUT.push("");
  OUT.push("================ 六、Q1-b：只抬预算够不够 ================");
  const q1b = await runOnce("Q1-b  思考=开 · max=1024（只抬预算）", { think: true, max: 1024, keepTimeline: false });
  OUT.push("  【判读】预算翻 4 倍后：思考块 " + q1b.fin.thinkLen + " 字、正文 " + q1b.fin.outLen
    + " 字 → " + (q1b.fin.outLen === 0 ? "仍然 0 字，说明对 0.8B 开思考「只抬预算」并不够，得关掉思考或给到极大预算。" : "正文出来了。"));
  ok(q1b.u.noteVisible === true, "这一档同样被识别出截断（标记照常出现）");

  // ---- 汇总 ----
  OUT.push("");
  OUT.push("================ 七、页面级异常汇总 ================");
  OUT.push("  未捕获异常总数           = " + exceptions.length + " 条");
  exceptions.slice(-8).forEach((x) => OUT.push("      → " + x));

  OUT.push("");
  OUT.push("================ 结论 ================");
  if (!FAIL.length) OUT.push("  ✔ 全部 " + PASS + " 条断言通过");
  else { OUT.push("  ✘ " + FAIL.length + " 条断言未通过（通过 " + PASS + " 条）："); FAIL.forEach((f) => OUT.push("      - " + f)); }
} catch (e) {
  OUT.push("!! 诊断脚本异常: " + (e && e.stack ? e.stack : e));
  FAIL.push("脚本异常");
} finally {
  try { if (chrome) chrome.kill(); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
}

fs.writeFileSync(path.join(DIR, "trunc-check.out"), OUT.join("\n") + "\n");
console.log("trunc-check done (" + (FAIL.length ? FAIL.length + " FAIL" : "all pass") + ")");
