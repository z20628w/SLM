"""
量化对比实验：同一个模型，bf16 vs 4-bit
--------------------------------------------
目的：亲手验证"量化到底损失了什么"。

⚠️ 本机实测结论（2026-10-09）：Qwen3.5-4B 在 4-bit 下严重退化，
会卡在英文 "Thinking Process:" 模板里出不来，无法正常回答。
这正好证明了学习计划里的判断：「参数量越小，量化损失越致命」。

用法：
    python s5_quant_compare.py            # 2B（能放得下，可做 bf16/4bit 对比）
    python s5_quant_compare.py --model 2b
"""
import argparse
import time

from slm_models import MODELS

PROBES = [
    "用一句话解释什么是 token。",
    "把「你好」翻译成日文。",
    "1+1 等于几？只回数字。",
]


def load(path, four_bit):
    import torch
    import transformers
    from transformers import AutoTokenizer, AutoConfig
    tok = AutoTokenizer.from_pretrained(path)
    cfg = AutoConfig.from_pretrained(path)
    arch = (cfg.architectures or [""])[0]
    cls = (transformers.AutoModelForImageTextToText
           if "ConditionalGeneration" in arch
           else transformers.AutoModelForCausalLM)

    kw = dict(dtype=torch.bfloat16)
    if four_bit:
        from transformers import BitsAndBytesConfig
        kw = dict(
            quantization_config=BitsAndBytesConfig(
                load_in_4bit=True,
                bnb_4bit_compute_dtype=torch.bfloat16,
                bnb_4bit_quant_type="nf4"),
            device_map="cuda")
    else:
        kw["device_map"] = "cuda"

    t0 = time.time()
    model = cls.from_pretrained(path, **kw).eval()
    dt = time.time() - t0
    vram = torch.cuda.memory_allocated() / 1024**3
    return tok, model, dt, vram


def ask(model, tok, q, max_new=100):
    import torch
    ids = tok.apply_chat_template([{"role": "user", "content": q}],
                                  add_generation_prompt=True,
                                  return_tensors="pt")
    ids = ids["input_ids"] if hasattr(ids, "keys") else ids
    ids = ids.to("cuda")
    t0 = time.time()
    with torch.no_grad():
        out = model.generate(ids, max_new_tokens=max_new, do_sample=False)
    dt = time.time() - t0
    n = out.shape[-1] - ids.shape[-1]
    text = tok.decode(out[0][ids.shape[-1]:], skip_special_tokens=True)
    return text.strip(), n, dt


def run(path, four_bit, label):
    import torch
    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()
    print("=" * 74)
    print(f"【{label}】")
    print("=" * 74)
    tok, model, load_s, vram = load(path, four_bit)
    print(f"加载 {load_s:.2f}s | 显存 {vram:.3f} GB")
    for q in PROBES:
        text, n, dt = ask(model, tok, q)
        speed = n / dt if dt else 0
        print(f"\n  问: {q}")
        print(f"  答: {text[:220]}")
        print(f"  [{n} tok / {dt:.1f}s = {speed:.1f} tok/s]")
    print()
    del model
    torch.cuda.empty_cache()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="2b", choices=list(MODELS))
    a = ap.parse_args()
    path = MODELS[a.model]
    run(path, False, f"{a.model} · bf16 全精度")
    run(path, True, f"{a.model} · 4-bit 量化")
