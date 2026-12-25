// 解剖 E:/SLM/model 下的真实模型：参数量去向 + 权重形状
// 用法：
//   node anatomy.mjs              -> 解剖 models.json 里所有 enabled 的模型
//   node anatomy.mjs --all        -> 解剖 mode 下自动发现的全部 safetensors 模型
//   node anatomy.mjs <模型id>      -> 只解剖指定模型
//   node anatomy.mjs --csv        -> 额外输出 CSV 到 ../data/anatomy.csv
//
// 说明：直接读 safetensors 二进制头部，不加载模型、不占显存、无需联网。
//       路径自动发现，不再写死。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REG = path.resolve(__dirname, "../shared/models.json");
const MODEL_ROOT = "E:/SLM/model";
const DATA_DIR = path.resolve(__dirname, "../data");

// 每 dtype 的字节数（用于从 data_offsets 推参数量）
const ESZ = { F32: 4, F16: 2, BF16: 2, I64: 8, I32: 4, I8: 1, U8: 1, BOOL: 1, F8_E4M3: 1, F8_E5M2: 1 };

function readST(p) {
  const fd = fs.openSync(p, "r");
  const b8 = Buffer.alloc(8);
  fs.readSync(fd, b8, 0, 8, 0);
  const n = b8.readBigUInt64LE(0);
  const hb = Buffer.alloc(Number(n));
  fs.readSync(fd, hb, 0, Number(n), 8);
  fs.closeSync(fd);
  return JSON.parse(hb.toString("utf8"));
}

// 判断一个目录是不是 safetensors 模型目录
function isStModel(d) {
  try {
    if (!fs.statSync(d).isDirectory()) return false;
    return fs.readdirSync(d).some((f) => f.endsWith(".safetensors"));
  } catch {
    return false;
  }
}

// 自动发现 mode 下所有 safetensors 模型（排除 GGUF / ONNX）
function discover() {
  const out = [];
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      const low = e.name.toLowerCase();
      if (low === "gguf" || low === "onnx") continue; // 明确排除其它格式
      if (isStModel(p)) out.push(p);
      else walk(p);
    }
  };
  walk(MODEL_ROOT);
  return out.sort();
}

function fmtPct(v) {
  return (v * 100).toFixed(1) + "%";
}

function analyze(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".safetensors"));
  let total = 0;
  const buckets = {};
  const shapes = {};
  for (const f of files) {
    let obj;
    try {
      obj = readST(path.join(dir, f));
    } catch {
      continue;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k === "__metadata__") continue;
      const cnt = (v.data_offsets[1] - v.data_offsets[0]) / (ESZ[v.dtype] || 1);
      total += cnt;
      let b = "其他";
      if (k.includes("embed_tokens") || k.includes("lm_head")) b = "词嵌入/lm_head";
      else if (k.startsWith("mtp.")) b = "MTP头";
      else if (/visual|vision/.test(k)) b = "视觉塔";
      else if (/linear_attn/.test(k)) b = "线性注意力层";
      else if (/self_attn|attn/.test(k)) b = "注意力层";
      else if (/mlp/.test(k)) b = "前馈层MLP";
      buckets[b] = (buckets[b] || 0) + cnt;
      if (
        /embed_tokens|lm_head|q_proj|k_proj|v_proj|o_proj|gate_proj|down_proj|up_proj|qkv|linear_attn\./.test(k) &&
        Object.keys(shapes).length < 14
      ) {
        shapes[k] = v.shape.join("×");
      }
    }
  }
  return { dir, files: files.length, total, buckets, shapes };
}

function printReport(name, r) {
  console.log("=".repeat(72));
  console.log("模型: " + name);
  console.log("路径: " + r.dir);
  console.log("权重文件: " + r.files + " 个");
  console.log(`总参数: ${(r.total / 1e9).toFixed(4)}B\n`);
  console.log("参数去向：");
  for (const [k, v] of Object.entries(r.buckets).sort((a, b) => b[1] - a[1])) {
    const pct = (v / r.total) * 100;
    const bar = "█".repeat(Math.round(pct / 2));
    console.log(`  ${k.padEnd(14, " ")} ${(v / 1e6).toFixed(1).padStart(8, " ")}M  ${pct.toFixed(1).padStart(5, " ")}%  ${bar}`);
  }
  console.log("\n关键张量形状（前若干个）：");
  for (const [k, v] of Object.entries(r.shapes).slice(0, 10)) console.log(`  ${k}\n      ${v}`);
  console.log();
}

// ---------- 主流程 ----------
const args = process.argv.slice(2);
const wantAll = args.includes("--all");
const wantCsv = args.includes("--csv");

let targets = []; // [{name, dir}]

if (wantAll) {
  for (const d of discover()) targets.push({ name: path.basename(d), dir: d });
} else {
  const reg = JSON.parse(fs.readFileSync(REG, "utf8"));
  const id = args.find((a) => !a.startsWith("--"));
  const list = id ? reg.models.filter((m) => m.id === id) : reg.models.filter((m) => m.enabled);
  if (!list.length) {
    console.log("没有可解剖的模型。用 --all 扫全盘，或传入 models.json 里的模型 id。");
    process.exit(1);
  }
  for (const m of list) {
    const dir = m.path.replace(/\//g, path.sep);
    if (!isStModel(dir)) {
      console.log("[跳过] " + m.id + "  不是 safetensors 目录（本脚本只解剖 safetensors）：" + dir);
      continue;
    }
    targets.push({ name: m.name + " [" + m.id + "]", dir });
  }
}

if (!targets.length) {
  console.log("没有 safetensors 模型可解剖。可试 --all。");
  process.exit(1);
}

const results = [];
for (const t of targets) {
  const r = analyze(t.dir);
  printReport(t.name, r);
  results.push({ name: t.name, ...r });
}

if (wantCsv) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const header = "模型,总参数(B),词嵌入(M),视觉塔(M),MTP头(M),注意力(M),MLP(M),其他(M),文件数";
  const lines = [header];
  for (const r of results) {
    const b = r.buckets;
    const get = (k) => ((b[k] || 0) / 1e6).toFixed(1);
    const known = ["词嵌入/lm_head", "视觉塔", "MTP头", "线性注意力层", "注意力层", "前馈层MLP"];
    const other = Object.entries(b)
      .filter(([k]) => !known.includes(k))
      .reduce((s, [, v]) => s + v, 0);
    lines.push(
      [
        r.name,
        (r.total / 1e9).toFixed(4),
        get("词嵌入/lm_head"),
        get("视觉塔"),
        get("MTP头"),
        ((b["线性注意力层"] || 0) + (b["注意力层"] || 0)) / 1e6,
        get("前馈层MLP"),
        (other / 1e6).toFixed(1),
        r.files,
      ].join(",")
    );
  }
  const outP = path.join(DATA_DIR, "anatomy.csv");
  fs.writeFileSync(outP, lines.join("\n"), "utf8");
  console.log("CSV 已写入: " + outP);
}
