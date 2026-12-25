// @ts-nocheck
/* 主题切换（来源：browser/index.html 1738-1757） */
import {
  drawChart, drawGauge, drawCtxRing, drawRadar, drawPipe, drawJitter, drawTreemap,
} from "./charts";

// redraw=false 用于页面初始化：那时绘图依赖（M / 量程状态）尚未求值，
// 早期 IIFE 里直接画会命中 TDZ（chart 与 gauge 两个都踩过）。
// （拆分后没有顶层 IIFE 了，但 redraw 语义保留：boot 的启动块统一负责首次绘制。）
export function applyTheme(t, redraw = true) {
  document.documentElement.setAttribute("data-theme", t);
  try { localStorage.setItem("slm-theme", t); } catch {}
  if (redraw) { drawChart(); drawGauge(); drawCtxRing(); drawRadar(); drawPipe(); drawJitter(); drawTreemap(); }
}

export function onBtnTheme() {
  const cur = document.documentElement.getAttribute("data-theme");
  applyTheme(cur === "dark" ? "light" : "dark");
}

export function initTheme() {
  let t = null;
  try { t = localStorage.getItem("slm-theme"); } catch {}
  // 默认深色：监控大屏要的就是这个科技感，浅色只作为用户主动切换的备选。
  // （原来跟系统的 prefers-color-scheme 走，系统一浅色整块大屏立刻"泄气"。）
  if (!t) t = "dark";
  applyTheme(t, false);   // 只定主题，不画图；首次绘制交给 boot 的启动块
}
