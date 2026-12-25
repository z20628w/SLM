// 检查 ONNX 模型「外部数据引用」是否与磁盘上的实际文件对得上。
//
// 为什么需要它：
//   ONNX 的外部数据文件名是【写死在 .onnx 内部 protobuf 的
//   TensorProto.external_data.location】里的。ONNX Runtime 打开 .onnx 后，
//   只按【内部记录的名字】去同目录找 .onnx_data，**完全无视你外层把文件叫什么**。
//   所以为了迎合 transformers.js 的 session 命名而给 .onnx 改名之后，
//   必须让 .onnx_data 的名字【等于内部记录的名字】，否则会报：
//       file_size: The system cannot find the file specified: "...\decoder_q4.onnx_data"
//
// 用法：
//   node onnxrefs.mjs <模型目录> [<模型目录> ...]   # 检查指定目录（递归找 .onnx）
//   node onnxrefs.mjs --all                        # 扫描 E:/SLM/model 下全部 ONNX 模型
//
// 判读：✔ = 内部引用的数据文件确实在；✘ = 缺失，模型一定加载失败。

import fs from "fs";
import path from "path";

const DATA_SUFFIX = /\.(onnx_data|data|bin)$/;
const NAME_OK = /^[A-Za-z0-9_.\-\/\\]+\.(onnx_data|data|bin)$/;

/**
 * 从 .onnx 二进制里提取所有 external_data 的文件名。
 *
 * ⚠️ 这里有个反直觉之处（2026-10-10 实测踩到）：
 *   external_data 在 protobuf 里是以 **map entry** 形式落盘的，不是
 *   ExternalDataInfo 的直接 field1。真实字节布局是：
 *
 *      6a 20 | 0a 08 "location" | 12 14 "decoder_q4.onnx_data"
 *      ↑tag   ↑field1=键名       ↑field2=值
 *
 *   也就是说 `0x0a` 里装的是**键名字符串 "location"**，
 *   真正的**文件名在 `0x12`（field 2）**里。
 *   若照 protobuf 定义去 field1 取，只会取到 "location" 这个词。
 *
 * 所以做法是：定位 "location" 键 → 校验它是 field1 → 读紧跟的 field2 值。
 */
function findLocations(buf) {
  const out = new Set();
  if (!buf.includes("onnx_data")) return []; // 常见快路径：确无外部数据
  const KEY = "location";
  let i = buf.indexOf(KEY);
  while (i !== -1) {
    // 验证这确实是 field 1 的 length-delimited 字符串：<0x0a><len=8>"location"
    if (i >= 2 && buf[i - 2] === 0x0a && buf[i - 1] === KEY.length) {
      const at = i + KEY.length;
      if (at < buf.length && buf[at] === 0x12) {   // field 2 = value
        let len = 0, shift = 0, k = at + 1;
        while (k < buf.length && shift < 21) {
          const b = buf[k++];
          len |= (b & 0x7f) << shift;
          if ((b & 0x80) === 0) break;
          shift += 7;
        }
        if (len >= 4 && len <= 512 && k + len <= buf.length) {
          const s = buf.toString("latin1", k, k + len);
          if (NAME_OK.test(s)) out.add(s);
        }
      }
    }
    i = buf.indexOf(KEY, i + 1);
  }
  return [...out];
}

function walkOnnx(dir, acc = []) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkOnnx(p, acc);
    else if (e.name.endsWith(".onnx") && !e.name.endsWith(".onnx_data")) acc.push(p);
  }
  return acc;
}

let totalBad = 0;

function check(modelDir) {
  const onnxDir = fs.existsSync(path.join(modelDir, "onnx"))
    ? path.join(modelDir, "onnx")
    : modelDir;
  const files = walkOnnx(onnxDir).sort();
  const rel = path.relative("E:/SLM/model", modelDir).replace(/\\/g, "/");
  console.log("=== " + (rel.startsWith("..") ? modelDir : rel) + " ===");
  if (!files.length) {
    console.log("  (没找到 .onnx 文件)");
    console.log("");
    return;
  }
  for (const f of files) {
    let buf;
    try { buf = fs.readFileSync(f); } catch (e) { console.log("  !! 读不了 " + f + ": " + e.message); continue; }
    const locs = findLocations(buf);
    if (!locs.length) {
      console.log("  ✔ " + path.basename(f) + "   (权重全内联，无外部数据引用)");
      continue;
    }
    for (const loc of locs) {
      const target = path.join(path.dirname(f), loc);
      let ok = false, size = 0;
      try { size = fs.statSync(target).size; ok = true; } catch {}
      if (!ok) totalBad++;
      console.log("  " + (ok ? "✔" : "✘") + " " + path.basename(f));
      console.log("      location -> " + loc + "   " +
        (ok ? size.toLocaleString() + " B" : "【缺失！这个模型加载一定会失败】"));
    }
  }
  console.log("");
}

// ---------------- 主流程 ----------------
const args = process.argv.slice(2);
let targets = [];

if (args.includes("--all") || args.length === 0) {
  const base = "E:/SLM/model";
  const seen = new Set();
  const findOnnxDirs = (d, depth) => {
    if (depth > 5) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      if (e.name.toUpperCase().includes("ONNX") && e.name !== "onnx") seen.add(p);
      else findOnnxDirs(p, depth + 1);
    }
  };
  findOnnxDirs(base, 0);
  targets = [...seen].sort();
} else {
  targets = args;
}

for (const t of targets) check(t);

console.log(totalBad === 0
  ? "全部通过：每个 .onnx 的外部数据引用都能在磁盘上找到。"
  : "发现 " + totalBad + " 处缺失引用，这些模型会加载失败。");
process.exit(totalBad === 0 ? 0 : 1);
