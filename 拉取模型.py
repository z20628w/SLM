#!/usr/bin/env python3
"""按《模型清单.json》从 Hugging Face / rembg 还原 model/ 下的模型权重。

仓库只保存配置、tokenizer、模型卡、许可证与清单；约 75 GB 权重通过本脚本按需拉取。
不支持或需要登录的私有模型会明确报错，不会静默跳过。

用法：
    python 拉取模型.py --list                 # 查看全部模型与体积
    python 拉取模型.py --group onnx           # 只拉取 ONNX（node / browser 通道）
    python 拉取模型.py --only Qwen3.5-0.8B    # 按目录名关键字拉取单个或一组模型
    python 拉取模型.py --dry-run              # 只列出将要下载的文件
    python 拉取模型.py --check                # 校验本地权重是否齐全
    python 拉取模型.py                        # 拉取清单中的全部模型
"""

import argparse
import json
import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT / '模型清单.json'
HF_RESOLVE = 'https://huggingface.co/{repo}/resolve/main/{path}'
CHUNK = 1024 * 1024


def load_manifest():
    if not MANIFEST.exists():
        raise FileNotFoundError(f'找不到清单：{MANIFEST}')
    return json.loads(MANIFEST.read_text(encoding='utf-8'))


def select_entries(entries, group, only):
    result = []
    for entry in entries:
        if group and entry['group'] not in group:
            continue
        if only and not any(k.lower() in entry['dir'].lower() for k in only):
            continue
        result.append(entry)
    return result


def file_url(entry, rel_path):
    if entry['source'] == 'huggingface':
        return HF_RESOLVE.format(repo=entry['repo'], path=rel_path)
    if entry['source'] == 'url':
        return entry['url']
    raise ValueError(f"未知来源：{entry['source']}")


def download(url, dest, expected_size, token):
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + '.part')
    headers = {'User-Agent': 'slm-model-puller/1.0'}
    if token:
        headers['Authorization'] = f'Bearer {token}'

    for attempt in range(1, 4):
        have = part.stat().st_size if part.exists() else 0
        if expected_size and have == expected_size:
            part.replace(dest)
            return
        if expected_size and have > expected_size:
            part.unlink()
            have = 0

        req_headers = dict(headers)
        if have:
            req_headers['Range'] = f'bytes={have}-'
        try:
            req = urllib.request.Request(url, headers=req_headers)
            with urllib.request.urlopen(req, timeout=60) as resp:
                append = bool(have and resp.status == 206)
                if not append:
                    have = 0
                with open(part, 'ab' if append else 'wb') as out:
                    while True:
                        chunk = resp.read(CHUNK)
                        if not chunk:
                            break
                        out.write(chunk)
            size = part.stat().st_size
            if expected_size and size != expected_size:
                raise IOError(f'文件大小不符：期望 {expected_size}，实际 {size}')
            part.replace(dest)
            return
        except (urllib.error.URLError, urllib.error.HTTPError, OSError, IOError) as exc:
            # 大小不符时从头重下，避免 .part 永远拼错
            if expected_size and part.exists() and part.stat().st_size != expected_size:
                part.unlink()
            if attempt == 3:
                raise RuntimeError(f'下载失败 {url}：{exc}') from exc
            print(f'    第 {attempt} 次失败（{exc}），2 秒后重试', flush=True)
            time.sleep(2)


def apply_bridges(model_root, selected_ids):
    """还原本机对官方 ONNX 的三处手工桥接（详见 test/README.md 6.13–6.15）。"""
    vl16 = 'Liquid/ONNX/LFM2.5-VL-1.6B-ONNX'
    if vl16 in selected_ids:
        onnx_dir = model_root / vl16 / 'onnx'
        for src, dst in [
            ('decoder_q4.onnx', 'decoder_model_merged_q4.onnx'),
            ('embed_images_q4.onnx', 'vision_encoder_q4.onnx'),
        ]:
            if (onnx_dir / src).exists() and not (onnx_dir / dst).exists():
                (onnx_dir / src).rename(onnx_dir / dst)
                print(f'  桥接：{src} -> {dst}')
        pc = model_root / vl16 / 'processor_config.json'
        pp = model_root / vl16 / 'preprocessor_config.json'
        if pc.exists() and not pp.exists():
            cfg = json.loads(pc.read_text(encoding='utf-8'))
            ip = cfg.get('image_processor')
            if ip:
                ip['processor_class'] = cfg.get('processor_class') or ip.get('processor_class') or 'Lfm2VlProcessor'
                pp.write_text(json.dumps(ip, ensure_ascii=False, indent=2), encoding='utf-8')
                print('  桥接：由 processor_config.json 生成 preprocessor_config.json')

    vl3b = 'Liquid/ONNX/LFM2.5-VL-3B-ONNX'
    if vl3b in selected_ids:
        onnx_dir = model_root / vl3b / 'onnx'
        src, dst = onnx_dir / 'embed_tokens.onnx', onnx_dir / 'embed_tokens_q4.onnx'
        if src.exists() and not dst.exists():
            try:
                os.link(src, dst)
            except OSError:
                shutil.copy2(src, dst)
            print('  桥接：embed_tokens.onnx -> embed_tokens_q4.onnx（硬链接）')


def main():
    parser = argparse.ArgumentParser(description='还原 SLM 项目模型权重')
    parser.add_argument('--list', action='store_true', help='列出全部模型与预计体积')
    parser.add_argument('--check', action='store_true', help='校验本地文件是否齐全')
    parser.add_argument('--dry-run', action='store_true', help='只列出下载计划，不实际下载')
    parser.add_argument('--group', help='按分组过滤：onnx,safetensors,matting,gguf')
    parser.add_argument('--only', nargs='+', help='按目录名关键字过滤')
    parser.add_argument('--root', type=Path, default=ROOT / 'model', help='模型根目录')
    args = parser.parse_args()

    manifest = load_manifest()
    entries = select_entries(manifest['entries'], args.group.split(',') if args.group else None, args.only)
    if not entries:
        print('没有匹配的模型，请检查 --group / --only 参数。')
        return 1

    total = sum(f.get('size', 0) for e in entries for f in e['files'])
    if args.list:
        print(f"{'分组':<12} {'目录':<48} {'来源':<42} {'文件':>4} {'体积(MB)':>10}")
        for e in entries:
            size = sum(f.get('size', 0) for f in e['files'])
            src = e['repo'] if e['source'] == 'huggingface' else 'rembg release'
            print(f"{e['group']:<12} {e['dir']:<48} {src:<42} {len(e['files']):>4} {size/1048576:>10.1f}")
        print(f'\n合计：{len(entries)} 个模型，{total/1073741824:.2f} GiB')
        return 0

    token = os.environ.get('HF_TOKEN')
    downloaded = 0
    pending_bytes = 0
    for idx, e in enumerate(entries, 1):
        dest_dir = args.root / e['dir']
        missing = []
        for f in e['files']:
            p = dest_dir / f['path']
            expected = f.get('size', 0)
            if p.exists() and (not expected or p.stat().st_size == expected):
                continue
            missing.append((f, p))
        print(f"[{idx}/{len(entries)}] {e['dir']}  待下载 {len(missing)}/{len(e['files'])} 个文件", flush=True)
        if args.check:
            continue
        for f, p in missing:
            url = file_url(e, f['path'])
            if args.dry_run:
                pending_bytes += f.get('size', 0)
                print(f'    {url}  ->  {p}')
                continue
            print(f'    下载 {f["path"]} ({f.get("size", 0)/1048576:.1f} MB)', flush=True)
            download(url, p, f.get('size', 0), token)
            downloaded += 1
        if not args.dry_run:
            apply_bridges(args.root, {e['dir']})

    if args.check:
        bad = [e['dir'] for e in entries if any(
            not (args.root / e['dir'] / f['path']).exists()
            or (f.get('size') and (args.root / e['dir'] / f['path']).stat().st_size != f['size'])
            for f in e['files']
        )]
        if bad:
            print('\n以下模型文件缺失或大小不符：')
            for d in bad:
                print('  -', d)
            return 1
        print(f'\n校验通过：{len(entries)} 个模型文件齐全。')
    elif args.dry_run:
        print(f'\n预览完成：将下载 {downloaded} 个文件，共 {pending_bytes/1073741824:.2f} GiB（所选模型全量 {total/1073741824:.2f} GiB）。')
    else:
        print(f'\n完成：共处理 {len(entries)} 个模型，新增/修复 {downloaded} 个文件。')
        print('建议接着运行：node test/node/verify.mjs')
    return 0


if __name__ == '__main__':
    sys.exit(main())
