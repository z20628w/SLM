// 「遥测停更哨兵」的验收脚本（CDP 真驱动，跑真推理）。
//
// 用法：先起 server.mjs，然后  node hud-sentinel-check.mjs
//       结果写同目录 hud-sentinel-check.out
//
// 为什么要有这个脚本：
//   2026-10-10 给 HUD 加了一道「停更哨兵」——生成本身在流、但右侧仪表/曲线/抖动/占用环
//   不再更新时，当场把这件事写到 #runStatus 上，并把 #gTag 改成「HUD 停更」。
//   起因是用户那句「为什么页面中的这些检测只能检测第一次提问，后面的提问就不会继续监测了」：
//   这类故障以前是**完全无声**的，只能靠人盯着发现。
//
//   哨兵这种东西**两个方向都得验**，缺一个都等于没验：
//     ① 正常通道：不许误报（否则满屏假警告，比没有更糟）
//     ② 故障通道：必须真的响（否则就是个摆设）
//   故障通道用"把 HUD 画布隐藏掉"来注入 —— 画布尺寸变 0 后各 draw* 会静默早退，
//   这正是哨兵要抓的「重绘链路断了」，且**不影响正文流式**，可以同时断言"推理没被拖累"。
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9240;
const TARGET = "http://127.0.0.1:8787/#/m/qwen3.5-0.8b-onnx";
const OUT = [];
const FAIL = [];
let PASS = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profileDir = path.join(DIR, "_hs_profile");
let chrome = null;

const WARN_MARK = "遥测面板已经";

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

const PROBE = `(()=>{
  const t = (id) => { const n = document.getElementById(id); return n ? (n.textContent || "").replace(/\\s+/g," ").trim() : null; };
  const st = document.getElementById("streamNote");
  return JSON.stringify({
    run: !!window.__slm.running,
    paints: window.__slm.hudPaintCount,
    gen: window.__slm.M.gen,
    status: t("runStatus") || "",
    gTag: t("gTag"),
    streamNote: st ? st.textContent.trim() : "",
  });
})()`;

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

  // 跑一轮：全程每 400ms 采一次，专门记录 #runStatus 有没有出现过停更警告
  async function run(tag, { clear, prompt }) {
    if (clear) {
      await ev("(()=>{ const b=document.getElementById('btnClear'); if(b) b.click(); return 1; })()");
      await sleep(800);
    }
    await ev("(()=>{ document.getElementById('prompt').value=" + JSON.stringify(prompt) + "; return 1; })()");
    await ev("(()=>{ const e=document.getElementById('maxTokens'); e.value='256'; e.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()");
    await sleep(250);

    const paints0 = Number(await ev("window.__slm.hudPaintCount"));
    const t0 = Date.now();
    await ev("document.getElementById('btnRun').click()");

    let warnSeen = null, gTagStale = null, gTagEnd = null, last = null, sampleCount = 0;
    while (Date.now() - t0 < 200000) {
      await sleep(400);
      last = JSON.parse(await ev(PROBE));
      sampleCount++;
      if (last.status.includes(WARN_MARK)) {
        warnSeen = last.status;
        if (gTagStale === null) gTagStale = last.gTag;
      }
      if (!last.run && Date.now() - t0 > 3000) break;
    }
    await sleep(1200);
    last = JSON.parse(await ev(PROBE));
    gTagEnd = last.gTag;
    const paints1 = Number(await ev("window.__slm.hudPaintCount"));
    const answerLen = await ev("(()=>{ const b=document.querySelectorAll('.turn.ai .text-out'); if(!b.length) return 0; return (b[b.length-1].textContent||'').length; })()");
    const thinkLen = await ev("(()=>{ const b=document.querySelectorAll('.turn.ai .think-body'); if(!b.length) return 0; return (b[b.length-1].textContent||'').length; })()");

    OUT.push("  ===== " + tag + " =====");
    OUT.push("    生成 = " + last.gen + " token · 采样 " + sampleCount + " 次 · 心跳计数 " + paints0 + " → " + paints1 + "（+" + (paints1 - paints0) + "）");
    OUT.push("    正文 " + answerLen + " 字 / 思考块 " + thinkLen + " 字");
    OUT.push("    结束时 gTag = " + JSON.stringify(gTagEnd));
    OUT.push("    停更警告 = " + (warnSeen ? "出现过" : "没有出现"));
    if (warnSeen) OUT.push("      原话：" + warnSeen.slice(0, 220));
    OUT.push("");
    return { tag, warnSeen, gTagStale, gTagEnd, paints: paints1 - paints0, answerLen, thinkLen, gen: last.gen };
  }

  OUT.push("========== ① 正常通道：哨兵不许误报 ==========");
  const n1 = await run("正常轮 1（history 空）", { clear: true, prompt: "用一句话介绍你自己。" });
  const n2 = await run("正常轮 2（带 history）", { clear: false, prompt: "再换一种说法。" });

  OUT.push("========== ② 故障通道：把 HUD 画布藏起来，哨兵必须响 ==========");
  await ev("(()=>{ for (const id of ['gauge','ctxRing','chart','jitter','pipe']) { const c=document.getElementById(id); if(c) c.style.display='none'; } return 1; })()");
  await sleep(400);
  const f1 = await run("故障轮（HUD 画布 display:none）", { clear: false, prompt: "请用大约五句话介绍你自己，尽量详细一些。" });

  OUT.push("========== ③ 复原后：哨兵应恢复安静 ==========");
  await ev("(()=>{ for (const id of ['gauge','ctxRing','chart','jitter','pipe']) { const c=document.getElementById(id); if(c) c.style.display=''; } return 1; })()");
  await sleep(600);
  const f2 = await run("复原轮", { clear: false, prompt: "再说一句。" });

  OUT.push("========== 断言 ==========");
  OUT.push("  —— ① 正常通道：不许误报 ——");
  ok(n1.warnSeen === null, "正常轮 1 全程没有出现停更警告", n1.warnSeen ? "出现了：" + n1.warnSeen.slice(0, 90) : "");
  ok(n2.warnSeen === null, "正常轮 2（带 history）也没有出现停更警告", n2.warnSeen ? "出现了：" + n2.warnSeen.slice(0, 90) : "");
  ok(n2.paints > 5, "正常轮 2 心跳计数确实在涨（HUD 在重绘）", "+" + n2.paints);
  ok(/DONE|CUT/.test(String(n2.gTagEnd)), "正常轮结束时 gTag 仍是 DONE/CUT（没被哨兵改坏）", JSON.stringify(n2.gTagEnd));
  ok(n1.gen > 0 && n2.gen > 0, "正常轮都真的生成了 token", n1.gen + " / " + n2.gen);

  OUT.push("  —— ② 故障通道：必须响 ——");
  ok(f1.warnSeen !== null, "★ 冻结 HUD 后哨兵真的报了出来", f1.warnSeen ? "已报" : "没报 ← 哨兵是个摆设");
  ok(!!f1.warnSeen && f1.warnSeen.includes(WARN_MARK), "★ 警告原文就是「遥测面板已经 …」", "");
  ok(!!f1.warnSeen && /重绘链路断了/.test(f1.warnSeen), "★ 且诊断指向「重绘链路断了」这一支", "");
  ok(!!f1.warnSeen && /不是推理/.test(f1.warnSeen), "★ 并且明确告诉用户「不是推理坏了」", "");
  ok(f1.gTagStale === "HUD 停更", "★ 首次报警时 #gTag 被改成「HUD 停更」", JSON.stringify(f1.gTagStale));
  ok(f1.paints === 0, "故障轮心跳计数不再增长（画布确实不可画）", "+" + f1.paints);
  ok(f1.answerLen > 0, "★ 同时正文照常生成（证明「只是仪表坏了、推理没坏」这句是真的）", f1.answerLen + " 字");

  OUT.push("  —— ③ 复原后 ——");
  ok(f2.warnSeen === null, "画布复原后哨兵恢复安静（不残留假警告）", f2.warnSeen ? f2.warnSeen.slice(0, 90) : "");
  ok(f2.paints > 5, "复原后心跳恢复", "+" + f2.paints);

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

fs.writeFileSync(path.join(DIR, "hud-sentinel-check.out"), OUT.join("\n") + "\n", "utf8");
console.log("hud-sentinel-check done (" + (FAIL.length ? FAIL.length + " FAIL" : "all pass") + ")");
