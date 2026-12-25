"""依据任务用途和变更范围选择模型，再以同一档的报价决胜。"""
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
import json
from pathlib import Path
from planner import verification_for


EXAMPLE = Path(__file__).with_name("models.example.json")
MEDIA_ROLES = {"image", "video"}
MEDIA_PROFILES = {"flare": "image", "sunburst": "image", "seedance": "video"}


@lru_cache(maxsize=1)
def presets():
    return json.loads(EXAMPLE.read_text(encoding="utf-8-sig"))


@lru_cache(maxsize=1)
def profile_guides():
    guides = {row["profile"]: row["guidance"] for row in presets()}
    guides["general"] = "按本步骤的交付物和验收要求作答。"
    return guides


def execution_guide(profile, step):
    if profile == "fable" and step.get("intent") != "design":
        return "围绕当前交付物组织内容，结合用户给定的受众、约束和验收要求。"
    if profile in {"sonnet", "deepseek"} and step["role"] == "text" and step.get("intent") != "batch":
        return "按用户要求的语言、字段和格式直接完成本项文本任务。"
    return profile_guides()[profile]


def preference(step):
    intent = step.get("intent", "routine")
    role = step["role"]
    if role == "image":
        if intent == "marketing_image":
            return ("sunburst",), "商品视觉、营销配图或同创意备选"
        return ("flare",), "产品概念图、广告构图或素材草稿"
    if role == "video":
        return ("seedance",), "短视频、分镜或镜头样片"
    if intent in {"design", "longform"}:
        return ("fable",), "方案尚待权衡、复杂构思或长文写作"
    deep_review = intent == "review" and step.get("complexity") == "complex"
    if intent == "diagnosis" or deep_review or (role in {"analysis", "code"} and step.get("scope") == "broad"):
        return ("opus",), "复杂排错、技术评审或跨模块影响"
    if step.get("complexity") == "complex":
        return ("opus", "fable"), "需要深入推理或比较取舍"
    if intent == "review":
        return ("sonnet",), "边界清楚的日常审查或补测"
    if intent == "batch":
        return ("deepseek",), "批量文本、字段提取或中文问答"
    return ("deepseek", "sonnet"), "需求清楚、边界明确的日常任务"


def match_tier(profile, step, preferred):
    if profile in preferred:
        return 0
    if profile == "general":
        return 1
    if step["role"] in MEDIA_ROLES:
        return 2
    if profile in ("opus", "fable") and preferred[0] in ("opus", "fable"):
        return 1
    return 2


def profile_matches(profile, role):
    if profile == "general":
        return True
    if role in MEDIA_ROLES:
        return MEDIA_PROFILES.get(profile) == role
    return profile not in MEDIA_PROFILES


@dataclass(frozen=True)
class Choice:
    model: str
    estimate: Decimal | None
    reason: str
    verification: str
    guide: str


def choose(catalog, step, messages, output_limit, require_quote=False, *, manual_selection=False,
           remaining_budget=None, preferred_route=None):
    preferred, scene = preferred_route or preference(step)
    role = step["role"]
    verification = step.get("verification") or verification_for(
        role, step.get("intent", "routine"), step.get("scope", "narrow"))
    # 输入按 UTF-8 字节和模板余量预留。模型特定的执行指引也计入真实发送内容。
    base_bytes = 64 + sum(len(m["content"].encode("utf-8")) for m in messages)
    candidates = []
    for name, entry in catalog.items():
        profile = entry[3] if len(entry) > 3 else "general"
        if role not in entry[0] or not profile_matches(profile, role):
            continue
        guide = execution_guide(profile, step)
        extra = "\n" + guide + "\n" + verification
        estimate = None
        if entry[1] is not None and entry[2] is not None:
            if role == "image" and len(entry) > 4:
                estimate = entry[4]
            elif role not in MEDIA_ROLES:
                size = base_bytes + len(extra.encode("utf-8"))
                estimate = (size * entry[1] + output_limit * entry[2]) / 1_000_000
        candidates.append((match_tier(profile, step, preferred), name, estimate, guide))
    if not candidates:
        label = {"text": "文本", "code": "代码", "analysis": "分析", "image": "图片", "video": "视频"}[role]
        if manual_selection:
            raise ValueError(f"所选中转模型均不支持本步的{label}能力，请调整选择。")
        raise ValueError(f"当前中转目录没有支持本步{label}任务的模型，请在「中转站与模型」核对模型和能力标签。")
    budget_note = ""
    if remaining_budget is not None:
        priced = [row for row in candidates if row[2] is not None]
        affordable = [row for row in priced if row[2] <= remaining_budget]
        if affordable and min(row[0] for row in affordable) > min(row[0] for row in candidates):
            budget_note = "首选档缺少可用报价或超过剩余预算，已改选同能力的可负担模型。"
        candidates = affordable or priced or candidates
    best_tier = min(row[0] for row in candidates)
    suitable = [row for row in candidates if row[0] == best_tier]
    quoted = [row for row in suitable if row[2] is not None]
    if require_quote and not quoted:
        names = "、".join(row[1] for row in suitable)
        if role == "image":
            raise ValueError(f"请先为图片模型填写输入和输出单价以及单张预留金额：{names}")
        raise ValueError(f"请先为匹配本步骤的模型填写输入和输出单价：{names}")
    if quoted:
        _, name, estimate, guide = min(quoted, key=lambda row: row[2])
        if role == "image":
            pricing = "按同档候选的单张预留金额选择"
        else:
            pricing = "按同档已报价候选的预估费用选择" if len(suitable) > 1 else "按已填单价预估费用"
    else:
        _, name, estimate, guide = suitable[0]
        pricing = {"image": "生成前需填写输入和输出单价以及单张预留金额",
                   "video": "视频费用待按中转站专用报价确认"}.get(role, "同档候选报价未填，按目录顺序推荐")
    fit = "优先匹配该用途" if best_tier == 0 else "从其余具备该能力的模型中匹配"
    selection = "在手动选择的模型范围内分配。" if manual_selection else ""
    return Choice(name, estimate, f"{selection}{budget_note}{scene}，{fit}。{pricing}。", verification, guide)
