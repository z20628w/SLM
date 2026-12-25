"""从标准输入读取一次页面请求，以逐行 JSON 输出运行事件。"""
from contextlib import redirect_stdout
import json
import sys
from time import monotonic

from conversation import direct_chat_history, resolve_followup, resume_local_image, validate_history
from demo import LocalModel, amount, execute, parse_catalog, validate_relay
from document_draft import plan_task
from hybrid_policy import hybrid_route


def request_catalog(data):
    rows = data.get("catalog", [])
    if "relayModelIds" not in data:
        return parse_catalog(rows, allow_empty=data["mode"] != "relay")
    ids = data["relayModelIds"]
    if not isinstance(ids, list) or not ids or not all(isinstance(name, str) and name.strip() for name in ids):
        raise ValueError("请至少勾选一个有效的中转模型，或切回自动分配")
    selected = set(ids)
    if len(selected) != len(ids):
        raise ValueError("手动选择的模型 ID 不能重复")
    if not isinstance(rows, list):
        raise ValueError("模型价目表必须是数组")
    chosen = [row for row in rows if isinstance(row, dict) and isinstance(row.get("id"), str) and row["id"] in selected]
    missing = selected.difference(row["id"] for row in chosen)
    if missing:
        raise ValueError("所选中转模型已不在当前目录，请重新选择：" + "、".join(sorted(missing)))
    return parse_catalog(chosen)


def run(data, emit, get_local=None):
    task, model, mode = data["task"], data["planner"], data["mode"]
    if not isinstance(task, str) or not 1 <= len(task.strip()) <= 4000:
        raise ValueError("请输入 1 到 4000 字的任务")
    if model not in ("0.8b", "2b", "4b") or mode not in ("relay", "local", "preview", "hybrid"):
        raise ValueError("规划模型或执行方式无效")
    manual_selection = "relayModelIds" in data
    if manual_selection and mode not in ("relay", "hybrid"):
        raise ValueError("仅混合执行和中转站执行支持手动选择中转模型")
    history = validate_history(data.get("history", []))
    pending = resume_local_image(task, history, mode)
    if pending:
        task, history = pending
        emit("phase", message="正在接续上次未派发的图片任务")
    budget = amount(data["budget"])
    if mode == "hybrid":
        def catalog():
            return request_catalog(data)
        def settings():
            if not data.get("baseUrl") or not data.get("key"):
                raise ValueError("本步需要中转模型，请在「中转站与模型」填写 API 根地址和密钥")
            return validate_relay(data["baseUrl"], data["key"])
    else:
        catalog = request_catalog(data)
        settings = None
    if mode == "relay":
        if any(name.startswith("demo-") for name in catalog):
            raise ValueError("请把示例模型 ID 换成中转站的真实模型 ID")
        settings = validate_relay(data["baseUrl"], data["key"])
    if get_local is None:
        emit("phase", message="正在加载本地模型")
    loading = monotonic()
    local, reused = get_local(model) if get_local else (LocalModel(model), False)
    emit("modelReady", loadSeconds=round(monotonic() - loading, 3), reused=reused)
    started = monotonic()
    direct_history = direct_chat_history(local, task, history) if not pending and mode in ("local", "hybrid") else None
    if direct_history is not None:
        emit("phase", message="本地模型正在直接回答")
        # 本地对话可以参考当前会话的全部短期记忆。分类器选的轮次只用于限制改派时对外发送的材料。
        relevant_history = history
        plan = [dict(role="text", task=task, deps=[], intent="routine", complexity="routine", scope="narrow", directReply=True)]
        document = None
    else:
        if history:
            emit("phase", message="本地模型正在查找本轮需要的对话内容")
        planning_task, relevant_history = resolve_followup(local, task, history)
        emit("phase", message="本地模型正在拆解任务")
        plan, document = plan_task(local, planning_task)
    display_steps = plan
    if mode in ("preview", "hybrid"):
        display_steps = []
        for step in plan:
            executor, reason = hybrid_route(step, model)
            display_steps.append(dict(step, hybridExecutor=executor, hybridReason=reason))
    emit("plan", steps=display_steps, planningSeconds=round(monotonic() - started, 2),
         **({"directReply": True} if direct_history is not None else {}), **({"document": document} if document else {}))
    for step in plan:
        if mode == "relay" and not manual_selection and not any(step["role"] in row[0] for row in catalog.values()):
            raise ValueError(f"模型清单缺少 {step['role']} 能力")
    execution_started = monotonic()
    execute(plan, task, catalog, local, mode, settings, budget, emit, document=document, model_size=model,
            history=relevant_history, fallback_history=direct_history, manual_selection=manual_selection)
    emit("complete", **({"replySeconds": round(monotonic() - execution_started, 3)} if direct_history is not None else {}))


def serve_request(raw, stream, get_local=None):
    def publish(event, **fields):
        print(json.dumps({"type": event, **fields}, ensure_ascii=False), file=stream, flush=True)

    data = {}
    try:
        data = json.loads(raw)
        with redirect_stdout(sys.stderr):
            if data.get("operation") == "prepare" and get_local:
                _, reused = get_local(data["planner"])
                publish("modelReady", reused=reused, model=data["planner"])
            else:
                run(data, publish, get_local)
    except Exception as exc:
        message = str(exc)
        key = data.get("key") if isinstance(data, dict) else None
        if isinstance(key, str) and key:
            message = message.replace(key, "••••")
        publish("error", message=message or "执行失败")


def watch_worker_owner(server_pid):
    import os
    from threading import Thread

    parent_pid = os.getppid()
    if os.name == "nt":
        # 等待 Node 和可能存在的虚拟环境启动器。这里仅等待内核句柄，
        # 后台线程读取 CRT 管道会阻塞 NumPy / PyTorch 的 DLL 初始化。
        import _winapi
        handles = [_winapi.OpenProcess(_winapi.SYNCHRONIZE, False, pid)
                   for pid in {parent_pid, server_pid}]

        def wait_owner():
            try:
                _winapi.WaitForMultipleObjects(handles, False, _winapi.INFINITE)
            finally:
                os._exit(0)
    else:
        from time import sleep

        def wait_owner():
            while os.getppid() == parent_pid:
                if server_pid != parent_pid:
                    try:
                        os.kill(server_pid, 0)
                    except ProcessLookupError:
                        break
                sleep(1)
            os._exit(0)

    Thread(target=wait_owner, daemon=True).start()


def serve_worker(model_key):
    # 一个进程只持有一份权重。请求与会话材料都位于 serve_request 的局部作用域。
    cached = None

    def get_local(key):
        nonlocal cached
        if key != model_key:
            raise ValueError("请求的型号与当前本地进程不匹配")
        reused = cached is not None
        if not reused:
            cached = LocalModel(key)
        return cached, reused

    while True:
        raw = sys.stdin.readline()
        if not raw:
            break
        serve_request(raw, sys.stdout, get_local)
        del raw
        # 单独的空行结束本次请求。正常事件使用单行 JSON，正文中的换行已转义。
        print(flush=True)


if __name__ == "__main__":
    if len(sys.argv) in (3, 4) and sys.argv[1] == "--worker":
        from os import getppid
        watch_worker_owner(int(sys.argv[3]) if len(sys.argv) == 4 else getppid())
        serve_worker(sys.argv[2])
    else:
        serve_request(sys.stdin.read(), sys.stdout)
