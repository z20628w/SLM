// 「页面减重」验收：能力 chips 化 + 静态信息进弹窗 + 提问输入合进对话卡（CDP 真驱动，不跑推理）。
//
// 用法：先起 server.mjs，然后  node slim-check.mjs
//       结果写同目录 slim-check.out
//
// 背景（2026-10-12 报障）：
//   用户原话：「页面显示的太臃肿了，特别是左边这一栏……模型能力不用使用卡片，
//   应该是显示粗略的大概，鼠标移入显示详情这样；模型信息这种不会因为模型运行
//   实时变化的数据也不用直接显示，变成弹窗就好。」
//   改造内容见 README 6.31。
//   追加（同日）：用户原话「左侧的提问输入不能与对话框合为一体吗」——
//   输入卡整体搬进对话卡底部（.composer），见 README 6.32。
//
// 本脚本断言的契约：
//   A 组：侧栏能力清单已 chips 化（每枚有 .t 子元素 + title 悬浮详情，why 正文不在侧栏）
//   B 组：侧栏「模型」卡只剩一行速览（modelMetaMini），capbar / dtypebars 搬进了弹窗
//   C 组：「模型信息」弹窗能开能关（按钮 / Esc / 点背板），内容与侧栏 chips 一一对应
//   D 组：旧 focusCard 折叠卡已从侧栏移除，但 renderFocus 不能因此炸（null 安全）
//   E 组：提问输入已合进 #outputCard（.composer），21 个交互 id 一个不少，流程条照旧跳得到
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
const profileDir = path.join(DIR, "_slim_profile");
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

  // 确保停在 qwen3.5-0.8b 的工作台（appSet 5 项，含主用途与 warn 角标的模型）
  await ev("location.hash = '#/m/qwen3.5-0.8b-onnx'");
  await sleep(1200);

  // ============ A 组：侧栏能力清单 chips 化 ============
  OUT.push("========== A 组：侧栏能力清单 chips 化 ==========");
  const a = JSON.parse(await ev(`(()=>{
    const box = document.getElementById('appList');
    const rows = box ? [...box.children] : [];
    return JSON.stringify({
      n: rows.length,
      allHaveT: rows.every(r => !!r.querySelector('.t')),
      allHaveTitle: rows.every(r => (r.getAttribute('title')||'').length > 0),
      whyInSidebar: rows.filter(r => r.querySelector('.w')).length,
      appCount: (document.getElementById('appCount')||{}).textContent || null,
      oneMain: rows.filter(r => r.classList.contains('on')).length,
    });
  })()`));
  OUT.push("  chips 数 = " + a.n + " · 每枚都有 .t = " + a.allHaveT + " · 每枚都有 title = " + a.allHaveTitle +
    " · 侧栏里残留 why 正文 = " + a.whyInSidebar + " · 主用途标记 = " + a.oneMain + " 枚");
  OUT.push("  appCount 文案 = " + JSON.stringify(a.appCount));
  OUT.push("");
  ok(a.n >= 2, "侧栏能力清单有内容（qwen3.5-0.8b 应 5 项）", a.n + " 枚");
  ok(a.allHaveT, "每枚 chips 都有 .t 子元素（snap-capture 的对账契约不变）", "");
  ok(a.allHaveTitle, "★ 每枚 chips 都带 title —— 鼠标移入即看详情", "");
  ok(a.whyInSidebar === 0, "★ why 正文不在侧栏（已挪去弹窗 + title）", a.whyInSidebar + " 处残留");
  ok(a.oneMain === 1, "主用途标记有且只有 1 枚", a.oneMain + " 枚");
  ok(/5 项/.test(String(a.appCount || "")), "appCount 文案保持原语义", JSON.stringify(a.appCount));

  // ============ B 组：侧栏只剩一行速览，静态数据搬进弹窗 ============
  OUT.push("========== B 组：侧栏一行速览 + 弹窗承载静态数据 ==========");
  const b = JSON.parse(await ev(`(()=>{
    const mini = document.getElementById('modelMetaMini');
    const meta = document.getElementById('modelMeta');
    const capbar = meta ? meta.closest('.capbar') : null;
    const modal = document.getElementById('modelInfoModal');
    return JSON.stringify({
      miniLen: mini ? mini.textContent.trim().length : 0,
      miniText: mini ? mini.textContent.trim() : '',
      metaInModal: !!(capbar && modal && modal.contains(capbar)),
      focusInModal: !!(document.getElementById('focusBox') && modal.contains(document.getElementById('focusBox'))),
      sidebarHasDtypebars: !!document.querySelector('.side .dtypebars'),
      focusCardGone: !document.getElementById('focusCard'),
      sidebarCardCount: document.querySelectorAll('.side > .card, .side > details.card').length,
    });
  })()`));
  OUT.push("  modelMetaMini = " + JSON.stringify(b.miniText));
  OUT.push("  capbar 在弹窗里 = " + b.metaInModal + " · focusBox 在弹窗里 = " + b.focusInModal +
    " · 侧栏还有档位条 = " + b.sidebarHasDtypebars + " · focusCard 已移除 = " + b.focusCardGone);
  OUT.push("  侧栏卡片总数 = " + b.sidebarCardCount);
  OUT.push("");
  ok(b.miniLen > 0, "侧栏「模型」卡有一行速览", JSON.stringify(b.miniText));
  ok(b.metaInModal, "★ 能力 chips / 档位占用条（modelMeta）搬进了弹窗", "");
  ok(b.focusInModal, "★ 模型侧重（focusBox）搬进了弹窗", "");
  ok(!b.sidebarHasDtypebars, "★ 侧栏不再直接显示档位占用条", "");
  ok(b.focusCardGone, "旧「模型侧重」折叠卡已从侧栏移除", "");
  ok(b.sidebarCardCount === 5, "侧栏 5 张卡（模型 / 能力 / 运行环境 / 生成参数 / 预设折叠；输入已搬进对话卡，改造前是 7 张）",
    b.sidebarCardCount + " 张");

  // ============ C 组：弹窗开合 ============
  OUT.push("========== C 组：「模型信息」弹窗开合 ==========");
  const before = JSON.parse(await ev(`(()=>{
    const m = document.getElementById('modelInfoModal');
    return JSON.stringify({ hidden: m.hidden });
  })()`));
  await ev("document.getElementById('btnModelInfo').click()");
  await sleep(600);
  const opened = JSON.parse(await ev(`(()=>{
    const m = document.getElementById('modelInfoModal');
    const apps = document.getElementById('miApps');
    const focus = document.getElementById('focusBox');
    return JSON.stringify({
      hidden: m.hidden,
      miName: (document.getElementById('miName')||{}).textContent || '',
      miSub: (document.getElementById('miSub')||{}).textContent || '',
      miApps: apps ? apps.children.length : -1,
      focusChips: focus ? focus.querySelectorAll('.chip').length : -1,
      dtypebars: focus ? focus.parentElement.querySelectorAll('.dtypebars').length : -1,
      metaChips: (document.getElementById('modelMeta')||{}).children ? document.getElementById('modelMeta').children.length : -1,
    });
  })()`));
  OUT.push("  初始 hidden = " + before.hidden + " → 点开后 hidden = " + opened.hidden);
  OUT.push("  标题 = " + JSON.stringify(opened.miName) + " / " + JSON.stringify(opened.miSub));
  OUT.push("  弹窗内装配清单 = " + opened.miApps + " 条 · focus chips = " + opened.focusChips +
    " · 档位条 = " + opened.dtypebars + " · 能力 chips = " + opened.metaChips);
  ok(before.hidden === true, "弹窗初始是隐藏的", "");
  ok(opened.hidden === false, "★ 点「模型信息」按钮弹窗打开", "");
  ok(opened.miApps === a.n, "弹窗装配清单条数 == 侧栏 chips 数", opened.miApps + " vs " + a.n);
  ok(opened.focusChips > 0, "弹窗里有官方用途 chips（focusBox 已渲染）", opened.focusChips + " 枚");
  ok(opened.dtypebars === 1, "弹窗里有档位占用条", opened.dtypebars + " 条");
  ok(opened.metaChips > 0, "弹窗里有能力 chips（modelMeta 已渲染）", opened.metaChips + " 枚");

  // Esc 关
  await ev("window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))");
  await sleep(300);
  const afterEsc = await ev("document.getElementById('modelInfoModal').hidden");
  ok(afterEsc === true, "★ Esc 关闭弹窗", "");

  // 再开、点背板关
  await ev("window.__slm.openModelInfo()");
  await sleep(400);
  const reopened = await ev("document.getElementById('modelInfoModal').hidden");
  await ev("document.getElementById('modelInfoModal').click()");
  await sleep(300);
  const afterBack = await ev("document.getElementById('modelInfoModal').hidden");
  ok(reopened === false && afterBack === true, "★ 点背板关闭（__slm.openModelInfo 也能驱动）",
    "reopened=" + reopened + " → backdropClick=" + afterBack);

  // ============ D 组：换模型不炸（renderFocus 的 null 安全 + chips 重建）============
  OUT.push("========== D 组：切模型后 chips / 弹窗内容跟着换，且无异常 ==========");
  await ev("location.hash = '#/m/lfm2.5-vl-450m-onnx'");
  await sleep(1200);
  const d = JSON.parse(await ev(`(()=>{
    const box = document.getElementById('appList');
    const rows = box ? [...box.children] : [];
    return JSON.stringify({
      n: rows.length,
      allHaveTitle: rows.every(r => (r.getAttribute('title')||'').length > 0),
      oneMain: rows.filter(r => r.classList.contains('on')).length,
      miniText: ((document.getElementById('modelMetaMini')||{}).textContent||'').trim(),
    });
  })()`));
  OUT.push("  切到 lfm2.5-vl-450m：chips = " + d.n + " 枚 · 主用途 = " + d.oneMain + " · 速览 = " + JSON.stringify(d.miniText));
  OUT.push("");
  ok(d.n >= 2 && d.allHaveTitle && d.oneMain === 1, "★ 切模型后 chips / 主用途标记 / 速览全部重建", d.n + " 枚");
  ok(/450M|450m|视觉/.test(d.miniText), "速览行跟着换了模型", JSON.stringify(d.miniText));

  // ============ E 组：提问输入已合进对话卡（README 6.32）============
  OUT.push("========== E 组：提问输入与对话合体 ==========");
  await ev("location.hash = '#/m/qwen3.5-0.8b-onnx'");
  await sleep(1200);
  const e = JSON.parse(await ev(`(()=>{
    const oc = document.getElementById('outputCard');
    const ic = document.getElementById('inputCard');
    const row = oc ? oc.querySelector('.composer-row') : null;
    const sideHasInput = !!document.querySelector('.side #inputCard');
    const ids = ['prompt','btnRun','btnStop','mediaField','runGate','runStatus','tools',
                 'segImage','segVideo','paneImage','paneVideo','image','videoFile','videoUrl',
                 'vidWrap','frames','btnGrab','frameWrap','frameHint','btnToolSample'];
    return JSON.stringify({
      inputCardExists: !!ic,
      inOutputCard: !!(ic && oc && oc.contains(ic)),
      dataAppStar: ic ? (ic.getAttribute('data-app')||'') === '*' : false,
      visible: ic ? !ic.hidden : false,
      promptInOutput: !!(oc && oc.contains(document.getElementById('prompt'))),
      runInRow: !!(row && row.contains(document.getElementById('btnRun'))),
      stopInRow: !!(row && row.contains(document.getElementById('btnStop'))),
      sideHasInput,
      missingIds: ids.filter(id => !document.getElementById(id)),
      promptDefault: (document.getElementById('prompt')||{}).value || '',
    });
  })()`));
  OUT.push("  inputCard 在对话卡里 = " + e.inOutputCard + " · data-app=* = " + e.dataAppStar +
    " · 默认可见 = " + e.visible + " · 侧栏残留 = " + e.sideHasInput);
  OUT.push("  缺失 id = " + (e.missingIds.length ? e.missingIds.join(",") : "无") +
    " · prompt 默认值 = " + JSON.stringify(e.promptDefault));
  ok(e.inputCardExists && e.inOutputCard, "★ 输入区（id=inputCard）整体搬进了 #outputCard", "");
  ok(e.dataAppStar && e.visible, "★ data-app=\"*\" 保留且默认可见（装配逻辑零改动）", "");
  ok(e.promptInOutput, "★ #prompt 位于对话卡内", "");
  ok(e.runInRow && e.stopInRow, "★ 「开始推理 / 停止」与提问框同排（.composer-row）", "");
  ok(!e.sideHasInput, "侧栏不再有 #inputCard", "");
  ok(e.missingIds.length === 0, "★ 21 个交互 id 一个不少（JS 与其它验收脚本零改动）",
    e.missingIds.length ? e.missingIds.join(",") : "");
  ok(e.promptDefault.length > 0, "提问框默认文案原样搬迁", JSON.stringify(e.promptDefault));

  // 流程条第 2 步的 data-goto="inputCard" 点下去要真能跳到位（cue 高亮脉冲）
  await ev("document.getElementById('fsInput').click()");
  await sleep(400);
  const cueOk = await ev("document.getElementById('inputCard').classList.contains('cue')");
  ok(cueOk === true, "★ 流程条「写下要问的」点击后 inputCard 获得 cue 高亮（跳转锚点仍有效）", "");

  OUT.push("");
  OUT.push("  未捕获异常 = " + exceptions.length + " 条");
  exceptions.slice(-4).forEach((x) => OUT.push("      → " + x));
  ok(exceptions.length === 0, "全程无未捕获异常（renderFocus 的 null 安全生效）", exceptions.length + " 条");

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

fs.writeFileSync(path.join(DIR, "slim-check.out"), OUT.join("\n") + "\n", "utf8");
console.log("slim-check done (" + (FAIL.length ? FAIL.length + " FAIL" : "all pass") + ")");
