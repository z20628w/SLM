"""把本地目录转换为顺序写作任务，并从各章正文组装 Markdown。"""
import json
import re

from document_plan import plan_document


def plan_task(local, request):
    document = plan_document(local, request)
    if document is None:
        return local.plan(request), None
    steps = [
        dict(role="text", intent="longform", complexity="complex", scope="narrow",
             task=f"撰写第 {number} 章《{chapter}》的正文", chapter=chapter,
             verification="核对本章与目录、用户要求及全篇设定是否一致。",
             deps=[number - 1] if number > 1 else [])
        for number, chapter in enumerate(document["chapters"], 1)
    ]
    return steps, document


def chapter_messages(request, document, number, upstream):
    chapter = document["chapters"][number - 1]
    parts = [f"原始需求：{request}", f"文档标题：{document['title']}",
             f"完整目录：{json.dumps(document['chapters'], ensure_ascii=False)}"]
    if document.get("brief"):
        parts.append("全篇共用设定：" + document["brief"])
    if upstream:
        parts.append("前章结尾（仅供衔接）：" + upstream[number - 1][-600:])
    parts.append(f"现在只写第 {number} 章《{chapter}》的正文，可用段落、条目或三级小标题。"
                 "章节标题由程序添加。遵循用户指定的篇幅；如果没有指定，本章约 300～500 个汉字，"
                 "选 2～4 个具体要点讲透，写完本章即结束。勿复述目录、其他章或重复列举同类项目。")
    return [{"role": "system", "content": "你是文档作者，按用户给定语言与规格逐章写作。"
             "全篇使用同一设定。未给定的项目事实应标明假设或待定。"},
            {"role": "user", "content": "\n\n".join(parts)}]


def chapter_body(answer, document, number):
    """去掉模型重复输出的章名，保证每个章节在合并稿中只占一个二级标题。"""
    chapter = document["chapters"][number - 1]
    lines = answer.strip().splitlines()
    if lines:
        heading = re.sub(r"^#{1,6}\s+", "", lines[0]).strip().strip("*")
        heading = re.sub(r"^(?:第\s*[\d一二三四五六七八九十百]+\s*章|\d+[.、])\s*[：:]?\s*", "", heading)
        if heading in {chapter, document["title"]}:
            lines.pop(0)
    fence = None
    for index, line in enumerate(lines):
        marker = re.match(r"^\s*(`{3,}|~{3,})", line)
        if marker:
            if fence is None:
                fence = marker[1]
            elif marker[1].startswith(fence) and not line.strip()[len(marker[1]):].strip():
                fence = None
        elif not fence:
            lines[index] = re.sub(r"^#{1,2}\s+", "### ", line)
    text = "\n".join(lines).strip()
    if not text:
        raise ValueError(f"第 {number} 章仅返回了标题，缺少正文")
    return text


def merge_document(document, results):
    sections = [f"# {document['title']}"]
    for number, chapter in enumerate(document["chapters"], 1):
        sections.append(f"## {chapter}\n\n{results[number]}")
    return "\n\n".join(sections) + "\n"
