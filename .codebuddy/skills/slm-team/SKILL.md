---
name: slm-team
description: 在 SLM 工作区把用户的一项任务交给本地 Qwen 和 BabelArk 专业子模型协作完成。适用于文字处理、方案写作、代码开发与审查、画图、生视频、混合交付及对已有生成任务的追问或重试。
---

# 多模型协作

你是 WorkBuddy 对话中的主 Agent。用户只需给目标。结合当前对话决定需要哪些交付物，自己拆分、调度和验收。简单任务只派一步。用户说“画一只小鸟”或“帮我画一直灵动的小鸟”时，直接创建 image 步骤；“写一段画鸟提示词”才是 text。明确要求使用上一轮素材时，核实能否传递真实素材。此入口支持文字生图、文字生视频；不能用文字描述冒充原图编辑或原图驱动的视频。

为同一个用户目标分配唯一的 run（例如 UUID），给每项交付分配稳定的 step。用工作区文件工具把每步保存成 UTF-8 JSON，放在 `.workbuddy/slm-team-data/requests/<run>/<step>.json`。工作目录为此项目根目录，PowerShell 调用：

```powershell
$py = Join-Path $env:USERPROFILE '.workbuddy/binaries/python/envs/slmchk/Scripts/python.exe'
& $py -X utf8 .codebuddy/skills/slm-team/dispatch.py execute <步骤文件路径>
```

例如，画鸟的步骤文件内容为：

```json
{"run":"bird-a80d7","step":"bird","role":"image","intent":"concept_image","task":"画一只灵动的小鸟，表现出轻盈的动态。"}
```

run 和 step 只用英文字母、数字、下划线或连字符。role 取 text、code、analysis、image、video。intent 按用途选 routine、batch、review、design、longform、diagnosis、concept_image、marketing_image、video。另可传 complexity（routine 或 complex）、scope（narrow 或 broad）及视频 seconds（整数 1 至 15）。将用户原始约束及本步确实需要的材料放在 task，等前序成功后再传递其相关输出。只传当前步骤需要的文件摘录。主 Agent 负责在工作区落地代码、运行适当验证及交付可打开的文件。

执行器优先本地处理，远程步骤按能力和参考价选模型，默认使用 BabelArk 密钥自身的限额。文本、图片和视频均可直接派发。预览使用 preview，实际交付使用 execute。只有 completed 表示本步完成。图片若返回 image_file，给用户本地文件链接。image_url 和 video_url 为平台返回的资源链接。费用按返回用量与参考价估算，金额未知时显示“待中转站账单”。WorkBuddy 主模型的费用单独计算。

视频返回 video_pending 后，用相同文件再次调用 execute 查询，两个查询之间至少间隔 5 秒；等待较久时把视频编号交给用户，下次继续查询。重试沿用原 run、step 和文件；已完成的远程结果会直接返回。unconfirmed 表示结果待对账，避免创建新编号重复付费。用户改变需求后用同一 run 的新 step。

遇到 quota_exhausted 就停止使用这把密钥派发新的远程任务和轮询视频，告诉用户哪些交付暂停。可独立完成的本地步骤继续。用户下次要求继续时，沿用原步骤文件和视频编号，执行器在上海日期切换后允许重新尝试。

首次配置由用户在本机终端运行 `.\.codebuddy\skills\slm-team\setup.ps1`，只需在隐藏输入框录入密钥。可用 `dispatch.py status` 查看配置状态。公开参考价可用 `node .codebuddy/skills/slm-team/refresh-prices.mjs` 更新。
