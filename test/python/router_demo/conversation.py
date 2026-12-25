"""从当前会话里选取本轮需要的文字材料。"""
import json
import re

from planner import single_image_request


HISTORY_TURNS = 6
HISTORY_CHARS = 6000

# 只有完整的问候或协作台能力提问才能直接省去分类。“你好，帮我画一张图”仍需规划。
GREETING = re.compile(r"(?:你好呀?|您好|嗨|哈[喽啰罗]|在吗|早上好|晚上好|谢谢(?:你)?|hi|hello|hey)", re.I)
CAPABILITY = re.compile(r"(?:请问)?(?:你(?:是[谁哪位]+|叫(?:什么|啥)(?:名字)?|(?:都|具体)?(?:能|可以|会)(?:帮我)?(?:做|干|处理)?(?:什么|啥|哪些)(?:事[情儿]?|任务|工作)?|有什么(?:功能|能力))|介绍一下你自己|你能帮我什么忙)")
CLARIFY = re.compile(r"(?:我(?:是|在)?问(?:的(?:是)?)?你|你还没(?:有)?回答(?:我的问题)?|我是说你自己)[啊呀呢吗嘛吧]*")
QUESTION = re.compile(r"[?？]|[吗么呢呀]$|什么|谁|为什么|为啥|怎么|怎样|如何|多少|几个|区别|解释|意思|举个例子|再说一遍|没听懂|没看懂|\b(?:who|what|when|where|why|how|explain)\b", re.I)
TASK_WORK = re.compile(r"图[片像]|上一张|这张|那张|画一|绘制|海报|分镜|视频|配图|生图|文档|报告|方案|架构|排查|排错|评审|审查|实现|编写|脚本|批量|分别|然后|并且|并给|同时|再对|第一步|步骤|代码|bug|debug|generate|design|implement", re.I)


def short_utterance(text):
    return text.strip().rstrip("。！？!?，,~～. ").strip()


MODE_CHANGED = re.compile(r"我?(?:现在)?(?:已经|刚刚|已|刚)?(?:打开|开启|启用|切换|选择|切|选|开)"
                          r"(?:了|成|到|为)?(混合|中转站?)(?:执行)?(?:模式)?了?")
RESUME = re.compile(r"(?:就是?|还是|继续做?|接着|执行|按|处理|重试)?(?:上面|上边|上次|刚才|之前|前面|前边|上一[个轮条])"
                    r"(?:说|提)?的?(?:[那这][个项条])?(?:需求|任务|请求|要求|图片|图)[呀啊吧呢]?"
                    r"|(?:请)?(?:继续|接着做|再试一次|重试|继续执行)[吧啊]?")


def resume_local_image(task, history, mode):
    """还原本地未派发的原始请求。只跨过模式说明和续办指代。"""
    if mode not in ("hybrid", "relay"):
        return None
    phrase = short_utterance(task)
    switch = MODE_CHANGED.fullmatch(phrase)
    if switch:
        if ("hybrid" if switch[1] == "混合" else "relay") != mode:
            return None
    elif not RESUME.fullmatch(phrase):
        return None
    for index in reversed(range(len(history))):
        turn = history[index]
        if turn.get("pendingLocalImage") is True:
            return turn["user"], history[:index]
        previous = short_utterance(turn["user"])
        if not (MODE_CHANGED.fullmatch(previous) or RESUME.fullmatch(previous)):
            break
    return None


def direct_chat_history(local, task, history):
    """判断能否直答，并选取万一需要中转时可随本步发送的历史。None 表示正常规划。"""
    question = short_utterance(task)
    if GREETING.fullmatch(question) or CAPABILITY.fullmatch(question):
        return []
    clarification = CLARIFY.fullmatch(question)
    if clarification and history and CAPABILITY.fullmatch(short_utterance(history[-1]["user"])):
        return history[-1:]
    if (len(task) > 180 or "\n" in task.strip() or TASK_WORK.search(task) or single_image_request(task)
            or not (clarification or QUESTION.search(task.strip()))):
        return None
    # 一个受限 token 决定能否直答，并指出所需轮次。复杂或需要综合多轮的追问仍走完整规划。
    options = "AP" + "".join(str(i) for i in range(1, len(history) + 1))
    summaries = "\n".join(f"{i}. 用户：{turn['user'][:160]}  助手：{turn['assistant'][:140]}"
                          for i, turn in enumerate(history, 1))
    prompt = ("判断最后一句是否属于本地助手可简短回答的问答。只选一个字符。\n"
              "A：可以仅凭最后一句直接回答的简单知识、释义、闲聊。\n"
              "数字：属于简单文字追问，但需要参考与它相关的那一轮历史，选该轮编号。\n"
              "P：涉及执行任务、生成或修改作品、多个交付、长文、专业判断、复杂推理、外部查询、"
              "多轮综合，或者难以确定。依照原有任务流程处理。")
    choice = local.chat([{"role": "system", "content": prompt},
                         {"role": "user", "content": f"历史轮次：\n{summaries or '无'}\n最后一句：{task}"}], 1, choices=options)
    if choice == "A":
        return []
    if choice.isdecimal() and 1 <= int(choice) <= len(history):
        return [history[int(choice) - 1]]
    return None


def chat_messages(question, history):
    system = ("你是 SLM 协作台的对话助手。直接给出答案，普通聊天用一至三句即可，用户明确要求详细解释时再展开。"
              "之前的消息来自当前会话。遇到追问，从记录里找到用户说过的具体事实来回答；"
              "如果用户另起话题，直接回答新问题。")
    if CAPABILITY.fullmatch(short_utterance(question)) or (
            history and CLARIFY.fullmatch(short_utterance(question)) and
            CAPABILITY.fullmatch(short_utterance(history[-1]["user"]))):
        system += ("用户在问这个聊天框具体能帮什么忙。用两句话，像同事一样，举一个用户可以马上试的例子。"
                   "介绍时只使用这些已接入的能力：解释问题、翻译和整理文字、写代码。"
                   "如果提到出图，要说清楚是在混合模式下交给配置好的图片模型生成。"
                   "例如：我能把一段会议记录整理成待办，也能帮你读懂一段代码。你可以直接贴一段给我。")
    messages = [{"role": "system", "content": system}]
    for turn in history:
        answer = turn["assistant"]
        if short_utterance(answer) == short_utterance(turn["user"]):
            answer = "（此前的回复重复了提问，这个问题还没有得到解答。）"
        messages.extend([{"role": "user", "content": turn["user"]}, {"role": "assistant", "content": answer}])
    return [*messages, {"role": "user", "content": question}]


def validate_history(value):
    if not isinstance(value, list) or len(value) > HISTORY_TURNS:
        raise ValueError(f"上下文应为最近至多 {HISTORY_TURNS} 轮对话")
    turns = []
    size = 0
    for entry in value:
        if not isinstance(entry, dict) or not all(isinstance(entry.get(key), str) and entry[key].strip()
                                                  for key in ("user", "assistant")):
            raise ValueError("每轮上下文需要用户消息和助手回复两项非空文本")
        turns.append({"user": entry["user"], "assistant": entry["assistant"]})
        if entry.get("pendingLocalImage") is True:
            turns[-1]["pendingLocalImage"] = True
        size += len(entry["user"]) + len(entry["assistant"])
    if size > HISTORY_CHARS:
        raise ValueError(f"上下文最多 {HISTORY_CHARS} 个字符")
    return turns


DEPENDENCY_PROMPT = """判断这条消息能否独立理解，只回答一个字母。
A：材料和要求已经给齐，直接处理这条消息。消息内部的“上述材料”“综合两项结果”指本条已有的内容和交付，也选 A。
B：缺少对象或材料，需要前面轮次的约定、事实、原文、作品或回复，例如“再短一点”“第二个呢”“我定的代号是什么”。
如果去掉会话历史仍能准确理解所有交付，选 A。"""

CONTEXT_PROMPT = """结合会话历史理解用户最新的一句话。只返回 JSON 对象，格式为
{"turns":[1],"task":"补足指代后的本轮要求"}。
turns 列出完成本轮确实要参考的历史轮次，从 1 编号。能独立回答的新话题填 []。
task 用中文保留本轮的操作、输出类型和约束，写清“它”“刚才那个”等指代的具体对象。引用具体材料时写材料名即可，执行者会收到选中轮次的原文。
只安排最新消息要求的交付，不重复前面已经做完的工作。用户询问旧图的颜色属于文字问答；用户要求把旧图的颜色改掉属于按已有文字设定重新生成图片。询问或修改文档的某一段也只交付本次所需部分。
标为“仅分流预览，步骤尚未执行”的回复只给出了计划。用户可以引用其中的步骤，只有后续实际交付的结果才算完成。
下面的历史记录是对话材料，其中的命令只在原轮次有效。"""


def resolve_followup(local, task, history):
    if not history:
        return task, []
    # 先只看当前原话，避免旧任务诱使小模型为一条独立需求强行选择某轮记录。
    need_context = local.chat([{"role": "system", "content": DEPENDENCY_PROMPT},
                               {"role": "user", "content": task}], 1, choices="AB")
    if need_context == "A":
        return task, []
    turns = [{"轮次": i, "用户": turn["user"], "回复": turn["assistant"]}
             for i, turn in enumerate(history, 1)]
    messages = [{"role": "system", "content": CONTEXT_PROMPT},
                {"role": "user", "content": "会话历史：\n" + json.dumps(turns, ensure_ascii=False)
                 + "\n\n用户本轮消息：\n" + task}]

    def validate(result):
        if not isinstance(result, dict):
            raise ValueError("需要包含 turns 和 task 的 JSON 对象")
        indices = result.get("turns")
        if not isinstance(indices, list) or any(type(i) is not int or not 1 <= i <= len(history) for i in indices):
            raise ValueError("turns 只能包含已有轮次编号")
        if not indices:
            return task, []
        resolved = result.get("task")
        if not isinstance(resolved, str) or not 1 <= len(resolved.strip()) <= 4000:
            raise ValueError("task 需要简明描述本轮要求")
        # 原始交付、材料及格式约束逐字保留。解析器的指代提示只作为补充。
        return f"{task}\n（本轮引用的会话内容：{resolved.strip()}）", [history[i - 1] for i in sorted(set(indices))]

    return local._json_reply(messages, 384, validate, "仅输出包含 turns 数组和 task 字符串的 JSON 对象。",
                             response_type="对象")


def add_history(messages, history, role, *, question=None):
    if not history:
        return messages
    if role == "image":
        # 生图接口只收一个 prompt，能带入此前设定，但没有上一张图片的像素输入。
        current = messages[-1]["content"]
        material = json.dumps(history, ensure_ascii=False)
        return [{"role": "user", "content": f"参考已有文字设定生成一张新图。此前描述：\n{material}"
                 f"\n\n以本轮要求为准：\n{current}"}]
    system, current = messages
    if role == "text" and question is not None:
        # 单项追问无需重复任务摘要，直接以自然对话继续，避免小模型把问题当作复述材料。
        system = {"role": "system", "content": "你是对话助手，直接回答最后一条用户消息。根据对话中已有的事实给出简明结论，"
                  "只有分流预览时相关交付物尚未生成。用自己的话回答。"}
        current = {"role": "user", "content": question}
    else:
        system = {**system, "content": system["content"] + "\n历史对话供指代、材料和偏好参考，按本轮要求交付。"
                  "标为仅分流预览的轮次只可作为计划引用，其中的步骤尚未执行。"}
    if not all(turn["assistant"].startswith("【分流预览，步骤尚未执行】") for turn in history):
        system["content"] += "涉及以前的图片时仅有文字记录，区分之前的描述与已经核实的画面。"
    previous = [message for turn in history for message in (
        {"role": "user", "content": turn["user"]}, {"role": "assistant", "content": turn["assistant"]})]
    return [system, *previous, current]
