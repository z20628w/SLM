"""
S2 · 亲手解剖：分词 / 加载 / 参数去向
---------------------------------------------
三件事一次做完：
  1. 分词实验（跨模型对比）
  2. 在 GPU 上加载模型并生成第一句话
  3. 用加载好的模型统计参数去向

用法：
    python s2_anatomy.py              # 只做分词（快）
    python s2_anatomy.py --gen        # 分词 + 加载 + 生成
    python s2_anatomy.py --gen --model 2b
"""
import argparse
import time

from slm_models import MODELS

PROBE_WORDS = ["unbelievable", "人工智能", "你好，世界"]


def part_tokenizer():
    from transformers import AutoTokenizer

    print("=" * 74)
    print("① 分词实验 —— 同一段文字，不同模型切出的 token 不一样")
    print("=" * 74)
    for name in ("0.8b", "phi"):
        tok = AutoTokenizer.from_pretrained(MODELS[name])
        print(f"\n[{name}]  vocab_size = {tok.vocab_size}")
        for s in PROBE_WORDS:
            ids = tok.encode(s)
            pieces = [tok.decode([i]) for i in ids]
            print(f"   {s:14s} -> {len(ids)} token  {pieces}")
        print(f"   有 chat 模板: {tok.chat_template is not None}")
    print()


def part_model(key):
    import torch
    from transformers import AutoTokenizer, AutoConfig

    path = MODELS[key]
    print("=" * 74)
    print(f"② 加载模型并生成第一句话  [{key}]  {path}")
    print("=" * 74)

    print(f"cuda 可用: {torch.cuda.is_available()}  "
          f"| GPU: {torch.cuda.get_device_name(0)}")

    t0 = time.time()
    tok = AutoTokenizer.from_pretrained(path)
    print(f"tokenizer 加载: {time.time()-t0:.2f}s")

    cfg = AutoConfig.from_pretrained(path)
    arch = (cfg.architectures or [""])[0]
    print(f"architectures: {arch}   model_type: {cfg.model_type}")

    # 根据 architectures 选类，而不是瞎猜
    import transformers
    if "ConditionalGeneration" in arch and hasattr(
            transformers, "AutoModelForImageTextToText"):
        cls = transformers.AutoModelForImageTextToText
    elif hasattr(transformers, "AutoModelForCausalLM"):
        cls = transformers.AutoModelForCausalLM
    print(f"使用类: {cls.__name__}")

    t0 = time.time()
    model = cls.from_pretrained(path, dtype=torch.bfloat16, device_map="cuda").eval()
    load_s = time.time() - t0
    print(f"模型加载: {load_s:.2f}s")
    print(f"权重显存: {torch.cuda.memory_allocated()/1024**3:.3f} GB")

    total = sum(p.numel() for p in model.parameters())
    print(f"运行参数: {total/1e9:.4f} B")

    msgs = [{"role": "user", "content": "用一句话解释什么是token。"}]
    ids = tok.apply_chat_template(msgs, add_generation_prompt=True,
                                  return_tensors="pt")
    ids = ids["input_ids"] if hasattr(ids, "keys") else ids
    ids = ids.to("cuda")
    n_in = ids.shape[-1]
    print(f"输入 token 数: {n_in}")

    t0 = time.time()
    with torch.no_grad():
        out = model.generate(ids, max_new_tokens=80, do_sample=False)
    dt = time.time() - t0
    n_new = out.shape[-1] - n_in
    text = tok.decode(out[0][n_in:], skip_special_tokens=True)

    print("\n--- 输出 ---")
    print(text)
    print("--- 统计 ---")
    print(f"新生成 {n_new} token / {dt:.2f}s = {n_new/dt:.2f} tok/s")
    print(f"峰值显存: {torch.cuda.max_memory_allocated()/1024**3:.3f} GB")
    print()


def part_buckets(key):
    import torch
    import transformers
    from transformers import AutoConfig

    path = MODELS[key]
    cfg = AutoConfig.from_pretrained(path)
    arch = (cfg.architectures or [""])[0]
    cls = (transformers.AutoModelForImageTextToText
           if "ConditionalGeneration" in arch
           else transformers.AutoModelForCausalLM)

    print("=" * 74)
    print("③ 参数去向（用加载好的模型直接数）")
    print("=" * 74)
    model = cls.from_pretrained(path, dtype=torch.bfloat16, device_map="cuda")
    total = sum(p.numel() for p in model.parameters())

    buckets = {}
    for n, p in model.named_parameters():
        parts = n.split(".")
        key2 = ".".join(parts[:2]) if len(parts) > 1 else parts[0]
        buckets[key2] = buckets.get(key2, 0) + p.numel()

    print(f"总计 {total/1e9:.4f} B")
    for k, v in sorted(buckets.items(), key=lambda x: -x[1])[:14]:
        print(f"  {k:34s} {v/1e6:9.1f} M  {v/total*100:5.1f}%")
    print()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--gen", action="store_true", help="加载模型并生成")
    ap.add_argument("--buckets", action="store_true", help="统计参数去向")
    ap.add_argument("--model", default="0.8b", choices=list(MODELS))
    a = ap.parse_args()

    part_tokenizer()
    if a.gen:
        part_model(a.model)
    if a.buckets:
        part_buckets(a.model)
