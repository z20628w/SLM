// @ts-nocheck
/* 官方推荐用途 → 一键预设（来源：browser/index.html 4689-4845，原样搬运）
   CAP_PROMPT 从 caption.ts 导入（它是「实时画面字幕」这条预设与字幕台本体共用的同一句提示词，
   必须只有一处真相 —— 原来 4561 行的那份定义在单文件里就在本段紧上方，现在由 caption.ts 提供）。 */
import { $, el, setStatus } from "./dom";
import { paintGuide, jumpTo } from "./guide";
import { CAP_PROMPT } from "./caption";

// 每条规则命中 good 里的原文才会出现，所以纯文本模型拿不到图像类预设。
const PRESET_RULES = [
  {
    k: "caption", re: /实时|字幕|直播/, t: "实时画面字幕", d: "逐帧描述画面，只吐一行字幕",
    needVision: true, max: 64, temp: 0, think: false,
    prompt: CAP_PROMPT,
    hint: "已备好字幕台的提问。往上滚到主区的「实时画面字幕台」，点「打开摄像头」或「用本地视频当信号源」即可。",
  },
  {
    k: "detect", re: /目标检测|bbox|检测|定位|框/i, t: "目标检测 / 视觉定位", d: "输出 0~1 归一化 bbox + 标签的 JSON",
    needVision: true, max: 320, temp: 0, think: false,
    prompt: '找出图中所有主要物体，用 JSON 输出：[{"label":"物体名","bbox":[x1,y1,x2,y2]}]，坐标用 0~1 归一化。只输出 JSON，不要解释。',
    hint: "记得先用「媒体输入 → 图片」喂一张图再点开始推理。",
  },
  {
    k: "ocr", re: /OCR|文档|图表|票据|票据/i, t: "OCR / 文档解析", d: "抄录全部文字并按阅读顺序排好",
    needVision: true, max: 768, temp: 0, think: false,
    prompt: "把图中的所有文字按阅读顺序完整抄录出来，保留原有换行；如果是表格，请用 Markdown 表格重建。不要翻译，不要总结。",
  },
  {
    // 注意别写成 /多语言|语种|语言/：那样 LFM2.5-1.2B-Base 的 good
    // 「语言/领域专属助手的微调起点」会被误命中，给纯文本基座配出一个图像预设。
    k: "multilang", re: /多语言|多语|语种/i, t: "多语言对照", d: "同一张图用多种语言分别描述",
    needVision: true, max: 384, temp: 0, think: false,
    prompt: "请分别用中文、英文、日文描述这张图片，三种语言各一段，段间空一行。",
  },
  {
    // 别写成 /图像/ 了事：LFM2.5-VL-1.6B 的 good 里「高分辨率图像（原生 512×512…）」
    // 讲的是分辨率不是任务，会凭空配出一个"图像描述"预设。
    k: "vqa", re: /图像描述|图像问答|图像理解|视觉理解|多图/i, t: "图像描述 / 视觉问答", d: "对单图或多图做描述与问答",
    needVision: true, max: 320, temp: 0, think: false,
    prompt: "详细描述这张图片里的内容：主体、场景、颜色、以及画面里出现的文字。",
  },
  {
    k: "tool", re: /工具调用|智能体|agent/i, t: "工具调用", d: "给 tools 定义，看它怎么发调用",
    max: 320, temp: 0, think: true, tools: true,
    prompt: "北京今天天气怎么样？需要的话请调用工具查询。",
  },
  {
    k: "struct", re: /结构化|抽取|JSON/i, t: "结构化抽取", d: "自由文本 → JSON",
    max: 384, temp: 0, think: false,
    prompt: "把下面这段文本抽成 JSON（字段名自定，尽量完整、字段值原样保留）：\n\n" +
      "李明，男，1990 年 3 月生，现居杭州。订单号 A30912，共 3 件商品，合计 ¥268.00，2026-10-09 发货。\n\n只输出 JSON。",
  },
  {
    k: "longctx", re: /RAG|长上下文/i, t: "长上下文 / RAG", d: "把长资料塞进上下文再提问",
    max: 512, temp: 0, think: true,
    prompt: "下面是一段资料，读完后回答问题。\n\n【资料】\n（把长文粘到这里）\n\n【问题】这段资料的核心结论是什么？请只依据资料回答。",
  },
  {
    k: "reason", re: /推理链|数学|竞赛|思考/i, t: "需要推理链的任务", d: "打开思考模式做一道题",
    max: 512, temp: 0, think: true,
    prompt: "池塘里的荷叶每天面积翻一倍，第 48 天正好铺满整个池塘。请问铺满一半是第几天？说明理由。",
  },
  {
    k: "write", re: /写作|创意|长文/i, t: "写作 / 长文生成", d: "放开温度写一段",
    max: 640, temp: 0.7, think: false,
    prompt: "以「清晨的码头」为题写一段 200 字左右的短文，要求画面感强、少用形容词堆砌。",
  },
  {
    k: "base", re: /微调|训练|后训练|私有数据/i, t: "基座续写对照", d: "未对齐基座不会「回答」，只会「续写」",
    max: 160, temp: 0.7, think: false,
    prompt: "人工智能的未来是",
    hint: "这是基座模型（未做指令对齐），它对上面这句话只会续写、不会回答 —— 这正是它作为对照组的意义。",
  },
  {
    k: "lowlat", re: /低延迟|实时档|极低延迟/i, t: "极低延迟短回答", d: "把预算压到最小看首字延迟",
    max: 32, temp: 0, think: false,
    prompt: "用不超过 15 个字回答：你能做什么？",
  },
];

export function buildPresets(m) {
  const box = $("presetList");
  if (!box) return;
  box.innerHTML = "";
  const good = m.good || [];
  const seen = new Set();
  const list = [];
  // 「官方原文」那句引文：拿该条规则的正则去 good 里捞第一条命中的
  // （和改造前的取法完全一致，所以卡片路径与回退路径显示出来的文字一样）。
  const quoteFor = (r) => good.find((g) => r.re && r.re.test(g)) || "(由能力卡指定)";

  const onCard = m.cap && Array.isArray(m.cap.presets) && m.cap.presets.length;
  if (onCard) {
    // 卡片明说了要哪几条、顺序如何 —— 精确，不再靠正则猜（正则只用来取那句引文）。
    for (const k of m.cap.presets) {
      const r = PRESET_RULES.find((x) => x.k === k);
      if (!r) { console.warn("[buildPresets] 卡片里的预设 key「" + k + "」不存在（模型 " + m.id + "），已跳过。"); continue; }
      if (seen.has(r.t)) continue;
      seen.add(r.t);
      list.push({ r, from: quoteFor(r) });
    }
  } else {
    // 没有卡片 → 沿用改造前那套"正则猜"，顺序跟着 good 原文的先后。
    for (const g of good) {
      for (const r of PRESET_RULES) {
        if (!r.re.test(g) || seen.has(r.t)) continue;
        seen.add(r.t);
        list.push({ r, from: g });
      }
    }
  }
  if (!list.length) {
    box.appendChild(el("div", "empty", m.type === "image-matting"
      ? "抠图模型不使用对话预设，请到「抠图 / 透明 PNG」面板上传图片。"
      : "该模型没有登记任何官方推荐用途，只能手写提问。"));
    return;
  }
  for (const { r, from } of list) {
    const b = el("button", "preset");
    b.type = "button";
    if (r.needVision && !m.hasVision) b.disabled = true;
    b.appendChild(el("b", null, r.t));
    b.appendChild(el("span", null, "官方原文：「" + from + "」 · " + r.d));
    b.onclick = () => applyPreset(m, r);
    box.appendChild(b);
  }
}

function applyPreset(m, r) {
  const st = $("presetStatus");
  if (r.needVision && !m.hasVision) {
    setStatus(st, "warn", "「" + r.t + "」需要图像输入，但 " + m.name + " 没有视觉塔（纯文本模型）。");
    return;
  }
  if (r.max) { $("maxTokens").value = r.max; $("vMax").textContent = r.max; }
  if (r.temp != null) {
    $("temperature").value = r.temp;
    $("vTemp").textContent = r.temp === 0 ? "0 贪心" : Number(r.temp).toFixed(2);
  }
  if (r.repPen != null) {
    $("repPen").value = r.repPen;
    $("vRepPen").textContent = Number(r.repPen) === 1 ? "1.00 关" : Number(r.repPen).toFixed(2);
  }
  $("thinking").checked = !!r.think;
  // 预设会连带改「思考模式」与预算（tool / longctx / reason 这几条预设是开思考的），
  // 所以要让那条风险提示跟着重算一次 —— 否则会显示上一个状态留下的旧文案。
  $("thinking").dispatchEvent(new Event("change"));
  if (r.tools) $("btnToolSample").click();
  else $("tools").value = "";
  $("prompt").value = r.prompt;
  $("prompt").focus();
  setStatus(st, "ok", "已填入「" + r.t + "」：" +
    (r.max ? "max_tokens=" + r.max + " · " : "") +
    (r.temp != null ? "temperature=" + r.temp + " · " : "") +
    "思考=" + (r.think ? "开" : "关") +
    (r.tools ? " · 已填工具定义" : "") + "。");
  // 内容是直接写进 .value 的，不会触发 input 事件，
  // 所以步骤条 ② 和「开始推理」的原因条必须手动刷一次，否则会停在"还没输入"。
  paintGuide();
  // 内容已经落到输入框里了，把这张卡收起来；顺手把侧栏滚到「开始推理」并闪一下，
  // 不然用户在侧栏最底下点完，还得自己找按钮在哪。
  const pc = $("presetCard");
  if (pc) pc.open = false;
  jumpTo("btnRun");
  if (r.hint) setStatus($("runStatus"), "info", r.hint);
}
