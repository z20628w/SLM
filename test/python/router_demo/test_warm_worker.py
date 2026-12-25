import io
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from time import monotonic, sleep
from unittest.mock import patch

from web_run import serve_worker


class WarmWorkerTest(unittest.TestCase):
    def test_reuses_weights_only_and_redacts_error_for_each_request(self):
        seen = []

        def run(data, publish, get_local):
            model, reused = get_local(data["planner"])
            seen.append((model, data["task"], data.get("history")))
            if data["task"] == "失败":
                raise ValueError("测试错误 " + data["key"])
            publish("result", reused=reused)

        requests = [
            {"planner": "2b", "task": "第一轮", "history": ["私有对话"]},
            {"planner": "2b", "task": "失败", "key": "fixture-only"},
            {"planner": "2b", "task": "另一会话"},
        ]
        source = io.StringIO("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in requests))
        output = io.StringIO()
        with patch("sys.stdin", source), patch("sys.stdout", output), \
                patch("web_run.LocalModel") as constructor, patch("web_run.run", side_effect=run):
            serve_worker("2b")
        constructor.assert_called_once_with("2b")
        self.assertIs(seen[0][0], seen[2][0])
        self.assertIsNone(seen[2][2])
        frames = output.getvalue().strip().split("\n\n")
        self.assertEqual([json.loads(frame) for frame in frames], [
            {"type": "result", "reused": False}, {"type": "error", "message": "测试错误 ••••"},
            {"type": "result", "reused": True},
        ])

    def check_windows_shutdown(self, *, stop_owner, probe_numpy):
        import _winapi
        script = """import os, sys, time, web_run
from pathlib import Path
def pretend_run(raw, stream, get_local):
    if sys.argv[3] == 'numpy':
        import numpy
    Path(sys.argv[2]).write_text(str(os.getpid()))
    time.sleep(60)
web_run.serve_request = pretend_run
web_run.watch_worker_owner(int(sys.argv[1]))
web_run.serve_worker('2b')
"""
        with tempfile.TemporaryDirectory() as folder, \
                subprocess.Popen([sys._base_executable, "-B", "-c", "import time; time.sleep(60)"]) as owner:
            ready = Path(folder) / "ready"
            with subprocess.Popen([sys.executable, "-B", "-u", "-c", script, str(owner.pid), str(ready),
                                   "numpy" if probe_numpy else ""], cwd=Path(__file__).parent,
                                  stdin=subprocess.PIPE) as launcher:
                try:
                    launcher.stdin.write(b"{}\n")
                    launcher.stdin.flush()
                    deadline = monotonic() + 8
                    while not (ready.exists() and ready.stat().st_size):
                        self.assertLess(monotonic(), deadline, "真实工作进程未完成初始化")
                        self.assertIsNone(launcher.poll())
                        sleep(0.03)
                    actual = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, int(ready.read_text()))
                    try:
                        (owner if stop_owner else launcher).kill()
                        self.assertEqual(_winapi.WaitForSingleObject(actual, 5000), _winapi.WAIT_OBJECT_0)
                    finally:
                        _winapi.CloseHandle(actual)
                finally:
                    owner.kill()
                    if launcher.poll() is None:
                        launcher.kill()

    @unittest.skipUnless(os.name == "nt" and importlib.util.find_spec("numpy"), "仅在已装 NumPy 的 Windows 环境验证")
    def test_numpy_import_with_open_stdin_then_server_exit(self):
        self.check_windows_shutdown(stop_owner=True, probe_numpy=True)

    @unittest.skipUnless(os.name == "nt", "Windows 虚拟环境启动器")
    def test_launcher_termination_releases_busy_python(self):
        self.check_windows_shutdown(stop_owner=False, probe_numpy=False)
