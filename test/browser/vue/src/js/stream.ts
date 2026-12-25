// @ts-nocheck
/* 流式解析状态机（来源：browser/index.html 2707-2830，原样搬运）
   SSE 文本框按 <think>/<tool_call> 标签切成 文本/思考/工具 三态，分别送往 chat.ts 的打字机。

   与单文件版的差异：原文件里 rawToolBuffer/parsedCalls/toolRaw 在「流式解析缓冲区」一段声明，
   但它们被 chat.ts 的 renderToolCalls 直写，所以归属 chat.ts；本模块只通过
   appendToolBuffer / resetToolBuffer / resetParsedCalls 三个 setter 触碰它们，
   避免破坏 ES 模块绑定。 */
import {
  thinkBox, thinkHead, thinkLabelEl, toolBox,
  pushText, pushThink, pushTool, renderToolCalls,
  appendToolBuffer, resetToolBuffer, resetParsedCalls,
} from "./chat";

// 流式解析缓冲区（rawToolBuffer 已迁至 chat.ts）

const TAG = {
  thinkOpen:  /<think>/i,
  thinkClose: /<\/think>/i,
  toolOpen:   /<tool_call>/i,
  toolClose:  /<\/tool_call>/i,
};
const HOLD = 14;   // 预留可能被切断的标签长度

let pState = "text";     // text | think | tool
let pBuffer = "";
let thinkStarted = false;

export function resetParser(initialInThink) {
  pState = initialInThink ? "think" : "text";
  pBuffer = "";
  thinkStarted = initialInThink;
  resetToolBuffer();
  resetParsedCalls();
  if (initialInThink) {
    if (thinkBox) {
      thinkBox.hidden = false;
      thinkBox.classList.remove("collapsed");
      thinkHead.classList.remove("done");
    }
    if (thinkLabelEl) thinkLabelEl.textContent = "思考中";
  }
}
function openThink() {
  if (!thinkBox) return;
  thinkBox.hidden = false;
  thinkBox.classList.remove("collapsed");
  thinkHead.classList.remove("done");
  if (thinkLabelEl) thinkLabelEl.textContent = "思考中";
}
function closeThink() {
  if (thinkHead) thinkHead.classList.add("done");
  if (thinkLabelEl) thinkLabelEl.textContent = "思考过程";
}
function openTool() {
  if (toolBox) toolBox.hidden = false;
  resetToolBuffer();
}
function closeTool() {
  renderToolCalls();
}

function findTag(s, re) {
  const m = re.exec(s);
  return m ? { index: m.index, len: m[0].length } : null;
}

export function feed(piece) {
  if (!piece) return;
  pBuffer += piece;
  let guard = 0;
  while (guard++ < 400) {
    if (pState === "think") {
      const c = findTag(pBuffer, TAG.thinkClose);
      if (c) {
        closeThink();
        flushThink(pBuffer.slice(0, c.index));
        pBuffer = pBuffer.slice(c.index + c.len);
        pState = "text";
        if (thinkBox) thinkBox.classList.add("collapsed");
        continue;
      }
      const keep = Math.max(0, pBuffer.length - HOLD);
      if (keep > 0) { flushThink(pBuffer.slice(0, keep)); pBuffer = pBuffer.slice(keep); }
      break;
    }
    if (pState === "tool") {
      const c = findTag(pBuffer, TAG.toolClose);
      if (c) {
        appendToolBuffer(pBuffer.slice(0, c.index));
        pBuffer = pBuffer.slice(c.index + c.len);
        pState = "text";
        closeTool();
        continue;
      }
      const keep = Math.max(0, pBuffer.length - HOLD);
      if (keep > 0) { appendToolBuffer(pBuffer.slice(0, keep)); pBuffer = pBuffer.slice(keep); pushTool(""); }
      break;
    }
    // text
    const o1 = findTag(pBuffer, TAG.thinkOpen);
    const o2 = findTag(pBuffer, TAG.toolOpen);
    let hit = null, next = null;
    if (o1 && (!o2 || o1.index <= o2.index)) { hit = o1; next = "think"; }
    else if (o2) { hit = o2; next = "tool"; }
    if (hit) {
      flushText(pBuffer.slice(0, hit.index));
      pBuffer = pBuffer.slice(hit.index + hit.len);
      pState = next;
      if (next === "think") { thinkStarted = true; openThink(); } else openTool();
      continue;
    }
    const keep = Math.max(0, pBuffer.length - HOLD);
    if (keep > 0) { flushText(pBuffer.slice(0, keep)); pBuffer = pBuffer.slice(keep); }
    break;
  }
}

// 去掉残留的特殊标记（<|im_end|> 之类），但保留我们认识的标签
function clean(s) {
  return s.replace(/<\|[^|<>]{0,40}\|>/g, "");
}
function flushText(s) { pushText(clean(s)); }
function flushThink(s) { pushThink(clean(s)); }

// 供 run.ts 的截断判定读当前解析态（pState 是模块内 let，不直接导出）
export function getParserState() { return pState; }

export function endParser() {
  // 收尾：把缓冲区剩余内容按当前状态吐出去
  if (pBuffer) {
    if (pState === "think") flushThink(pBuffer);
    else if (pState === "tool") { appendToolBuffer(pBuffer); renderToolCalls(); }
    else flushText(pBuffer);
    pBuffer = "";
  }
  if (pState === "think") closeThink();
}
