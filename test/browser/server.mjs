// 浏览器测试用的静态服务：把 E:\SLM 下的模型目录暴露成 HTTP，并额外提供 /api/models 模型清单
// 用法：node server.mjs  然后用浏览器打开 http://localhost:8787
//
// 说明：浏览器无法直接读取本地目录，必须经由 HTTP 服务；同时 ONNX 需要正确的
//       Content-Type，因此这里显式处理 .onnx / .onnx_data / .json / .wasm 等类型。

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8787;
const MODELS_JSON = path.resolve(__dirname, "../shared/models.json");
const BROWSER_DIR = path.resolve(__dirname, "../browser");
// Vue 工程整体在 browser/vue/ 下（package.json / vite.config.ts / src/ 都在那），
// 所以构建产物落在 browser/vue/dist。
// Vite 构建产物目录：跑过 `npm run build` 就优先服务 dist/（验收脚本打的都是 8787，
// 于是测到的始终是同一份产物）。
// ⚠ 没构建过时会回退到 browser/index.html —— 那是**迁移前废弃的单文件版**，早已不再维护，
//   与 browser/vue/src 的行为并不一致（后来修的 bug 它没有）。所以启动发现没构建就直接喊一嗓子，
//   免得"改了 browser\vue\src、却一直在测旧页面"这种事悄悄发生。
const DIST_DIR = path.resolve(__dirname, "vue/dist");
const USE_DIST = fs.existsSync(path.join(DIST_DIR, "index.html"));
if (!USE_DIST) {
  console.warn(
    "\n⚠ 没有找到 browser\\vue\\dist\\index.html —— 当前 8787 服务的是【已废弃的 browser/index.html 单文件版】。\n" +
    "  改完 browser\\vue\\src 之后请在该目录跑：npm run build\n" +
    "  （想重采「改造前」基线快照时，也可以故意把 browser\\vue\\dist 改名，让服务回退到单文件版。）\n"
  );
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jinja": "text/plain; charset=utf-8",
  ".onnx": "application/octet-stream",
  ".onnx_data": "application/octet-stream",
  ".wasm": "application/wasm",
  ".bin": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

function mimeOf(p) {
  if (p.endsWith(".onnx_data")) return "application/octet-stream";
  return MIME[path.extname(p).toLowerCase()] || "application/octet-stream";
}

function servedRoot(modelPath) {
  // 模型路径形如 E:/SLM/model/Qwen/ONNX/xxx —— 我们把 E:/SLM 作为根，
  // URL 前缀 /models/<相对路径> 映射到该文件
  return "E:/SLM";
}

// ---- 每模型一张「调试台能力卡」----
// 单独放在 shared/capabilities.json，就是为了让「改某个模型的页面 = 打开一张表改一行」，
// 不用去 4700 行的 index.html 里翻正则（改造前就是这么散的，踩过两次误命中，见 README 6.23 附近）。
// 按 mtime 缓存：改完卡片刷新页面即可生效，不必重启本服务。
const CAPS_JSON = path.resolve(__dirname, "../shared/capabilities.json");
let capCache = { mtime: 0, models: {} };

function loadCaps() {
  try {
    const st = fs.statSync(CAPS_JSON);
    if (st.mtimeMs !== capCache.mtime) {
      const j = JSON.parse(fs.readFileSync(CAPS_JSON, "utf8"));
      capCache = { mtime: st.mtimeMs, models: j.models || {} };
    }
  } catch (e) {
    // 卡片缺失或写坏了**不能连累模型清单**：给张空表，让前端回退到正则推导。
    if (capCache.mtime === 0) {
      console.log("  ⚠ 读不到 capabilities.json（" + e.message + "）→ 前端将回退到正则推导。");
    }
    capCache = { mtime: -1, models: {} };
  }
  return capCache.models;
}

function sendJson(res, obj) {
  const buf = Buffer.from(JSON.stringify(obj, null, 2), "utf8");
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.length,
    // 模型清单是**动态**的：档位、体积、可用性、url 全都跟着磁盘和 models.json 走。
    // 这里以前没设缓存头，浏览器就按通用策略把它连 HTML 一起缓存了一小时 ——
    // 于是出现「改了 models.json / 换了目录名，页面却还是老样子」的灵异现象。
    // 清单接口一律 no-store，不给任何缓存机会。
    "Cache-Control": "no-store",
  });
  res.end(buf);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  let pathname = decodeURIComponent(url.pathname);

  // 跨域放开，便于在工作区里的其它页面调用
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (pathname === "/api/models") {
    const reg = JSON.parse(fs.readFileSync(MODELS_JSON, "utf8"));
    // 能力卡只读一次（loadCaps 内部按 mtime 缓存，改卡片刷新页面即生效）。
    const capMap = loadCaps();
    const out = reg.models.map((m) => {
      const abs = m.path.replace(/\\/g, "/");
      const root = servedRoot(m.path);
      const rel = abs.startsWith(root) ? abs.slice(root.length).replace(/^\/+/, "") : null;
      let exists = fs.existsSync(m.path);
      let files = 0, total = 0, hasVision = false;
      const dtypeMap = new Map();   // 实际存在的量化档 -> { bytes, files }
      // 抠图/分割模型是单文件 ONNX（直接放在模型目录下），不走 transformers.js 的
      // onnx/ 量化档目录结构。档位恒为 "onnx"，由 matting.file 指向真实权重文件。
      const isMatting = m.type === "image-matting";
      // onnx/ 下真实存在的「外部数据」文件名（.onnx_data 及其分片 .onnx_data_1 …）。
      // 大模型（>2GB，实测 LFM2.5-VL-1.6B 这个 q4 档也会）会把权重拆到 .onnx 旁边的
      // 这些文件里。浏览器端的 ORT **不能**像 Node/Python 那样自己去读磁盘，必须由
      // 前端把数据递进去；而递进去时的 key 必须是【.onnx 内部 protobuf 记录的
      // location 名】—— 本项目恰好约定「磁盘上 .onnx_data 的文件名 == 该 location」
      // （README 6.13，自检 node/onnxrefs.mjs）。所以这里把文件名原样报给前端，
      // 前端直接拿它当 path 用，不用再猜、也不用改模型文件。
      let dataFiles = [];
      if (exists) {
        const walk = (d) => {
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else { files++; total += fs.statSync(p).size; if (/vision_encoder/i.test(e.name)) hasVision = true; }
          }
        };
        walk(m.path);

        if (isMatting) {
          hasVision = true;
          const f = m.matting && m.matting.file;
          if (f && fs.existsSync(path.join(m.path, f))) {
            dtypeMap.set("onnx", { bytes: fs.statSync(path.join(m.path, f)).size, files: 1 });
          }
          dataFiles = [];
        }

        // 扫 onnx/ 子目录，聚合「磁盘上真实存在」的量化档。
        // 前端据此渲染下拉框——绝不能写死档位列表，
        // 否则用户会选到根本没下载的档（如只有 q4f16 却列出 q8/fp16），一加载就 404。
        const onnxDir = path.join(m.path, "onnx");
        if (!isMatting && fs.existsSync(onnxDir)) {
          const all = fs.readdirSync(onnxDir).sort();
          // 档位判定：只有带「主干权重」的档才算真正可加载的量化档。
          // 有些模型目录里会混进辅助 session（embed_tokens / embed_images / vision_encoder），
          // 它们没有 dtype 后缀时会被正则归到 "fp32"，于是凭空多出一个根本装不起来的档
          // （实例：LFM2.5-VL-3B 的 embed_tokens.onnx 是 q4 版的硬链接，约 1 GiB，
          //  旧逻辑把它报成 fp32 档还排在下拉第一位，用户默认选中后必然加载失败）。
          // 这里先按档分组收集文件名，再剔除「只有辅助文件、没有主干」的档。
          const AUX_RE = /^(embed_tokens|embed_images|text_encoder|vision_encoder)$/;
          const MAIN_RE = /^(model|decoder|decoder_model_merged)$/;
          const groups = new Map();
          for (const f of all) {
            const mm = f.match(/^(.*?)(?:_(q4f16|q4f32|q4|q8|int8|quantized|fp16|fp32|f16))?\.onnx(_data(_\d+)?)?$/);
            if (!mm) continue;
            const dt = mm[2] || "fp32";
            if (!groups.has(dt)) groups.set(dt, []);
            groups.get(dt).push({ base: mm[1], size: fs.statSync(path.join(onnxDir, f)).size });
          }
          for (const [dt, entries] of groups) {
            // 主干 session（model / decoder / decoder_model_merged）是档位成立的必要条件；
            // 纯辅助文件的 "档" 一律不算可选量化档。
            const hasMain = entries.some((e) => MAIN_RE.test(e.base));
            if (!hasMain) continue;
            const cur = dtypeMap.get(dt) || { bytes: 0, files: 0 };
            for (const e of entries) { cur.bytes += e.size; cur.files++; }
            dtypeMap.set(dt, cur);
          }
          dataFiles = all.filter((f) => /\.onnx_data(_\d+)?$/.test(f));
        }
      }

      // config.json / processor_config.json 里的能力标志
      let arch = null, hasVideoToken = false, cfgCtx = null, videoProcessor = false, maxImageTokens = null;
      // 模型**自己有没有声明**「我有权重被拆到 .onnx_data 里」。
      // 这一条是 transformers.js 自动去取外部数据的**唯一依据**：声明了它才会去取，
      // 没声明就一个字节都不取，于是 ORT 拿不到权重，加载时必报：
      //   Failed to load external data file "xxx.onnx_data",
      //   error: Module.MountedFiles is not available.
      // 本机 12 个 ONNX 模型里只有 LiquidAI 官方直出的 LFM2.5-VL-1.6B 缺这一条 ——
      // 它是「裸 optimum 导出」，压根不是为 transformers.js 准备的（见 README 6.23）。
      let declaresExternalData = false;
      try {
        const cfg = JSON.parse(fs.readFileSync(path.join(m.path, "config.json"), "utf8"));
        arch = (cfg.architectures || [])[0] || cfg.model_type || null;
        hasVideoToken = cfg.video_token_id != null;
        cfgCtx = cfg.max_position_embeddings || null;
        declaresExternalData = !!cfg?.["transformers.js_config"]?.use_external_data_format;
      } catch {}
      for (const pf of ["processor_config.json", "preprocessor_config.json"]) {
        try {
          const pp = JSON.parse(fs.readFileSync(path.join(m.path, pf), "utf8"));
          const ip = pp.image_processor || pp;
          if (ip && ip.max_image_tokens != null) maxImageTokens = ip.max_image_tokens;
          if (pp.video_processor) videoProcessor = true;
        } catch {}
      }

      const dtypes = [...dtypeMap.entries()]
        .map(([name, v]) => ({ name, bytes: v.bytes, files: v.files }))
        .sort((a, b) => a.bytes - b.bytes);

      return {
        id: m.id, name: m.name, type: m.type, enabled: m.enabled, note: m.note,
        focus: m.focus || null, good: m.good || [], bad: m.bad || [],
        ctx: m.ctx || cfgCtx || null, langs: m.langs || null, modalities: m.modalities || null,
        exists, files, total, hasVision, arch,
        hasVideoToken,        // 模型原生支持视频（如 Qwen3.5 的 video_token_id）
        videoProcessor,       // processor 配置里声明了 video_processor（本版 transformers.js 未实现，仅作参考）
        maxImageTokens,
        declaresExternalData,  // config.json 里声明了「有权重被拆到 .onnx_data」
        dataFiles,             // onnx/ 下真实存在的 .onnx_data 文件名（含 _1 分片）

        // ★ 每模型的「调试台能力卡」：这个页面装哪几个面板、主用途是哪个、摆哪几条一键预设。
        //   改造前这三件事全靠 index.html 里的 18 条全局正则现推，分散在 4 个地方、互相打架
        //   （实测误命中过两次，见 README 6.24）。现在改成「有卡读卡，无卡才回退正则」，
        //   于是「改某个模型的页面」= 打开 shared/capabilities.json 改一行。
        //   卡片缺失 / 写坏 都不影响模型清单本身：这里给 null，前端自动走回退。
        cap: capMap[m.id] || null,
        matting: m.matting || null,

        dtypes,
        url: rel ? "/models/" + rel : null,
      };
    });
    return sendJson(res, { port: PORT, models: out });
  }

  if (pathname === "/" || pathname === "") {
    pathname = "/index.html";
  }

  // /models/... -> E:/SLM/...
  if (pathname.startsWith("/models/")) {
    const rel = pathname.slice("/models/".length);
    const abs = path.join("E:/SLM", rel);
    return serveFile(abs, req, res);
  }

  // dist/ 优先（Vite 构建产物），没有对应文件再回退 browser/ 单文件版
  if (USE_DIST) {
    const fromDist = path.join(DIST_DIR, pathname);
    if (fs.existsSync(fromDist) && !fs.statSync(fromDist).isDirectory()) {
      return serveFile(fromDist, req, res);
    }
  }

  // 其余从 browser 目录取
  const abs = path.join(BROWSER_DIR, pathname);
  return serveFile(abs, req, res);
});

function serveFile(abs, req, res) {
  const norm = path.resolve(abs);
  // 下划线开头的文件/目录一律不对外服务。
  // 它们是开发期的一次性产物（CDP 测试副本 `_t.html`、抽取的 `_chk1.mjs`、临时 profile 目录……），
  // 里面往往带着注入代码（`window.__t` 之类）。如果被浏览器加载，会看到一堆
  // 莫名其妙的报错，排查半天发现是测试残留 —— 这种事最不划算，直接在门口拦掉。
  if (norm.split(/[\\/]/).some((seg) => seg.length > 1 && seg.startsWith("_"))) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("404 Not Found（下划线开头的是临时产物，不对外服务）: " + path.basename(norm));
  }
  if (!fs.existsSync(norm) || fs.statSync(norm).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("404 Not Found: " + norm);
  }
  const st = fs.statSync(norm);
  const type = mimeOf(norm);
  const isHtml = type.includes("text/html");
  const headers = {
    "Content-Type": type,
    "Content-Length": st.size,
    "Accept-Ranges": "bytes",
    // HTML 是开发期天天改的，缓存一小时会让「改了没生效」变成灵异事件；
    // 这里强制每次回源。大文件（ONNX / json）保持长缓存，不拖慢加载。
    "Cache-Control": isHtml ? "no-cache, must-revalidate" : "public, max-age=3600",
  };

  // 支持 Range 请求（大文件分片下载对 ONNX 重要）
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? parseInt(m[2], 10) : st.size - 1;
      headers["Content-Length"] = end - start + 1;
      headers["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
      res.writeHead(206, headers);
      return fs.createReadStream(norm, { start, end }).pipe(res);
    }
  }
  res.writeHead(200, headers);
  fs.createReadStream(norm).pipe(res);
}

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.log("");
    console.log("  ✘ 端口 " + PORT + " 已被占用 —— 十有八九是已经开着一个本服务了。");
    console.log("    先别急着再启一个，浏览器直接打开 http://localhost:" + PORT + " 试试；");
    console.log("    如果确实要重启，先结束旧进程：");
    console.log('      netstat -ano | findstr ":' + PORT + '"');
    console.log("      taskkill /PID <上面最后一列的数字> /F");
    console.log("");
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("");
  console.log("  本地模型测试服务已启动");
  console.log("  ----------------------------------------");
  console.log("  浏览器打开:  http://localhost:" + PORT);
  console.log("  模型清单:    http://localhost:" + PORT + "/api/models");
  console.log("  服务根目录:  E:/SLM");
  console.log("  ----------------------------------------");
  console.log("  按 Ctrl+C 停止");
  console.log("");
});
