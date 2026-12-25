// @ts-nocheck
/* 模型台装配：索引墙卡片 + 模型专属工作台的面板装配（来源：browser/index.html 4548-4688 + 4847-4976）

   注：原文件在这一段顶部定义过 const CAP_PROMPT（4561），那是给「一键预设」用的。
   模块化后 CAP_PROMPT 归 caption.ts（字幕台本体要用），presets.ts 直接 import，
   本模块不再重复定义 —— 避免同一句提示词有两处真相。

   workMode / appSet 是 let 绑定、换模型时整个换掉；boot.ts 的 window.__slm 用 getter 暴露它们，
   所以这里 export let（ES 模块活绑定保证读到最新值）。 */
import { $, el, fmtBytes, setStatus } from "./dom";
import { buildPresets } from "./presets";
import { renderCapList, camRunning, stopCamera } from "./caption";
import { paintGuide } from "./guide";
import { paintPreflight } from "./preflight";

export let workMode = null;      // 主用途（pickWorkMode 的结果）
export let appSet = new Set();   // 该模型可用的 app key 集合

// 有一种情况必须单独处理：模型**有**视觉塔（文件在、面板该出现），
// 但官方/本机记录明确写了"图像/视频推理会崩"（Qwen3.5-4B 的 8GB 显存就是）。
// 这时面板照装（藏起来反而让人以为模型不支持），但标成 ⚠ 并且不让它当主用途。
function visionBlocked(m) {
  return (m.bad || []).some((b) => /图像|视频|视觉/.test(b) && /推理|崩|OOM|显存|失败|不建议/i.test(b));
}

// ============================ 面板定义表 ============================
// 职责划分（2026-10-10 改造后）：
//   shared/capabilities.json → **哪个模型有哪几个面板 / 谁是主用途 / 有哪几条预设**（结构）
//   shared/models.json       → 官方 good / bad / focus（事实与理由）
//   APP_DEFS（本表）          → 每个面板**长什么样、说明怎么写**（文案模板）
//   visionBlocked(m)         → ⚠ 标记，仍由 bad 现算，**不写进卡片**（改了 bad 自动跟）
const APP_DEFS = {
  chat: {
    t: "对话推理",
    why: () => "任何模型都能对话。多轮上下文、思考块、工具调用解析本页都已内置。",
  },
  media: {
    t: "图像输入", vision: true,
    why: (m, x) => "磁盘上有视觉塔（vision_encoder），才能吃图。" +
      (m.maxImageTokens ? " 该模型单图上限 " + m.maxImageTokens + " token。" : "") + x.vw,
  },
  frames: {
    t: "视频抽帧", vision: true,
    why: (m, x) => (m.hasVideoToken
      ? "该模型 config 里带 video_token_id，原生就是视频模型。"
      : "官方登记支持视频理解，但没有视频处理器。") +
      "本版 transformers.js 的 processor 没实现 video 分支，本页统一按等间隔抽帧当多图送入。" + x.vw,
  },
  caption: {
    t: "实时画面字幕", vision: true,
    why: (m, x) => "官方推荐用途里写明了「" + x.src("caption", /实时|字幕|直播|流媒体/) +
      "」—— 这正是它被设计出来要干的事，所以给它配一整台字幕台（摄像头 / 本地视频逐帧出字幕）。" + x.vw,
  },
  detect: {
    t: "视觉定位 / 检测", vision: true,
    why: (m, x) => "官方推荐用途含「" + x.src("detect", /检测|定位|bbox|框/i) + "」，可以让它直接吐归一化坐标框。" + x.vw,
  },
  tool: {
    t: "工具调用 / 结构化输出",
    why: (m, x) => "官方推荐用途含「" + x.src("tool", /工具调用|智能体|agent|结构化|抽取|JSON|RAG/i) + "」，可用带 tools 定义的模板跑。",
  },
  long: {
    t: "长上下文",
    why: (m, x) => (m.ctx
      ? "上下文窗口 " + (m.ctx >= 1024 ? Math.round(m.ctx / 1024) + "K" : m.ctx) + " token，长文档 / 长对话有余量。"
      : "官方登记支持长上下文，但 config 里没写窗口大小。"),
  },
  matting: {
    t: "抠图 / 透明 PNG",
    why: () => "单文件 ONNX 前景分割模型：上传一张照片即可生成透明背景 PNG，走 onnxruntime-web 直接推理，不经过对话生成管线。",
  },
};

// 文案模板用到的上下文：⚠ 状态 / ⚠ 那句话 / "官方原文"取值器
function appCtx(m) {
  const good = m.good || [];
  const vb = visionBlocked(m);
  return {
    vb,
    vw: vb
      ? " ⚠ 但「" + ((m.bad || []).find((b) => /图像|视频|视觉/.test(b)) || "") + "」—— 面板给你留着，真要跑之前先掂量。"
      : "",
    // 卡片可以用 src 直接指定那句官方原文；没给就从 good 里按正则捞（捞不到就空着，只影响文案）
    src: (k, re) => (m.cap && m.cap.src && m.cap.src[k]) || good.find((g) => re.test(g)) || "",
  };
}

function makeApp(m, k, x) {
  const d = APP_DEFS[k];
  if (!d) return null;
  return { k, t: d.t, warn: !!(d.vision && x.vb), why: d.why(m, x) };
}

// 没有能力卡时的回退：沿用改造前那套「正则猜」，行为一字未改。
// 只用来给"新加进 models.json、还没登记卡片"的模型垫底，不该再当主要维护面。
function deriveAppKeys(m, x) {
  const mods = m.modalities || [];
  const good = m.good || [];
  const has = (re) => good.some((g) => re.test(g));
  const keys = ["chat"];   // 对话是所有模型的地基，只有对话能力的模型也因此不会得到一张空白页
  if (m.hasVision) keys.push("media");
  if (m.hasVision && (m.hasVideoToken || mods.includes("video"))) keys.push("frames");
  if (m.hasVision && has(/实时|字幕|直播|流媒体/)) keys.push("caption");
  if (m.hasVision && has(/检测|定位|bbox|框/i)) keys.push("detect");
  if (has(/工具调用|智能体|agent|结构化|抽取|JSON|RAG/i)) keys.push("tool");
  if (m.ctx && m.ctx >= 32768) keys.push("long");
  return keys;
}

export function buildApps(m) {
  const x = appCtx(m);
  const onCard = m.cap && Array.isArray(m.cap.apps) && m.cap.apps.length;
  const keys = onCard ? m.cap.apps : deriveAppKeys(m, x);
  const apps = [];
  for (const k of keys) {
    const a = makeApp(m, k, x);
    if (a) apps.push(a);
    else console.warn("[buildApps] 不认识的面板 key「" + k + "」（模型 " + m.id + "），已跳过。");
  }
  return apps;
}

// 主用途 ≠ buildApps 的第一项（chat 只是为了"永远有得选"才排第一）。
// 有卡片就听卡片的；没有才按"这个模型最该被拿来干什么"排优先级，并跳过带 ⚠ 的。
export function pickWorkMode(m) {
  const apps = buildApps(m);
  if (m.cap && m.cap.main) {
    const hit = apps.find((x) => x.k === m.cap.main);
    if (hit) return hit;
    console.warn("[pickWorkMode] 卡片里的主用途「" + m.cap.main + "」不在装配结果里（模型 " + m.id + "），改用默认优先级。");
  }
  for (const k of ["caption", "detect", "media", "frames", "tool", "long", "chat"]) {
    const a = apps.find((x) => x.k === k && !x.warn);
    if (a) return a;
  }
  // 全部被标 ⚠（理论上不会发生）→ 退回对话，别推出一个已知会崩的主用途
  return apps.find((x) => x.k === "chat") || apps[0];
}

// ---- 把上面算出来的东西落到 DOM ----
export function applyWorkbench(m) {
  if (!m) return;
  const apps = buildApps(m);
  appSet = new Set(apps.map((a) => a.k));
  // 只要登记了官方推荐用途，就有「一键预设」这张卡可装配
  if ((m.good || []).length) appSet.add("preset");
  workMode = pickWorkMode(m);

  // 侧栏 / 主区所有带 data-app 的面板：* = 永远显示，否则看该模型有没有这个能力
  for (const node of document.querySelectorAll("[data-app]")) {
    const keys = (node.getAttribute("data-app") || "").split(/\s+/).filter(Boolean);
    const on = keys.includes("*") || keys.some((k) => appSet.has(k));
    node.hidden = !on;
    // 只有「主用途」那一张折叠卡默认展开，别的保持折叠（▸/▾ 提示还在，用户自己点）
    if (node.tagName === "DETAILS") node.open = on && keys.includes(workMode.k);
  }

  // 输入面板：没有视觉塔就只剩文字框（顺带把媒体段彻底藏掉）
  // 抠图模型走独立的 MattingCard，隐藏对话输入与 VLM 媒体区，避免误导。
  const isMatting = m.type === "image-matting";
  const mf = $("mediaField");
  if (mf) mf.hidden = !m.hasVision || isMatting;
  const ic = $("inputCard");
  if (ic) ic.hidden = isMatting;
  const ec = $("envLoadControls");
  if (ec) ec.hidden = isMatting;
  if (isMatting) {
    if ($("loadStatus")) setStatus($("loadStatus"), null, "");
    if ($("mattingMeta")) $("mattingMeta").textContent = m.name + " · " + fmtBytes(m.total) +
      (m.total > 300 * 1024 * 1024 ? "（大模型，浏览器端可能内存不足，建议先用 u2netp / silueta 或改服务端部署）" : "");
  } else if ($("mattingMeta")) {
    $("mattingMeta").textContent = "选择一张图片，只保留前景主体";
  }
  paintPreflight();
  const sv = $("segVideo");
  if (sv) sv.disabled = !(m.hasVision && (m.hasVideoToken || (m.modalities || []).includes("video")));

  // 主区身份条
  if ($("wkName")) {
    const box = $("wkName");
    box.replaceChildren(document.createTextNode(m.name));
    const modName = { text: "文本", image: "图像", video: "视频" };
    const bits = (m.modalities || []).map((x) => modName[x] || x).join(" + ") || "—";
    box.appendChild(el("i", null, bits +
      " · " + (m.ctx ? (m.ctx >= 8192 ? Math.round(m.ctx / 1024) + "K" : m.ctx) + " ctx" : "ctx —") +
      (m.arch ? " · " + m.arch : "")));
  }
  if ($("wkFocus")) $("wkFocus").textContent = m.focus || "(该模型未登记官方定位)";

  if ($("wkApps")) {
    const box = $("wkApps");
    box.innerHTML = "";
    for (const a of apps) {
      const c = el("span", "app-chip" + (a.warn ? " warn" : "") + (a.k === workMode.k ? " on" : ""));
      c.title = a.why;
      if (a.warn) c.appendChild(el("em", null, "⚠"));
      if (a.k === workMode.k) c.appendChild(el("em", null, "主用途"));
      c.appendChild(document.createTextNode(a.t));
      box.appendChild(c);
    }
  }

  if ($("appList")) {
    const box = $("appList");
    box.innerHTML = "";
    for (const a of apps) {
      // 「页面减重」后侧栏只留 chips：粗看名字，why 进 title（鼠标移入即看）。
      // ⚠ / 主用途角标保留，.t 子元素与 warn/on 类名保持原样 —— snap-capture.mjs 靠它们逐台对账。
      const row = el("div", "app-row" + (a.warn ? " warn" : "") + (a.k === workMode.k ? " on" : ""));
      row.title = a.why;
      const t = el("div", "t");
      if (a.warn) t.appendChild(el("b", "w", "⚠"));
      t.appendChild(document.createTextNode(a.t));
      if (a.k === workMode.k) t.appendChild(el("b", null, "主"));
      row.appendChild(t);
      box.appendChild(row);
    }
    if ($("appCount")) $("appCount").textContent = apps.length + " 项 · 主 " + workMode.t;
  }

  // 「模型信息」弹窗里的完整清单：名称 + 为什么（侧栏 chips 的展开版）
  if ($("miApps")) {
    const box = $("miApps");
    box.innerHTML = "";
    for (const a of apps) {
      const row = el("div", "app-row" + (a.warn ? " warn" : "") + (a.k === workMode.k ? " on" : ""));
      const t = el("div", "t");
      if (a.warn) t.appendChild(el("b", "w", "⚠ 本机会崩"));
      t.appendChild(document.createTextNode(a.t));
      if (a.k === workMode.k) t.appendChild(el("b", null, "主用途"));
      row.appendChild(t);
      row.appendChild(el("div", "w", a.why));
      box.appendChild(row);
    }
  }

  buildPresets(m);

  // 官方明确不建议的场景 → 顶部警告条
  const nt = $("workNotice");
  if (nt) {
    const bads = m.bad || [];
    if (bads.length) {
      nt.hidden = false;
      nt.innerHTML = "";
      nt.appendChild(el("b", null, "能力边界与实测提示（非报错）："));
      nt.appendChild(document.createTextNode(bads.join("　·　")));
      if (m.note) {
        const note = el("div", "dim wrap", m.note);
        note.style.marginTop = "6px";
        nt.appendChild(note);
      }
    } else {
      nt.hidden = true;
    }
  }

  // 实时画面字幕台：只有在「实时字幕」类用途被官方点名时才装配
  const cap = $("capCard");
  if (cap) {
    const on = appSet.has("caption");
    cap.hidden = !on;
    const capSt = $("camStatus");
    if (on) {
      // 从别的不支持字幕的模型切回来时，状态栏可能还留着上一台的旧话，清掉
      if (!camRunning && capSt) setStatus(capSt, null, "");
      if ($("capWhy")) {
        const g = (m.good || []).find((x) => /实时|字幕|直播|流媒体/.test(x)) || "";
        $("capWhy").textContent = "官方推荐用途：「" + g + "」· " +
          (m.maxImageTokens ? "单图上限 " + m.maxImageTokens + " token，" : "") +
          "逐帧送入，帧间隔 / 抓帧尺寸 / 条数上限见下。";
      }
    } else if (camRunning) {
      // 切到不支持字幕的模型 → 必须把采集停掉，不能让它在后台偷偷跑着烧 GPU
      stopCamera("已离开支持实时字幕的模型，采集已停止。");
    } else if (capSt && /正在逐帧生成|已循环播放/.test(capSt.textContent)) {
      // route() 可能已经先 stopCamera() 了（切模型时会卸权重），这时 camRunning 已是 false，
      // 上面那个分支进不来，但状态栏还留着"正在逐帧生成字幕"——必须清掉，否则看起来像还在跑。
      setStatus(capSt, "info", "已离开支持实时字幕的模型，采集已停止。");
    }
  }
  renderCapList();
  if ($("capMax")) $("capMax").disabled = !appSet.has("caption");
  // 装配的最后一步：步骤条 / 灰按钮原因 / 折叠摘要 / 字幕台三步统一刷一遍。
  // 放在这里是因为"换模型"会同时改掉这四样东西的内容。
  paintGuide();
}
