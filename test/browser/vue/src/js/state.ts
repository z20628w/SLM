// @ts-nocheck
/* 跨模块共享的可变状态（来源：browser/index.html 1632-1679 的状态区）

   拆分规则：只有「被两个以上模块写入」的变量才放这里，配 setter；
   只被一个模块写的状态留在那个模块里（chat.ts / charts.ts / params.ts …）。
   这样绝大多数读取方 import 即用（ES 模块活绑定），写入方走 setter，边界清晰。 */

export let selected = null;
export let processor = null;      // VLM 用
export let tokenizer = null;      // 纯文本用
export let model = null;
export let currentArch = null;
export let isVLM = false;
export let loadedDtype = "q4f16";
export let running = false;
export let stopRequested = false;
// 上一轮是不是被 max_new_tokens 掐断的。给速度表的 gTag 用：
// 结束时要明确写 DONE 还是 CUT 截断 —— 一个静止的仪表配一个含糊的 "HOLD"，
// 用户只会理解成"卡住了"。判定逻辑在 run 结束时（见 hitCap/cutInThink）。
export let lastTruncated = false;
// 上一轮是不是被「复读回路自动掐断」掐停的（README 6.30）。
// 贪心解码（温度 0）下 0.8B 这类小模型极易掉进复读机回路 —— 同一小块字无限重复。
// 该回路不是卡死：token 一直在正常出，只是没有信息量。掐断判定见 detectLoop()。
export let lastLoop = null;        // null 或 { at: 掐断时的生成数, period: 重复块周期(token) }
export let lastGenOpts = null;     // 最近一次 generate 实际用的选项（__slm 暴露，验收脚本用它核对 repPen 已生效）
// 当前这一轮的 InterruptableStoppingCriteria。「停止」按钮和复读掐断都靠它真中断生成 ——
// 以前「停止」只是不把 token 喂给解析器，后台仍在烧 token（多轮长 prompt 下尤其浪费）。
export let activeInterrupter = null;
export let lastRun = null;
// 最近一次收到 token 的时刻：写者有 infer.ts（token 回调里）与 run.ts（看门狗初始化），
// 所以归共享状态，避免破坏 ES 模块绑定。
export let lastTokenAt = 0;

export const state = { think: true, tool: false };   // 流式解析状态机（历史遗留，保留原样）
export const runs = [];   // 运行记录列表（push/pop 原地改，跨模块共享）

// 取当前可用的分词器：VLM 用 processor 内置的，纯文本用独立的 tokenizer。
export function getTokenizer() { return processor ? processor.tokenizer : tokenizer; }
// 是否在跑 Liquid（LFM2-VL）家族：其 chat template 含 {% generation %} 且多图原生可用
export function isLiquid() { return currentArch === "lfm2_vl"; }

// 复读回路判定（token 空间，纯函数）：生成序列尾部若存在长度 p（1–24 token）的块
// 连续重复出现 ≥3 次（p=1 时要求 ≥6 次）即判定为回路，返回周期 p；否则返回 0。
// 用 token 而不是文本：文本上「代码优化，代码审查，」可能被切成不等的字块，对不齐；
// token 序列才是模型真正在重复的东西。p=1 收紧到 6 次，避免把「……」「！！！！」这类合法叠字误杀。
export function detectLoop(ids) {
  const n = ids.length;
  for (let p = 1; p <= 24; p++) {
    const reps = p === 1 ? 6 : 3;
    const need = p * reps;
    if (n < need) return 0;      // p 递增 need 递增，不够就是全都不够
    let ok = true;
    for (let r = 1; r < reps && ok; r++) {
      for (let i = 0; i < p; i++) {
        if (ids[n - need + i] !== ids[n - need + r * p + i]) { ok = false; break; }
      }
    }
    if (ok) return p;
  }
  return 0;
}

// ---------------- 写入 API（setter）----------------
export function setSelected(m) { selected = m; }
export function setProcessor(v) { processor = v; }
export function setTokenizer(v) { tokenizer = v; }
export function setModel(v) { model = v; }
export function setCurrentArch(v) { currentArch = v; }
export function setIsVLM(v) { isVLM = v; }
export function setLoadedDtype(v) { loadedDtype = v; }
// 卸权重 / 切模型时的五连清空（loader.btnUnload 与 route 各有一处，行为一致）
export function resetModelRefs() {
  model = null; processor = null; tokenizer = null; currentArch = null; isVLM = false;
}
export function setRunning(v) { running = v; }
export function setStopRequested(v) { stopRequested = v; }
export function setLastTruncated(v) { lastTruncated = v; }
export function setLastLoop(v) { lastLoop = v; }
export function setLastGenOpts(v) { lastGenOpts = v; }
export function setActiveInterrupter(v) { activeInterrupter = v; }
export function setLastRun(v) { lastRun = v; }
export function setLastTokenAt(v) { lastTokenAt = v; }
