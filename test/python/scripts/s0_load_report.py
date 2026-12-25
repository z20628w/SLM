#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
S0 · 模型加载总报告
====================
一次性把 5 个模型全部加载一遍，输出每台机器的"体检数据"：
加载耗时、权重显存、参数量、生成速度、首句输出。

这是"模型位置变了之后"的验证脚本 —— 路径全部走 slm_models.py 自动发现。

用法:
    python s0_load_report.py                 # 全部 5 个
    python s0_load_report.py --only 0.8b phi # 只跑指定几个
    python s0_load_report.py --no-gen        # 只加载，不生成
"""
import argparse
import gc
import time

import torch
from transformers import AutoConfig, AutoTokenizer

from slm_models import MODELS

PROMPT = "用一句话解释什么是 token。"
MAX_NEW = 48


def pick_class(cfg, transformers_mod):
    arch = (cfg.architectures or [""])[0]
    if "ConditionalGeneration" in arch and hasattr(
            transformers_mod, "AutoModelForImageTextToText"):
        return transformers_mod.AutoModelForImageTextToText, arch
    return transformers_mod.AutoModelForCausalLM, arch


def run(key, do_gen=True):
    import transformers
    path = MODELS[key]
    print("=" * 74)
    print(f"  [{key}]  {path}")
    print("=" * 74)

    t0 = time.time()
    tok = AutoTokenizer.from_pretrained(path)
    t_tok = time.time() - t0

    cfg = AutoConfig.from_pretrained(path)
    cls, arch = pick_class(cfg, transformers)

    torch.cuda.reset_peak_memory_stats()
    t0 = time.time()
    model = cls.from_pretrained(path, dtype=torch.bfloat16,
                                device_map="cuda").eval()
    t_load = time.time() - t0

    vram = torch.cuda.memory_allocated() / 2 ** 30
    n_param = sum(p.numel() for p in model.parameters())

    print(f"  chat 模板       : {tok.chat_template is not None}")
    print(f"  vocab_size      : {tok.vocab_size}")
    print(f"  architectures   : {arch}")
    print(f"  加载类          : {cls.__name__}")
    print(f"  tokenizer 加载  : {t_tok:.2f}s")
    print(f"  模型加载        : {t_load:.2f}s")
    print(f"  权重显存        : {vram:.3f} GB")
    print(f"  参数量          : {n_param / 1e9:.4f} B")

    if do_gen:
        msgs = [{"role": "user", "content": PROMPT}]
        ids = tok.apply_chat_template(msgs, add_generation_prompt=True,
                                      return_tensors="pt")
        ids = ids["input_ids"] if hasattr(ids, "keys") else ids
        ids = ids.to("cuda")
        t0 = time.time()
        with torch.no_grad():
            out = model.generate(ids, max_new_tokens=MAX_NEW, do_sample=False)
        dt = time.time() - t0
        new = out.shape[-1] - ids.shape[-1]
        text = tok.decode(out[0][ids.shape[-1]:], skip_special_tokens=True)
        print(f"  输入 token      : {ids.shape[-1]}")
        print(f"  生成            : {new} token / {dt:.2f}s "
              f"= {new / dt:.2f} tok/s")
        print(f"  峰值显存        : "
              f"{torch.cuda.max_memory_allocated() / 2 ** 30:.3f} GB")
        print(f"  --- 输出 ---")
        print("  " + text.strip().replace("\n", "\n  ")[:400])

    del model
    gc.collect()
    torch.cuda.empty_cache()
    print()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*", default=None,
                    help="只跑指定的 key，如 --only 0.8b phi")
    ap.add_argument("--no-gen", action="store_true", help="只加载不生成")
    a = ap.parse_args()

    print()
    print("#" * 74)
    print("#  SLM 模型加载总报告")
    print("#" * 74)
    if torch.cuda.is_available():
        print(f"#  GPU: {torch.cuda.get_device_name(0)}  "
              f"({torch.cuda.get_device_properties(0).total_memory / 2**30:.1f} GiB)")
    else:
        print("#  ⚠️ CUDA 不可用，将非常慢")
    print("#" * 74)
    print()

    keys = a.only or list(MODELS)
    for k in keys:
        try:
            run(k, do_gen=not a.no_gen)
        except Exception as e:
            print(f"  ❌ [{k}] 失败: {type(e).__name__}: {e}\n")


if __name__ == "__main__":
    main()
