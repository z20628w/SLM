"""
S1 · 模型是文件，不是服务
--------------------------------
不加载模型，只读文件头，把 safetensors 的张量目录解析出来。

safetensors 格式：
    [0:8]   头部长度（小端 uint64）
    [8:8+n] JSON 张量表
    [8+n:]  实际的权重数据

用法：
    python s1_read_header.py
"""
import json
import struct
from math import prod
from pathlib import Path

from slm_models import MODELS

# 想多对比几个就在这里加别名（见 slm_models.py 的 ALIASES）
TARGETS = ["0.8b", "phi", "lfm"]

DTYPE_BYTES = {
    "F64": 8, "F32": 4, "F16": 2, "BF16": 2,
    "I64": 8, "I32": 4, "I16": 2, "I8": 1,
    "U8": 1, "BOOL": 1,
}


def read_header(path: Path):
    """只读 8 字节 + 头部 JSON，不碰权重数据。"""
    with open(path, "rb") as f:
        (n,) = struct.unpack("<Q", f.read(8))
        head = json.loads(f.read(n))
    head.pop("__metadata__", None)
    return head


def main():
    for key in TARGETS:
        name = key
        d = Path(MODELS[key])
        if not d.exists():
            print(f"[跳过] {name}: 路径不存在 {d}")
            continue
        # 权重文件可能叫 model.safetensors，也可能是分片，或带后缀的变体
        files = sorted(d.glob("*.safetensors"))
        if not files:
            files = sorted(d.glob("model.safetensors*"))
        if not files:
            print(f"[跳过] {name}: 找不到 safetensors")
            continue

        print("=" * 72)
        print(f"{name}   {d}")
        print("=" * 72)

        total_params = 0
        total_bytes = 0
        n_tensor = 0
        buckets = {}

        for fp in files:
            head = read_header(fp)
            n_tensor += len(head)
            for k, v in head.items():
                cnt = prod(v["shape"])
                total_params += cnt
                total_bytes += cnt * DTYPE_BYTES.get(v["dtype"], 2)
                # 归到模块前缀
                top = k.split(".")[0]
                sub = k.split(".")[1] if len(k.split(".")) > 1 else "_"
                key = f"{top}"
                if top in ("model", "language_model") and sub:
                    key = f"{top}.{sub}"
                buckets[key] = buckets.get(key, 0) + cnt

        print(f"权重文件    : {len(files)} 个")
        print(f"张量数量    : {n_tensor}")
        print(f"参数量      : {total_params/1e9:.4f} B")
        print(f"权重体积    : {total_bytes/1024**3:.3f} GB  (按 dtype 推算)")

        print("\n参数去向（按模块）:")
        for k, v in sorted(buckets.items(), key=lambda x: -x[1])[:12]:
            print(f"  {k:32s} {v/1e6:9.1f} M   {v/total_params*100:5.1f}%")

        # 和 config.json 对照
        cfg_p = d / "config.json"
        if cfg_p.exists():
            cfg = json.loads(cfg_p.read_text(encoding="utf-8"))
            print("\nconfig.json 关键字段:")
            for f in ("architectures", "model_type", "num_hidden_layers",
                      "hidden_size", "vocab_size"):
                if f in cfg:
                    print(f"  {f:22s} = {cfg[f]}")
        print()


if __name__ == "__main__":
    main()
