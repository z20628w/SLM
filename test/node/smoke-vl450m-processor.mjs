// Bug2 计数修正版：直接对 tokenized 输入 decode 后数 <image> 出现次数，
// 并用 image_sizes 按公式算期望视觉 token 数，两边对账。
import { AutoProcessor, RawImage } from "@huggingface/transformers";

const DIR = "E:/SLM/model/Liquid/ONNX/LFM2.5-VL-450M-ONNX";
const log = (...a) => console.log(...a);
const proc = await AutoProcessor.from_pretrained(DIR);
const tk = proc.tokenizer;

// vocab 里 image token 的真实写法
const vocab = await tk.get_vocab();
const hits = Object.entries(vocab).filter(([k]) => k.includes("image")).slice(0, 10);
log("[vocab] 含 'image' 的 token:", JSON.stringify(hits));

const mk = (r, g, b) => {
  const w = 256, h = 256, c = 3;
  const data = new Uint8Array(w * h * c);
  for (let i = 0; i < w * h; ++i) { data[i * 3] = r; data[i * 3 + 1] = g; data[i * 3 + 2] = b; }
  return new RawImage(data, w, h, c);
};
const imgs = [mk(255, 0, 0), mk(0, 0, 255), mk(0, 255, 0), mk(255, 255, 0)];

// 期望视觉 feature 数：走 image_processor 拿 image_sizes，按 processor 同款公式算
const ip = proc.image_processor;
const { image_sizes, image_rows, image_cols } = await ip(imgs, { return_row_col_info: true });
const { tile_size = 512, downsample_factor = 2, encoder_patch_size = 16, use_thumbnail = true } = ip.config;
const ds = (s) => Math.ceil(Math.floor(s / encoder_patch_size) / downsample_factor);
const tokens_per_tile = ds(tile_size) ** 2;
let expected = 0;
for (let i = 0; i < image_sizes.length; ++i) {
  const [h, w] = image_sizes[i];
  const rows = image_rows[i], cols = image_cols[i];
  if (rows > 1 || cols > 1) {
    expected += rows * cols * tokens_per_tile;
    if (use_thumbnail) expected += ds(h) * ds(w);
  } else {
    expected += ds(h) * ds(w);
  }
}
log("[期望] 4 图视觉 feature 总数 =", expected);

const countMarkers = async (prompt) => {
  const inputs = await proc(imgs, prompt);
  const decoded = tk.decode(Array.from(inputs.input_ids.data, Number), { skip_special_tokens: false });
  return (decoded.match(/<image>/g) || []).length;
};

// Bug2 复现：旧 buildChatML 只放 1 个标记
log("[Bug2 复现] 1 标记 → 展开后 <image> token 数 =", await countMarkers(
  "<|im_start|>user\n<image>描述这些图<|im_end|>\n<|im_start|>assistant\n"));
// Fix2 验证：新 buildChatML 放 4 个标记
log("[Fix2 验证] 4 标记 → 展开后 <image> token 数 =", await countMarkers(
  "<|im_start|>user\n<image><image><image><image>描述这些图<|im_end|>\n<|im_start|>assistant\n"));
