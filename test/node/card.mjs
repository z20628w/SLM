// 生成"参数量去向"对照卡：批量解剖 mode 下所有 safetensors 模型
// 用法：
//   node card.mjs         -> 自动发现全部 safetensors 模型，输出 CSV
//   node card.mjs --md    -> 同时输出 Markdown 表格到 ../data/
//
// 说明：和 anatomy.mjs 同源，但只出汇总表，不出详细报告。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_ROOT = "E:/SLM/model";
const DATA_DIR = path.resolve(__dirname, "../data");

const ESZ = { F32: 4, F16: 2, BF16: 2, I64: 8, I32: 4, I8: 1, U8: 1, BOOL: 1, F8_E4M3: 1, F8_E5M2: 1 };

const readST = (p) => {
  const fd = fs.openSync(p, "r");
  const b = Buffer.alloc(8);
  fs.readSync(fd, b, 0, 8, 0);
  const n = b.readBigUInt64LE(0);
  const h = Buffer.alloc(Number(n));
  fs.readSync(fd, h, 0, Number(n), 8);
  fs.closeSync(fd);
  return JSON.parse(h.toString("utf8"));
};

function isStModel(d) {
  try {
    if (!fs.statSync(d).isDirectory()) return false;
    return fs.readdirSync(d).some((f) => f.endsWith(".safetensors"));
  } catch {
    return false;
  }
}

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
      if (low === "gguf" || low === "onnx") continue;
      if (isStModel(p)) out.push(p);
      else walk(p);
    }
  };
  walk(MODEL_ROOT);
  return out.sort();
}

const rows = [];
for (const dir of discover()) {
  let total = 0, emb = 0, vis = 0, mtp = 0, textAttn = 0, mlp = 0, files = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".safetensors"))) {
    files++;
    let obj;
    try {
      obj = readST(path.join(dir, f));
    } catch {
      continue;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k === "__metadata__") continue;
      const c = (v.data_offsets[1] - v.data_offsets[0]) / (ESZ[v.dtype] || 1);
      total += c;
      if (/embed_tokens|lm_head/.test(k)) emb += c;
      else if (k.startsWith("mtp.")) mtp += c;
      else if (/visual|vision/.test(k)) vis += c;
      else if (/mlp/.test(k)) mlp += c;
      else textAttn += c;
    }
  }
  rows.push({
    name: path.basename(dir), total, emb, vis, mtp, textAttn, mlp, files,
    core: total - emb - vis - mtp,
  });
}

// CSV
const header = "模型,总参数,词嵌入,视觉塔,MTP头,注意力,MLP,核心文本参数,嵌入占比,文件数";
const csv = [header];
for (const r of rows) {
  csv.push(
    [
      r.name,
      (r.total / 1e9).toFixed(3),
      (r.emb / 1e6).toFixed(0),
      (r.vis / 1e6).toFixed(0),
      (r.mtp / 1e6).toFixed(0),
      (r.textAttn / 1e6).toFixed(0),
      (r.mlp / 1e6).toFixed(0),
      (r.core / 1e9).toFixed(3),
      ((r.emb / r.total) * 100).toFixed(1) + "%",
      r.files,
    ].join(",")
  );
}

fs.mkdirSync(DATA_DIR, { recursive: true });
const csvP = path.join(DATA_DIR, "card.csv");
fs.writeFileSync(csvP, csv.join("\n"), "utf8");
console.log(csv.join("\n"));
console.log("\nCSV 已写入: " + csvP);

if (process.argv.includes("--md")) {
  const md = [
    "# SLM 模型参数量解剖（本机实测）",
    "",
    "> 数据来源：读取 `E:\\SLM\\mode` 下各模型 safetensors 头部张量表，逐张量按 dtype 换算参数量后归类统计。",
    `> 生成时间：${new Date().toISOString().slice(0, 10)}`,
    "",
    "| 模型 | 总参数 | 词嵌入 | 视觉塔 | MTP头 | 注意力 | MLP | 核心文本参数 | 嵌入占比 |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of rows) {
    md.push(
      `| ${r.name} | ${(r.total / 1e9).toFixed(3)} | ${(r.emb / 1e6).toFixed(0)} | ${(r.vis / 1e6).toFixed(0)} | ${(r.mtp / 1e6).toFixed(0)} | ${(r.textAttn / 1e6).toFixed(0)} | ${(r.mlp / 1e6).toFixed(0)} | ${(r.core / 1e9).toFixed(3)} | ${((r.emb / r.total) * 100).toFixed(1)}% |`
    );
  }
  const mdP = path.join(DATA_DIR, "参数量解剖表.md");
  fs.writeFileSync(mdP, md.join("\n") + "\n", "utf8");
  console.log("Markdown 已写入: " + mdP);
}
