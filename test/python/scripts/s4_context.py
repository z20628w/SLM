"""
S4 · 上下文与显存：亲手量出 KV 缓存的代价
-----------------------------------------------
两个实验：
  1. 位置实验 —— 同一材料放开头/中间/结尾，看准确率差异（lost in the middle）
  2. 显存实验 —— 输入长度 vs 显存占用，算出 KV 缓存的增长速度

用法：
    python s4_context.py --pos        # 位置实验
    python s4_context.py --vram       # 显存实验
    python s4_context.py --both
"""
import argparse
import time

from slm_models import MODELS

MODEL = MODELS["0.8b"]

FILLER = ("这是一段用于填充上下文的无关文字，内容本身没有任何信息量，"
          "目的只是把长度撑起来。") * 200

FACT = "本项目的内部代号是「北斗七号」，负责人是代号为 K7 的工程师。"

QUESTION = "本项目的内部代号是什么？负责人代号是什么？"


def build(position: str, pad_tokens: int):
    """把关键事实放在开头 / 中间 / 结尾。pad_tokens 用字符近似。"""
    filler = FILLER[: pad_tokens]
    half = len(filler) // 2
    if position == "start":
        text = FACT + "\n" + filler
    elif position == "middle":
        text = filler[:half] + "\n" + FACT + "\n" + filler[half:]
    else:
        text = filler + "\n" + FACT
    return text + "\n\n" + QUESTION


def load():
    import torch
    from transformers import AutoTokenizer, AutoModelForImageTextToText
    tok = AutoTokenizer.from_pretrained(MODEL)
    model = AutoModelForImageTextToText.from_pretrained(
        MODEL, dtype=torch.bfloat16, device_map="cuda").eval()
    return tok, model


def ask(model, tok, text, max_new=64):
    import torch
    msgs = [{"role": "user", "content": text}]
    ids = tok.apply_chat_template(msgs, add_generation_prompt=True,
                                  return_tensors="pt")
    ids = ids["input_ids"] if hasattr(ids, "keys") else ids
    ids = ids.to("cuda")
    with torch.no_grad():
        out = model.generate(ids, max_new_tokens=max_new, do_sample=False)
    return tok.decode(out[0][ids.shape[-1]:], skip_special_tokens=True)


def exp_position(tok, model):
    print("=" * 74)
    print("① 位置实验：事实放开头 / 中间 / 结尾，哪个位置最容易被找到？")
    print("=" * 74)
    pad = 4000
    for pos, label in [("start", "开头"), ("middle", "中间"), ("end", "结尾")]:
        text = build(pos, pad)
        n = len(tok.encode(text)["input_ids"])
        t0 = time.time()
        ans = ask(model, tok, text)
        dt = time.time() - t0
        hit = ("北斗七号" in ans) and ("K7" in ans)
        print(f"\n[{label}] 约 {n} token | {dt:.1f}s | 命中: "
              f"{'✅ 是' if hit else '❌ 否'}")
        print(f"   回答: {ans.strip()[:100]}")
    print()


def exp_vram(tok, model):
    import torch
    print("=" * 74)
    print("② 显存实验：输入越长，显存吃多少？（KV 缓存的真实代价）")
    print("=" * 74)
    print(f"{'输入token':>10s} {'峰值显存GB':>12s} {'耗时s':>8s} {'增量MB/1k':>12s}")
    print("-" * 46)
    base = None
    prev_len = None
    prev_vram = None
    for pad in (500, 2000, 4000, 8000, 16000):
        text = build("end", pad)
        ids = tok.apply_chat_template(
            [{"role": "user", "content": text}],
            add_generation_prompt=True, return_tensors="pt")
        ids = ids["input_ids"] if hasattr(ids, "keys") else ids
        ids = ids.to("cuda")
        n = ids.shape[-1]
        torch.cuda.reset_peak_memory_stats()
        t0 = time.time()
        with torch.no_grad():
            model.generate(ids, max_new_tokens=16, do_sample=False)
        dt = time.time() - t0
        peak = torch.cuda.max_memory_allocated() / 1024**3
        if base is None:
            base = peak
            delta = "—"
        else:
            delta = f"{(peak-prev_vram)*1024/((n-prev_len)/1000):.1f}"
        print(f"{n:>10d} {peak:>12.3f} {dt:>8.2f} {delta:>12s}")
        prev_len, prev_vram = n, peak
    print("\n结论提示：显存随长度近似线性增长，斜率就是每 1000 token 的 KV 成本。")
    print()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--pos", action="store_true")
    ap.add_argument("--vram", action="store_true")
    ap.add_argument("--both", action="store_true")
    a = ap.parse_args()
    if not (a.pos or a.vram or a.both):
        a.pos = True

    tok, model = load()
    if a.pos or a.both:
        exp_position(tok, model)
    if a.vram or a.both:
        exp_vram(tok, model)
