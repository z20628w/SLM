# SLM 实验环境（Python 版）

配套《SLM 从零基础学习计划》的可运行环境。**全部使用 `E:\SLM\model` 下已下载的 5 个模型，不联网、不下模型。**

## 目录结构（2026 已按格式重排）

模型按 **厂商 / 格式 / 模型** 三级存放。Python 主线**只认 `SAFETENSORS` 这一层**：

```
E:\SLM\model\
├── Qwen\
│   ├── SAFETENSORS\        ← Python 主线用这里的
│   │   ├── Qwen3.5-0.8B\
│   │   ├── Qwen3.5-2B\
│   │   └── Qwen3.5-4B\
│   ├── GGUF\               ← llama.cpp / Ollama 用
│   └── ONNX\               ← 浏览器 onnxruntime-web 用
├── phi\SAFETENSORS\Phi-4-mini-instruct-3.8B\
└── Liquid\SAFETENSORS\LFM2.5-2.6B\
```

**路径不再硬编码任何脚本里** —— 全部走 `scripts/slm_models.py` 自动发现（`rglob` 遍历 + 排除 GGUF/ONNX + 优先 SAFETENSORS）。
以后目录再挪，只改 `slm_models.py` 里的一个 `MODEL_ROOT`，6 个脚本全部跟着走。

## 环境状态（2026-10-09 已验证）

| 项目 | 值 |
|---|---|
| Python | 3.13.12 |
| torch | 2.6.0+cu124（CUDA 可用 ✅） |
| transformers | 5.19.0 |
| accelerate | 1.15.0 |
| bitsandbytes | 0.50.2（4B 量化必需） |
| GPU | NVIDIA GeForce RTX 4060 Ti（8188 MiB） |

## 快速开始

```bash
# 本环境用的 venv（已装好所有依赖）
set PY=C:\Users\admin\.workbuddy\binaries\python\envs\slmchk\Scripts\python.exe

# 查看 5 个模型的自动发现结果（确认路径正确）
%PY% scripts\slm_models.py

# S0：模型加载总报告（一次跑全部 5 个，输出加载耗时/显存/速度/首句）
%PY% scripts\s0_load_report.py
%PY% scripts\s0_load_report.py --only 0.8b phi   # 只跑指定的
%PY% scripts\s0_load_report.py --no-gen          # 只加载不生成

# S1：读文件头，不加载模型
%PY% scripts\s1_read_header.py

# S2：分词实验
%PY% scripts\s2_anatomy.py

# S2：分词 + 加载 + 生成 + 参数去向
%PY% scripts\s2_anatomy.py --gen --buckets

# S3：对话 CLI
%PY% scripts\s3_chat.py --model 0.8b

# S4：上下文位置实验 + 显存实验
%PY% scripts\s4_context.py --both

# S5：同一模型 bf16 vs 4-bit 对比
%PY% scripts\s5_quant_compare.py --model 2b

# S6：评测（单模型 / 全模型对比）
%PY% scripts\s6_eval.py --model 0.8b
%PY% scripts\s6_eval.py --all
```

## 脚本清单

| 脚本 | 对应阶段 | 做什么 |
|---|---|---|
| `slm_models.py` | — | **模型路径自动发现**，所有脚本的公共依赖 |
| `s0_load_report.py` | S0 | **加载总报告**：5 个模型逐个加载，输出耗时/显存/速度/首句 |
| `s1_read_header.py` | S1 | 二进制解析 safetensors 头部，不加载模型 |
| `s2_anatomy.py` | S2 | 分词对比 / 加载生成 / 参数去向统计 |
| `s3_chat.py` | S3 | 流式多轮对话 CLI，含 `/stat` `/think` 等命令 |
| `s4_context.py` | S4 | lost-in-the-middle 位置实验 + KV 缓存显存实验 |
| `s5_quant_compare.py` | S5 | 同一模型 bf16 vs 4-bit 并排对比（量化对比专用） |
| `s6_eval.py` | S6 | 20 题测试集 + 两道护栏 + 跨模型通过率对比 |

## 模型清单（全部已下载，无需联网）

路径由 `slm_models.py` 自动发现，下表为实际解析结果：

| key | 模型 | 实际路径 |
|---|---|---|
| `0.8b` | Qwen3.5-0.8B | `E:\SLM\model\Qwen\SAFETENSORS\Qwen3.5-0.8B` |
| `2b` | Qwen3.5-2B | `E:\SLM\model\Qwen\SAFETENSORS\Qwen3.5-2B` |
| `4b` | Qwen3.5-4B | `E:\SLM\model\Qwen\SAFETENSORS\Qwen3.5-4B` |
| `phi` | Phi-4-mini-3.8B | `E:\SLM\model\phi\SAFETENSORS\Phi-4-mini-instruct-3.8B` |
| `lfm` | LFM2.5-2.6B | `E:\SLM\model\Liquid\SAFETENSORS\LFM2.5-2.6B` |

## 实测基线

### 加载总报告（`s0_load_report.py`，RTX 4060 Ti 8GB，2026-10-09）

| key | 模型 | 加载类 | vocab | 模型加载 | 权重显存 | 参数量 | 生成速度 |
|---|---|---|---|---|---|---|---|
| `0.8b` | Qwen3.5-0.8B | `AutoModelForImageTextToText` | 248044 | **1.33s** | 1.589 GB | 0.8530 B | **25.58 tok/s** |
| `2b` | Qwen3.5-2B | `AutoModelForImageTextToText` | 248044 | 3.10s | 4.132 GB | 2.2132 B | 28.03 tok/s |
| `phi` | Phi-4-mini-3.8B | `AutoModelForCausalLM` | 200019 | 6.01s | 7.153 GB | 3.8360 B | 20.92 tok/s |
| `lfm` | LFM2.5-2.6B | `AutoModelForCausalLM` | 124893 | 3.21s | 5.032 GB | 2.6972 B | **33.83 tok/s** |
| `4b` | Qwen3.5-4B | `AutoModelForImageTextToText` | 248044 | 需 4-bit | ~2.3 GB | 4.660 B | — |

**同一 prompt（"用一句话解释什么是 token。"）的输出差异**：

| 模型 | 输出开头 | 特点 |
|---|---|---|
| `0.8b` | "Token 是**区块链**等分布式系统中用于标识…唯一数字凭证" | 快但**理解偏了**（理解成区块链 token） |
| `2b` | "Token 是用于表示自然语言中词汇、短语或句子的最小可处理单位" | **最准确** |
| `phi` | "一个 token 是一种数字或字母序列，代表一种更复杂的值或信息…加密中" | 也偏了（理解成加密 token） |
| `lfm` | "The user asks: … This is Chinese. They want a one-sentence explanation…" | **用英文思考，没给出中文答案** |

> **这张小表本身就是一堂课**：同一个问题，4 个模型 2 个答对方向、2 个走偏。
> 而**答对的那个恰好是参数量居中的 2B** —— 又一次说明"参数量 ≠ 正确率"。

### Qwen3.5-0.8B 详细基线

| 项目 | 实测值 |
|---|---|
| tokenizer 加载 | 0.36 s |
| 模型加载 | 1.33 ~ 2.82 s |
| 权重显存 | 1.589 GB |
| 峰值显存 | 1.625 GB |
| 生成速度 | 25.58 / 24.29 / 18.10 / 10.19 tok/s（多次运行，前期偏慢是内核未优化） |
| 参数量（运行） | 0.8530 B |
| 参数量（权重文件） | 0.8734 B（差值 = MTP 头，推理时不加载） |

### LFM2.5-2.6B 详细基线

| 项目 | 实测值 |
|---|---|
| vocab_size | 124893（5 个模型里最小） |
| 参数量 | 2.6972 B |
| 权重显存 | 5.032 GB |
| 峰值显存 | 5.036 GB |
| 生成速度 | **33.83 tok/s（全 5 个最快）** |
| 加载类 | `AutoModelForCausalLM`（`Lfm2ForCausalLM`，标准因果 LM，非多模态） |

### 三模型参数去向（s1_read_header.py 实跑）

| 模型 | 张量数 | 参数量 | 权重体积 | 主要去向 |
|---|---|---|---|---|
| Qwen3.5-0.8B | 488 | 0.8734 B | 1.627 GB | language_model 86.1% / visual 11.5% / mtp 2.3% |
| Phi-4-mini-3.8B | 194 | 3.8360 B | 7.145 GB | model.layers 84.0% |
| LFM2.5-2.6B | 266 | 2.6972 B | 5.024 GB | model.layers 90.3% |

### 分词对比（s2_anatomy.py 实跑）

| 文本 | Qwen3.5-0.8B | Phi-4-mini | LFM2.5 |
|---|---|---|---|
| `unbelievable` | 3 token `['un','belie','vable']` | 3 token `['un','bel','ievable']` | — |
| `人工智能` | **1 token** | 2 token `['人工','智能']` | 2 token |
| `你好，世界` | 3 token | 3 token | **4 token**（最碎） |

> **词表越小，中文切得越碎**：Qwen vocab 248044 → `人工智能` 1 个 token；
> LFM vocab 124893（最小）→ 切得最碎。这直接影响推理速度和长文本表现。

## 已踩过的坑

1. **torch 必须装 CUDA 版**：`--index-url https://download.pytorch.org/whl/cu124`
2. **`device_map="cuda"` 需要 `accelerate`**，否则直接报错
3. **`apply_chat_template` 需要 `jinja2`**
4. **4-bit 量化需要 `bitsandbytes`**：8GB 卡跑 4B 时必须，
   否则 `ImportError: Using bitsandbytes 4-bit quantization requires bitsandbytes>=0.46.1`。
   0.8B/2B 不需要（放得下）。
5. **Qwen3.5 是多模态架构**（`Qwen3_5ForConditionalGeneration`），必须用
   `AutoModelForImageTextToText`，用 `AutoModelForCausalLM` 会失败
6. **`apply_chat_template` 返回值不一定是张量**，取 `.shape` 前先判断：
   `ids = ids["input_ids"] if hasattr(ids, "keys") else ids`
7. **模型文件名可能是变体**：Qwen3.5-0.8B 的权重叫
   `model.safetensors-00001-of-00001.safetensors`（下载工具加的），
   所以读文件要用 `glob("*.safetensors")` 而不是写死文件名
8. **模型目录改过多次 → 路径必须集中管理**：本仓库为此新增 `scripts/slm_models.py`。
   以前每个脚本各写一份 `E:\SLM\model\Qwen\Qwen3.5-0.8B`，目录一挪 6 个脚本全废。
   现在改为 `rglob` 自动发现 + 排除 `GGUF`/`ONNX` + 优先 `SAFETENSORS`，
   **目录再挪不用改任何脚本**（只改 `MODEL_ROOT` 一个常量）。
9. **LFM2.5 是标准因果 LM，不是多模态**：用 `AutoModelForCausalLM` 加载。
   它的输出风格偏英文推理，中文问答容易"用英文想、答不到点上"——这是它作为对照组的价值。
10. **`s2_anatomy.py --gen` 首次生成只有 10 tok/s**：因为混合线性注意力内核
   （`causal_conv1d` / `flash-linear-attention`）未装，走的是 PyTorch 参考实现。
    同一模型预热后能到 24 tok/s。想提速见文末「已知优化点」。

## 已实测的评测结果（s6_eval.py --all，5 个模型全部跑完）

| 模型 | 精度 | 通过率 | 耗时 |
|---|---|---|---|
| **Qwen3.5-0.8B** | bf16 | **75%** 🏆 | 0.5 min |
| Qwen3.5-2B | bf16 | 70% | 0.6 min |
| LFM2.5-2.6B | bf16 | 70% | 1.1 min |
| Phi-4-mini-3.8B | bf16 | 60% | 1.7 min |
| Qwen3.5-4B | 4-bit | **50%** ❌ | 29.6 min |

**核心结论：最小的模型考第一，最大的模型垫底。**

- **0.8B（1.59GB）拿 75% 是冠军** —— 参数量在这个任务上没买来任何东西。
- **4B 垫底（50%），比 0.8B 低 25 个百分点，慢 59 倍**。

⚠️ **这个结论带硬件前提**：8GB 装不下 4B 的 bf16 → 被迫 4-bit → 崩坏。
**是"量化"杀死它们，不是"大"本身。** 有 24GB 卡能跑 bf16 的话，结论会不同。

**4-bit 崩坏是系统性的**：4B 卡在英文 `Thinking Process:` 模板里出不来。
不是乱码，而是**结构正确但内容空洞** —— 肉眼很难发现，只有跑评测才暴露。

**2B 通过率低于 0.8B 但不是变笨**：2B 翻译题两题全对（0.8B 全错），
但学会了"先解释再回答"的啰嗦风格，在"要求简洁"的题上触发断言。
**说明评测指标本身有偏，必须看失败明细。**

**LFM2.5-2.6B 拿 70%，与 2B 同分但慢 1.8 倍**：它的 6 道错题里 5 道都是同一个模式——
**把题目复述一遍、开始分点分析，但不给结论**（复述得很准，说明它理解了题目）。
⚠️ 它跑的是 **bf16 全精度**，说明 **"卡模板"不是 4-bit 独有的病**：
这是模型自身的指令遵循能力问题，量化只是**放大器**，不是**成因**。
架构差异（混合卷积 + 门控线性注意力、词表最小 124893）是真实存在的。

另外注意 `s6_eval.py` 的护栏有已知假阳性：`The cat is on the mat.` 这种
"短而正确的英文回答"会被中文题干的字符重合度检测误判为跑题。留作练习。

结果留档：`out/eval_all.json`（机器可读）、`out/s6_all.out`（5 模型完整日志）、
`out/s6_lfm.out`（LFM 单独日志）。

## 已修复的 bug

**`s6_eval.py` 在模型放得下时会把模型留在 CPU 上**（2026-10-09 发现）：
原代码只在超阈值走 4-bit 时才传 `device_map="cuda"`，否则 `from_pretrained` 默认落 CPU。
表现为日志里出现：
```
UserWarning: You are calling .generate() with the `input_ids` being on a device type
different than your model's device. `input_ids` is on cuda, whereas the model is on cpu.
```
→ 修法：把 `device_map="cuda"` 提到默认 `kw` 里。
**诊断方法**：跑评测时 grep 日志里有没有 `different than your model`。
好在历史 5 模型结果日志（`s6_all.out`）里这条警告为 0 次，**所以那批数据仍然有效**。

## 已知优化点

跑 0.8B 时会看到回退警告：

```
`causal_conv1d_fn` is falling back to its reference PyTorch implementation
because `causal_conv1d` is not installed. This is correct but much slower.
```

Qwen3.5 用了混合线性注意力，装上这两个包可以走优化内核、明显提速：

```bash
%PY% -m pip install causal-conv1d flash-linear-attention
```

（Windows 上编译可能麻烦，装不上也不影响正确性，只是慢。）
