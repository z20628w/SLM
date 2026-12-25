// @ts-nocheck
/* 运行按钮 / 看门狗 / 遥测停更哨兵 / 静默失败兜底 / 导出（来源：browser/index.html 3850-4237，原样搬运）

   与单文件版的差异：原文件把 `$("btnRun").onclick = ...` 等顶层 DOM 绑定直接铺在脚本顶层
   （单文件脚本在 body 末尾、DOM 已就绪）。Vite 模块在 mount 之前求值，顶层绑定会因
   `$("btnRun")` 为 null 而崩，所以这些 handler 改成「函数定义 + 导出」，由 boot.ts 在
   createApp().mount 之后统一接线。多写者状态（running / stopRequested / activeInterrupter
   / lastRun / lastTokenAt）改走 state.ts 的 setter。 */
import { $, setStatus, setState } from "./dom";
import {
  running, stopRequested, model, selected, currentArch, loadedDtype, isVLM,
  activeInterrupter, lastRun, lastTokenAt, lastLoop,
  setRunning, setStopRequested, setActiveInterrupter, setLastRun, setLastTokenAt,
} from "./state";
import { needTF } from "./tf";
import { M, hudPaintCount, themeColors, hudDrawable, resetMetrics, paintMetrics } from "./charts";
import { endParser, resetParser, getParserState } from "./stream";
import {
  buildTurnEl, chat, flushNow, textOut, thinkBody, rawToolBuffer, truncNoteEl,
  renderTruncNote, liveBubble, updateStreamNote, clearChat, setLiveBubble,
  resetCharCounts, clearTurnRefs, renderChat, streamEl, parsedCalls, chatMeta,
} from "./chat";
import { runInference, parseTools } from "./infer";
import { pushRunRecord } from "./runs";
import { mediaMode, pickedFrames, pickedImages, clearMedia } from "./params";
import { camRunning } from "./caption";
import { paintGuide } from "./guide";

// ============================ 静默失败的兜底 ============================
// 背景：推理跑在 Worker 里，Worker 崩掉主线程是「看不见」的 —— promise 永远 pending，
// 页面停在"推理中"却毫无动静，控制台的红字又跟页面报错长得不像，很难对上号。
// 这里补两件事：
//   1) 把 Worker 的未捕获异常显示到页面上（最外层那个 <script> 会转成 slm-worker-error 事件）
//   2) 无输出看门狗：真的卡住了就直说，而不是让人对着「等待 Token ...」干等

let workerErr = null;      // 本次会话捕获到的 Worker 异常（有值基本就是卡死的元凶）
let watchdog = null;       // 无输出看门狗
let idleHinted = false;    // 同一次推理只提示一次，别刷屏

function stopWatchdog() {
  if (watchdog) { clearInterval(watchdog); watchdog = null; }
}

function startWatchdog() {
  stopWatchdog();
  setLastTokenAt(performance.now());
  idleHinted = false;
  watchdog = setInterval(() => {
    if (!running) { stopWatchdog(); return; }
    if (M.gen > 0) { stopWatchdog(); return; }   // 已经出过 token，说明没卡死
    const idle = (performance.now() - lastTokenAt) / 1000;
    // 阈值不能拍脑袋写死 25 秒：多轮对话的 prompt 会越堆越长，而**首 token 天然随 prompt 变慢**。
    // 实测 qwen3.5-0.8b / WebGPU：prompt 17 token → 首 token 2.6 s；81 → 11.7 s；133 → 19.1 s，
    // 约 0.14 秒 / prompt token。也就是说对话累积到 200+ token 时，25 秒会把
    // 一次**正常但慢**的 prefill 误报成"卡住了" —— 那正好又是用户会当成"页面死了"的场景。
    // 所以按实测斜率估一个"合理等待"，再留 1.8 倍余量，并与 25 s 下限、120 s 上限取夹逼。
    const expect = 2 + (M.prompt || 0) * 0.16;              // 秒，经验值
    const limit = Math.max(25, Math.min(120, expect * 1.8));
    if (idle < limit || idleHinted) return;
    idleHinted = true;
    setStatus($("runStatus"), "warn",
      "已经 " + idle.toFixed(0) + " 秒没有产生任何 token，这次推理很可能卡住了。\n" +
      (M.prompt ? "（本轮 prompt " + M.prompt + " token，按实测首 token 大约需要 " + expect.toFixed(0) + " 秒，已经远超这个数。）\n" : "") +
      (workerErr
        ? "抓到原因了（来自推理 Worker）：\n  " + workerErr + "\n"
        : "没能抓到具体错误 —— 说明是 Worker 内部静默挂掉，主线程收不到它的异常。\n") +
      "建议：点「停止」收工，把「计算设备」切到 WASM 再试一次，或刷新页面重新加载。");
  }, 2000);
}

// ============================ 遥测停更哨兵 ============================
// 为什么要有它（2026-10-10）：
//   报障原话是「为什么页面中的这些检测只能检测第一次提问，后面的提问就不会继续监测了」。
//   HUD 的故障形态天生是「**安静地冻住**」—— 正文照常一个字一个字往外流，
//   右侧的仪表 / 曲线 / 抖动 / 占用环却定格不动，页面上没有任何一处会报错。
//   于是只能靠人盯着发现，用户看到的就是"它不监测了"。
//   （历史实例：`genCount = seen - inputLen` 在 skip_prompt 下凭空扣掉一截，
//     多轮对话 prompt 比输出还长 → genCount 恒 ≤ 0 → E2E 指标整轮为零，见 README 6.26。）
//
// 双探针，因为"冻住"有两种不一样的死法：
//   ① 重绘链路断了：rAF 回调不再跑 / 画布不可画 → hudPaintCount 不涨
//   ② 计数口径漂了：还在画，但画的永远是同一组数（M 不动）→ hudSig 不变
// 判据必须【token 还在出】+ 上面任一异常**同时**成立才报，
// 这样"生成已结束的正常定格"不会误报成故障。
let hudWatch = null, hudPaintSeen = -1, hudPaintAt = 0, hudSigSeen = "", hudSigAt = 0, hudStaleWarned = false;
function stopHudWatch() { if (hudWatch) { clearInterval(hudWatch); hudWatch = null; } }
// HUD 是不是"真的画得出来"：主仪表与占用环都要求有可见尺寸
function hudDrawableLocal() {
  return hudDrawable();
}
// HUD 当前显示的那组读数（变了就说明画面上的数字动了）
function hudSig() {
  return M.gen + "|" + M.tps.toFixed(2) + "|" + (M.ttft == null ? "-" : M.ttft.toFixed(0)) + "|" + Math.round(M.total / 100);
}
function startHudWatch() {
  stopHudWatch();
  hudPaintSeen = hudPaintCount; hudPaintAt = performance.now();
  hudSigSeen = hudSig(); hudSigAt = performance.now();
  hudStaleWarned = false;
  hudWatch = setInterval(() => {
    if (!running) { stopHudWatch(); return; }
    // 后台标签页里浏览器会暂停 rAF —— 那是浏览器行为，不是故障。
    // 跳过这一拍并重新对齐基线，免得切回来就被误报一条。
    if (document.hidden) {
      hudPaintSeen = hudPaintCount; hudPaintAt = performance.now();
      hudSigSeen = hudSig(); hudSigAt = performance.now();
      return;
    }
    const now = performance.now();
    // 还没有 token 之前（prefill 阶段）HUD 本来就不该动 —— 这段不计入「停更」。
    // 不排掉的话，多轮对话里十几秒的首 token 延迟会被算进去，
    // 报出「已经 21 秒没有更新」这种把用户带偏的数字（实测踩过）。
    if (M.gen === 0) {
      hudPaintSeen = hudPaintCount; hudPaintAt = now;
      hudSigSeen = hudSig(); hudSigAt = now;
      return;
    }
    if (hudPaintCount !== hudPaintSeen) { hudPaintSeen = hudPaintCount; hudPaintAt = now; }
    const sig = hudSig();
    if (sig !== hudSigSeen) { hudSigSeen = sig; hudSigAt = now; }

    // token 还在往外吐（最近 0.8 秒内有回调）—— 生成侧没问题
    const tokensFlowing = M.gen > 0 && (now - lastTokenAt) < 800;
    if (!tokensFlowing) { hudStaleWarned = false; return; }

    // 两种死法各用各的钟：在画但读数不变 / 连画都不画了
    const paintStale = now - hudPaintAt;
    const sigStale = now - hudSigAt;
    const deadPaint = paintStale > 2000;
    const deadReadings = !deadPaint && sigStale > 3500;
    if (!deadPaint && !deadReadings) { hudStaleWarned = false; return; }
    if (hudStaleWarned) return;
    hudStaleWarned = true;

    const staleSec = ((deadPaint ? paintStale : sigStale) / 1000).toFixed(0);
    if ($("gTag")) { $("gTag").textContent = "HUD 停更"; $("gTag").style.color = themeColors().err; }
    setStatus($("runStatus"), "warn",
      "⚠ 遥测面板已经 " + staleSec + " 秒没有更新，但模型仍在正常出 token —— 出问题的只是右侧这些仪表，不是推理。\n" +
      "  （此刻已生成 " + M.gen + " token，正文不受影响，继续等它写完即可）\n" +
      "  诊断：" + (deadPaint
        ? "重绘链路断了 —— rAF 回调没在跑，或画布尺寸变成 0（面板被折叠 / 隐藏）。"
        : "画面还在重绘，但读数一直不变 —— 是 token 计数口径漂了，指标算出来恒为 0。") + "\n" +
      "  这类「画面冻住但正文在流」以前是完全无声的，现在会被兜到这里。排查看控制台 paintMetrics / drawChart / drawPipe 的报错。");
  }, 1000);
}

// 强制把 UI 从"推理中"收回来。Worker 已死时 stopRequested 永远等不到人接，
// 不主动复位的话界面会一直转圈，用户只能刷新。
function forceEndRun(reason) {
  setRunning(false);
  setStopRequested(false);
  stopWatchdog();
  stopHudWatch();
  try { endParser(); } catch (_) {}
  if ($("btnRun")) $("btnRun").disabled = false;
  if ($("btnStop")) $("btnStop").disabled = true;
  setState("err", reason || "推理已中止");
  paintGuide();
}

export function onSlmWorkerError(e) {
  const d = (e && e.detail) || {};
  workerErr = d.message + (d.file ? "\n  " + d.file + " :" + d.line : "");
  console.error("[推理 Worker 异常]", d);
  if (running) forceEndRun("推理 Worker 已崩溃");
  setStatus($("runStatus"), "err",
    "推理失败：Worker 内部报错，本轮已停止。\n" +
    "错误：" + d.message + (d.file ? "\n位置：" + d.file + " :" + d.line : "") +
    (d.tag ? "\n来源：" + d.tag : "") +
    "\n\n这类错误发生在 Web Worker 内部，主线程收不到，所以推理会安静地卡死、页面上什么都不显示 —— " +
    "现在它被兜到这里了。\n常见处理：\n" +
    "  · 把「计算设备」切到 WASM 再跑一次（慢但稳）\n" +
    "  · 刷新页面重新加载模型");
}

function rawToThumbUrl(raw) {
  try {
    const MAX = 120;
    const c = document.createElement("canvas");
    const sc = Math.min(1, MAX / Math.max(raw.width, raw.height));
    c.width = Math.max(1, Math.round(raw.width * sc));
    c.height = Math.max(1, Math.round(raw.height * sc));
    c.getContext("2d").drawImage(raw.toCanvas(), 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.7);
  } catch { return ""; }
}

export async function onBtnRun() {
  if (!needTF($("runStatus"))) return;
  if (!model) { setStatus($("runStatus"), "warn", "请先加载模型。"); return; }
  if (running) return;
  // 反向互斥（与 capReady() 成对）：字幕台在跑时不接对话推理，
  // 否则两边轮流写同一个 M，HUD 上会看到数字来回跳。
  if (camRunning) {
    setStatus($("runStatus"), "warn", "实时画面字幕正在跑。先点字幕台的「停止」，再开对话推理 —— " +
      "两边同时跑会争同一张显存，遥测数字也会被轮流覆盖。");
    return;
  }

  const text = $("prompt").value.trim();
  const srcList = mediaMode === "video" ? pickedFrames : pickedImages;
  if (!text && !srcList.length) {
    setStatus($("runStatus"), "warn", "请输入问题（或先选图 / 抽帧）。");
    return;
  }

  setRunning(true); setStopRequested(false);
  $("btnRun").disabled = true;
  $("btnStop").disabled = false;
  setStatus($("runStatus"), "info", "推理中 ...");
  setState("busy", "推理中");
  startWatchdog();   // 25 秒没出 token 就直说"卡住了"，不再让人干等
  paintGuide();

  resetMetrics();
  startHudWatch();   // 生成本身在流、但遥测画面不涨 → 当场报出来，不再无声冻结
  if ($("outputCard")) $("outputCard").classList.remove("expanded");
  $("btnExpand").textContent = "满屏";

  const t0 = performance.now();
  try {
    const maxTokens = parseInt($("maxTokens").value, 10);
    const temperature = parseFloat($("temperature").value);
    const topP = parseFloat($("topP").value);
    const repPen = parseFloat($("repPen").value);
    const thinking = $("thinking").checked;
    const tools = parseTools();

    // 本轮媒体：逐张按长边限幅
    // 大图会产生海量视觉 token（Qwen3.5 的 longest_edge=16777216 等于不设限，
    // 一张 4K 图能变 3 万+ token，CPU 上要跑十分钟）。逐张按长边限幅。
    const images = [];
    if (srcList.length) {
      if (!isVLM) {
        setStatus($("runStatus"), "info", "当前模型是纯文本模型，本轮忽略媒体输入。");
      } else {
        const MAX_EDGE = 768;
        for (const raw of srcList) {
          const sc = Math.min(1, MAX_EDGE / Math.max(raw.width, raw.height));
          // RawImage.resize() 是 async 且返回【新对象】，await 和接返回值都不能少
          images.push(sc < 1
            ? await raw.resize(Math.max(1, Math.round(raw.width * sc)), Math.max(1, Math.round(raw.height * sc)))
            : raw);
        }
      }
    }

    // 1) 用户轮（含缩略图快照）——缩略图必须现在生成，发送后选择器就清空了
    const thumbs = images.map(rawToThumbUrl).filter(Boolean);
    chat.push({ role: "user", text, images, thumbs });
    buildTurnEl(chat[chat.length - 1], false);

    // 2) 新建模型轮作为流式写入目标
    const aiTurn = { role: "assistant", text: "", model: selected ? selected.name : "" };
    chat.push(aiTurn);
    buildTurnEl(aiTurn, true);
    resetCharCounts();
    resetParser(false);
    chatMeta();
    updateStreamNote();
    streamEl.scrollTop = streamEl.scrollHeight;

    // 3) 推理：history = 除本轮（user + 空的 assistant）之外的全部对话
    const history = chat.slice(0, -2);
    const decoded = await runInference({
      text, images, maxTokens, temperature, topP, repPen, thinking, tools,
      silent: false, history,
    });

    // ★ 截断判定。`M.gen` 打满 max_new_tokens 说明这轮不是模型自己收尾的，而是被预算掐断。
    //   再分两种：结束时 pState 还停在 "think"（整轮没见过 </think>）＝ 最坑的那种 ——
    //   思考块写了半句、正文区一片空白，肉眼与"页面卡住了"完全没区别。
    //   实测（qwen3.5-0.8b + 思考开 + 预算 256）：256 token 全烧在思考链上，
    //   思考块 963 字、正文 0 字；预算抬到 1024 也只是把思考块顶到 4297 字，正文照样 0 字。
    //   以前这里无条件报「完成 · ok」，等于把这件事瞒下来了。
    const hitCap = M.gen >= maxTokens;
    const cutInThink = hitCap && getParserState() === "think";
    const dt = ((performance.now() - t0) / 1000).toFixed(2);

    if (stopRequested) {
      setStatus($("runStatus"), "warn", "已手动停止（本轮内容已保留在对话里）。");
    } else if (lastLoop) {
      // 复读回路被自动掐断（README 6.30）。这是"正常的故障"：token 一直在出，
      // 只是模型掉进了复读机回路 —— 贪心解码 + 小模型的经典病，给出可执行的调教处方。
      setStatus($("runStatus"), "warn",
        "⚠ 复读回路已自动掐断：第 " + lastLoop.at + " token 起同一小块（周期 " + lastLoop.period + " token）无限重复，再写下去没有信息量。\n" +
        "  调教处方（按代价从小到大）：① 重复惩罚抬到 1.1~1.2（就是这个滑杆，贪心也生效）；\n" +
        "  ② 温度 0 → 0.6~0.7（贪心永远选最大概率，掉进环里就出不来）；③ 关「思考模式」（0.8B 的思考链最容易开始转圈）；\n" +
        "  ④ 清多轮上下文再问；⑤ 还不行就换 1.2B 以上 —— 0.8B q4f16 的能力天花板就这样。");
    } else if (hitCap) {
      setStatus($("runStatus"), "warn",
        "⚠ 被「最大新 token」掐断：" + M.gen + " token 全用完了" +
        (cutInThink ? "，且全花在思考链上 —— 正文一个字都还没开始写。" : "，正文在中间断掉。") + "\n" +
        "  " + M.tps.toFixed(1) + " tok/s · 总 " + dt + " s　　这不是卡死也不是渲染问题，生成已正常结束，只是预算不够。\n" +
        "  → 下方气泡里给了两个一键按钮；也可以自己" + (cutInThink ? "关掉「思考模式」" : "把「最大新 token」调大") + "再跑。");
    } else {
      setStatus($("runStatus"), "ok",
        "完成 · 生成 " + M.gen + " token · TTFT " + (M.ttft == null ? "—" : M.ttft.toFixed(0) + " ms") +
        " · " + M.tps.toFixed(1) + " tok/s · 总 " + dt + " s · 对话 " +
        chat.filter((t) => t.role === "user").length + " 轮");
    }

    // 4) 同步收尾：刷净缓冲 → 落库到历史 → 清空本轮媒体
    flushNow();
    aiTurn.text = (textOut ? textOut.textContent : "") || decoded;
    aiTurn.think = thinkBody ? thinkBody.textContent : "";
    aiTurn.toolsRaw = rawToolBuffer;

    // 把截断写进这一轮的数据里（换模型 / 重渲染历史时标记还在），并在气泡里当场显出来。
    if (hitCap && !stopRequested) {
      aiTurn.truncated = {
        kind: cutInThink ? "think" : "text",
        max: maxTokens,
        model: selected ? selected.name : "",
        thinkChars: (aiTurn.think || "").length,
      };
      if (truncNoteEl) { truncNoteEl.hidden = false; renderTruncNote(truncNoteEl, aiTurn.truncated); }
    }
    // 本轮已落库，实时计数器归零，避免下一次 updateStreamNote 把这一轮重复计入
    resetCharCounts();
    if (liveBubble) liveBubble.classList.remove("streaming");

    clearMedia();
    $("prompt").value = "";
    $("mediaState").textContent = isVLM ? "视觉模型 · 等待选择" : "—";
    if ($("frameHint")) $("frameHint").textContent = "本轮图片已进入对话历史。下一轮想再带图，重新选择即可。";

    pushRunRecord(t0);
    updateStreamNote();
    setLastRun({ text, decoded, tools: parsedCalls, metrics: { ...M } });
    setState("on", "就绪");
  } catch (e) {
    console.error(e);
    endParser();
    setStatus($("runStatus"), "err", "推理失败：\n" + (e.message || e));
    setState("err", "出错");
  } finally {
    setRunning(false); setStopRequested(false);
    setActiveInterrupter(null);   // 本轮的中断器已作废，「停止」按钮不能再拿它去 interrupt 下一轮
    stopWatchdog();
    stopHudWatch();
    $("btnRun").disabled = false;
    $("btnStop").disabled = true;
    paintGuide();
    // ★ 收尾补一次重绘：drawGauge() 读 running 来决定 gTag 显示 LIVE / DONE / "CUT 截断"。
    //   单文件版靠 infer 末尾那次 queueMetrics() 的 rAF「刚好」落在 finally 之后完成这最后一绘；
    //   打包后这一帧不再稳定地落在 running=false 之后 —— 实测一轮结束后 gTag 停在陈旧的 LIVE，
    //   而此时 running 早已是 false、M.tps 也已定下来（手动补一次 drawGauge 立刻变 DONE，
    //   证明只是少了最后一绘、不是状态错）。这里在 running 已置 false、看门狗已停之后再画一次，
    //   语义与单文件版一致，且不再依赖帧调度的运气。
    try { paintMetrics(); } catch (_) {}
  }
}

export function onBtnStop() {
  setStopRequested(true);
  // 真中断（README 6.30）：以前 stopRequested 只是不把 token 喂给解析器，
  // generate 在后台照样把预算跑完 —— 复读回路下这就是纯烧电。现在直接 interrupt。
  if (activeInterrupter) { try { activeInterrupter.interrupt(); } catch (_) {} }
  setStatus($("runStatus"), "warn", "正在停止 ...（等当前 token 结束）");
  // 停止信号只在生成循环里被检查。如果 Worker 已经死了，这个信号永远等不到人接，
  // 界面就会一直停在"正在停止 ..."。给它 8 秒，超时就直接把 UI 收回来。
  setTimeout(() => {
    if (!running) return;
    forceEndRun("已强制停止");
    setStatus($("runStatus"), "warn",
      "停止信号 8 秒都没生效 —— 推理线程没有响应，多半已经卡死。界面已强制复位。\n" +
      (workerErr ? "已捕获的 Worker 错误：" + workerErr
                 : "建议把「计算设备」切到 WASM 再试，或刷新页面重新加载。"));
  }, 8000);
}

export function onBtnClear() {
  if (running) { setStatus($("runStatus"), "warn", "正在推理，先点「停止」再清空对话。"); return; }
  clearChat();
  setLiveBubble(null);
  resetCharCounts();
  clearTurnRefs();
  resetMetrics();
  renderChat();
  setStatus($("runStatus"), "info", "对话已清空（上下文也一起清了，下一轮从零开始）。");
}

export async function onBtnCopy() {
  const text = chat.map((t) => (t.role === "user" ? "【你】" : "【模型】") + "\n" + (t.text || "")).join("\n\n");
  try {
    await navigator.clipboard.writeText(text);
    setStatus($("runStatus"), "ok", "已复制整段对话（" + chat.length + " 条 · " + text.length + " 字）。");
  } catch (e) {
    setStatus($("runStatus"), "err", "复制失败：" + e.message);
  }
}

export function onBtnExport() {
  const payload = {
    model: selected ? selected.id : null,
    arch: currentArch,
    dtype: loadedDtype,
    device: $("device").value,
    turns: chat.length,
    conversation: chat.map((t) => ({
      role: t.role,
      text: t.text || "",
      images: (t.images || []).map((r) => r.width + "×" + r.height),
      think: t.think || undefined,
      tools: t.toolsRaw || undefined,
      model: t.model || undefined,
    })),
    last_metrics: { ttft_ms: M.ttft, gen_tokens: M.gen, prompt_tokens: M.prompt, total_ms: M.total, decode_tps: M.tps, e2e_tps: M.e2e },
    at: new Date().toISOString(),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "slm-chat-" + Date.now() + ".json";
  a.click();
  URL.revokeObjectURL(a.href);
}
