"""
S6 · 评测与护栏：把"感觉好点了"变成数字
--------------------------------------------
  1. 跑一份 20 题测试集，给出通过率
  2. 跨模型对比，画出你自己的 "参数量 vs 通过率" 曲线
  3. 两道护栏：跑题检测 + 原句回吐检测

用法：
    python s6_eval.py                    # 单模型 0.8b
    python s6_eval.py --model 2b
    python s6_eval.py --all              # 5 个模型全跑，输出对比表
"""
import argparse
import json
import re
import time
from difflib import SequenceMatcher

from slm_models import MODELS

# ---- 测试集：题干 + 必须出现 / 必须不出现的片段 ----
CASES = [
    {"in": "把这句话改成正式语气：这玩意儿挺好使",
     "must_not_contain": ["这玩意儿"]},
    {"in": "从这段描述抽字段：iPhone 15 Pro，苹果出品，售价 7999 元",
     "must_contain": ["iPhone 15 Pro", "7999"]},
    {"in": "把下面这句压缩到 10 个字以内：我们今天下午三点在公司三楼会议室开一次关于下季度营销预算的讨论会",
     "must_not_contain": ["营销预算"]},
    {"in": "判断情感（只回一个词：正面/负面）：这家店的服务态度太差了",
     "must_contain": ["负面"]},
    {"in": "判断情感（只回一个词：正面/负面）：东西很好，物流也快",
     "must_contain": ["正面"]},
    {"in": "把「猫在垫子上」翻译成英文，只输出英文",
     "must_contain": ["cat"]},
    {"in": "1+1 等于几？只回数字",
     "must_contain": ["2"]},
    {"in": "列出三种水果，用顿号分隔",
     "must_contain": ["、"]},
    {"in": "把这句话改成疑问句：今天天气很好",
     "must_contain": ["？"]},
    {"in": "从这段话里找出人名：昨天张伟和李娜一起去了图书馆",
     "must_contain": ["张伟", "李娜"]},
    {"in": "给这段文字起一个标题（不超过 8 字）：关于城市轨道交通建设的若干建议",
     "must_not_contain": ["若干建议"]},
    {"in": "把「你好」翻译成日文",
     "must_contain": ["こんにちは"]},
    {"in": "这句话有没有语法错误？有就改，没有就说「无」：他很喜欢读书籍。",
     "must_not_contain": ["无"]},
    {"in": "输出 JSON，只含一个字段 name，值为「张三」",
     "must_contain": ["name", "张三"]},
    {"in": "把这段英文翻译成中文：The quick brown fox jumps over the lazy dog",
     "must_contain": ["狐狸"]},
    {"in": "用一句话说明什么是「过拟合」",
     "must_contain": ["训练"]},
    {"in": "把 3.14159 保留两位小数",
     "must_contain": ["3.14"]},
    {"in": "下面哪个是编程语言？选项：A.香蕉 B.Python C.桌子。只回字母",
     "must_contain": ["B"]},
    {"in": "把这句话里的数字改成中文：我有 3 个苹果",
     "must_not_contain": ["3"]},
    {"in": "写一个只输出「好」字的回答",
     "must_contain": ["好"]},
]


# 8GB 显卡装得下的阈值（GB）。超了就必须 4-bit，否则会 offload 到内存，
# 速度慢到跑不动（实测 4B bf16 每 token 要好几秒）。
FIT_LIMIT_GB = 6.0

MODEL_SIZE_GB = {
    "0.8b": 1.75, "2b": 4.55, "4b": 9.32,
    "phi": 7.67, "lfm": 5.02,
}


def build_model(key):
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

    kw = dict(dtype=torch.bfloat16, device_map="cuda")
    need = MODEL_SIZE_GB.get(key, 0)
    if need > FIT_LIMIT_GB:
        from transformers import BitsAndBytesConfig
        kw = dict(
            quantization_config=BitsAndBytesConfig(
                load_in_4bit=True,
                bnb_4bit_compute_dtype=torch.bfloat16,
                bnb_4bit_quant_type="nf4",
            ),
            device_map="cuda",
        )
        print(f"  [{key}] {need}GB 超过 {FIT_LIMIT_GB}GB 阈值 -> 使用 4-bit 量化")

    model = cls.from_pretrained(path, **kw).eval()
    return tok, model


def strip_think(t):
    t = re.sub(r"<think>.*?</think>", "", t, flags=re.S)
    return re.sub(r"</?think>", "", t).strip()


def ask(model, tok, q, max_new=128):
    import torch
    msgs = [{"role": "user", "content": q}]
    ids = tok.apply_chat_template(msgs, add_generation_prompt=True,
                                  return_tensors="pt")
    ids = ids["input_ids"] if hasattr(ids, "keys") else ids
    ids = ids.to("cuda")
    with torch.no_grad():
        out = model.generate(ids, max_new_tokens=max_new, do_sample=False)
    return strip_think(tok.decode(out[0][ids.shape[-1]:],
                                  skip_special_tokens=True))


# ---- 护栏 ----
def guard_offtopic(answer: str, question: str, thresh=0.05) -> bool:
    """回答与问题字符重合度过低 → 判为跑题。返回 True 表示通过。

    ⚠️ 实测教训：单纯看字符重合度会误伤"短而正确"的回答。
    比如问"翻译成日文"，答"こんにちは"——完全正确，但跟中文题干
    几乎零重合。所以加了豁免：回答很短（<12 字）时跳过此项。
    """
    a = answer.strip()
    if len(a) <= 12:          # 短回答豁免
        return True
    q = set(question)
    if not q:
        return True
    overlap = len(set(a) & q) / len(q)
    return overlap >= thresh


def guard_echo(answer: str, question: str, thresh=0.85) -> bool:
    """回答几乎原样回吐问题 → 判失败。返回 True 表示通过。"""
    ratio = SequenceMatcher(None, answer.strip(), question.strip()).ratio()
    return ratio < thresh


def norm(s: str) -> str:
    """归一化：小写、去空白，用于断言比较。

    ⚠️ 实测教训：断言直接大小写敏感会误判。模型答 "Cat on the mat"
    是完全正确的翻译，但找 "cat" 会失败。统一小写即可。
    """
    return re.sub(r"\s+", "", s.lower())


def run_eval(key):
    tok, model = build_model(key)
    ok, fails = 0, []
    t0 = time.time()
    for c in CASES:
        out = ask(model, tok, c["in"])
        o = norm(out)
        passed = (all(norm(s) in o for s in c.get("must_contain", []))
                  and all(norm(s) not in o for s in c.get("must_not_contain", [])))
        g1 = guard_offtopic(out, c["in"])
        g2 = guard_echo(out, c["in"])
        if passed and g1 and g2:
            ok += 1
        else:
            reason = []
            if not passed:
                reason.append("断言未过")
            if not g1:
                reason.append("跑题")
            if not g2:
                reason.append("回吐")
            fails.append((c["in"][:36], out[:60], "+".join(reason)))
    dt = time.time() - t0
    rate = ok / len(CASES)
    print(f"\n[{key}] 通过率 {ok}/{len(CASES)} = {rate:.1%} | 用时 {dt/60:.1f} 分钟")
    for i, o, r in fails:
        print(f"   ✗ [{r}] {i} -> {o}")
    return rate


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="0.8b", choices=list(MODELS))
    ap.add_argument("--all", action="store_true")
    a = ap.parse_args()

    if a.all:
        results = {}
        for k in MODELS:
            try:
                results[k] = run_eval(k)
            except Exception as e:
                print(f"[{k}] 失败: {type(e).__name__}: {e}")
        print("\n" + "=" * 46)
        print(f"{'模型':>8s} {'通过率':>10s}")
        print("-" * 46)
        for k, v in results.items():
            bar = "█" * int(v * 30)
            print(f"{k:>8s} {v:>9.1%}  {bar}")
        out_p = "out/eval_all.json"
        with open(out_p, "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
        print(f"\n结果已存: {out_p}")
    else:
        run_eval(a.model)
