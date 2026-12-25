// @ts-nocheck
/* 选中模型 + hash 路由（来源：browser/index.html 4978-5046，原样搬运）
   装配意义上的「选中」与「换个模型就卸权重」都在这里收口。
   原文件对 selected / model / processor / tokenizer / currentArch / isVLM 的赋值，
   模块化后改走 state.ts 的 setter（setSelected / setModel / setProcessor /
   setTokenizer / setCurrentArch / setIsVLM）。 */
import { $, setState, setStatus } from "./dom";
import { MODELS, applyModel, refreshSysInfo } from "./models";
import { applyWorkbench } from "./workbench";
import { stopCamera } from "./caption";
import { releaseMatting } from "./matting";
import { buildIndexWall } from "./wall";
import {
  drawChart, drawGauge, drawCtxRing, drawRadar, drawPipe, drawJitter, drawTreemap,
} from "./charts";
import {
  selected, model, setSelected, setModel, setProcessor, setTokenizer,
  setCurrentArch, setIsVLM,
} from "./state";

// ---- 选中模型（下拉 / 索引墙 / 路由三条路都汇到这里）----
export function selectModel(m, { syncHash = false } = {}) {
  if (!m) return;
  setSelected(m);
  const box = $("modelSelect");
  if (box && !box.disabled) box.value = m.id;
  applyModel(m);        // 能力条 / 档位 / 侧重 / 媒体可用性
  applyWorkbench(m);    // 面板装配（必须在 applyModel 之后，renderFocus 会动 hidden）
  refreshSysInfo();
  if (syncHash && location.hash !== "#/m/" + m.id) location.hash = "#/m/" + encodeURIComponent(m.id);
}

// ---- hash 路由 ----
export function routeModelId() {
  const mm = (location.hash || "").match(/^#\/m\/(.+)$/);
  return mm ? decodeURIComponent(mm[1]) : null;
}
export function showScreen(which) {
  const idx = $("screenIndex"), wrk = $("screenWork");
  if (!idx || !wrk) return;
  idx.hidden = which !== "index";
  wrk.hidden = which !== "work";
  const h = $("btnHome");
  if (h) h.disabled = which === "index";
  // 大屏是整页不滚的，换屏后必须让各列重新量一次尺寸，否则画布会按旧高度画
  requestAnimationFrame(() => {
    drawChart(); drawGauge(); drawCtxRing(); drawRadar(); drawPipe(); drawJitter(); drawTreemap();
  });
}

export function navToModel(id) { location.hash = "#/m/" + encodeURIComponent(id); }
export function navHome() { location.hash = "#/"; }

export async function route() {
  // 清单没读到（服务没起 / 8787 被占）：别把报错屏藏起来，停在能看见错误的那一屏
  if (!MODELS.length) {
    showScreen("work");
    return;
  }
  const id = routeModelId();
  if (!id) {
    showScreen("index");
    buildIndexWall();
    return;
  }
  const m = MODELS.find((x) => x.id === id);
  if (!m) {
    showScreen("index"); buildIndexWall();
    return;
  }
  if (!(m.enabled && m.exists)) {
    showScreen("index"); buildIndexWall();
    return;
  }
  showScreen("work");
  // 切到另一个模型时先把已载入的权重卸掉 —— 8GB 显存经不起两个模型同时驻留
  if (model && selected && selected.id !== m.id) {
    stopCamera("已切换模型，实时字幕采集已停止。");
    releaseMatting();
    try { if (model.dispose) await model.dispose(); } catch {}
    setModel(null); setProcessor(null); setTokenizer(null);
    setCurrentArch(null); setIsVLM(false);
    $("btnRun").disabled = true;
    $("btnUnload").disabled = true;
    setState("", "未加载模型");
    setStatus($("loadStatus"), "info", "已切换到 " + m.name + "，上一个模型的权重已卸载（显存已释放）。");
  } else if (!selected || selected.id !== m.id) {
    releaseMatting();
    setStatus($("loadStatus"), null, "");
  }
  selectModel(m);
}
