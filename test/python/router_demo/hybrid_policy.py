"""混合执行的初始派发策略。沿用本地规划器给出的步骤画像。"""
from planner import explicit_profile
from policy import MEDIA_ROLES


def hybrid_route(step, model_size):
    """返回首选执行位置与理由。模型档位用于设置试跑范围。"""
    if model_size not in {"0.8b", "2b", "4b"}:
        raise ValueError(f"未知的本地模型档位：{model_size}")
    local_name = f"Qwen3.5-{model_size.upper()}"
    role = step["role"]
    if role in MEDIA_ROLES:
        artifact = "图像" if role == "image" else "视频"
        return "relay", f"本步需要生成{artifact}成品，须使用中转站的{artifact}接口。"
    if step.get("scope") == "broad":
        return "relay", "本步涉及多个模块或流程，需要综合检查变更影响。"

    intent = step.get("intent", "routine")
    chapter = step.get("chapter")
    # 分章模板将各章统一标为复杂长文。先辨别章名中明确要求的推理，再判断普通单章。
    if chapter and intent == "longform":
        profile = explicit_profile(step, chapter)
        if profile and profile[0] in {"design", "diagnosis"}:
            intent = profile[0]
    if intent == "design":
        return "relay", "本步需要比较方案或权衡尚未明确的设计约束。"
    if intent == "diagnosis":
        return "relay", "本步需要定位疑难故障、核对证据和可能原因。"
    if intent == "longform":
        if chapter and model_size in {"2b", "4b"}:
            return "local", f"已有目录和全篇设定，本步只写一个章节，由本地 {local_name} 先写。"
        if chapter:
            return "relay", f"单章正文需要持续保持全篇设定，超出当前 {local_name} 的默认试写范围。"
        return "relay", "本步需要连贯的长篇交付，尚未拆成可单独撰写的章节。"
    if step.get("complexity") == "complex":
        return "relay", "规划器将本步标为复杂任务，需要深入推理或专业评审。"
    if intent == "review":
        if model_size == "4b":
            return "local", f"这是局部常规审查，由本地 {local_name} 先检查。"
        return "relay", f"本步需要技术审查，超出当前 {local_name} 的默认审查范围。"
    if role == "text":
        return "local", f"文本处理要求明确，由本地 {local_name} 先执行。"
    if role in {"code", "analysis"} and model_size in {"2b", "4b"}:
        work = "代码任务" if role == "code" else "分析任务"
        return "local", f"本步是范围明确的常规{work}，由本地 {local_name} 先执行。"
    return "relay", f"本步超出当前 {local_name} 默认优先处理的简单文本范围。"
