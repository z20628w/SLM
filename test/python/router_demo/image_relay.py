"""校验中转站图像接口的返回值，图片数据仅用于结果展示。"""
import base64
from dataclasses import dataclass
from ipaddress import ip_address
import re
from urllib.parse import urlsplit


MAX_IMAGE_BYTES = 16 * 1024 * 1024
# JSON、提示词与用量字段留出余量，Base64 按每三字节占四字符计算。
MAX_RESPONSE_BYTES = 4 * ((MAX_IMAGE_BYTES + 2) // 3) + 256 * 1024


@dataclass(frozen=True)
class GeneratedImage:
    url: str


def unsupported_image_output(task):
    """检查文生图不能兑现的交付约束。输入是原话或本步任务，不含历史轮次正文。"""
    task = task.split("\n（本轮引用的会话内容：", 1)[0]
    task = re.sub(r'“[^”]*”|「[^」]*」|"[^"\n]*"', '引文', task)
    for clause in re.split(r"[，,。；;\n]|并(?:且)?(?=生成|制作|输出|裁剪)", task):
        clause = re.sub(r"(?:不要|无需|不需要|不用)(?:输出|生成|制作)?(?:动图|动画|GIF|APNG|SVG)", "", clause, flags=re.I)
        if re.search(r"教程|代码|脚本|网页|页面|提示词|是什么意思", clause):
            continue
        if re.search(r"(?:裁剪|裁切|抠图|拼接|拼装)", clause) and re.search(r"原图|刚刚|之前|上一张|[这那]张|拼装|裁剪后", task):
            return "裁剪或拼接已有图片需要原始像素和图像编辑工具。当前会话只向执行器传递文字记录。"
        if re.search(r"(?:GIF|APNG|SVG).{0,12}(?:转成|转为|转换为|导出为)(?:一张)?(?:静态|JPEG|JPG)", clause, re.I):
            continue
        clause = re.sub(r"(?:GIF|SVG|动画|动图)(?:的)?(?:风格|图标|字样|标志)", "", clause, flags=re.I)
        if re.search(r"(?<![a-z])(?:GIF|APNG)(?![a-z])|动图|动态\s*PNG|能动|动起来|循环播放|逐帧|动画效果", clause, re.I):
            return "本轮要求动画文件。当前生图接口只按文字生成图片，尚未接入动画帧生成、编码与验收。"
        if re.search(r"(?<![a-z])SVG(?![a-z])|矢量文件", clause, re.I):
            return "本轮要求 SVG 矢量文件。当前生图接口交付位图；生成 SVG 源码可使用代码任务。"
    return None


def image_usage(usage):
    if not isinstance(usage, dict):
        return None
    # 配置只有两档单价，不能按普通文本单价结算来自缓存或图片的输入。
    for key in ("input_tokens_details", "prompt_tokens_details"):
        details = usage.get(key)
        if isinstance(details, dict) and any(details.get(field) for field in ("cached_tokens", "image_tokens")):
            return None
    if usage.get("cache_read_input_tokens") or usage.get("cache_creation_input_tokens") or usage.get("cached_tokens"):
        return None
    for pair in (("input_tokens", "output_tokens"), ("prompt_tokens", "completion_tokens")):
        counts = tuple(usage.get(key) for key in pair)
        if all(type(count) is int and count >= 0 for count in counts) and sum(counts) > 0:
            return counts
    return None


def raster_data_url(value):
    declared = None
    if value.startswith("data:"):
        header, separator, value = value.partition(",")
        if not separator or not header.endswith(";base64"):
            raise ValueError("图片数据格式无效")
        declared = header[len("data:"):-len(";base64")].lower()
    if len(value) > 4 * ((MAX_IMAGE_BYTES + 2) // 3):
        raise ValueError("单张图片超过 16 MiB 展示上限")
    try:
        data = base64.b64decode(value, validate=True)
    except ValueError as exc:
        raise ValueError("中转站返回的 Base64 图片无效") from exc
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError("单张图片超过 16 MiB 展示上限")
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        mime = "image/png"
    elif data.startswith(b"\xff\xd8\xff"):
        mime = "image/jpeg"
    elif data.startswith((b"GIF87a", b"GIF89a")):
        mime = "image/gif"
    elif data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        mime = "image/webp"
    else:
        raise ValueError("中转站的内嵌图片须使用 PNG、JPEG、GIF 或 WebP")
    if declared is not None and declared != mime:
        raise ValueError("中转站声明的图片格式与文件内容不符")
    return f"data:{mime};base64,{value}"


def image_url(value):
    if len(value) > 16000 or "\\" in value or any(ord(c) <= 32 or ord(c) == 127 for c in value):
        raise ValueError("中转站返回的图片链接无效")
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError as exc:
        raise ValueError("中转站返回的图片链接无效") from exc
    host = (parts.hostname or "").lower().rstrip(".")
    if parts.scheme != "https" or not host or port == 0 or parts.username is not None or parts.password is not None:
        raise ValueError("中转站返回的图片链接须使用 HTTPS 公网地址")
    try:
        address = ip_address(host)
    except ValueError:
        # 仅接受域名，避开浏览器会按整数或八进制等形式解析的数字主机。
        try:
            dns_name = host.encode("idna").decode("ascii")
        except UnicodeError as exc:
            raise ValueError("中转站返回的图片域名无效") from exc
        if (not re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}", dns_name)
                or dns_name.endswith((".localhost", ".local"))):
            raise ValueError("中转站返回的图片链接须使用公网域名")
    else:
        if not address.is_global:
            raise ValueError("中转站返回的图片链接须使用公网地址")
    return value


def image_from_response(payload):
    items = payload.get("data")
    if not isinstance(items, list) or not items or not isinstance(items[0], dict):
        raise ValueError("中转站回复缺少图片")
    item = items[0]
    if isinstance(item.get("b64_json"), str) and item["b64_json"]:
        return GeneratedImage(raster_data_url(item["b64_json"]))
    if isinstance(item.get("url"), str) and item["url"]:
        return GeneratedImage(image_url(item["url"]))
    raise ValueError("中转站回复缺少图片链接或 Base64 图片")
