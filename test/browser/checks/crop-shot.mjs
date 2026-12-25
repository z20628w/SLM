// 截图裁切放大工具（零依赖，借 headless Chrome 自己的渲染器）。
//
// 为什么需要它：用户报错截图上的字往往很小（尤其被 Read 工具降采样之后），
// 逐字硬读会读错 —— 本项目就因此把 `/mnt/vss/_work/1/s/onnxruntime/...`（编译机路径）
// 误读成用户磁盘路径，白排查一轮。教训：**先裁切放大再下结论。**
//
// 用法：
//   node crop-shot.mjs <输入图片> <x,y,w,h> [scale] [输出图片]
//   node crop-shot.mjs <输入图片> --info                只看尺寸
//
// 例：
//   node crop-shot.mjs "C:/Users/admin/x.png" --info
//   node crop-shot.mjs "C:/Users/admin/x.png" 0,95,1088,290 3 E:/SLM/test/_zoom.png
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9237;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [src, ...rest] = process.argv.slice(2);
if (!src) { console.log("用法: node crop-shot.mjs <图片> <x,y,w,h> [scale] [输出]  |  --info"); process.exit(1); }
if (!fs.existsSync(src)) { console.log("找不到文件: " + src); process.exit(1); }

const infoMode = rest.includes("--info");
const clipArg = rest.find((a) => /^\d+,\d+,\d+,\d+$/.test(a));
const scaleArg = rest.find((a) => /^\d+(\.\d+)?$/.test(a) && rest.indexOf(a) !== rest.indexOf(clipArg));
const outArg = rest.find((a) => a !== clipArg && a !== scaleArg && a !== "--info");

const profileDir = path.join(DIR, "_crop_profile");
let chrome = null;

async function waitJson(url, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch {}
    await sleep(200);
  }
  throw new Error("等待超时: " + url);
}

try {
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  const fileUrl = pathToFileURL(path.resolve(src)).href;
  chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--window-size=1400,1000", `--remote-debugging-port=${CDP}`, `--user-data-dir=${profileDir}`,
    fileUrl,
  ], { stdio: "ignore" });

  await waitJson(`http://127.0.0.1:${CDP}/json/version`);
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    const list = await waitJson(`http://127.0.0.1:${CDP}/json/list`);
    page = list.find((t) => t.type === "page" && /^file:/.test(t.url));
    if (!page) await sleep(200);
  }
  if (!page) throw new Error("没找到 file:// target");

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws error")); });
  let msgId = 0; const pending = new Map();
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  };
  const send = (method, params) => new Promise((res, rej) => {
    const id = ++msgId; pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true })).result.value;

  await send("Page.enable");
  await sleep(900);
  await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  // 让图片按原始像素展示，避免浏览器再缩放一次
  await ev("(()=>{const i=document.querySelector('img'); if(i){i.style.imageRendering='pixelated'; i.style.maxWidth='none';} return 1;})()");
  await sleep(400);

  const nat = await ev("(()=>{const i=document.querySelector('img'); return i ? i.naturalWidth + 'x' + i.naturalHeight : '?';})()");
  console.log("原图尺寸: " + nat);

  if (infoMode) { process.exitCode = 0; }
  else {
    if (!clipArg) { console.log("需要 <x,y,w,h>"); process.exitCode = 1; }
    else {
      const [x, y, w, h] = clipArg.split(",").map(Number);
      const scale = scaleArg ? Number(scaleArg) : 2;
      const out = outArg || path.join(DIR, "crop-" + Date.now() + ".png");
      const r = await send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
        clip: { x, y, width: w, height: h, scale },
      });
      fs.writeFileSync(out, Buffer.from(r.data, "base64"));
      console.log("已写出: " + out + "   区域 " + clipArg + " × " + scale + "  →  " + (w * scale) + "x" + (h * scale));
    }
  }
} catch (e) {
  console.log("!! " + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
} finally {
  try { if (chrome) chrome.kill(); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
}
