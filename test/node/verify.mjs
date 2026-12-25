// 模型目录完整性自检：检查必需文件是否齐全、大小是否合理
// 用法：node verify.mjs [模型id]
//
// 注意：必需文件清单分两类——
//   纯文本模型：config/generation_config/tokenizer/tokenizer_config + onnx/model_*
//   视觉模型：额外需要 preprocessor_config / processor_config（图像处理器）
// 早期版本把视觉专属文件当成通用必需，导致纯文本 Liquid 模型被误报"缺 3 个文件"。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REG = path.resolve(__dirname, "../shared/models.json");

// 所有模型都必需
const REQUIRED_COMMON = [
  "config.json", "generation_config.json", "tokenizer.json", "tokenizer_config.json",
];
// 仅视觉模型必需（纯文本模型没有图像处理器配置）
const REQUIRED_VLM = ["preprocessor_config.json", "processor_config.json"];
// 有则更佳，缺失不算错
const NICE_TO_HAVE = ["chat_template.jinja", "configuration.json"];

const g = (n) => "\x1b[32m" + n + "\x1b[0m";
const r = (n) => "\x1b[31m" + n + "\x1b[0m";
const y = (n) => "\x1b[33m" + n + "\x1b[0m";
const dim = (n) => "\x1b[90m" + n + "\x1b[0m";

function fmt(b) {
  if (b < 1024) return b + " B";
  if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
  if (b < 1073741824) return (b / 1048576).toFixed(2) + " MiB";
  return (b / 1073741824).toFixed(2) + " GiB";
}

function verify(m) {
  console.log("\n" + "=".repeat(62));
  console.log(m.name + "   [" + m.id + "]");
  console.log(m.path);
  console.log("=".repeat(62));

  if (!fs.existsSync(m.path)) {
    console.log("  " + r("✘ 目录不存在"));
    return false;
  }

  let fatal = 0, warn = 0;

  // 0. 先扫 onnx 目录，判定是否为视觉模型 —— 这决定后面要查哪些文件
  const od = path.join(m.path, "onnx");
  const odExists = fs.existsSync(od);
  const onnxFiles = odExists ? fs.readdirSync(od) : [];
  const hasVision = onnxFiles.some((f) => /vision_encoder/i.test(f));

  // 1. 根配置文件
  const required = [...REQUIRED_COMMON, ...(hasVision ? REQUIRED_VLM : [])];
  console.log("\n  根配置文件：" + dim("（" + (hasVision ? "视觉模型" : "纯文本模型") + "）"));
  for (const f of required) {
    const p = path.join(m.path, f);
    if (fs.existsSync(p)) {
      const sz = fs.statSync(p).size;
      const flag = sz === 0 ? y("⚠") : g("✔");
      if (sz === 0) warn++;
      console.log("    " + flag + " " + f.padEnd(28) + fmt(sz).padStart(12));
    } else {
      console.log("    " + r("✘") + " " + f.padEnd(28) + r("缺失").padStart(12));
      fatal++;
    }
  }
  for (const f of NICE_TO_HAVE) {
    const p = path.join(m.path, f);
    if (fs.existsSync(p)) {
      console.log("    " + g("✔") + " " + f.padEnd(28) + fmt(fs.statSync(p).size).padStart(12) + dim("  (可选)"));
    }
  }

  // 2. onnx 目录
  console.log("\n  onnx 子目录：");
  if (!odExists) {
    console.log("    " + r("✘ onnx 目录不存在"));
    fatal++;
  } else {
    const files = onnxFiles;
    const onnx = files.filter((f) => f.endsWith(".onnx"));
    const data = files.filter((f) => f.endsWith(".onnx_data"));

    if (!onnx.length) { console.log("    " + r("✘ 无 .onnx 文件")); fatal++; }
    if (!data.length) { console.log("    " + r("✘ 无 .onnx_data 文件（权重缺失！）")); fatal++; }

    for (const f of files.sort()) {
      const sz = fs.statSync(path.join(od, f)).size;
      const isData = f.endsWith(".onnx_data");
      const flag = isData && sz < 100000 ? r("⚠") : g("✔");
      if (isData && sz < 100000) { warn++; console.log("    " + flag + " " + f + "  " + fmt(sz) + "  " + y("(疑似空文件)")); }
      else console.log("    " + flag + " " + f + "  " + fmt(sz));
    }

    // 3. 精度档一致性检查
    // 阈值按模型类型：视觉模型每档含 decoder/embed_tokens/vision_encoder 多组，
    // 纯文本模型每档只有一个主干（.onnx + .onnx_data，可能再带 _data_1 分片）。
    const byPrec = {};
    for (const f of files) {
      const mm = /(_q4f16|_q4f32|_q4|_q8|_quantized|_fp16)?\.onnx(_data(_\d+)?)?$/.exec(f);
      if (!mm) continue;
      const prec = mm[1] || "(默认)";
      byPrec[prec] = (byPrec[prec] || 0) + 1;
    }
    const minPerPrec = hasVision ? 6 : 2;
    console.log("\n  精度档文件组：" + dim("（下限 " + minPerPrec + "，按" + (hasVision ? "视觉" : "纯文本") + "模型）"));
    for (const [p, n] of Object.entries(byPrec)) {
      const ok = n >= minPerPrec;
      console.log("    " + (ok ? g("✔") : y("⚠")) + " " + p.padEnd(14) + n + " 个文件" + (ok ? "" : y("  (不足 " + minPerPrec + " 个，档位可能不完整)")));
      if (!ok) warn++;
    }

    // 3b. 外部数据分片完整性（权威检查）
    // 教训：2026-10-09 4B 的 q4f16 少了 _data_1（350MB），而"文件数/总体积"看着都正常，
    // 直到实际加载才报 "file was not found locally ... onnx_data_1"。
    // 正确做法不是猜文件名，而是读 .onnx 主文件内嵌的外部数据引用——它自己就声明了需要哪些分片。
    // ONNX 是 protobuf，外部数据文件名以可见 ASCII 字符串存在，直接扫即可，无需依赖 onnxruntime。
    console.log("\n  外部数据分片：");
    for (const f of files.filter((x) => x.endsWith(".onnx")).sort()) {
      const p = path.join(od, f);
      const buf = fs.readFileSync(p);
      const refs = new Set();
      const re = /([A-Za-z0-9_.-]+\.onnx_data(?:_\d+)?)/g;
      const txt = buf.toString("latin1");
      let mm;
      while ((mm = re.exec(txt)) !== null) refs.add(mm[1]);
      if (!refs.size) { console.log("    " + y("—") + " " + f.padEnd(44) + y("(单文件，无外部分片)")); continue; }
      const missing = [...refs].filter((x) => !fs.existsSync(path.join(od, x)));
      if (missing.length) {
        console.log("    " + r("✘") + " " + f.padEnd(44) + "缺 " + r(missing.join(", ")));
        fatal++;
      } else {
        console.log("    " + g("✔") + " " + f.padEnd(44) + refs.size + " 个分片齐全");
      }
    }
  }

  // 4. 总体积
  let total = 0;
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : total += fs.statSync(p).size; } };
  walk(m.path);
  console.log("\n  总体积: " + fmt(total));

  console.log("\n  结论: " + (fatal === 0 ? g("文件齐全，可以测试") : r("缺少 " + fatal + " 个必需文件")) + (warn ? y("  （" + warn + " 项警告）") : ""));
  return fatal === 0;
}

const reg = JSON.parse(fs.readFileSync(REG, "utf8"));
const target = process.argv[2];
const list = target ? reg.models.filter((m) => m.id === target) : reg.models.filter((m) => m.enabled);

let allOk = true;
for (const m of list) if (!verify(m)) allOk = false;

console.log("\n" + "=".repeat(62));
console.log(allOk ? g("全部模型校验通过") : r("存在问题的模型见上"));
process.exit(allOk ? 0 : 1);
