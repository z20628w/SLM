// 「总结这一整段」的验收脚本（CDP 真驱动，真跑推理）。
//
// 用法：先起 server.mjs，然后  node capsum-check.mjs
//       结果写同目录 capsum-check.out
//
// 背景（2026-10-10 报障延伸）：
//   用户看了字幕台之后问：「这个好像是跟图片识别一样，一帧一帧地解释那张图片，
//   难道不应该是解释整个视频的内容吗」。
//   两类需求本来就不是一回事：
//     · 逐帧字幕 = 实时字幕 / 无障碍字幕，回答「这一帧写了什么」（这是字幕台的本职）
//     · 整段总结 = 把整段视频等间隔抽 N 帧、**一次性**送进去，回答「这一整段讲了什么」
//   第二条路原本只在提问区的「视频（抽帧）」里有，要求用户重新选一次文件、自己写提示词。
//   现在字幕台直接加了「总结这一整段」按钮，就着已载入的那份视频抽帧。见 README 6.29。
//
// 怎么造测试用的真视频：无头 Chrome 里没有摄像头、也没有现成视频文件。
//   这里用 MediaRecorder 对着**假摄像头**（--use-fake-device-for-media-stream）录 3 秒
//   → 得到一段真实的 webm Blob → 直接喂给字幕台的 <video>。全程不需要外部素材。
//
// 断言分四组：
//   A 负向：摄像头是实时流，"整段"无从谈起 → 必须明确解释，而不是闷头跑
//   B 正向：录一段真视频 → 抽 N 帧 → 整段总结出结果
//   C 结论框里确实是"整段"的表达（不是逐帧字幕的拼接）
//   D 契约：不进对话流；遥测面板照常在动
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9242;
const TARGET = "http://127.0.0.1:8787/#/m/lfm2.5-vl-450m-onnx";
const OUT = [];
const FAIL = [];
let PASS = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profileDir = path.join(DIR, "_cs_profile");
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

const T = (id) => `(()=>{const n=document.getElementById('${id}');return n?n.textContent.trim():null;})()`;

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

  OUT.push("MediaRecorder 可用 = " + await ev("typeof MediaRecorder"));
  await ev("(()=>{ const d=document.getElementById('device'); d.value='webgpu'; d.dispatchEvent(new Event('change')); return 1; })()");
  await ev("document.getElementById('btnLoad').click()");
  {
    const t0 = Date.now(); let last = "";
    while (Date.now() - t0 < 300000) {
      await sleep(2500);
      const s = String(await ev(T("loadStatus")));
      if (s !== last) { last = s; OUT.push("[load " + Math.round((Date.now() - t0) / 1000) + "s] " + s.replace(/\s+/g, " ").slice(0, 130)); }
      if (/加载完成|加载失败/.test(s)) break;
    }
  }
  OUT.push("");

  // 抽帧数压小一点，跑得快
  await ev("(()=>{ const a=document.getElementById('sumFrames'); a.value='4'; a.dispatchEvent(new Event('input',{bubbles:true})); const b=document.getElementById('frameSize'); b.value='128'; b.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()");

  // ===================== A 负向：摄像头是实时流 =====================
  OUT.push("========== A 负向：摄像头是实时流，没有「整段」 ==========");
  await ev("document.getElementById('btnCam').click()");
  await sleep(2500);
  await ev("document.getElementById('btnCapSum').click()");
  await sleep(800);
  const negStatus = String(await ev(T("camStatus")));
  const negBoxHidden = await ev("(()=>{const n=document.getElementById('capSumOut');return n?(n.hidden||n.offsetHeight===0):null;})()");
  OUT.push("  提示：" + negStatus.replace(/\s+/g, " ").slice(0, 160));
  OUT.push("  结论框是否仍隐藏 = " + negBoxHidden);
  OUT.push("");

  await ev("document.getElementById('btnCamStop').click()");
  await sleep(1200);

  // ===================== B 正向：录一段真视频 → 总结整段 =====================
  OUT.push("========== B 正向：录 3 秒真视频，再点「总结这一整段」==========");
  const rec = await ev(`(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    const mime = MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported("video/webm") ? "video/webm" : undefined;
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.start();
    await new Promise((r) => setTimeout(r, 3000));
    rec.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(chunks, { type: (mime || "video/webm") });
    window.__testVidUrl = URL.createObjectURL(blob);
    return blob.size;
  })()`);
  OUT.push("  录到的视频字节 = " + rec);

  const loaded = await ev(`(async () => {
    const v = document.getElementById('cam');
    v.srcObject = null;
    v.src = window.__testVidUrl;
    v.loop = false;
    v.muted = true;
    await new Promise((r) => { v.onloadedmetadata = r; setTimeout(r, 5000); });
    try { await v.play(); } catch (_) {}
    v.style.display = 'block';
    return { dur: v.duration, w: v.videoWidth, h: v.videoHeight };
  })()`);
  OUT.push("  载入后：duration=" + loaded.dur + "s  " + loaded.w + "×" + loaded.h);
  OUT.push("");

  // 抽帧前先记下字幕历史条数：A 阶段开摄像头时已经留下过字幕（stopCamera 按设计保留历史），
  // 所以判"有没有被整段总结污染"只能看**前后有没有变多**，不能直接要求为 0。
  const capItemsBefore = await ev("document.querySelectorAll('#capList .cap-item').length");
  const cvBefore = await ev("(()=>{const c=document.getElementById('gauge');return c.toDataURL().length;})()");
  await ev("document.getElementById('btnCapSum').click()");

  const t0 = Date.now();
  let status = "", boxTxt = null, boxHidden = true;
  while (Date.now() - t0 < 200000) {
    await sleep(700);
    status = String(await ev(T("camStatus")));
    boxHidden = await ev("(()=>{const n=document.getElementById('capSumOut');return n?(n.hidden||n.offsetHeight===0):null;})()");
    boxTxt = await ev("(()=>{const n=document.getElementById('capSumOut');return n?n.textContent.trim():null;})()");
    if (/整段总结完成|整段总结失败/.test(status)) break;
  }
  const turnsAI = await ev("document.querySelectorAll('.turn.ai').length");
  const cvAfter = await ev("(()=>{const c=document.getElementById('gauge');return c.toDataURL().length;})()");
  const capItems = await ev("document.querySelectorAll('#capList .cap-item').length");

  OUT.push("  耗时 = " + Math.round((Date.now() - t0) / 1000) + " s");
  OUT.push("  状态：" + status.replace(/\s+/g, " ").slice(0, 200));
  OUT.push("  结论框文本：" + JSON.stringify((boxTxt || "").slice(0, 220)));
  OUT.push("  #gauge 画布字节 " + cvBefore + " → " + cvAfter + "（变了说明遥测面板在动）");
  OUT.push("  对话区模型气泡 = " + turnsAI + "   字幕历史 " + capItemsBefore + " → " + capItems);
  OUT.push("");

  OUT.push("========== 断言 ==========");
  OUT.push("  —— A 负向 ——");
  ok(/摄像头实时流|没有「整段」/.test(negStatus), "摄像头模式下点「总结整段」给出明确解释", negStatus.replace(/\s+/g, " ").slice(0, 70));
  ok(negBoxHidden === true, "且没有生成假的结论（结论框仍隐藏）", "hidden=" + negBoxHidden);

  OUT.push("  —— B 正向：真的出了整段总结 ——");
  ok(/整段总结完成/.test(status), "★ 整段总结跑完了", status.replace(/\s+/g, " ").slice(0, 80));
  ok(/等间隔抽 4 帧/.test(status) || /等间隔抽\s*4/.test(status), "★ 确实按设定抽了 4 帧", status.replace(/\s+/g, " ").slice(0, 90));
  ok(boxHidden === false, "★ 结论框显示出来了", "hidden=" + boxHidden);
  ok(!!boxTxt && boxTxt.length > 30, "★ 结论框里有实际内容（不是空/失败提示）", (boxTxt || "").length + " 字");
  ok(!/失败/.test(boxTxt || ""), "结论框里不是失败提示", "");
  ok(/整段总结 · 等间隔抽/.test(boxTxt || ""), "结论框注明了这是「整段」结论、用了几帧", "");

  OUT.push("  —— C 表达的是整段，不是逐帧 ——");
  ok(!!boxTxt && !/第 ?1 ?帧|单张图/.test(boxTxt), "结论里没有逐张描述单张图的痕迹", "");

  OUT.push("  —— D 契约 ——");
  ok(turnsAI === 0, "★ 没有往对话流里塞气泡（silent 契约成立）", "气泡 " + turnsAI);
  ok(capItems === capItemsBefore, "也没有污染逐帧字幕历史（总结前后条数不变）", capItemsBefore + " → " + capItems);
  ok(cvBefore !== cvAfter, "★ 遥测面板在这次整段推理期间也刷新了", cvBefore + " → " + cvAfter);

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

fs.writeFileSync(path.join(DIR, "capsum-check.out"), OUT.join("\n") + "\n", "utf8");
console.log("capsum-check done (" + (FAIL.length ? FAIL.length + " FAIL" : "all pass") + ")");
