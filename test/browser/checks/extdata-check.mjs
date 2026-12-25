// 外部数据（.onnx_data）交接检查：确认点击「加载模型」时，权重真的被递进了浏览器端 ORT。
//
// 用法：先起 server.mjs，然后 node extdata-check.mjs
//       结果写到同目录的 extdata-check.out（工具经常吞 stdout，落文件最稳）
//
// 为什么要有它：
//   >2GB 的 ONNX 会把权重拆到 .onnx 旁边的 .onnx_data 里。浏览器端的 ORT **不能**像
//   Node/Python 那样自己去读磁盘，必须由 JS 通过 session_options.externalData 递进去
//   （ORT 再挂到 Module.MountedFiles，C++ 侧按 .onnx 内部 protobuf 的 location 名去查）。
//   transformers.js 只在【模型自己声明了】config.json 的
//   transformers.js_config.use_external_data_format 时才会去取 —— 而 LiquidAI 官方直出的
//   LFM2.5-VL-1.6B 没有这一条，于是它在浏览器里必炸：
//       Failed to load external data file "decoder_q4.onnx_data",
//       error: Module.MountedFiles is not available.
//   页面对这种情况有兜底（见 README 6.23）。本脚本就是那个兜底的验收器，看两件事：
//     ① 点击加载后，浏览器**是否真的去请求**了那两个 .onnx_data（修之前是 0 条）；
//     ② MountedFiles 那条报错是否消失、加载是否走完。
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9231;
const TARGET = "http://127.0.0.1:8787/#/m/lfm2.5-vl-1.6b-onnx";
const OUT = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profileDir = path.join(DIR, "_extdata_profile");   // 下划线开头：server 会拒绝服务它
let chrome = null;

async function waitJson(url, timeout = 30000) {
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
  const consoleMsgs = [];
  const reqs = new Map();      // requestId -> "url  →  status"
  const reqCount = { all: 0 };

  ws.onmessage = (evt) => {
    let m; try { m = JSON.parse(evt.data); } catch { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      return;
    }
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      exceptions.push(String(d.exception ? d.exception.description : d.text).split("\n").slice(0, 3).join("\n      "));
    }
    if (m.method === "Runtime.consoleAPICalled") {
      const t = m.params.type;
      if (t !== "error" && t !== "warning") return;
      const txt = (m.params.args || []).map((a) => a.value !== undefined ? a.value : (a.description || a.type)).join(" ");
      consoleMsgs.push("[" + t + "] " + txt.replace(/\s+/g, " ").slice(0, 200));
    }
    if (m.method === "Network.requestWillBeSent") {
      reqCount.all++;
      reqs.set(m.params.requestId, m.params.request.url);
    }
    if (m.method === "Network.responseReceived") {
      const u = reqs.get(m.params.requestId);
      if (u) reqs.set(m.params.requestId, u + "  →  " + m.params.response.status);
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
  await send("Network.enable");
  await sleep(10000);

  OUT.push("== 页面 ==");
  OUT.push("  地址                     = " + TARGET);
  OUT.push("  typeof window.__slm      = " + await ev("typeof window.__slm"));
  OUT.push("  选中模型                 = " + await ev("(()=>{ const s=window.__slm && window.__slm.selected; return s ? (s.id + ' | declaresExternalData=' + s.declaresExternalData + ' | dataFiles=' + JSON.stringify(s.dataFiles)) : 'selected 为空'; })()"));
  OUT.push("  档位下拉的值             = " + await ev("(()=>{ const d=document.getElementById('dtype'); return d ? JSON.stringify(d.value) : '无'; })()"));

  // 选设备：有 GPU 就用 webgpu，否则退回 wasm。
  // 这次要验的是「外部数据有没有被递进去」，跟走哪条 EP 无关，别让 GPU 可用性干扰结论。
  const hasGpu = await ev("(async()=>{ try { if(!navigator.gpu) return false; const a = await navigator.gpu.requestAdapter(); return !!a; } catch(e){ return false; } })()");
  const device = hasGpu ? "webgpu" : "wasm";
  OUT.push("  实际选用设备             = " + device + "（" + (hasGpu ? "有 WebGPU 适配器" : "无适配器，退回 WASM") + "）");
  await ev("(()=>{ const d=document.getElementById('device'); d.value='" + device + "'; d.dispatchEvent(new Event('change')); return 'ok'; })()");

  OUT.push("");
  OUT.push("== 点击「加载模型」= =");
  const exc0 = exceptions.length, req0 = reqCount.all;
  OUT.push("  点击                    = " + await ev("(()=>{ const b=document.getElementById('btnLoad'); if(b.disabled) return '按钮是 disabled 状态'; b.click(); return '已点击'; })()"));

  // 轮询加载结果（最多 300 秒）
  const t0 = Date.now();
  let last = "", status = "";
  while (Date.now() - t0 < 300000) {
    await sleep(3000);
    status = String(await ev("(()=>{ const n=document.getElementById('loadStatus'); return n ? n.textContent : ''; })()"));
    if (status !== last) { last = status; OUT.push("  [" + Math.round((Date.now() - t0) / 1000) + "s] " + status.replace(/\s+/g, " ").slice(0, 200)); }
    if (/加载完成|加载失败/.test(status)) break;
  }

  OUT.push("");
  OUT.push("== 网络：本次点击新发出的请求 ==");
  const newReqs = [...reqs.values()].slice(-60);
  const dataReq = newReqs.filter((u) => /\.onnx_data/.test(u));
  OUT.push("  新请求总数              = " + (reqCount.all - req0));
  OUT.push("  其中 .onnx_data 请求     = " + dataReq.length + " 条（0 条 = 一字节都没取，必炸）");
  dataReq.forEach((u) => OUT.push("     · " + u));
  newReqs.filter((u) => /\.onnx(?!_data)/.test(u)).forEach((u) => OUT.push("     · " + u));

  OUT.push("");
  OUT.push("== 结果 ==");
  OUT.push("  loadStatus              = " + status.replace(/\s+/g, " "));
  const mounted = [...exceptions, ...consoleMsgs].filter((s) => /MountedFiles/.test(s));
  OUT.push("  还出现 MountedFiles 报错 = " + (mounted.length ? "是（" + mounted.length + " 条）" : "否 ✔"));
  OUT.push("  本次新增未捕获异常       = " + (exceptions.length - exc0) + " 条");
  for (let i = exc0; i < exceptions.length; i++) OUT.push("      → " + exceptions[i]);
  OUT.push("");
  OUT.push("== console.error / warning（尾部 20 条）==");
  consoleMsgs.slice(-20).forEach((s) => OUT.push("  " + s));
} catch (e) {
  OUT.push("!! 诊断脚本异常: " + (e && e.stack ? e.stack : e));
} finally {
  try { if (chrome) chrome.kill(); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
}

fs.writeFileSync(path.join(DIR, "extdata-check.out"), OUT.join("\n") + "\n");
console.log("extdata-check done");
