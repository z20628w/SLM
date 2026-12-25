# E:\SLM\test — 本地小模型统一测试台

用户手上所有 SLM（小语言模型）的**统一验证与评测入口**。  
已把原来分散的 `lab`（Node 称重台）和 `lab-py`（Python 考场）**全部融合进来**。

三条通道，各司其职：

| 通道           | 语言      | 模型格式        | 干什么                        | 耗时      |
| ------------ | ------- | ----------- | -------------------------- | ------- |
| **node/**    | Node.js | ONNX        | 冒烟测试 + 视觉推理 + 文件校验 + 参数量解剖 | 秒 ~ 分钟  |
| **browser/** | 浏览器     | ONNX        | 带显卡推理，图形界面，**实时摄像头字幕**     | 分钟      |
| **python/**  | Python  | SAFETENSORS | 6 模型完整评测（分阶段 s0–s6）        | 分钟 ~ 小时 |

> **一句话分工**：`node` 管"能不能用"，`browser` 管"看得见效果"，`python` 管"到底有多强"。

**当前登记 17 个 ONNX 模型**：12 个对话模型（Qwen3.5-0.8B/2B/4B + LFM2.5-VL-450M/1.6B/3B + LFM2.5-230M / 350M / 1.2B-Base / 1.2B-Instruct / 1.2B-Thinking / 2.6B）  
+ 5 个抠图 / 分割模型（U²-Net / U²-NetP / Silueta / IS-Net General / BiRefNet General，位于 `E:\SLM\model\Matting\ONNX`）。  
视觉能力已实测跑通。详见[第五节 视觉能力实测](#视觉能力实测node-visionmjs同一张-4k-蓝色抽象壁纸限幅-768)。

---

## 目录结构

```
E:\SLM\test\
├── shared\
│   ├── models.json          ← ONNX 侧模型注册表（新模型在这里登记）
│   └── capabilities.json    ← ★ 每模型一张「调试台能力卡」：装哪几个面板 / 主用途 / 哪几条预设（见 6.24）
├── node\                    ← 通道 1：快速冒烟 + 解剖 + 视觉
│   ├── package.json         依赖 @huggingface/transformers ^4.2.0
│   ├── test.mjs             纯文本冒烟：加载 + 推理
│   ├── vision.mjs           视觉能力：传图推理（支持 Qwen3.5 / LFM2-VL）
│   ├── smoke-new.mjs        三新模型验收（230M 文本 / 1.2B-Base 前向 / VL-1.6B 单图+多图）
│   ├── verify.mjs           文件完整性自检（含"主文件声明的分片"核对）
│   ├── onnxrefs.mjs         ★ 检查 .onnx 内部外部数据引用与磁盘是否对得上（见 6.13）
│   ├── fix-preprocessor.mjs ★ 从 processor_config.json 生成 preprocessor_config.json（见 6.14）
│   ├── anatomy.mjs          参数量解剖（读 safetensors 头，支持 --all / --csv）
│   └── card.mjs             批量对照表（自动发现全部 safetensors 模型）
├── browser\                 ← 通道 2：可视化推理
│   ├── server.mjs           静态服务 + 模型 API，端口 8787（HTML 走 no-cache，改完直接刷新）
│   ├── checks\              ★ CDP 验收全家桶（脚本 + 结论 + 快照都在这里，已归到子目录）
│   │   ├── *-check.mjs      12 个验收脚本：console / slim / loop / multiturn / trunc /
│   │   │                    hud-rounds / hud-sentinel / caption-hud / capsum / extdata / crop-shot
│   │   ├── *.out            对应的结论记录（"✔ 全部 31 条断言通过"）—— 验收证据，不重跑也能看
│   │   ├── snap-capture.mjs 逐台 dump 装配快照 → _snap_<标签>.json（见 6.24）
│   │   ├── snap-diff.mjs    对两份快照逐台比 7 字段（退出码 0 = 完全一致）
│   │   ├── _snap_*.json     改造前后的基线快照（before / after）
│   │   └── _*/              每个脚本跑时生成的临时 Chrome profile（已 gitignore，可随时删）
│   ├── vue\                 ★ Vue 版前端工程（Vite 8 + Vue 3 + TypeScript）—— 单文件就是拆成了它
│   │   ├── index.html       入口（含启动异常兜底面板 + Worker 异常包壳的经典脚本）
│   │   ├── package.json     npm run dev / build / preview
│   │   ├── vite.config.ts
│   │   ├── src\
│   │   │   ├── main.ts      createApp(App).mount('#app') → boot()
│   │   │   ├── App.vue      TopBar + ModelWall + WorkbenchScreen + ModelInfoModal
│   │   │   ├── components\  9 个纯静态模板组件（无 props / 无事件，只负责把元素按 id 渲染出来）
│   │   │   │   TopBar / ModelWall / WorkbenchScreen / ModelInfoModal
│   │   │   │   Sidebar / MainColumn / Rail / ChatCard / CaptionCard
│   │   │   ├── js\          ★ 全部业务逻辑（原单文件 3887 行 JS 的拆分产物）
│   │   │   │   ├── boot.ts  ★★ 接线中枢：mount 之后重放所有 $(id).onclick / 监听（见下）
│   │   │   │   ├── dom.ts   $ / el / setStatus / setState / 格式化
│   │   │   │   ├── state.ts 跨模块共享的可变状态（配 setter）
│   │   │   │   ├── tf.ts    transformers.js 动态加载 + needTF 闸门
│   │   │   │   ├── theme / models / loader / params / chat / stream
│   │   │   │   ├── charts / infer / run / runs / caption / presets
│   │   │   │   └── workbench / route / guide / wall
│   │   │   └── styles\      6 个 CSS（base / layout / hud / bigscreen / modelbench / discoverability）
│   │   └── dist\           ★ 构建产物；server.mjs 优先服务它
│   └── index.html           ⚠ 迁移前的单文件版（5469 行：CSS+HTML+JS 挤在一起），已不再提供服务。
│                            仅作对照保留：想重采「改造前」基线快照时临时把 browser\vue\dist 改名让 server 回退到它。
│                            git 里也有完整快照（commit「迁移前快照」）。
├── python\                  ← 通道 3：完整评测（原 lab-py）
│   ├── scripts\             8 个脚本，s0–s6 流水线
│   ├── out\                 历史评测结果（eval_all.json 等）
│   └── README.md            详细说明
├── data\                    ← 成果表
│   ├── sample.jpg           视觉测试用图
│   ├── 参数量解剖表.md
│   ├── card.csv
│   └── anatomy.csv          （node/anatomy.mjs --csv 生成）
└── README.md                ← 本文件（browser\vue\.vscode\tasks.json 里是一键任务：启服务 / 校验 / 冒烟）
```

### 前端工程：怎么跑

```bash
cd browser\vue           # ← 前端工程在 browser\vue 下，npm 命令都要进这个目录跑
npm run dev              # 开发（Vite dev server）
npm run build            # 构建到 browser\vue\dist\
cd ..\..                 # 回到仓库根
node browser\server.mjs  # 起 8787 服务：browser\vue\dist\ 优先，没有才回退单文件版
```

> **服务谁**：`browser/server.mjs` 先看 `browser\vue\dist\`，有就服务构建产物；没有才回退 `browser/index.html`。
> 所以**改完 `browser\vue\src` 必须 `npm run build`**，否则刷新看到的是上一次的构建（或更糟：旧的
> 单文件版 —— 它已经不维护了，行为会和 `browser\vue\src` 对不上）。

### 迁移后的三条硬约束（改代码前必读）

1. **不能给 import 绑定赋值**。跨模块共享的可变状态都收在 `browser/vue/src/js/state.ts`，
   要改就用它导出的 setter（`setRunning / setLastTruncated / setModel …`）。
   直接写 `running = false` 会被打包器拦下并报 `[ASSIGN_TO_IMPORT]`。
2. **所有顶层 `$(id).onclick / addEventListener` 必须写在 `browser/vue/src/js/boot.ts` 里**，
   由它在 `mount('#app')` 之后统一重放。组件只是静态模板，挂载前 `#app` 是空壳，
   `$()` 全为 `null`；其余模块里只允许在**函数体内**碰 DOM。
3. **`window.__slm` 是验收脚本的唯一入口**（`getters` 读 M / model / running / appSet …）。
   新增可调的东西记得挂上去，别让脚本去猜。

---

## 一、模型存放位置

模型不在本目录，在 **`E:\SLM\model`**，按 `厂商\格式\模型` 三级存放：

```
E:\SLM\model\
├── Qwen\
│   ├── SAFETENSORS\  ← python 通道用（0.8B / 2B / 4B）
│   │   ├── Qwen3.5-0.8B\
│   │   ├── Qwen3.5-2B\
│   │   └── Qwen3.5-4B\
│   ├── GGUF\         ← llama.cpp / Ollama
│   └── ONNX\         ← node / browser 通道用
│       ├── Qwen3.5-0.8B-ONNX\   q4f16  15 文件  635 MiB
│       ├── Qwen3.5-2B-ONNX\     q4f16  15 文件  1.49 GiB
│       └── Qwen3.5-4B-ONNX\     q4f16  16 文件  2.81 GiB
├── phi\SAFETENSORS\Phi-4-mini-instruct-3.8B\
└── Liquid\                        ← 见下方「Liquid 版本谱系」
    ├── SAFETENSORS\   python 通道用（bf16 全量权重）
    │   ├── LFM2.5-350M\                9 文件   681 MiB
    │   ├── LFM2.5-1.2B-Instruct\      10 文件  2.18 GiB
    │   ├── LFM2.5-1.2B-Thinking\      10 文件  2.18 GiB
    │   └── LFM2.5-2.6B\               11 文件  5.04 GiB
    │       ⚠️ 目录内另有 .git\（+5.0 GiB 冗余，见 6.9）
    ├── GGUF\          llama.cpp / Ollama / LM Studio（Q4_K_M 单档）
    │   ├── LFM2.5-350M-GGUF\            219 MiB
    │   ├── LFM2.5-1.2B-Instruct-GGUF\   697 MiB
    │   ├── LFM2.5-1.2B-Thinking-GGUF\   697 MiB
    │   ├── LFM2.5-2.6B-GGUF\            1.56 GiB
    │   └── LFM2.5-VL-3B-DSpark-F16.gguf  ← 散装单文件，未建目录；测试台读不了
    └── ONNX\          node / browser 通道用
        ├── LFM2.5-350M-ONNX\             9 文件   247 MiB   q4f16
        ├── LFM2.5-1.2B-Instruct-ONNX\    9 文件   728 MiB   q4f16
        ├── LFM2.5-1.2B-Thinking-ONNX\    9 文件   728 MiB   q4f16
        ├── LFM2.5-2.6B-ONNX\            10 文件  1.45 GiB   q4f16
        ├── LFM2.5-VL-450M-ONNX\         14 文件   304 MiB   q4f16  ← 视觉
        ├── LFM2.5-230M-ONNX\            10 文件   206 MiB   q4     ← 极小档
        ├── LFM2.5-1.2B-Base-ONNX\       10 文件  1.14 GiB   q4     ← 未后训练基座
        └── LFM2.5-VL-1.6B-ONNX\         15 文件  1.89 GiB   q4     ← 视觉升级档
                                       ↑ 前 5 个是 onnx-community 适配版，后 3 个是 LiquidAI 官方版
```

### Liquid 是谁，版本怎么分

**Liquid AI** 是 MIT CSAIL 分拆的研究公司（2024 年底 A 轮约 2.5 亿美元），  
主打**非 Transformer 架构**——LFM2 用的是"门控短卷积 + 少量 GQA 注意力"的混合骨架，  
专为**手机 / 笔记本 / 嵌入式上直接跑**设计，对标的就是"端侧"这个细分。

官方命名只有两个前缀，别混：

| 前缀         | 含义                    | 本机有没有   |
| ---------- | --------------------- | ------- |
| `LFM2-*`   | 第一代（2025 起）           | ✗ 未下载   |
| `LFM2.5-*` | **第二代，当前主力**（后训练大幅加强） | ✓ 全部是这代 |

到 2026-10-10，`LiquidAI` 名下共 **183 个仓库**，其中 LFM2.5 系列 **125 个**。别被名字骗了——  
**"LFM2.5-XXX" 不等于"能对话"**，官方把它拆成了一条主干 + 一堆任务专线。完整谱系如下：

| 线              | 代表模型                                                                                   | 形态                        | 官方 ONNX       | 本机                   |
| -------------- | -------------------------------------------------------------------------------------- | ------------------------- | ------------- | -------------------- |
| **文本对话**       | 230M / 350M / 1.2B-Instruct / 1.2B-Thinking / 2.6B / 8B-A1B(MoE)                       | 自回归生成                     | ✓ 6 个         | 350M / 1.2B×2 / 2.6B |
| **视觉对话**       | VL-450M / VL-1.6B / VL-3B                                                              | 自回归生成                     | ✓ 3 个         | VL-450M              |
| **日语**         | 1.2B-JP / 1.2B-JP-202606                                                               | 自回归生成                     | ✓ 2 个         | ✗                    |
| **音频**         | Audio-1.5B / Audio-1.5B-JP                                                             | 语音进 / 语音出                 | ✓ 1 个         | ✗                    |
| **Base（未后训练）** | 230M / 350M / 1.2B / 2.6B / 8B-A1B 的 `-Base`                                           | 自回归生成                     | ✓ 仅 1.2B-Base | ✗                    |
| **编码器**        | Encoder-230M / Encoder-350M                                                            | **双向 masked-LM**          | ✗ **无**       | ✗                    |
| **编码器任务专线**    | `-PII-Detector` / `-Spellchecker` / `-Policy-Linter` / `-Prompt-Router` / `-Diffusion` | token-classification / 扩散 | ✗ **无**       | ✗                    |
| **抽取**         | VL-450M-Extract / VL-1.6B-Extract                                                      | 自回归生成                     | ✗ 无（有 GGUF）   | ✗                    |
| **检索**         | Embedding-350M / ColBERT-350M                                                          | 向量（sentence-transformers） | ✗ **无**       | ✗                    |
| **DSpark**     | 各尺寸 `-DSpark`（动态稀疏变体）                                                                  | 自回归生成                     | ✗ 无           | 仅 1 个 GGUF           |
| **MLX**        | `-MLX-4bit`/`5bit`/`6bit`/`8bit`/`bf16`/`nvfp4`…                                       | Apple 芯片专用                | ✗ 无           | ✗（与本机无关）             |

> **ONNX 覆盖实况**：官方给 ONNX 的 LFM2.5 仓库总共只有 **13 个**，本机下了 **8 个**  
> （2026-10-10 补下 3 个：`230M`、`1.2B-Base`、`VL-1.6B`）。  
> 仍缺的 5 个是：`1.2B-JP`、`1.2B-JP-202606`（**日语线，按要求跳过**）、`8B-A1B`、  
> `Audio-1.5B`、`VL-3B`。  
> **任务专线（编码器 / 检索 / 抽取）一个都没有官方 ONNX**——这是它们进不了本测试台的**根本原因**。

文本线里还有个重要分支：**`Base` / `Instruct` / `Thinking`**——  
不是参数差别，而是**后训练配方不同**。  
`Thinking` 把思维链做成了**独立模型**（不像 Qwen3.5 靠 `enable_thinking` 开关切）。

### 为什么 `LFM2.5-Encoder-350M-Spellchecker` 不在测试台里

它在 HF 上真实存在（`LiquidAI/LFM2.5-Encoder-350M-Spellchecker`），定位也对得上用户说的"英文纠错"：  
官方原文是 **"a subword-level GECToR-style grammatical-error-correction tagger，  
covers grammar, spelling, punctuation, and casing"**，ERRANT F0.5 MASTER 复合分 **64.24**。  
但它在**原理上**就跑不了本测试台，有**三重门槛**：

| 门槛                  | 实情                                                                                               | 后果                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| **没有 ONNX / GGUF**  | 仓库里只有 `model.safetensors` + `modeling_gectagger.py`                                              | 浏览器与 node 通道**读不了**（transformers.js 只吃 ONNX）                          |
| **不是生成式架构**         | `architectures: ["GecTaggerForGEC"]`、`model_type: "gec_tagger"`，基座是**双向**的 `LFM2.5-Encoder-350M` | 测试台只注册了 `AutoModelForCausalLM` / `ForConditionalGeneration`，**架构对不上** |
| **依赖自定义 Python 代码** | `auto_map` 指向 `modeling_gectagger.*`，官方明确要求 `trust_remote_code=True`                             | 逻辑在 Python 里，**transformers.js 不认这套**                                 |

它的推理方式也和对话模型完全不同：不是吐字，而是对**每个 token 打一个标签**  
（`num_tags: 128802` —— 13 万个 GECToR 编辑标签），再由 `model.correct()` 这个自定义循环  
反复改写（`max_iter`）拼出结果：

```python
model = AutoModel.from_pretrained("LiquidAI/LFM2.5-Encoder-350-Spellchecker", trust_remote_code=True).float().eval()
print(model.correct(["She go to school every day ."]))   # ['She goes to school every day .']
```

> 要用它，只能走 **`python/` 通道**（+ `trust_remote_code=True`），且输入需**按空格分词**  
> （标点也要隔开），与训练数据格式一致。**它永远不会出现在 `browser/` 或 `node/` 里。**

同理进不来的还有 `-PII-Detector`（个人信息识别）、`-Policy-Linter`、`-Prompt-Router`、  
`-Diffusion`，以及检索线的 `Embedding-350M` / `ColBERT-350M`——**都是"专才"而非"对话模型"**。

### 哪些适合做 SLM

判断标准就三条：**有官方 ONNX、CPU 跑得动、体积可控**。

| 档位        | 体积               | 定位                           | 本机 | 有官方 ONNX |
| --------- | ---------------- | ---------------------------- | -- | -------- |
| 230M      | 206 MiB (q4)     | 极小，压测下限                      | ✓  | ✓        |
| 350M      | 247 MiB (q4f16)  | 极致轻量，嵌入/玩具级                  | ✓  | ✓        |
| 1.2B      | 728 MiB (q4f16)  | **甜点档**，对标 Qwen3.5-0.8B/2B   | ✓  | ✓        |
| 1.2B-Base | 1.14 GiB (q4)    | 未后训练基座，只作微调起点                | ✓  | ✓        |
| 2.6B      | 1.45 GiB (q4f16) | 对标 Qwen3.5-4B，本机最强 Liquid 文本 | ✓  | ✓        |
| VL-450M   | 304 MiB (q4f16)  | 实时视觉，`max_image_tokens: 256` | ✓  | ✓        |
| VL-1.6B   | 1.89 GiB (q4)    | 更强视觉，OCR / 细粒度读图、多图          | ✓  | ✓        |
| 8B-A1B    | ~4.8 GiB         | MoE，本机 8GB 显存放不下             | ✗  | ✓        |

**进不来的**（不是"不想下"，是"下不了"）：

- **MoE 系**（8B-A1B / 24B-A2B）：CPU 已不划算，8GB 显存放不下
- **Audio-1.5B**：虽**有** ONNX，但需要音频前端（麦克风 + 重采样链路），本测试台没接
- **编码器专线 / 检索线 / 抽取线**：**无官方 ONNX**，且多为非生成式架构（见上一节）
- **MLX 系**：Apple 芯片专属，与 Windows 无关

### 三种格式各干什么用

| 格式              | 谁读得懂                                  | 本机用途                               |
| --------------- | ------------------------------------- | ---------------------------------- |
| **SAFETENSORS** | PyTorch / transformers（Python）        | `python/` 通道跑完整评测、以后做微调            |
| **ONNX**        | transformers.js / onnxruntime（JS、浏览器） | **`node/` + `browser/` 测试台，唯一能跑的** |
| **GGUF**        | llama.cpp / Ollama / LM Studio        | 桌面端本地部署，**本测试台读不了**                |

> ⚠️ **GGUF 不参与 node/browser 测试台**——transformers.js 不支持 GGUF。  
> 下它是为了格式齐备（对齐 Qwen 目录），用 Ollama 跑时才需要。  
> 因此 `models.json` 只登记 ONNX，GGUF / SAFETENSORS 不进注册表。

### 两个易混的 Liquid 模型

| 模型                 | 架构                               | 能干什么                     | 本机位置                           |
| ------------------ | -------------------------------- | ------------------------ | ------------------------------ |
| **LFM2.5-2.6B**    | `Lfm2ForCausalLM`                | **纯文本**，128K 上下文，也会输出思维链 | `SAFETENSORS/` `ONNX/` `GGUF/` |
| **LFM2.5-VL-450M** | `Lfm2VlForConditionalGeneration` | **视觉语言**，看图/读屏/OCR       | `ONNX/`                        |

`LFM2.5-VL` 系列的官方 Demo（`LiquidAI/LFM2-VL-WebGPU`）是**实时摄像头字幕**，  
**想复现必须用 VL 版**。旧名 `LFM2-VL` 已被官方标记 deprecated，新一代是本机这套 `LFM2.5-VL`。

> ✅ **官方 ONNX 是原厂适配的**：`config.json` 里带 `transformers.js_config`  
> （`use_external_data_format` + `kv_cache_dtype`），是专门为 transformers.js 导出的，  
> 不像 Qwen 那套是社区（`onnx-community`）转的。

---

## 二、通道 1：node/ —— 快速冒烟与解剖

### 登记新模型

编辑 `shared\models.json`，加一条：

```json
{
  "id": "qwen3.5-2b-onnx",
  "name": "Qwen3.5-2B (ONNX)",
  "type": "image-text-to-text",
  "path": "E:/SLM/model/Qwen/ONNX/Qwen3.5-2B-ONNX",
  "enabled": true,
  "note": "备注"
}
```

- `path` 用正斜杠 `/`
- `enabled: true` 才参与测试
- 含 `vision_encoder` 的目录自动识别为多模态

### 抠图 / 分割模型（单文件 ONNX，独立推理通道）

`E:\SLM\model\Matting\ONNX\<模型名>-ONNX\` 下 5 个单文件 ONNX 权重（U²-Net / U²-NetP / Silueta / IS-Net General / BiRefNet General）  
同样登记在 `shared\models.json`，但 `type: "image-matting"`，走**独立通道**，不经过 transformers.js：

| 环节 | 文件 | 做法 |
| --- | --- | --- |
| 注册表 | `shared/models.json` | 加 `type: "image-matting"` 与 `matting: { file, size, normalize, maskNorm }` |
| 能力卡 | `shared/capabilities.json` | `apps: ["matting"]`、`main: "matting"`，只装配「抠图 / 透明 PNG」面板 |
| 清单接口 | `browser/server.mjs` | 单文件 ONNX 直接按 `matting.file` 扫档位（`name: "onnx"`），不走 `onnx/` 子目录 |
| 前端面板 | `browser/vue/src/components/MattingCard.vue` + `js/matting.ts` | 同源加载 `browser/vue/public/ort/` 下的 `onnxruntime-web`（1.26.0-dev，离线不依赖 CDN），上传图片 → 推理 → alpha 掩码 → 透明 PNG 下载 |
| 装配 | `js/workbench.ts`、`js/route.ts` | 抠图模型隐藏对话输入与 VLM 媒体区；切换模型时释放 ONNX session 与 blob URL |

启动方式不变（`node browser/server.mjs` → `http://localhost:8787`），模型墙会多出「抠图 / 分割模型」分组；  
点进任一抠图模型的工作台，上传照片即可导出透明 PNG。归一化 / 掩码处理默认取 `matting` 配置，  
面板内也可手动切换 `ImageNet / [-1,1] / [0,1]` 与 `min-max / 原始概率` 以适配不同拍摄光照。  
浏览器端建议先用 `u2netp`（4.4 MB）/ `silueta`（42.1 MB）跑通；`BiRefNet General`（927.6 MB）  
在浏览器 WASM 下易内存不足，更适合自托管服务端运行。

**实测矩阵（2026-12-24，Chrome + onnxruntime-web 1.26.0-dev，同源 `/ort/`，测试图 `test/data/sample.jpg` 缩至 2048×1152）**：

| 模型 | 权重 | WebGPU | WASM |
| --- | ---: | --- | --- |
| U²-NetP | 4.4 MB | ✗ `using ceil() in shape computation is not yet supported for MaxPool` | ✓ 5.6 秒 |
| Silueta | 42.1 MB | ✗ `kernel "[Cast] ..." is not allowed to be called recursively` | ✓ 6.7 秒 |
| U²-Net | 167.8 MB | ✗ `kernel "[Transpose] ..." is not allowed to be called recursively` | ✓ 14.0 秒 |
| IS-Net General | 170.3 MB | ✗ `kernel "[Transpose] ..." is not allowed to be called recursively` | ✓ 26.6 秒 |
| BiRefNet General | 927.6 MB | ✗ `kernel "[Gather] /decoder/Gather" is not allowed to be called recursively` | ✗ `std::bad_alloc`（WASM 内存不足） |

结论：WebGPU 在本机主要用于对话模型的 q4f16 块量化档（`GatherBlockQuantized`）；这 5 个标准卷积抠图模型受 ORT WebGPU 后端算子限制，默认走 WASM。BiRefNet 仅建议服务端部署。

### 常用命令

```powershell
cd E:\SLM\test\node

node verify.mjs              # 文件完整性自检（先跑这个）
node test.mjs --list         # 看清单与体积
node test.mjs                # 测所有 enabled 的模型（纯文本冒烟）
node test.mjs --think        # 打开思考模式（默认关闭）
node test.mjs qwen3.5-0.8b-onnx   # 只测指定模型

node vision.mjs              # 视觉能力：0.8B + data/sample.jpg
node vision.mjs lfm2.5-vl-450m-onnx          # 指定模型
node vision.mjs <模型> <图片> "<问题>" <长边上限>  # 全指定（默认限幅 768）

node anatomy.mjs --all       # 解剖 mode 下全部 safetensors 模型
node anatomy.mjs --all --csv # 顺便输出 data/anatomy.csv
node card.mjs --md           # 批量对照表 + 更新 data/参数量解剖表.md
```

> `verify.mjs` 会读 `.onnx` 主文件内嵌的**外部数据引用**，逐个核对分片是否真的存在  
> （只数文件、比总量抓不到漏片，见 6.3）。

> `vision.mjs` 支持 Qwen3.5（`qwen3_5`）与 LFM2-VL（`lfm2_vl`）两个家族，会自动按  
> `config.json` 的 `model_type` 选模型类，并抹平两者在 processor 签名上的差异（见 6.6）。  
> **务必用它的图片限幅功能**——4K 图不限幅会变成 3 万+ 视觉 token，CPU 上要跑 10 分钟。

> `anatomy.mjs` / `card.mjs` **直接读 safetensors 二进制头**，不加载模型、不占显存、无需联网。  
> 它们自动扫描 `E:\SLM\model`，**路径不写死**，目录再挪也不用改代码。


## 四、通道 3：python/ —— 完整评测

**环境**（已装好，不在本目录）：

```
C:\Users\admin\.workbuddy\binaries\python\envs\slmchk\Scripts\python.exe
```

含 torch 2.6.0+cu124（CUDA 可用）、transformers 5.19.0、accelerate、bitsandbytes。

```powershell
set PY=C:\Users\admin\.workbuddy\binaries\python\envs\slmchk\Scripts\python.exe
cd E:\SLM\test\python

%PY% scripts\slm_models.py            # 确认 6 个模型路径都能自动发现
%PY% scripts\s0_load_report.py        # S0 加载总报告（耗时/显存/速度/首句）
%PY% scripts\s1_read_header.py        # S1 读 safetensors 头，不加载
%PY% scripts\s2_anatomy.py --gen --buckets   # S2 分词 + 参数去向
%PY% scripts\s3_chat.py --model 0.8b  # S3 对话 CLI
%PY% scripts\s4_context.py --both     # S4 上下文 + 显存实验
%PY% scripts\s5_quant_compare.py --model 2b  # S5 bf16 vs 4-bit 对比
%PY% scripts\s6_eval.py --all         # S6 20 题评测，6 模型对比（最慢，4B/9B 约 1.8h）
```

详见 `python\README.md`。

---

## 五、实测基线（2026-10-09，RTX 4060 Ti 8GB）

### 6 模型评测通过率（`s6_eval.py --all`）

| 模型              | 精度    | 通过率        | 耗时         |
| --------------- | ----- | ---------- | ---------- |
| Qwen3.5-0.8B    | bf16  | **75%** 🏆 | 0.5 min    |
| Qwen3.5-2B      | bf16  | 70%        | 0.6 min    |
| LFM2.5-2.6B     | bf16  | 70%        | 1.1 min    |
| Qwen3.5-9B      | 4-bit | 65%        | **81 min** |
| Phi-4-mini-3.8B | bf16  | 60%        | 1.7 min    |
| Qwen3.5-4B      | 4-bit | **50%** ❌  | 29.6 min   |

**最小的模型考第一，最大的模型垫底。**  
⚠️ 结论带硬件前提：8GB 装不下 4B/9B 的 bf16 → 被迫 4-bit → 崩坏。**是量化杀死它们，不是"大"本身。**

### 参数量去向（`data\参数量解剖表.md`）

| 模型              | 总参数   | 词嵌入 | 视觉塔 | MTP头 | 注意力  | MLP  | 嵌入占比  |
| --------------- | ----- | --- | --- | ---- | ---- | ---- | ----- |
| Qwen3.5-0.8B    | 0.873 | 254 | 101 | 20   | 234  | 264  | 29.1% |
| Qwen3.5-2B      | 2.274 | 509 | 331 | 61   | 467  | 906  | 22.4% |
| Qwen3.5-4B      | 4.660 | 636 | 334 | 121  | 1305 | 2265 | 13.6% |
| Phi-4-mini-3.8B | 3.836 | 615 | 0   | 0    | 806  | 2416 | 16.0% |
| LFM2.5-2.6B     | 2.697 | 262 | 0   | 0    | 2435 | 0    | 9.7%  |

> 磁盘上**只有这 5 个 safetensors 模型**。`Qwen3.5-9B` 并不存在，  
> 上文 S6 表中的 9B 数据是历史评测结果，模型已不在本机。

### ONNX 侧加载与推理（`node test.mjs`，CPU）

| 模型                   | 体积       | 加载    | 冒烟推理  | 单句总耗时     |
| -------------------- | -------- | ----- | ----- | --------- |
| Qwen3.5-0.8B (q4f16) | 635 MiB  | 1.6 s | 2.2 s | **4.2 s** |
| Qwen3.5-2B (q4f16)   | 1.49 GiB | 2.5 s | 1.6 s | **4.7 s** |
| Qwen3.5-4B (q4f16)   | 2.81 GiB | 3.7 s | 3.2 s | **7.4 s** |

三个模型均输出正常中文，全部通过。4B 需要 **16 个文件**（含 `decoder..._data_1`）。

**Liquid 侧（同一台 CPU）**：

| 模型                   | 档位    | 体积       | 加载     | 推理         | 输出                             |
| -------------------- | ----- | -------- | ------ | ---------- | ------------------------------ |
| LFM2.5-350M          | q4f16 | 247 MiB  | 0.43 s | **0.14 s** | `好好用我来交流。`（弱，但不再崩坏）            |
| **LFM2.5-230M**      | q4    | 206 MiB  | 0.54 s | **0.29 s** | 正确给出 JSON 骨架 `{"张三": "30…` ✔   |
| LFM2.5-1.2B-Instruct | q4f16 | 728 MiB  | 0.83 s | **0.68 s** | `我是一个智能助手，能够回答你的问题并提供有用的信息。`   |
| LFM2.5-1.2B-Thinking | q4f16 | 728 MiB  | 0.80 s | 7.41 s     | `<think>嗯，用户让我用一句话自我介绍…`（思考链）  |
| **LFM2.5-1.2B-Base** | q4    | 1.14 GiB | 2.45 s | 0.42 s     | `一个省。该省的首府是市城。`（**基座未对齐，非崩坏**） |
| LFM2.5-2.6B          | q4f16 | 1.45 GiB | 1.90 s | 12.50 s    | 完整自我推理（也会思考）                   |

**粗体的三个是 2026-10-10 补下**并当场实测的（视觉那个见下一节）。  
**1.2B-Base 的输出要这样读**：它是**没做过指令对齐的基座**，答非所问属于**预期行为**——  
本次只验证"能载入、能前向、吐字连贯"，不验证问答质量。它在本测试台里的价值是**当微调起点**，  
不是当对话模型用。

**读法**：350M / 1.2B-Instruct 是**实时应用档**（百毫秒级）；两个会思考的  
（Thinking / 2.6B）单次要 7~12 s——它们会先把推理链写出来，  
`max_new_tokens` 必须给大才能看到最终答案。**Liquid 的"思考"是模型自带的，  
不需要也不接受 `enable_thinking` 开关。**

| 模型   | 文件数    | 外部数据分片                               |
| ---- | ------ | ------------------------------------ |
| 0.8B | 15     | 3 组 × 1 片                            |
| 2B   | 15     | 3 组 × 1 片                            |
| 4B   | **16** | decoder **2 片** + embed 1 + vision 1 |

### 视觉能力实测（`node vision.mjs`，同一张 4K 蓝色抽象壁纸，限幅 768）

| 模型                 | 体积          | 视觉 token | 颜色       | 形状描述            | 推理        |
| ------------------ | ----------- | -------- | -------- | --------------- | --------- |
| Qwen3.5-0.8B       | 635 MiB     | 1344     | ❌ 说"紫色"  | ✓ 曲线            | 4.5 s     |
| Qwen3.5-2B         | 1.49 GiB    | 1344     | ✓ 蓝色     | ✓ 曲线            | 5.7 s     |
| Qwen3.5-4B         | 2.81 GiB    | 1344     | 💥 崩溃    | —               | —         |
| **LFM2.5-VL-450M** | **301 MiB** | **256**  | ✓ **蓝色** | ✓ **流动波浪 + 渐变** | **2.9 s** |

**2026-10-10 补测 LFM2.5-VL-1.6B**（`node smoke-new.mjs`，合成纯色图，非上面那张壁纸）：

| 用例   | 输入              | 输出                   | 推理     |
| ---- | --------------- | -------------------- | ------ |
| 单图辨色 | 512×512 纯绿      | **`绿色。`** ✔          | 3.87 s |
| 多图辨色 | 512×512 纯红 + 纯蓝 | **`红色，蓝色。`** ✔（顺序也对） | 6.09 s |

载入 3.71 s，`processor = Lfm2VlProcessor`、`image_processor = Lfm2VlImageProcessor`。  
**多图这条是关键**：它是本测试台「视频抽帧 → 多帧喂模型」路线的**前提条件**。

**结论**：

- **Liquid 450M 是性价比之王**——体积最小（1/5 的 2B）、速度最快、描述最细。它胜在  
  `max_image_tokens: 256`（Qwen3.5 是 3 万+，见图 6.6），天生为实时视觉设计。
- **Qwen3.5-0.8B 认错颜色**：说明 0.8B 的视觉对齐偏弱，颜色这种细节不可靠。
- **Qwen3.5-4B 图像推理必崩**：纯文本正常（7.4 s），一旦带图就在推理阶段被静默杀死，  
  stderr 全空，疑似 native OOM。**别在 4B 上试图像**。

---

## 六、踩坑记录（重要）

### 6.1 Qwen3.5 必须用显式模型类 + transformers.js 4.2.0

**最关键的坑**，症状极隐蔽：模型能加载、能生成 token，但**输出是乱码或只有一两个字**。

| 项目  | 错误做法                          | **正确做法**                              |
| --- | ----------------------------- | ------------------------------------- |
| 库版本 | 4.3.1                         | **4.2.0**                             |
| 模型类 | `AutoModelForImageTextToText` | **`Qwen3_5ForConditionalGeneration`** |

**原因**：自动推断类对 `qwen3_5` 架构会映射到**错误实现**——加载不报错，但张量布局对不上，  
生成的 token id 超出有效词表范围，解码出来就是无意义字符。

```javascript
import { Qwen3_5ForConditionalGeneration } from "@huggingface/transformers@4.2.0";
const model = await Qwen3_5ForConditionalGeneration.from_pretrained(path, { dtype: "q4f16" });
```

**诊断技巧**：打印生成的 token 数组。id 普遍大于 15 万（Qwen 词表规模）说明用错模型类。

> Python 侧同理：读 `config.json` 的 `architectures` 字段，含 `ConditionalGeneration` 就用  
> `AutoModelForImageTextToText`，否则 `AutoModelForCausalLM`。

### 6.2 解码必须先把 Tensor 转成普通数组

```javascript
// 正确：先转数组，再丢掉 prompt 部分
const allIds = Array.from(out.data, (x) => Number(x));
const genIds = allIds.slice(inputLen);      // slice(inputLen) = 丢掉前 inputLen 个
const text = processor.tokenizer.decode(genIds, { skip_special_tokens: true });
```

**易错点**：`out.slice(null, inputLen)` 是**保留**前 N 个，方向相反，写错就只输出提示词回显。

### 6.3 下载 ONNX 必须核对"主文件声明的分片"，不能只看文件数/体积

**2026-10-09 实测踩坑**：4B 的 q4f16 档下载后，"15 个文件 / 2531 MiB"看起来完全正常，  
`verify.mjs` 也说"文件齐全"——**但一加载就报**：


```
Error: file was not found locally at ".../Qwen3.5-4B-ONNX/onnx/decoder_model_merged_q4f16.onnx_data_1"
```

**根因**：4B 的 `decoder_model_merged_q4f16` 是 **4 个文件**（不是 3 个），  
分片 `.onnx_data` + `.onnx_data_1` 各约 1.93 GiB / 350 MiB。漏了 `_data_1`。  
而 `embed_tokens_q4f16.onnx_data` 恰好也是 350 MiB——下载时两个同尺寸文件被互相覆盖，  
**文件数对得上、总体积也几乎对得上**，所以靠"数文件 / 比总量"根本发现不了。

**正确做法**：`.onnx` 主文件内部就写明了它需要哪些外部分片。它是 protobuf，  
外部数据文件名以可见 ASCII 字符串存储，直接扫字符串即可，**不需要 onnxruntime**：

```javascript
const buf = fs.readFileSync("decoder_model_merged_q4f16.onnx");
const re = /([A-Za-z0-9_.-]+\.onnx_data(?:_\d+)?)/g;
const txt = buf.toString("latin1");
let m, refs = new Set();
while ((m = re.exec(txt)) !== null) refs.add(m[1]);
// refs = { "decoder_model_merged_q4f16.onnx_data", "decoder_model_merged_q4f16.onnx_data_1" }
```

> `verify.mjs` 的「外部数据分片」一节已实现此检查（已通过负向测试：移走分片会报红且退出码 1）。

**各档分片数参考（Qwen3.5）**：

| 模型         | decoder 分片 | embed | vision |
| ---------- | ---------- | ----- | ------ |
| 0.8B q4f16 | 1          | 1     | 1      |
| 2B q4f16   | 1          | 1     | 1      |
| 4B q4f16   | **2**      | 1     | 1      |

**下载工具建议**：不要用 `git clone`（会拉全 24 个档约 41 GiB）；也不要盲目 `curl` 循环。  
用仓库 API 列清单再下是唯一可靠方式：

```
https://www.modelscope.cn/api/v1/models/<org>/<repo>/repo/files?Root=onnx&Revision=master
```

### 6.4 Qwen3.5 全系默认开思考模式，小模型会被"想"死

`Qwen3.5` 的 chat 模板支持 `enable_thinking`（0.8B / 2B / 4B 三个尺寸**都有**）。  
默认开启，症状是：输出以 `Thinking Process:` 开头，`max_new_tokens` 全烧在推理链上，  
**看不到最终答案**。

```javascript
const text = processor.apply_chat_template(messages, {
  add_generation_prompt: true, tokenize: false,
  enable_thinking: false,          // ← 关键
});
```

实测 4B：开思考 **33.1 s** 且无答案；关思考 **7.4 s** 且答案正常。  
`test.mjs` 默认关闭，`--think` 可临时打开做对比。

### 6.5 同一份代码适配多个模型家族，有三个"静默陷阱"

加了 Liquid 之后才踩出来的。三处都不会报"你参数传错了"，而是拐着弯炸。

**① processor 的参数顺序是反的**

```js
// Qwen3.5 : _call(text, images)
// LFM2-VL : _call(images, text)   ← 反的！
```

传反了不会报签名错误，而是把**字符串当图片**送进 image processor，在 `image.size` 处炸：

```
TypeError: undefined is not iterable (cannot read property Symbol(Symbol.iterator))
  at Function.preprocess (... const [srcWidth, srcHeight] = image.size;)
```

**极易误诊**——因为 `RawImage.size` 本身完全正常（实测就是 `[3840,2160]`），  
去查 RawImage 纯属白费功夫。要看的是**库源码里那个类的 `_call` 形参顺序**  
（`node_modules/@huggingface/transformers/dist/transformers.node.mjs`）。

**② `RawImage.resize()` 是 async 且返回新对象**

```js
image = await image.resize(nw, nh);   // await 和接返回值，两个都不能少
```

| 写法                                   | 后果                                                |
| ------------------------------------ | ------------------------------------------------- |
| `image.resize(nw, nh)`               | 原地没变，`pixel_values` 纹丝不动，**看起来缩放了其实没生效**          |
| `image = image.resize(nw, nh)`       | 拿到 Promise，属性全 undefined → 触发上面那个 `image.size` 报错 |
| `image = await image.resize(nw, nh)` | ✔ 正确                                              |

**③ Liquid 的 chat template 用了 transformers.js 不认的语法**

`chat_template.jinja` 里的 `{% generation %}` / `{% endgeneration %}` 会让 minijinja  
解析器直接抛 `SyntaxError: Unknown statement type: generation`。

兜底：手拼 ChatML。格式取自官方模板（`bos` + `<|im_start|>role` + `<|im_end|>`，  
图片占位符就是 `<image>`）：

```js
text = "<|startoftext|><|im_start|>user\n<image>" + prompt + "<|im_end|>\n<|im_start|>assistant\n";
```

**通用教训**：新增一个模型家族时别假设 API 一致。先查库源码里那个类的 `_call`  
形参顺序和 `@param` 注释，比反复试参数快得多。`vision.mjs` 已把这三处都做成了  
自动适配 + 兜底，见 `isLiquid()` / `infer()`。

### 6.6 图片必须限幅，否则 4K 图能把 CPU 跑到 10 分钟

Qwen3.5 的 `preprocessor_config.json` 把 `size.longest_edge` 设成 **16777216（=4096²）**，  
等于不设限。实测一张 3840×2160 的图会产生 **32640 个视觉 token**：

| 图片处理         | 视觉 token | 推理耗时        |
| ------------ | -------- | ----------- |
| 原图 3840×2160 | 32,640   | **593.9 s** |
| 限幅长边 768     | 1,344    | **4.5 s**   |

**慢了 132 倍**。视觉 token 数随边长平方增长，限到 768 就够描述用了。  
`vision.mjs` 和浏览器页面都已内置这个限幅（默认 768，页面上抓帧默认 320）。

> 对照：LFM2-VL 的 `max_image_tokens: 256` 是写在模型配置里的硬上限，  
> 所以它天然快——这就是它能做实时视频字幕的原因。

### 6.7 纯文本模型必须走 chat template（否则小模型直接崩坏）

**2026-10-09 实测**：`test.mjs` 早期版本对纯文本模型直接喂裸句子  
（`tokenizer("你好，请用一句话自我介绍。")`），结果：

| 模型          | 裸文本输出                     | 走 chat template 后 |
| ----------- | ------------------------- | ----------------- |
| LFM2.5-350M | `**例：**` 无限重复             | `好好用我来交流。` ✔      |
| LFM2.5-2.6B | `你是...（以下是...）... 请问...？` | 完整自我推理 ✔          |

小模型没见过"原始续写"这种格式，只有 ChatML 包装（`<|im_start|>user...`）  
才认得这是对话。**Instruct / Thinking 类模型一律要走 `apply_chat_template`。**

```js
const text = tokenizer.apply_chat_template(messages, { add_generation_prompt: true, tokenize: false });
const inputs = tokenizer(text, { return_tensors: "pt" });
```

> Liquid 的模板用了 `namespace()` / `is not string` / `| tojson` 等 Jinja 语法，  
> minijinja 恰好都支持。但**仍要留 try/catch 兜底手拼 ChatML**——见 6.5③。

### 6.8 verify.mjs 曾把视觉专属文件当成通用必需（已修）

纯文本 Liquid 模型刚下完时，`verify.mjs` 报"缺少 3 个必需文件"：

```
✘ configuration.json   ✘ preprocessor_config.json   ✘ processor_config.json
```

**这是误报**。这三个是**视觉模型专属**（图像处理器 + ModelScope 元数据），  
纯文本模型本来就没有。同理"精度档不足 6 个文件"的警告，也是按 Qwen VLM  
（decoder + embed_tokens + vision_encoder 三组）设的阈值——  
Liquid 纯文本只有一个 `model_q4f16`（`.onnx` + `.onnx_data`），**2 个文件就是完整**。

**已修**：`verify.mjs` 现在先扫 onnx 目录判断有没有 `vision_encoder`，再按类型决定  
必需文件清单与档位阈值（视觉 6 / 纯文本 2）。顺手还修了一处分片正则漏算  
`_data_1` 的 bug（`model_q4f16.onnx_data_1` 之前没被计入档位统计）。

### 6.9 git clone 的模型目录里藏着双份磁盘占用

`SAFETENSORS/LFM2.5-2.6B` 实测占 **10.08 GiB**，但模型本体只有 **5.16 GiB**。  
多出来的 4.9 GiB 在 `.git\lfs\objects\` 里——git-LFS 会把每个大文件的**完整副本**  
再存一份在 `.git` 内部。

| 目录                 | 工作区      | .git 内   | 实际占用          |
| ------------------ | -------- | -------- | ------------- |
| Liquid LFM2.5-2.6B | 5.16 GiB | 4.92 GiB | **10.08 GiB** |
| Qwen3.5-4B（同理）     | ~8.9 GiB | ~8.9 GiB | **17.4 GiB**  |

**教训**：用 `git clone` 下 HF 大模型，**磁盘占用翻倍**。只想留权重就删 `.git`  
（代价是不能 `git pull` 更新）。本次新增的 Liquid 模型全部改用  
**HF API 列清单 + 直下文件**，不产生 `.git`。

### 6.10 流式输出的标签会被 token 切断（页面解析必须留 HOLD 缓冲）

页面要把 `<think>` / `<tool_call>` 这些标签从流式文本里剥出来渲染，直觉写法是  
「正则找完整标签 → 切分」，**这个写法必然偶发丢失**。

**症状**：大多数时候正常，偶尔思考区少一截、或正文里冒出半截 `<tool_` 字样。  
而且**不可复现**——取决于 tokenizer 怎么切。

**根因**：标签就是普通文本，会被 token 边界切开。`<tool_call>` 可能吐成：

```
"<tool"  →  "_ca"  →  "ll>"
```

第一片里没有完整标签，正则找不到；若此时判定「没标签」直接当正文冲刷出去，  
后面的标签就永远拼不回来了。

**正确做法**：**永远保留尾部 N 个字符不下发**（`HOLD` 取最长标签长度即可，本页 14），  
只冲刷前面确定安全的部分，剩下的等下一片拼接再判。

```js
const HOLD = 14;                       // 最长标签 12 字符，留 2 字符余量
const keep = Math.max(0, buf.length - HOLD);
if (keep > 0) { flushText(buf.slice(0, keep)); buf = buf.slice(keep); }
// buf 留到下次 feed() 再拼
```

**代价**：流式末尾会「欠」下不到 14 个字符，必须在 `streamer.end()` 时补一次  
**尾部冲刷**（此时不再保留，`keep = buf.length`）。漏了这一步，最后几个字会凭空消失。

> 本页解析器已按此实现，并用 7 个边界用例做过回归（开标签被切三块、初始已在 think 内、  
> 关闭标签被切断、HOLD 不丢字、标签后紧跟内容等）。

### 6.11 页面报 `Cannot access 'x' before initialization` —— 顶层同步调用撞上 TDZ

**症状**：页面**整个脚本失效**——状态栏停在初始值、模型清单空白、所有按钮无反应，  
控制台第一行就是 `Uncaught ReferenceError: Cannot access 'chart' before initialization`。

这不是拼写错误，是**执行顺序**问题：

```
顶层 IIFE initTheme()        ← 模块求值时同步执行
  → applyTheme(t)
    → drawChart()            ← 这里被调到
      → 读 chart.clientWidth ← 而 const chart 声明在 1000 行之后 → TDZ 炸
```

三个要点：

- **函数声明会被提升，它引用的 `const` / `let` 不会。** `drawChart` 能调用，  
  但函数体读 `chart` 时仍在暂时性死区。**能调用 ≠ 能执行。**
- **`typeof` 救不了**：对 TDZ 变量 `typeof x` **同样抛 ReferenceError**  
  （与"未声明变量"不同），所以 `if (typeof chart === "undefined")` 这种守卫**无效**。
- **`let/const` 重复声明是 SyntaxError**，不能"在后面再声明一次覆盖"，  
  必须**先删原位、再在前面加**（本页两处声明就是这么搬到模块变量区的）。

**修法**：把被提前引用的状态声明**上移到模块变量区**，与其他全局状态放一起，  
从根上保证「声明早于任何同步调用」。别用 try/catch 掩盖。

> 反面教材：**别把报错原文抄进注释**。本页曾在注释里写 `Uncaught ReferenceError: ...`  
> 作为说明，结果后续用 grep 扫 DOM dump 时命中，误判成"页面仍有错误"，白查一轮。  
> 改成中文描述「无法在初始化前访问 'chart'」即可。

> **2026-10-10 二次踩坑（改仪表盘时）**：给 `applyTheme()` 加了 `drawGauge()`，  
> 又炸了一次 TDZ（先是 `gauge`，搬上去后又变成 `M`）。**说明「往上搬变量」只是治标**——  
> 只要"顶层同步 IIFE 会画图"这个结构还在，每加一个绘图依赖就会再踩一次。  
> **治本改法**：`applyTheme(t, redraw = true)`，初始化时传 `redraw=false`（只定主题不画图），  
> 首次绘制统一交给文件末尾的启动块。**初始化阶段不要碰渲染依赖。**
>
> **同时加了启动异常面板** `#bootErr`（body 中最前面的一个 `<script>` 挂 `error` /  
> `unhandledrejection` 监听）：模块脚本在**求值期**抛错时页面会静默半死，  
> 这个面板把错误直接摊在页面上。这次两个 TDZ 就是靠它一眼看到的——  
> 比开 DevTools 或 `--dump-dom` 里 grep 快得多。
>
> **顺带一提，无头浏览器验证时踩的坑**：`--headless=new --screenshot` 会吃  
> `server.mjs` 的 `Cache-Control: max-age=3600`，**改完页面截图还是旧的**（两次截图字节完全相同）。  
> 加 `?v=$(date +%s)` 破坏缓存即可；这也是本轮把 HTML 改成 `no-cache` 的直接原因。

### 6.12 Qwen2VL 系的 image_processor 只支持【单图】，多图必须自己打补丁

**现象**：给 Qwen3.5-0.8B 一次性喂 2 张图（视频抽帧就是这条路），在 `model.generate()` 之前就抛  
`TypeError: Cannot read properties of undefined (reading 'reduce')`。Liquid 的 LFM2.5-VL-450M 同样两图却完全正常。

**根因**（`src/models/qwen2_vl/image_processing_qwen2_vl.js`）：`Qwen2VLImageProcessor._call()` 把多张图当成**批维**丢给基类，  
末尾写死 `image_grid_thw = new Tensor('int64', [grid_t, grid_h, grid_w], [1, 3])` —— **永远只输出 1 条 grid**。  
实测 2 张 448×448 得到 `dims=[1,3]`（而非 `[2,3]`），因为两张图被 `temporal_patch_size` 当成时间对合并了。  
于是 `Qwen2VLProcessor._call()` 里 `while (t.includes('<|image_pad|>'))` 循环第二圈取 `image_grid_thw_list[1]` → `undefined` → `.reduce` 炸。  
`Qwen2_5_VLProcessor` / `Qwen3VLProcessor` 都是 `extends Qwen2VLProcessor {}` 空壳，一并继承这个缺陷。

**补法**（页面里 `qwenMultiImageInputs()`）：逐张图单独跑 `image_processor([img])`，得到每张的 `pixel_values`（`[N,H]`）  
与 `image_grid_thw`（`[1,3]`，`t=1`）；再用 `cat(..., 0)` 沿 dim0 拼 `pixel_values`、把 grid 堆成 `[N,3]`；  
最后手工把 prompt 里的每个 `<|image_pad|>` 展开成 `grid_t*grid_h*grid_w / merge_size²` 个占位符。

**坑中坑**：展开占位符**不能**直接把 `<|image_pad|>` 换成更多 `<|image_pad|>`——`while` 会反复吃到自己刚展开出来的那些，  
于是 `index` 一路越界。正确做法是库同款的两阶段替换：先换成 `<|placeholder|>`，循环结束后再 `replaceAll` 换回 `<|image_pad|>`。  
另：`int64` 张量的 `tolist()` 出来是 **BigInt**，混算会报 `Cannot mix BigInt and other types`；对 `[1,3]` 维的 `tolist()` 返回的还是**扁平**数组，  
取 `[0]` 得到标量。稳妥起见直接读 `.data`：`Array.from(t.data, Number)`。

**实测**：0.8B 喂「红 / 蓝」两图 → 输出「这两张图分别是**粉色**和**蓝色**」，顺序正确（`input_ids` 423，`pixel_values` `[1568,1536]`）。  
→ **两个家族现在都支持多图**，视频抽帧功能成立。

### 6.13 ONNX 的外部数据文件名是**写死在 .onnx 内部**的，改名必须成对

**这是 2026-10-10 补下 VL-1.6B 时踩到的、最值钱的一条。**

LiquidAI 官方仓库给的 ONNX 文件名，与 transformers.js **期望的名字不一致**：

| 官方仓库里的名字                                     | transformers.js 要的名字           |
| -------------------------------------------- | ------------------------------ |
| `decoder.onnx` / `decoder_q4.onnx`           | `decoder_model_merged_q4.onnx` |
| `embed_images.onnx` / `embed_images_q4.onnx` | `vision_encoder_q4.onnx`       |
| `embed_tokens`                               | `embed_tokens`（同名）             |

transformers.js 的 `ImageTextToText` 类在 `session_config.js:56-66` 里**硬编码**了这三个 session 名，  
`options.model_file_name` **对它无效**（那个开关只对 encoder-only / decoder-only 生效）。  
所以想让库认出模型，**只能改文件名**。

**但是——只改 `.onnx` 文件名会炸**：

```
Exception during initialization: file_size: The system cannot find the file specified.:
  "...\onnx\decoder_q4.onnx_data"
```

根因：**ONNX 的外部数据（`.onnx_data`）文件名，是记录在 `.onnx` 文件内部 protobuf 的  
`TensorProto.external_data.location` 字段里的**。你把 `.onnx` 改名成 `decoder_model_merged_q4.onnx`，  
它内部照样写着"我的权重在 `decoder_q4.onnx_data`"。ONNX Runtime 打开 `.onnx` 后，是**按内部记录的名字**  
去同目录找数据文件的——**完全无视外层文件叫什么**。

**正确修法**：让 `.onnx_data` 的名字**等于 `.onnx` 内部记录的名字**。

| 文件      | 库要读的 `.onnx` 名                 | 必须让数据文件叫                    |
| ------- | ------------------------------ | --------------------------- |
| decoder | `decoder_model_merged_q4.onnx` | `decoder_q4.onnx_data`      |
| vision  | `vision_encoder_q4.onnx`       | `embed_images_q4.onnx_data` |

于是 **`.onnx` 与 `.onnx_data` 名字不配对，是正常的、必须的**。别看着别扭就"顺手改成一致的"——  
那样立刻回到 `file_size: cannot find the file`。

**怎么查内部记录的名字**：扫 `.onnx` 二进制里 `external_data.location` 的字符串（工具 `node/onnxrefs.mjs`）。  
本次实测：

| 模型                                     | `.onnx` 内部记录                           | 磁盘上的数据文件                    | 结果           |
| -------------------------------------- | -------------------------------------- | --------------------------- | ------------ |
| VL-1.6B `decoder_model_merged_q4.onnx` | `decoder_q4.onnx_data`                 | `decoder_q4.onnx_data`      | ✔            |
| VL-1.6B `vision_encoder_q4.onnx`       | `embed_images_q4.onnx_data`            | `embed_images_q4.onnx_data` | ✔            |
| VL-1.6B `embed_tokens_q4.onnx`         | **无外部引用（权重全内联，536 MiB）**               | —                           | ✔            |
| VL-450M（onnx-community 版）              | `decoder_model_merged_q4f16.onnx_data` | 同名                          | ✔ 所以它从来没出过问题 |
| 230M `model_q4.onnx`                   | `model_q4.onnx_data`                   | 同名                          | ✔            |


> **推论**：**onnx-community 适配版内外自洽**（重新导出时名字就对齐了）；  
> **LiquidAI 官方版需要手工桥接**。以后下官方 ONNX，**先跑一遍 `node/onnxrefs.mjs` 再决定怎么摆文件**。

> **为什么不直接改 `.onnx` 内部那个字符串？** 因为 `location` 是 protobuf 的 length-delimited 字段，  
> 改名字（20 字符 → 33 字符）要同步修正**该字段本身、它所在的 TensorProto、GraphProto、  
> 以及整个 ModelProto 的嵌套长度前缀**（varint）。任何一层漏改，整份文件报废。**不值得冒险。**

### 6.14 LiquidAI 官方仓库常缺 `preprocessor_config.json`

`AutoImageProcessor` **只读 `preprocessor_config.json`**（`FEATURE_EXTRACTOR_NAME` 写死，**没有回退逻辑**），  
而官方 VL 仓库只给了 `processor_config.json`（其中 `image_processor` 是个**嵌套对象**）。

不补的话，`AutoProcessor.from_pretrained()` 在取图像信息时就会炸。  
**补法**：把 `processor_config.json` 里的 `image_processor` 对象**扁平化**出来，  
自己写成 `preprocessor_config.json`，并补上 `processor_class` 字段（工具 `node/fix-preprocessor.mjs`）。

补完之后：

- `processor = Lfm2VlProcessor`
- `image_processor = Lfm2VlImageProcessor` ← 配置里写的是 `Lfm2VlImageProcessorFast`，  
  但库会**自动剥掉 `Fast` 后缀**（`AllImageProcessors[key?.replace(/Fast$/, '')]`）。**这是设计如此，不是 bug。**

### 6.15 VL-3B 官方仓缺 `embed_tokens_q4.onnx`，用 NTFS 硬链接桥接

LiquidAI 官方 VL-3B 的 q4 档只给了 `embed_tokens.onnx`（fp32，1 GiB），  
没有 `embed_tokens_q4.onnx`。而 transformers.js 按 dtype 后缀找文件（`q4→'_q4'`），**无档位回退**。

**修法**：`fs.linkSync('embed_tokens.onnx', 'embed_tokens_q4.onnx')` —— NTFS 硬链接，inode 相同、
**零额外磁盘占用**。注意：server 扫描时会把硬链接分别归入 q4 / fp32 两档各统计一次，
所以列表里 q4(3741MiB) + fp32(1000MiB) 看起来"总量偏大"，但 **q4 档自身的数字是准确的**，实际磁盘只占一份。

同批评估的 **LFM2.5-Audio-1.5B 判定不支持**：transformers.js 4.2.0 没有注册 `lfm2_audio` 类型
（src 与 dist 均无），且该模型是双向语音（`audio_detokenizer`/`vocoder_depthformer` 语音输出），
超出库 `AudioTextToText`（只支持 `audio_encoder` 语音输入）的能力范围。未下载。

### 6.16 Liquid VLM 无图推理 = 直接崩 `Cannot read properties of null (reading 'size')`

**浏览器端实测（2026-10-10）**：VL-450M 加载正常，不带图直接文本推理，必崩：

```
推理失败：Cannot read properties of null (reading 'size')
```

根因链（transformers.js 4.2.0 源码级确认）：
`Lfm2VlProcessor._call(images, text)` 把 `images` **原样**传给 `image_processor`，
基类 `ImageProcessor._call` 里 `if (!Array.isArray(images)) images = [images]` 把 **null 包成 `[null]`**，
随后 `preprocess(null)` 读 `image.size` → TypeError。

Qwen 家族没这个问题（processor 内部判空），所以这是 **Liquid 路径独有的坑**。

**修法**（browser/index.html 已修）：Liquid 无图时绕开 processor，直接走 tokenizer：

```js
inputs = imgList.length
  ? await processor(imgsArg, promptText)
  : await processor.tokenizer(promptText, { return_tensors: "pt" });
```

### 6.17 Liquid 多图/视频抽帧：`<image>` 标记数必须严格等于图片数

**浏览器端实测（2026-10-10）**：VL-450M 喂 4 帧视频抽帧，必崩：

```
推理失败：Number of tokens and features do not match: tokens: 256, features 1024
```

数字对得死死的：**256 = 1 张图的视觉 token，1024 = 4 帧 × 256**。

根因：`Lfm2VlProcessor._call` 按 prompt 里 `<image>` 标记**逐个**消费 `image_sizes[idx]`，
标记数 < 图片数 → 展开出的视觉 token 少于 vision encoder 产出的 feature 行数 → 在
`default_merge_input_ids_with_features` 里抛错。而 index.html 的 ChatML 兜底函数
`buildChatML(text, hasImage)` 原来收的是**布尔值**——4 帧也只放 1 个 `<image>` 标记。

**修法**（browser/index.html 已修，node 侧真实 processor 验证通过）：
1. `buildChatML(text, imageCount)` 改收数量，`"<image>".repeat(imageCount)`；
2. 加保险丝：Liquid 路径无论 prompt 从模板还是兜底产出，`<image>` 标记数 ≠ 图片数就重建 prompt。

验证（`node/smoke-vl450m-processor.mjs`，4 张 256×256 测试图）：

| 场景                | 展开后 `<image>` token 数 | 期望 feature | 结果   |
| ----------------- | ---------------------- | ---------- | ---- |
| 1 标记 4 图（旧行为）      | 256                    | 1024       | ✘ 必崩 |
| 4 标记 4 图（修复后）      | 1024                   | 1024       | ✔ 匹配 |

> 顺带验证了 Qwen 家族主模板无恙：`apply_chat_template` 对 N 张图正确产出 N 个 `<|image_pad|>`
> （1/2/4 张实测），`qwenMultiImageInputs` shim 的逐个展开顺序也正确。

### 6.18 其他

| 问题                   | 原因                                           | 解决                                                 |
| -------------------- | -------------------------------------------- | -------------------------------------------------- |
| `curl` 报参数歧义         | PowerShell 里 `curl` 是 `Invoke-WebRequest` 别名 | 用 **`curl.exe`**                                   |
| `cd /d` 报错           | `/d` 是 cmd 参数                                | PowerShell 直接 `cd 路径`                              |
| ModelScope 网页大小对不上   | 网页用 MiB，API 字段用十进制                           | **以网页为准**                                          |
| ONNX 加载 404          | `.onnx_data` 的 MIME 类型                       | server.mjs 已处理                                     |
| `Module.MountedFiles is not available` | 权重被拆到 `.onnx_data`，但没被递进浏览器端 ORT                | 见 **6.23**（server 报 `dataFiles`，前端走 `session_options.externalData`） |
| 输出被思考链吃满 / 正文一个字都没有 | Qwen3.5 默认开思考，思考链先吃掉全部预算 | 见 **6.25**。⚠ 注意：`max_new_tokens` 给到 512 也**不够**（0.8B 实测 1024 仍被吃满、正文 0 字），小模型请直接关思考模式 |
| 输出停在半句，看着像"没渲染完" | 可能是**显示层**被 CSS 截断，也可能是**生成层**被预算掐断 | 先分清：CSS 截断见 **6.19**（已去掉 `max-height`）；预算掐断见 **6.25**（气泡里会出现 `.trunc-note` 标记） |
| 小模型 bf16 装不下         | 8GB 显存                                       | `bitsandbytes` 4-bit（python 侧自动判断阈值 6GB）           |
| PowerShell 里 `&&` 报错 | PS 5.1 不支持 `&&`                              | 敲 `cmd` 切到 CMD，或用 `;`                              |
| PS 里 `2>nul` 报错      | `nul` 是 cmd 写法                               | PowerShell 用 `2>$null`                             |
| 字幕台在跑，但吞吐 / 抖动 / 时序 / 占用环全定格 | `silent` 一个开关同时关了「不进对话流」和「不刷遥测」两件不相干的事 | 见 **6.28**（已拆出独立的 `hud` 开关，`silent` 只管对话流） |
| 字幕像图片识别，一帧一帧解释单张画面 | 逐帧字幕本就只回答「这一帧是什么」；想问「这一整段讲了什么」是另一类需求 | 见 **6.29**（字幕台新增「总结这一整段」，就着已载入视频等间隔抽帧） |
| 提问后无限循环（同一小块字复读到掐断） | 温度 0 纯贪心 + `repetition_penalty=1.0` + 小模型 → 复读机回路（数学必然，不是 bug） | 见 **6.30**（LoopGuard 默认开会自动掐断并给调教处方；压不住再抬重复惩罚 1.1~1.2 / 温度 0.6 / 换 1.2B+） |
| 点了「停止」后台还在跑、还在算 | 旧实现只把 token 停喂给解析器，`generate` 照样跑完预算 | 已改为**真中断**（6.30：`InterruptableStoppingCriteria.interrupt()`，与复读掐断共用） |
| 提问输入在左侧单独一栏，写问题和看结果要来回横跳 | 布局问题不是 bug：「输入」卡原本住在侧栏，与中列对话区分离 | 见 **6.32**（输入区整体搬进对话卡底部 `.composer`，上看历史、下接输入；侧栏 7 → 6 → 5 张卡） |

---

### 6.19 思考正文被 `max-height` 悄悄截断，最后一行半句断掉

**现象**（用户截图）：思考块标着"思考过程 1351 字"，正文从开头一路显示，最后**半句话**断在框底：
`…Also, perhaps touch`。看起来像"内容没生成完"。

**根因**：`.think-body` 上写着 `max-height: 30vh; overflow-y: auto`，但**全文件没有任何一处滚动过它**。
于是长思考永远只显示最前面 30vh，后面全被藏进一个细得几乎看不见的内层滚动条里。
更糟的是它和外层 `.stream` 形成**嵌套滚动**，滚轮停在哪一层都不对。

**同一个"看不全"还有第二个成因**：`flushNow()` 里无条件 `streamEl.scrollTop = streamEl.scrollHeight`。
用户往上翻去看完整思考时，**每一帧都被拽回底部**——体验上同样是"看不全"。

**修法**：

1. `.think-body` **删掉 `max-height` / `overflow-y`**，正文一律完整展开；滚动统一交给外层 `.stream`
   （贴底跟随 / 底部渐隐 / 满屏 / 提示条都在那儿，只有一层滚动）。
   想短一点就点标题栏折叠——折叠是**显式且有 ▾/▸ 提示**的，而不是被悄悄截断。
2. `flushNow()` 改成**粘性跟随**：改 DOM **之前**先量"用户是否本来就贴底"
   （`scrollTop + clientHeight >= scrollHeight - 24`），只有贴底才自动滚到底。
   顺序很重要——改完 DOM 再量，`scrollHeight` 已经变了，量不准。
3. 提示条字数把**思考正文也算进去**（只统计 `t.text` 的话，纯思考轮会显示"共 0 字"，自相矛盾）。

**验证**：用 1464 字的思考正文注入演示页，无头截图核对——正文从"第 1 段"连续显示到"第 21 段"，
底部提示条显示"共 **1548** 字"（= 1464 思考 + 84 正文），截断消失。

---

### 6.20 「报错在 drawGauge 里」，其实是那段代码在 Console 的作用域里跑

**现象**（用户截图）：Console 一条 `Uncaught ReferenceError: $ is not defined`，
栈是 `at __t.flow (评估 (1651))`；`Sources` 面板同时停在 `index.html:2553`。
用户据此判断"就是 `drawGauge` 方法里的报错"——**从代码位置看，这个判断本身没错**。

**事实核对**：

| 事实 | 值 |
| ---- | -- |
| `drawGauge` 定义 | `index.html:2517–2588` |
| `index.html:2553` 真实内容 | `ctx.lineWidth = 1; ctx.strokeStyle = cTrack;`（**没有 `$`**） |
| `drawGauge` 里用到 `$` 的行 | **2582–2586**（`if ($("gPeak")) $("gPeak").textContent = …`） |
| `$` 的定义 | **1495 行** `const $ = (id) => document.getElementById(id);` —— 模块私有 |
| 页面自身运行 | **0 条未捕获异常 · 0 条 console 报错** |

**根因**：`$` 是**模块作用域的 `const`**，`drawGauge` 在模块内 → `$` 可见 → 页面自己调用**从不报错**。
真正报错的是**在 Console / `Runtime.evaluate` 里执行的那段等价代码**：它的作用域里没有 `$`。
DevTools 把这种脚本标注为「评估 (行号)」——**它跟页面自己抛的错长得一模一样，这是最容易误判的地方。**

**确认手法**（`browser/console-check.mjs` 已内置这组回归）：把 `drawGauge:2582` 那行原样丢进
`Runtime.evaluate`，修复前稳定复现 `ReferenceError: $ is not defined`（原始栈 `at <anonymous>:1:1`），
而页面自身的异常计数**始终是 0**。两个数字放在一起，结论就没有第二种可能。

**修法**：不删不绕，给模块开一道**显式的调试出口**（`window.$` + `window.__slm`，见第九节末）。
现在 Console 里写 `$("gPeak")`、`__slm.drawGauge()` 都能跑，同一段代码不会再"看人下菜"。

**教训**：`评估 (行号)` 是 **Console 脚本**的标记，**不是页面文件的行号**。
看到"页面报错"先问一句：这条错是**页面抛的**，还是**我刚在 Console 里跑的那段**抛的？
硬指标只有两个——正式页面里 `typeof window.__t` 必须是 `'undefined'`，
且 `console-check` 的未捕获异常计数必须是 **0**。

> ⚠️ **但别把这条结论用过头。** 本节说的只是"那条 `$ is not defined` 是 Console 的"，
> **不等于 drawGauge 没问题** —— 同一个函数里确实还藏着一个**页面自己会抛**的真 bug：
> `T is not defined`，见 **6.21**。用户指认的位置是对的，只是踩了两个独立的坑。

---

### 6.21 推理一开始就崩、页面却一声不吭 —— 三元表达式的「惰性求值」把 bug 藏住了

**现象**（用户原话）：*「0.8b 模型加载后一点开始（推理）就报错，但页面上没显示出错误。」*
截图里 DevTools `Sources` 停在 `index.html:2553` 附近（`drawGauge` 内）。

**真正的错误行是 2586**（改完现在是 2589）：

```js
$("gTag").style.color = running ? T.err : "";
```

**`drawGauge()`（2517–2588）里从来没有定义过 `T`。**
`const T = themeColors();` 只出现在**其它 5 个 `draw*` 函数各自的函数体内**：

| 行号 | 所在函数 |
| ---- | -------- |
| 2683 | `drawCtxRing()` |
| 2772 | `drawRadar()` |
| 2880 | `drawPipe()` |
| 2949 | `drawJitter()` |
| 3021 | `drawTreemap()` |

那 5 个 `T` 都是**各自函数内的局部变量，`drawGauge` 引用不到** ——
它是从别的函数复制这段代码时被带过来的"外来户"。

**为什么藏得这么深（三层叠加）**：

1. **三元是惰性求值的**：`running ? T.err : ""` 只在 `running === true` 时才求值 `T.err`。
   页面空闲 → 走 `""` 分支 → **`T` 就算不存在也绝不报错**。
   所以任何"打开页面等一会儿"的探针（包括之前的 `console-check`）**全部测不出来**。
2. **守卫提前 return**：`drawGauge()` 开头 `if (!gauge || !gauge.clientWidth) return;`。
   停在索引墙时 `gauge` 在隐藏的 screen 里、宽度为 0 → **函数体一行都不跑**。
   只有**点进模型工作台**，canvas 才可见、才走到底。
3. **报错面板被 CSS 藏住了（这才是真正的原因）**：异常其实**是**被正常上报的 ——
   这条路径由 `token_callback_function → queueMetrics() → requestAnimationFrame(() => paintMetrics())` 驱动，
   rAF 回调里抛的异常会正常触发 `window.onerror`，兜底面板 `#bootErr` **确实收到了文案**。
   问题在于 `.status` 的默认 `display` 是 `none`、只有 `.status.show` 才是 `block`，
   而兜底脚本当初只写了 `el.hidden = false`、**漏了 `.show` 类** → 面板 `offsetHeight` 始终是 **0**。
   **所以不是"没报错"，是"报了但看不见"** —— 详见 **6.22**。

**实证**（`console-check.mjs` 内的等价表达式；同一 VM 作用域里 `T` 同样未定义）：

```
三元惰性：false ? T.err : ""   = 没报错，值=""                              ← 空闲，不触发
三元求值：true  ? T.err : ""   = 报错 → ReferenceError: T is not defined    ← running=true，必炸
修复后：  true  ? cErr : ""    = 没报错，值="#f87171"                       ← 正常
```

**修法**：`drawGauge` 本来就有一套自己的取色变量（`cA / cB / cTrack / cMuted / cText`），
补一个同族的 `cErr` 把 `T.err` 换掉 —— 不引入第二种风格，也不去动别的函数：

```js
const cErr = css.getPropertyValue("--err").trim() || "#f87171";
…
$("gTag").style.color = running ? cErr : "";
```

**给测试工具补的课**（比这个 bug 本身重要）：

- `console-check.mjs` 原来只测首页 —— 首页那 6 个 `draw*` 全都在守卫处 return，
  **函数体后半段一行都没被覆盖**。现已补上「**点第一张卡进工作台**」这一步。
- 补了「**不带 try 手调 `drawGauge()`**」探针 —— 首页那次调用是**无效**的（clientWidth=0）。
- 补了「**三元求值对照**」探针，专门钉死这类"只在特定状态下才求值"的表达式。

**教训**：

- **`a ? b : c` 是惰性求值**。只测"空闲态"的探针，**测不出只在运行态才求值的表达式**。
  报错行看起来人畜无害，是因为它旁边那个条件恰好是 false。
- **函数开头的可见性守卫（`clientWidth === 0 → return`）会制造测试盲区**：
  页面不报错，可能只是**那段代码压根没跑**。
- 用户说"一点开始就报错"，就要**先把那个状态复现出来**（running=true / 进工作台），
  而不是在初始状态下反复探针。

---

### 6.22 兜底面板"存在但不可见" —— 光去掉 `hidden` 是不够的

**现象**：用户报「推理一开始就报错，但**页面上没显示出错误**」。
可 `#bootErr` 兜底面板（1394 行那个 classic script 注册的 `window.addEventListener("error")`）
明明就是为这个场景写的 —— 那它为什么没出现？

**根因**：CSS 里两条规则合起来是个陷阱（216–221 行）：

```css
.status      { display: none; }     /* 作者样式 */
.status.show { display: block; }
```

`#bootErr` 的初始写法是 `<div class="status err" id="bootErr" hidden>`，而兜底脚本只做了：

```js
el.hidden = false;        // 只去掉 [hidden] 的 UA 样式 display:none
el.textContent = msg;
```

**`[hidden]` 的 UA 样式优先级低于作者样式** —— 去掉 `hidden` 属性之后，
`.status { display: none }` 依然生效，面板**还是看不见**。
模块里的 `setStatus()` 一直是对的（`node.className = "status show " + cls`），
只有这个 classic script 里的兜底 `show()` 漏了 `.show`。

**实证**（`console-check.mjs` 自测；故意在页面里投一个未捕获异常）：

```
对照：不含 .show 的 .status 高度   = 0px                                  ← 光去掉 hidden 也看不见
自测前 hidden / class / 高度       = true  / "status err"      / 0px
投放一次故意的未捕获异常
自测后 hidden / class / 高度       = false / "status err show" / 54px     ← 修好后真的可见
自测后文案                         = "启动脚本异常：Uncaught Error: …"
```

**修法**：兜底 `show()` 里补一行 `el.classList.add("show")`。

**教训**：

- 这个坑和「四个必踩的坑」里 `#screenWork` 那条是**同一个**：
  **`[hidden]` 永远输给作者样式里的 `display`**。
  凡是"用 `hidden` 属性控制显隐"的元素，只要它身上还挂着别的、带 `display` 的类，
  就必须**同时管好那个类的 `display`**，否则 `hidden = false` 只是个寂寞。
- **验证显隐一律用 `offsetHeight` / `getBoundingClientRect()`，不要看 `hidden` 属性**。
  属性说"显示了"，布局可能说"高度 0"（和 `--dump-dom` 查不出层叠问题是一个道理）。
- 用户第二次说"页面上没显示出错误"时，就该去查**报错通道本身**是否通畅 ——
  而不是继续找"谁把异常吞了"。**兜底机制也要被兜底。**

---

### 6.23 大模型炸在 `Module.MountedFiles is not available` —— 浏览器端没有「自己去读盘」这回事

**现象**（用户截图，LFM2.5-VL-1.6B / q4 档，点「加载模型」）：

```
加载失败：
Can't create a session. ERROR_CODE: 1, ERROR_MESSAGE:
/mnt/vss/_work/1/s/onnxruntime/core/optimizer/optimizer_execution_frame.cc:72
onnxruntime::OptimizerExecutionFrame::Info::Info(const std::vector<const Node *> &,
const InitializedTensorSet &, const std::filesystem::path &, const IExecutionProvider &,
const std::function<bool (const std::string &)> &, const logging::Logger &)
[ONNXRuntimeError] : 1 : FAIL :
Failed to load external data file "decoder_q4.onnx_data",
error: Module.MountedFiles is not available.
```

**先说一个我踩的坑。** 这条报错里那串 `/mnt/vss/_work/1/s/onnxruntime/...` 乍看像"某个路径"，  
我一开始把它当成了模型路径，进而怀疑页面拼出了一个根本不存在的目录。**完全错**：

- `/mnt/vss/_work/1/s/` 是 **onnxruntime 自己的编译机路径**，在编译时被写进 wasm，  
  用来在崩溃信息里标明"哪一行 C++ 源码"。它跟你的磁盘**没有任何关系**。
- 真正有用的只有最后半句：`Failed to load external data file "decoder_q4.onnx_data"`。

> 教训：**别在低分辨率截图上逐字读。** 放大（`PIL` 裁切 + 3× 放大）之后，  
> `/mnt/vss/_work/1/s/onnxruntime/core/...` 一眼就是源码路径，不至于白绕一大圈。

#### 机制：三方接力，缺一棒就报这句

| 环节 | 代码 | 干什么 |
| --- | --- | --- |
| ORT C++（wasm 内） | `onnxruntime/core/framework/external_data_loader.cc` | `if (!Module.MountedFiles) return 1;` → 再 `Module.MountedFiles.get(fileName)` |
| `fileName` 从哪来 | `.onnx` 内部 protobuf 的 `TensorProto.external_data.location` | 即 `decoder_q4.onnx_data`（**外层文件叫什么它不关心**，见 6.13） |
| `MountedFiles` 谁来灌 | ORT-web `lib/wasm/wasm-core-impl.ts:357` → `wasm.mountExternalData(path, data)` | 数据来自 `sessionOptions.externalData`，key 就是这个 `path` |
| `sessionOptions.externalData` 谁来填 | transformers.js `dist/transformers.web.js` `getModelDataFiles()` | **只有** `use_external_data_format` 为真时才去取文件 |

**只有 Python / Node 那种能读文件系统的 ORT，才会直接按 `location` 去同目录把文件捞起来。  
浏览器里这一棒必须由 JS 补上** —— 这就是为什么这个模型在 Node 里跑得好好的。

transformers.js 自动补这一棒的**唯一开关**是：

```js
options.use_external_data_format  ??  config["transformers.js_config"].use_external_data_format
```

而且它**按自己的命名规则**拼数据文件名（不是读 protobuf）：

```js
const baseName = `${fileName}${suffix}.onnx`;              // decoder_model_merged + _q4 + .onnx
names.push(`${baseName}_data`);                            // → decoder_model_merged_q4.onnx_data
```

于是有两类模型会挂：① 压根没声明 → **一个字节都不取**；② 声明了但磁盘上名字对不上 → 404。

#### 本机实证：12 个 ONNX 模型，只有这一个没声明

```
$ node -e "…读每个 model 的 config.json.transformers.js_config.use_external_data_format…"
qwen3.5-0.8b / 2b / 4b、lfm2.5-vl-450m、350m、1.2b×3、2.6b、230m、vl-3b   → 有声明（11 个）
lfm2.5-vl-1.6b-onnx                                                        → 没有 ← 就是它炸
```

为什么只有它没有：**LiquidAI 官方仓库给的是「裸 optimum 导出」，压根不是给 transformers.js 用的**
（官方 `onnx/` 里只有 `decoder` / `embed_images` / `embed_tokens`，连 `decoder_model_merged`  
`vision_encoder` 这两个 session 名都没有，所以 6.13 才要手工改名桥接）。  
`onnx-community/*` 那种**专为 transformers.js 重导**的版本才会把这一条和文件名一起对齐 ——  
**所以"同一个模型的 onnx-community 版从来不出事，官方版要修一堆东西"**。

#### 修法：不动模型文件，前端把这一棒补上

`.onnx` 里那个 `location` 字符串**不能改**（protobuf 嵌套长度前缀，见 6.13 末尾），  
所以不去碰模型文件，改由前端主动登记：

1. **`browser/server.mjs`**：扫 `onnx/` 时顺手报两个字段 ——
   - `declaresExternalData`：`config.json` 里有没有那一句声明；
   - `dataFiles`：`onnx/` 下**真实存在**的 `.onnx_data`（含 `_1` 分片）文件名。
2. **`browser/index.html`**：加载前，若 `!declaresExternalData && dataFiles.length`，就走
   transformers.js 官方支持的兜底入口：

   ```js
   session_options: { externalData: dataFiles.map(f => ({ path: f, data: "onnx/" + f })) }
   ```

   为什么 `path` 直接用文件名就够：**本项目约定「磁盘上 `.onnx_data` 的文件名 == protobuf 的 `location`」**（6.13），  
   所以文件名天然就是 ORT 要查的那个 key。`data` 给字符串时，transformers.js 会自己去 `fetch` 它。
3. 已经声明过的 11 个模型 `session_options === undefined`，**行为一个字节都没变**（分支直接跳过）。

多登记的那几个文件对不需要它的 session 无害：ORT 只是按 `location` 按需查表。

#### 实测（这次是决定性的，不是推理）

| | 修前 | 修后 |
| --- | --- | --- |
| 点击后发出的 `.onnx_data` 请求 | **0 条** | **6 条**（`decoder_q4.onnx_data`、`embed_images_q4.onnx_data`，3 个 session 各一轮），全部 **HTTP 200** |
| `MountedFiles` 报错 | 有 | **无** ✔ |
| `#loadStatus` | `加载失败：Can't create a session …` | **`加载完成，耗时 15.3 秒。架构 lfm2_vl → …`** ✔ |
| 新增未捕获异常 | — | **0 条** |

验收脚本：`browser/extdata-check.mjs`（CDP 起 Chrome → 打开 `#/m/lfm2.5-vl-1.6b-onnx` → 点「加载模型」→  
同时听 `Runtime.exceptionThrown` 与 `Network.requestWillBeSent`，结果落 `browser/extdata-check.out`）。

> ⚠ **顺带一个坑：别去掉非 HTML 的缓存头。**  
> 3 个 session 都会登记同一份清单，所以同一个 `.onnx_data` 会被**请求 3 次**。  
> 现在靠 `server.mjs` 给非 HTML 发的 `max-age=3600` + transformers.js 的 `INFLIGHT_LOADS` 去重，  
> 实际只从磁盘走一遍（15.3 秒就加载完 1.9 GB 就是证据）。  
> 如果把那个缓存头删掉，1.13 GiB 的 decoder 数据会被**完整拉三遍**。

#### 以后遇到这类问题怎么自查

1. 报错里看到 `Failed to load external data file "X.onnx_data"` → 记住 `X` 就是 ORT 要的 key；
2. `node/onnxrefs.mjs` —— 确认磁盘上确实有叫 `X` 的文件（名字 ≠ protobuf 记录时它会直接报出来）；
3. `curl.exe http://localhost:8787/api/models` → 看该模型 `declaresExternalData` 是不是 `false`；
4. 是 `false` 就别再折腾模型文件了 —— 前端 `session_options.externalData` 这条路才是正解。

---

### 6.24 一个模型的「页面长相」曾散在 4 处、靠 18 条全局正则互相打架 —— 改成声明式能力卡

**起因**：用户一句「现在这个写法有点不好维护每一个模型吧」。

**先说清楚这不是「一个模型一个 HTML 文件」的问题**。`browser/index.html` 是 4700 行的**单文件装配器**，
12 个模型的页面（`#/m/<id>`）全是它按模型数据现算出来的。不拆成 12 个 HTML 的理由：

| 理由 | 具体 |
| ---- | ---- |
| 90% 是共享的 | 4700 行里 CSS + 全部渲染函数 + 推理管线都共用；本节的 `MountedFiles` 修复就是活例子——单文件改 2 处，12 文件就要改 12 处 |
| 档位必须现扫磁盘 | 下拉框的量化档（q4f16 / q4 / …）由 `server.mjs` 扫 `onnx/` 得出，写死就会让用户选到没下载的档，一加载 404 |
| 模型目录会变 | 加/删一个模型目录，索引墙与工作台自动跟着变，不用动 HTML |

**真痛点**是另一回事：**一个模型的「页面长相」被切在 4 个地方**，改一个模型要同时记得四处。

| 在哪 | 决定什么 |
| ---- | -------- |
| `shared/models.json` | `good` / `bad` / `focus` / `ctx` / `modalities`（事实） |
| `buildApps()` 里 6 条正则 | 装哪几个面板 |
| `PRESET_RULES` 里 12 条正则 | 摆哪几条一键预设 |
| `buildPresets()` 里的家族前缀 / `isLiquid` / `arch` 分支 | 零散特判 |

而且这 **18 条正则都是「全局」的**（对每条 `good` 原文跑），新模型的官方文案可能被**老正则误命中**，悄悄改掉别人的页面。实测踩过两次：

- `/多语言|语种|语言/` 撞上 `LFM2.5-1.2B-Base` 的「**语言**/领域专属助手的微调起点」——基座模型白得一条多语言预设；
- `/图像描述|…|图像/` 撞上 `VL-1.6B` 的「高分辨率**图像**（原生 512×512 免放大…）」——那条讲的是分辨率，不是任务。

**改法：声明式能力卡。** 新增 `shared/capabilities.json`，每个模型一张显式卡：

```json
"lfm2.5-vl-3b-onnx": {
  "apps": ["chat", "media", "long"],
  "main": "media",
  "presets": ["vqa", "ocr", "multilang"],
  "note": "多图 / 高清图 / OCR，但官方没点名实时字幕，所以不装字幕台，主用途退回 media。"
}
```

- `apps` —— 这台子装哪几个面板（`chat | media | frames | caption | detect | tool | long`），**数组顺序 = 侧栏 / 主区排列顺序**；
- `main` —— 主用途，决定哪张折叠卡默认展开、索引墙徽章与 CTA 文案；
- `presets` —— 摆哪几条一键预设，顺序 = 按钮顺序；
- `note` —— 写人看的：「为什么它是这几个面板」，下次改之前先读这句。

装配器改成 **「优先读卡，无卡才回退正则」**：

```
buildApps(m)      → m.cap.apps ? 直接用 : deriveAppKeys(m, x)   ← 回退 = 改造前那套正则
pickWorkMode(m)   → m.cap.main ? 找它  : 按 caption>detect>media>frames>tool>long>chat 挑
buildPresets(m)   → m.cap.presets ? 按序取 : 老逻辑
```

`server.mjs` 的 `/api/models` 每条加一个 `cap` 字段（按 mtime 缓存，**改完卡片刷新页面即生效，不用重启服务**）。
卡片读不到 / 写坏了**不连累模型清单**：给 `null`，前端自动全部走回退。

**边界划清**（这条很重要，否则又会退化成"改一处要跨两处找"）：

- 本文件只管**页面结构**；官方 `good` / `bad` / `focus` 仍在 `shared/models.json`——**事实改那边，页面改这边**；
- ⚠ 标记（本机跑不动的媒体面板）**不写进卡片**，仍由 `bad` 现算（`visionBlocked`）；
- 面板说明里那句"官方原文"默认从 `good` 现捞，卡片可用 `src` 覆盖；
- **故意不抽「家族默认值 / 继承」**：宁可 12 张卡各自写全，也不要为了少打字引入一层间接——那正是本次要消灭的东西。

**验收：改造前后逐台对账。** 改造前先用 CDP 把 12 台的真值 dump 成 `_snap_before.json`，
改完再 dump 一份 `_snap_after.json`，`node snap-diff.mjs` 逐台比 7 个字段：

```
✔ lfm2.5-vl-1.6b-onnx   7/7 字段一致（4 项 · 主 实时画面字幕）
✔ lfm2.5-vl-450m-onnx   7/7 字段一致（5 项 · 主 实时画面字幕）
✔ qwen3.5-4b-onnx       7/7 字段一致（4 项 · 主 长上下文）
…
★ 12/12 逐字段完全一致 —— 卡片驱动的第一天行为 = 改造前一模一样。
```

比的是 `appKeys`（面板集合）/ `main` / `mainT` / `apps[]`（标题 + ⚠ + 是否主用途）/ `presets` / `captionMounted` / `appCount`。

**加新模型时怎么做**：登记进 `shared/models.json` → 打开 `capabilities.json` 补一张卡（`note` 写清依据）→
`node snap-diff.mjs` 式地看一眼页面。**没补卡也能跑**（走回退），但那只是垫底，别依赖。

---

### 6.25 「说一半就停、遥测也定格」—— 不是卡死，是 `max_new_tokens` 被思考链吃光了

**症状（用户 2026-10-10 报）**：Qwen3.5-0.8B 问「你能干什么，你的能力边界是什么」，
思考块停在半句 `I can write code (but not always in`，**正文一个字都没有**；
同时「吞吐遥测 / token 间隔抖动 / 解码速度」全部不动了。用户的判断是"卡住了/没渲染完"。

> 别和 **6.19** 混：那次也是"停在半句"，但那是**显示层**的假截断（`.think-body` 上的
> `max-height: 30vh` 把内容藏了，内容其实生成完了）。这次是**生成层**的真截断 ——
> DOM 里就只有那么多字。分辨方法：看正文区。6.19 只有思考块被切，正文正常；
> 这里**正文是空的**，因为模型压根没轮到写正文。

**第一步先纠一个我自己的读图错误**：用户截图里那个计数我一开始读成 **363 字**，
据此反推"计数和可见内容对不上，肯定还有别的问题"，差点又跑偏。
原图其实是 **1920×957**，而 Read 工具把它降采样到 1088×579 —— 9 被糊成了 3。
**先把图裁切放大再下结论**（工具：`browser/crop-shot.mjs`，零依赖，借 headless Chrome 自己渲染）。
真实值是 **963 字**，963 ÷ 256 ≈ 3.76 字符/token，正是英文的正常比值 —— 线索当场就闭合了。

**实测三档（`node/browser` 真跑，WebGPU，qwen3.5-0.8b）**：

| 场景 | 预算 | 实际生成 | 思考块 | 正文 |
| ---- | ---- | -------- | ------ | ---- |
| 页面默认（思考**关**） | 256 | 256 打满 | **0 字** | **438 字** ✔ |
| 复刻截图（思考**开**） | 256 | 256 打满 | **963 字** | **0 字** ✘ |
| 思考开、预算 ×4 | 1024 | 1024 打满 | **4297 字** | **0 字** ✘ |

结论：**`enable_thinking` 一开，Qwen3.5-0.8B 就会一直"想"；思考链先吃掉全部预算，正文根本没轮到写。**
把预算翻 4 倍也救不回来（4297 字还在想），因为对 0.8B 这种尺寸，"开思考"几乎等价于"看不到答案"。

> 这正是 **6.4** 早就写下的结论（"Qwen3.5 全系默认开思考，小模型会被想死"）——
> 命令行那侧默认关着思考，所以一直没暴露；**页面把开关交给了用户，却没有任何提示**，
> 于是用户一勾就必然踩中，还以为是页面坏了。

**遥测为什么也"不动"**：因为**生成已经正常结束了**，图表定格在最后一帧是正确行为。
采样脚本专门验了这件事 —— 「生成还在跑、HUD 却不动」的连续采样次数 = **0**，**不存在锁死**。

> 但顺着这条线确实挖到一处**潜在**锁死：`queueMetrics()` 里
> `metricQueued = false` 之后连着调 4 个 `draw*`，其中任何一个抛异常，
> 都会让 `metricQueued` 永久停在 `true` —— 之后所有 `queueMetrics()` 立刻 return，
> 表现就是「文字还在出，但遥测/抖动/解码速度全部定格」，而且只报一次错、极难对上号。
> 本次没触发，但已经逐个 `try` 兜住（一处坏掉不拖垮其余，错误照常可见）。

**修法（都在 `browser/index.html`）**：

| # | 改动 | 作用 |
| - | ---- | ---- |
| 1 | 生成结束后判定「打满 `max_new_tokens`」，再分「结束时仍停在思考区」/「正文中途断掉」两种 | 不再无条件报「完成 · ok」 |
| 2 | 气泡里插入 `.trunc-note`，就写在断掉的位置上，附**两个一键按钮**（关掉思考模式重跑 / 抬预算重跑） | 把"为什么没说完"直接摆在症状旁边 |
| 3 | `aiTurn.truncated` 落进对话数据，重渲染历史时标记照旧出现 | 换模型 / 重渲染后不会退化成一段没头没尾的残文 |
| 4 | 勾上「思考模式」当场给风险提示（`#thinkWarn`）；带模型名，换模型自动重算 | 事前拦一次，而不是事后猜 |
| 5 | 速度表状态标签：结束态从含糊的 `HOLD` 改成 **`DONE` / `CUT 截断`** | "一圈不动的仪表 + HOLD" 被读成"卡住"——这正是本次报障的一半 |
| 6 | `queueMetrics()` 逐个 `try` | 堵住上面那条潜在锁死 |
| 7 | 重跑前用 `lastUserPrompt()` 回填提问 | 见下面那条"A3 第一次是红的" |

**验收（`browser/trunc-check.mjs`，一次性跑完诊断 + 断言）**：

```
A1 ×3  勾上思考模式 → 出现并可见风险提示；取消 → 提示清空
A2 ×7  复刻场景：打满 256 · 正文 0 字 · 思考块 963 字
       ★ .trunc-note 出现且可见 · 2 个按钮 · runStatus 变 warn · 不再谎报「完成」
A3 ×3  点「关掉思考模式重跑」→ 思考开关真的被关 · 正文 > 0 字 · 标记不再出现
Q1-b   预算 1024 仍被掐断（证明"只抬预算"不够），标记照常识别
```

> **A3 第一次是红的，这恰恰是验收脚本存在的意义。** 点「重跑」拿到的是「请输入问题」——
> 因为一轮跑完时 `$("prompt").value = ""` 会把输入框清空，而重跑按钮没回填，
> 按钮看起来点了完全没用。光看代码是看不出来的（值在另一处被清掉）。
> 修法两件事：
> ① `lastUserPrompt()` 从 `chat[]` 里取最后一条 user 轮的原文回填；
> ② 「关掉思考模式重跑」**顺带把预算抬到至少 1024** —— 不然刚躲开思考链又立刻撞预算，
> 用户的感受还是"点了没用"（关思考后 256 token 对一段中文回答本来就紧）。

> **为什么不动默认的 256**：它的作用只是"让第一次点下去别等太久"（尤其大模型跑 CPU）。
> 调大等于给所有人翻倍等待，而"不够用"这件事现在已经**看得见、一键能改**了 ——
> 点过一次「抬到 1024」之后滑块就停在 1024，同一会话里不用再点第二次。

---

### 6.26 多轮对话时整个 HUD 是死的 —— `genCount` 把 prompt 长度白扣了一刀

**怎么发现的**：修 6.25 时顺手看了一眼各轮的「首 token 延迟」，
发现 A3 那轮是 **61.7 秒**、其它轮只有 3~4.5 秒。
去查这个异常（结论：偶发，见文末），结果**在看数据的过程中撞见了真问题**：

```
B2（第 2 轮，带 history）  prompt=81 token   生成 40 token   首token=null  解码速度=0
B3（第 3 轮，带 history）  prompt=133 token  生成 40 token   首token=null  解码速度=0
```

**正文一直在正常流，但「首 token 延迟 = 空 / 解码速度 = 0 / 吞吐曲线空 / 抖动空」——
整个 HUD 一动不动。** 这正是用户报的「吞吐遥测、token 间隔抖动、解码速度都没动了」。

**根因**（一行）：

```js
// 错：假定"回调会先把整段 prompt 送一遍"
genCount = Math.max(0, seen - inputLen);
```

而这个 streamer 是 **`skip_prompt: true`** —— transformers.js 遇到它会把**第一次 `put` 整个跳过、
连 `token_callback` 都不调**。所以 `seen` 里从来只有【生成】的 token，`- inputLen` 是凭空扣掉一截。

危害随 prompt 长度放大，这也是它藏了这么久的原因：

| 场景 | prompt | 生成 | 后果 |
| ---- | ------ | ---- | ---- |
| 单轮短提问 | ≈17 token | 50+ | `genCount` 前 17 个 token 算 0，**只是 HUD 慢半拍**，看不出来 |
| 多轮对话 | 81 / 133 token | 40 | `genCount` **永远 ≤ 0** → TTFT / tps / tokenStamps 全空 → **HUD 全死** |

顺带一个副作用：**TTFT 一直是被虚高的** —— 它实际记的是"第 `inputLen` 个 token 到达的时刻"，
含了前 `inputLen` 个 token 的生成时间（prompt 越长虚得越多）。

**修法**：只在"第一次回调的长度恰好等于 `inputLen`"时才认定它夹带了 prompt 并扣除，
正常情况（只给生成 token）不扣：

```js
if (seenBase === null) seenBase = tokens.length === inputLen ? tokens.length : 0;
seen += tokens.length;
genCount = Math.max(0, seen - seenBase);
```

再加一道**自检**：`generate` 返回后比对 `seen` 与 `out` 里真实的生成 token 数，
不等就在控制台留一句 —— 与其让 HUD 指标再次静默变 0，不如让它自己喊出来。

**验收（`browser/multiturn-check.mjs`）**：

```
A 组（每轮清空 → 单轮基线）
B 组（连续跑不清空 → 第 2/3 轮 prompt 明显变长）
断言：B2/B3 必须有 TTFT、必须有解码速度、过程中 HUD「生成」读数必须动过
      + 无 [genCount] 自检警告
```

> **文末那只靴子（并且我一开始判错了）**：A3 的 61.7 s TTFT 查过了 —— 它不是偶发，
> **它本身就是上面这个 bug 的产物**：旧口径下 TTFT 只在"已生成 token 数 > `inputLen`"时才被记下，
> 而 A3 那轮 prompt 很长（history 里带着上一轮 963 字的思考，inputLen 好几百），
> 于是它一直等到生成快结束才记下那个时刻，量出来自然是个荒谬的大数。
>
> 口径修好之后，多轮的**真实**首 token 延迟才第一次露出来，而且随 prompt 近似线性增长
> （qwen3.5-0.8b / WebGPU）：

| prompt token | 首 token 延迟 |
| ------------ | ------------- |
| 17 | 2.6 s |
| 81 | 11.7 s |
| 133 | 19.1 s |

> 约 **0.14 秒 / prompt token**。所以对话堆到 200+ token 时，
> 原来那个写死 25 秒的**无输出看门狗会误报"卡住了"** ——
> 而"看门狗喊卡死"恰好又是用户会当成"页面死了"的场景。
> 已按这条实测斜率改成自适应：
> `limit = clamp(1.8 × (2 + prompt × 0.16), 25, 120)` 秒，
> 提示里也带上本轮 prompt 长度与预估时间，让人分得清"慢"和"死"。
>
> ⚠ **这条改动没有自动化断言** —— 要造一段 200+ token 的长对话才能触发它，
> 代价比收益大。属于"按实测数据推断 + 刻意留了上下限夹逼"的改动，先记在这里。

---

### 6.27 「这些检测只跟第一次提问，后面就不监测了」—— 还是 6.26 那个 `genCount`，换个问法又报了一遍

**报障原话**：

> 为什么页面中的这些检测只能检测第一次提问，后面的提问就不会继续监测了

**先说结论：这不是新 bug，根因就是 6.26 的 `genCount = seen - inputLen`。**
之所以单开一节，是因为**报障的说法和 6.26 完全不一样** ——
6.26 的说法是「吞吐遥测、抖动、解码速度**都没动了**」（听起来是全坏），
这次的说法是「**只**监测第一次」（听起来是"部分功能没实现"）。
同一根因、两种描述，很容易被当成新问题从头查一遍。所以把对账关系钉在这里：

| 用户看到的 | 实际含义 |
| ---------- | -------- |
| 第 1 轮：仪表 / 曲线 / 抖动 / 占用环**都在动** | `prompt=17`，`genCount` 生成到第 18 个 token 就转正，**只是开头慢半拍** |
| 第 2 轮：几乎不动 | `prompt=81`，要生成 81 个才转正；本轮只生成 40 → **整轮静止** |
| 第 3 轮：完全不动 | `prompt=133`，`40 - 133` **恒为负** → TTFT / tps / tokenStamps 全空 |

也就是说：**"只跟第一次"不是因为后面没接逻辑，而是因为后面几轮的分母（prompt）把计数扣穿了。**

**验证手法（`browser/hud-rounds-check.mjs`，常驻）**：

`multiturn-check.mjs` 只断言了**文字读数**（`M.ttft` / `#mTps` / `#mGen` / `#gTag`）。
但这一页有一半的"检测"是 **canvas 画出来的** —— `#gauge`（解码速度表）/ `#chart`（吞吐曲线）/
`#jitter`（token 间隔抖动）/ `#pipe`（推理阶段时序）/ `#ctxRing`（上下文占用环）。
**数字对、画面死**恰恰是"看着正常、其实没在监测"的典型形态，只测文字会漏掉。
所以新脚本换了一种探针：**画布像素指纹** ——
每个采样点对每块 canvas 取一次 `toDataURL()` 哈希，同一轮里**哈希的种类数 = 这块面板实际重绘了几次**。

```
node hud-rounds-check.mjs        → hud-rounds-check.out（22 条断言）
```

实测（qwen3.5-0.8b / WebGPU / max_new_tokens 256，三轮连续不清空）：

| 面板 | 第 1 轮（prompt 17） | 第 2 轮（prompt 81） | 第 3 轮（prompt 133） |
| ---- | ---- | ---- | ---- |
| `#gauge` 解码速度表 | 5 种画面 | 5 | 7 |
| `#chart` 吞吐曲线 | 5 | 5 | 7 |
| `#jitter` token 间隔抖动 | 5 | 4 | 6 |
| `#pipe` 推理阶段时序 | 6 | 5 | 7 |
| `#ctxRing` 上下文占用环 | 7 | 5 | 7 |

**第 3 轮正是旧口径下必死的那一轮**（prompt 133 > 生成 40），现在五块面板全部在重绘。
另外 `#runs` 运行记录也逐轮累加（1 → 2 → 3）。

**顺手补的一道哨兵（本次新增功能）**：

这类"画面冻住但正文在流"的故障，**以前在页面上是完全无声的** —— 没有报错、没有提示，
只能靠人盯着发现。于是就有了报障里那句"它不监测了"。现在加了 `startHudWatch()`：

- **双探针**，因为"冻住"有两种不一样的死法：
  - ① **重绘链路断了**：rAF 没在跑 / 画布尺寸变 0 → 心跳计数 `hudPaintCount` 不涨（> 2 s）
  - ② **计数口径漂了**：还在画，但画的永远是同一组数 → 读数签名 `hudSig()` 不变（> 3.5 s）
- **必须双条件同时成立才报**：【token 还在出（最近 0.8 s 内有回调）】+ 上面任一异常。
  这样"生成已结束的正常定格"不会被误报成故障。
- 报警时同时做两件事：`#runStatus` 写一段带**诊断分支**的说明，
  `#gTag` 由 `DONE` 改成 **`HUD 停更`**（不用读状态栏也能一眼看到）。
- 三处防误报：① `document.hidden` 时跳过（后台标签页浏览器会暂停 rAF，不是故障）；
  ② `M.gen === 0` 时不计时（prefill 阶段 HUD 本来就不该动）；
  ③ 每次 tick 无条件推进基线，不累加。

> **自己踩的一个坑**：哨兵第一版把 prefill 也算进了"停更"，
> 故障轮报出来的是「已经 **21** 秒没有更新」—— 那 21 秒里 18 秒是首 token 延迟，
> 是**正常**的等待。数字吓人且指向错误方向。已改成从第一个 token 起算，现在报的是「已经 3 秒」。

**验收（`browser/hud-sentinel-check.mjs`，常驻）**：

哨兵这种东西**两个方向都得验**，缺一个都等于没验：不许误报（否则满屏假警告，比没有更糟）、
必须真的响（否则就是个摆设）。故障通道用"把 HUD 画布 `display:none`"注入 ——
画布尺寸变 0 后各 `draw*` 会静默早退，正是要抓的「重绘链路断了」，
而且**不影响正文流式**，所以能顺便验证"推理没被拖累"这句话是不是真的。

```
node hud-sentinel-check.mjs      → hud-sentinel-check.out（14 条断言）
```

| 阶段 | 结果 |
| ---- | ---- |
| ① 正常轮 1 / 轮 2（含带 history） | 全程**没有**停更警告；心跳 +20 / +17；结束时 `gTag` 仍是 `DONE` |
| ② 故障轮（HUD 画布 display:none） | **报了**；`gTag` = `HUD 停更`；诊断指向「重绘链路断了」；心跳 +0 |
| ② 同时 | **正文照常生成 433 字** ← 证明"只是仪表坏了、推理没坏"是真的 |
| ③ 复原轮 | 恢复安静（不残留假警告）；心跳恢复 +18 |

**顺带澄清一处"看着像 bug 其实是对的"**：

```js
runs.unshift(rec);
if (runs.length > 30) runs.pop();   // ← 我以为是从队尾删会挤掉最新那条，其实是对的
```

`unshift` 是**从头插**（最新在前），`pop()` 是**从尾删**（删最老那条）。
配合 `renderRuns()` 的正序渲染，语义正好是"最多留 30 条、超出丢最老"。**没问题，不要改。**

**未覆盖**：画面"在动但动得不对"（比如量程算错、坐标画歪）不在哨兵职责内 ——
它只回答"这块面板到底有没有在更新"这一个问题。

---

### 6.28 「实时画面字幕跑起来，吞吐遥测这些都不动」—— `silent` 一个开关关了两件不相干的事

**报障原话**：`为什么实时画面字幕运行的时候吞吐遥测这些不会动`

**根因**：字幕台每帧调的是 `runInference({ silent: true })`，而这个开关**同时关掉了两件事**：

| `silent: true` 实际关掉了 | 该不该关 |
| ------------------------- | -------- |
| ① 不追加对话气泡、不喂流式解析器 | ✅ 应该 —— 字幕不该污染对话流 |
| ② 不刷遥测面板（`queueMetrics` / `drawPipe` / `drawJitter` / `drawCtxRing`） | ❌ **不该** —— 字幕台是在跑真推理 |

于是出现了一种"半真半假"的状态：`M` 里的 `prompt` / `gen` / `tps` / `ttft` **一直在被正确更新**，
但**没有任何一行代码去重绘** —— 五块 canvas 全程定格。
字幕台自己的状态行还在读 `M.tps` 显示 `tok/s`（所以那里是动的），
只有右侧那些仪表/曲线/抖动/时序/占用环不动 —— 看起来就是"遥测单独坏了"。

**改法**：把两件事拆成两个开关。`hud` 单独控制"要不要刷面板"，不传时仍与 `silent` 反向（普通调用方行为不变）：

```js
const paint = hud === undefined ? !silent : !!hud;
```

受影响的位置（全部在原 `if (!silent)` 上改判 `paint` 的都列了）：

| 位置 | 改成 |
| ---- | ---- |
| `M.prompt = inputLen` 之后的首次 `queueMetrics()` | `if (paint)` |
| 生成循环里的隔帧刷新 | `if (paint && (genCount % 3 === 0 \|\| genCount < 4))` |
| `[genCount]` 计数自检 | `if (paint && seen !== totalGen)` |
| 收尾的 `endParser()` | **保持 `!silent`**（纯对话流的事） |
| 收尾的 `queueMetrics / drawPipe / drawJitter / drawCtxRing / refreshSysInfo` | `if (paint)` |

字幕台调用点改为 `silent: true, hud: true`。

**顺带修的 3 处**：

1. **`#gTag` 把字幕台也算"正在推理"**：原来只认 `running`（对话推理），
   字幕台跑着时仪表在动却挂着 `DONE/IDLE` —— 同样是撒谎。改成 `running || camBusy`
   （`camBusy` 只在 `captionOnce()` 这一帧真的在算时为 true，帧间隔的空档不会假装 LIVE）。
2. **`cam*` 状态上移到模块变量区**：`drawGauge()` 现在要读 `camBusy`，而
   `applyTheme()` 会被顶层同步 IIFE 调到（README 6.20/6.21 已经在 `chart` / `gauge` 上栽过两次 TDZ）。
   这次不赌"初始化时不画图"，直接照文件自己的惯例提前声明。
3. **加了互斥闸门**：遥测面板现在由字幕台驱动，如果字幕台和对话推理同时跑，
   两边会**轮流覆盖同一个 `M`**，屏幕上那个 tok/s 到底是谁的说不清。
   所以 `capReady()` 里拦"对话推理在跑时开字幕台"，`btnRun` 里拦"字幕台在跑时开对话推理"，
   两边都给出可执行的提示而不是静默失败。

**验收（`browser/caption-hud-check.mjs`，常驻）**：

摄像头在无头 Chrome 里用 **Chrome 自带的假设备**解决 —— 加两个启动参数就能出真实视频流，
不需要真的摄像头，也不需要造测试视频：

```
--use-fake-device-for-media-stream --use-fake-ui-for-media-stream
```

模型选 `lfm2.5-vl-450m`（12 台里只有它和 VL-1.6B 的能力卡挂了 `caption` 面板）。

```
node caption-hud-check.mjs        → caption-hud-check.out（17 条断言）
```

实测（假摄像头 / 帧间隔 200ms / 抓帧 128px）：

| 面板 | 字幕运行期间出现过的不同画面数 |
| ---- | ---- |
| `#gauge` 解码速度表 | 5 |
| `#chart` 吞吐曲线 | 6 |
| `#jitter` token 间隔抖动 | 5 |
| `#pipe` 推理阶段时序 | 6 |
| `#ctxRing` 上下文占用环 | 7 |

`#mGen` 出现 6 个不同值、`#mTps` 5 个、`#gTag` 出现 `LIVE` 8/11 次、停止后回到 `DONE`；
**对话区气泡数全程为 0**（`silent` 的契约仍成立）；互斥拦得住。**17/17 通过**。

**顺带确认**：`refreshSysInfo()` 每帧会调一次 `buildApps(selected)` ——
查过 `buildApps()` 是**纯函数**（只构造数组、无副作用），所以每帧调用安全；
`refreshSysInfo()` 本身只是重建 10 行 DOM，相对每帧几百毫秒的视觉推理可以忽略。

---

### 6.29 「难道不应该是解释整个视频的内容吗」—— 逐帧字幕和整段总结是两类需求

**报障原话**：`另外，这个好像是跟图片识别一样，一帧一帧的解释那张图片，难道不应该是解释整个视频的内容吗`

**先说结论**：这个观察是对的，但"一帧一帧解释"不是实现偷懒 —— 字幕台要解决的本来就是**另一个问题**。
两种需求不该互相替代：

|  | 逐帧字幕（原有） | 整段总结（6.29 新增） |
| - | - | - |
| 回答的问题 | **这一帧**写了什么 | **这一整段**讲了什么 |
| 类比 | 实时字幕 / 无障碍字幕 | 看完之后的观后感 |
| 送进模型 | 一次 1 帧，反复调用 | 一次性 N 帧，只调 1 次 |
| 时效 | 边播边出，延迟几百毫秒 | 必须等抽完帧，一次性出 |
| 对时间轴 | 不关心前后帧关系，每帧独立 | 明确问"随时间有哪些变化" |
| 产物 | 字幕历史列表（可导出） | 一段结论文本 |

之所以让人觉得"像图片识别"，是因为**字幕台每一帧确实是独立的一次视觉问答** —— 这正是它要的：
直播 / 监控 / 无障碍场景下，观众想问的是"现在画面上是什么"，不是"这十分钟演了啥"。

**真正的缺口**：整段总结这条路**原本有，但不在字幕台里** —— 只在提问区的「视频（抽帧）」，
而且要求用户**重新选一次文件 + 自己写提示词**。已经载入字幕台、正在播的那个视频，问不了"这一整段讲了什么"。

**改法**：在字幕台直接加一个「总结这一整段」，就着**已载入的那个视频**抽帧，不用重选文件、不用写提示词。

- 按钮 `#btnCapSum`、结果框 `#capSumOut`、抽帧数滑杆 `#sumFrames`（2–16 帧，默认 8）。
- 抽帧用**中点等间隔** `dur * (i + 0.5) / n`：`i/(n-1)` 会抽到 0s（常常是黑帧）和末尾（容易越界），
  中点采样天然避开两端。
- 抽帧前 `v.pause()`，每帧靠 `v.onseeked` 推进，并挂 **3 秒超时兜底**
  （某些编码 seek 后不触发 `seeked`，不兜底会永久卡死在这一帧）。
- 沿用字幕台的 `frameSize` 降采样，避免把 640×480 原图直接塞给视觉塔。
- `RawImage.read(c)` 在画布被跨域视频污染时会抛 `SecurityError` —— 正好拿来当检测，
  错误信息里单独提示"请改用本地文件"。

**`capPaused` 为什么要挂起逐帧字幕**：抽帧需要 `seek` 视频，而 seek 期间 `<video>` 显示的
**不是当前播放位置**。如果逐帧循环还在跑，它会抓到 seek 中途的乱帧并混进字幕历史。
所以 `camLoop()` 加了 `&& !capPaused`，`capSummary()` 的 `finally` 里恢复。

**摄像头实时流必须拒绝**：摄像头**没有"整段"** —— 它只有"到目前为止"，
而"到目前为止"正是字幕历史已经在干的事。真去总结，得到的要么是重复劳动，
要么是一段没有时间边界的瞎编。所以 `v.srcObject` 存在时直接拦掉，
并给出可执行的下一步（"点「用本地视频当信号源」选一个文件"）。

**`CAP_SUM_PROMPT` 为什么不列编号问题**：第一版写的是 `1) 这段视频讲了什么？2) 有哪些变化？`，
结果 **450M 照抄题目再逐条答**（输出里原样出现「1) 这段视频…？」），白白吃掉 token 还显得不专业。
改成**直接要结论 + 明确禁止逐张描述**：

```js
// 提示词刻意**不列编号问题**：450M 这类小模型会照抄题目再逐条答（实测复述出「1) 这段视频…？」），
// 白白吃掉 token 还显得不专业。直接要结论，并明确禁止逐张描述。
const CAP_SUM_PROMPT =
  "下面是同一段视频按时间顺序抽出的若干张画面。请综合全部画面，直接给出这段视频的整体描述：\n" +
  "它讲了什么、画面随时间有哪些主要变化、值得点出来的文字/物体/人物。\n" +
  "要求：不要复述题目，不要逐张描述单张图，不要提抽了几张，直接给结论。";
```

调用点同样是 `silent: true, hud: true`（6.28 的契约）—— 不进对话流，但遥测面板照常刷新。
结论框的表头也会写明 `整段总结 · 等间隔抽 N 帧 · 覆盖 0–X s · W×H`，
并在状态行里点破：**这是一次综合回答，不是把刚才那些单帧字幕拼在一起**。

**验收（`browser/capsum-check.mjs`，常驻）**：

难点是**得有一个真视频**。不借外部素材的做法是：既然无头 Chrome 已经能用假摄像头出真实视频流
（见 6.28），就用 `MediaRecorder` 把这段流**当场录成一个真 webm**，再当作本地视频喂回去：

```
假摄像头流 → MediaRecorder 录 3 秒 → Blob → URL.createObjectURL → 载入 <video> → 点「总结这一整段」
```

分两段跑：**A 负向**（摄像头模式下点按钮，必须被拦，且**不许生成假的结论**——结论框保持隐藏）
+ **B 正向**（录完再点，必须真出一段结论）。

```
node capsum-check.mjs        → capsum-check.out（12 条断言）
```

实测：

| 项 | 值 |
| - | - |
| 现场录到的视频 | 47,969 字节 / 2.895 秒 / 640×480 |
| 抽帧 | 4 帧，覆盖 0–2.9 s，降采样到 128×96 |
| 耗时 | 4 秒 |
| 结论长度 | 202 字 |
| 对话区气泡 | 0（`silent` 契约成立） |
| 字幕历史 | 1 → 1（没污染逐帧记录） |
| `#gauge` 画布字节 | 32638 → 31910（遥测确实在动） |

**12/12 通过**，未捕获异常 0 条。

**未覆盖（诚实交底）**：Chrome 假摄像头的画面是**固定不变的绿色图案**，
所以这次验收能证明「抽帧 → 综合 → 出结论」整条链路通，但**证明不了"随时间有哪些变化"这一维度**
（画面本来就没变化）。要验这个维度，得换一个真有内容变化的视频素材。

---

### 6.30 「提问后无限循环，要如何调教」—— 贪心解码的复读机回路 + 两道防线

**报障原话**：`为什么提问后会无限循环，要如何调教`（附截图）

**截图里的现场**：qwen3.5-0.8B（q4f16）、温度 **0**、top_p 0.90、多轮上下文 **4 轮 / 2322 字**，
输出 `代码优化，代码审查，代码生成，` 无限复读，跑到 195 秒 / 1092 token 才被预估上限掐断，
首 token 延迟高达 166 秒（prompt 已顶到 2048）。

**为什么会出现 —— 这不是 bug，是贪心解码的数学必然**：

1. **温度 0 → `do_sample=false` 纯贪心**：每一步都选全词表概率最大的那个 token。
   贪心是**确定性**映射 —— 一旦生成的 token 序列进入了一个已见过的状态，
   后面的轨迹就完全相同 → 无限循环。问题不是"会不会循环"，是"第几步进入循环"。
2. **`repetition_penalty` 默认 1.0**：已生成的 token 不受任何惩罚，"刚才刚说过"不构成负反馈。
3. **0.8B q4f16**：模型越小，这种局部吸引子越常见 —— 连续几步相互强化后就转进去出不来。
4. **多轮 2322 字上下文**：长 history 进一步把小模型带偏。

关键是认清它的性质：**token 一直在正常出**（截图 38 tok/s），不是卡死、不是渲染问题，
只是输出已经没有信息量。所以"解决"它靠的不是修代码，是**调教 + 兜底**。

**调教处方**（按代价从小到大；掐断发生时页面状态行会原样展示这张表）：

| 处方 | 代价 | 原理 |
| - | - | - |
| ① 重复惩罚抬到 1.1~1.2 | 拨一下滑杆 | 对已出现过的 token 降权，让"原地转圈"变得昂贵。**贪心/采样都生效**（它是 logits 处理器，与 `do_sample` 无关） |
| ② 温度 0 → 0.6~0.7 | 拨一下滑杆 | 采样引入随机性，能把轨迹踢出环。代价是输出不再可复现 |
| ③ 关「思考模式」 | 拨一下开关 | 0.8B 的思考链最容易开始转圈（见 6.25：预算还全被它吃掉） |
| ④ 清多轮上下文再问 | 点一下清除 | 2322 字 history 对 0.8B 是负资产 |
| ⑤ 换 1.2B 以上 | 重新加载 | 0.8B q4f16 的能力天花板就这样 |

**本次实现的两道防线**：

1. **重复惩罚滑杆 `#repPen`**（1.0–1.5，默认 1.0 关）。只在 >1 时才把
   `genOpts.repetition_penalty` 传给 `generate` —— 不把默认值硬塞给模型（D 组断言钉死这点）。
   一键预设新增可选 `repPen` 字段。
2. **复读自动掐断 LoopGuard（`#chkLoop`，默认开）**：token 回调里持续盯着生成序列，
   `detectLoop()` 发现尾部存在长度 **p（1–24 token）的块连续重复 ≥3 次**（p=1 要求 6 次）
   就判定为回路，调 `InterruptableStoppingCriteria.interrupt()` 让 `generate`
   在**当前步之后真正停下来**，并给 `#gTag` 标 `LOOP 复读`、状态行给调教处方。

   两个设计决策：
   - **为什么在 token 空间而不是文本空间检测**：文本上"代码优化，"可能被切成不等的字块、对不齐；
     token 序列才是模型真正在重复的东西。实测本次回路的周期 = 9 token。
   - **为什么 p=1 要 6 次**：「……」「！！！！」这类合法叠字用 p=1 重复 5 次以内不该被误杀
     （A 组有专门的反例断言）。

   中断时序（transformers.js 侧已核实）：每步是
   `追加新 token → streamer.put()（token_callback 触发检测 → interrupt）→ 检查 stopping_criteria → break`，
   所以掐断最多多出当前这一步，**不会**像手动"停止"的旧实现那样把整个预算跑完。

**顺带修：停止按钮真中断**。以前 `stopRequested` 只是不把 token 喂给解析器，
`generate` 在后台照样把预算跑完 —— 在复读回路下这就是纯烧电。现在「停止」
直接 `activeInterrupter.interrupt()`，与 LoopGuard 共用同一个中断器。

**验收（`browser/loop-check.mjs`，常驻）**：

```
node loop-check.mjs        → loop-check.out（21 条断言）
```

| 组 | 断什么 | 结果 |
| - | - | - |
| A：`detectLoop` 纯函数 | 递增不报环；p=3 块报 3；p=1×6 报 1、×5 不报；p=2 报 2；中部成环被打断不报；短序列不报 | 9/9 |
| B：E2E 真推理 | 让 0.8B「把『代码优化，代码审查，代码生成，』重复 100 遍」→ 温度 0 贪心 + repPen 关，只靠 LoopGuard | **第 27 token 掐断（周期 9），512 预算只烧掉 27**，gTag=`LOOP 复读`，状态行给处方，31.1 tok/s |
| C：重复惩罚 | repPen=1.2 → `__slm.lastGenOpts.repetition_penalty === 1.2`，genOpts 带 `stopping_criteria` | 3/3 |
| D：开关契约 | 取消勾选 + repPen 归 1 → 两个选项都不出现在 genOpts，老行为不变 | 3/3 |

未捕获异常 0 条。模型加载 4.2 秒，全程 37 秒。

**首跑教过一次怎么写用例**：我把 `[9,4,4, 9,4,4, 9,4,4]` 断言成"报周期 2"，
实际它报 3 —— 序列的重复单元本来就是 `9,4,4`（周期 3），**函数是对的，用例写错了**。
已把正确用例（`[9,4, 9,4, 9,4]` → 2）和这条反例一起钉进 A 组。

**未覆盖（诚实交底）**：合法的重复 —— 诗歌排比、代码里故意重复的行 ——
可能被 p≥2 的判定误伤，所以 `#chkLoop` 留了开关随时关；
多轮长上下文下的环路（周期跨轮拼接）没有专门测，当前实现只看单轮生成序列。

---

### 6.31 「页面太臃肿，特别是左边这一栏」—— 能力 chips 化 + 静态信息进弹窗

**报障原话**：`现在页面显示的太臃肿了，特别是左边这一栏，页面整体能不能优化一下，像模型能力不用使用卡片，应该是显示粗略的大概，鼠标移入显示详情这样，模型信息这种不会因为模型运行实时变化的数据也不用直接显示，变成弹窗就好`

**改造前后对照**：

| 侧栏元素 | 改造前 | 改造后 |
| - | - | - |
| 「本模型调试能力」卡 | 每项一张**大卡**：标题 + 整段 why 正文 | 一排 **chips**：只看名字；why 进 `title`，**鼠标移入即看** |
| 「模型」卡 | 能力 chips + 量化档占用条全贴在侧栏 | **一行速览**（形态 / 架构 / ctx / 磁盘 / 档位数），详情进弹窗 |
| 「模型侧重」折叠卡 | 侧栏第 2 步，官方原文一整卡 | **移除**，内容（focus / good / bad / note）搬进弹窗 |
| 新「模型信息」弹窗 | — | 按钮唤出：能力 chips + 档位占用条 + 官方定位/推荐/不建议 + 面板装配清单（名称 + why） |
| 侧栏卡片数 | 7 张 | **6 张**（模型 / 能力 / 运行环境 / 生成参数 / 输入 / 预设折叠）→ 6.32 输入搬进对话卡后 **5 张** |

侧栏步骤编号随之重排（原「模型侧重」占第 2 步）：模型 1 → 运行环境 2 → 生成参数 3 → 输入 4 → 预设 5。
6.32 把「输入」搬进对话卡后，侧栏再减一张：模型 1 → 运行环境 2 → 生成参数 3 → 预设 4。

**两个不能碰的契约**：

1. **`#appList` 的 chips 仍保留 `.t` 子元素与 `warn` / `on` 类名** ——
   `snap-capture.mjs` 靠它们逐台对账装配结果。改造后角标文案从「主用途 / ⚠ 本机会崩」缩成
   「主 / ⚠」，完整措辞只在弹窗里出现 —— 这是 `apps[].t` 字段**唯一**的预期差异。
2. **`renderFocus()` 不能再无条件写 `focusCard.hidden`** —— 折叠卡已移除，`$()` 返回 null。
   已改空安全；`paintSums()` 本来就有 `if (fs)` 守卫，无需动。

**顺带修了 `snap-diff.mjs` 一个真 bug**：它**根本不读命令行参数**，A/B 两个文件名写死 ——
传了参数也静默比旧文件。我因此先跑出一份「12/12 完全一致」的**假报告**
（比的两份其实都是改造前的快照）。已改为 `node snap-diff.mjs <标签A> <标签B>`
（默认仍是 `_snap_before` / `_snap_after`），结论行会带上对比范围。

重跑真实对账（`_snap_before` vs 改造后）：**12 台全部只差 `apps[].t` 角标文案**，
`appKeys` / `main` / `mainT` / `presets` / `captionMounted` / `appCount` 六个字段零变化 ——
装配行为没动，只是文案缩写了。`_snap_after.json` 已刷新为减重后的新基线。

**验收（`browser/slim-check.mjs`，常驻，23 条断言）**：

```
node slim-check.mjs        → slim-check.out（23 条断言）
```

| 组 | 断什么 | 结果 |
| - | - | - |
| A：chips 化 | 每枚有 `.t`、每枚有 title、侧栏无 why 残留、主用途有且仅 1 枚、appCount 语义不变 | 6/6 |
| B：静态数据搬家 | capbar / 档位条 / focusBox 都在弹窗里、侧栏无档位条、focusCard 已移除、侧栏 6 张卡（6.32 输入搬走后改断 5 张，见 6.32 E 组） | 6/6 |
| C：弹窗开合 | 按钮开、Esc 关、点背板关、`__slm.openModelInfo` 可驱动、清单条数 == chips 数、内容真的渲染了 | 8/8 |
| D：切模型重建 | 换 lfm2.5-vl-450m 后 chips / 主用途 / 速览全重建，无未捕获异常 | 3/3 |

实测细节：qwen3.5-0.8b 侧栏 5 枚 chips、弹窗装配清单 5 条、focus chips 10 枚、能力 chips 7 枚、档位条 1 条；
切模型后全部跟着换。console-check 0 异常 0 报错。

**同样栽了一次「用例写错」**：断言写成「侧栏 ≤5 张卡」，而正确的数就是 6（标签里我自己都列了 6 项）——
改断言前先想清楚"正确答案是几"，别让测试去迁就错误的前提。

**未覆盖（诚实交底）**：弹窗内容很长时（good/bad 条数多的模型）只验证了"有内容"，
没有验证滚动条行为；深色/浅色两套主题下弹窗配色只做了变量继承，没有逐主题截图对账。

---

### 6.32 「左侧的提问输入不能与对话框合为一体吗」—— 输入区搬进对话卡底部

**报障原话**：`左侧的提问输入不能与对话框合为一体吗`

**思路**：对话式布局 —— **上看历史、下接输入**，不用侧栏 ↔ 中列来回横跳。
把侧栏「输入」卡整体搬进 `#outputCard` 底部，套一层 `.composer`（虚线分隔 + flex 列）。

**改造前后对照**：

| 元素 | 改造前 | 改造后 |
| - | - | - |
| 「输入」卡 | 侧栏第 4 步，独立一张卡（提问框 / 媒体段 / 工具定义 / 按钮 / gate / status） | 对话卡底部 `.composer`，`#stream-note` 之下 |
| 提问框与按钮 | 上下堆叠（`.field` → `.row`） | `.composer-row`：textarea `flex:1` 撑开，右侧 `.composer-act` 按钮列（开始推理 / 停止竖排） |
| 媒体输入段 | `.field` 包裹，label「媒体输入」占一行 | `.composer-media`：seg 按钮 + `.mini-state` 一行；`#paneImage` / `#paneVideo` 全宽展开 |
| 工具定义 | 卡内 `details.adv` | 原样搬进 composer（折叠态，不占高度） |
| 侧栏卡片数 | 6 张（6.31 之后） | **5 张**（模型 / 能力 / 运行环境 / 生成参数 / 预设折叠） |
| 流程条第 2 步 | 「手写，或从『一键预设』点一条自动填好」 | 「在对话区底部写，或从『一键预设』点一条自动填好」，`data-goto="inputCard"` 锚点照旧 |

**为什么 JS 能零改动（四条契约）**：

1. **所有 id 原样保留**：`prompt / btnRun / btnStop / mediaField / mediaState / runGate / runStatus /
   tools / btnToolSample / segImage / segVideo / paneImage / paneVideo / image / videoFile /
   videoUrl / vidWrap / frames / btnGrab / frameWrap / frameHint` 共 21 个，全靠 `$()` / `.onclick`
   按 id 绑定，没有任何结构选择器依赖 —— 搬家只动 DOM 位置，不动任何一行 JS。
2. **`id="inputCard"` + `data-app="*"` 保留**：装配循环是通用 `querySelectorAll("[data-app]")`，
   `*` = 永远显示；流程条 `data-goto="inputCard"` 的跳转锚点不变（E 组真点了，`cue` 高亮照旧）。
3. **`#mediaField` 改挂在 `.composer-media` 上**：`applyWorkbench()` 里
   `mf.hidden = !m.hasVision` 照旧工作 —— 非视觉模型的媒体段照样整体藏掉。
4. **满屏不受影响**：`btnExpand` 是给整卡加 `.expanded`（fixed 浮层），composer 在浮层里
   照常可用 —— 输入框跟着一起满屏，正合适。

**验收（`browser/slim-check.mjs`，23 → 31 条断言，新增 E 组 8 条）**：

```
node slim-check.mjs        → slim-check.out（31 条断言）
```

| 组 | 断什么 | 结果 |
| - | - | - |
| E：合体 | `#inputCard` 在 `#outputCard` 内、`data-app="*"` 且默认可见、`#prompt` 在对话卡内、开始/停止与提问框同排、侧栏无 `#inputCard`、21 个交互 id 一个不少、默认文案原样搬迁、流程条点击后 `cue` 高亮 | 8/8 |

快照对账（`_snap_after` vs `_snap_composer`）：**12/12 逐字段完全一致** ——
`#appList` 七字段（appKeys / main / mainT / apps / presets / captionMounted / appCount）零变化，
搬家纯粹是布局行为。console-check 0 异常 0 报错；A~D 组旧断言全数保留通过。

**未覆盖（诚实交底）**：窄屏（<1100px）下 `.composer-act` 按钮列会不会挤压提问框宽度，
没有逐分辨率截图对账；`details.adv`（工具定义）展开后的高度，没有和超长对话历史一起做过滚动对账。

---

## 七、一个完整 ONNX 模型需要哪些文件


以 Qwen3.5-0.8B ONNX `q4f16` 档为例：

**根目录（必需）**

```
config.json
configuration.json
generation_config.json
preprocessor_config.json
processor_config.json
tokenizer.json              ← 18 MiB，最关键
tokenizer_config.json
chat_template.jinja
```

**onnx\ 子目录（必需，3 组 × 2 个）**

```
decoder_model_merged_q4f16.onnx
decoder_model_merged_q4f16.onnx_data
embed_tokens_q4f16.onnx
embed_tokens_q4f16.onnx_data
vision_encoder_q4f16.onnx
vision_encoder_q4f16.onnx_data
```

`README.md` 可选。

> **注意**：这是 0.8B / 2B 的形态（6 个文件）。  
> **4B 的 `decoder_model_merged_q4f16` 有 2 个分片**，共 7 个文件：  
> 多一个 `decoder_model_merged_q4f16.onnx_data_1`。  
> 别拿 0.8B 的文件清单去套 4B——见 6.3。

### 纯文本模型（以 LFM2.5-1.2B-Instruct q4f16 为例）

**根目录（必需）**

```
config.json
generation_config.json
tokenizer.json
tokenizer_config.json
chat_template.jinja          ← 建议保留；纯文本也必须走它，见 6.7
```

**onnx\ 子目录（必需，只有 1 组）**

```
model_q4f16.onnx
model_q4f16.onnx_data        ← 2.6B 这档会多一个 model_q4f16.onnx_data_1
```

和视觉模型的差别：**没有 `preprocessor_config.json` / `processor_config.json`，  
onnx 目录里也没有 `vision_encoder_*` / `embed_tokens_*`**——就一条主干。

> `configuration.json` 是 ModelScope 风格的产物，HF 官方仓库不带它，不影响使用。  
> 别因为它缺失就以为下漏了——见 6.8。

---

## 八、重要提醒

- **ONNX 的 mmproj（vision_encoder）与 GGUF 的不通用**，各自绑定自己的模型。
- **不要 git clone 整个仓库**：24 个精度档约 8.5 GiB，实际只需 1 个档的 6 个文件。
- 单文件下载带 `-C -` 可断点续传：

```powershell
curl.exe -L -C - -o "onnx/xxx.onnx_data" "https://www.modelscope.cn/<org>/<repo>/resolve/master/onnx/xxx.onnx_data"
```

---

## 九、浏览器界面：模型台（browser/index.html）

**设计目标**：不是"网页里放几张卡片"，也不是"一个通用页测所有模型"，而是**每个模型一张按它自己装配出来的调试台**——
面板、主用途、一键预设、甚至有没有「实时画面字幕台」，全部由该模型的官方注册信息 + 磁盘上真实存在的文件算出来。
视觉上按**固定视口的多列监控大屏**做：整页不滚动，三列各自内部滚动，一屏看尽"模型体量 / 推理过程 / 实时吞吐"。默认深色（霓虹青蓝辉光），浅色作为可切换备选。

### 两屏 hash 路由

单文件 + `location.hash`，不引路由库：

| hash | 屏 | 内容 |
| ---- | -- | ---- |
| `#/` | `#screenIndex` | **模型索引墙**：按家族分组的卡片，显示主用途 / 模态 / 上下文 / 语种 / 特色面板 / 磁盘体量 |
| `#/m/<模型 id>` | `#screenWork` | 该模型**专属工作台**：面板现装现用，主用途决定默认展开哪张折叠卡 |

下拉切模型、点索引墙的卡片、手改地址栏，三条路都汇到 `selectModel()`；切到别的模型会**先卸载已载入的权重**（8GB 显存经不起两个模型同时驻留）。

### 装配是算出来的，不是写死的（且现在由能力卡声明，不靠猜）

```
shared/capabilities.json 的该模型卡片   ← 页面结构（装哪几个面板 / 主用途 / 哪几条预设）
        ＋
models.json 的 focus / good / bad       ← 事实（官方推荐用途原文）
        ＋
磁盘上真实的 dtype / vision_encoder / max_image_tokens
        │
        ├─ buildApps(m)      → 有哪些调试面板：**优先用卡片的 cap.apps**，无卡才回退正则推导（每项都带 why，直接显示给用户）
        ├─ pickWorkMode(m)   → 「主用途」：优先用卡片的 cap.main（跳过被标 ⚠ 的）
        ├─ buildPresets(m)   → 一键预设：**优先用卡片的 cap.presets**（提问 + max_tokens + 温度 + 思考开关 + tools）
        ├─ applyWorkbench(m) → 才去动 DOM：data-app 面板显隐 / 身份条 / 能力清单 / 警告条 / 字幕台
        └─ visionBlocked(m)  → bad 里写了"图像/视频推理会崩"的，面板照装但标 ⚠ 且不许当主用途
```

> **为什么改成卡片驱动**：改造前装配规则散在 4 处、18 条正则还是"全局"的，新模型的官方文案会被老正则悄悄误命中
> （实测两次：「语言」撞 1.2B-Base、「图像」撞 VL-1.6B 的分辨率描述）。现存痛点、边界划分与对账方式见 **6.24**。

**回退路径**（卡片缺失 / 写坏时，也是新模型"裸登记"时的垫底行为）——全部对 `good` / `focus` 的**原文**做正则：

| app key | 触发条件 | 装配出来的东西 |
| ------- | -------- | -------------- |
| `chat` | 永远 | 多轮对话 + 思考块 + 工具解析（模型再弱也有得用，避免空白页） |
| `media` | `hasVision` | 图片输入区（多选、缩略图） |
| `frames` | `hasVision && (hasVideoToken \|\| modalities 含 video)` | 视频抽帧（等间隔抽 N 帧当多图） |
| `caption` | `hasVision` 且 `good` 命中 `实时\|字幕\|直播\|流媒体` | **主区整台「实时画面字幕台」** |
| `detect` | `hasVision` 且命中 `检测\|定位\|bbox\|框` | 视觉定位（预设直接要归一化 bbox JSON） |
| `tool` | 命中 `工具调用\|智能体\|agent\|结构化\|抽取\|JSON\|RAG` | 工具调用 / 结构化输出 |
| `long` | `ctx >= 32768` | 长上下文 |

侧栏每张卡都带 `data-app="*"` 或具体 key，`applyWorkbench()` 用 `node.hidden` 统一控制；`*` = 所有模型都装。
主用途的**折叠卡默认展开**，其余保持折叠（`details` 的 ▸/▾ 提示还在）。

### 实测：12 个模型装配出 12 张不同的台子

真值来自 `node snap-capture.mjs`（CDP 逐台 dump，落 `test/_snap_after.json`），改卡前后用 `node snap-diff.mjs` 对账：

| 模型 | 装配结果 | 主用途 | 一键预设 |
| ---- | -------- | ------ | -------- |
| Qwen3.5-0.8B | chat·media·frames·detect·long（5） | 视觉定位 / 检测 | 4 |
| Qwen3.5-2B | chat·media·frames·detect·long（5） | 视觉定位 / 检测 | 3 |
| Qwen3.5-4B | chat·**⚠media**·**⚠frames**·long（4） | **长上下文**（媒体被降级） | 2 |
| LFM2.5-VL-450M | chat·media·**caption**·detect·long（5） | **实时画面字幕** | 4 |
| LFM2.5-VL-1.6B | chat·media·**caption**·long（4） | **实时画面字幕** | 4 |
| LFM2.5-VL-3B | chat·media·long（3） | 图像输入 | 3 |
| LFM2.5-350M | chat·tool·long（3） | 工具调用 / 结构化输出 | 3 |
| LFM2.5-1.2B-Instruct | chat·tool·long（3） | 工具调用 / 结构化输出 | 4 |
| LFM2.5-1.2B-Thinking | chat·tool·long（3） | 工具调用 / 结构化输出 | 4 |
| LFM2.5-2.6B | chat·tool·long（3） | 工具调用 / 结构化输出 | 3 |
| LFM2.5-230M | chat·tool·long（3） | 工具调用 / 结构化输出 | 3 |
| LFM2.5-1.2B-Base | chat·long（2） | 长上下文 | 1 |

> ★ **同系列不等于同一张台子**：Qwen3.5 的 0.8B/2B 是 5 项、主用途「视觉定位/检测」，
> 而 4B 只有 4 项、`media`/`frames` 被降级成 ⚠、主用途变成「长上下文」——因为 models.json 的 `bad`
> 写了"本机 8GB 显存跑图像/视频推理必崩"。同理 VL-1.6B 有字幕台、VL-3B 没有（官方没点名实时字幕）。
> 「除了大小其它一模一样」这种假设在这里不成立，这也是能力卡要一张一张写、不抽继承的原因。
>
> 每张台子的 `bad` 都会在顶部变成一条 **⚠ 警告条**（如 4B 的"本机 8GB 显存必崩"、VL-1.6B 的"跨域在线视频画布会被污染"），
> 不再需要用户自己去翻 `models.json`。

### 实时画面字幕台（`caption` 装配时才存在）

搬到**中列主视觉**（侧栏 306px 放不下 `.cap-stage` 的双栏），只有官方点名"实时字幕类"用途的模型才会得到它：

- **两种信号源**：① 摄像头 ② **本地视频文件**（`blob:` 同源，画布不会被污染，比在线视频稳；循环播放，可长时间跑）
- 每帧 = 一次 `runInference({ silent: true })`（不写进对话流），帧间隔 / 抓帧长边 / **字幕条数上限** 三个滑杆
- 右侧是"当前字幕 + 历史列表（倒序，超出上限丢最老的）+ 本轮统计"；`#capFps` 报 `条数 · 本帧耗时 · tok/s · 平均每 N 秒一条`
- 三处硬要求写进了代码：`readyState >= 2 && videoWidth > 0` 才抓帧（视频刚打开时硬画会得到空白帧）、
  停止时 `removeAttribute("src") + load()`（不摘 src 视频会在后台继续解码烧 CPU）、`URL.revokeObjectURL` 释放本地视频

### 一键预设（官方推荐用途 → 可点的按钮）

`buildPresets(m)` **优先读卡片的 `cap.presets`**（按数组顺序摆），点一下把**提问 / max_tokens / 温度 / 思考开关 / tools 定义**一次填好，
并显示"哪条官方原文触发了它"（无卡片时回退成"把每条 `good` 原文喂给 12 条规则、命中就生成"）。
预设按 `needVision` 过滤，纯文本模型不会拿到图像类预设。

> `PRESET_RULES` 里每条规则都有稳定 `k`（`caption` / `detect` / `ocr` / `multilang` / `vqa` / `tool` / `struct` /
> `longctx` / `reason` / `write` / `base` / `lowlat`），卡片里写的 `presets` 就是这些 key ——
> 于是"改某模型的预设"是改卡片，不是改正则。回退路径的两次误命中已由卡片消掉
> （`/多语言|语种|语言/` 撞 1.2B-Base 的「**语言**/领域专属助手的微调起点」、
> `/图像/` 撞 VL-1.6B 的「高分辨率**图像**（原生 512×512 免放大…）」——那条讲的是分辨率，不是任务），详见 6.24。
> 以后要动回退路径的正则时：一定要对**具体任务词**收紧，别用单字/通用词兜底。

### 可发现性：让每个下一步都看得见

装配做好之后暴露出的真问题不是"页面缺功能"，而是**看得见、不知道点哪**：按钮灰着不解释原因、
折叠卡里有什么要猜、12 张卡片找模型靠肉眼。这一层专门补这个。

| 补的东西 | 在哪 | 怎么起作用 |
| -------- | ---- | ---------- |
| **任务流程步骤条** | 主区顶部 `#flowBar`（`① 把权重加载进来 → ② 写下要问的 → ③ 开始推理`） | 三态 `todo / on / done` 由 `model` / `#prompt` / `running` / `lastRun` **现算**，不是写死的；每一步带一句"具体怎么走"，点一下跳到对应面板并高亮一次 |
| **灰按钮原因条** | `#loadGate`（`#btnLoad` 下）、`#runGate`（`#btnRun` 下） | 按钮点不动时，下面直接写清**为什么**和**该点哪**，并给一个可点的 `[data-jump]` 跳转；就绪时翻成绿色 `✓ 都齐了` |
| **脉冲引导** | `.cue`（`@keyframes cuePulse`），加在 `#btnLoad` / `#btnRun` / 被跳转的目标上 | 第一次打开页面时，"现在该点这个"是**看得出来**的一件事 |
| **卡片副标题** | 侧栏 5 张卡的 `h2` 里 `.csub` | 一句话说清这一步干什么（例：运行环境 =「先把权重加载进显存，不然「开始推理」永远是灰的」） |
| **折叠卡摘要** | `#focusCard` / `#presetCard` 的 `summary` 里 `.sum` | 收起来的那一行自己报数：「官方 2 条推荐 · 2 条不推荐」「4 / 5 条可用」，不用点开猜 |
| **索引墙筛选** | `#wallFilter`：家族 `#famBtns` + 能力 `#capBtns` + 搜索 `#wallSearch` | 能力筛选的判定**复用 `buildApps()`**，所以筛选结果和进去后真装出来的面板必然一致；计数为 0 的能力按钮直接置灰；搜不到时给空态 + 一键清空；Esc 清空搜索框 |
| **卡片 CTA** | `.mcard .cta`（整宽）+ 右上角 `.badge`（主用途） | 12 张卡片一眼看得出哪张是干什么的；CTA 文案按各自主用途区分（「进入『实时画面字幕』调试台」），不再是角落里四个小字 |
| **字幕台三步** | `#capHow` 三个胶囊 | 加载模型 / 接通信号源 / 字幕在跑，做没做成直接**染在胶囊上**（`done` 变绿） |

> 设计上有一条硬约束：**引导层的状态一律从 DOM 与已有变量现算，绝不另存一份**。
> 另存一份状态，迟早会在某个分支上和真实状态不同步——那时候提示就从帮助变成了误导。
> `paintGuide()` 只是统一刷新入口，里面 `paintFlow / paintGates / paintSums / paintCapHow`
> 各自 `try/catch`，坏一个不拖垮主流程。

> 有个坑必须手动补：`applyPreset()` 是直接写 `$("prompt").value`，**不会触发 `input` 事件**，
> 所以填完预设要手动调一次 `paintGuide()`，否则会出现"提问框里明明有字，提示还说你没输入"。
> 图片多选、切换图片/视频、`btnCapClear` 同理。

### 布局（1920×1080 一屏）

```
┌ 顶栏横幅：LOCAL SLM │ 本地小模型实时推理监控中心 │ 模型胶囊 · 状态 · 模型索引 · 主题 ┐
├──────────────┬─────────────────────────────────┬──────────────────────┤
│ 屏 1：#screenIndex                                                    │
│   ① 筛选条 #wallFilter：家族按钮 · 能做什么 · 搜索框                   │
│   ② 卡片网格 .mgrid（按家族分组）：                                     │
│      名称 + 主用途徽章 + 模态/ctx/语种 + 特色面板标签 + 整宽 CTA 按钮    │
├──────────────┴─────────────────────────────────┴──────────────────────┤
│ 屏 2：#screenWork                                                     │
│ ┌──────────────┬─────────────────────────────────┬──────────────────┐ │
│ │ 左列 306px    │ 中列 1fr（主视觉）               │ 右列 340px        │ │
│ │ ① 模型 ▼下拉  │ ⓪ 工作台身份条（谁 + 装了哪些面板）  │ 指标 2×3（磁贴）  │ │
│ │ ② 本模型调试  │ ① 任务流程步骤条 ①→②→③（可点跳转） │ 运行记录（条形）  │ │
│ │    能力清单   │ ⚠ 官方不建议条（有 bad 才出现）  │ 模型体量分布      │ │
│ │ ③ 模型侧重 ▸  │ ② 实时画面字幕台（caption 才装）  │ （treemap，可点） │ │
│ │ ④ 运行环境    │ ③ HERO 三栏：                    │ 系统信息（KV）    │ │
│ │   + 灰按钮原因│    速度表 │ 上下文环 │ 能力雷达    │                  │ │
│ │ ⑤ 生成参数    │ ④ 推理阶段时序（prefill+decode） │                  │ │
│ │ ⑥ 输入/媒体   │ ⑤ 对话（多轮气泡，撑满剩余高度）  │                  │ │
│ │   + 灰按钮原因│ ⑥ 吞吐遥测：面积曲线 + 抖动图     │                  │ │
│ │ ⑦ 官方推荐 ▸  │                                 │                  │ │
│ └──────────────┴─────────────────────────────────┴──────────────────┘ │
└──────────────────────────────────────────────────────────────────────┘
        ▸ = 可折叠（details.collapse，且 summary 右侧带一句条数摘要）
```

### 新增的 5 张可视化（数据全部来自真实字段，不估算）

| 图表 | 画法 | 数据来源 |
| ---- | ---- | -------- |
| **上下文窗口占用环** | 圆环分段：输入 prompt / 已生成 / 剩余，中心显示占用百分比 | `M.prompt`（含全部历史的输入 token）+ `M.gen` + `model.ctx` |
| **模型能力雷达** | 5 轴（视觉 / 视频 / 语种 / 上下文 / 视觉上限）+ **同家族均值虚线多边形** | `hasVision` `modalities` `langs` `ctx` `maxImageTokens` |
| **推理阶段时序** | 时间轴 0→总耗时，PREFILL（= TTFT）与 DECODE 两段着色，解码段叠每个 token 的刻度 | `M.ttft` `M.gen` `M.total` `tokenStamps` |
| **逐 token 间隔（抖动）** | 一个 token 一根柱，高度 = 间隔 ms，冷→暖表示变慢，含 p50 / p95 参考线 | `tokenStamps` 相邻差（**跳过第 1 个**，它含 prefill，会把量纲拉爆） |
| **模型体量分布 treemap** | 面积 ∝ 磁盘占用，按家族着色，当前模型描白边；**点格子可直接切模型** | `MODELS[].total` |

### 关键改动

| 位置 | 改动 | 为什么 |
| ---- | ---- | ------ |
| 整体骨架 | `.body` 从「380px + 1fr」两栏 → **三栏**（控制 / 主视觉 / 数据），`html,body{overflow:hidden}`，三列各自 `overflow-y:auto` | 大屏要的是"一屏尽览"，不是整页滚动的长网页 |
| 顶栏 | 改成 **1fr auto 1fr 网格的横幅**：左品牌、中主标题（渐变字 + 字距）、右胶囊 | 监控大屏的核心标识是居中大标题 |
| 面板 | 统一**发光描边**（`color-mix` 混 accent）+ 标题左侧竖条 + 四角 HUD 角标 + 深空网格与暗角 | 科技感来自一致的发光语汇，不是多画几条线 |
| 对话 | 卡片 `flex:1 1 auto` 撑满中列剩余高度，滚动收在 `.stream` 内部；「展开」改为**「满屏」**（整卡提升为 fixed 浮层，用超大 spread 的 `box-shadow` 当遮罩） | 大屏里对话是主视觉；长输出需要"临时占满全屏通读" |
| 模型选择 | 入口交给**索引墙**（分组卡片 + 家族/能力筛选 + 搜索）；工作台内保留**分组下拉**（`<optgroup>`）做快速切换 | 选模型是"挑一台台子"，值得一整屏；但 12 个模型之后，纯靠肉眼扫一排卡片就不行了 |
| 面板装配 | 侧栏每张卡挂 `data-app="*"` 或具体能力 key，`applyWorkbench()` 统一 `hidden`；主用途那张 `details` 默认 `open` | "这个模型能用什么"让数据说了算，JS 里不留 `if (modelId === 'xxx')` |
| 主用途可视化 | 中列顶部**工作台身份条**：模型名 + 模态/上下文/架构 + 已装配面板的胶囊（主用途高亮、⚠ 项标黄） | 页面是"为这个模型配的"这件事，必须一眼可见 |
| 官方踩坑 | `models.json` 的 `bad` 变成顶部 **⚠ 警告条**，`note` 跟在后面 | 原来埋在左栏折叠卡里，没人会点开 |
| 一键预设 | 官方 `good` 原文 → 可点按钮，一次填好提问 / max_tokens / 温度 / 思考开关 / tools | 把"官方说它擅长什么"直接变成可执行的一步 |
| 速度 | **270° 弧形速度表**（canvas）：量程自动上探（峰值 ×1.25 向上取 5 的倍数） | 数字有，但"快慢"需要指针感 |
| 运行记录 | 表格 → **条形可视化**：长度 ∝ tok/s（相对本批峰值） | 不同模型/档位之间的速度差，条形一眼可比 |
| 媒体输入 | 视频入口改成**两个可视分区**（本地文件 / 在线地址）；无视觉塔的模型整块 `#mediaField` 直接消失 | 原来两个灰按钮，看不出是"两种来源"；纯文本模型留着它只会误导 |
| 健壮性 | transformers.js 从**静态 import 改为动态 `await import()` + try/catch**，失败时页面骨架照常可用并给出 `#bootErr` 提示 | CDN 一断原来整页白屏（连模型列表都看不到），无法排查 |
| 主题 | **默认深色**（不再跟随系统 `prefers-color-scheme`），仅当用户主动切过才记住 | 系统一浅色，整块大屏立刻"泄气" |
| 可发现性 | 补七件：**任务流程步骤条 / 灰按钮原因条 / 脉冲引导 / 卡片副标题 / 折叠卡摘要 / 索引墙筛选 / 整宽 CTA**（外加字幕台三步提示） | 用户原话：「每个页面的操作与功能不太明显」——看得见 ≠ 点得动 |
| 预设收尾 | `applyPreset()` 末尾**收起预设卡**并 `jumpTo("btnRun")`，同时手动补一次 `paintGuide()` | 内容已经落到输入框了，卡片不该继续占着侧栏；而直接写 `.value` 不触发 `input`，不手动刷就会停在"还没输入" |

### 验证方式

分三层，**越靠后越可信**。前两层只能证明"页面长什么样"，第三层才能证明"点下去真的会动"。

#### 第 1 层：截图（看布局）

```powershell
# 带 ?v= 破缓存 + 绝对路径 + 缩小 device-scale-factor
chrome --headless=new --disable-gpu --hide-scrollbars --virtual-time-budget=7000 `
  --window-size=1920,1080 --force-device-scale-factor=0.56 `
  --screenshot=E:\SLM\test\browser\shot.png "http://localhost:8787/?v=1#/m/lfm2.5-vl-450m-onnx"
# 截完先比 mtime：截图早于 index.html 就是截到了旧图
```

#### 第 2 层：`--dump-dom`（看装配结果）

```powershell
chrome --headless=new --disable-gpu --virtual-time-budget=7000 `
  --dump-dom "http://localhost:8787/?v=2#/m/qwen3.5-4b-onnx" > dom.html
```

`--dump-dom` 拿到的是**脚本跑完后的 DOM**，可以据此核对"哪个模型装了哪些面板"。
注意两点：布尔属性会被序列化成 `hidden=""`，判存在的正则要写成 `/\shidden(=|\s|>|$)/`（只写 `/\shidden\s/` 会把所有隐藏元素误判成显示）；
输出是**一整行**，别直接 Read，先写个小脚本按 id 做深度配平切块再摘要。

#### 第 3 层：CDP 真驱动（看点下去会不会动）——推荐

Node 22 **自带 `WebSocket` 和 `fetch`**，不用装 puppeteer：

```js
// 1) spawn chrome，带 --remote-debugging-port=9223 和假摄像头
spawn(chrome, ["--headless=new", "--remote-debugging-port=9223",
  "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
  "--autoplay-policy=no-user-gesture-required", "--window-size=1920,1080", url]);
// 2) fetch http://127.0.0.1:9223/json/list 拿 webSocketDebuggerUrl
// 3) Runtime.evaluate 点按钮、读 DOM；DOM.setFileInputFiles 塞文件
```

拿它验过的：

| 脚本 | 覆盖 | 结果 |
| ---- | ---- | ---- |
| `_t5.mjs` | 路由 / 预设 / 装配：12 张卡 3 个家族、点卡进工作台且 hash 同步、`btnHome` 返回、`history.back/forward`、未知 id 退回索引墙、预设真的改掉 `maxTokens`/`temperature`/`thinking`/`tools`/`prompt`、纯文本模型 `mediaField` 整块消失、4B 的 ⚠ 标签与主用途降级 | 30 项全 PASS |
| `_t6.mjs` | 字幕台全流程：假摄像头连续出 6 条字幕、抓帧 512 → `512x384`、条数上限生效、停止后释放轨道、本地 mp4 逐帧出字幕、切模型强制停采集 | 34 项全 PASS |
| `_cdp.mjs` | **可发现性层**：步骤条三态流转、灰按钮原因文案与 `[data-jump]` 跳转、`.cue` 脉冲、折叠摘要、索引墙家族/能力/搜索/空态/置零置灰、整宽 CTA、字幕台三步 | 60 项全 PASS |

> **要测字幕台又不想真下一个 VLM**：把 `index.html` 复制一份，只在 `</script>` 前插一段
> `window.__t = (txt) => { let i=0; runInference = async () => txt + " #" + (++i); model = {}; isVLM = true; };`
> ——模块内的函数声明是可变绑定，可以直接换成假实现，绕开推理只测字幕循环本身。副本和原件的差异**只有这一行**，测完删掉即可。

> `_cdp.mjs` 用的是同一个手法，只是口子开得更细：往 `window.__t` 挂 `setModel / setPrompt / markRun`（**写**，
> 模块作用域的 `let` 从外面改不动，CDP 只会回 `ReferenceError`）和 `flow / gate / sums / how / zeroCap`（**读**）。
> 读的那几个直接返回三个 `.fstep` 的 class 与副标题，比在外面拼选择器可读得多。
> 其中 `zeroCap()` 有点特别：本机这 12 个模型恰好六种能力都有人能做，"计数为 0 就置灰"那条分支正常路径
> **压根触发不到**，所以临时把某个能力的 `test` 改成恒 `false`、跑一遍、再改回来——不被触发的分支等于没写。

> ⚠️ **`window.__t` 只能"注入到源码里"，绝不能在 Console / `Runtime.evaluate` 里定义** ——
> 只要它引用了模块私有的东西。
> 它用到的 `model`、`isVLM` 这类**模块作用域的 `let` 绑定**，只有在同一个模块词法环境里定义才捕获得到；
> 直接 evaluate 一段 `window.__t = { flow(){ ... model ... } }`，一调用就是 `ReferenceError: model is not defined`。
>
> 历史上 `$` 也在这个坑里（报 `$ is not defined`）。**但 `$` 现在已在模块末尾开了出口**（见下一节），
> 所以在 Console 里直接写 `$("gPeak")` 是可以的，不必再把代码复制进源码。
> 认这个报错的办法：在正式页面里 `typeof window.__t` 必须是 `'undefined'`。

> 🔒 另外，`server.mjs` 现在**拒绝服务任何以 `_` 开头的文件或目录**。
> 理由就是上面这条：`_t.html` 这类副本一旦被浏览器加载，页面上就多出一堆
> "看得见但跟代码对不上"的报错，排查成本极高。在门口拦掉最省事。
> （临时产物仍建议放在 `browser/` 之外，这只是最后一道保险。）

> 断言写错比代码写错更容易发生。本轮第一条 FAIL 就是断言自己写的：假设"一定存在某个 0 计数的能力"，
> 实际数据里一个都没有。修法不是放宽断言，而是换一条真正有意义的——
> **角标数字必须等于点下去的真实卡片数**，否则它就只是个好看的数字。

#### 第 4 层：运行期干净度（页面有没有偷偷报错）

功能断言全绿 ≠ 页面干净。再跑一个"只听不点"的会话：`Runtime.enable` + `Log.enable`，
订阅 `Runtime.exceptionThrown` 与 `Runtime.consoleAPICalled`（只留 error / warning），
打开页面等初始化跑完（拉清单 → 画 7 张图 → 路由），再探针几个关键量：

```js
typeof window.__t        // 必须是 'undefined'——有值说明加载的是测试副本
typeof TF_READY          // 'undefined' 才是对的：它是模块作用域的，从外面读不到
typeof window.$          // 'function'——调试出口已开（见下一节）
typeof window.__slm      // 'object'
document.querySelectorAll('.mcard').length   // 12
document.getElementById('bootErr').hidden   // true
([...document.querySelectorAll('script')].map(s => s.textContent).join('')).includes('__t')  // false
```

再跑一组 **「$ is not defined」回归**：把 `drawGauge` 里那行
`if ($("gPeak")) $("gPeak").textContent = …` 原样拿到 `Runtime.evaluate`（= Console 同源的作用域）里跑，
应当与页面自身调用一样**不报错**；哪天又报 `$ is not defined`，就是调试出口被误删了。

实测（2026-10-10）：**0 条未捕获异常 · 0 条 console.error/warning**，`__t` 为 `undefined`，
`window.$` 为 `function`，Console 作用域里复刻 `drawGauge:2582` 不报错。

脚本就放在 `browser/console-check.mjs`（`node console-check.mjs` 即可，结果写到 `console-check.out`）。
它"只听不点"、不依赖任何断言，改完页面顺手跑一次，能挡住"功能都对、但用户一开 F12 就满屏红字"这种事。

#### 调试出口：`window.$` 与 `window.__slm`

**为什么开**：模块作用域里的东西**完全不外泄**。在 Console、DevTools Snippet、
或任何 `Runtime.evaluate` 出来的脚本里访问它们，只会得到 `$ is not defined` 这类 `ReferenceError`；
而 **DevTools 恰好把这种 Console 脚本标注成「评估 (行号)」** —— 它看起来跟页面自己抛的错一模一样。

这个假象结结实实坑过一次：用户在 `Sources` 里停在 `index.html:2553`（`drawGauge` 内部，
真实内容只是 `ctx.lineWidth = 1; ctx.strokeStyle = cTrack;`），同时 Console 里有一条
`Uncaught ReferenceError: $ is not defined`，栈是 `at __t.flow (评估 (1651))` ——
两下对上，结论看起来就是"`drawGauge` 报错了"。但实测下来：

- `drawGauge`（2517–2588）内**确实**用了 `$`（2582–2586：`if ($("gPeak")) $("gPeak").textContent = …`）；
- 可 `$` 是 **1495 行的模块私有 `const`**，模块内可见 → **页面自身的 `drawGauge` 从不报错**（实测 0 异常）；
- 真正报错的是那段**在 Console 里被 evaluate 的**等价代码 —— 它的作用域里根本没有 `$`。

**开了什么**（`index.html` 模块末尾、`</script>` 之前）：

```js
window.$ = $;                    // 让 Console 里也能用 $("id")
window.__slm = {
  $, el, pad2, paintMetrics, paintGuide, applyTheme,
  drawGauge, drawChart, drawCtxRing, drawRadar, drawPipe, drawJitter, drawTreemap, route,
  get M() { return M; }, get model() { return model; },   // ← 必须 getter
  // …另有 tokenizer / processor / selected / MODELS / running / isVLM
};
```

`M` / `model` 这些**必须是 getter**：它们是 `let` 绑定、值会变，写成普通属性只会存下
定义那一刻的快照（那时 `model` 还是 `null`）。

用法：

```js
$("gPeak")                  // 取元素
__slm.drawGauge()           // 重画速度表
__slm.M.tps                 // 当前 tok/s（实时）
__slm.model                 // 当前模型实例（实时）
```

#### 四个必踩的坑（都踩过了）

1. **大尺寸截图不能只看图**。实测把 1560×2100 的截图丢给看图工具，拿到的画面和磁盘上的像素**对不上**（还以为深色没生效，其实 PNG 采样出来是纯白 `rgb(255,255,255)`）。
   → **颜色一律用像素采样定论**；要看布局就用 `--force-device-scale-factor` 把整屏压成 ~1000px 宽的小图，小图显示正常。
   采样方法：写一个页面把 PNG 画进 canvas 再 `getImageData`（同源 localhost 不受污染）；先用一张已知四色块图**校准采样通道**，再采真实截图。
2. **URL 里的 `&` 在 Git Bash 下会被拆**。`"?a=1&b=2"` 看着是引号包住的，实测仍可能被切开。
   → 需要多参数时改用 hash：`page.html?v=123#/m/xxx`，只保留一个 query 参数，完全绕开转义。
3. **服务端给 HTML 发 `max-age=3600` 会让浏览器吃缓存**。务必带 `?v=<时间戳>`；`server.mjs` 已把 HTML 改成 `no-cache`，但**运行中的旧进程仍是旧头**，得重启才生效。
4. **`display:none` 会输给作者样式里的 `display`**。`#screenWork` 用的是 `.body{display:grid}`，只写 `.screen[hidden]{display:none}` 选不中它——
   UA 的 `[hidden]{display:none}` 优先级低于任何作者样式，于是**索引墙和工作台会同时显示**（截图里一眼能看出来：上面是卡片墙，下面还接着三列工作台）。
   → 选择器必须把带自己 `display` 的类一起写进来：`.screen[hidden], .body[hidden] { display: none; }`。
   这个坑 `--dump-dom` **查不出来**（属性确实加上了，是层叠没生效），只有截图或 `offsetHeight` 能发现。

#### 这个环境跑不了真推理（不代表页面有问题）

- 无头 Chrome **拿不到 WebGPU 适配器**（`navigator.gpu` 在但 `requestAdapter()` 返回 `null`，加 `--enable-unsafe-webgpu` / `--use-angle=swiftshader` 也一样）→ q4f16 档加载必失败：
  `Failed to find kernel for com.microsoft.GatherBlockQuantized(1) ... Kernel not found`（WASM 后端没有块量化 gather 内核）。
- 换 VL-1.6B 的 `q4`（`MatMulNBits`）走 WASM，能下到 517 MiB，但建 session 时倒在 `optimizer_execution_frame.cc:72`（WASM 单线程 + 大模型的优化器限制）。
- **结论**：`index.html` 的真推理要在**有显卡的真浏览器**里跑；无头环境只用来验"界面装配 + 交互流程"，别再往 WASM 上耗时间。

> 判断主题是否生效的口径（已校准）：深色面板底色约 `rgb(22,29,41)`，浅色约 `rgb(248,250,252)`。
> 旧文档里写的 `rgb(17,23,33)` 是 `.stream` 的 `--panel-2`，采样点不同别混。

---

## 十、多轮对话（上下文记忆）

**原来的问题**：页面每点一次「运行」就 `clearStream()` 清屏 + 清空媒体，模型看到的永远只有当前这一条。表现就是"没法联系上下文聊天"。

### 数据模型

```js
let chat = [];        // 会话真相源（不是 DOM！）
// 每轮：{ role, text, images?, thumbs?, think?, toolsRaw?, model? }
let liveBubble = null; // 正在流式生成的那一轮（元素引用，结束后写回 chat）
```

**要点：DOM 是渲染结果，不是状态。** 流式过程中只往 `liveBubble` 里的元素写；一轮结束时把 `textOut / thinkBody / rawToolBuffer` 的内容**回写进 `chat[chat.length-1]`**，再进入下一轮。

### 组装 messages

```js
const hist = Array.isArray(history) ? history : [];   // = chat.slice(0, -2)
const messages = [];
for (const t of hist) {
  const imgs = t.images || [];
  const c = imgs.length
    ? [...imgs.map(() => ({ type: "image" })), { type: "text", text: t.text }]
    : [{ type: "text", text: t.text }];
  messages.push({ role: t.role, content: c });        // assistant 轮的 images 为空
}
messages.push({ role: "user", content });
const allImages = [...hist.flatMap((t) => t.images || []), ...imgList];
```

**三个必须守住的规矩**：

1. **图片 token 与图片按出现顺序一一对应**，所以 `messages` 里 `{type:"image"}` 的排列顺序，必须和 `allImages` 的顺序严格一致——`hist.flatMap` 天然保证这一点，别手动拼。
2. **assistant 轮不带图**。历史里的图只在它自己那一轮出现一次，重复喂会直接把 `<image>` 数量算错。
3. **无图轮不能把 `null` 塞给 processor**（见 6.16），所以有图/无图走两条分支。

### 两个容易翻车的细节

| 坑 | 现象 | 修法 |
| --- | --- | --- |
| 流式缓冲尾巴没刷净 | 存进历史的正文**比屏幕上少最后 14 个字符**（`HOLD = 14` 的残留），后续轮次看到的上下文是残缺的 | 落库前调 **`flushNow()`**：先 `cancelAnimationFrame` 掉排队的那帧，再**同步**把 `buf` 写进 DOM |
| 元素变量写成 `const` | 切轮次时要重新绑定 `textOut / thinkBody / ...`，`const` 报重复声明 | 一律用模块级 `let`，`buildTurnEl(t, live)` 在 `live === true` 时挂进去；`resetParser / openThink / closeThink / openTool / feed` 全都加 `null` 守卫 |

### 交互

- **Enter 发送 / Shift+Enter 换行**，且判断 `e.isComposing` —— 中文输入法回车选词不会误发。
- `#btnClear` 清空对话（`chat = []` + 解绑 live 元素 + `renderChat()`）；`#btnCopy` 复制整段；`#btnExport` 导出 `conversation[]` JSON。
- 对话卡右上实时显示 `多轮上下文 · N 轮 · M 字`。

### 验证（`node/smoke-multiturn.mjs`）

从 `index.html` 里**正则抽出真实的 `buildChatMLConversation()`**（避免"测试的是另一份副本"），再用**真实 processor** 跑两个家族的模板：

```
[兜底 ChatML]        图片标记 = 2（应为 2） ✔
[兜底 ChatML]        消息条数 = 4（3 条消息 + 1 个生成提示）✔
[兜底 ChatML]        结尾 assistant 提示 ✔
[Qwen3.5-0.8B]       路径 = apply_chat_template · <|image_pad|> 数量 = 2 ✔
[LFM2.5-VL-450M]     模板抛错（模板不可用 → 兜底）· <image> 数量 = 2 ✔
```

> Liquid 的模板在本版本下**必然抛错**（见 6.17），所以它会稳定落到兜底 ChatML 路径——这正是我们想要的：标记数仍然精确等于图片数。

**结论**：多轮上下文在两个家族、有图/无图、模板/兜底四条路径上都能组装出正确的提示串。
