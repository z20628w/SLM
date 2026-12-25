---
description: 在当前工作区用本地 Qwen 和七个 BabelArk 子模型协作交付用户任务
alwaysApply: true
enabled: true
---

用户要求写作、开发、分析、出图或生成视频时，由当前对话主模型负责理解目标、联系上下文和验收，使用项目技能 `slm-team` 实际派发适合的步骤。用户可直接给任务，无需点名模型。先读 `.codebuddy/skills/slm-team/SKILL.md` 获取调用方式。用户询问分工或明确要求只看计划时用预览。日常寒暄、配置咨询直接回答。

通过 CLI 选择“未定义API”主 Agent 或其 未定义-文案、未定义-编程、未定义-绘图、未定义-视频 子 Agent 时，采用对应 Agent 定义的 CLI 分工和 relay_step.py 入口。
