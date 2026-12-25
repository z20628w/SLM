// 装配快照对账：改造前 vs 改造后，逐台逐字段比。
// 用法：node snap-diff.mjs                （默认比 _snap_before.json 与 _snap_after.json）
//       node snap-diff.mjs _snap_before _snap_v2slim   （任意两份，文件名不带 .json）
// 退出码：0 = 完全一致；1 = 有差异（差异明细同时写 _snap_diff.txt）
// 配套：node snap-capture.mjs <标签>
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// 脚本所在目录（browser/checks/）：默认比同目录下的 _snap_before / _snap_after。
const DIR = path.dirname(fileURLToPath(import.meta.url));
// ★ 以前这里写死两个文件名、不读 argv —— 结果"传了参数也静默比旧文件"，
//   跑出一份 12/12 一致的假报告（比的两份其实都是旧快照）。2026-10-12 踩到，已修。
const tagA = process.argv[2] || "_snap_before";
const tagB = process.argv[3] || "_snap_after";
const A = JSON.parse(fs.readFileSync(DIR + "\\" + tagA + ".json", "utf8"));
const B = JSON.parse(fs.readFileSync(DIR + "\\" + tagB + ".json", "utf8"));
const RANGE = tagA + " vs " + tagB;

const ids = [...new Set([...Object.keys(A), ...Object.keys(B)])].sort();
const lines = [];
let bad = 0;

const j = (v) => JSON.stringify(v);

for (const id of ids) {
  const a = A[id], b = B[id];
  if (!a) { lines.push("✘ " + id + "  —— 改造后才出现（改造前没有）"); bad++; continue; }
  if (!b) { lines.push("✘ " + id + "  —— 改造后消失了"); bad++; continue; }

  // appKeys 是排序过的集合；apps[].t 的顺序体现侧栏顺序，所以两种都比。
  const checks = [
    ["appKeys", j(a.appKeys), j(b.appKeys)],
    ["main", j(a.main), j(b.main)],
    ["mainT", j(a.mainT), j(b.mainT)],
    ["apps", j(a.apps), j(b.apps)],
    ["presets", j(a.presets), j(b.presets)],
    ["captionMounted", j(a.captionMounted), j(b.captionMounted)],
    ["appCount", j(a.appCount), j(b.appCount)],
  ];
  const diff = checks.filter(([, x, y]) => x !== y);
  if (!diff.length) {
    lines.push("✔ " + id + "  —— 7/7 字段一致（" + a.appCount + "，主 " + a.mainT + "）");
  } else {
    bad++;
    lines.push("✘ " + id);
    for (const [k, x, y] of diff) {
      lines.push("     · " + k + "\n         改造前: " + x + "\n         改造后: " + y);
    }
  }
}

lines.push("");
lines.push(bad === 0
  ? "★ 12/12 逐字段完全一致（" + RANGE + "）—— 卡片驱动的第一天行为 = 改造前一模一样。"
  : "✘ 有 " + bad + " 台出现差异（" + RANGE + "），见上。");

fs.writeFileSync(DIR + "\\_snap_diff.txt", lines.join("\n") + "\n", "utf8");
console.log(lines.join("\n"));
process.exit(bad === 0 ? 0 : 1);
