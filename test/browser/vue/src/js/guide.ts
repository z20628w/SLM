// @ts-nocheck
/* 可发现性层：步骤条 / 灰按钮原因 / 折叠摘要 / 字幕台三步 / 跳转脉冲
   （来源：browser/index.html 5047-5194，原样搬运）

   关键约束（原文注释照抄）：所有状态都从 DOM 与已有变量【现算】，不另存一份 —— 另存一份必然会不同步。
   唯一的结构改动：5189 行那个 document 点击委托（data-jump / data-goto）是顶层副作用，
   已移到 boot.ts 在 mount 之后接线。 */
import { $ } from "./dom";
import { model, isVLM, currentArch, running, selected, lastRun } from "./state";
import { mediaMode, pickedImages, pickedFrames } from "./params";
import { camRunning, capItems } from "./caption";

function setFStep(btn, cls) {
  if (!btn) return;
  btn.classList.remove("todo", "on", "done", "warn");
  btn.classList.add(cls);
}

// 当前有没有"可送进去的东西"（文字或媒体）
function hasInput() {
  const t = $("prompt") ? $("prompt").value.trim() : "";
  const media = (mediaMode === "video" ? pickedFrames : pickedImages).length;
  return { any: !!t || media > 0, text: !!t, media };
}

// 三步流程条：① 加载 ② 输入 ③ 推理。三态 = 已经做完 / 现在该做 / 还轮不到。
function paintFlow() {
  if (!$("flowBar")) return;
  const { any, media } = hasInput();

  const isMatting = selected && selected.type === "image-matting";
  setFStep($("fsLoad"), isMatting || model ? "done" : "on");
  setFStep($("fsInput"), !model && !isMatting ? "todo" : (any ? "done" : "on"));
  setFStep($("fsRun"), running ? "on" : (!model || !any ? "todo" : (lastRun ? "done" : "on")));

  if ($("fsLoadSub")) $("fsLoadSub").textContent = isMatting
    ? "抠图模型无需在此加载，直接在「抠图 / 透明 PNG」面板上传图片"
    : model
      ? "已就绪" + (currentArch ? "（" + currentArch + "）" : "") + " · 换模型时再回这一步"
      : "去侧栏「运行环境」点「加载模型」";
  if ($("fsInputSub")) $("fsInputSub").textContent = any
    ? "已写好" + (media ? "，还带了 " + media + " 个媒体输入" : "，随时可以开跑")
    : "手写，或从「一键预设」点一条自动填好";
  if ($("fsRunSub")) $("fsRunSub").textContent = running
    ? "正在逐字生成，结果在中列对话区"
    : !model ? "要先把模型加载进来（第 ① 步）"
      : !any ? "先写一句要问的话（第 ② 步）"
        : "点「开始推理」，或在输入框里直接按回车";
}

// 灰按钮原因条：按钮点不动时，把"为什么"和"该点哪"写在它下面，而不是让人干瞪眼。
function paintGates() {
  const load = $("btnLoad"), lg = $("loadGate");
  if (load && lg) {
    if (selected && selected.type === "image-matting") {
      load.classList.remove("cue");
      lg.className = "gate ready";
      lg.innerHTML = "抠图模型不用点<b>「加载模型」</b>：到「抠图 / 透明 PNG」面板上传图片，点「开始抠图」时自动加载 ONNX 权重。";
    } else if (model) {
      load.classList.remove("cue");
      lg.className = "gate ready";
      lg.innerHTML = "权重已经在显存里了，直接去第 <b>②</b> 步写提问。想换档位就先点「卸载」再重新加载。";
    } else {
      load.classList.add("cue");
      lg.className = "gate";
      lg.innerHTML = "流程的第 <b>①</b> 步就是这一下：点上面的 <b>「加载模型」</b>，把权重读进显存。不加载，下面那个「开始推理」永远点不动。";
    }
  }

  const run = $("btnRun"), rg = $("runGate");
  if (!run || !rg) return;
  const { any } = hasInput();
  if (running) {
    run.classList.remove("cue");
    rg.className = "gate";
    rg.innerHTML = "推理进行中 —— 想中断就点旁边的「停止」，已经生成的部分会留在对话区。";
  } else if (!model) {
    run.classList.remove("cue");
    rg.className = "gate";
    rg.innerHTML = "这个按钮现在是灰的，因为<b>模型还没加载</b>。" +
      "<button class=\"lnk\" type=\"button\" data-jump=\"btnLoad\">带我去点「加载模型」</button>";
  } else if (!any) {
    run.classList.remove("cue");
    rg.className = "gate";
    rg.innerHTML = "模型好了，但<b>还没有输入</b>。在上面「提问」里写一句，" +
      "<button class=\"lnk\" type=\"button\" data-jump=\"presetCard\">或者点开「一键预设」直接选一条</button>。";
  } else {
    run.classList.add("cue");
    rg.className = "gate ready";
    rg.innerHTML = "都齐了 —— 点<b>「开始推理」</b>即可（在输入框里按回车也一样）。";
  }
}

// 折叠卡摘要：收起来的那一行自己说清"里面有多少东西"，不用点开猜。
function paintSums() {
  const fs = $("focusSum");
  if (fs) {
    if (!selected) fs.textContent = "点开看官方原文";
    else {
      const g = (selected.good || []).length, b = (selected.bad || []).length;
      fs.textContent = (g || b) ? "官方 " + g + " 条推荐 · " + b + " 条不推荐" : "未登记官方原文";
    }
  }
  const ps = $("presetSum");
  if (ps) {
    const box = $("presetList");
    const all = box ? box.querySelectorAll(".preset").length : 0;
    const okN = box ? box.querySelectorAll(".preset:not([disabled])").length : 0;
    ps.textContent = !all ? "本模型无预设" : okN + " / " + all + " 条可用";
  }
}

// 字幕台三步提示：每一步做成没做成，直接染在胶囊上。
export function paintCapHow() {
  const a = $("capHow1");
  if (!a) return;
  const okModel = !!model && isVLM;
  const live = !!camRunning;
  const got = capItems.length > 0;
  a.innerHTML = "<b>1</b>" + (okModel ? "视觉模型已加载" : "先在侧栏「运行环境」加载一个带视觉塔的模型");
  a.classList.toggle("done", okModel);
  const b = $("capHow2");
  if (b) {
    b.innerHTML = "<b>2</b>" + (live ? "信号源已接通，正在逐帧抓取" : "打开摄像头，或选本地视频当信号源");
    b.classList.toggle("done", live);
  }
  const c = $("capHow3");
  if (c) {
    c.innerHTML = "<b>3</b>" + (got ? "已生成 " + capItems.length + " 条，历史在右侧" : "字幕会逐条冒出来，可调帧间隔与抓帧尺寸");
    c.classList.toggle("done", got);
  }
}

// 引导层统一刷新入口。每个函数各自 try，坏一个不能拖垮主流程。
export function paintGuide() {
  try { paintFlow(); } catch (e) { console.error("paintFlow", e); }
  try { paintGates(); } catch (e) { console.error("paintGates", e); }
  try { paintSums(); } catch (e) { console.error("paintSums", e); }
  try { paintCapHow(); } catch (e) { console.error("paintCapHow", e); }
}

// 跳到某张卡 / 某个按钮，并给它一次高亮脉冲。折叠卡先展开，不然滚过去是空的。
let jumpTimer = null;
export function jumpTo(id) {
  const node = $(id);
  if (!node) return;
  const det = node.closest("details.collapse");
  if (det) det.open = true;
  node.scrollIntoView({ behavior: "smooth", block: "center" });
  if (jumpTimer) clearTimeout(jumpTimer);
  node.classList.add("cue");
  jumpTimer = setTimeout(() => node.classList.remove("cue"), 2400);
}
