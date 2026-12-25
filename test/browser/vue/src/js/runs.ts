// @ts-nocheck
/* 运行记录（来源：browser/index.html 4238-4282，原样搬运）
   runs 列表在 state.ts 里（const，原地 unshift/pop），`pushRunRecord` / `renderRuns` 由 run.ts 调用，
   `clearRuns` 由 boot.ts 接线给「清空记录」按钮。 */
import { $, el } from "./dom";
import { runs, selected } from "./state";
import { M } from "./charts";

export function pushRunRecord(t0) {
  const rec = {
    model: selected ? selected.id : "?",
    gen: M.gen,
    prompt: M.prompt,
    ttft: M.ttft,
    tps: M.tps,
    total: M.total,
  };
  runs.unshift(rec);
  if (runs.length > 30) runs.pop();
  renderRuns();
}
export function renderRuns() {
  const box = $("runs");
  box.innerHTML = "";
  if (!runs.length) { box.appendChild(el("div", "empty", "还没有运行记录")); return; }
  const max = Math.max(...runs.map((r) => r.tps || 0), 1);
  for (const r of runs) {
    const row = el("div", "bar-row");

    const nm = el("div", "nm");
    const b = document.createElement("b");
    b.textContent = r.model;
    nm.appendChild(b);
    nm.appendChild(el("span", null, "  " + r.gen + " tok"));
    row.appendChild(nm);

    const wrap = el("div", "bar-wrap");
    const track = el("div", "bar-track");
    const fill = el("div", "bar-fill");
    fill.style.width = ((r.tps || 0) / max * 100) + "%";
    track.title = (r.tps ? r.tps.toFixed(1) : "0") + " tok/s（本批峰值 " + max.toFixed(1) + "）";
    track.appendChild(fill);
    wrap.appendChild(track);
    wrap.appendChild(el("span", "bar-num", r.tps ? r.tps.toFixed(1) + " t/s" : "—"));
    wrap.appendChild(el("span", "bar-sub",
      "TTFT " + (r.ttft == null ? "—" : r.ttft.toFixed(0) + "ms") + " · 总 " + (r.total / 1000).toFixed(2) + "s"));
    row.appendChild(wrap);
    box.appendChild(row);
  }
}
export function clearRuns() { runs.length = 0; renderRuns(); }
