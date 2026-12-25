"""WorkBuddy CLI 子 Agent 的中转接口。从 UTF-8 JSON 文件读取单个子任务。"""
import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / ".codebuddy/skills/slm-team"))
import dispatch as relay


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["preview", "execute"])
    parser.add_argument("request", type=Path)
    args = parser.parse_args()
    return relay.dispatch(relay.read(args.request), relay.read(relay.HERE / "settings.json"),
                          relay.read(relay.HERE / "prices.json")["quotes"], relay.STATE,
                          preview=args.action == "preview", relay_only=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"status": "error", "message": str(exc)}, ensure_ascii=False))
        sys.exit(1)
