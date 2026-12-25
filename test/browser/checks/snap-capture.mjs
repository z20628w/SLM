// 装配快照：把 12 个模型**当前装配出来的台子**逐台 dump 成 JSON，用于改造前后逐台对账。
// 用法：node snap-capture.mjs <标签>   → 写 <脚本目录>/_snap_<标签>.json
// 配套：node snap-diff.mjs  （比 before / after，逐台逐字段）
// 真值来源是 CDP 真驱动，不是读源码猜 —— 「页面到底装配成什么样」只有跑起来才知道。
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const TAG = process.argv[2] || "snap";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9235;
// 脚本所在目录（browser/checks/）：快照与 profile 都写同目录，移位置也不坏。
const DIR = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profileDir = DIR + "\\_snap_profile";
let chrome = null;

async function waitJson(url, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch {}
    await sleep(250);
  }
  throw new Error("等待超时: " + url);
}

const out = {};
try {
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--window-size=1600,900", `--remote-debugging-port=${CDP}`, `--user-data-dir=${profileDir}`,
    "http://127.0.0.1:8787/",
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
  ws.onmessage = (evt) => {
    let m; try { m = JSON.parse(evt.data); } catch { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      return;
    }
  };
  const send = (method, params) => new Promise((res, rej) => {
    const id = ++msgId; pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  async function ev(expr) {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error("<页面异常> " + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  }

  await send("Runtime.enable");
  await sleep(8000);

  const ids = await ev("(window.__slm.MODELS||[]).filter(m=>m.enabled&&m.exists).map(m=>m.id)");
  for (const id of ids) {
    await ev("location.hash = '#/m/' + encodeURIComponent(" + JSON.stringify(id) + ")");
    await sleep(900);
    out[id] = await ev(`(()=>{
      const slm = window.__slm;
      const b = document.getElementById('appList');
      const apps = b ? [...b.children].map(r => ({
        t: r.querySelector('.t') ? r.querySelector('.t').textContent.trim() : '?',
        warn: r.classList.contains('warn'),
        main: r.classList.contains('on'),
      })) : [];
      const pl = document.getElementById('presetList');
      const presets = pl ? [...pl.children].map(c => {
        const bb = c.querySelector('b');
        return bb ? bb.textContent.trim() : c.textContent.trim().slice(0, 20);
      }) : [];
      const cc = document.getElementById('capCard');
      return {
        appKeys: [...slm.appSet].sort(),
        main: slm.workMode ? slm.workMode.k : null,
        mainT: slm.workMode ? slm.workMode.t : null,
        apps, presets,
        captionMounted: cc ? !cc.hidden : null,
        appCount: document.getElementById('appCount') ? document.getElementById('appCount').textContent : null,
      };
    })()`);
  }
  fs.writeFileSync(DIR + "\\_snap_" + TAG + ".json", JSON.stringify(out, null, 2), "utf8");
  console.log("snapshot written: _snap_" + TAG + ".json  (" + ids.length + " 个模型)");
} catch (e) {
  console.log("!! " + (e && e.stack ? e.stack : e));
  fs.writeFileSync(DIR + "\\_snap_" + TAG + ".ERROR.txt", String(e && e.stack ? e.stack : e), "utf8");
} finally {
  try { if (chrome) chrome.kill(); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
}
