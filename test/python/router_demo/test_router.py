"""用本机 HTTP 替身验证真实请求格式、费用选择、并发与结果传递。"""
import io
import json
import unittest
from unittest.mock import Mock, patch
from contextlib import redirect_stdout
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Barrier, Thread

from demo import execute, parse_catalog, route
from planner import LocalOutputLimit, validate


def sample_catalog():
    return parse_catalog([
        dict(id="demo-text", roles=["text"], input_per_million=0.5, output_per_million=1.5),
        dict(id="demo-code", roles=["code", "text"], input_per_million=2, output_per_million=6),
        dict(id="demo-reason", roles=["analysis", "code", "text"], input_per_million=6, output_per_million=18),
    ])


class RouterTest(unittest.TestCase):
    def test_local_truncation_preserves_draft_and_stops_dependents(self):
        local = Mock()
        local.generate_step.side_effect = LocalOutputLimit("第一章的草稿", 4096)
        events = []
        plan = [dict(role="text", task="起草文档", deps=[]),
                dict(role="text", task="根据文档写摘要", deps=[1])]
        with redirect_stdout(io.StringIO()), self.assertRaises(LocalOutputLimit):
            execute(plan, "写一份文档和摘要", sample_catalog(), local, "local", None, Decimal(0),
                    lambda kind, **fields: events.append((kind, fields)))
        self.assertEqual([kind for kind, _ in events], ["route", "start", "failed"])
        self.assertEqual(events[-1][1]["partialAnswer"], "第一章的草稿")
        self.assertEqual(events[-1][1]["outputLimit"], 4096)
        local.generate_step.assert_called_once()

    def test_invalid_dependency(self):
        with self.assertRaises(ValueError):
            validate([{"id": "A", "role": "text", "task": "翻译", "deps": ["A"]}])

    def test_price_and_capability(self):
        catalog = {"低输出价": (["text"], 2, 1), "低输入价": (["text"], 1, 3),
                   "其他能力": (["code"], 0, 0)}
        self.assertEqual(route(catalog, "text", [{"content": "短"}])[1], "低输出价")
        self.assertEqual(route(catalog, "text", [{"content": "长" * 1000}])[1], "低输入价")

    def test_budget_before_send(self):
        with redirect_stdout(io.StringIO()), self.assertRaisesRegex(ValueError, "超过预算"):
            execute([dict(role="text", task="提取", deps=[])], "材料", sample_catalog(),
                    None, "relay", None, Decimal(0))

    def test_failed_batch_preserves_completed_estimate(self):
        events = []
        def emit(event, **fields):
            events.append((event, fields))

        def reply(settings, name, messages):
            if name == "demo-code":
                raise ValueError("中转站超时")
            return "提取结果", None

        plan = [dict(role="text", task="提取", deps=[]), dict(role="code", task="编程", deps=[]),
                dict(role="analysis", task="综合", deps=[1, 2])]
        with patch("demo.relay", side_effect=reply), redirect_stdout(io.StringIO()), self.assertRaises(ValueError):
            execute(plan, "材料", sample_catalog(), None, "relay", None, Decimal(1), emit)
        self.assertEqual([fields["number"] for kind, fields in events if kind == "failed"], [2])
        results = [fields for kind, fields in events if kind == "result"]
        self.assertEqual(len(results), 1)
        self.assertTrue(results[0]["estimated"])
        self.assertGreater(Decimal(results[0]["total"]), 0)
        self.assertFalse(any(fields.get("number") == 3 for _, fields in events))

    def test_relay_parallel_then_merge(self):
        requests = {}
        first_wave = Barrier(2, timeout=5)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                name = data["model"]
                requests[name] = (self.path, self.headers["Authorization"], data)
                if name != "demo-reason":
                    first_wave.wait()
                body = json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": name}}],
                                   "usage": {"prompt_tokens": 30, "completion_tokens": 10}}).encode()
                self.send_response(200)
                self.end_headers()
                self.wfile.write(body)

        plan = [dict(role="text", task="提取", deps=[]), dict(role="code", task="编程", deps=[]),
                dict(role="analysis", task="综合", deps=[1, 2])]
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = Thread(target=server.serve_forever)
            thread.start()
            try:
                url = f"http://127.0.0.1:{server.server_port}/v1/chat/completions"
                with redirect_stdout(io.StringIO()) as output:
                    execute(plan, "材料", sample_catalog(), None, "relay", (url, "local-test"), Decimal(1))
            finally:
                server.shutdown()
                thread.join()
        self.assertIn("¥0.000510", output.getvalue())
        path, auth, data = requests["demo-reason"]
        self.assertEqual((path, auth), ("/v1/chat/completions", "Bearer local-test"))
        self.assertIn('{"1": "demo-text", "2": "demo-code"}', data["messages"][1]["content"])


if __name__ == "__main__":
    unittest.main()
