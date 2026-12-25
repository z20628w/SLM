"""WorkBuddy 负责拆分与汇总，本入口执行一项子任务并保留远程派发凭据。"""
import argparse
import base64
from contextlib import closing, redirect_stdout
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_CEILING
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
from urllib.error import HTTPError
from urllib.request import Request, build_opener
from uuid import uuid4

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / "test/python/router_demo"))
from demo import NoRedirect, amount, cost, parse_catalog, send_step, validate_relay
from hybrid_policy import hybrid_route
from image_relay import GeneratedImage, image_url, unsupported_image_output
from planner import INTENTS, ROLES, LocalModel, single_image_request
from policy import MEDIA_ROLES, choose, presets
from relay_error import RelayHTTPError, parse_relay_error

STATE = ROOT / ".workbuddy/slm-team-data"
BASE = "https://api.babelark.ai/v1"
MICRO = 1_000_000


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def units(value):
    return int((amount(value) * MICRO).to_integral_value(rounding=ROUND_CEILING))


def validate(step):
    for field in ("run", "step"):
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", step.get(field, "")):
            raise ValueError("run 和 step 需要使用 1 至 80 个字母、数字、下划线或连字符")
    if step.get("role") not in ROLES or step.get("intent", "routine") not in INTENTS:
        raise ValueError("步骤能力或用途无效")
    if step.get("scope", "narrow") not in {"narrow", "broad"} or step.get("complexity", "routine") not in {"routine", "complex"}:
        raise ValueError("步骤范围或难度无效")
    if not isinstance(step.get("task"), str) or not 1 <= len(step["task"].strip()) <= 24000:
        raise ValueError("请提供 1 至 24000 字的子任务与相关材料")
    if type(step.get("seconds", 4)) is not int or not 1 <= step.get("seconds", 4) <= 15:
        raise ValueError("视频时长须为 1 至 15 秒")
    if step["role"] == "image" and (issue := unsupported_image_output(step["task"])):
        raise ValueError(issue)


def open_ledger(state):
    state.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(state / "dispatch.sqlite3", timeout=15)
    db.row_factory = sqlite3.Row
    db.execute("""CREATE TABLE IF NOT EXISTS dispatch (
        run TEXT, step TEXT, fingerprint TEXT, month TEXT, model TEXT, charge INTEGER,
        status TEXT, receipt TEXT, PRIMARY KEY(run, step))""")
    db.execute("CREATE TABLE IF NOT EXISTS exhausted_keys (key_hash TEXT PRIMARY KEY, day TEXT NOT NULL)")
    return db


def quota_day():
    return datetime.now(timezone(timedelta(hours=8))).date().isoformat()


def key_hash(settings):
    return hashlib.sha256(settings[1].encode()).hexdigest()


def paused(db, settings):
    return db.execute("SELECT 1 FROM exhausted_keys WHERE key_hash=? AND day=?",
                      (key_hash(settings), quota_day())).fetchone() is not None


def pause_key(db, settings):
    db.execute("INSERT OR REPLACE INTO exhausted_keys VALUES(?,?)", (key_hash(settings), quota_day()))


def quota_stop(**fields):
    return dict(status="quota_exhausted", message="密钥额度已用尽，今日暂停远程派发。上海日期切换后，可继续原任务。",
                **fields)


def cli_text_route(step):
    """主会话标记步骤需求；高价档只接受有具体难点的复杂步骤。"""
    intent = step.get("intent", "routine")
    complex_step = step.get("complexity") == "complex"
    broad = step.get("scope") == "broad"
    difficulty = step.get("escalation_reason", "")
    if not isinstance(difficulty, str):
        raise ValueError("escalation_reason 应为本步骤的具体难点说明")
    difficulty = difficulty.strip()
    if complex_step and difficulty:
        if broad and intent in {"design", "longform"}:
            return ("fable",), f"跨多个约束的复杂方案或长文，需要统一权衡。难点为{difficulty}"
        technical_change = broad and (intent == "review" or step["role"] == "code")
        if step["role"] in {"code", "analysis"} and (intent == "diagnosis" or technical_change):
            return ("opus",), f"疑难诊断或高影响技术变更，需要深入核对。难点为{difficulty}"
    if complex_step or broad:
        return ("sonnet",), "该步骤需要综合处理多项要求，优先由 Sonnet 完成"
    return ("deepseek", "sonnet"), "DeepSeek 和 Sonnet 均适合此类常规步骤"


def select_model(step, cfg, quotes, messages, db, limit, preview, *, relay_only=False):
    month = date.today().strftime("%Y-%m")
    spent = db.execute("SELECT COALESCE(SUM(charge),0) FROM dispatch WHERE run=?", (step["run"],)).fetchone()[0]
    budget = cfg.get("task_budget_cny")
    remaining = units(budget) - spent if budget is not None else None
    caps = cfg.get("monthly_limits_cny", {})
    totals = dict(db.execute("SELECT model,SUM(charge) FROM dispatch WHERE month=? GROUP BY model", (month,)))
    catalog = {}
    estimates = {}
    route = cli_text_route(step) if relay_only and step["role"] not in MEDIA_ROLES else None
    for preset in presets():
        model = preset["id"]
        if step["role"] not in preset["roles"]:
            continue
        if route and preset["profile"] not in route[0]:
            continue
        quote = quotes.get(model, {})
        if quote.get("kind") != "token":
            quote = {}
        row = dict(preset, input_per_million=quote.get("input"), output_per_million=quote.get("output"),
                   image_reserve_cny=cfg.get("image_reserve_cny") if step["role"] == "image" else None)
        entry = parse_catalog([row])
        if step["role"] == "video":
            estimate = cfg.get("video_reserve_cny")
        else:
            estimate = choose(entry, step, messages, limit).estimate
        reserved = units(estimate) if estimate is not None else None
        if relay_only or not preview:
            if remaining is not None and (remaining <= 0 or reserved is None or reserved > remaining):
                continue
            if model in caps:
                available = units(caps[model]) - totals.get(model, 0)
                if available <= 0 or reserved is None or reserved > available:
                    continue
        catalog.update(entry)
        estimates[model] = reserved
    if not catalog:
        if route:
            raise ValueError("本步骤所需档位的模型均受额度限制，请检查额度或缩小任务范围。")
        raise ValueError("无可派发模型。请核对参考价、单任务预算、该模型本月剩余额度及媒体单次预留。")
    if route:
        # 报价缺失或相同时按该档位的优先顺序选择，避免受到目录排列的影响。
        catalog = dict(sorted(catalog.items(), key=lambda pair: route[0].index(pair[1][3])))
    choice = choose(catalog, step, messages, limit, preferred_route=route)
    return choice, estimates[choice.model], catalog[choice.model], month


def video_api(settings, model, job=None, body=None):
    url, key = settings
    path = url.removesuffix("/chat/completions") + "/videos"
    if job is not None:
        if not isinstance(job, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", job):
            raise ValueError("视频任务编号无效")
        path += "/" + job
    req = Request(path, data=json.dumps(body).encode() if body else None,
                  headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    try:
        with build_opener(NoRedirect()).open(req, timeout=90) as response:
            return json.loads(response.read(256 * 1024 + 1))
    except HTTPError as exc:
        with exc:
            raise parse_relay_error(exc, model, key) from None


def babelark_key():
    key = os.environ.get("BABELARK_API_KEY", "")
    if not key and os.name == "nt":
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as env:
                key = winreg.QueryValueEx(env, "BABELARK_API_KEY")[0]
        except FileNotFoundError:
            pass
    return key.strip()


def api_settings():
    key = babelark_key()
    if not key:
        raise ValueError("请运行本技能的 setup.ps1 配置 BabelArk 密钥。")
    return validate_relay(BASE, key)


def image_result(image, state):
    if not image.url.startswith("data:"):
        return {"image_url": image.url}
    header, encoded = image.url.split(",", 1)
    extension = header.split("/")[1].split(";")[0]
    path = state / f"{uuid4().hex}.{extension}"
    path.write_bytes(base64.b64decode(encoded, validate=True))
    return {"image_file": str(path)}


def save(db, ids, status, receipt, charge):
    with db:
        db.execute("UPDATE dispatch SET status=?,receipt=?,charge=? WHERE run=? AND step=?",
                   (status, json.dumps(receipt, ensure_ascii=False), charge, *ids))
    return receipt


def resume(db, row):
    receipt = json.loads(row["receipt"])
    if row["status"] != "video_pending":
        return receipt
    job = receipt["video_id"]
    try:
        settings = api_settings()
        if paused(db, settings):
            return quota_stop(video_id=job, model=row["model"])
        data = video_api(settings, row["model"], job=job)
    except RelayHTTPError as exc:
        if exc.quota_exhausted:
            with db:
                pause_key(db, settings)
            return quota_stop(video_id=job, model=row["model"], detail=str(exc))
        return dict(receipt, message=f"本次未能查询视频进度，保留原编号以便续查。{exc}")
    except (OSError, ValueError) as exc:
        return dict(receipt, message=f"本次未能查询视频进度，保留原编号以便续查。{exc}")
    status = data.get("status")
    if status == "failed":
        receipt.update(status="failed", charge_cny="0", billing="按站方失败退款规则释放预留",
                       message="中转站报告生成失败，实际退款请以账单为准。")
    elif status in {"cancelled", "canceled"}:
        receipt.update(status="failed", message="视频任务已取消，请在中转站核对退款。")
    elif status in {"completed", "succeeded"}:
        receipt.update(status="completed", video_url=image_url((data.get("metadata") or {}).get("url") or ""))
        tokens = (data.get("usage") or {}).get("completion_tokens")
        if type(tokens) is int and tokens >= 0 and receipt.get("output_rate") is not None:
            receipt.update(charge_cny=str(cost((None, Decimal(0), amount(receipt["output_rate"])), 0, tokens)),
                           billing="按返回用量估算")
    else:
        return dict(receipt, provider_status=status)
    charge = receipt.get("charge_cny")
    return save(db, (row["run"], row["step"]), receipt["status"], receipt, units(charge) if charge is not None else None)


def dispatch(step, cfg, quotes, state, preview=False, *, relay_only=False):
    validate(step)
    if step["role"] == "text" and single_image_request(step["task"]):
        step = dict(step, role="image", intent="concept_image")
        validate(step)
    if relay_only:
        location, reason = "relay", ""
    else:
        model_size = cfg["local_model"]
        location, reason = hybrid_route(step, model_size)
    ids = step["run"], step["step"]
    fingerprint = hashlib.sha256(json.dumps(step, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    messages = [{"role": "system", "content": ROLES[step["role"]]}, {"role": "user", "content": step["task"]}]
    limit = 4096 if step["role"] == "code" or step.get("intent") == "longform" else 1536
    with closing(open_ledger(state)) as db:
        def previous():
            row = db.execute("SELECT * FROM dispatch WHERE run=? AND step=?", ids).fetchone()
            if row and row["fingerprint"] != fingerprint:
                raise ValueError("该步骤编号已用于不同输入。修改需求后请使用新的步骤编号。")
            return row

        row = previous()
        if row:
            return json.loads(row["receipt"]) if preview else resume(db, row)
        if location == "local":
            local = dict(model=f"Qwen3.5-{model_size.upper()}", reason=reason, charge_cny="0")
            if preview:
                return dict(local, status="preview")
            try:
                with redirect_stdout(sys.stderr):
                    answer = LocalModel(model_size).generate_step(messages)
                if not answer.strip():
                    raise ValueError("本地回复为空")
                return dict(local, status="completed", answer=answer)
            except (ImportError, OSError, RuntimeError, ValueError, KeyError) as exc:
                reason = f"本地执行失败（{type(exc).__name__}），转交同能力模型。"
        db.execute("BEGIN IMMEDIATE")
        row = previous()
        if row:
            db.rollback()
            return json.loads(row["receipt"]) if preview else resume(db, row)
        if not preview:
            settings = api_settings()
            if paused(db, settings):
                return quota_stop()
        choice, reserved, entry, month = select_model(step, cfg, quotes, messages, db, limit, preview,
                                                       relay_only=relay_only)
        selection = "已匹配 Seedance 视频生成接口。" if step["role"] == "video" else choice.reason
        if step["role"] == "image" and reserved is None:
            selection = "按图片用途选择可用模型，生成后按返回用量估算费用。"
        receipt = dict(model=choice.model, reason=reason + selection,
                       reserve_cny=None if reserved is None else str(Decimal(reserved) / MICRO))
        if preview:
            return dict(receipt, status="preview")
        receipt.update(status="unconfirmed", charge_cny=receipt["reserve_cny"],
                       billing="等待中转站账单" if reserved is None else "按估算暂计",
                       message="已登记派发，结果尚未确认。请核对中转站记录，重复执行本步骤不会重新提交。")
        db.execute("INSERT INTO dispatch VALUES(?,?,?,?,?,?,?,?)",
                   (*ids, fingerprint, month, choice.model, reserved, "unconfirmed", json.dumps(receipt)))
        db.commit()
        try:
            if step["role"] == "video":
                data = video_api(settings, choice.model, body=dict(model=choice.model, prompt=step["task"],
                                 seconds=str(step.get("seconds", 4))))
                job = data.get("id")
                if not isinstance(job, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", job):
                    raise ValueError("提交响应缺少有效的视频编号")
                receipt.update(status="video_pending", video_id=job, output_rate=str(entry[2]) if entry[2] is not None else None)
            else:
                messages[0]["content"] += "\n" + choice.guide + "\n" + choice.verification
                answer, usage = send_step(settings, choice.model, messages, limit, role=step["role"])
                receipt.update(image_result(answer, state) if isinstance(answer, GeneratedImage) else {"answer": answer})
                receipt["status"] = "completed"
                if usage is not None and entry[1] is not None and entry[2] is not None:
                    receipt.update(charge_cny=str(cost(entry, *usage)), billing="按返回用量估算", usage=usage)
            del receipt["message"]
        except RelayHTTPError as exc:
            if exc.quota_exhausted:
                with db:
                    pause_key(db, settings)
                    db.execute("DELETE FROM dispatch WHERE run=? AND step=?", ids)
                return quota_stop(model=choice.model, detail=str(exc), charge_cny="0")
            if exc.status in {400, 401, 403, 404, 422, 429}:
                receipt.update(status="rejected", charge_cny="0", billing="请求被拒，已释放预留", message=str(exc))
            else:
                receipt["message"] += " " + str(exc)
        except Exception as exc:
            receipt["message"] += " " + str(exc).replace(settings[1], "••••")
        charge = receipt.get("charge_cny")
        return save(db, ids, receipt["status"], receipt, units(charge) if charge is not None else None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["preview", "execute", "status"])
    parser.add_argument("request", type=Path, nargs="?")
    args = parser.parse_args()
    cfg = read(HERE / "settings.json")
    prices = read(HERE / "prices.json")
    if args.action == "status":
        return dict(local_model=cfg["local_model"], key_configured=bool(babelark_key()),
                    task_budget_cny=cfg.get("task_budget_cny"), price_date=prices["date"], models=list(prices["quotes"]))
    if not args.request:
        parser.error("需要一个 UTF-8 JSON 步骤文件")
    return dispatch(read(args.request), cfg, prices["quotes"], STATE, args.action == "preview")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except Exception as error:
        print(json.dumps(dict(status="error", message=str(error)), ensure_ascii=False))
        sys.exit(1)
