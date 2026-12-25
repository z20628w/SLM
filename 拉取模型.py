#!/usr/bin/env python3
"""扫描 model/ 下每个模型目录的《下载地址.txt》，自动下载缺失的模型权重。

克隆仓库后运行本脚本即可还原模型：每个模型目录自带来源平台、主页与文件直链，
本脚本不依赖集中清单。默认优先走 ModelScope 国内镜像，失败后自动回退原始下载源。

用法：
    python 拉取模型.py --list                 # 查看全部模型、来源与体积
    python 拉取模型.py --url-list             # 打印所有下载地址
    python 拉取模型.py --group onnx           # 只拉取 ONNX（node / browser 通道）
    python 拉取模型.py --only Qwen3.5-0.8B    # 按目录名关键字拉取指定模型
    python 拉取模型.py --mirror huggingface   # 强制只走主下载地址
    python 拉取模型.py --dry-run              # 只列出将要下载的文件与地址
    python 拉取模型.py --check                # 校验本地文件是否齐全
    python 拉取模型.py                        # 拉取全部模型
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
SOURCE_FILE = '下载地址.txt'
CHUNK = 1024 * 1024


def guess_group(rel_dir):
    parts = rel_dir.replace('\\', '/').split('/')
    if 'Matting' in parts:
        return 'matting'
    if 'GGUF' in parts:
        return 'gguf'
    if 'SAFETENSORS' in parts:
        return 'safetensors'
    if 'ONNX' in parts:
        return 'onnx'
    return 'other'


def scan_models(model_root):
    """递归扫描 model/ 下的 下载地址.txt，返回模型条目列表。"""
    entries = []
    if not model_root.is_dir():
        raise FileNotFoundError(f'找不到模型目录：{model_root}')
    for src in sorted(model_root.rglob(SOURCE_FILE)):
        model_dir = src.parent
        rel = model_dir.relative_to(model_root).as_posix()
        info = {
            'dir': rel,
            'group': guess_group(rel),
            'platform': '',
            'repo': '',
            'homepage': '',
            'mirror_platform': '',
            'files': [],
        }
        for raw in src.read_text(encoding='utf-8-sig').splitlines():
            line = raw.strip()
            if not line or line.startswith('#'):
                continue
            if line.startswith('['):
                continue
            if '|' in line:
                parts = [p.strip() for p in line.split('|')]
                if len(parts) < 3:
                    continue
                info['files'].append({
                    'path': parts[0],
                    'size': int(parts[1]) if parts[1].isdigit() else 0,
                    'url': parts[2],
                    'mirror_url': parts[3] if len(parts) > 3 else '',
                })
            elif ' = ' in line:
                key, value = line.split(' = ', 1)
                if key in ('平台', '仓库', '主页', '镜像平台', '镜像主页'):
                    info[{'平台': 'platform', '仓库': 'repo', '主页': 'homepage',
                          '镜像平台': 'mirror_platform', '镜像主页': 'mirror_homepage'}[key]] = value.strip()
        if info['files']:
            entries.append(info)
    return entries


def select_entries(entries, group, only):
    result = []
    for entry in entries:
        if group and entry['group'] not in group:
            continue
        if only and not any(k.lower() in entry['dir'].lower() for k in only):
            continue
        result.append(entry)
    return result


def candidate_urls(f, mirror):
    primary, fallback = f.get('url'), f.get('mirror_url')
    if not primary:
        raise ValueError(f"下载地址缺失：{f.get('path')}")
    if mirror == 'huggingface':
        return [primary]
    return [u for u in (fallback, primary) if u]


def download(urls, dest, expected_size, token):
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + '.part')
    headers = {'User-Agent': 'slm-model-puller/1.0'}
    if token:
        headers['Authorization'] = f'Bearer {token}'

    for url_idx, url in enumerate(urls):
        for attempt in range(1, 7):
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
                    # 传输中断时保留 .part，下次按 Range 续传；仅当未续传成功才从头重下
                    if size > expected_size:
                        part.unlink()
                    if attempt == 6:
                        raise IOError(f'文件大小不符：期望 {expected_size}，实际 {size}')
                    print(f'    传输中断（{size}/{expected_size}），续传中', flush=True)
                    time.sleep(1)
                    continue
                part.replace(dest)
                return
            except (urllib.error.URLError, urllib.error.HTTPError, OSError, IOError) as exc:
                if expected_size and part.exists() and part.stat().st_size > expected_size:
                    part.unlink()
                if attempt == 6:
                    if url_idx + 1 < len(urls):
                        print(f'    源失败（{exc}），切换备用地址', flush=True)
                    else:
                        raise RuntimeError(f'全部下载地址失败：{url}：{exc}') from exc
                    break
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
    parser = argparse.ArgumentParser(description='按各模型目录下的 下载地址.txt 自动还原模型权重')
    parser.add_argument('--list', action='store_true', help='列出全部模型、来源与体积')
    parser.add_argument('--url-list', action='store_true', help='打印所有下载地址')
    parser.add_argument('--check', action='store_true', help='校验本地文件是否齐全')
    parser.add_argument('--dry-run', action='store_true', help='只列出下载计划，不实际下载')
    parser.add_argument('--group', help='按分组过滤：onnx,safetensors,matting,gguf')
    parser.add_argument('--only', nargs='+', help='按目录名关键字过滤')
    parser.add_argument('--mirror', choices=['auto', 'huggingface', 'modelscope'], default='auto',
                        help='下载源优先级，默认 auto（镜像优先，失败回退主地址）')
    parser.add_argument('--root', type=Path, default=ROOT / 'model', help='模型根目录')
    args = parser.parse_args()

    entries = select_entries(scan_models(args.root), args.group.split(',') if args.group else None, args.only)
    if not entries:
        print('没有找到匹配的模型，请检查 model/ 下的 下载地址.txt 或 --group / --only 参数。')
        return 1

    total = sum(f.get('size', 0) for e in entries for f in e['files'])
    if args.list:
        print(f"{'分组':<12} {'目录':<48} {'来源':<42} {'文件':>4} {'体积(MB)':>10}")
        for e in entries:
            size = sum(f.get('size', 0) for f in e['files'])
            src = e['homepage'] or e['repo'] or e['platform']
            print(f"{e['group']:<12} {e['dir']:<48} {src:<42} {len(e['files']):>4} {size/1048576:>10.1f}")
        print(f'\n合计：{len(entries)} 个模型，{total/1073741824:.2f} GiB')
        return 0

    if args.url_list:
        count = 0
        for e in entries:
            print(f"\n# {e['dir']}  [{e['platform']}]  {e['homepage']}")
            for f in e['files']:
                print(f"  {f['path']}")
                print(f"    {f['url']}")
                if f.get('mirror_url'):
                    print(f"    镜像 {f['mirror_url']}")
                count += 1
        print(f'\n共 {len(entries)} 个模型、{count} 个文件的下载地址。')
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
            urls = candidate_urls(f, args.mirror)
            if args.dry_run:
                pending_bytes += f.get('size', 0)
                print(f'    {urls[0]}  ->  {p}')
                continue
            print(f'    下载 {f["path"]} ({f.get("size", 0)/1048576:.1f} MB)', flush=True)
            download(urls, p, f.get('size', 0), token)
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
