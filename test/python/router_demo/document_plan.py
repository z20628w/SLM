"""为整份长文档生成一次本地目录，复用到各章正文。"""
import re

from planner import LOCAL_STEP_OUTPUT_LIMIT


NUMBER = r"[0-9零〇一二两三四五六七八九十百千]+"
DOCUMENT = re.compile(rf"文档|手册|指南|报告|说明书|策划书|白皮书|教程|长文|长篇|逐章|分章|按章|(?:分|共)\s*{NUMBER}\s*章")
WRITE = re.compile(r"写|设计|做|编制|起草|制定|生成|创建|创作|制作|拟定|出一份|给.{0,3}一份|整理(?:成|一份)|输出|按章")
OUTLINE = re.compile(r"目录|大纲|提纲|章节框架")
BODY = re.compile(r"(?:再|然后|并|且|逐章|分章|展开|补充|编写|撰写|包含|包括).{0,9}(?:正文|全文|章节内容)|(?:按章|逐章)(?:撰写|写|展开)|每章.{0,6}(?:正文|展开)")


def number(text):
    if text.isdecimal():
        return int(text)
    digits = dict(zip("零〇一二两三四五六七八九", (0, 0, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9)))
    units = {"十": 10, "百": 100, "千": 1000}
    total = current = 0
    for char in text:
        if char in units:
            total += (current or 1) * units[char]
            current = 0
        else:
            current = digits.get(char, int(char) if char.isdecimal() else 0)
    return total + current


def chapter_bounds(request):
    """只把明确数量当作硬约束，例如‘分四章’，而‘第四章’指位置。"""
    request = re.sub(rf"第\s*{NUMBER}\s*章", "指定章", request)
    match = re.search(rf"({NUMBER})\s*[到至~～—–-]\s*({NUMBER})\s*(?:个)?章", request)
    if match:
        return number(match[1]), number(match[2])
    match = re.search(rf"(?<![第0-9零〇一二两三四五六七八九十百千])(至少|最少|最多|至多|不超过)?\s*({NUMBER})\s*(?:个)?章", request)
    if match:
        count = number(match[2])
        if match[1] in ("至少", "最少"):
            return count, None
        if match[1] in ("最多", "至多", "不超过"):
            return 1, count
        return count, count
    return 2, None


def wants_document(request):
    if not DOCUMENT.search(request) or not WRITE.search(request):
        return False
    outline_as_part = re.search(r"(?:包含|包括|附上|带有|附|含)(?:一个|一份)?(?:目录|大纲|提纲)", request)
    if OUTLINE.search(request) and ((not outline_as_part and not BODY.search(request))
                                   or re.search(r"(?:不写|不要|无需|不需要)正文", request)):
        return False
    if re.search(rf"(?:文档|手册|报告|指南)(?:中)?的?第\s*{NUMBER}\s*章", request):
        return False
    if re.search(r"只(?:要|写|需|改)|仅(?:要|写|需|改)|单独(?:写|改)", request):
        if re.search(rf"(?:第\s*{NUMBER}\s*章|序言|前言|摘要|结语|一段|某一章)", request):
            return False
    if re.search(r"一页(?:纸|版)?|简短|短稿|一段话|简版", request) and not re.search(r"每章|各章|每节", request):
        return False
    lengths = [value for qualifier, value in re.findall(rf"(至少|最少|不少于)?\s*({NUMBER})\s*(?:个)?字", request) if not qualifier]
    if lengths and not re.search(r"每章|各章|每节", request) and max(map(number, lengths)) <= 1000:
        return False
    if re.search(r"(?:总结|翻译|审查|评审|分析|解读|润色|提取).{0,8}(?:已有|现有|这份|以下|下列|附件|上述|给定).{0,12}(?:文档|报告|手册)", request):
        if not re.search(r"(?:另写|重新撰写|整理成|撰写一份|编写一份|生成一份)", request):
            return False
    if re.search(r"(?:以及|并|同时|另外|还要|再|另行|另).{0,5}(?:写|生成|开发|绘制|设计|实现|制作|给出|提供).{0,10}(?:函数|脚本|程序|海报|图片|视频|原型|邀请函)", request):
        return False
    low, high = chapter_bounds(request)
    return high != 1 and low != 0


OUTLINE_PROMPT = """你是文档主编，为用户要交付的一整份文档列目录。输出一个紧凑 JSON 对象：
{"title":"文档名","brief":"全篇统一的目标、受众、术语或示例设定","chapters":["章名一","章名二","章名三"]}
章节按阅读顺序排列，标题简短、互不重复，不写序号或 Markdown。先覆盖用户指定的章节、数量和约束。未给数量时，通常列三至五章。
brief 用一至两句中文固定整篇共同设定。用户未指定的事项标为待定，或清楚标为示例假设。这里只列目录，不写正文。
如果用户只要大纲、只写某一章、短稿、分析已有文档，或明确要求与正文并列的其他独立交付物，输出 JSON null。"""


def heading(value):
    if not isinstance(value, str) or not value or value.splitlines() != [value]:
        raise ValueError("目录标题需要单行文本")
    text = value.strip()
    text = re.sub(r"^#{1,6}\s+", "", text)
    text = re.sub(rf"^(?:第\s*{NUMBER}\s*章\s*[:：、.． -]*|{NUMBER}[、.．]\s*)", "", text)
    if not text.strip() or len(text) > 120:
        raise ValueError("目录标题需要 1 到 120 个字符")
    return text.strip()


def validate_outline(data, bounds):
    if data is None:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("chapters"), list):
        raise ValueError("目录必须有 title 和 chapters，chapters 为章名数组")
    title = heading(data.get("title"))
    chapters = [heading(name) for name in data["chapters"]]
    if len({name.casefold() for name in chapters}) != len(chapters):
        raise ValueError("目录章名重复")
    low, high = bounds
    if len(chapters) < low or (high is not None and len(chapters) > high):
        raise ValueError(f"请按需求列章，要求至少 {low} 章" + (f"，最多 {high} 章" if high is not None else ""))
    brief = data.get("brief", "")
    if not isinstance(brief, str):
        raise ValueError("全篇设定需要文本")
    return {"title": title, "brief": brief.strip(), "chapters": chapters}


def plan_document(local, request):
    """返回本地生成的目录；常规任务返回 None，继续原有规划。"""
    if not wants_document(request):
        return None
    bounds = chapter_bounds(request)
    messages = [{"role": "system", "content": OUTLINE_PROMPT},
                {"role": "user", "content": f"交付要求：\n{request}\n请输出目录 JSON。"}]
    limit = min(LOCAL_STEP_OUTPUT_LIMIT, max(512, 128 + 32 * (bounds[1] or bounds[0])))
    return local._json_reply(messages, limit, lambda data: validate_outline(data, bounds),
                             "title 和 brief 写字符串，chapters 写章名字符串数组。尊重用户指定章数。")
