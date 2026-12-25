"""复用工作区的 CUDA 推理环境，规划与本地执行共用一份权重。"""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))


LOCAL_STEP_OUTPUT_LIMIT = 4096


class LocalOutputLimit(ValueError):
    """保存已经生成的正文，供执行器展示未完成的步骤。"""
    def __init__(self, partial_text, limit):
        self.partial_text = partial_text
        self.limit = limit
        super().__init__(f"本地模型已生成 {limit} 个 token，达到本次输出上限。")


ROLES = {
    "text": "你是文本编辑，负责提取、翻译与改写。直接交付要求的文本。",
    "code": "你是编程助手，根据要求给出简洁可用的代码。若交付的是网页且用户未指定工程或框架，"
            "交付一个可直接打开的完整 HTML 文件，内嵌 CSS 和所需的 JavaScript，用一个 html 代码块包住全文。",
    "analysis": "你是分析员，核对材料和上游成果，给出有依据的判断。",
    "image": "本步交付一幅图像。",
    "video": "本步交付一段视频。",
}

INTENTS = {
    "routine", "design", "diagnosis", "review", "longform", "batch",
    "concept_image", "marketing_image", "video",
}

PROMPT = """你是任务规划器，只输出 JSON 数组，每项包含 id、role、task、deps。
role 只能是 text（提取、翻译、写作）、code（编程）、analysis（推理、比较、综合判断）。
task 用中文描述具体交付物。执行者也能看到完整用户原文，无需复制材料。
id 是唯一的字母（如 A、B、C），deps 是直接依赖的前序任务 id 数组，独立任务填 []。
每个用户明确要求的交付物只占一项，准备或中间思考并入该项。简单需求只生成一项，最多四项。
仅当必须读取其他步骤的输出时才填依赖；能凭原始材料单独完成的任务 deps 填 []。最后的综合步骤读取所需成果。
示例：用户只要求翻译。
[{"id":"A","role":"text","task":"翻译原文","deps":[]}]
示例：分别估算工时和写验收脚本，然后根据两项结果给出意见。
[{"id":"A","role":"analysis","task":"估算工时","deps":[]},{"id":"B","role":"code","task":"写验收脚本","deps":[]},{"id":"C","role":"analysis","task":"结合工时与脚本给出意见","deps":["A","B"]}]"""

# 每类用一个模型可输出的字母表示。限制下一 token 的候选，避免原本正确的计划因标签格式错误而中止。
PROFILE_OPTIONS = {
    "A": ("边界清楚的日常任务、简单问答、普通开发", "routine", "routine", "narrow"),
    "B": ("其他需要深入推理的复杂任务", "routine", "complex", "narrow"),
    "C": ("影响多个模块、流程或调用方的改动", "routine", "complex", "broad"),
    "D": ("需求尚未定型、比较多种方案或复杂设计", "design", "complex", "narrow"),
    "E": ("难定位、影响局部的故障", "diagnosis", "complex", "narrow"),
    "F": ("难定位且涉及多个模块、流程或调用方的故障", "diagnosis", "complex", "broad"),
    "G": ("日常代码审查", "review", "routine", "narrow"),
    "H": ("深入技术评审，影响局部", "review", "complex", "narrow"),
    "I": ("跨模块改动或大范围影响的技术评审", "review", "complex", "broad"),
    "J": ("长文构思、长文写作", "longform", "complex", "narrow"),
    "K": ("批量文本处理、批量字段提取", "batch", "routine", "narrow"),
    "L": ("交付概念图、广告构图或视觉草稿", "concept_image", "routine", "narrow"),
    "M": ("交付商品视觉、营销配图或创意备选图", "marketing_image", "routine", "narrow"),
    "N": ("交付视频或样片", "video", "routine", "narrow"),
}


def verification_for(role, intent, scope):
    if role == "image":
        return "先验收单张图的主体、构图与尺寸，再决定是否生成备选。"
    if role == "video":
        return "先验收单镜头样片的动作、运镜和时长，再决定是否扩展。"
    if scope == "broad" and (role == "code" or intent in {"review", "diagnosis"}):
        return "列出受影响模块，建议先做相关单测，再做关键流程冒烟和受影响范围的回归；扩大到全量回归前说明原因。"
    if role == "code" or intent in {"review", "diagnosis"}:
        return "限定在指定模块，建议先核查复现条件或相关单测；需要扩大回归范围时先说明理由。"
    if intent == "design":
        return "先核对需求、约束和各方案的取舍，再决定是否进入实施。"
    if intent == "batch":
        return "先抽查少量样本的字段与格式，再批量处理。"
    return "按本步骤的交付要求核对原始材料与输出。"


def validate(plan):
    if not isinstance(plan, list) or not 1 <= len(plan) <= 4:
        raise ValueError("计划必须包含 1 到 4 项")
    indices = {}
    normalized = []
    for number, step in enumerate(plan, 1):
        # 单步骤没有可能的上游，省略空依赖可无歧义地补齐。
        if len(plan) == 1 and isinstance(step, dict):
            step = {"deps": [], **step}
        if not isinstance(step, dict) or not {"id", "role", "task", "deps"} <= step.keys():
            raise ValueError(f"步骤 {number} 的字段不正确")
        key = step["id"]
        if not isinstance(key, str) or not key.strip() or key in indices:
            raise ValueError(f"步骤 {number} 的 id 为空或重复")
        if not isinstance(step["role"], str) or step["role"] not in ROLES:
            raise ValueError(f"步骤 {number} 的角色无效")
        if not isinstance(step["task"], str) or not 1 <= len(step["task"].strip()) <= 500:
            raise ValueError(f"步骤 {number} 的任务文本无效")
        deps = step["deps"]
        if (not isinstance(deps, list)
                or any(not isinstance(d, str) or d not in indices for d in deps)
                or len(set(deps)) != len(deps)):
            raise ValueError(f"步骤 {number} 的依赖无效")
        normalized.append(dict(role=step["role"], task=step["task"], deps=[indices[d] for d in deps]))
        indices[key] = number
    return normalized


def add_profiles(plan, profiles, request):
    if len(plan) == 1 and isinstance(profiles, list) and all(isinstance(p, str) for p in profiles):
        profiles = [profiles]
    if not isinstance(profiles, list) or len(profiles) != len(plan):
        raise ValueError("画像数量必须与步骤数相同")
    steps = []
    for step, profile in zip(plan, profiles):
        if not isinstance(profile, list) or len(profile) != 3:
            raise ValueError("每个画像应为三个标签的数组")
        intent, complexity, scope = profile
        if (not isinstance(intent, str) or intent not in INTENTS or complexity not in ("routine", "complex")
                or scope not in ("narrow", "broad")):
            raise ValueError("画像标签无效")
        role = step["role"]
        if intent in {"concept_image", "marketing_image"}:
            role = "image"
        elif intent == "video":
            role = "video"
        elif role in {"video", "image"}:
            role = "text"
        # 保留用户显式给出的影响面，混合任务不能把一项的风险扩散到其他项。
        subject = request if len(plan) == 1 else step["task"]
        technical = role == "code" or intent in {"review", "diagnosis"}
        if technical:
            scope = change_scope(subject, scope)
        else:
            scope = "narrow"
        if intent in {"design", "diagnosis"} or (scope == "broad" and intent == "review"):
            complexity = "complex"
        task = request.strip() if len(plan) == 1 and len(request.strip()) <= 500 else step["task"]
        steps.append(dict(step, task=task, role=role, intent=intent, complexity=complexity, scope=scope,
                          verification=verification_for(role, intent, scope)))
    return steps


def change_scope(subject, inferred):
    # 只用明确的影响声明校正分类，条件语句和否定语境不作为扩大验证的证据。
    reach = r"跨模块|[两二三四五多2-9]+个模块|多模块|影响多个(?:调用方|流程|服务)|影响面大"
    limited = False
    for clause in re.split(r"[，。；,;\n]", subject):
        if re.search(r"如果|假如|若|仅当", clause):
            continue
        for match in re.finditer(reach, clause):
            if not re.search(r"不|无需|避免|禁止", clause[max(0, match.start()-8):match.start()]):
                return "broad"
            limited = True
        limited |= bool(re.search(r"(?:只|仅)(?:修改|改|涉及|影响)(?:指定|该|本|单个|当前)", clause))
    return "narrow" if limited else inferred


DRAW_COMMAND = re.compile(r"^(?:(?:(?:请你?|麻烦你?|帮我|给我|为我|替我|能不能|可不可以|能否|我想让你|你能|直接|先)\s*)+"
                          r"(?:画(?!重点|押)|绘制|手绘|素描)|(?:画|绘制|手绘|素描)(?=一|两|几|[1-9]|出|个|幅|张|只))")
TEXT_OR_CODE = re.compile(r"提示[词语]|教程|代码|接口|脚本|函数|程序|算法|说明文档|步骤|文案|如何|怎样|怎么|多少钱|费用|多久|为什么|能力|功能|什么意思"
                          r"|ASCII|SVG|Mermaid|HTML|Python|JavaScript|API|CSS|字符画|用文字|用字符", re.I)
NO_IMAGE = re.compile(r"(?:不要|不用|无需|先别|先不|不必|禁止)(?:实际|直接|真的)?(?:出图|生图|画图|生成图[像片])"
                      r"|(?:只|仅)(?:要|写|需|提供|给我?|输出)(?:一[份个段条])?(?:绘画|生图|画图)?提示[词语]")
NEXT_ACTION = r"(?:并且|并|同时|然后|再|还要|以及|另外)(?=(?:帮|为|给|做|写|画|绘制|生成|制作|创建|开发|实现|编写|提供|输出|设计|把|将|用))"


def requested_roles(request):
    """提取用户明确索取的交付类型，用来校验规划结果。引文和条件动作不参与。"""
    instruction = request.split("\n（本轮引用的会话内容：", 1)[0]
    instruction = re.sub(r'`{3}[\s\S]*?`{3}|“[^”]*”|「[^」]*」|"[^"\n]*"', "材料", instruction)
    clauses = re.split(r"[，,。；;\n]|" + NEXT_ACTION, instruction)
    roles = set()
    for clause in clauses:
        if re.search(r"确认后|选定后|先别|先不|暂不|如果|若需|不要|不必|不用|如何|怎样|怎么|为什么|多少钱|多久|举例|解释|什么意思|是什么|需要什么|会不会|能不能教", clause):
            continue
        clause = clause.strip()
        if not re.search(r"写|做|制作|创建|生成|开发|实现|搭建|绘制|画|素描|设计|翻译", clause):
            continue
        if re.search(r"(?:提示词|教程|说明文档|设计方案|文案|欢迎语|宣传语|邀请函|邮件|口号|标语|分镜脚本|视频脚本)\s*[。？！!？]?$", clause):
            # 指向成品的修饰语，例如“网站的文案”和“生图提示词”，仍然交付文本。
            roles.add("text")
        elif re.search(r"(?:写|做|制作|创建|生成|开发|实现|搭建|设计).{0,70}(?:网页|页面|网站|首页|落地页|HTML\s*文件)", clause, re.I):
            roles.add("code")
        elif not TEXT_OR_CODE.search(clause) and (DRAW_COMMAND.match(clause) or
                re.search(r"(?:制作|创建|生成)(?:一张|一幅|个|一套)?.{0,60}(?:海报|配图|插图|图片|插画|肖像|照片)", clause)):
            roles.add("image")
    if NO_IMAGE.search(instruction):
        roles.discard("image")
    return roles


def paired_image_plan(request, expected):
    """两项交付及边界都由用户明示时，可直接保留原话，模型判断后项是否需要前项。"""
    if len(expected) != 2 or "image" not in expected or re.search(r"如果|确认后|选定后|暂不|[“「`\n]", request):
        return None
    clauses = [part.strip(" ，,。；;") for part in re.split(NEXT_ACTION, request)]
    if len(clauses) != 2 or any(not 0 < len(part) <= 500 or re.search(r"[，,；;。]", part) for part in clauses):
        return None
    roles = [requested_roles(part) for part in clauses]
    if any(len(items) != 1 for items in roles) or roles[0] | roles[1] != expected:
        return None
    return [dict(task=part, role=next(iter(items)), deps=[]) for part, items in zip(clauses, roles)]


def single_image_request(request):
    """识别直接索取一张成图的指令，其他交付仍交给规划器拆解。"""
    instruction = request.split("\n（本轮引用的会话内容：", 1)[0].strip()
    other_deliverable = r"提示[词语]|教程|脚本|代码|接口|文案|标题|方案|步骤|视频|翻译|解释|如何|怎么|多少钱|费用|收费|多久|需要什么|为什么"
    conditional_or_mixed = r"不要生成|不用生成|先别|先不|不要画|先写|再写|再给|并写|同时|然后|分别|另外|并(?:附|给出|提供)|附(?:上|一段)"
    if (re.search(other_deliverable + "|" + conditional_or_mixed, instruction) or NO_IMAGE.search(instruction) or TEXT_OR_CODE.search(instruction)
            or requested_roles(instruction) - {"image"}):
        return False
    lead = r"^(?:请|麻烦|帮我|给我|能不能|能否|可以|想请你|我想让你|你能|你可以|直接|先|\s)*"
    drawing = r"(?:画|绘制|绘画|生成|制作)(?:出)?(?:一|1)张.{0,80}?(?:图|画|海报|照片|肖像)|画(?:一|1)张"
    transform = (r"(?:找(?:一|1)张|把|将).{1,100}?(?:图[片像]?|照片|角色|人物).{0,20}?"
                 r"(?:真人化|改成真人|变成真人|画成真人|转成写实)")
    return bool(DRAW_COMMAND.match(instruction) or re.match(lead + "(?:" + drawing + "|" + transform + ")", instruction, re.S))


def explicit_profile(step, subject):
    """明确的用途优先使用用户原意。混合任务传入本步交付物。"""
    # 引文、代码块和待翻译的例句是材料，不应提供任务复杂度证据。
    short_input = len(subject) <= 350
    subject = re.sub(r'```[\s\S]*?```|`[^`]*`|“[^”]*”|‘[^’]*’|「[^」]*」|"[^"\n]*"', "材料", subject)
    action = step.get("task", "")
    instruction = re.split(r"[：:]", subject, maxsplit=1)[0]
    conversion = re.search(r"翻译|翻成|译成|译为|转述|摘录|提取", action + instruction)
    nuanced = re.search(r"长篇|长文|长诗|文学|双关|歧义|术语|专业|复杂|信达雅|多种译法|比较译", instruction)
    if step["role"] == "text" and conversion:
        if not nuanced and (short_input or "批量" in instruction):
            return ["batch" if "批量" in instruction else "routine", "routine", "narrow"]
        return None
    if step["role"] in {"analysis", "code", "text"}:
        if re.search(r"(比较|对比|权衡|取舍)", subject) and re.search(r"方案|选型", subject):
            return ["design", "complex", "narrow"]
        if re.search(r"难以复现|难以稳定复现|难定位|未定位|原因不明", subject) and re.search(r"排查|故障|根因|复现|假设", subject):
            return ["diagnosis", "complex", change_scope(subject, "narrow")]
        if re.search(r"只写|仅写|撰写", subject) and re.search(r"(视频|分镜)脚本|短视频文案", subject):
            return ["routine", "routine", "narrow"]
        if (re.search(r"(只|仅)(改|修改|调整)", instruction)
                and re.search(r"格式|文案|样式|相关单测|模块.*单测", subject)
                and change_scope(subject, "narrow") == "narrow"):
            return ["routine", "routine", "narrow"]
    return None


class LocalModel:
    def __init__(self, key):
        from s3_chat import MODELS, load
        if not Path(MODELS[key]).is_dir():
            raise ValueError(f"找不到 {key} 的本地权重，请检查 scripts/slm_models.py")
        self.tokenizer, self.model = load(key, four_bit=key != "0.8b")

    def chat(self, messages, limit, choices=None, *, repetition_penalty=None, on_text=None):
        import torch
        ids = self.tokenizer.apply_chat_template(
            messages, add_generation_prompt=True, enable_thinking=False, return_tensors="pt"
        )
        ids = (ids["input_ids"] if hasattr(ids, "keys") else ids).to(self.model.device)
        options = {}
        if on_text is not None:
            from transformers import TextStreamer

            class ReplyStreamer(TextStreamer):
                def on_finalized_text(self, text, stream_end=False):
                    if text:
                        on_text(text)

            options["streamer"] = ReplyStreamer(self.tokenizer, skip_prompt=True, skip_special_tokens=True)
        if repetition_penalty is not None:
            options["repetition_penalty"] = repetition_penalty
        if choices is not None:
            tokens = [self.tokenizer.encode(letter, add_special_tokens=False) for letter in choices]
            if any(len(token) != 1 for token in tokens):
                raise ValueError("当前分词器不支持单字母分类标签")
            allowed = [token[0] for token in tokens]
            options["prefix_allowed_tokens_fn"] = lambda batch, sequence: allowed
        with torch.inference_mode():
            out = self.model.generate(input_ids=ids, attention_mask=torch.ones_like(ids),
                                      max_new_tokens=limit, do_sample=False, **options)
        return self._decode_reply(out[0, ids.shape[1]:], limit, choices is not None)

    def _decode_reply(self, new_ids, limit, single_choice):
        answer = self.tokenizer.decode(new_ids, skip_special_tokens=True).strip()
        if not single_choice and len(new_ids) == limit:
            eos = self.model.generation_config.eos_token_id
            if eos is None:
                eos = self.tokenizer.eos_token_id
            stop_ids = eos if isinstance(eos, (tuple, list)) else (eos,)
            if int(new_ids[-1]) not in stop_ids:
                raise LocalOutputLimit(answer, limit)
        if not answer:
            raise ValueError("本地模型返回空内容")
        return answer

    def generate_step(self, messages, *, chapter=False):
        """步骤交付物单独使用长输出额度，模型正常结束时即返回。"""
        if chapter:
            return self.chat(messages, LOCAL_STEP_OUTPUT_LIMIT, repetition_penalty=1.08)
        return self.chat(messages, LOCAL_STEP_OUTPUT_LIMIT)

    def plan(self, request):
        if single_image_request(request):
            step = dict(role="image", task=request.strip(), deps=[])
            return add_profiles([step], [self.classify(step, request)], request)
        prompt = PROMPT
        expected = requested_roles(request)
        pair = paired_image_plan(request, expected)
        if pair:
            prior, current = pair
            references_result = re.search(r"使用|展示|根据|参考|依据|结合|嵌入|放入|用作|用上|配上|配图|上一步|上述|刚才|生成的|该|它|这[段张份个幅]", current["task"])
            if references_result and self.chat([{"role": "system", "content": "判断第二项交付是否必须使用第一项生成的具体成果。"
                           "只共享同一主题、可以各自完成选 N；引用刚生成的图片、文字或数据选 Y。"},
                          {"role": "user", "content": f"第一项：{prior['task']}\n第二项：{current['task']}"}], 1, choices="NY") == "Y":
                current["deps"] = [1]
            return self.profile_plan(pair, request)
        forbid_image = bool(NO_IMAGE.search(request.split("\n（本轮引用的会话内容：", 1)[0]))
        if re.search(r"网页|页面|网站|首页|落地页|html", request, re.I):
            prompt += "\n用户要求写一个可访问的网页时，将完整网页视为一个 code 交付；布局、样式、交互都在这一步实现。"
        role_names = "text/code/analysis"
        if "image" in expected or re.search(r"图|画|绘|视频|样片|运镜|镜头|海报|分镜|image|video", request, re.I):
            prompt = prompt.replace("analysis（推理、比较、综合判断）", "analysis（推理、比较、综合判断）、image（交付图片）、video（交付视频）")
            prompt += "\n写提示词、文案、分镜脚本属于文本。单个纯媒体交付只规划一步，多种独立交付仍分别规划。"
            role_names += "/image/video"
        if re.search(r"如果|若需|先别|先不|等我|确认后|选定后|再决定", request):
            prompt += "\n只安排当前已要求的交付；用户尚未确认的后续实施、全量回归等条件动作仅保留在原文约束中。"
        if expected:
            prompt += "\n每个成品独占一步，将素材提取、构思、编码等准备工作并入对应成品。"
            prompt += "\n已识别到这些成品的 role：" + "、".join(sorted(expected)) + "。不要遗漏其他明确要求的成品。"
        if "image" in expected and len(expected) > 1:
            prompt += ('\n格式示例：要求一张新图和展示该图的网页时，输出'
                       '[{"id":"A","role":"image","task":"生成所需图片","deps":[]},'
                       '{"id":"B","role":"code","task":"制作网页并使用生成的图片","deps":["A"]}]。'
                       '独立的文字和图片都不依赖对方时，分别使用 text、image，两个 deps 都是 []。')
        if forbid_image:
            prompt += "\n用户明确限制本轮不出图，请保留实际要求的文字或代码交付。"

        def validate_outputs(raw):
            plan = validate(raw)
            if forbid_image and any(step["role"] == "image" for step in plan):
                raise ValueError("用户限制本轮不出图，不能派发图片步骤")
            missing = expected.difference(step["role"] for step in plan)
            if missing:
                raise ValueError("遗漏了用户要求的交付类型：" + "、".join(sorted(missing)))
            return plan

        messages = [{"role": "system", "content": prompt},
                    {"role": "user", "content": f"待拆解需求：\n{request}\n\n请生成计划数组。"
                     f"每项都写 id、role、task、deps。role 从 {role_names} 中选。"}]
        plan = self._json_reply(messages, 480, validate_outputs,
                                "每项必须包含 id、role、task、deps，独立步骤也要写 deps: []。翻译归入 text。")
        return self.profile_plan(plan, request)

    def profile_plan(self, plan, request):
        profiles = [explicit_profile(step, request if len(plan) == 1 else step["task"]) for step in plan]
        for i, step in enumerate(plan):
            if profiles[i] is None:
                profiles[i] = self.classify(step, request)
        return add_profiles(plan, profiles, request)

    def classify(self, step, request):
        # 媒体成品、文字和代码已在拆解阶段分开。画像只允许从该类交付物适用的选项中选。
        if step["role"] == "video":
            return list(PROFILE_OPTIONS["N"][1:])
        keys = "LM" if step["role"] == "image" else "ABCDEFGHIJK"
        menu = "\n".join(f"{key} {PROFILE_OPTIONS[key][0]}" for key in keys)
        messages = [{"role": "system", "content": "判断本步骤最适合的场景，只答一个选项字母。\n" + menu},
                    {"role": "user", "content": f"原需求：{request}\n当前交付：{step['task']}\n选项："}]
        choice = self.chat(messages, 1, choices=keys)
        return list(PROFILE_OPTIONS[choice][1:])

    def _json_reply(self, messages, limit, parse, reminder, *, response_type="数组"):
        for attempt in range(2):
            answer = None
            try:
                answer = self.chat(messages, limit)
                if answer.startswith("```") and answer.endswith("```"):
                    answer = answer.partition("\n")[2][:-3]
                value, end = json.JSONDecoder().raw_decode(answer.strip())
                if answer.strip()[end:].strip() not in ("", "}", "]"):
                    raise ValueError("JSON 数组后有额外内容")
                return parse(value)
            except ValueError as exc:
                if attempt:
                    raise ValueError(f"本地计划校验两次失败，已停止执行：{exc}") from exc
                if response_type == "对象":
                    # 上下文解析中，用户的最后一条消息必须一直是实际追问。
                    messages = [{**messages[0], "content": messages[0]["content"] + "\n" + reminder
                                 + "检查 JSON 的括号和引号完整，只返回有效的 JSON 对象。"}, *messages[1:]]
                    continue
                if answer:
                    messages.append({"role": "assistant", "content": answer})
                messages.append({"role": "user", "content": f"请修正计划：{exc}。{reminder}只输出修正后的 JSON {response_type}。"})
