"""
S3 · 本地对话 CLI（流式输出 + 多轮上下文 + 显存监控）
----------------------------------------------------------
全部使用 E:/SLM/model 下已下载的模型，不联网、不下模型。

用法：
    python s3_chat.py                    # 默认 0.8b
    python s3_chat.py --model 2b
    python s3_chat.py --model phi --4bit

命令（对话中直接输入）：
    /exit   退出
    /clear  清空上下文
    /stat   查看显存与上下文 token 数
    /think  切换是否显示 <think> 思考块
"""
import argparse
import time
from threading import Thread

from slm_models import MODELS

SYSTEM = "你是一个简洁、准确的助手。回答直接给结论，不要寒暄。"


def load(key, four_bit=False):
    import torch
    import transformers
    from transformers import AutoTokenizer, AutoConfig

    path = MODELS[key]
    tok = AutoTokenizer.from_pretrained(path)
    cfg = AutoConfig.from_pretrained(path)
    arch = (cfg.architectures or [""])[0]

    if "ConditionalGeneration" in arch and hasattr(
            transformers, "AutoModelForImageTextToText"):
        cls = transformers.AutoModelForImageTextToText
    else:
        cls = transformers.AutoModelForCausalLM

    kw = dict(dtype=torch.bfloat16)
    if four_bit:
        from transformers import BitsAndBytesConfig
        kw = dict(
            quantization_config=BitsAndBytesConfig(
                load_in_4bit=True,
                bnb_4bit_compute_dtype=torch.bfloat16,
                bnb_4bit_quant_type="nf4",
            ),
            device_map="cuda",
        )
    else:
        kw["device_map"] = "cuda"

    t0 = time.time()
    model = cls.from_pretrained(path, **kw).eval()
    dt = time.time() - t0

    vram = torch.cuda.memory_allocated() / 1024**3
    print(f"[已加载 {key}]  {dt:.2f}s | 权重显存 {vram:.3f} GB | {cls.__name__}")
    return tok, model


def strip_think(t):
    """去掉 Qwen3 系列的 <think> 思考块。"""
    import re
    t = re.sub(r"<think>.*?</think>", "", t, flags=re.S)
    return re.sub(r"</?think>", "", t).strip()


def main():
    import torch
    from transformers import TextIteratorStreamer

    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="0.8b", choices=list(MODELS))
    ap.add_argument("--4bit", dest="four_bit", action="store_true")
    ap.add_argument("--max-new", type=int, default=512)
    a = ap.parse_args()

    tok, model = load(a.model, a.four_bit)

    history = [{"role": "system", "content": SYSTEM}]
    show_think = False
    print("输入 /exit 退出  |  /clear 清空  |  /stat 状态  |  /think 切换思考块\n")

    while True:
        try:
            q = input("你 > ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if not q:
            continue

        if q == "/exit":
            break
        if q == "/clear":
            history = [{"role": "system", "content": SYSTEM}]
            print("[上下文已清空]")
            continue
        if q == "/think":
            show_think = not show_think
            print(f"[显示思考块: {show_think}]")
            continue
        if q == "/stat":
            n = len(tok.encode(
                "".join(m["content"] for m in history))["input_ids"])
            print(f"[上下文 {n} token | 峰值显存 "
                  f"{torch.cuda.max_memory_allocated()/1024**3:.3f} GB]")
            continue

        history.append({"role": "user", "content": q})
        ids = tok.apply_chat_template(history, add_generation_prompt=True,
                                      return_tensors="pt")
        ids = ids["input_ids"] if hasattr(ids, "keys") else ids
        ids = ids.to("cuda")

        streamer = TextIteratorStreamer(tok, skip_prompt=True,
                                        skip_special_tokens=True)
        kw = dict(input_ids=ids, max_new_tokens=a.max_new,
                  do_sample=True, temperature=0.7, top_p=0.9,
                  streamer=streamer)

        t0 = time.time()
        Thread(target=model.generate, kwargs=kw).start()
        print("AI > ", end="", flush=True)
        buf = ""
        for chunk in streamer:
            buf += chunk
            if show_think:
                print(chunk, end="", flush=True)
            else:
                print("", end="", flush=True)
        dt = time.time() - t0

        answer = buf if show_think else strip_think(buf)
        if not show_think:
            print(answer)
        n_out = len(buf)
        print(f"     [\u2248{dt:.1f}s | 显存 "
              f"{torch.cuda.max_memory_allocated()/1024**3:.2f}GB]\n")
        history.append({"role": "assistant", "content": answer})


if __name__ == "__main__":
    main()
