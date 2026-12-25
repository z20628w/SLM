// @ts-nocheck
/* 模型清单 / 能力条 / 跟随切换 / 系统信息（来源：browser/index.html 1759-2073，原样搬运） */
import { $, el, setStatus, fmtBytes } from "./dom";
import { selected, model, currentArch, loadedDtype } from "./state";
import { switchMedia, clearMedia } from "./params";
import { drawRadar, drawTreemap, drawCtxRing } from "./charts";
import { buildApps, workMode } from "./workbench";
import { chat } from "./chat";
import { TF_READY, env } from "./tf";
import { selectModel } from "./route";

export let MODELS = [];

// ============================ 模型清单 ============================
// 家族归组：下拉按家族分 optgroup，避免左侧被 12 条长卡片吃掉
export function familyOf(m) {
  const id = (m.id || "").toLowerCase();
  if (m.type === "image-matting") return "抠图 / 分割模型";
  if (id.startsWith("qwen")) return "Qwen3.5 家族";
  if (id.startsWith("lfm2.5-vl")) return "LFM2.5-VL 视觉";
  if (id.startsWith("lfm2.5")) return "LFM2.5 文本";
  return "其他";
}

export async function loadModelList() {
  const box = $("modelSelect");
  try {
    // 体检：本页必须由自带服务（8787）打开。
    // Live Server 之类纯静态服务没有 /api/models，会回 404 的 HTML，
    // 直接 r.json() 就抛 "Unexpected token '<'"（那个 '<' 是 HTML 的尖括号），极易误诊。
    if (location.protocol === "file:" || location.port !== "8787") {
      const cur = location.protocol === "file:" ? "file:// 直接打开的文件" : (location.host || "(未知地址)");
      throw new Error(
        "当前载入方式是 " + cur + "，不是本页需要的 http://localhost:8787\n\n" +
        "原因：页面要读 E:\\SLM\\model 下的 ONNX 大文件，浏览器出于安全限制不允许网页直接读本地磁盘，" +
        "必须由自带服务代为转发；模型清单也来自 /api/models，Live Server 这类纯静态服务没有这个接口。\n\n" +
        "正确启动方式（在 E:\\SLM\\test 目录执行）：\n" +
        "    node browser/server.mjs\n" +
        "然后打开 http://localhost:8787\n\n" +
        "在 VS Code 里也可以：Ctrl+Shift+P → Run Task → 启动模型测试服务"
      );
    }
    const r = await fetch("/api/models");
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (!r.ok || !ct.includes("json")) {
      throw new Error("接口 /api/models 返回异常：HTTP " + r.status + "，Content-Type: " + (ct || "(空)") +
        "。服务可能没启动，或 8787 端口被别的程序占用。");
    }
    MODELS = (await r.json()).models;
  } catch (e) {
    box.innerHTML = "";
    const o = document.createElement("option");
    o.value = ""; o.textContent = "无法读取模型清单";
    box.appendChild(o);
    box.disabled = true;
    setStatus($("modelStatus"), "err", "无法读取模型清单：\n" + e.message);
    return;
  }

  box.innerHTML = "";
  if (!MODELS.length) {
    const o = document.createElement("option");
    o.value = ""; o.textContent = "没有登记任何模型";
    box.appendChild(o); box.disabled = true;
    return;
  }
  box.disabled = false;
  setStatus($("modelStatus"), null, "");

  const groups = new Map();
  for (const m of MODELS) {
    const fam = familyOf(m);
    if (!groups.has(fam)) groups.set(fam, []);
    groups.get(fam).push(m);
  }
  let usableCount = 0;
  for (const [fam, list] of groups) {
    const og = document.createElement("optgroup");
    og.label = fam + "（" + list.length + "）";
    for (const m of list) {
      const usable = m.enabled && m.exists;
      const o = document.createElement("option");
      o.value = m.id;
      const mods = m.modalities || [];
      const tag = !m.hasVision ? "纯文本" : (mods.includes("video") ? "视觉·视频" : "视觉");
      o.textContent = m.name + "  ·  " + tag + (usable ? "" : "（不可用）");
      o.disabled = !usable;
      if (usable) usableCount++;
      og.appendChild(o);
    }
    box.appendChild(og);
  }
  $("modelCount").textContent = usableCount + " / " + MODELS.length + " 可用";

  box.onchange = () => {
    const m = MODELS.find((x) => x.id === box.value);
    if (!m) return;
    // 下拉切模型 = 切调试台：同时把 hash 改掉，刷新后还停在这个模型的台子上
    selectModel(m, { syncHash: true });
  };

  // 默认选中第一个可用模型（真正的屏由 hash 决定，见 route()）
  const first = MODELS.find((m) => m.enabled && m.exists) || MODELS[0];
  selectModel(first);
}

// ============================ 模型能力条（可视化） ============================
export function updateTopPills() {
  const pm = $("pillModel"), pc = $("pillCtx");
  if (!pm) return;
  if (model && selected) {
    pm.textContent = selected.name + " · " + loadedDtype + " · " + $("device").value.toUpperCase();
  } else if (selected) {
    pm.textContent = selected.name + " · 未加载";
  } else {
    pm.textContent = "未选择模型";
  }
  if (pc) {
    pc.textContent = selected
      ? ((selected.ctx ? (selected.ctx >= 8192 ? Math.round(selected.ctx / 1024) + "K" : selected.ctx) + " 上下文" : "上下文 —") +
         (selected.langs ? " · " + selected.langs + " 语种" : ""))
      : "—";
  }
}

export function renderModelMeta(m) {
  const box = $("modelMeta");
  if (!box) return;
  box.innerHTML = "";
  if (!m) return;

  const cap = (txt, cls, val) => {
    const d = el("span", "cap" + (cls ? " " + cls : ""));
    d.appendChild(document.createTextNode(txt + (val != null ? " " : "")));
    if (val != null) { const b = document.createElement("b"); b.textContent = val; d.appendChild(b); }
    return d;
  };
  const modName = { text: "文本", image: "图像", video: "视频" };
  const mods = (m.modalities || []).map((x) => modName[x] || x).join(" + ");

  box.appendChild(cap(m.hasVision ? (m.hasVideoToken ? "视觉 · 原生视频" : "视觉") : "纯文本",
    m.hasVision ? "vis" : "off"));
  if (mods) box.appendChild(cap(mods));
  if (m.ctx) box.appendChild(cap("上下文", null, m.ctx >= 8192 ? Math.round(m.ctx / 1024) + "K" : String(m.ctx)));
  if (m.langs) box.appendChild(cap("语种", null, String(m.langs)));
  if (m.maxImageTokens) box.appendChild(cap("视觉上限", null, m.maxImageTokens + " tok/图"));
  if (m.arch) box.appendChild(cap(m.arch));
  box.appendChild(cap("磁盘", null, m.exists ? fmtBytes(m.total) + " · " + m.files + " 文件" : "目录缺失"));

  // 档位占用条：直观看出各量化档的相对体量
  const dts = m.dtypes || [];
  if (dts.length) {
    const wrap = el("div", "dtypebars");
    const max = Math.max(...dts.map((d) => d.bytes), 1);
    for (const d of dts) {
      const row = el("div", "dtypebar");
      row.appendChild(el("span", "nm", d.name));
      const tk = el("div", "tk");
      const i = document.createElement("i");
      i.style.width = Math.max(3, (d.bytes / max) * 100) + "%";
      tk.appendChild(i);
      row.appendChild(tk);
      row.appendChild(el("span", "sz", fmtBytes(d.bytes) + " / " + d.files + "f"));
      wrap.appendChild(row);
    }
    box.appendChild(wrap);
  }
  // 侧栏一行速览：只留"是什么模型"的最小信息量；详情（能力 chips / 档位条 / 官方用途）都在「模型信息」弹窗里。
  const mini = $("modelMetaMini");
  if (mini) {
    mini.innerHTML = "";
    const tag = m.hasVision ? (m.hasVideoToken ? "视觉 · 原生视频" : "视觉") : "纯文本";
    mini.appendChild(el("b", null, tag));
    if (m.arch) mini.appendChild(el("span", null, m.arch));
    if (m.ctx) mini.appendChild(el("span", null, (m.ctx >= 8192 ? Math.round(m.ctx / 1024) + "K" : m.ctx) + " ctx"));
    mini.appendChild(el("span", null, m.exists ? fmtBytes(m.total) + " · " + m.files + " 文件" : "目录缺失"));
    mini.appendChild(el("span", null, (m.dtypes || []).length + " 个量化档"));
  }
  updateTopPills();
}

// ============================ 跟随模型切换能力 ============================
// 一个模型能用什么，完全由它的实际文件决定：
//   - 量化档：磁盘上真实存在哪些档，就只列哪些（绝不写死列表）
//   - 媒体输入：只有带 vision_encoder 的模型才能选图/视频
//   - 侧重：来自 models.json 里抄录的官方模型卡
export function applyModel(m) {
  if (!m) return;
  renderModelMeta(m);     // 能力条 + 档位占用条 + 顶栏胶囊
  renderDtypes(m);
  renderFocus(m);
  applyModalities(m);
  // 换模型 → 雷达、体量图高亮、上下文环（窗口大小变了）都要跟着重画
  drawRadar(); drawTreemap(); drawCtxRing();
  // 「思考模式」那条风险提示是带模型名的（"Qwen3.5 这种尺寸…"），换模型必须重算，
  // 否则会在别的模型上留着上一条模型的建议。
  if ($("thinkWarn")) setStatus($("thinkWarn"), null, "");
  if ($("thinking") && $("thinking").checked) $("thinking").dispatchEvent(new Event("change"));
}

export function renderDtypes(m) {
  const sel = $("dtype");
  const list = m.dtypes || [];
  sel.innerHTML = "";
  if (!list.length) {
    const o = document.createElement("option");
    o.value = "";
    o.textContent = "（onnx/ 目录下没有可识别的档）";
    sel.appendChild(o);
    sel.disabled = true;
    $("dtypeSize").textContent = "";
    $("dtypeHint").textContent = "这个模型的 onnx/ 目录里没扫到 .onnx 文件，无法加载。";
    return;
  }
  for (const d of list) {
    const o = document.createElement("option");
    o.value = d.name;
    o.textContent = d.name + "  ·  " + fmtBytes(d.bytes) + "  ·  " + d.files + " 文件";
    sel.appendChild(o);
  }
  sel.disabled = false;
  sel.value = list[0].name;
  const paintSize = () => {
    const d = list.find((x) => x.name === sel.value);
    $("dtypeSize").textContent = d ? fmtBytes(d.bytes) + " / " + d.files + " 文件" : "";
  };
  paintSize();
  sel.onchange = paintSize;
  $("dtypeHint").textContent = list.length === 1
    ? "本模型磁盘上只有 1 个档位，没有可切换的余地。"
    : "共 " + list.length + " 个档位可选。";
}

export function renderFocus(m) {
  // focusCard 已在「页面减重」时从侧栏移除（内容搬进「模型信息」弹窗），
  // 所以这里不能再无条件写 card.hidden —— 元素没了，$() 返回 null。
  const card = $("focusCard"), box = $("focusBox");
  if (card) card.hidden = false;
  box.innerHTML = "";

  box.appendChild(el("div", "focus-focus", m.focus || "(该模型未登记定位描述)"));

  const meta = el("div", "focus-meta");
  const modName = { text: "文本", image: "图像", video: "视频" };
  const mods = (m.modalities || []).map((x) => modName[x] || x);
  meta.appendChild(el("span", "chip n", mods.join(" + ") || "—"));
  if (m.ctx) meta.appendChild(el("span", "chip n", (m.ctx >= 8192 ? Math.round(m.ctx / 1024) + "K" : m.ctx) + " 上下文"));
  if (m.langs) meta.appendChild(el("span", "chip n", m.langs + " 语种"));
  if (m.maxImageTokens) meta.appendChild(el("span", "chip n", "≤" + m.maxImageTokens + " tok/图"));
  if (m.arch) meta.appendChild(el("span", "chip n", m.arch));
  box.appendChild(meta);

  if (m.good && m.good.length) {
    box.appendChild(el("div", "focus-lab", "官方推荐用途"));
    const c = el("div", "chips");
    for (const g of m.good) c.appendChild(el("span", "chip g", g));
    box.appendChild(c);
  }
  if (m.bad && m.bad.length) {
    box.appendChild(el("div", "focus-lab", "不建议 / 本机踩坑"));
    const c = el("div", "chips");
    for (const b of m.bad) c.appendChild(el("span", "chip b", b));
    box.appendChild(c);
  }
  if (m.note) {
    box.appendChild(el("div", "focus-lab", "备注"));
    box.appendChild(el("div", "dim", m.note));
  }
}

// 媒体区可用性完全跟随模型
export function applyModalities(m) {
  const vis = !!(m && m.hasVision);
  const isMatting = m && m.type === "image-matting";
  $("segImage").disabled = !vis || !!isMatting;
  $("segVideo").disabled = !vis || !!isMatting;
  $("mediaState").textContent = isMatting
    ? "抠图模型 · 请在「抠图 / 透明 PNG」面板上传图片"
    : !vis
      ? "纯文本模型 · 不可用"
      : (m.hasVideoToken ? "视觉模型 · 原生支持视频" : "视觉模型 · 视频走抽帧");

  if (isMatting) {
    switchMedia("image");
    clearMedia();
    $("frameHint").textContent = "抠图模型只在「抠图 / 透明 PNG」面板接收单张图片，不走对话的多图输入。";
    return;
  }
  if (!vis) {
    switchMedia("image");
    clearMedia();
    $("frameHint").textContent = "纯文本模型没有视觉塔，无法接收图像或视频。";
    return;
  }
  $("frameHint").textContent = m.hasVideoToken
    ? "该模型 config 里带 video_token_id（原生支持视频，fps=2、最多 768 帧），但本版 transformers.js 的 processor 只实现了图像分支（_call(text, images)，无 video 参数），所以本页统一用等间隔抽帧当多图送入。多图在本页已实测可用（Qwen 走 qwenMultiImageInputs 补丁）。"
    : "该模型没有视频处理器，视频只能按等间隔抽帧、当作多张图片送入（Liquid 官方那个实时视频字幕 demo 也是逐帧做的）。多图在本页已实测可用。";
}

// ============================ 系统信息 ============================
export function refreshSysInfo() {
  const box = $("sysInfo");
  const items = [];
  items.push(["模型", selected ? selected.id : "未选择"]);
  const modTxt = selected
    ? (selected.hasVision
        ? "文本 + 图像" + (selected.hasVideoToken ? " + 视频（抽帧）" : " + 视频（逐帧）")
        : "纯文本")
    : "—";
  items.push(["模态", modTxt]);
  items.push(["架构", currentArch || "—"]);
  // 模型台：这台页面是按 selected 现装的，这里如实报出来，便于对照"换模型 = 换面板"
  items.push(["调试台", workMode
    ? workMode.t + "（" + (selected ? buildApps(selected).length : 0) + " 个面板）"
    : "—"]);
  items.push(["可用档位", (selected && selected.dtypes && selected.dtypes.length)
    ? selected.dtypes.map((d) => d.name).join(" / ") : "—"]);
  items.push(["已载入", model ? loadedDtype + " / " + $("device").value.toUpperCase() : "否"]);
  items.push(["对话轮数", String(chat ? chat.filter((t) => t.role === "user").length : 0)]);
  items.push(["CPU 线程", String(navigator.hardwareConcurrency || "?")]);
  items.push(["ONNX 线程", TF_READY ? String(env.backends.onnx.wasm.numThreads) : "—"]);
  if (performance.memory) {
    items.push(["JS 堆", fmtBytes(performance.memory.usedJSHeapSize) + " / " + fmtBytes(performance.memory.jsHeapSizeLimit)]);
  }
  if (navigator.gpu) {
    items.push(["WebGPU", "可用"]);
  } else {
    items.push(["WebGPU", "不可用"]);
  }
  box.innerHTML = "";
  for (const [k, v] of items) {
    const d = el("div", "kv-item");
    d.appendChild(el("div", "k", k));
    d.appendChild(el("div", "v", v));
    box.appendChild(d);
  }
  updateTopPills();
}
