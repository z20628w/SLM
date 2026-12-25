# 本地小模型拆解与中转站分流 Demo

本地 Qwen 把普通需求拆成 1～4 个步骤。生成整份长文档时，它先拟定目录，再为每章安排一个写作步骤。分流器结合交付物、任务性质、复杂程度和影响范围选择适配模型，再在同等适配的候选中比较报价。任务的验证建议和模型选择一起给出。

默认目录来自本项目提供的七模型清单。范围明确的日常工作优先考虑 DeepSeek、Sonnet；方案未定、需要比较取舍或长篇构思时考虑 Fable；技术评审、复杂排错和跨模块改动重点考虑 Opus。概念图、商品营销图、视频样片分别匹配 Flare、Sunburst、Seedance。可在 [模型目录](models.example.json) 查看原始 ID 和提需求的建议。

## 在这台机器运行

在 PowerShell 中执行以下命令。沿用本工作区已有的 Python、PyTorch、Transformers、bitsandbytes 和 NVIDIA GPU。默认使用 Qwen3.5-2B 的本地 SAFETENSORS 权重，加载时量化为 4 位。

```powershell
Set-Location E:\SLM\test\python\router_demo
$py = "$env:USERPROFILE\.workbuddy\binaries\python\envs\slmchk\Scripts\python.exe"
$env:HF_HUB_OFFLINE = '1'
& $py demo.py
```

默认任务使用三条工单，需要提取出现最多的问题、编写频次统计函数、结合两项结果给客服一条建议。终端会显示真实计划、依赖、候选模型、预留费用和每个代理的回复。默认所有代理共用本地权重并串行推理，候选模型的费用仅供对照。内置样例会用 Python 的 `Counter` 对原始列表计数，并把结果提供给各代理核对。原始记录中登录失败 2 次、支付超时 1 次。传入自定义任务时，程序直接使用你的材料。

```powershell
& $py demo.py --mode plan '把这句话翻成英文：会议改到周五。'
& $py demo.py --mode preview '只改订单列表的日期格式，仅检查这个模块。'
& $py demo.py --mode local '用一句话总结这条通知：因下雨，运动会推迟到下周。'
& $py demo.py --mode hybrid '把“订单已创建”翻译成英文。'
& $py demo.py --mode local '帮我设计一份3d游戏开发文档'
& $py demo.py --model 4b --mode plan '分别起草邀请函和统计报名人数的函数，最后给出验收标准。'
```

`plan` 查看本地拆解。`preview` 查看推荐模型和验证建议，省去执行步骤。`local` 可以检查文本角色执行和上游结果传递。`relay` 会把原始任务、本步指令和直接依赖的结果发送到中转站。各模式都在本地规划。可选权重有 `0.8b`、`2b`、`4b`。

`hybrid` 在同一个任务中逐步选择执行位置。简单文本优先本地，2B 和 4B 还可以先做常规代码、分析和普通单章写作。比较多种设计、复杂排错或跨模块改动优先交给匹配用途的中转模型。本地输出截断等可检测的执行失败会触发一次中转改派，配置与预算在请求发出前检查。仅在本地执行时中转费用为零。

网页接口 `/api/task-router/run` 接受可选的 `history`，按时间顺序传入 `[{"user":"上一轮要求","assistant":"上一轮回复"}]`。最近至多 6 轮，用户和助手文本合计最多 6000 个字符，当前消息单独放在 `task`。本地和混合模式下，简单问答可参考当前会话的这段历史直接生成并逐段返回文字。需要多步执行时先理解上下文，再拆分并按能力路由。改派中转时，仅发送本步选中的历史材料，文本报价纳入这些消息。生图追问可沿用之前的文字设定重新生成，接口接收的材料只有文本。

在网页请求的 `hybrid` 和 `relay` 模式下，可传 `"relayModelIds": ["claude-sonnet-5-5-dev", "gpt-image-2.6-flare"]` 限定中转候选。每个 ID 对应 `catalog` 中的一行。只传一个 ID 可以指定模型；传多个时仍按步骤能力、用途和同档报价选型。省略该字段使用整个目录自动分配。混合执行保留本地优先，只有需要派发中转步骤时才校验所选目录及报价。

需要先确定章节时，可用 `--mode preview` 预览目录和各章的推荐模型。选择 `--mode local` 或 `--mode relay` 后，每章沿用全篇目录和共享设定，按顺序生成正文，全部完成后直接合并为 Markdown。只要求目录、短稿或单章时，仍按普通任务执行。

## 换成你的中转站

1. 复制配置，核对 `id` 与中转站的调用名称。每行的 `roles` 是可承担的角色，`profile` 表示适用场景。原有的自定义文本价目表仍可使用。
2. 文本及按 token 计价的图片模型用 `input_per_million` 和 `output_per_million` 填写人民币元 / 百万 token。图片还需填写 `image_reserve_cny`，即派发一张图片时预留的人民币金额。报价和预留均可留空预览。
3. 将 API 根地址填到版本路径，BabelArk 使用 `https://api.babelark.ai/v1`。选择 `hybrid` 或 `relay` 后，执行器按交付物调用 `/chat/completions` 或 `/images/generations`。视频仍可预览选型。

```powershell
Copy-Item models.example.json models.local.json
# 编辑 models.local.json 后，在当前 PowerShell 会话中设置中转站信息
$env:RELAY_BASE_URL = 'https://你的中转站域名/v1'
$env:RELAY_API_KEY = [Net.NetworkCredential]::new('', (Read-Host '中转站密钥' -AsSecureString)).Password
& $py demo.py --mode relay --catalog models.local.json --budget 0.05
& $py demo.py --mode hybrid --catalog models.local.json --budget 0.05 '分别交付两项结果：把“订单已创建”翻译成英文；比较集中式与分布式订单处理方案，列出各自的取舍。'
```

本地执行每步最多生成 4096 个新 token。仅本地执行时，达到上限仍未写完会显示该步草稿并停止。混合执行时，该步可改派给中转模型重新生成，按 8192 个新 token 的输出上限预估费用并检查预算。其余步骤仍按各自的执行位置派发。

图片生成会把提示词和选中的模型 ID 发送给中转站。BabelArk 的生成接口可返回 `data[0].url` 或 `data[0].b64_json`。站点给 Flare、Sunburst 公布的是 token 单价。执行器用每张预留金额检查剩余预算，服务端实际扣费可能高于预留。响应有可用的分类用量时，按配置的单价核算费用；缺少可计价用量时按预留估算。登录自己的中转站可核对实际扣费。[BabelArk 图像生成文档](https://api.babelark.ai/doc)

中转执行的普通步骤每次最多生成 480 个新 token，分章写作每章最多生成 1536 个。程序先检查整份计划的角色都有候选模型。普通任务中，已满足依赖的步骤组成一批并发调用。文档章节逐章派发，以便带入前一章的部分内容。派发前按实际消息的 UTF-8 字节数加模板余量估算输入，用对应的输出上限预留费用。如果本批预留和此前计入费用之和超过预算，本批停止。接口返回用量后按配置价计入，缺失用量时按预留计入。预算用于控制是否派发，精确扣费以中转站账单为准。调用失败会停止后续派发，已经发出的同批请求可能收费。

## 怎样判断是否省钱

挑一批有参考答案的真实任务，分别跑“单次直调常用模型”和“本地拆解后分流”。对比最终交付是否合格、每个合格任务的总费用和耗时。总费用应包括重复发送原文、汇总上游输出和失败重做。如果简单改写也拆三步，或较弱模型的结果经常需要重做，即使各步骤单价更低，总成本也可能上升。

本示例校验计划格式、角色、依赖方向和数量。任务含义、角色分类和最终答案的正确性需要单独验收。代码代理交付源码文本。代理没有运行生成代码、读写业务文件或操作外部系统的工具。

## 验证分流器

```powershell
& $py -B -m unittest discover -v
```

测试覆盖七模型的场景适配、未知报价、媒体预览、非法依赖、预算拒绝，以及通过本机临时 HTTP 服务并发调用并传递结果。真实站点的执行费用需用其 API 凭证和报价核对。
