"""
模型路径统一配置 —— 所有脚本都从这里取路径
=======================================================
为什么要有这个文件：
    模型目录改过好几次（mode → mode/<厂商>/SAFETENSORS），
    如果每个脚本里都写死路径，改一次就要改六个文件。
    现在只改这一个地方，甚至不用改 —— 它会自动扫描。

用法：
    from slm_models import MODELS, get, resolve, list_models
    path = get("0.8b")            # 取路径字符串
    print(list_models())          # 看现在有哪些模型
"""
import re
from pathlib import Path

# ============ 根目录（只改这里）============
MODEL_ROOT = Path(r"E:\SLM\model")

# ============ 逻辑名 -> 目录名片段 ============
# 只要目录名包含这个片段，就匹配上（不区分大小写）
ALIASES = {
    "0.8b": "Qwen3.5-0.8B",
    "2b":   "Qwen3.5-2B",
    "4b":   "Qwen3.5-4B",
    "phi":  "Phi-4-mini",
    "lfm":  "LFM2.5-2.6B",
}

# 明确的顺序（避免 "Qwen3.5-2B" 误匹配到 "Qwen3.5-2B-GGUF"）
PREFER_SAFETENSORS = True


def _is_model_dir(d: Path) -> bool:
    """一个目录算不算模型目录：有 config.json，或有 safetensors 权重。"""
    if not d.is_dir():
        return False
    if (d / "config.json").exists():
        return True
    return any(d.glob("*.safetensors"))


def _find(fragment: str):
    """在 MODEL_ROOT 下找目录名含 fragment 的模型目录。

    优先选路径里带 SAFETENSORS 的（本项目当前只跑这个格式），
    并排除 GGUF / ONNX 目录。
    """
    hits = []
    for d in MODEL_ROOT.rglob("*"):
        if not _is_model_dir(d):
            continue
        name = d.name.lower()
        if fragment.lower() not in name:
            continue
        parts = [p.lower() for p in d.parts]
        if "gguf" in parts or "onnx" in parts:
            continue          # 明确排除其它格式
        hits.append(d)

    if not hits:
        return None

    if PREFER_SAFETENSORS:
        pref = [d for d in hits if "safetensors" in [p.lower() for p in d.parts]]
        if pref:
            hits = pref

    # 路径最短 = 层级最浅，通常是想要的那个
    hits.sort(key=lambda p: (len(p.parts), str(p)))
    return hits[0]


def resolve(key: str) -> Path:
    """按逻辑名找模型目录，找不到就抛错并列出可用项。"""
    frag = ALIASES.get(key)
    if frag is None:
        raise KeyError(f"未知的模型名 {key!r}，可用: {list(ALIASES)}")
    d = _find(frag)
    if d is None:
        raise FileNotFoundError(
            f"在 {MODEL_ROOT} 下找不到含 {frag!r} 的模型目录。\n"
            f"当前扫到: {[p.name for p in discover()]}"
        )
    return d


def discover():
    """扫描所有可用模型目录（只要含 config.json 或 safetensors）。"""
    found = []
    for d in MODEL_ROOT.rglob("*"):
        if _is_model_dir(d):
            found.append(d)
    return sorted(set(found), key=lambda p: str(p))


def build_models():
    """构造 MODELS 字典：逻辑名 -> 路径字符串。找不到的会标出来。"""
    out = {}
    for key, frag in ALIASES.items():
        d = _find(frag)
        out[key] = str(d) if d else f"<未找到: {frag}>"
    return out


MODELS = build_models()


def get(key: str) -> str:
    """取路径字符串（找不到会报错，比静默返回错误路径好）。"""
    return str(resolve(key))


def list_models():
    """打印当前所有模型，便于排查路径问题。"""
    lines = []
    for k, v in MODELS.items():
        ok = "OK " if not v.startswith("<未找到") else "✗  "
        lines.append(f"  {ok} {k:5s} -> {v}")
    return "\n".join(lines)


if __name__ == "__main__":
    print(f"模型根目录: {MODEL_ROOT}")
    print(f"是否可达: {MODEL_ROOT.exists()}\n")
    print("别名映射:")
    print(list_models())
    print("\n磁盘上实际扫到的模型目录:")
    for p in discover():
        print(f"  {p}")
