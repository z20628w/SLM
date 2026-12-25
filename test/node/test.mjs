// Node.js 本地模型验证脚本
// 用法：
//   node test.mjs              -> 测试 models.json 里所有 enabled=true 的模型
//   node test.mjs --list       -> 只列出模型清单，不加载
//   node test.mjs --think      -> 打开思考模式（默认关闭）
//   node test.mjs <模型id>      -> 只测试指定模型
//
// 注意：Qwen3.5 全系带思考模式（enable_thinking）。默认关闭，
// 否则小模型会把 max_new_tokens 全烧在 "Thinking Process:" 上，看不到最终答案。
//
// 说明：本地目录加载走文件系统路径，不需要联网（transformers.js 支持本地路径 + local_files_only）

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env, AutoProcessor, AutoModelForImageTextToText, Qwen3_5ForConditionalGeneration, AutoTokenizer, AutoModelForCausalLM } from "@huggingface/transformers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_JSON = path.resolve(__dirname, "../shared/models.json");

// 关闭遥测，避免网络等待
env.allowRemoteModels = false;
env.allowLocalModels = true;

function loadRegistry() {
  const raw = fs.readFileSync(MODELS_JSON, "utf8");
  return JSON.parse(raw);
}

function fmt(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(2) + " MiB";
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GiB";
}

function dirStats(dir) {
  let total = 0, count = 0, hasOnnx = false, hasVision = false;
  if (!fs.existsSync(dir)) return null;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const st = fs.statSync(p);
        total += st.size; count++;
        if (e.name.endsWith(".onnx") || e.name.endsWith(".onnx_data")) hasOnnx = true;
        if (/vision_encoder/i.test(e.name)) hasVision = true;
      }
    }
  };
  walk(dir);
  return { total, count, hasOnnx, hasVision };
}

function preflight(m) {
  const st = dirStats(m.path);
  if (!st) return { ok: false, reason: "目录不存在" };
  if (!st.hasOnnx) return { ok: false, reason: "未找到 .onnx 文件" };

  const need = ["tokenizer.json", "config.json"];
  const missing = need.filter((f) => !fs.existsSync(path.join(m.path, f)));
  if (missing.length) return { ok: false, reason: "缺少 " + missing.join(", ") };

  return { ok: true, stats: st };
}

async function testModel(m, think) {
  const pre = preflight(m);
  console.log("\n" + "=".repeat(64));
  console.log("模型: " + m.name + "   [" + m.id + "]");
  console.log("路径: " + m.path);
  console.log("=".repeat(64));

  if (!pre.ok) {
    console.log("  [跳过] " + pre.reason);
    return { id: m.id, ok: false, reason: pre.reason };
  }
  console.log("  文件数: " + pre.stats.count + "   总体积: " + fmt(pre.stats.total));
  console.log("  含视觉编码器: " + (pre.stats.hasVision ? "是" : "否"));

  const isVLM = pre.stats.hasVision;
  const t0 = Date.now();

  try {
    if (isVLM) {
      console.log("\n  [1/2] 加载 processor ...");
      const processor = await AutoProcessor.from_pretrained(m.path);
      console.log("        OK (" + (Date.now() - t0) + " ms)");

      console.log("  [2/2] 加载模型（首次会较慢）...");
      const t1 = Date.now();
      // 关键：Qwen3.5 必须用显式模型类，AutoModel 会自动推断成错误实现
      // （症状：能加载但输出无效 token）。transformers.js 需 4.2.x。
      const MODEL_CLASSES = { qwen3_5: Qwen3_5ForConditionalGeneration };
      const cfgPath = path.join(m.path, "config.json");
      const modelType = JSON.parse(fs.readFileSync(cfgPath, "utf8")).model_type;
      const Cls = MODEL_CLASSES[modelType] || AutoModelForImageTextToText;
      console.log("        架构: " + modelType + "   使用类: " + Cls.name);
      const model = await Cls.from_pretrained(m.path, {
        dtype: "q4f16",
        device: "cpu",
      });
      console.log("        OK (" + (Date.now() - t1) + " ms)");
      console.log("\n  [推理] 纯文本冒烟测试 ...");

      const messages = [{ role: "user", content: [{ type: "text", text: "用一句话说明你是什么模型。" }] }];
      // 关键：Qwen3.5 全系默认开启思考模式，小模型会把预算烧在推理链上而看不到答案。
      // enable_thinking=false 直接给最终回答（模板三个尺寸都支持这个参数）。
      // 而 Liquid 的模板用了 {% generation %}，transformers.js 的 Jinja 解析器不认，必须兜底手拼 ChatML。
      let text;
      try {
        text = processor.apply_chat_template(messages, {
          add_generation_prompt: true,
          tokenize: false,
          enable_thinking: think,
        });
      } catch (e) {
        console.log("        (模板不可用，回退手拼 ChatML：" + e.message + ")");
        text = "<|startoftext|><|im_start|>user\n用一句话说明你是什么模型。<|im_end|>\n<|im_start|>assistant\n";
      }
      // 关键：VLM 处理器需要 text + images 两个位置参数，纯文本时 images 传 null
      const inputs = await processor(text, null);
      const t2 = Date.now();
      const out = await model.generate({ ...inputs, max_new_tokens: 200, do_sample: false });
      const inputLen = inputs.input_ids.dims[1];
      // 关键：先取全部 token，再丢掉 prompt 部分，最后转普通数组解码
      const allIds = Array.from(out.data, (x) => Number(x));
      const genIds = allIds.slice(inputLen);
      const decoded = processor.tokenizer.decode(genIds, { skip_special_tokens: true });
      console.log("        输出: " + JSON.stringify(decoded));
      console.log("        耗时: " + (Date.now() - t2) + " ms");
    } else {
      console.log("\n  [1/2] 加载 tokenizer ...");
      const tokenizer = await AutoTokenizer.from_pretrained(m.path);
      console.log("        OK (" + (Date.now() - t0) + " ms)");

      console.log("  [2/2] 加载模型（首次会较慢）...");
      const t1 = Date.now();
      const model = await AutoModelForCausalLM.from_pretrained(m.path, { dtype: "q4f16", device: "cpu" });
      console.log("        OK (" + (Date.now() - t1) + " ms)");

      console.log("\n  [推理] 纯文本冒烟测试 ...");
      // 关键：必须走 chat template。Liquid 350M 用裸文本会崩坏成重复的 "**例：**"
      // ——小模型没见过原始续写格式，只有 ChatML 包装才认得这是对话。
      const question = "你好，请用一句话自我介绍。";
      let inputs;
      try {
        const messages = [{ role: "user", content: question }];
        const text = tokenizer.apply_chat_template(messages, { add_generation_prompt: true, tokenize: false });
        inputs = tokenizer(text, { return_tensors: "pt" });
        console.log("        (已套用 chat template)");
      } catch (e) {
        console.log("        (chat template 不可用，回退裸文本：" + e.message + ")");
        inputs = tokenizer(question, { return_tensors: "pt" });
      }
      const t2 = Date.now();
      const out = await model.generate({ ...inputs, max_new_tokens: 200, do_sample: false });
      const inputLen = inputs.input_ids.dims[1];
      const allIds = Array.from(out.data, (x) => Number(x));
      const genIds = allIds.slice(inputLen);
      const decoded = tokenizer.decode(genIds, { skip_special_tokens: true });
      console.log("        输出: " + JSON.stringify(decoded));
      console.log("        耗时: " + (Date.now() - t2) + " ms");
    }

    console.log("\n  结果: 通过 ✔   总耗时 " + (Date.now() - t0) + " ms");
    return { id: m.id, ok: true };
  } catch (e) {
    console.log("\n  结果: 失败 ✘");
    console.log("  错误: " + (e && e.message ? e.message : String(e)));
    return { id: m.id, ok: false, reason: e && e.message ? e.message : String(e) };
  }
}

const args = process.argv.slice(2);
const reg = loadRegistry();
const enabled = reg.models.filter((m) => m.enabled);

if (args.includes("--list")) {
  console.log("已注册模型：");
  for (const m of reg.models) {
    const st = dirStats(m.path);
    const mark = m.enabled ? "[启用]" : "[停用]";
    const info = st ? st.count + " 文件 / " + fmt(st.total) : "目录不存在";
    console.log("  " + mark + " " + m.id.padEnd(22) + " " + info);
    console.log("        " + m.path);
  }
  process.exit(0);
}

const target = args.find((a) => !a.startsWith("--"));
const think = args.includes("--think");
const list = target ? reg.models.filter((m) => m.id === target) : enabled;

if (!list.length) {
  console.log("没有可测试的模型。检查 shared/models.json 里 enabled 状态，或传入模型 id。");
  process.exit(1);
}

console.log("待测模型 " + list.length + " 个：");
for (const m of list) console.log("  - " + m.id);
console.log("思考模式: " + (think ? "开" : "关（默认）"));

const results = [];
for (const m of list) results.push(await testModel(m, think));

console.log("\n" + "=".repeat(64));
console.log("汇总");
console.log("=".repeat(64));
for (const r of results) {
  console.log("  " + (r.ok ? "通过 ✔" : "失败 ✘") + "  " + r.id + (r.reason ? "   (" + r.reason + ")" : ""));
}
const passed = results.filter((r) => r.ok).length;
console.log("\n合计: " + passed + " / " + results.length + " 通过");
process.exit(passed === results.length ? 0 : 1);
