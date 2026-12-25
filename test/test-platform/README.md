# SLM 跨端自动化测试平台 · 前端控制台

基于需求文档 `slm-cross-front-end-automation-testing-plan.md` 的前端控制台 MVP。

技术栈：Vue 3 + Vite 5 + TypeScript + vue-router 4（hash 模式）+ pinia 2。

> 本工程只做**平台层 / 控制台**：项目配置、场景编排、报告与可信证据链可视化、质量大盘。
> 执行层（Playwright / API Driver 真跑浏览器）、SLM 模型编排、DB/MQ 查询是后端职责，本期通过执行器 API 接入（开发期用 mock 中间件，生产期接真实后端）。

## 运行

```bash
npm install
npm run dev        # http://localhost:5174
npm run build      # 产物在 dist/
npm run preview
```

## 数据来源：从 mock 改为 fetch 执行器 API

前端**不再直接 import 假数据**，全部经 `src/api/platform.ts` 发的 `fetch('/api/...')` 调用。
开发期由 `vite.config.ts` 注册的 mock 中间件（**根目录 `apiMock.ts`**，Vite 插件）接管，数据源仍是 `src/data/*.ts`（单一真相，不会两处漂移）。

**接真实执行器后端**：本仓库自带一个最小桩 `executor/server.mjs`（独立 Node 进程，同契约，见 `executor/README.md`）。
启动它、再把地址写进环境变量即可，零前端改动——

```bash
npm run executor                 # 终端 1：起真实执行器后端桩（8788）
# 终端 2：
set VITE_API_BASE_URL=http://localhost:8788 && npm run dev
```

前端请求随即发往 `http://localhost:8788/api/...`，mock 中间件自动让位。

## 执行器 API 契约（文档第 4/5/6/7/8/10/12 节）

| 方法 | 路径 | 返回 |
|------|------|------|
| GET  | `/api/projects` | `ProjectConfig[]` |
| GET  | `/api/projects/:id` | `ProjectConfig` |
| GET  | `/api/scenarios` | `Scenario[]` |
| GET  | `/api/scenarios/:id` | `Scenario` |
| POST | `/api/scenarios/:id/runs` | `RunHandle { run_id, status, scenario_id, report_id? }` |
| GET  | `/api/probes` | `Probe[]` |
| GET  | `/api/probes/:id` | `Probe` |
| GET  | `/api/reports` | `ReportCase[]` |
| GET  | `/api/reports/:id` | `ReportCase` |

类型定义见 `src/types.ts`（与文档逐节对应：`EvidenceLevel`、`BusinessObject`、`StateMachine`、`ScenarioStep`、`AssertionSource`、`StepRecord`、`FailureReport` 等）。
证据级别门禁只依赖 L1/L2、不依赖 L3（文档第 8、18 节），前端大盘已按此分组。

## 本地任务分流工作台

运行 `npm run dev -- --host 127.0.0.1` 后，在左侧点「任务分流」，或打开 `http://127.0.0.1:5174/#/task-router`。
聊天室默认使用本地 Qwen3.5-2B 回复，可直接在底部输入并按 Enter 发送。Shift + Enter 换行。输入框旁可以切换模型和执行方式。展开每条回复下的执行详情，可查看该轮分工、用量和费用。

选「混合执行」或「中转站执行」后，点输入框下方的「中转模型 · 自动」即可从当前目录勾选模型。只勾一个时，所有需要中转的步骤都限定使用这个模型。勾选多个时，系统只在所选范围内按能力、用途和报价选型。混合执行仍会让本地模型先处理合适的步骤。比如既写文案又出图，可以同时勾选一个文本模型和一个图片模型。所选模型缺少所需能力时，页面会说明原因。点「自动选择」恢复使用完整目录。当前页面内的后续发送会沿用你的选择。

选择「本地执行」或「混合执行」即可连续对话。例如先输入“活动暗号是青瓷松塔，集合地点是银杏书屋，帮我写一句通知”，等回复后再输入“把地点改成月台书屋，保留暗号”。左侧可切回旧会话，「新建对话」会开启独立的上下文。刷新后能恢复同一浏览器、同一站点下保存的文字记录。聊天最多参考最近 6 轮、合计 6000 字。预览会注明尚未执行。中止的轮次保留原需求和未完成状态。本地模式未派发图片任务后，在同一会话切换到混合执行，发送“我开启混合执行了”或“就上面说的那个需求呀”可接续原任务，仍按当前模型选择、报价和预算派发。图片追问可以沿用文字设定重新生成，原图保存到当前浏览器的 IndexedDB。刷新后或重新打开同一站点时，可在原对话中查看和下载；部分远程链接限制读取时，页面会提示在刷新前保存原图。

遇到预算不足、模型权限错误或上轮只返回文字时，在同一对话里调整设置后发送“重试”。协作台会取回上次的原始任务和当时的对话上下文，按当前选择的模型、预算和执行方式重新运行。若上轮已有部分步骤完成，页面会提示指定要重试的步骤。

聊天中的「工作过程」随实际运行显示规划步骤、模型分配理由、改派和结果。完成后可以展开回看。生成单文件 HTML 时，回复内会出现可点击的网页文件。在新标签页预览，也可以下载 HTML。文件链接使用本浏览器保存的对话，同一浏览器刷新后仍可访问。预览支持内置样式和脚本，依赖外部服务或构建工具的工程需要在相应环境中运行。

本地执行和混合执行都支持直接问答。比如输入“你能做什么”，助手会介绍协作台的实际能力；简单追问可参考本会话前文，生成的文字会边写边显示。需要拆分的任务仍可展开执行详情查看各步骤。中转执行时，选中的历史文字会随本步要求发送给中转站，并计入文本费用预估。新建对话后，首次提交的历史为空。

「中转站与模型」预置七个模型，新配置默认使用 BabelArk。使用其他兼容 Chat Completions 的中转站时，填写该站的 API 根地址、密钥、单次预算与实际报价。保存后浏览器会保留地址、预算、模型目录和手填价格，密钥只保留在当前页面内存。点「返回对话」，选择「中转站执行」再发送，就会向该站发送任务内容和直接上游结果。[预设模型用途](../python/router_demo/models.example.json)

希望只为难步骤付费时，可以在输入框的「示例」中选择「混合分流」，切到「只看分流」后发送，先看每步的分配理由。预览后可将原问题再次填入输入框，选择「混合执行」后发送。用 Qwen3.5-2B 运行该示例，订单提示的翻译在本地完成，订单架构的方案比较交给适配的中转模型。每步显示执行位置、模型、分配理由及中转费用。本地可完成的步骤无需填写中转信息。需要外发时，执行器会检查接口配置、匹配模型的报价和剩余预算，通过后才发送原始需求、本步指令与所需的上游结果。

混合执行也能在本地尝试后改派。例如本地输出达到长度上限，会保留已有草稿，再尝试为同一步调用一次中转站。如果配置或预算不足，该步显示原因，已完成的步骤仍可查看。分流依据是任务画像和可检测的执行错误，正常生成的答案仍需按任务验收。

只看分流时无需密钥或报价，未知价格显示待填。日常工作在适配的 DeepSeek、Sonnet 等候选中选型，复杂构思、疑难排错和跨模块影响按各自场景匹配模型。小改动建议先跑相关测试，影响面大时再安排冒烟和回归，并说明扩大的原因。这里显示的是给执行者的验证建议。视频可预览推荐模型。

**生成图片。** 在「中转站与模型」确认地址为 `https://api.babelark.ai/v1` 并填写密钥。Flare 和 Sunburst 会自动带入默认组的输入、输出单价。填写「每张预留」和单次预算后，即可用「混合执行」或「中转站执行」发送图片描述。每张预留是你愿意为一次出图预留的金额。实际费用取决于用量，缺少可计价用量时会标为估算。[Flare 官方报价](https://api.babelark.ai/models/gpt-image-2.6-flare)、[Sunburst 官方报价](https://api.babelark.ai/models/gpt-image-2.6-sunburst)

**自动报价。** 打开设置或在聊天室选择需要报价的模式，测试台会读取 BabelArk 公开默认组价格。Fable、Opus、Sonnet 的三个预设 `-dev` 型号使用各自同名无后缀型号的单价，设置页「参考报价来源」可打开对应站方条目。模型调用和密钥用量查询仍使用完整的 `-dev` ID。其他模型按完整 ID 匹配。输入、输出单价自动用于派发和费用计算，缓存读取价和按次报价分别展示。若账号分组另有约定，可手动覆盖单价，清空后恢复参考价。目录缺项、阶梯价或特殊计费请按账号约定核对。[BabelArk 模型目录](https://api.babelark.ai/models)

**切换人民币和美元。** 聊天室和设置页顶部的币种选项适用于单价、预算、预留金额和历史执行费用。美元显示使用最近取得的 BabelArk 汇率，设置页可查看汇率和获取时间。切换币种会保留现有预算与报价的人民币金额。首次尚未取得汇率时，原有人民币金额继续以人民币显示，可点击「重试汇率」。

**查看本月已用。** 在 BabelArk 设置中填好 API 密钥后，测试台会只读查询本月截至当天的用量，按目录中的完整模型 ID 展示这把密钥已花的金额。查询失败或站方未返回记录时，页面会标明状态。公开目录提供单价，令牌用量接口提供历史消费。二者均未给出每个模型的个人月度上限或剩余额度。单次预算由你设置。[令牌用量文档](https://api.babelark.ai/doc#token-usage)、[BabelArk 令牌管理](https://api.babelark.ai/console/token)

**图片请求返回 HTTP 403 时。** 在执行记录展开或查看中转站返回的说明和请求编号。点「检查此模型配置」可定位对应模型。在 BabelArk 图片模型行点击「检查密钥可见模型」，可只读查询当前密钥的目录。如果行内填写的是 `gpt-image-2.6`，按密钥可见的完整型号选择 Flare 或 Sunburst，再保存。这个查询只读取模型列表，实际生成权限以生图接口回复为准。

执行记录按步骤显示依赖、模型、预估、交付物和费用。接口提供用量时，按返回的输入、输出 token 与配置单价计入。缺少用量时标记为估算。失败或断开后，已发出的调用可能收费，页面合计仅含收到结果的步骤。同批步骤可并发使用中转站，本地模式串行共用一份权重。生成期间离开任务分流页面会中断本次请求。

本地执行的单步回答可写到 4096 个新 token。在「本地执行」中，若仍未写完，页面会标记「输出未完」，并在该步骤下显示可复制的草稿。「混合执行」会保留这份草稿，改派时按 8192 个新 token 的输出额度检查中转预算。完成计数只包含正常结束的步骤。

输入“帮我设计一份3d游戏开发文档”这类整篇写作任务时，「只看分流」显示本地拟定的目录和各章推荐模型。选择「本地执行」或「中转站执行」后，页面按章显示正文和进度。各章共享目录与设定，并参考前一章的部分内容。全部成功后可在「合并后的全文」中复制 Markdown。中途停止时仍可查看本次已完成的章节。分章本地执行每章最多输出 4096 个新 token，分章中转执行每章最多输出 1536 个，并按该上限检查预算。

打开聊天室会提前加载默认本地模型，选择其他规格时先释放旧权重，再加载目标型号。输入框可提前写草稿，「本地模型已就绪」出现后可发送。前台可见的聊天室会为当前模型续期；离开后约 5 分钟无使用会释放显存。每次发送仍只传入本会话的对话材料。回复详情显示权重复用情况、等待首段文字的时间和总耗时。

该页的 `POST /api/task-router/prepare` 和 `POST /api/task-router/run` 由本机 Vite 开发或预览服务提供，需使用 localhost 或回环地址打开。执行器默认使用已安装的 `slmchk` 环境，也可在启动 Vite 前指定解释器。[Python 分流 Demo](../python/router_demo/README.md)

```powershell
$env:SLM_ROUTER_PYTHON = 'C:\路径\到\推理环境\Scripts\python.exe'
npm run dev -- --host 127.0.0.1
```

在安装了 Python Playwright 和 Edge 的环境中，启动 5174 端口的测试台后可执行 `python -B checks/task_router_smoke.py`。该检查真实运行本地模型，并用本机临时 HTTP 服务验证页面上的中转配置、用量与费用。

运行 `python -B checks/image_smoke.py` 可核对图片预留与预算、生成接口派发和两种图片返回格式。该检查使用本机模拟中转站，BabelArk 真实账户与账单由用户自己的密钥和分组决定。

执行 `python -B checks/document_smoke.py` 可用上面的 3D 游戏原句验证整篇写作。加 `--output 文件名.md` 可将这次运行的合并稿写入新文件。测试台使用其他端口时，可用 `SLM_TEST_URL` 指定入口。

执行 `python -B checks/chat_room_smoke.py` 可用模拟回复检查桌面及窄屏布局、键盘发送和每轮账单。执行 `python -B checks/conversation_smoke.py` 可用真实本地模型验证连续追问、刷新恢复与会话隔离。两项检查均使用无头 Edge，支持通过 `SLM_TEST_URL` 指定入口。

## 浏览器内 SLM（WebGPU）

`src/slm/engine.ts` 用 `@huggingface/transformers@4.x` 在**浏览器内**直接加载 `E:\SLM\model` 的本地 ONNX 模型，
不需要另起 Python / Node 推理服务，也不会把业务数据外发。

- 模型同源暴露：`modelServe.ts`（Vite 插件）把 `E:/SLM/model` 挂到 `/models/*`，支持 Range 与防目录穿越。
- 可选模型：`LFM2.5-2.6B-ONNX`（纯文本，默认）/ `Qwen3.5-2B-ONNX`（视觉）。
- 共享会话：`src/slm/session.ts` 让**整站只加载一次**模型，编排 / 归因 / 运行三处复用同一个实例
  （重型模型对象不进 Vue `reactive`，避免深度代理破坏 transformers.js 内部状态）。

### SLM 编排（`/slm`）

选场景 → 加载模型 →「▶ 生成测试计划」，产出结构化计划（steps / probes / assertions + 证据级别）。

**防截断**（模型带缩进输出 JSON 会疯狂吃 token）：
1. 提示词强制**压缩单行 JSON**并限条数（steps≤8 / probes≤4 / assertions≤8）；
2. 单次上限默认 2048（UI 可选 1024/2048/4096）；
3. 若仍截断，界面出现「↻ 继续生成」——把已输出内容作为 assistant 消息回填后从中断处续写，**不重复**；
4. `repetition_penalty: 1.05` 压复读回路。

### SLM 失败归因（报告详情页）

对失败用例，在执行器已有的**确定性归因**之上，让本地模型做**机理级二次归因**
（`attributeFailure()`，输出 `root_cause / mechanism / suspected_layers / confidence / next_steps`）。
两处归因并排展示：上方是执行器规则分类（L1），下方是 SLM 二次归因（模型辅助，属 L2）。

### 运行场景 → 浏览器内 SLM → 执行器

场景详情页「▶ 运行此场景」的完整链路：

1. 若已加载浏览器内 SLM，先 `generatePlan()` 生成编排计划；
2. 计划随 `POST /api/scenarios/:id/runs` 的 body 提交给执行器；
3. 执行器模拟执行，产出**一份全新的报告**（含证据链 + 确定性失败归因），新报告 id 形如 `R-<场景>-<时间戳>`；
4. 前端 `store.refresh()` 重新拉取，跳转报告详情；大盘趋势图随即纳入这次执行。

也就是说：**运行不再是返回固定的 `ORDER-001`，而是每次都会产生新的、可追溯的报告。**

## 质量大盘趋势图

`src/components/TrendChart.vue` 是**零依赖的内联 SVG**图表（不引第三方 chart 库）：
按日聚合执行总数 / 失败数（分组柱状）+ 通过率折线。
`src/data/reports.ts` 内置了 2026-10-08 ~ 10-12 的历史运行记录，趋势图才有东西可画。

## 目录

```
apiMock.ts        开发期 mock 执行器 API（Vite 插件，含模拟执行器 simulateReport）
modelServe.ts     Vite 插件：把 E:/SLM/model 暴露为 /models/*（带 Range）
src/
  api/        http.ts（fetch 封装）+ platform.ts（typed 端点）
  data/       projects.ts / scenarios.ts / reports.ts（mock 数据源）
  slm/        engine.ts（transformers.js 推理 / 生成计划 / 失败归因）
              session.ts（整站共享的模型会话）
  stores/     platform.ts（pinia，异步加载 + loading/error + refresh）
  components/ EvidenceBadge / AssertCard / StepTimeline / FailureCard / TrendChart
  views/      Dashboard / Projects / ProjectDetail / Scenarios / ScenarioDetail / Reports / ReportDetail / SlmPlanner
  types.ts    与文档对应的类型
executor/
  server.mjs  真实执行器后端（最小桩，独立 Node 进程，同契约）
```
