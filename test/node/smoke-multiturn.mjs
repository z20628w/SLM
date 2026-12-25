// 多轮上下文组装验证：
//  1) 从 index.html 里抽出真实的 buildChatMLConversation()（兜底 ChatML），验证图片标记数
//  2) 用真实 processor 验证「历史带图的多轮对话」在模板路径下的占位符数量
import fs from "node:fs";
import { AutoProcessor, RawImage } from "@huggingface/transformers";

const html = fs.readFileSync("E:/SLM/test/browser/index.html", "utf8");
const src = html.match(/function buildChatMLConversation\(messages\)[\s\S]*?\n\}/)[0];
const buildChatMLConversation = new Function("messages", src + "\nreturn buildChatMLConversation(messages);");

const mk = (r, g, b) => {
  const w = 256, h = 256, c = 3, data = new Uint8Array(w * h * c);
  for (let i = 0; i < w * h; ++i) { data[i * 3] = r; data[i * 3 + 1] = g; data[i * 3 + 2] = b; }
  return new RawImage(data, w, h, c);
};
const imgA = mk(255, 0, 0), imgB = mk(0, 0, 255);

// 模拟浏览器组装的 messages：3 轮，第 1 轮 1 张图、第 3 轮 1 张图
const asContent = (text, imgs) => imgs.length
  ? [...imgs.map(() => ({ type: "image" })), { type: "text", text }]
  : [{ type: "text", text }];
const messages = [
  { role: "user", content: asContent("这张图里是什么颜色？", [imgA]) },
  { role: "assistant", content: asContent("红色。", []) },
  { role: "user", content: asContent("那这张呢？", [imgB]) },
];
const allImages = [imgA, imgB];

// ---------- 1) 兜底 ChatML ----------
{
  const p = buildChatMLConversation(messages);
  const n = p.split("<image>").length - 1;
  const turns = p.split("<|im_start|>").length - 1;
  console.log("[兜底 ChatML] 图片标记 =", n, "（应为 2）", n === allImages.length ? "✔" : "✘");
  console.log("[兜底 ChatML] 消息条数 =", turns, "（应为 3 条消息 + 1 个生成提示 = 4）", turns === 4 ? "✔" : "✘");
  console.log("[兜底 ChatML] 结尾 assistant 提示 =", p.trimEnd().endsWith("<|im_start|>assistant") ? "✔" : "✘");
  console.log("[兜底 ChatML] 片段:", JSON.stringify(p.replace(/\n/g, "\\n").slice(0, 150)));
}

// ---------- 2) 两个家族的真实模板 ----------
for (const [tag, dir] of [
  ["Qwen3.5-0.8B", "E:/SLM/model/Qwen/ONNX/Qwen3.5-0.8B-ONNX"],
  ["LFM2.5-VL-450M", "E:/SLM/model/Liquid/ONNX/LFM2.5-VL-450M-ONNX"],
]) {
  let proc;
  try { proc = await AutoProcessor.from_pretrained(dir); } catch (e) {
    console.log(`[${tag}] processor 加载失败：`, e.message); continue;
  }
  let prompt = null, how = "apply_chat_template";
  try {
    prompt = proc.apply_chat_template(messages, { add_generation_prompt: true, tokenize: false });
  } catch (e) {
    how = "模板不可用 → 兜底";
  }
  if (!prompt) {
    prompt = buildChatMLConversation(messages);
    console.log(`[${tag}] 模板抛错（${how}），改用兜底`);
  }
  const mark = tag.startsWith("Qwen") ? "<|image_pad|>" : "<image>";
  const n = prompt.split(mark).length - 1;
  console.log(`[${tag}] 路径 = ${how} · ${mark} 数量 = ${n}（应为 2）`, n === 2 ? "✔" : "✘");
  console.log(`[${tag}] 片段:`, JSON.stringify(prompt.replace(/\n/g, "\\n").slice(0, 200)));
}
