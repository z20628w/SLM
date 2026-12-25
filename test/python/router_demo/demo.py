"""本地拆解、按能力和估价选模型，执行文本与图片生成任务。"""
import argparse
import base64
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from decimal import Decimal, InvalidOperation
import json
import os
import re
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request

from conversation import add_history, chat_messages, short_utterance, GREETING
from planner import LOCAL_STEP_OUTPUT_LIMIT, LocalModel, LocalOutputLimit, ROLES, verification_for
from document_draft import chapter_body, chapter_messages, merge_document, plan_task
from hybrid_policy import hybrid_route
from image_relay import GeneratedImage, MAX_RESPONSE_BYTES, image_from_response, image_usage, unsupported_image_output
from policy import EXAMPLE, choose, presets, profile_guides, profile_matches
from relay_error import parse_relay_error

SAMPLE_TICKETS = ["登录失败", "支付超时", "登录失败"]
TASK = (f"工单列表为 {json.dumps(SAMPLE_TICKETS, ensure_ascii=False)}。请分别用一句话写出出现最多的问题及次数、"
        "写一个接收字符串列表并返回频次字典的 Python 函数，最后结合两项结果给客服一句建议。")
RELAY_OUTPUT_LIMIT = 480
CHAPTER_RELAY_OUTPUT_LIMIT = 1536
TRUNCATION_RELAY_OUTPUT_LIMIT = 8192


def amount(value):
    result = Decimal(str(value))
    if not result.is_finite() or result < 0:
        raise ValueError("价格与预算必须是非负有限数")
    return result


def read_catalog(path, *, allow_empty=False):
    return parse_catalog(json.loads(path.read_text(encoding="utf-8-sig")), allow_empty=allow_empty)


def price(value):
    return None if value is None or value == "" else amount(value)


def parse_catalog(rows, *, allow_empty=False):
    if not isinstance(rows, list) or (not rows and not allow_empty):
        raise ValueError("模型价目表必须是非空数组")
    catalog = {}
    known = {row["id"]: row["profile"] for row in presets()}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("模型配置必须是对象")
        name, roles = row["id"], row["roles"]
        if not isinstance(name, str) or not name.strip() or name in catalog:
            raise ValueError("模型 ID 为空或重复")
        if (not isinstance(roles, list) or not roles
                or any(not isinstance(r, str) or r not in ROLES for r in roles)):
            raise ValueError(f"{name} 的能力标签无效")
        profile = row.get("profile", known.get(name, "general"))
        if not isinstance(profile, str) or profile not in profile_guides():
            raise ValueError(f"{name} 的模型用途无效")
        if any(not profile_matches(profile, role) for role in roles):
            raise ValueError(f"{name} 的能力与模型输出类型不符")
        reserve = price(row.get("image_reserve_cny")) if "image" in roles else None
        if reserve is not None and reserve <= 0:
            raise ValueError(f"{name} 的单张预留金额必须大于零")
        catalog[name] = (roles, price(row.get("input_per_million")), price(row.get("output_per_million")), profile, reserve)
    return catalog


def cost(entry, input_tokens, output_tokens):
    return (input_tokens * entry[1] + output_tokens * entry[2]) / 1_000_000


def relay_billing(entry, estimate, usage, previous_total):
    charge = estimate if usage is None else cost(entry, *usage)
    total = previous_total + charge
    return total, dict(usage=usage, charge=str(charge), estimated=usage is None, total=str(total))


def route(catalog, role, messages):
    choice = choose(catalog, {"role": role}, messages, RELAY_OUTPUT_LIMIT)
    return choice.estimate, choice.model


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def relay_settings():
    return validate_relay(os.environ.get("RELAY_BASE_URL", ""), os.environ.get("RELAY_API_KEY", ""))


def validate_relay(base, key):
    base, key = base.strip().rstrip("/"), key.strip()
    url = urlsplit(base)
    loopback = url.hostname in {"127.0.0.1", "localhost", "::1"}
    if (not url.hostname or url.username or url.password or url.query or url.fragment
            or not (url.scheme == "https" or (loopback and url.scheme == "http"))):
        raise ValueError("请设置 RELAY_BASE_URL 为中转站 HTTPS API 根地址，本机也可用 HTTP")
    if not key:
        raise ValueError("请设置 RELAY_API_KEY")
    return base + "/chat/completions", key


class RelayIncomplete(ValueError):
    """中转站已返回响应，可据用量计费，但输出不能交给下游。"""
    def __init__(self, message, answer, usage):
        super().__init__(message)
        self.answer = answer
        self.usage = usage


def relay_json(settings, body, *, image=False):
    url, key = settings
    model = body["model"]
    if image:
        url = url.removesuffix("/chat/completions") + "/images/generations"
    req = Request(url, data=json.dumps(body).encode(), headers={
        "Authorization": "Bearer " + key, "Content-Type": "application/json",
    })
    try:
        with build_opener(NoRedirect()).open(req, timeout=240 if image else 90) as response:
            if not image:
                return json.load(response)
            raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise RelayIncomplete("中转站返回的图片响应过大，按单张预留金额暂计费用", "", None)
            try:
                data = json.loads(raw)
            except (ValueError, UnicodeError) as exc:
                raise RelayIncomplete("中转站未返回可解析的图片响应，账单请以中转站为准", "", None) from exc
            if not isinstance(data, dict):
                raise RelayIncomplete("中转站返回的图片响应无效", "", None)
            return data
    except HTTPError as exc:
        with exc:
            raise parse_relay_error(exc, model, key) from None
    except (URLError, TimeoutError) as exc:
        raise ValueError(f"{model} 连接失败或超时，账单状态请以中转站为准") from exc


def relay(settings, model, messages, output_limit=RELAY_OUTPUT_LIMIT):
    data = relay_json(settings, {"model": model, "messages": messages, "max_tokens": output_limit, "stream": False})
    usage = data.get("usage") or {}
    counts = usage.get("prompt_tokens"), usage.get("completion_tokens")
    usage = counts if all(type(x) is int and x >= 0 for x in counts) else None
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise RelayIncomplete(f"{model} 返回的内容缺少可用的回复", "", usage)
    choice = choices[0]
    message = choice.get("message")
    answer = message.get("content") if isinstance(message, dict) else ""
    answer = answer.strip() if isinstance(answer, str) else ""
    if choice.get("finish_reason") not in ("stop", None):
        raise RelayIncomplete(f"{model} 未完整交付，结束原因为 {choice.get('finish_reason')}", answer, usage)
    if not answer:
        raise RelayIncomplete(f"{model} 返回空内容或不支持的回复格式", "", usage)
    return answer, usage


def send_step(settings, model, messages, output_limit, *, role):
    if role == "image":
        data = relay_json(settings, {"model": model, "prompt": messages[-1]["content"]}, image=True)
        usage = image_usage(data.get("usage"))
        try:
            return image_from_response(data), usage
        except ValueError as exc:
            raise RelayIncomplete(str(exc), "", usage) from exc
    if output_limit == RELAY_OUTPUT_LIMIT:
        return relay(settings, model, messages)
    return relay(settings, model, messages, output_limit=output_limit)


def step_output_limit(step, document):
    if document:
        return CHAPTER_RELAY_OUTPUT_LIMIT
    if step["role"] == "code" and re.search(r"网页|页面|网站|\bhtml\b", step["task"], re.I):
        return LOCAL_STEP_OUTPUT_LIMIT
    return RELAY_OUTPUT_LIMIT


def step_messages(request, document, number, step, upstream, *, single_step=False, history=()):
    if step.get("directReply") or (single_step and step["role"] == "text" and not document and not history):
        return chat_messages(request, history)
    if document:
        messages = chapter_messages(request, document, number, upstream)
    elif step["role"] == "image":
        prompt = request if single_step else f"原始需求：{request}\n本步只生成一张图片：{step['task']}"
        if upstream:
            prompt += "\n相关上游成果：" + json.dumps(upstream, ensure_ascii=False)
        messages = [{"role": "user", "content": prompt}]
    else:
        instruction = (f"完整需求与材料：\n{request}\n\n上游交付物：\n"
                       f"{json.dumps(upstream, ensure_ascii=False)}\n\n"
                       f"你当前只需交付：{step['task']}。遵循原文对本项的格式要求。")
        messages = [{"role": "system", "content": ROLES[step["role"]] + "核对原始材料，避免引入额外示例数据。"},
                    {"role": "user", "content": instruction}]
    return add_history(messages, history, step["role"], question=request if single_step and not document else None)


def prepare_relay(catalog, step, messages, output_limit, require_quote=False, *, manual_selection=False, remaining_budget=None):
    choice = choose(catalog, step, messages, output_limit, require_quote=require_quote,
                    manual_selection=manual_selection, remaining_budget=remaining_budget)
    if step["role"] != "image":
        messages[0]["content"] += "\n" + choice.guide + "\n" + choice.verification
    return choice


def generate_local(local, messages, document, *, direct=False, emit=None):
    if direct:
        question = short_utterance(messages[-1]["content"])
        def stream(text):
            emit("replyDelta", number=1, text=text)
        answer = local.chat(messages, LOCAL_STEP_OUTPUT_LIMIT, on_text=stream)
        # 纯问候可以用同一句问候回应；问答原样回显则重试一次。
        if short_utterance(answer) == question and not GREETING.fullmatch(question):
            emit("replyDeltaReset", number=1)
            reminder = "请直接给出这个问题的答案和一个具体例子，使用你自己的话回答。"
            corrected = [dict(messages[0], content=messages[0]["content"] + "\n" + reminder), *messages[1:]]
            answer = local.chat(corrected, LOCAL_STEP_OUTPUT_LIMIT, on_text=stream)
            if short_utterance(answer) == question:
                emit("replyDeltaReset", number=1)
                raise ValueError("本地模型重复了提问，未给出有效回答")
        return answer
    if document:
        return local.generate_step(messages, chapter=True)
    return local.generate_step(messages)


def publish_result(emit, number, answer, billing):
    if isinstance(answer, GeneratedImage):
        emit("result", number=number, answer="已生成 1 张图片。", image={"url": answer.url}, **billing)
        return "图片已生成。后续步骤仅收到生成状态；需要查看实际画面的验收请注明尚未完成。"
    emit("result", number=number, answer=answer, **billing)
    return answer


def execute(plan, request, catalog, local, mode, settings, budget, emit=lambda *args, **kwargs: None,
            *, document=None, model_size=None, history=(), manual_selection=False, fallback_history=None):
    for number, step in enumerate(plan, 1):
        if step["role"] == "image":
            reason = unsupported_image_output(step["task"]) or unsupported_image_output(request)
            if reason:
                message = reason + " 本次已在派发前停止，中转费用为零。"
                emit("failed", number=number, message=message, total="0")
                raise ValueError(message)
    if mode == "hybrid":
        execute_hybrid(plan, request, catalog, local, model_size, settings, budget, emit, document, history,
                       manual_selection=manual_selection, fallback_history=fallback_history)
        return
    pending = dict(enumerate(plan, 1))
    results = {}
    accounted = Decimal(0)

    def prepare(number, step, upstream, *, publish, require_quote):
        messages = step_messages(request, document, number, step, upstream, single_step=len(plan) == 1, history=history)
        if mode == "local" and step.get("directReply"):
            name = f"Qwen3.5-{model_size.upper()}"
            emit("route", number=number, model=name, estimate="0", executor="local", reason="普通对话由本地模型直接作答。",
                 verification="", promptGuide="")
            return number, name, messages, None
        if mode in ("preview", "local") and not any(step["role"] in entry[0] for entry in catalog.values()):
            role_name = {"text": "文本", "analysis": "分析", "code": "代码",
                         "image": "图像", "video": "视频"}[step["role"]]
            local_step = mode == "local" and step["role"] not in ("image", "video")
            reason = ("已选择本地执行，本步使用本地模型。" if local_step else
                      f"目录中缺少具备{role_name}能力的中转模型，需要中转时请先补入对应模型。")
            verification = step.get("verification") or verification_for(
                step["role"], step.get("intent", "routine"), step.get("scope", "narrow"))
            name = f"Qwen3.5-{model_size.upper()}" if local_step and model_size else ""
            emit("route", number=number, model=name, estimate=None, reason=reason, verification=verification,
                 promptGuide="", **({"executor": "local"} if local_step else {}))
            print(f"  步骤 {number}：{reason}")
            return number, name, messages, None
        choice = prepare_relay(catalog, step, messages, step_output_limit(step, document), require_quote, manual_selection=manual_selection)
        if publish:
            reason = choice.reason
            if mode == "preview" and step["deps"]:
                reason += "下游预估尚未包含上游回复。"
            estimate = str(choice.estimate) if choice.estimate is not None else None
            emit("route", number=number, model=choice.model, estimate=estimate,
                 reason=reason, verification=choice.verification, promptGuide=choice.guide)
            fee = f"预估 ¥{choice.estimate:.6f}" if estimate is not None else "费用待定"
            print(f"  步骤 {number} → {choice.model}，{fee}。{reason}")
        return number, choice.model, messages, choice.estimate

    unsupported = any(step["role"] == "video" or (mode == "local" and step["role"] == "image") for step in plan)
    if mode == "preview" or unsupported:
        for number, step in pending.items():
            prepare(number, step, {}, publish=True, require_quote=False)
        if unsupported and mode != "preview":
            reason = ("视频生成接口尚待接入" if any(step["role"] == "video" for step in plan)
                      else "本地模型只能处理文本，图片生成请选择混合执行或中转站执行")
            raise ValueError(f"{reason}。已展示模型推荐，所有步骤均未派发。")
        return
    if mode == "relay":
        # 在第一次可能收费的派发前检查整份计划能否计价。
        plan_estimate = Decimal(0)
        for number, step in pending.items():
            _, _, _, estimate = prepare(number, step, {}, publish=False, require_quote=True)
            plan_estimate += estimate
        if manual_selection and plan_estimate > budget:
            raise ValueError(f"所选中转模型执行整份计划预计 ¥{plan_estimate:.6f}，超过预算 ¥{budget}，尚未派发。")
    while pending:
        batch = []
        for number, step in pending.items():
            if not all(d in results for d in step["deps"]):
                continue
            upstream = {d: results[d] for d in step["deps"]}
            batch.append(prepare(number, step, upstream, publish=True, require_quote=mode == "relay"))
        if mode == "relay" and accounted + sum(item[3] for item in batch) > budget:
            raise ValueError(f"本批次超过预算 ¥{budget}，已停止派发。此前计入 ¥{accounted:.6f}")
        def record(item, reply):
            nonlocal accounted
            number, model, _, estimate = item
            answer, usage = reply
            billing = dict(usage=None, charge="0", estimated=False, total=str(accounted))
            if mode == "relay":
                accounted, billing = relay_billing(catalog[model], estimate, usage, accounted)
                print(f"  步骤 {number} 用量（输入/输出）：{usage or '未返回；按预留计入'}")
            if document:
                try:
                    answer = chapter_body(answer, document, number)
                except ValueError as exc:
                    emit("failed", number=number, message=str(exc), **billing)
                    raise
            results[number] = publish_result(emit, number, answer, billing)
            del pending[number]
            print(f"\n[步骤 {number} 交付物]\n{results[number]}\n")

        if mode == "relay":
            errors = []
            with ThreadPoolExecutor(max_workers=len(batch)) as pool:
                jobs = {}
                for item in batch:
                    emit("start", number=item[0])
                    jobs[pool.submit(send_step, settings, item[1], item[2], step_output_limit(pending[item[0]], document),
                                     role=pending[item[0]]["role"])] = item
                for job in as_completed(jobs):
                    item = jobs[job]
                    try:
                        reply = job.result()
                    except RelayIncomplete as exc:
                        accounted, billing = relay_billing(catalog[item[1]], item[3], exc.usage, accounted)
                        # 旧中转界面保留其失败展示，已返回的用量仍需入账。
                        emit("failed", number=item[0], message=str(exc), **billing)
                        errors.append(str(exc))
                    except Exception as exc:
                        errors.append(str(exc))
                        emit("failed", number=item[0], message=str(exc))
                    else:
                        record(item, reply)
            if errors:
                raise ValueError(f"本批调用未全部成功：{errors[0]}。失败请求可能收费，请核对中转站账单。")
        else:
            for item in batch:
                emit("start", number=item[0])
                try:
                    answer = generate_local(local, item[2], document, direct=pending[item[0]].get("directReply"), emit=emit)
                    reply = answer, None
                except LocalOutputLimit as exc:
                    emit("failed", number=item[0], message=str(exc),
                         partialAnswer=exc.partial_text, outputLimit=exc.limit)
                    print(f"\n[步骤 {item[0]} 未完成的草稿]\n{exc.partial_text}\n")
                    raise
                except Exception as exc:
                    emit("failed", number=item[0], message=str(exc))
                    raise
                record(item, reply)
    if document:
        content = merge_document(document, results)
        emit("documentResult", title=document["title"], content=content)
        print(content)
    if mode == "relay":
        print(f"按配置单价与用量合计 ¥{accounted:.6f}，最终结算以中转站账单为准。")
    else:
        print("所有步骤均由本地模型执行，中转站调用 0 次。")

def execute_hybrid(plan, request, catalog, local, model_size, settings, budget, emit, document, history=(), *,
                   manual_selection=False, fallback_history=None):
    pending = dict(enumerate(plan, 1))
    routes = {number: hybrid_route(step, model_size) for number, step in pending.items()}
    results = {}
    total = Decimal(0)
    truncated = set()

    while pending:
        ready = [number for number, step in pending.items() if all(dep in results for dep in step["deps"])]
        # 先做已就绪的免费步骤。转交或收费调用串行，以已结算金额和实际依赖文本检查预算。
        number = min(ready, key=lambda n: (routes[n][0] != "local", n))
        step = pending[number]
        executor, reason = routes[number]
        upstream = {dep: results[dep] for dep in step["deps"]}
        material = fallback_history if executor == "relay" and fallback_history is not None else history
        messages = step_messages(request, document, number, step, upstream, single_step=len(plan) == 1, history=material)
        verification = step.get("verification") or verification_for(
            step["role"], step.get("intent", "routine"), step.get("scope", "narrow"))
        billing = dict(usage=None, charge="0", estimated=False, total=str(total))
        if executor == "local":
            model = f"Qwen3.5-{model_size.upper()}"
            guide = "按本步要求直接交付结果。"
            if not step.get("directReply"):
                messages[0]["content"] += "\n" + guide + "\n" + verification
            emit("route", number=number, model=model, executor=executor, estimate="0",
                 reason=reason, verification=verification, promptGuide=guide)
            emit("start", number=number)
            try:
                answer = generate_local(local, messages, document, direct=step.get("directReply"), emit=emit)
                if document:
                    answer = chapter_body(answer, document, number)
            except (ValueError, RuntimeError, MemoryError) as exc:
                # 仅包围本地推理及正文校验。费用、网络错误与取消均不能触发再次派发。
                detail = str(exc) or "本地推理资源不足"
                if step.get("directReply"):
                    emit("replyDeltaReset", number=number)
                reason = f"本地模型未能完成本步，改由中转模型执行。{detail}"
                draft = {}
                if isinstance(exc, LocalOutputLimit):
                    truncated.add(number)
                    draft = {"partialAnswer": exc.partial_text, "outputLimit": exc.limit}
                    reason += f"将按 {TRUNCATION_RELAY_OUTPUT_LIMIT} 个输出 token 检查转交预算。"
                emit("fallback", number=number, message=reason, **draft)
                routes[number] = "relay", reason
                continue
            except Exception as exc:
                emit("failed", number=number, message=str(exc))
                raise
        else:
            # 本地能完成全部步骤时无需加载价目表，也无需提供地址和密钥。
            relay_limit = TRUNCATION_RELAY_OUTPUT_LIMIT if number in truncated else step_output_limit(step, document)
            try:
                if callable(catalog):
                    catalog = catalog()
                if not catalog:
                    raise ValueError("此步需要中转模型，请在模型目录添加具备对应能力的模型并填写单价")
                eligible = {name: entry for name, entry in catalog.items() if not name.startswith("demo-")}
                if not eligible:
                    raise ValueError("此步需要中转模型，请将示例模型 ID 换成中转站的真实模型 ID")
                choice = prepare_relay(eligible, step, messages, relay_limit, manual_selection=manual_selection,
                                       remaining_budget=budget - total)
            except Exception as exc:
                emit("route", number=number, executor=executor, model="", estimate=None,
                     reason=reason, verification=verification, promptGuide="")
                emit("failed", number=number, message=str(exc))
                raise
            estimate = choice.estimate
            emit("route", number=number, executor=executor, model=choice.model,
                 estimate=str(estimate) if estimate is not None else None,
                 reason=reason + choice.reason, verification=choice.verification, promptGuide=choice.guide)
            try:
                if step["role"] == "video":
                    raise ValueError("本步需要中转站专用视频接口和计价协议，当前仅支持模型推荐。")
                if estimate is None:
                    if step["role"] == "image":
                        raise ValueError(f"请为图片模型填写输入和输出单价以及单张预留金额：{choice.model}")
                    raise ValueError(f"请先为匹配本步骤的模型填写输入和输出单价：{choice.model}")
                if total + estimate > budget:
                    raise ValueError(f"本步预计超过预算 ¥{budget}，已停止派发。此前计入 ¥{total:.6f}")
                if callable(settings):
                    settings = settings()
                if not settings:
                    raise ValueError("请在中转站配置中填写 API 根地址和密钥")
                emit("start", number=number)
                answer, usage = send_step(settings, choice.model, messages, relay_limit, role=step["role"])
            except RelayIncomplete as exc:
                total, billing = relay_billing(catalog[choice.model], estimate, exc.usage, total)
                draft = {"partialAnswer": exc.answer} if exc.answer else {}
                emit("failed", number=number, message=str(exc), **billing, **draft)
                raise
            except Exception as exc:
                emit("failed", number=number, message=str(exc))
                raise
            total, billing = relay_billing(catalog[choice.model], estimate, usage, total)
        if executor == "relay" and document:
            try:
                answer = chapter_body(answer, document, number)
            except ValueError as exc:
                emit("failed", number=number, message=str(exc), **billing)
                raise
        results[number] = publish_result(emit, number, answer, billing)
        del pending[number]
    if document:
        emit("documentResult", title=document["title"], content=merge_document(document, results))


def print_image(event, **data):
    if event != "result" or "image" not in data:
        return
    url = data["image"]["url"]
    if url.startswith("data:"):
        header, _, encoded = url.partition(",")
        extension = header.split(";")[0].split("/")[1]
        with NamedTemporaryFile(dir=Path.cwd(), prefix="slm-image-", suffix=f".{extension}", delete=False) as f:
            f.write(base64.b64decode(encoded))
        print(f"图片已保存至 {f.name}")
    else:
        print(f"图片地址：{url}")


def print_hybrid(event, **data):
    if event == "route":
        name = data["model"] or "待配置中转模型"
        print(f"步骤 {data['number']} → {name}。{data['reason']}")
    elif event == "result":
        print(f"步骤 {data['number']} 交付物（累计中转费用 ¥{data['total']}）\n{data['answer']}")
        print_image(event, **data)
    elif event == "fallback":
        print(data["message"])
        if data.get("partialAnswer"):
            print("本地未完成的草稿：\n" + data["partialAnswer"])
    elif event == "documentResult":
        print(data["content"])


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("task", nargs="?", help="要处理的中文任务，省略时使用自带工单样例")
    cli.add_argument("--model", choices=["0.8b", "2b", "4b"], default="2b")
    cli.add_argument("--mode", choices=["plan", "preview", "local", "relay", "hybrid"], default="local")
    cli.add_argument("--catalog", type=Path, default=EXAMPLE)
    cli.add_argument("--budget", default="0.05", help="每次运行的中转站派发预算，单位元")
    args = cli.parse_args()
    request = TASK if args.task is None else args.task
    if not 1 <= len(request.strip()) <= 4000:
        cli.error("任务长度需为 1 到 4000 字符")
    budget = amount(args.budget)
    catalog = ((lambda: read_catalog(args.catalog, allow_empty=True)) if args.mode == "hybrid"
               else read_catalog(args.catalog, allow_empty=args.mode in ("preview", "local")))
    settings = None
    if args.mode == "relay":
        if any(name.startswith("demo-") for name in catalog):
            raise ValueError("实调前请复制示例价目表并填写中转站的真实模型 ID 和单价")
        settings = relay_settings()
    elif args.mode == "hybrid":
        settings = relay_settings
    local = LocalModel(args.model)
    plan, document = plan_task(local, request)
    if document:
        print(f"本地目录：《{document['title']}》")
    print(f"\n本地 {args.model} 规划了 {len(plan)} 项任务")
    for number, step in enumerate(plan, 1):
        print(f"  {number}. [{step['role']}] {step['task']}（依赖 {step['deps']}）")
        if args.mode == "preview":
            executor, reason = hybrid_route(step, args.model)
            location = f"本地 Qwen3.5-{args.model.upper()}" if executor == "local" else "中转站"
            print(f"     混合执行去向：{location}。{reason}")
        elif args.mode in ("plan", "relay") and not any(step["role"] in entry[0] for entry in catalog.values()):
            raise ValueError(f"价目表缺少 {step['role']} 能力")
    if args.mode != "plan":
        print("执行模式：" + {"local": "本地角色代理，显示候选中转模型",
                            "preview": "仅预览分流，无执行费用", "relay": "调用中转站",
                            "hybrid": "混合执行，本地优先，按步骤调用中转站"}[args.mode])
        if args.task is None:
            counts = json.dumps(Counter(SAMPLE_TICKETS), ensure_ascii=False)
            print(f"样例工单由本地 Python 核算：{counts}")
            request += f"\n本地程序从上述列表统计的频次：{counts}。引用次数时使用这份统计。"
        if args.mode == "hybrid":
            execute(plan, request, catalog, local, args.mode, settings, budget, print_hybrid,
                    document=document, model_size=args.model)
        else:
            execute(plan, request, catalog, local, args.mode, settings, budget, print_image,
                    document=document, model_size=args.model)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, IndexError, OSError, InvalidOperation, RuntimeError) as exc:
        sys.exit(f"运行停止：{exc}")
