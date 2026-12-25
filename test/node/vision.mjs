// Qwen3.5 ONNX 视觉能力验证：真实图片输入，走多模态路径
//
// 用法：
//   node vision.mjs                                   -> 0.8B + data/sample.jpg + 默认提问
//   node vision.mjs qwen3.5-2b-onnx                    -> 指定模型
//   node vision.mjs qwen3.5-0.8b-onnx 图片路径 "问题"    -> 全指定
//   node vision.mjs <模型> <图片> <问题> <长边上限>       -> 第4个参数控制图片限幅（默认 768）
//
// 说明：本机三个 Qwen3.5 ONNX 都含 vision_encoder，但此前只跑过纯文本冒烟，
//       视觉塔一次都没被调用过。这个脚本专门验证它。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env, AutoProcessor, AutoModelForImageTextToText, Qwen3_5ForConditionalGeneration, Lfm2VlForConditionalGeneration, RawImage } from "@huggingface/transformers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_JSON = path.resolve(__dirname, "../shared/models.json");

env.allowRemoteModels = false;
env.allowLocalModels = true;

const args = process.argv.slice(2);
const modelId = args[0] || "qwen3.5-0.8b-onnx";
const imgPath = args[1] || path.resolve(__dirname, "../data/sample.jpg");
const prompt = args[2] || "请描述这张图片：主要是什么颜色？什么形状或图案？";

const reg = JSON.parse(fs.readFileSync(MODELS_JSON, "utf8"));
const m = reg.models.find((x) => x.id === modelId);
if (!m) {
  console.log("找不到模型: " + modelId);
  console.log("可选: " + reg.models.map((x) => x.id).join(", "));
  process.exit(1);
}
if (!fs.existsSync(imgPath)) {
  console.log("找不到图片: " + imgPath);
  process.exit(1);
}

console.log("=".repeat(64));
console.log("模型: " + m.name);
console.log("图片: " + imgPath + "  (" + (fs.statSync(imgPath).size / 1024).toFixed(0) + " KB)");
console.log("提问: " + prompt);
console.log("=".repeat(64));

const t0 = Date.now();

console.log("\n[1/4] 加载 processor ...");
const processor = await AutoProcessor.from_pretrained(m.path);
console.log("      OK (" + (Date.now() - t0) + " ms)");

console.log("[2/4] 加载模型 ...");
const t1 = Date.now();
// 关键：必须用显式模型类。AutoModelForImageTextToText 对 qwen3_5 / lfm2_vl
// 会映射到错误实现（症状：能加载、能出 token，但解码出来是乱码）。
const MODEL_CLASSES = {
  qwen3_5: Qwen3_5ForConditionalGeneration,
  lfm2_vl: Lfm2VlForConditionalGeneration,
};
const modelType = JSON.parse(fs.readFileSync(path.join(m.path, "config.json"), "utf8")).model_type;
const Cls = MODEL_CLASSES[modelType] || AutoModelForImageTextToText;
console.log("      架构: " + modelType + "   使用类: " + Cls.name);
const model = await Cls.from_pretrained(m.path, {
  dtype: "q4f16",
  device: "cpu",
});
console.log("      OK (" + (Date.now() - t1) + " ms)");

console.log("[3/4] 读取图片 ...");
let image = await RawImage.read(imgPath);
console.log("      原始尺寸 " + image.width + " x " + image.height + "  通道 " + image.channels);

// 关键：4K 图会产生 3 万+ 视觉 token，CPU 上要跑近 10 分钟（实测 593 秒）。
// Qwen3.5 的 preprocessor 把 longest_edge 设成 16777216（=4096²），等于不限制，
// 所以必须自己按长边限幅。视觉 token 数随边长平方增长，限到 768 可降两个数量级。
// 注意：RawImage.resize() 是 async 且返回【新对象】——必须 await 并接住返回值，
// 少一个都会静默失效：不接返回值 = 原地没变（pixel_values 纹丝不动），
// 漏 await = 拿到 Promise，属性全 undefined，preprocessor 会报 image.size 不是可迭代对象。
const MAX_EDGE = Number(args[3] || 768);
const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height));
if (scale < 1) {
  const nw = Math.max(1, Math.round(image.width * scale));
  const nh = Math.max(1, Math.round(image.height * scale));
  image = await image.resize(nw, nh);
  console.log("      缩放至 " + image.width + " x " + image.height + "  （长边上限 " + MAX_EDGE + "）");
}

// 关键：多模态消息里图片用 {type:"image"} 占位，模板会展开成
// <|vision_start|><|image_pad|><|vision_end|>，真正的像素由 processor 第二个参数传入
const messages = [
  {
    role: "user",
    content: [{ type: "image" }, { type: "text", text: prompt }],
  },
];
// Liquid 的 chat_template.jinja 用了 {% generation %} / {% endgeneration %}，
// 而 transformers.js 的 minijinja 解析器不认识这个标签，直接抛
// "SyntaxError: Unknown statement type: generation"。
// 兜底：手动拼 ChatML（格式与占位符都取自官方模板，图片就是 <image>）。
let text;
try {
  text = processor.apply_chat_template(messages, {
    add_generation_prompt: true,
    tokenize: false,
    enable_thinking: false,
  });
} catch (e) {
  const msg = (e && e.message ? e.message : String(e)).slice(0, 70);
  console.log("      ⚠ 模板不可用（" + msg + "），改手动拼 ChatML");
  text = "<|startoftext|><|im_start|>user\n<image>" + prompt + "<|im_end|>\n<|im_start|>assistant\n";
}
console.log("      模板展开含 <|image_pad|>: " + text.includes("image_pad"));
console.log("      模板展开含 <|vision_start|>: " + text.includes("vision_start"));

// 注意：两个 processor 的参数顺序是反的！
//   Qwen3.5 : _call(text, images)  → processor(text, [image])
//   LFM2-VL : _call(images, text)  → processor(image, text)
// 传反了不会报签名错误，而是把字符串当图片送去 image processor，
// 在 image.size 处炸 "undefined is not iterable"（RawImage.size 本身是好的，极易误诊）。
const inputs = modelType === "lfm2_vl"
  ? await processor(image, text)
  : await processor(text, [image]);
console.log("      输入张量: " + Object.keys(inputs).join(", "));
if (inputs.pixel_values) {
  console.log("      pixel_values 形状: " + JSON.stringify(inputs.pixel_values.dims));
}

console.log("[4/4] 推理 ...");
const t2 = Date.now();
const out = await model.generate({ ...inputs, max_new_tokens: 200, do_sample: false });
const inputLen = inputs.input_ids.dims[1];
const allIds = Array.from(out.data, (x) => Number(x));
const decoded = processor.tokenizer.decode(allIds.slice(inputLen), { skip_special_tokens: true });

console.log("\n" + "-".repeat(64));
console.log("模型回答:");
console.log(decoded);
console.log("-".repeat(64));
console.log("推理耗时: " + (Date.now() - t2) + " ms    总耗时: " + (Date.now() - t0) + " ms");
