// 运行期干净度检查：打开正式页面（默认 http://localhost:8787），
// 收集所有未捕获异常与 console.error / warning，并探针检查有没有测试残留。
//
// 用法：先起 server.mjs，然后 node console-check.mjs
//       结果写到同目录的 console-check.out（工具经常吞 stdout，所以落文件最稳）
//
// 为什么要它：功能断言全绿 ≠ 页面干净。这个脚本"只听不点"，
// 专抓那些不影响功能、却会让用户看到一堆红字的报错。
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CDP = 9224;
const TARGET = "http://127.0.0.1:8787/?v=" + Date.now();
const OUT = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profileDir = path.join(DIR, "_check_profile");   // 下划线开头：server 会拒绝服务它，正好
let chrome = null;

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
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--window-size=1600,900", `--remote-debugging-port=${CDP}`, `--user-data-dir=${profileDir}`,
    TARGET,
  ], { stdio: "ignore" });

  await waitJson(`http://127.0.0.1:${CDP}/json/version`);
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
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

  ws.onmessage = (evt) => {
    let m; try { m = JSON.parse(evt.data); } catch { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      return;
    }
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      const desc = d.exception ? d.exception.description : d.text;
      exceptions.push(String(desc).split("\n").slice(0, 4).join("\n      "));
    }
    if (m.method === "Runtime.consoleAPICalled") {
      const t = m.params.type;
      if (t !== "error" && t !== "warning" && t !== "assert") return;
      const txt = (m.params.args || []).map((a) => a.value !== undefined ? a.value : (a.description || a.type)).join(" ");
      consoleMsgs.push("[" + t + "] " + txt);
    }
  };
  function send(method, params) {
    const id = ++msgId;
    return new Promise((res, rej) => {
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async function ev(expr) {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) return "<异常> " + (r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text);
    return r.result.value;
  }

  await send("Runtime.enable");
  await send("Log.enable");

  // 等页面跑完初始化（拉清单 → 画图表 → 路由）
  await sleep(9000);

  OUT.push("== 页面地址 ==");
  OUT.push("  " + TARGET);
  OUT.push("");
  OUT.push("== 未捕获异常（Runtime.exceptionThrown）: " + exceptions.length + " 条 ==");
  exceptions.forEach((e, i) => OUT.push("  " + (i + 1) + ") " + e));
  OUT.push("");
  OUT.push("== console.error / warning: " + consoleMsgs.length + " 条 ==");
  consoleMsgs.forEach((e, i) => OUT.push("  " + (i + 1) + ") " + e.slice(0, 220)));
  OUT.push("");
  OUT.push("== 探针 ==");
  OUT.push("  typeof window.__t      = " + await ev("typeof window.__t"));
  OUT.push("  typeof window.$        = " + await ev("typeof window.$"));
  OUT.push("  typeof TF_READY       = " + await ev("typeof TF_READY"));
  OUT.push("  location.href         = " + await ev("location.href"));
  OUT.push("  .mcard 数量           = " + await ev("document.querySelectorAll('.mcard').length"));
  OUT.push("  含 flowBar           = " + await ev("!!document.querySelector('#flowBar')"));
  OUT.push("  含 wallFilter        = " + await ev("!!document.querySelector('#wallFilter')"));
  OUT.push("  #bootErr 是否可见     = " + await ev("(() => { const n = document.getElementById('bootErr'); return n ? (n.hidden ? 'hidden' : 'VISIBLE: ' + n.textContent.slice(0,120)) : '不存在'; })()"));
  OUT.push("  script 标签数         = " + await ev("document.querySelectorAll('script').length"));
  // 「源码残留」探针必须把**外链**脚本也抓下来扫。
  // 改造前 `script.textContent` 就能读到源码（单文件版，JS 全内联在 HTML 里）；
  // 改成 Vite 构建后入口只剩 <script type="module" src="/assets/index-*.js">，
  // textContent 恒为空串 —— 探针会【假绿】：显示"没有测试残留"，其实一个字节都没扫过。
  // 所以这里用 fetch 把外链源码真取回来，再和内联部分拼起来一起扫。
  OUT.push("  模块脚本源码含 __t    = " + await ev(`(async () => {
    const tags = [...document.querySelectorAll('script')];
    let all = tags.map(s => s.textContent || '').join('');
    for (const s of tags) {
      if (!s.src) continue;
      try { all += await (await fetch(s.src)).text(); }
      catch (e) { all += '<<取不到外链: ' + s.src + '>>'; }
    }
    return all.includes('__t') + '（内联 ' + tags.filter(s=>!s.src).length +
      ' 个 + 外链 ' + tags.filter(s=>s.src).length + ' 个，实扫 ' + all.length + ' 字符）';
  })()`));

  // ---------------- 调试出口 / 「$ is not defined」回归 ----------------
  // 背景：用户报「报错就在 index.html 的 drawGauge 里」。drawGauge（2517 起）内确实用了 $
  //   （2582-2586：if ($("gPeak")) $("gPeak").textContent = ... ），而 $ 是模块私有的 const（1495 行）。
  // 结论：页面自身 0 异常 —— drawGauge 在模块内跑，$ 可见，从不报错；
  //   报错只发生在「把同一段代码拿到模块外（Console / evaluate / DevTools Snippet）执行」时，
  //   DevTools 会把这种脚本标成「评估 (行号)」，看着像页面自己报的错。
  // 处理：在模块末尾开了调试出口（window.$ / window.__slm）。下面几项用于回归确认它没被改坏。
  OUT.push("");
  OUT.push("== 调试出口 / 「$ is not defined」回归 ==");
  OUT.push("  A) 主世界 typeof $                     = " + await ev("typeof $") + "   ← 期望 function");
  OUT.push("  B) __slm.model 类型（getter 是否实时）  = " + await ev("(()=>{ try { return typeof (window.__slm && window.__slm.model); } catch(e){ return 'THROWS ' + e.message; } })()"));
  OUT.push("  C) typeof __slm.drawGauge              = " + await ev("typeof (window.__slm && window.__slm.drawGauge)"));
  OUT.push("  D) 主世界能否拿到 #gPeak               = " + await ev("(()=>{ const n=document.getElementById('gPeak'); return n ? 'OK，元素存在，当前值=' + JSON.stringify(n.textContent) : '元素不存在'; })()"));
  OUT.push("  E) 复刻 drawGauge:2582 一行（带 try）   = " + await ev("(()=>{ try { if ($('gPeak')) $('gPeak').textContent='X'; return '没报错'; } catch(e){ return 'THROWS → ' + e.name + ': ' + e.message; } })()"));
  OUT.push("  F) 同上、不加 try（看 Chrome 给的原始栈）:");
  {
    const rRaw = await send("Runtime.evaluate", { expression: "if ($('gPeak')) $('gPeak').textContent = 'X';", returnByValue: true });
    const ed = rRaw.exceptionDetails;
    OUT.push("     " + (ed
      ? String((ed.exception && ed.exception.description) || ed.text).split("\n").slice(0, 4).join("\n     ")
      : "没报错（结果=" + JSON.stringify(rRaw.result && rRaw.result.value) + "）"));
  }
  OUT.push("  G) 模块内直接调 drawGauge()             = " + await ev("(()=>{ try { window.__slm.drawGauge(); return '重绘完成，无异常'; } catch(e){ return 'THROWS → ' + (e && e.message); } })()"));

  // ---------------- 进工作台：首页永远测不到的那半段 ----------------
  // 教训（本轮踩的）：6 个 draw* 函数开头都有 `if (!el || !el.clientWidth) return;`。
  // 首页时 gauge / ctxRing / radar … 全在**隐藏的 screen 里，宽度为 0**，
  // 于是它们统统在守卫处提前 return —— **函数体后半段一行都没跑过**。
  // 那个 `drawGauge` 里的 `T is not defined` 就是这么漏掉的：报错行在 2586，
  // 而首页永远走不到 2586。只有点进模型工作台、canvas 真的可见，才暴露出来。
  // 所以这里补一步：点第一张卡进工作台，再收一轮异常。
  OUT.push("");
  OUT.push("== 进工作台后（首页测不到的那半段） ==");
  const excBefore = exceptions.length;
  const consBefore = consoleMsgs.length;
  OUT.push("  点击前 .mcard 数量                   = " + await ev("document.querySelectorAll('.mcard').length"));
  OUT.push("  点击 .mcard[0]                       = " + await ev("(()=>{ const c=document.querySelector('.mcard'); if(!c) return '没有卡片'; c.click(); return '已点击'; })()"));
  await sleep(3500);
  OUT.push("  点后 #gauge.clientWidth              = " + await ev("(()=>{ const g=document.getElementById('gauge'); return g ? g.clientWidth : '#gauge 不存在'; })()"));
  OUT.push("  点后 #screenWork                     = " + await ev("(()=>{ const n=document.getElementById('screenWork'); return n ? (n.hidden ? 'hidden' : '可见') : '#screenWork 不存在'; })()"));
  OUT.push("  点后 #gTag 的 color                  = " + await ev("(()=>{ const n=document.getElementById('gTag'); return n ? JSON.stringify(n.style.color) : '#gTag 不存在'; })()"));
  OUT.push("  点后新增未捕获异常                   = " + (exceptions.length - excBefore) + " 条");
  for (let i = excBefore; i < exceptions.length; i++) OUT.push("      → " + exceptions[i]);
  OUT.push("  点后新增 console.error/warning       = " + (consoleMsgs.length - consBefore) + " 条");
  for (let i = consBefore; i < consoleMsgs.length; i++) OUT.push("      → " + consoleMsgs[i].slice(0, 220));
  OUT.push("  #bootErr 状态                        = " + await ev("(()=>{ const n=document.getElementById('bootErr'); return n ? (n.hidden ? 'hidden' : 'VISIBLE: ' + n.textContent.slice(0,300)) : '不存在'; })()"));

  // 决定性实验：此时 gauge 已可见（clientWidth > 0），守卫必然放行，
  // 手调一次 drawGauge() 且**不带 try** —— 这样异常既会被 Runtime.exceptionThrown 收到，
  // 也能拿到 Chrome 给的原始栈，看清到底是哪一行、哪个标识符没定义。
  // （首页那次 G 项是无效的：clientWidth=0，函数在守卫处就 return 了，压根没走到后半段。）
  {
    const r2 = await send("Runtime.evaluate", { expression: "window.__slm.drawGauge(); 'ok'", returnByValue: true });
    const ed2 = r2.exceptionDetails;
    OUT.push("  点后手调 drawGauge()（不带 try）      = " + (ed2
      ? "\n      " + String((ed2.exception && ed2.exception.description) || ed2.text).split("\n").slice(0, 5).join("\n      ")
      : "没报错 → " + JSON.stringify(r2.result && r2.result.value)));
  }
  // 谁在定义 T？主世界若有 T，说明它是全局的；没有，则 drawGauge 里的 T.err 必然解析失败。
  OUT.push("  主世界 typeof T                      = " + await ev("typeof T"));
  OUT.push("  主世界 typeof window.T               = " + await ev("typeof window.T"));
  OUT.push("  #gTag 的 textContent                 = " + await ev("(()=>{ const n=document.getElementById('gTag'); return n ? JSON.stringify(n.textContent) : '#gTag 不存在'; })()"));

  // ★ 真正的根因：`running ? T.err : ""` 是**三元表达式**，`T.err` 只在 running 为真时才被求值！
  // 页面空闲时 running=false → 走 "" 分支 → 即便 T 根本不存在也**不会报错**。
  // 这就是为什么之前所有探针全绿、而用户"一点开始（推理）"就报错 —— 探针从来没让 running 变真过。
  // 下面两个探针用等价表达式把这条语义钉死（T 在本作用域里同样是未定义的）：
  OUT.push("  三元惰性：false ? T.err : \"\"         = " + await ev("(()=>{ try { return '没报错，值=' + JSON.stringify(false ? T.err : ''); } catch(e){ return '报错 → ' + e.name + ': ' + e.message; } })()"));
  OUT.push("  三元求值：true  ? T.err : \"\"         = " + await ev("(()=>{ try { return '没报错，值=' + JSON.stringify(true ? T.err : ''); } catch(e){ return '报错 → ' + e.name + ': ' + e.message; } })()"));
  // 修复后的写法等价复刻：cErr 由 drawGauge 自己从 --err 取色，running 为真时也能正常出值。
  OUT.push("  修复后：true ? cErr : \"\"（等价复刻）  = " + await ev("(()=>{ try { const css=getComputedStyle(document.documentElement); const cErr=css.getPropertyValue('--err').trim() || '#f87171'; return '没报错，值=' + JSON.stringify(true ? cErr : ''); } catch(e){ return '报错 → ' + e.name + ': ' + e.message; } })()"));

  // ---------------- 兜底面板 #bootErr 自测：它到底能不能显示出来 ----------------
  // 只看 `hidden` 属性是**不够的**：`.status` 的默认 display 是 none，必须同时带
  // `.status.show` 才真的可见（页面就踩过这个 CSS 层叠坑）。所以这里用 offsetHeight 验证。
  OUT.push("");
  OUT.push("== 兜底面板 #bootErr 自测 ==");
  OUT.push("  对照：不含 .show 的 .status 高度     = " + await ev("(()=>{ const d=document.createElement('div'); d.className='status err'; d.textContent='x'; document.body.appendChild(d); const h=d.offsetHeight; d.remove(); return h + 'px（0 = 光去掉 hidden 也看不见）'; })()"));
  OUT.push("  自测前 hidden / class / 高度         = " + await ev("(()=>{ const n=document.getElementById('bootErr'); return n ? n.hidden + ' / ' + JSON.stringify(n.className) + ' / ' + n.offsetHeight + 'px' : '不存在'; })()"));
  // 故意制造一次未捕获异常（放进 setTimeout，走真正的 window.onerror 通道）
  OUT.push("  投放一次故意的未捕获异常              = " + await ev("(()=>{ setTimeout(() => { throw new Error('console-check 自测：一次故意的未捕获异常'); }, 0); return '已投放'; })()"));
  await sleep(1500);
  OUT.push("  自测后 hidden / class / 高度         = " + await ev("(()=>{ const n=document.getElementById('bootErr'); return n ? n.hidden + ' / ' + JSON.stringify(n.className) + ' / ' + n.offsetHeight + 'px' : '不存在'; })()"));
  OUT.push("  自测后文案                           = " + await ev("(()=>{ const n=document.getElementById('bootErr'); return n ? JSON.stringify(String(n.textContent).slice(0,140)) : '不存在'; })()"));
  OUT.push("  （上面这条异常是脚本故意抛的，不是页面 bug）");
} catch (e) {
  OUT.push("!! 诊断脚本异常: " + (e && e.stack ? e.stack : e));
} finally {
  try { if (chrome) chrome.kill(); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
}

fs.writeFileSync(path.join(DIR, "console-check.out"), OUT.join("\n") + "\n");
console.log("console-check done");
