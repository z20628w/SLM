// @ts-nocheck
/* 对话渲染（多轮上下文）+ 流式打字机的 DOM 落盘
   （来源：browser/index.html 2418-2705，原样搬运）

   与单文件版的差异：
   - 原文件在模块顶层直接 `const streamEl = $("stream")`，Vite 模式下 import 发生在
     mount 之前，$("stream") 会返回 null，所以这两个引用改为「let + assignChatRefs()」，
     由 boot() 在 createApp().mount 之后统一赋值。
   - 被其它模块（run.ts / infer.ts / window.__slm）写入或读取的变量，改为「export let + 少量 setter」，
     其余模块通过 import 拿活绑定；跨模块的赋值一律走 setter，避免破坏 ES 模块绑定。 */
import { $, el, setStatus } from "./dom";

export let streamEl = null;   // 由 assignChatRefs() 在挂载后填
export let chatEl = null;     // 同上

export let textOut = null, thinkBox = null, thinkHead = null, thinkBody = null,
    thinkLabelEl = null, thinkCharsEl = null, toolBox = null, toolCallsEl = null,
    truncNoteEl = null;   // 「被 max_new_tokens 掐断」标记（见 renderTruncNote）

export let chat = [];          // [{role, text, images?, thumbs?, think?, toolsRaw?, model?}]
export let liveBubble = null;  // 正在流式输出的模型气泡

let buf = { text: "", think: "", tool: "" };
let thinkCharCount = 0;
let textCharCount = 0;   // 与 thinkCharCount 同理，供 updateStreamNote 统计"共 N 字"

// 工具调用解析用的临时缓冲（renderToolCalls 会直写它俩，所以归属本模块）
let toolRaw = "";
let parsedCalls = [];
export let rawToolBuffer = "";   // 流式状态机往里 append；renderToolCalls 读它
let toolDirty = false;

// ============================ 对外赋值入口（供 run.ts / infer.ts 调用） ============================
export function assignChatRefs() { streamEl = $("stream"); chatEl = $("chat"); }
export function setLiveBubble(v) { liveBubble = v; }
export function clearChat() { chat = []; }
export function resetCharCounts() { thinkCharCount = 0; textCharCount = 0; }
export function clearTurnRefs() {
  textOut = null; thinkBox = null; thinkHead = null; thinkBody = null;
  thinkLabelEl = null; thinkCharsEl = null; toolBox = null; toolCallsEl = null;
  truncNoteEl = null;   // 同批清掉：清空对话后旧气泡已不在 DOM 里，留着引用会往空气里写
}
export function appendToolBuffer(s) { rawToolBuffer += s; }
export function resetToolBuffer() { rawToolBuffer = ""; }
export function resetParsedCalls() { parsedCalls = []; toolRaw = ""; }

export function chatMeta() {
  const turns = chat.filter((t) => t.role === "user").length;
  const chars = chat.reduce((n, t) => n + (t.text || "").length, 0);
  $("chatMeta").textContent = "多轮上下文 · " + turns + " 轮 · " + chars + " 字";
}

export function renderChat() {
  chatEl.innerHTML = "";
  if (!chat.length) {
    chatEl.appendChild(el("div", "chat-empty",
      "还没有对话。先选模型 → 加载 → 在左侧输入问题，回车或点「开始推理」。\n" +
      "之后的每次提问都会自动带上完整历史（含每轮各自的图片）。"));
    chatMeta();
    return;
  }
  for (const t of chat) buildTurnEl(t, false);
  chatMeta();
  streamEl.scrollTop = streamEl.scrollHeight;
  updateStreamNote();
}

// live=true 时，把流式解析器要写入的元素挂到模块级变量上
export function buildTurnEl(t, live) {
  // 首个回合到来时，把"还没有对话"的占位提示撤掉
  const ph = chatEl.querySelector(".chat-empty");
  if (ph) ph.remove();

  const wrap = el("div", "turn " + (t.role === "user" ? "user" : "ai"));
  wrap.appendChild(el("div", "role",
    t.role === "user" ? "你" : ("模型" + (t.model ? " · " + t.model : ""))));

  const bubble = el("div", "bubble " + (t.role === "user" ? "user" : "ai"));

  if (t.role === "user") {
    if (t.text) bubble.appendChild(document.createTextNode(t.text));
    if (t.thumbs && t.thumbs.length) {
      const row = el("div", "thumb-row");
      for (const u of t.thumbs) {
        const img = document.createElement("img");
        img.src = u; img.alt = "附图";
        row.appendChild(img);
      }
      bubble.appendChild(row);
    }
    wrap.appendChild(bubble);
    chatEl.appendChild(wrap);
    return wrap;
  }

  // ---- 模型轮：思考块 / 工具块 / 正文 ----
  const tb = el("div", "think-box"); tb.hidden = true;
  const th = el("div", "think-head");
  th.appendChild(el("span", "spin"));
  const lbl = el("span", null, "思考中");
  th.appendChild(lbl);
  const chars = el("span", "dim", "");
  th.appendChild(chars);
  const tbody = el("div", "think-body");
  tb.appendChild(th); tb.appendChild(tbody);
  th.onclick = () => { tb.classList.toggle("collapsed"); updateStreamNote(); };

  const toolB = el("div", "tool-box"); toolB.hidden = true;
  toolB.appendChild(el("div", "th", "工具调用"));
  const calls = el("div");
  toolB.appendChild(calls);

  const out = el("div", "text-out");
  const tnote = el("div", "trunc-note"); tnote.hidden = true;
  bubble.appendChild(tb); bubble.appendChild(toolB); bubble.appendChild(tnote); bubble.appendChild(out);
  wrap.appendChild(bubble);
  chatEl.appendChild(wrap);

  if (live) {
    thinkBox = tb; thinkHead = th; thinkLabelEl = lbl; thinkCharsEl = chars;
    thinkBody = tbody; toolBox = toolB; toolCallsEl = calls; textOut = out;
    truncNoteEl = tnote;
    bubble.classList.add("streaming");
    liveBubble = bubble;
  } else {
    if (t.think) {
      tb.hidden = false; tb.classList.add("collapsed");
      th.classList.add("done"); lbl.textContent = "思考过程";
      chars.textContent = t.think.length + " 字";
      tbody.textContent = t.think;
    }
    if (t.toolsRaw) {
      toolB.hidden = false;
      const kCalls = toolCallsEl, kRaw = rawToolBuffer;
      toolCallsEl = calls; rawToolBuffer = t.toolsRaw;
      renderToolCalls();
      toolCallsEl = kCalls; rawToolBuffer = kRaw;
    }
    // 重渲染历史时也要把截断标记带回来 —— 否则刷新/换模型后，
    // 那条"停在半句"的输出又会变成一段看不出原因的残缺文本。
    if (t.truncated) { tnote.hidden = false; renderTruncNote(tnote, t.truncated); }
    out.textContent = t.text || "";
  }
  return wrap;
}

// 「被 max_new_tokens 掐断」标记的内容与一键修正。
// info: { kind: "think" | "text", max, model, thinkChars }
//
// ⚠ 重跑必须先回填提问：一轮跑完时 `$("prompt").value = ""` 会把输入框清空，
//   不回填就直接点「开始推理」，得到的是「请输入问题」—— 按钮看起来点了没用。
//   （这条是验收脚本 A3 抓出来的，不是想出来的。）
export function lastUserPrompt() {
  for (let i = chat.length - 1; i >= 0; i--) {
    if (chat[i].role === "user" && chat[i].text) return chat[i].text;
  }
  return "";
}

export function renderTruncNote(node, info) {
  node.innerHTML = "";
  const isThink = info.kind === "think";
  node.appendChild(el("b", null, isThink
    ? "⏹ 被「最大新 token」掐断了 —— " + info.max + " token 全花在思考链上，正文一个字都没轮到。"
    : "⏹ 被「最大新 token」掐断了 —— " + info.max + " token 用完，正文在中间断掉。"));

  const why = el("div", "why");
  why.textContent = isThink
    ? "这不是卡住，也不是页面没渲染完：生成已经正常结束，只是预算被思考链吃光了。"
      + (info.model ? info.model + " 这类小模型一开「思考模式」就会长时间在想，" : "")
      + (info.thinkChars ? "实测这一轮思考了 " + info.thinkChars + " 字还没收尾。" : "")
      + "第一条最稳（顺手把预算也抬到 1024）；第二条只是把预算调大，对小模型不一定够 —— 实测 1024 也只是让思考链想得更长。"
    : "这不是卡住：生成已经正常结束，只是预算不够。把「最大新 token」调大一点即可。";
  node.appendChild(why);

  const rerun = (msg) => {
    node.hidden = true;
    const p = $("prompt");
    if (p && !p.value.trim()) p.value = lastUserPrompt();
    setStatus($("runStatus"), "info", msg);
    if ($("btnRun")) $("btnRun").click();
  };

  const row = el("div", "btnrow");
  if (isThink) {
    const b1 = el("button", "solid", "关掉「思考模式」重跑");
    b1.onclick = () => {
      const c = $("thinking");
      if (c) { c.checked = false; c.dispatchEvent(new Event("change")); }
      // 顺手把预算抬到至少 1024：关掉思考只是不做"想"，256 token 对一段中文回答本来就偏紧，
      // 不抬的话刚躲开思考链又会立刻撞上预算，用户会觉得"点了没用"。
      const s = $("maxTokens");
      if (s && parseInt(s.value, 10) < 1024) {
        s.value = "1024";
        s.dispatchEvent(new Event("input", { bubbles: true }));
      }
      rerun("已关掉「思考模式」并把预算抬到至少 1024，正在用同一句话重跑 …");
    };
    row.appendChild(b1);
  }
  const suggest = Math.min(2048, Math.max(1024, info.max * 4));
  const b2 = el("button", isThink ? null : "solid", (isThink ? "只把预算抬到 " : "把预算抬到 ") + suggest + " 重跑");
  b2.onclick = () => {
    const s = $("maxTokens");
    if (s) { s.value = String(suggest); s.dispatchEvent(new Event("input", { bubbles: true })); }
    rerun("已把「最大新 token」设为 " + suggest + "，正在重跑 …");
  };
  row.appendChild(b2);
  node.appendChild(row);
}

// ---------- 对话区高度控制 ----------
// 大屏下面板高度是固定的，长对话一定会在面板内部产生滚动。
// 这里给一句明确的"还有内容在下面"提示 + 一个「满屏」按钮，避免被误判成"没生成完"。
export function updateStreamNote() {
  const s = streamEl, n = $("streamNote");
  if (!s || !n) return;
  const card = $("outputCard");
  const expanded = !!(card && card.classList.contains("expanded"));
  const over = s.scrollHeight > s.clientHeight + 4;
  const atBottom = s.scrollTop + s.clientHeight >= s.scrollHeight - 4;
  s.classList.toggle("at-bottom", atBottom);   // 贴底时取消底部渐隐
  if (over && !expanded) {
    // 字数必须把思考正文算进来：只统计 t.text 的话，纯思考轮会显示"共 0 字"，自相矛盾。
    // 正在流式的那一轮还没落库（chat 里 text/think 仍是空串），所以补上实时计数器。
    const chars = chat.reduce((m, t) => m + (t.text || "").length + (t.think || "").length, 0)
      + thinkCharCount + textCharCount;
    n.className = "stream-note show";
    n.textContent = "内容超出可视区（共 " + chars + " 字，当前显示到约 " +
      Math.round(s.clientHeight / s.scrollHeight * 100) + "%）—— 面板内可滚动，或点「满屏」通读全文。";
  } else {
    n.className = "stream-note";
    n.textContent = "";
  }
}

// 立即把缓冲区写进 DOM（并取消挂起的那一帧）。
// 推理结束后必须同步刷一次：否则 rAF 还没跑，读到的 textOut 会少掉最后 14 个字符
// （解析器 HOLD 缓冲还压着尾巴），存进历史就永久缺一截。
function flushNow() {
  if (scheduleFlush._q) { cancelAnimationFrame(scheduleFlush._q); scheduleFlush._q = null; }
  // 必须在改 DOM 之前量"用户此刻是否贴底"——改完 scrollHeight 就变了，量不准。
  // 旧版无条件 streamEl.scrollTop = scrollHeight，用户往上翻去看完整思考时会被每一帧拽回底部，
  // 体验上就是"内容看不全"。现在只有本来就贴底才自动跟随，翻上去看就不再打扰。
  const stick = streamEl.scrollTop + streamEl.clientHeight >= streamEl.scrollHeight - 24;
  if (buf.think && thinkBody) { thinkBody.textContent += buf.think; thinkCharCount += buf.think.length; }
  buf.think = "";
  if (buf.text && textOut) { textOut.textContent += buf.text; textCharCount += buf.text.length; }
  buf.text = "";
  if (toolDirty && toolCallsEl) { toolDirty = false; renderToolCalls(); }
  buf.tool = "";
  if (thinkCharsEl) thinkCharsEl.textContent = thinkCharCount ? thinkCharCount + " 字" : "";
  if (stick) streamEl.scrollTop = streamEl.scrollHeight;
}
function scheduleFlush() {
  if (scheduleFlush._q) return;
  scheduleFlush._q = requestAnimationFrame(() => {
    scheduleFlush._q = null;
    flushNow();
    // 提示要读 scrollHeight（会触发回流），按帧节流到每 8 帧一次即可
    if (++streamNoteTick % 8 === 0) updateStreamNote();
  });
}
export function pushText(s) { if (!s) return; buf.text += s; scheduleFlush(); }
export function pushThink(s) { if (!s) return; buf.think += s; scheduleFlush(); }
// 工具区内容走 rawToolBuffer，必须用独立脏标记驱动重绘（空串不会让 buf.tool 变真）
export function pushTool(s) { if (s) buf.tool += s; toolDirty = true; scheduleFlush(); }

let streamNoteTick = 0;   // 倒计时引用（见 scheduleFlush 内的节流）

// 工具调用解析：<tool_call><function=名><parameter=k>值</parameter></function></tool_call>
export function renderToolCalls() {
  toolRaw = rawToolBuffer;
  const calls = [];
  const re = /<function=([^>\s]+)>([\s\S]*?)(?=<\/function>|$)/g;
  let m;
  while ((m = re.exec(toolRaw)) !== null) {
    const name = m[1];
    const body = m[2];
    const args = {};
    const reArg = /<parameter=([^>\s]+)>\s*([\s\S]*?)\s*(?=<\/parameter>|$)/g;
    let a;
    while ((a = reArg.exec(body)) !== null) args[a[1]] = a[2].trim();
    calls.push({ name, args });
  }
  parsedCalls = calls;
  toolCallsEl.innerHTML = "";
  if (!calls.length) {
    toolCallsEl.appendChild(el("div", "tool-raw", toolRaw.trim()));
    return;
  }
  for (const c of calls) {
    const card = el("div", "tool-call-card");
    card.appendChild(el("div", "tool-fn", c.name + "()"));
    const argBox = el("div", "tool-args");
    const keys = Object.keys(c.args);
    if (!keys.length) argBox.appendChild(el("span", "k", "（无参数）"));
    else for (const k of keys) {
      const line = el("div");
      line.appendChild(el("span", "k", k + " = "));
      line.appendChild(el("span", null, c.args[k]));
      argBox.appendChild(line);
    }
    card.appendChild(argBox);
    toolCallsEl.appendChild(card);
  }
}

// 集中导出：run.ts 需要这两个 ——
//   flushNow     收尾时强制刷一次流式缓冲（不等下一帧），否则最后一小段会滞留
//   parsedCalls  工具调用的解析结果，run.ts 用它做截断标记的判断
export { flushNow, parsedCalls };
