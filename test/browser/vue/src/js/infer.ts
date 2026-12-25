// @ts-nocheck
/* 推理核心（来源：browser/index.html 3580-3849，原样搬运）
   buildChatMLConversation / parseTools / qwenMultiImageInputs / runInference。

   与单文件版的差异：tStart 归属本模块并 export（charts.ts 的 drawPipe 要读它算耗时）；
   多写者状态（activeInterrupter / lastGenOpts / lastLoop / lastTruncated / lastTokenAt）
   改走 state.ts 的 setter；M / tokenStamps 是 charts.ts 导出的活对象，本模块直接改属性或 push。 */
import { $ } from "./dom";
import {
  processor, isVLM, model, stopRequested,
  getTokenizer, isLiquid,
  setActiveInterrupter, setLastGenOpts, setLastLoop, setLastTruncated, setLastTokenAt,
  detectLoop,   // 复读回路判定：token 回调里每个 token 都要调（漏了会在回调里 ReferenceError）
} from "./state";
import { TextStreamer, Tensor, cat, InterruptableStoppingCriteria } from "./tf";
import {
  M, tokenStamps, queueMetrics, computeTps, drawPipe, drawJitter, drawCtxRing,
} from "./charts";
import { resetParser, feed, endParser } from "./stream";
import { refreshSysInfo } from "./models";

// 导出：charts.ts 的 drawPipe 要读它算耗时（ES 模块活绑定，读到的永远是最新值）
export let tStart = 0;
let tFirst = 0;

// 兜底 ChatML（多轮版）：Liquid 的 chat template 含 {% generation %}，minijinja 解析不了，
// 需要手工拼。注意每轮图片标记数 = 该轮图片数（Lfm2VlProcessor 按标记逐个消费 image_sizes，
// 标记数与图片总数不一致会抛 "Number of tokens and features do not match"）。
function buildChatMLConversation(messages) {
  let s = "";
  for (const m of messages) {
    s += "<|im_start|>" + m.role + "\n";
    for (const part of m.content) {
      s += part.type === "image" ? "<image>" : (part.text || "");
    }
    s += "<|im_end|>\n";
  }
  return s + "<|im_start|>assistant\n";
}

function parseTools() {
  const raw = $("tools").value.trim();
  if (!raw) return null;
  try {
    const t = JSON.parse(raw);
    return Array.isArray(t) && t.length ? t : null;
  } catch (e) {
    throw new Error("工具定义的 JSON 解析失败：" + e.message);
  }
}

// ---------------------------------------------------------------------------
// Qwen 家族多图补丁（实测确认的必要 workaround）
// ---------------------------------------------------------------------------
// 事实：transformers.js 4.2.0 里 Qwen2VLProcessor（被 2.5VL / 3VL 全继承）配套的
//   Qwen2VLImageProcessor._call() **只支持单图**——它把多张图当成「批维」丢给基类，
//   而最后一行写死 image_grid_thw = new Tensor('int64', [grid_t, grid_h, grid_w], [1, 3])，
//   永远只有 1 条 grid。于是文本里第 2 个 <|image_pad|> 找不到对应 grid，
//   在 model.generate() 之前就抛 `Cannot read properties of undefined (reading 'reduce')`。
//   （Liquid 的 Lfm2VlProcessor 没有这个问题，多图原生可用。）
//
// 补法：逐张图单独跑 image_processor，再把 pixel_values 沿 dim0 拼接、image_grid_thw 堆成 [N,3]，
//   并手工把 prompt 里的 <|image_pad|> 逐个展开成 grid_t*grid_h*grid_w / merge_size² 个占位符。
//   实测：0.8B 喂「红/蓝」两图 → 输出「这两张图分别是粉色和蓝色」，顺序正确。
async function qwenMultiImageInputs(proc, imgs, promptText) {
  const ip = proc.image_processor;
  const parts = [];
  for (const im of imgs) parts.push(await ip([im]));

  const pixel_values = cat(parts.map((p) => p.pixel_values), 0);
  const grids = parts.map((p) => Array.from(p.image_grid_thw.data, Number)); // 每张 -> [t, h, w]
  const image_grid_thw = new Tensor("int64", grids.flat(), [grids.length, 3]);

  // 两阶段替换：先把每个 <|image_pad|> 换成同数量的 <|placeholder|>，最后统一换回来。
  // （不能直接把 <|image_pad|> 换成更多 <|image_pad|>，否则 while 会反复吃到自己展开出来的那些。）
  const merge = (ip.config.merge_size || 2) ** 2;
  let i = 0;
  let t = promptText;
  while (t.includes("<|image_pad|>")) {
    const prod = grids[i++].reduce((a, b) => a * b, 1);
    t = t.replace("<|image_pad|>", "<|placeholder|>".repeat(Math.max(1, Math.floor(prod / merge))));
  }
  t = t.replaceAll("<|placeholder|>", "<|image_pad|>");

  return { ...proc.tokenizer(t), pixel_values, image_grid_thw };
}

async function runInference(opts) {
  const { text, images, maxTokens, temperature, topP, thinking, tools, onToken, silent, hud, history, repPen } = opts;
  const tk = getTokenizer();

  // ★「不进对话流」和「不刷遥测面板」本来是两件不相干的事，以前被 silent 一个开关一起关掉了。
  //   后果：实时画面字幕每帧跑一次 silent 推理，M 里的 prompt/gen/tps/ttft 明明一直在更新，
  //   却没有任何一处去重绘 —— 右侧仪表 / 曲线 / 抖动 / 阶段时序 / 占用环**全程定格**，
  //   表现就是"字幕在出，但遥测不动"。见 README 6.28。
  //   现在拆开：hud 单独控制"要不要刷面板"，不传时仍与 silent 反向 —— 普通调用方行为完全不变。
  const paint = hud === undefined ? !silent : !!hud;

  // images 是 RawImage[]：0 张=纯文本，1 张=单图，N 张=多图或视频抽帧
  const imgList = Array.isArray(images) ? images.filter(Boolean) : (images ? [images] : []);
  const content = imgList.length
    ? [...imgList.map(() => ({ type: "image" })), { type: "text", text }]
    : [{ type: "text", text }];

  // ---------- 多轮上下文 ----------
  // history 是之前的对话轮（每轮自带自己的图片）。全部按原顺序拼成 messages，
  // 图片 token 与图片张数的对应关系是"按出现顺序"的，所以这里的顺序必须严格一致。
  const hist = Array.isArray(history) ? history : [];
  const messages = [];
  for (const t of hist) {
    const imgs = t.images || [];
    const c = imgs.length
      ? [...imgs.map(() => ({ type: "image" })), { type: "text", text: t.text || "" }]
      : [{ type: "text", text: t.text || "" }];
    messages.push({ role: t.role, content: c });
  }
  messages.push({ role: "user", content });
  // 本次要送进 vision encoder 的全部图片（历史 + 本轮），顺序 = prompt 里占位符顺序
  const allImages = [...hist.flatMap((t) => t.images || []), ...imgList];

  let promptText;
  try {
    const tplOpts = { add_generation_prompt: true, tokenize: false };
    if (tools && tools.length) tplOpts.tools = tools;
    // enable_thinking 仅 Qwen3.5 模板识别；Liquid 模板没有该变量，传了也无害
    tplOpts.enable_thinking = !!thinking;
    promptText = processor
      ? processor.apply_chat_template(messages, tplOpts)
      : tk.apply_chat_template(messages, tplOpts);
  } catch (e) {
    // Liquid 的模板含 {% generation %}，minijinja 不认，兜底手拼 ChatML（多轮版）
    promptText = buildChatMLConversation(messages);
  }

  // Liquid 保险丝：无论模板还是兜底产出，<image> 标记数必须与**总图片数**一致，
  // 否则 Lfm2VlProcessor 会因标记数不足抛 tokens/features 不匹配（视频抽帧场景实测踩过）。
  if (isLiquid() && allImages.length) {
    const nMarkers = promptText.split("<image>").length - 1;
    if (nMarkers !== allImages.length) promptText = buildChatMLConversation(messages);
  }

  // 关键：两个家族 processor 参数顺序相反，但都接受 RawImage[] 数组（多图 / 视频抽帧同一条路）
  //   Qwen3.5 : _call(text, images)   —— 但**多图**必须走 shim，见 qwenMultiImageInputs()
  //   LFM2-VL : _call(images, text)   —— 多图原生可用
  const imgsArg = allImages.length ? allImages : null;
  let inputs;
  if (!isVLM) {
    inputs = await tk(promptText, { return_tensors: "pt" });
  } else if (isLiquid()) {
    // Liquid 无图（纯文本）时不能把 null 传给 processor：Lfm2VlProcessor 的
    // image_processor 会把 null 包成 [null] 再读 image.size，直接抛
    // "Cannot read properties of null (reading 'size')"。
    inputs = allImages.length
      ? await processor(imgsArg, promptText)
      : await processor.tokenizer(promptText, { return_tensors: "pt" });
  } else if (allImages.length > 1) {
    inputs = await qwenMultiImageInputs(processor, allImages, promptText);
  } else {
    inputs = await processor(promptText, imgsArg);
  }

  const inputLen = inputs.input_ids.dims[1];
  M.prompt = inputLen;
  if (paint) queueMetrics();

  // 初始状态判定：prompt 结尾若含未闭合的 <think>，说明思考区已由模板打开（Qwen 开思考时就是如此）
  const tail = promptText.slice(-400).toLowerCase();
  const lo = tail.lastIndexOf("<think>"), lc = tail.lastIndexOf("</think>");
  const initialInThink = lo >= 0 && lo > lc;
  if (!silent) resetParser(initialInThink);

  let seen = 0;
  let genCount = 0;
  // 第一次回调是否夹带了整段 prompt（正常情况下不会，见下面注释）。null = 还没收到过回调。
  let seenBase = null;
  tStart = performance.now();

  // 复读回路自动掐断（README 6.30）：token 回调里持续盯着生成序列，
  // 一旦 detectLoop() 报回路，立刻 interrupt —— InterruptableStoppingCriteria 会让
  // generate 在**下一次**前向之后真正停下来（比「停止」按钮的老实现干净，那个只是不喂解析器）。
  let loopGuard = null;
  const loopOn = $("chkLoop") ? $("chkLoop").checked : true;
  if (loopOn && InterruptableStoppingCriteria) {
    loopGuard = { ids: [], fired: false, at: 0, period: 0, interrupter: new InterruptableStoppingCriteria() };
    setActiveInterrupter(loopGuard.interrupter);
  }

  const streamer = new TextStreamer(tk, {
    skip_prompt: true,
    skip_special_tokens: false,
    callback_function: (piece) => {
      if (stopRequested) return;
      if (!silent) feed(piece);
    },
    token_callback_function: (tokens) => {
      // ★ 计数的口径。（这里以前是 `genCount = Math.max(0, seen - inputLen)`，是个真 bug。）
      //   那个写法假定"回调会先把整段 prompt 送一遍"。但上面的 TextStreamer 是
      //   skip_prompt: true —— transformers.js 遇到它会把**第一次 put 整个跳过、连回调都不调**，
      //   所以 seen 里从来只有【生成】的 token，减掉 inputLen 等于凭空扣掉一截。
      //   危害随 prompt 长度放大：
      //     · 单轮短提问（prompt≈17 token，生成 50+）→ 只是 HUD 慢半拍，看不出来；
      //     · 多轮对话（prompt 比输出还长）→ genCount 永远 ≤ 0：
      //       M.ttft 恒为 null、M.tps 恒为 0、tokenStamps 恒为空 ——
      //       整个 HUD（吞吐遥测 / token 间隔抖动 / 解码速度）看起来就是"死了"，
      //       而正文其实一直在正常流。实测 qwen3.5-0.8b：第 2 轮 prompt=81 token、
      //       第 3 轮 prompt=133 token，每轮生成 40 token → 全程 HUD 一动不动。
      //   现在只在"第一次回调的长度恰好等于 inputLen"时才认定它夹带了 prompt 并扣除；
      //   正常情况（只给生成 token）不扣。
      if (seenBase === null) seenBase = tokens.length === inputLen ? tokens.length : 0;
      seen += tokens.length;
      genCount = Math.max(0, seen - seenBase);
      // 复读检测：只看【生成】的 token。首回调可能夹带整段 prompt（seenBase > 0 时），
      // 那段尾巴是 ChatML 头不会成环，跟着进 ids 也无妨；阈值用 genCount 兜底。
      if (loopGuard && !loopGuard.fired) {
        for (let i = 0; i < tokens.length; i++) loopGuard.ids.push(tokens[i]);
        if (genCount > 24) {
          const p = detectLoop(loopGuard.ids);
          if (p > 0) {
            loopGuard.fired = true; loopGuard.at = genCount; loopGuard.period = p;
            loopGuard.interrupter.interrupt();
          }
        }
      }
      const now = performance.now();
      setLastTokenAt(now);   // 喂给无输出看门狗：有 token 就说明没卡死
      if (M.ttft == null && genCount > 0) {
        tFirst = now;
        M.ttft = now - tStart;
      }
      if (genCount > 0) {
        tokenStamps.push(now - tStart);
        M.gen = genCount;
        M.total = now - tStart;
        M.tps = computeTps();
        M.e2e = M.total > 0 ? genCount / (M.total / 1000) : 0;
        if (paint && (genCount % 3 === 0 || genCount < 4)) queueMetrics();
      }
      if (onToken) onToken(genCount);
    },
  });

  const genOpts = { ...inputs, max_new_tokens: maxTokens, streamer };
  if (temperature > 0) {
    genOpts.do_sample = true;
    genOpts.temperature = temperature;
    genOpts.top_p = topP;
  } else {
    genOpts.do_sample = false;
  }
  // 重复惩罚：对已出现过的 token 降权。**贪心/采样都生效**（它是 logits 处理器，与 do_sample 无关），
  // 所以独立于温度分支 —— 这正是压复读机回路的第一旋钮（README 6.30）。
  if (repPen && repPen > 1) genOpts.repetition_penalty = repPen;
  // 复读掐断的真中断器。注意 transformers.js 的中断是"下一次前向后生效"，
  // 所以掐断时最多多出当前这一步的 token，不会整轮跑满预算。
  if (loopGuard) genOpts.stopping_criteria = loopGuard.interrupter;
  setLastGenOpts(genOpts);   // 调试 / 验收用（__slm 暴露）

  const out = await model.generate(genOpts);

  const now = performance.now();
  M.total = now - tStart;
  const totalGen = Math.max(0, out.dims[1] - inputLen);
  if (totalGen > 0) M.gen = totalGen;
  // 自检：回调累计的生成 token 数应当等于 out 里实际的生成 token 数。
  // 不等就说明计数口径又漂了（transformers.js 升级 / skip_prompt 语义变化）。
  // 与其让 HUD 指标静默变 0（"看起来死了"），不如在控制台留一句。
  if (paint && seen !== totalGen) {
    console.warn("[genCount] 回调计数 " + seen + " ≠ 实际生成 " + totalGen + "，HUD 指标可能不准");
  }
  M.e2e = M.total > 0 ? M.gen / (M.total / 1000) : 0;
  M.tps = computeTps();
  // 复读掐断结果落到模块级，供 gTag / 状态行 / 验收脚本读
  setLastLoop(loopGuard && loopGuard.fired ? { at: loopGuard.at, period: loopGuard.period } : null);
  // 分两段：endParser 只跟对话流有关（silent 时本来就不该碰）；
  // 下面这段全是遥测面板的事，字幕台（silent + hud:true）也要跑。
  if (!silent) {
    endParser();
    // 必须在 queueMetrics() 之前定下来：queueMetrics → paintMetrics → drawGauge 会读它，
    // 决定 gTag 最后显示 DONE 还是 "CUT 截断"。
    setLastTruncated(M.gen >= maxTokens);
  }
  if (paint) {
    queueMetrics();
    // 收尾补一次：M.total 刚刚才定下来，而 drawJitter 在 queueMetrics 里是隔帧刷的，
    // 不补的话最后一帧的抖动图可能还是中间态。
    drawPipe(); drawJitter(); drawCtxRing();
    refreshSysInfo();
  }

  const allIds = Array.from(out.data, (x) => Number(x));
  const decoded = tk.decode(allIds.slice(inputLen), { skip_special_tokens: true });
  return decoded;
}

// 集中导出：run.ts（对话推理）与 caption.ts（字幕台逐帧）都要调 runInference；
// parseTools 由 run.ts 收尾时读工具调用结果；buildChatMLConversation / qwenMultiImageInputs
// 是两个模型家族各自的输入构造，保留出口便于调试与复用。
export { runInference, parseTools, buildChatMLConversation, qwenMultiImageInputs };
