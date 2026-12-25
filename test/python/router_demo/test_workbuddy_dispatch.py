"""通过本机 HTTP 替身验证工作台子任务的派发、计费与重试。"""
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / ".codebuddy/skills/slm-team"))
import dispatch as router


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, data, status=200):
        self.send_response(status)
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

    def rejected(self):
        if self.server.reject:
            status, error = self.server.reject
            self.reply({"error": error}, status)
            return True
        return False

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append((self.path, body))
        if self.rejected():
            return
        if self.path == "/v1/chat/completions":
            self.reply({"choices": [{"message": {"content": "已完成"}}],
                        "usage": {"prompt_tokens": 20, "completion_tokens": 5}})
        elif self.path == "/v1/images/generations":
            self.reply({"data": [{"url": "https://cdn.example.org/bird.png"}]})
        elif self.path == "/v1/videos":
            self.reply({"id": "vid_123", "status": "queued"})
        else:
            self.reply({}, 404)

    def do_GET(self):
        self.server.calls.append((self.path, None))
        if self.rejected():
            return
        if self.path == "/v1/videos/vid_123":
            self.reply({"status": "completed", "metadata": {"url": "https://cdn.example.org/bird.mp4"},
                        "usage": {"completion_tokens": 123}})
        else:
            self.reply({}, 404)


class WorkBuddyDispatch(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.cfg = {"local_model": "2b", "task_budget_cny": 30, "image_reserve_cny": 10,
                    "video_reserve_cny": 12}
        self.quotes = router.read(router.HERE / "prices.json")["quotes"]
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.calls = []
        self.server.reject = False
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        settings = (f"http://127.0.0.1:{self.server.server_port}/v1/chat/completions", "test-key")
        self.enterContext(patch.object(router, "api_settings", return_value=settings))

    def call(self, role, intent, step="a", **extra):
        data = dict(run="test-workbuddy", step=step, role=role, intent=intent, task="交付此步骤")
        return router.dispatch(dict(data, **extra), self.cfg, self.quotes, self.state)

    def test_all_models_reach_their_own_endpoint(self):
        cases = [
            ("analysis", "design", "claude-fable-5-2-dev"),
            ("analysis", "diagnosis", "claude-opus-5-5-dev"),
            ("code", "review", "claude-sonnet-5-5-dev"),
            ("text", "batch", "deepseek-v4-1-flash-261017"),
            ("image", "concept_image", "gpt-image-2.6-flare"),
            ("image", "marketing_image", "gpt-image-2.6-sunburst"),
            ("video", "video", "doubao-seedance-2-5-260628"),
        ]
        self.cfg["task_budget_cny"] = 100
        with patch.object(router, "LocalModel", side_effect=RuntimeError("测试本地失败后的改派")):
            for index, (role, intent, model) in enumerate(cases):
                result = self.call(role, intent, str(index))
                self.assertEqual(result["model"], model)
                self.assertEqual(self.server.calls[-1][1]["model"], model)
                self.assertEqual(result["status"], "video_pending" if role == "video" else "completed")
        self.assertEqual(self.call("video", "video", "6")["video_url"], "https://cdn.example.org/bird.mp4")
        self.assertEqual(self.call("video", "video", "6")["status"], "completed")
        self.assertEqual(len(self.server.calls), 8)

    def test_quota_retry_and_task_budget(self):
        self.cfg["monthly_limits_cny"] = {"gpt-image-2.6-flare": 0}
        self.cfg["task_budget_cny"] = 10
        task = {"task": "帮我画一直灵动的小鸟"}
        first = self.call("text", "routine", **task)
        self.assertEqual(first["model"], "gpt-image-2.6-sunburst")
        self.assertEqual(self.call("text", "routine", **task)["image_url"], first["image_url"])
        with self.assertRaisesRegex(ValueError, "预算"):
            self.call("image", "concept_image", "second")
        self.assertEqual(len(self.server.calls), 1)

    def test_denied_releases_reservation(self):
        self.server.reject = 403, {"message": "denied"}
        self.assertEqual(self.call("image", "concept_image")["status"], "rejected")
        with closing(router.open_ledger(self.state)) as db:
            self.assertEqual(db.execute("SELECT charge FROM dispatch").fetchone()[0], 0)

    def test_key_only_and_quota_reset(self):
        self.cfg = router.read(router.HERE / "settings.json")
        self.assertIsNone(self.cfg.get("task_budget_cny"))
        self.server.reject = 429, {"code": "insufficient_quota"}
        with patch.object(router, "quota_day", return_value="2026-12-09"):
            self.assertEqual(self.call("analysis", "design")["status"], "quota_exhausted")
            self.server.reject = False
            self.assertEqual(self.call("image", "concept_image", run="another")["status"], "quota_exhausted")
            with patch.object(router, "LocalModel") as local:
                local.return_value.generate_step.return_value = "本地结果"
                self.assertEqual(self.call("text", "routine", "local")["answer"], "本地结果")
            self.assertEqual(len(self.server.calls), 1)
        with patch.object(router, "quota_day", return_value="2026-12-10"):
            self.assertEqual(self.call("analysis", "design")["status"], "completed")
            self.assertIsNone(self.call("image", "concept_image", "pic")["charge_cny"])
            video = self.call("video", "video", "film")
            self.assertEqual(video["status"], "video_pending")
            self.server.reject = 403, {"message": "该令牌额度已用尽"}
            self.assertEqual(self.call("video", "video", "film")["video_id"], video["video_id"])
            self.assertEqual(self.call("video", "video", "film")["status"], "quota_exhausted")
        with patch.object(router, "quota_day", return_value="2026-12-11"):
            self.server.reject = False
            self.assertEqual(self.call("video", "video", "film")["status"], "completed")
            self.assertEqual(sum(path == "/v1/videos" for path, _ in self.server.calls), 1)

    def test_rate_limit_does_not_pause_key(self):
        self.server.reject = 429, {"code": "rate_limit_exceeded", "message": "Too many requests"}
        self.assertEqual(self.call("analysis", "design")["status"], "rejected")
        self.server.reject = False
        self.assertEqual(self.call("analysis", "design", "second")["status"], "completed")

    def test_cli_worker_sends_routine_step_directly_to_relay(self):
        step = dict(run="cli-worker", step="extract", role="text", intent="batch", task="提取名称")
        with patch.object(router, "LocalModel", side_effect=AssertionError("CLI 应只调用中转站")):
            receipt = router.dispatch(step, {}, self.quotes, self.state, relay_only=True)
        self.assertEqual(receipt["status"], "completed")
        self.assertEqual(self.server.calls[0][1]["model"], "deepseek-v4-1-flash-261017")

    def test_cli_premium_steps_need_a_specific_reason_and_matching_scope(self):
        cases = [
            ("text", "longform", "routine", "narrow", "", "deepseek-v4-1-flash-261017"),
            ("code", "review", "routine", "narrow", "", "deepseek-v4-1-flash-261017"),
            ("analysis", "diagnosis", "routine", "narrow", "", "deepseek-v4-1-flash-261017"),
            ("analysis", "design", "complex", "broad", "", "claude-sonnet-5-5-dev"),
            ("text", "longform", "complex", "narrow", "单章改写", "claude-sonnet-5-5-dev"),
            ("analysis", "diagnosis", "complex", "narrow", "并发日志与复现结果矛盾", "claude-opus-5-5-dev"),
            ("code", "review", "complex", "broad", "跨模块状态一致性", "claude-opus-5-5-dev"),
            ("analysis", "design", "complex", "broad", "跨平台延迟和成本约束冲突", "claude-fable-5-2-dev"),
        ]
        for index, (role, intent, complexity, scope, why, expected) in enumerate(cases):
            with self.subTest(role=role, intent=intent, reason=why):
                step = dict(run="cli-routes", step=str(index), role=role, intent=intent, task="核对路由",
                            complexity=complexity, scope=scope, escalation_reason=why)
                preview = router.dispatch(step, {}, self.quotes, self.state, preview=True, relay_only=True)
                self.assertEqual(preview["model"], expected)
                result = router.dispatch(step, {}, self.quotes, self.state, relay_only=True)
                self.assertEqual(result["model"], expected)
                self.assertEqual(self.server.calls[-1][1]["model"], expected)
                if expected.startswith(("claude-fable", "claude-opus")):
                    self.assertIn(why, result["reason"])
        self.assertEqual(len(self.server.calls), len(cases))

    def test_cli_routine_cost_comparison_and_limits(self):
        step = dict(run="cli-economy", step="one", role="code", intent="review", task="审查一个函数")
        deepseek, sonnet = "deepseek-v4-1-flash-261017", "claude-sonnet-5-5-dev"
        self.quotes[sonnet] = dict(kind="token", input=0.01, output=0.01)
        cfg = {"monthly_limits_cny": {}}
        self.assertEqual(router.dispatch(step, cfg, self.quotes, self.state, True, relay_only=True)["model"], sonnet)
        cfg["monthly_limits_cny"][sonnet] = 0
        self.assertEqual(router.dispatch(step, cfg, self.quotes, self.state, True, relay_only=True)["model"], deepseek)
        cfg["monthly_limits_cny"][deepseek] = 0
        with self.assertRaisesRegex(ValueError, "额度"):
            router.dispatch(step, cfg, self.quotes, self.state, relay_only=True)
        self.assertEqual(self.server.calls, [])


if __name__ == "__main__":
    unittest.main()
