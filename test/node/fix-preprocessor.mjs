// 为 VL 模型生成 preprocessor_config.json。
//
// 为什么需要：
//   transformers.js 的 AutoImageProcessor 只读 preprocessor_config.json
//   （FEATURE_EXTRACTOR_NAME 写死，**没有任何回退**），
//   而 LiquidAI 官方 VL 仓库只给了 processor_config.json，
//   其中 image_processor 是个【嵌套对象】。
//   不补的话 AutoProcessor.from_pretrained() 在取图像信息时就会炸。
//
// 做法：把 processor_config.json 里的 image_processor 对象【扁平化】出来，
//       另存为 preprocessor_config.json，并补上 processor_class 字段。
//
// 用法：
//   node fix-preprocessor.mjs <模型目录> [<模型目录> ...]

import fs from "fs";
import path from "path";

const dirs = process.argv.slice(2);
if (!dirs.length) {
  console.log("用法：node fix-preprocessor.mjs <模型目录> [...]");
  process.exit(1);
}

for (const dir of dirs) {
  console.log("=== " + dir + " ===");
  const pcPath = path.join(dir, "processor_config.json");
  const ppPath = path.join(dir, "preprocessor_config.json");

  if (!fs.existsSync(pcPath)) {
    console.log("  跳过：没有 processor_config.json");
    console.log("");
    continue;
  }

  let pc;
  try { pc = JSON.parse(fs.readFileSync(pcPath, "utf8")); }
  catch (e) { console.log("  !! processor_config.json 解析失败：" + e.message); console.log(""); continue; }

  const ip = pc.image_processor;
  if (!ip) {
    console.log("  跳过：processor_config.json 里没有 image_processor（可能不是视觉模型）");
    console.log("");
    continue;
  }

  ip.processor_class = pc.processor_class ?? ip.processor_class ?? "Lfm2VlProcessor";
  fs.writeFileSync(ppPath, JSON.stringify(ip, null, 2), "utf8");

  console.log("  已写入 preprocessor_config.json");
  console.log("    image_processor_type = " + ip.image_processor_type);
  console.log("    processor_class      = " + ip.processor_class);
  if (ip.max_image_tokens != null) {
    console.log("    max_image_tokens=" + ip.max_image_tokens +
      "  min=" + ip.min_image_tokens + "  max_tiles=" + ip.max_tiles +
      "  splitting=" + ip.do_image_splitting);
  }
  console.log("  提示：若 image_processor_type 带 Fast 后缀（如 Lfm2VlImageProcessorFast），");
  console.log("        库会自动剥掉后再查找类，属正常现象。");
  console.log("");
}
