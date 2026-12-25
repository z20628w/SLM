// 实测三个新下载模型的真实可用性（不是看文件在不在，是真跑推理）
import * as T from "@huggingface/transformers";
import fs from "fs";

const out = [];
const log = (s) => out.push(s);

function solid(w, h, r, g, b) {
  const d = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) { d[i * 3] = r; d[i * 3 + 1] = g; d[i * 3 + 2] = b; }
  return new T.RawImage(d, w, h, 3);
}

function chatml(text, withImg) {
  return "<|startoftext|><|im_start|>user\n" + (withImg ? "<image>" : "") + text +
    "<|im_end|>\n<|im_start|>assistant\n";
}

async function gen(model, tok, inputs, n = 32) {
  const o = await model.generate({ ...inputs, max_new_tokens: n, do_sample: false });
  const ids = Array.from(o.data, (x) => Number(x));
  return tok.decode(ids.slice(inputs.input_ids.dims[1]), { skip_special_tokens: true }).trim().slice(0, 160);
}

// ---------- 1) LFM2.5-230M：纯文本 ----------
try {
  const P = "E:/SLM/model/Liquid/ONNX/LFM2.5-230M-ONNX";
  log("=== LFM2.5-230M (q4, 纯文本) ===");
  const t0 = Date.now();
  const tok = await T.AutoTokenizer.from_pretrained(P);
  const model = await T.AutoModelForCausalLM.from_pretrained(P, { dtype: "q4", device: "cpu" });
  log("  载入 " + ((Date.now() - t0) / 1000).toFixed(2) + " s");
  let text;
  try { text = tok.apply_chat_template([{ role: "user", content: "把这句话变成 JSON：张三 30 岁，住北京。" }], { add_generation_prompt: true, tokenize: false }); }
  catch (e) { text = chatml("把这句话变成 JSON：张三 30 岁，住北京。", false); log("  模板不可用，手拼 ChatML"); }
  const inputs = await tok(text, { return_tensors: "pt" });
  const t1 = Date.now();
  const r = await gen(model, tok, inputs);
  log("  推理 " + ((Date.now() - t1) / 1000).toFixed(2) + " s   prompt=" + inputs.input_ids.dims[1] + " tok");
  log("  输出: " + r);
} catch (e) { log("  !! 失败: " + e.message); }
log("");

// ---------- 2) LFM2.5-VL-1.6B：视觉 ----------
try {
  const P = "E:/SLM/model/Liquid/ONNX/LFM2.5-VL-1.6B-ONNX";
  log("=== LFM2.5-VL-1.6B (q4, 视觉) ===");
  const t0 = Date.now();
  const processor = await T.AutoProcessor.from_pretrained(P);
  log("  processor = " + processor.constructor.name + "  image_processor = " + processor.image_processor.constructor.name);
  const model = await T.Lfm2VlForConditionalGeneration.from_pretrained(P, { dtype: "q4", device: "cpu" });
  log("  载入 " + ((Date.now() - t0) / 1000).toFixed(2) + " s");

  const img = solid(512, 512, 20, 160, 60); // 纯绿
  const q = "这张图是什么颜色？只回答一个颜色词。";
  let text;
  try { text = processor.apply_chat_template([{ role: "user", content: [{ type: "image" }, { type: "text", text: q }] }], { add_generation_prompt: true, tokenize: false }); }
  catch (e) { text = chatml(q, true); log("  模板不可用(" + e.message.slice(0, 40) + ")，手拼 ChatML"); }

  const inputs = await processor([img], text);
  log("  >> 单图 processor 通过  input_ids=" + JSON.stringify(inputs.input_ids.dims) +
      " pixel_values=" + JSON.stringify(inputs.pixel_values?.dims));
  const t1 = Date.now();
  const r = await gen(model, processor.tokenizer, inputs);
  log("  推理 " + ((Date.now() - t1) / 1000).toFixed(2) + " s");
  log("  输出: " + r);

  // 顺带验证多图（视频抽帧的前提）
  const imgs = [solid(512, 512, 220, 30, 30), solid(512, 512, 30, 60, 220)];
  const q2 = "这两张图分别是什么颜色？按顺序各说一个颜色词。";
  let t2;
  try { t2 = processor.apply_chat_template([{ role: "user", content: [{ type: "image" }, { type: "image" }, { type: "text", text: q2 }] }], { add_generation_prompt: true, tokenize: false }); }
  catch (e) { t2 = chatml(q2, true).replace("<image>", "<image><image>"); }
  const in2 = await processor(imgs, t2);
  log("  >> 多图 processor 通过  input_ids=" + JSON.stringify(in2.input_ids.dims));
  const t3 = Date.now();
  const r2 = await gen(model, processor.tokenizer, in2);
  log("  多图推理 " + ((Date.now() - t3) / 1000).toFixed(2) + " s");
  log("  多图输出: " + r2);
} catch (e) { log("  !! 失败: " + (e.stack || e.message).split("\n").slice(0, 3).join(" | ")); }

fs.writeFileSync("E:/SLM/test/_verify.txt", out.join("\n"), "utf8");
console.log("done");
