// @ts-nocheck
/* DOM 助手与格式化工具（来源：browser/index.html 1628-1630、1711-1736，原样搬运） */

export const $ = (id) => document.getElementById(id);

export const el = (tag, cls, txt) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt != null) n.textContent = txt;
  return n;
};

export const pad2 = (n) => String(n).padStart(2, "0");

export function fmtBytes(b) {
  if (b < 1024) return b + " B";
  if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
  if (b < 1073741824) return (b / 1048576).toFixed(1) + " MiB";
  return (b / 1073741824).toFixed(2) + " GiB";
}

export function fmtMs(ms) {
  if (ms == null || !isFinite(ms)) return "—";
  if (ms < 1000) return ms.toFixed(0) + "<small>ms</small>";
  return (ms / 1000).toFixed(2) + "<small>s</small>";
}

export function num(v, d = 1) { return (v == null || !isFinite(v)) ? "—" : v.toFixed(d); }

export function setStatus(node, cls, msg) {
  if (!node) return;
  if (!msg) { node.className = "status"; node.textContent = ""; return; }
  node.className = "status show " + cls;
  node.textContent = msg;
}

export function setState(kind, text) {
  $("stateDot").className = "dot " + kind;
  $("stateText").textContent = text;
}
