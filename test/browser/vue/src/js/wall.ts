// @ts-nocheck
/* 索引墙：家族筛选 / 能力筛选 / 搜索 / 卡片（来源：browser/index.html 5196-5381，原样搬运）
   注：5283-5290 那段「if ($("wallSearch")) oninput/onkeydown」是顶层副作用，已移到 boot.ts。
   为了不让 wallQ 变成裸露的可变导出，这里给出 setWallQuery(q) —— boot 用它把搜索框接回本模块。 */
import { $, el, fmtBytes } from "./dom";
import { MODELS, familyOf } from "./models";
import { buildApps, pickWorkMode } from "./workbench";
import { navToModel } from "./route";
import { selected } from "./state";

let wallFam = "all", wallCap = "all", wallQ = "";

// "能做什么"的判定全部复用装配逻辑（buildApps），
// 这样筛选结果和进页面后真实装出来的面板一定一致，不会出现两套标准。
const WALL_CAPS = [
  { k: "all", t: "全部" },
  { k: "vision", t: "能看图", test: (m) => !!m.hasVision },
  { k: "video", t: "能看视频", test: (m) => !!(m.hasVideoToken || (m.modalities || []).includes("video")) },
  { k: "caption", t: "实时字幕", test: (m) => buildApps(m).some((a) => a.k === "caption" && !a.warn) },
  { k: "tool", t: "能调工具", test: (m) => buildApps(m).some((a) => a.k === "tool" && !a.warn) },
  { k: "long", t: "长上下文", test: (m) => buildApps(m).some((a) => a.k === "long" && !a.warn) },
];

// 搜索框输入 → 重建索引墙（boot.ts 把 #wallSearch 的 input / Esc 接到这里）
export function setWallQuery(q) {
  wallQ = q || "";
  buildIndexWall();
}

function famOrder(f) {
  const i = ["Qwen3.5 家族", "LFM2.5-VL 视觉", "LFM2.5 文本", "其他"].indexOf(f);
  return i < 0 ? 99 : i;
}

function wallFamilies() {
  return [...new Set(MODELS.map((m) => familyOf(m)))].sort((a, b) => famOrder(a) - famOrder(b));
}

function wallMatch(m) {
  if (wallFam !== "all" && familyOf(m) !== wallFam) return false;
  if (wallCap !== "all") {
    const c = WALL_CAPS.find((x) => x.k === wallCap);
    if (c && c.test && !c.test(m)) return false;
  }
  if (wallQ) {
    const hay = [m.name, m.arch, m.focus, (m.good || []).join(" "), (m.modalities || []).join(" ")]
      .join(" ").toLowerCase();
    if (!hay.includes(wallQ.toLowerCase())) return false;
  }
  return true;
}

function buildWallFilter() {
  const famBox = $("famBtns"), capBox = $("capBtns");
  if (!famBox || !capBox) return;

  const fams = ["all", ...wallFamilies()];
  famBox.innerHTML = "";
  for (const k of fams) {
    const n = k === "all" ? MODELS.length : MODELS.filter((m) => familyOf(m) === k).length;
    const b = el("button", "fbtn" + (wallFam === k ? " on" : ""));
    b.type = "button";
    b.title = k === "all" ? "不按家族过滤" : "只看 " + k;
    b.appendChild(document.createTextNode(k === "all" ? "全部" : k));
    b.appendChild(el("u", null, n));
    b.onclick = () => { wallFam = k; buildIndexWall(); };
    famBox.appendChild(b);
  }

  capBox.innerHTML = "";
  for (const c of WALL_CAPS) {
    const n = c.k === "all" ? MODELS.length : MODELS.filter((m) => c.test(m)).length;
    const b = el("button", "fbtn" + (wallCap === c.k ? " on" : ""));
    b.type = "button";
    b.title = c.k === "all" ? "不按能力过滤" : "只看 " + (n ? "能做「" + c.t + "」的模型" : "—— 当前没有模型能做这个");
    b.appendChild(document.createTextNode(c.t));
    b.appendChild(el("u", null, n));
    if (!n) {
      // 一个都没有的能力直接灰掉，免得点进去空手
      b.disabled = true;
      b.style.opacity = ".4";
      b.style.cursor = "not-allowed";
    } else {
      b.onclick = () => { wallCap = c.k; buildIndexWall(); };
    }
    capBox.appendChild(b);
  }
}

function paintWallSub(n) {
  const node = $("wallSub");
  if (!node) return;
  const usable = MODELS.filter((m) => m.enabled && m.exists).length;
  const filtered = wallFam !== "all" || wallCap !== "all" || !!wallQ;
  node.textContent = filtered
    ? "筛出 " + n + " / " + MODELS.length + " 个模型（可用档位 " + usable +
      " 个）—— 每张卡右下角的按钮写着它最擅长什么，点进去调试台就是按这个装的"
    : "共登记 " + MODELS.length + " 个模型，其中 " + usable +
      " 个可用 —— 每张卡右下角的按钮写着它最擅长什么，点进去调试台就是按这个装的";
}

export function buildIndexWall() {
  const grid = $("indexGrid");
  if (!grid) return;
  buildWallFilter();
  grid.innerHTML = "";

  const shown = MODELS.filter(wallMatch);
  const groups = new Map();
  for (const m of shown) {
    const f = familyOf(m);
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f).push(m);
  }
  const keys = [...groups.keys()].sort((a, b) => famOrder(a) - famOrder(b));

  for (const fam of keys) {
    const list = groups.get(fam);
    const block = el("div", "fam-block");
    const h = el("div", "fam-head");
    h.appendChild(document.createTextNode(fam));
    h.appendChild(el("span", "cnt", "× " + list.length));
    block.appendChild(h);
    const g = el("div", "mgrid");
    for (const m of list) g.appendChild(buildModelCard(m));
    block.appendChild(g);
    grid.appendChild(block);
  }

  if (!shown.length) {
    const none = el("div", "wall-none");
    none.appendChild(el("div", null, "这个组合下一个模型都没有。"));
    none.appendChild(el("div", null, "换个家族，或把「能做什么」切回「全部」。"));
    const back = el("button", "fbtn on", "清空全部筛选条件");
    back.type = "button";
    back.style.marginTop = "12px";
    back.onclick = () => {
      wallFam = "all"; wallCap = "all"; wallQ = "";
      if ($("wallSearch")) $("wallSearch").value = "";
      buildIndexWall();
    };
    none.appendChild(back);
    grid.appendChild(none);
  }
  paintWallSub(shown.length);
}

function buildModelCard(m) {
  const usable = !!(m.enabled && m.exists);
  const btn = el("button", "mcard" + (usable ? "" : " off") + (selected && selected.id === m.id ? " cur" : ""));
  btn.type = "button";
  btn.disabled = !usable;

  // 主用途徽章：不点进去也能看出"这张卡进去会装出一套什么面板"
  const main = pickWorkMode(m);
  const badge = el("div", "badge" + (main.warn ? " w" : ""), main.t);
  badge.title = main.warn
    ? "主用途「" + main.t + "」对应的面板被官方原文标了坑，已降级为次要能力"
    : "这台调试台的主用途就是「" + main.t + "」";
  btn.appendChild(badge);

  btn.appendChild(el("div", "t", m.name));

  const modName = { text: "文本", image: "图像", video: "视频" };
  const mods = (m.modalities || []).map((x) => modName[x] || x).join(" / ");
  btn.appendChild(el("div", "sub", "主用途 " + main.t + " · " + (mods || "—") +
    " · " + (m.ctx ? (m.ctx >= 8192 ? Math.round(m.ctx / 1024) + "K" : m.ctx) + " ctx" : "ctx —") +
    (m.langs ? " · " + m.langs + " 语" : "")));

  const apps = buildApps(m);
  const tags = el("div", "tags");
  tags.appendChild(el("i", m.hasVision ? "v" : null,
    !m.hasVision ? "纯文本"
      : (m.hasVideoToken || (m.modalities || []).includes("video")) ? "视觉·视频" : "视觉"));
  // 除 chat 之外的"特色面板"最多列 4 个
  for (const a of apps.filter((x) => x.k !== "chat").slice(0, 4)) tags.appendChild(el("i", "k", a.t));
  btn.appendChild(tags);

  const foot = el("div", "foot");
  foot.appendChild(el("span", null, (m.arch || "—") +
    (m.exists ? " · " + fmtBytes(m.total) + " · " + m.files + "f" : " · 目录缺失")));
  btn.appendChild(foot);

  // 整宽 CTA：把"这张卡能点"做成一条按钮，而不是角落里的四个小字
  const cta = el("div", "cta", usable ? "进入「" + main.t + "」调试台" : "暂时进不去");
  btn.appendChild(cta);

  if (usable) btn.onclick = () => navToModel(m.id);
  else btn.title = "模型目录缺失或未启用（models.json 里 enabled=false 或磁盘上没这个目录）";
  return btn;
}
