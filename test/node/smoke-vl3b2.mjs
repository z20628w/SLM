// VL-3B 多图能力深入测试：区分"看不懂第二张图" vs "多图指令遵循弱"
import * as T from "@huggingface/transformers";
import fs from "fs";

const out = [];
const log = (s) => { out.push(s); console.log(s); };

function solid(w, h, r, g, b) {
  const d = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) { d[i * 3] = r; d[i * 3 + 1] = g; d[i * 3 + 2] = b; }
  return new T.RawImage(d, w, h, 3);
}
function chatml(text, withImg) {
  return "<|startoftext|><|im_start|>user\n" + (withImg ? "<image>" : "") + text +
    "<|im_end|>\n<|im_start|>assistant\n";
}
async function gen(model, tok, inputs, n = 48) {
  const o = await model.generate({ ...inputs, max_new_tokens: n, do_sample: false });
  const ids = Array.from(o.data, (x) => Number(x));
  return tok.decode(ids.slice(inputs.input_ids.dims[1]), { skip_special_tokens: true }).trim().slice(0, 200);
}

const P = "E:/SLM/model/Liquid/ONNX/LFM2.5-VL-3B-ONNX";
const processor = await T.AutoProcessor.from_pretrained(P);
const model = await T.Lfm2VlForConditionalGeneration.from_pretrained(P, { dtype: "q4", device: "cpu" });
log("载入完成");

const red = solid(512, 512, 220, 30, 30);
const blue = solid(512, 512, 30, 60, 220);

// A：单张蓝图（基线，验证它能认出蓝）
let ia = await processor([blue], chatml("这张图是什么颜色？只回答一个颜色词。", true));
log("A 单蓝        → " + await gen(model, processor.tokenizer, ia));

// B：红+蓝，只问第二张（验证它能否关注第二张）
const imgs = [red, blue];
let tb = chatml("第二张图是什么颜色？只回答一个颜色词。", true).replace("<image>", "<image><image>");
let ib = await processor(imgs, tb);
log("B 红+蓝问第2张 → " + await gen(model, processor.tokenizer, ib));

// C：红+蓝，更明确的两个答案指令 + 更大 max_new_tokens
let tc = chatml("第一张和第二张图分别是什么颜色？用逗号分隔，各一个颜色词。", true).replace("<image>", "<image><image>");
let ic = await processor(imgs, tc);
log("C 红+蓝问两个  → " + await gen(model, processor.tokenizer, ic, 64));

fs.writeFileSync("E:/SLM/test/_vl3b2_result.txt", out.join("\n"), "utf8");
console.log("done");
