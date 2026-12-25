"""仅从中转错误回复中取出便于定位问题的公开信息。"""
from http.client import HTTPException
import json
import re


MAX_ERROR_BYTES = 8192


class RelayHTTPError(ValueError):
    """保留中转站状态，区分明确拒单与派发结果未知。"""

    def __init__(self, status, message, *, quota_exhausted=False):
        super().__init__(message)
        self.status = status
        self.quota_exhausted = quota_exhausted


def public_message(value, key):
    if not isinstance(value, str):
        return ""
    value = value.replace(key, "••••") if key else value
    if re.search(r"<(?:!doctype|/?[a-z][\w:-]*[\s/>])", value, re.I):
        return ""
    # 中转站可能把收到的凭证、请求头或带签名的完整链接写进错误说明。
    value = re.sub(r"""(?i)https?://[^\s<>"']+""", "［链接已隐藏］", value)
    value = re.sub(r"""(?i)\b(?:bearer\s+[^\s,"'<>]+|sk-[a-z0-9_.-]+)""", "••••", value)
    value = re.sub(
        r"""(?im)\b(?:authorization|(?:set-)?cookie|(?:x-)?api[_-]?key|(?:access[_-]?)?token|"""
        r"""password|secret|signature|credential)\b["']?\s*[:=][^\r\n]*""",
        "［敏感字段已隐藏］", value)
    value = " ".join("".join(ch if ch.isprintable() else " " for ch in value).split())
    return value if len(value) <= 360 else value[:360] + "…"


def short_id(value, key):
    if type(value) is int:
        value = str(value)
    if (isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9][\w.:-]{0,127}", value, re.ASCII)
            and public_message(value, key) == value):
        return value
    return ""


def parse_relay_error(exc, model, key):
    """保留 HTTP 状态。无可用错误正文时仍可凭响应头中的请求号排查。"""
    headers = exc.headers or {}
    request_id = ""
    for name in ("x-request-id", "x-oneapi-request-id", "request-id"):
        request_id = short_id(headers.get(name), key)
        if request_id:
            break
    try:
        data = exc.read(MAX_ERROR_BYTES + 1)
        raw = data.decode("utf-8-sig").strip() if len(data) <= MAX_ERROR_BYTES else ""
    except (OSError, HTTPException, ValueError):
        raw = ""
    try:
        payload = json.loads(raw) if raw else None
    except (ValueError, RecursionError):
        payload = None
    message, code, kind = "", "", ""
    if isinstance(payload, dict):
        error = payload.get("error")
        detail = error if isinstance(error, dict) else {}
        message = public_message(detail.get("message") or (error if isinstance(error, str) else "")
                                 or payload.get("message") or payload.get("detail"), key)
        code = short_id(detail.get("code") or payload.get("code"), key)
        kind = short_id(detail.get("type") or payload.get("type"), key)
        request_id = request_id or short_id(payload.get("request_id") or detail.get("request_id"), key)
    elif raw and len(raw.splitlines()) <= 3 and not raw.startswith(("{", "[", "<", '"')):
        content_type = headers.get("content-type", "").partition(";")[0].strip().lower()
        if content_type in ("", "text/plain"):
            message = public_message(raw, key)
    parts = [f"{model} 返回 HTTP {exc.code}"]
    if message:
        parts.append(f"中转站说明：{message}")
    if code:
        parts.append(f"错误代码：{code}")
    if request_id:
        parts.append(f"请求编号：{request_id}")
    if exc.code == 403 and message.lower() in ("", "forbidden", "access denied"):
        parts.append("请在中转站核对当前密钥的分组和模型访问权限，或查看该次请求日志")
    elif not message and not code:
        parts.append("请核对中转站请求日志、模型 ID 和接口设置")
    quota_codes = {"insufficient_quota", "insufficient_user_quota", "insufficient_token_quota",
                   "quota_exceeded", "quota_exhausted", "daily_quota_exceeded", "daily_limit_exceeded",
                   "daily_budget_exceeded", "insufficient_balance", "billing_hard_limit_reached"}
    quota_message = re.search(
        r"(?:额度|配额|余额|每日限额|日限额)(?:已经|已)?(?:不足|用尽|耗尽|用完|超限)"
        r"|(?:达到|超过|超出)(?:了)?(?:每日|当天|当日|今日|日)(?:限额|额度|配额|(?:请求|调用)(?:次数)?上限)"
        r"|(?:daily (?:request |spending )?(?:limit|quota)|(?:token |user )?quota) (?:has been |is )?(?:exceeded|exhausted|reached)"
        r"|(?:reached|exceeded) (?:your |the )?daily (?:request |spending )?(?:quota|limit)"
        r"|insufficient (?:user |token |account )?(?:quota|balance)|exceeded your current quota", message, re.I)
    scoped = re.search(r"(?:模型|渠道).{0,6}(?:限额|配额|额度)|(?:model|channel)[ _-](?:quota|limit)"
                       r"|upstream|上游|每分钟|每秒|per[ _-](?:minute|second)|\b(?:rpm|tpm)\b",
                       " ".join((code, kind, message)), re.I)
    exhausted = (400 <= exc.code < 500 and not scoped and
                 (code.lower() in quota_codes or kind.lower() in quota_codes or bool(quota_message)))
    return RelayHTTPError(exc.code, "。".join(parts), quota_exhausted=bool(exhausted))


def relay_http_error(exc, model, key):
    return str(parse_relay_error(exc, model, key))
