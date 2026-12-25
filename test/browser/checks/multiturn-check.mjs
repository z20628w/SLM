// 多轮对话下「HUD 还活着吗」的验收脚本（CDP 真驱动，跑真推理）。
//
// 用法：先起 server.mjs，然后  node multiturn-check.mjs
//       结果写同目录 multiturn-check.out
//
// 背景（2026-10-10 挖出来的第二个真 bug）：
//   用户报「吞吐遥测 / token 间隔抖动 / 解码速度都没动了」。
//   除了"生成被掐断后正常定格"，还有一个**真故障**：
//   token 计数写成了 `genCount = Math.max(0, seen - inputLen)`，而 TextStreamer 是
//   `skip_prompt: true` —— transformers.js 会把第一次 put 整个跳过、连回调都不调，
//   所以 seen 里从来只有【生成】的 token，减掉 inputLen 是凭空扣掉一截。
//   单轮短提问（prompt≈17）只是慢半拍；**prompt 一旦比输出还长（多轮必然如此），
//   genCount 永远 ≤ 0 → M.ttft 恒为 null、M.tps 恒为 0、tokenStamps 恒为空**，
//   整个 HUD 静止，而正文一直在正常流 —— 看上去就是"页面卡住了"。
//
// 本脚本断言的就是这件事：
//   A 组（每轮先清空 → history 空）：单轮基线
//   B 组（连续跑、不清空 → 第 2/3 轮带 history）：★ 修复后必须同样有 TTFT / 解码速度
//   另附：回调计数自检（seen 应等于 out 里真实的生成 token 数）
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9238;
const TARGET = "http://127.0.0.1:8787/#/m/qwen3.5-0.8b-onnx";
const OUT = [];
const FAIL = [];
let PASS = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profileDir = path.join(DIR, "_mt_profile");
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
  const genWarns = [];    // 专门收 [genCount] 自检警告
  const exceptions = [];
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); return; }
    if (m.method === "Runtime.consoleAPICalled") {
      const t = m.params.type;
      if (t !== "error" && t !== "warning") return;
      const txt = (m.params.args || []).map((a) => a.value !== undefined ? a.value : (a.description || a.type)).join(" ");
      if (/genCount/.test(txt)) genWarns.push(txt);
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

  // 跑一轮；hudAlive 采样：生成过程中 HUD 的「生成」读数有没有动过
  async function run(tag, { clear, prompt }) {
    if (clear) {
      await ev("(()=>{ const b=document.getElementById('btnClear'); if(b) b.click(); return 1; })()");
      await sleep(700);
    }
    await ev("(()=>{ document.getElementById('prompt').value=" + JSON.stringify(prompt) + "; return 1; })()");
    await ev("(()=>{ const e=document.getElementById('maxTokens'); e.value='256'; e.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()");
    await sleep(250);

    const t0 = Date.now();
    await ev("document.getElementById('btnRun').click()");
    const hudSeen = new Set();
    while (Date.now() - t0 < 200000) {
      await sleep(450);
      const s = JSON.parse(await ev("(()=>{ const m=window.__slm.M; const g=document.getElementById('mGen'); return JSON.stringify({run:window.__slm.running, hudGen:g?g.textContent:null}); })()"));
      if (s.hudGen) hudSeen.add(s.hudGen);
      if (!s.run && Date.now() - t0 > 3000) break;
    }
    await sleep(1300);
    const fin = JSON.parse(await ev("(()=>{ const m=window.__slm.M; const g=(id)=>{const n=document.getElementById(id); return n?n.textContent:null;}; return JSON.stringify({prompt:m.prompt, gen:m.gen, ttft:m.ttft, total:Math.round(m.total), tps:+m.tps.toFixed(1), hudGen:g('mGen'), hudTps:g('mTps'), hudTtft:g('mTtft'), hudJitter:g('jitterInfo'), hudTag:g('gTag')}); })()"));
    OUT.push("  " + tag);
    OUT.push("    prompt token = " + fin.prompt + (fin.prompt > 40 ? "   ← 带 history" : ""));
    OUT.push("    首 token 延迟 = " + (fin.ttft == null ? "null   ← ★ HUD 拿不到" : Math.round(fin.ttft) + " ms") + "   HUD 显示 " + JSON.stringify(fin.hudTtft));
    OUT.push("    解码速度 = " + fin.tps + " tok/s   HUD 显示 " + JSON.stringify(fin.hudTps));
    OUT.push("    抖动 = " + JSON.stringify(fin.hudJitter) + "   状态 = " + JSON.stringify(fin.hudTag));
    OUT.push("    生成 = " + fin.gen + " token · 总 " + fin.total + " ms   过程中 HUD「生成」出现过 " + hudSeen.size + " 个不同读数");
    OUT.push("");
    return Object.assign(fin, { hudSeen: hudSeen.size });
  }

  OUT.push("========== A 组：单轮（每轮先清空对话 → history 为空）==========");
  const a1 = await run("A1", { clear: true, prompt: "用一句话介绍你自己。" });
  const a2 = await run("A2", { clear: true, prompt: "用一句话介绍你自己。" });

  OUT.push("========== B 组：多轮（连续跑、不清空 → 第 2/3 轮 prompt 明显变长）==========");
  const b1 = await run("B1（第 1 轮，history 空）", { clear: true, prompt: "用一句话介绍你自己。" });
  const b2 = await run("B2（第 2 轮，带 history）", { clear: false, prompt: "再换一种说法。" });
  const b3 = await run("B3（第 3 轮，带 history）", { clear: false, prompt: "再说一句。" });

  OUT.push("========== 断言 ==========");
  OUT.push("  —— A 组（单轮基线）——");
  ok(a1.ttft != null && a1.ttft > 0, "A1 有首 token 延迟", "ttft=" + Math.round(a1.ttft || 0) + "ms");
  ok(a1.tps > 0, "A1 有解码速度", a1.tps + " tok/s");
  ok(a2.ttft != null && a2.tps > 0, "A2 有首 token 延迟与解码速度", "ttft=" + Math.round(a2.ttft || 0) + "ms · " + a2.tps + " tok/s");

  OUT.push("  —— B 组（多轮：就是老 bug 死掉的场景）——");
  ok(b2.prompt > b1.prompt, "B2 的 prompt 确实变长了（history 生效）", b1.prompt + " → " + b2.prompt + " token");
  ok(b3.prompt > b2.prompt, "B3 的 prompt 继续变长", b2.prompt + " → " + b3.prompt + " token");
  ok(b2.ttft != null && b2.ttft > 0, "★ B2（第 2 轮）有首 token 延迟", "ttft=" + (b2.ttft == null ? "null" : Math.round(b2.ttft) + "ms"));
  ok(b2.tps > 0, "★ B2（第 2 轮）有解码速度", b2.tps + " tok/s");
  ok(b3.ttft != null && b3.ttft > 0, "★ B3（第 3 轮）有首 token 延迟", "ttft=" + (b3.ttft == null ? "null" : Math.round(b3.ttft) + "ms"));
  ok(b3.tps > 0, "★ B3（第 3 轮）有解码速度", b3.tps + " tok/s");
  ok(b2.hudSeen >= 3, "★ B2 过程中 HUD「生成」读数在动（不再是一动不动）", "出现过 " + b2.hudSeen + " 个读数");
  ok(b3.hudSeen >= 3, "★ B3 过程中 HUD「生成」读数在动", "出现过 " + b3.hudSeen + " 个读数");
  ok(/DONE|CUT/.test(String(b3.hudTag || "")), "多轮结束时状态标签也是明确的 DONE/CUT", JSON.stringify(b3.hudTag));

  OUT.push("  —— 计数口径自检 ——");
  ok(genWarns.length === 0, "没有 [genCount] 自检警告（回调计数 == 实际生成数）",
    genWarns.length ? genWarns.slice(0, 2).join(" | ") : "");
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

fs.writeFileSync(path.join(DIR, "multiturn-check.out"), OUT.join("\n") + "\n", "utf8");
console.log("multiturn-check done (" + (FAIL.length ? FAIL.length + " FAIL" : "all pass") + ")");
