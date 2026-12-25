// @ts-nocheck
/* 参数联动 / 模型信息弹窗 / 思考开关提示 / 媒体输入（图片多选 + 视频抽帧）/ 工具示例
   （来源：browser/index.html 2227-2416，原样搬运）

   与单文件版的差异仅在于「顶层 DOM 绑定」的去向：
   原文件把 $(...).oninput / addEventListener 直接铺在模块顶层，Vite 模块里这些副作用
   必须等 boot() 统一重放（否则 import 顺序一变、绑定时序就变），所以这里只保留
   「被绑定引用的函数」与媒体状态；boot.ts 按原行号顺序重新接线。

   mediaMode / pickedImages / pickedFrames 的写者只有本模块的函数与 boot 里转发的
   pickImages / grabFrames，对外以 export let 只读导出 —— ES 模块活绑定保证
   infer.ts / guide.ts 读到的永远是最新值。 */
import { $, el, setStatus } from "./dom";
import { RawImage, needTF } from "./tf";
import { selected } from "./state";
import { paintGuide } from "./guide";

export let mediaMode = "image";
export let pickedImages = [];   // RawImage[]：来自图片多选
export let pickedFrames = [];   // RawImage[]：来自视频抽帧

// ---- 「模型信息」弹窗：静态数据（能力 / 档位 / 官方用途 / 装配清单）不占侧栏 ----
export function openModelInfo() {
  const m = selected;
  const back = $("modelInfoModal");
  if (!m || !back) return;
  if ($("miName")) $("miName").textContent = m.name;
  if ($("miSub")) $("miSub").textContent = m.id + (m.arch ? " · " + m.arch : "");
  back.hidden = false;
  if ($("miClose")) $("miClose").focus();
}
export function closeModelInfo() {
  const b = $("modelInfoModal");
  if (b) b.hidden = true;
}

// 勾上「思考模式」时当场把风险说出来 —— 而不是等跑完只剩一个"停在半句"的输出。
// 实测：qwen3.5-0.8b 开思考 + 预算 256 → 256 token 全烧在思考链上（思考块 963 字），正文 0 字；
// 预算抬到 1024 也只是把思考块顶到 4297 字，正文照样 0 字。
// 换言之：对 0.8B 这种小模型，"开思考"几乎等价于"看不到答案"，除非预算给得非常足。
export function checkThinkingWarn() {
  const on = $("thinking").checked;
  if (!on) { setStatus($("thinkWarn"), null, ""); return; }
  const cur = parseInt($("maxTokens").value, 10);
  const light = /^qwen3\.5/.test(selected ? selected.id : "");
  setStatus($("thinkWarn"), "warn",
    "思考模式已开。注意：思考链会先吃掉「最大新 token」的预算，预算不够时正文一个字都不会有（表现为输出停在半句）。" +
    (light && cur < 1024 ? "\n当前预算只有 " + cur + "，Qwen3.5 这种尺寸的模型基本必然被掐断 —— 建议先调到 1024 以上，或者干脆关掉思考模式。" : ""));
}

// ---------- 媒体输入：图片 / 视频（抽帧） ----------
export function switchMedia(kind) {
  mediaMode = kind;
  $("segImage").classList.toggle("on", kind === "image");
  $("segVideo").classList.toggle("on", kind === "video");
  $("paneImage").hidden = kind !== "image";
  $("paneVideo").hidden = kind !== "video";
  paintGuide();   // 换媒体类型会影响「开始推理」是否可点，提示条要跟着变
}
export function clearMedia() {
  pickedImages = []; pickedFrames = [];
  $("previewWrap").innerHTML = "";
  $("frameWrap").innerHTML = "";
}
export function addThumb(wrap, src, label) {
  const fig = el("figure");
  const img = document.createElement("img");
  img.alt = label || "";
  img.src = src;
  fig.appendChild(img);
  if (label) fig.appendChild(el("figcaption", null, label));
  wrap.appendChild(fig);
}

// 图片支持多选：每张单独读成 RawImage，缩略图并排
export async function pickImages(e) {
  if (!needTF($("runStatus"))) return;
  const files = [...(e.target.files || [])];
  if (!files.length) return;
  clearMedia();
  for (const f of files) {
    try {
      const raw = await RawImage.read(f);
      pickedImages.push(raw);
      addThumb($("previewWrap"), URL.createObjectURL(f), raw.width + "×" + raw.height);
    } catch (err) {
      setStatus($("runStatus"), "err", "读取图片失败：" + err.message);
    }
  }
  $("mediaState").textContent = "已选 " + pickedImages.length + " 张图";
  paintGuide();
}

export function loadVideo(src, label) {
  const v = $("vid");
  $("vidWrap").hidden = false;
  v.removeAttribute("src");
  v.src = src;
  v.load();
  clearMedia();
  $("mediaState").textContent = "已载入视频";
  setStatus($("runStatus"), "info", "已载入视频：" + label + " —— 点「从视频抽帧」开始。");
}

// 从 <video> 等间隔抽 N 帧 → 逐帧画到 canvas → 转 RawImage
export async function grabFrames() {
  if (!needTF($("runStatus"))) return;
  const v = $("vid");
  if (!v.src) { setStatus($("runStatus"), "warn", "请先选择本地视频，或填一个在线地址。"); return; }
  const n = parseInt($("frames").value, 10);
  $("btnGrab").disabled = true;
  try {
    if (!v.readyState) await new Promise((r) => { v.onloadedmetadata = r; setTimeout(r, 4000); });
    const dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
    if (!dur) throw new Error("拿不到视频时长。在线地址多半是跨域限制，请改用本地文件。");

    pickedFrames = [];
    $("frameWrap").innerHTML = "";
    const c = document.createElement("canvas");
    for (let i = 0; i < n; i++) {
      const t = dur * (i + 0.5) / n;
      v.currentTime = Math.min(t, Math.max(0, dur - 0.05));
      await new Promise((r) => { v.onseeked = r; setTimeout(r, 3000); });
      const w = v.videoWidth, h = v.videoHeight;
      if (!w || !h) throw new Error("读不到视频尺寸（可能尚未解码完成）。");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(v, 0, 0, w, h);
      // 画布被跨域视频污染时，下面这行会抛 SecurityError —— 正好当检测
      pickedFrames.push(await RawImage.read(c));
      addThumb($("frameWrap"), c.toDataURL("image/jpeg", 0.7), t.toFixed(1) + "s");
    }
    $("mediaState").textContent = "已抽 " + pickedFrames.length + " 帧";
    setStatus($("runStatus"), "ok", "抽到 " + pickedFrames.length + " 帧（" + v.videoWidth + "×" + v.videoHeight + "）。");
  } catch (err) {
    const cors = /security|tainted|origin|insecure/i.test(err.message);
    setStatus($("runStatus"), "err", "抽帧失败：" + err.message + (cors ? "（画布被跨域视频污染了，请改用本地文件）" : ""));
  } finally {
    $("btnGrab").disabled = false;
  }
}

export function fillToolSample() {
  $("tools").value = JSON.stringify([{
    type: "function",
    function: {
      name: "get_weather",
      description: "查询指定城市的当前天气",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string", description: "城市名，例如：北京" },
          unit: { type: "string", enum: ["celsius", "fahrenheit"], description: "温度单位" }
        },
        required: ["city"]
      }
    }
  }], null, 2);
}
