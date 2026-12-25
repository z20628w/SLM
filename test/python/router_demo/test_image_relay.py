"""覆盖真实图片请求格式、预算、用量与安全的结果传递。"""
import base64
from contextlib import redirect_stdout
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO, StringIO
import json
from threading import Thread
import unittest
from unittest.mock import Mock, patch

from demo import execute, parse_catalog, validate_relay
from image_relay import image_from_response, image_usage, unsupported_image_output


MODEL = "gpt-image-2.6-flare"
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lmWYAAAAASUVORK5CYII="
IMAGE = dict(role="image", task="生成人物图", intent="concept_image", deps=[])


class ImageRelayTest(unittest.TestCase):
    def setUp(self):
        self.catalog = parse_catalog([dict(id=MODEL, roles=["image"], input_per_million=10,
                                          output_per_million=40, image_reserve_cny="0.13")])
        self.events = []
        self.local = Mock()

    def run_plan(self, mode, settings=None, budget="0.13", plan=None):
        self.events.clear()
        with redirect_stdout(StringIO()) as logs:
            execute([IMAGE] if plan is None else plan, "生成一张人物图，保留衣着和构图细节。",
                    self.catalog, self.local, mode, settings, Decimal(budget),
                    lambda kind, **fields: self.events.append((kind, fields)), model_size="2b")
        return logs.getvalue()

    def fields(self, kind):
        return [fields for event, fields in self.events if event == kind]

    def test_animation_and_pixel_edits_stop_before_any_dispatch(self):
        plan = [dict(role="text", task="准备描述", deps=[]), IMAGE]
        for request in ("帮我画一只灵动的小鸟，需要能动，做成gif与svg两种格式",
                        "这两张图不会动啊，png也是可以制作动图的吧，弄成png动图",
                        "将刚刚生成的这张图裁剪然后拼装为一个动图", "把这张图裁剪成正方形", "画一只鸟，导出 SVG 文件"):
            for mode in ("hybrid", "relay", "preview"):
                self.events.clear()
                with self.subTest(request=request, mode=mode), patch("demo.send_step") as remote:
                    with self.assertRaisesRegex(ValueError, "派发前停止"):
                        execute(plan, request, self.catalog, self.local, mode, None, Decimal(1),
                                lambda kind, **fields: self.events.append((kind, fields)), model_size="2b")
                    remote.assert_not_called()
                    self.assertFalse(self.fields("start") or self.fields("result"))
                    self.assertEqual(self.fields("failed")[0]["total"], "0")
        self.local.generate_step.assert_not_called()
        for task in ("帮我画一只灵动的小鸟", "绘制动画风格的小鸟", "只做静态图，不要动图",
                     "在海报上写“GIF 动图”", "写一段制作 GIF 的 Python 代码"):
            self.assertIsNone(unsupported_image_output(task))

    def test_web_compatible_apis_receive_original_prompt_and_deliver_one_image(self):
        calls = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                calls.append((self.path, self.headers["Authorization"], body))
                payload = {"data": [{"b64_json": PNG}], "usage": {"input_tokens": 70, "output_tokens": 400}}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(payload).encode())

        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = Thread(target=server.serve_forever)
            thread.start()
            try:
                conf = validate_relay(f"http://127.0.0.1:{server.server_port}/v1/", "mock-token")
                for mode in ("hybrid", "relay"):
                    with self.subTest(mode=mode):
                        logs = self.run_plan(mode, conf)
                        result, = self.fields("result")
                        self.assertEqual(result["image"], {"url": "data:image/png;base64," + PNG})
                        self.assertNotIn(PNG, result["answer"] + logs)
                        self.assertEqual(result["usage"], (70, 400))
                        self.assertEqual(Decimal(result["total"]), Decimal("0.0167"))
                        self.assertFalse(result["estimated"])
            finally:
                server.shutdown()
                thread.join()
        expected = ("/v1/images/generations", "Bearer mock-token",
                    {"model": MODEL, "prompt": "生成一张人物图，保留衣着和构图细节。"})
        self.assertEqual(calls, [expected, expected])

    def test_no_network_on_preview_budget_limit_and_local_only(self):
        with patch("demo.relay_json") as remote:
            self.run_plan("preview")
            self.assertEqual(self.fields("route")[0]["estimate"], "0.13")
            for mode in ("hybrid", "relay"):
                with self.subTest(mode=mode), self.assertRaisesRegex(ValueError, "超过预算"):
                    self.run_plan(mode, budget="0.01")
                self.assertFalse(self.fields("start"))
            with self.assertRaisesRegex(ValueError, "本地模型只能处理文本"):
                self.run_plan("local")
            self.assertFalse(self.fields("start"))
            self.local.generate_step.assert_not_called()
            remote.assert_not_called()

    def test_missing_or_cached_usage_uses_reserve_and_does_not_forward_pixels(self):
        self.local.generate_step.return_value = "待查看画面"
        plan = [IMAGE, dict(role="text", task="检查画面", deps=[1])]
        for usage in (None, {"total_tokens": 90}, {"input_tokens": 75, "output_tokens": 15,
                                                  "input_tokens_details": {"cached_tokens": 10}}):
            with self.subTest(usage=usage), patch("demo.relay_json", return_value={
                    "data": [{"b64_json": PNG}], "usage": usage}):
                self.run_plan("hybrid", ("https://example.com/v1/chat/completions", "mock"), plan=plan)
                image, downstream = self.fields("result")
                self.assertTrue(image["estimated"])
                self.assertEqual(Decimal(image["total"]), Decimal("0.13"))
                self.assertNotIn("image", downstream)
                prompt = self.local.generate_step.call_args.args[0][1]["content"]
                self.assertNotIn(PNG, prompt)
                self.assertIn("仅收到生成状态", prompt)

    def test_invalid_image_after_paid_reply_is_reported_and_billed(self):
        payload = {"usage": {"prompt_tokens": 20, "completion_tokens": 100},
                   "data": [{"url": "javascript:alert(0)"}]}
        for mode in ("hybrid", "relay"):
            with self.subTest(mode=mode), patch("demo.relay_json", return_value=payload):
                with self.assertRaisesRegex(ValueError, "HTTPS"):
                    self.run_plan(mode, ("https://example.com/v1/chat/completions", "mock"))
                failed, = self.fields("failed")
                self.assertEqual(Decimal(failed["total"]), Decimal("0.0042"))
                self.assertFalse(self.fields("result"))

    def test_response_size_is_bounded_before_json_parsing(self):
        with patch("demo.build_opener") as opener, patch("demo.MAX_RESPONSE_BYTES", 100):
            opener.return_value.open.return_value = BytesIO(b"x" * 200)
            with self.assertRaisesRegex(ValueError, "过大"):
                self.run_plan("hybrid", ("https://example.com/v1/chat/completions", "mock"))
            self.assertTrue(self.fields("failed")[0]["estimated"])

    def test_image_formats_and_usage(self):
        url = "https://images.example.com/generated.png?signature=abc"
        self.assertEqual(image_from_response({"data": [{"url": url}]}).url, url)
        data_uri = "data:image/png;base64," + PNG
        self.assertEqual(image_from_response({"data": [{"b64_json": data_uri}]}).url, data_uri)
        for item in ({"url": "data:text/html;base64,abc"}, {"url": "https://user:secret@example.com/x"},
                     {"url": "https://127.0.0.1/x"}, {"b64_json": "data:image/gif;base64," + PNG},
                     {"b64_json": base64.b64encode(b"<svg></svg>").decode()}, {"b64_json": "%%%"}):
            with self.subTest(item=item), self.assertRaises(ValueError):
                image_from_response({"data": [item]})
        self.assertIsNone(image_usage({"input_tokens": 80, "output_tokens": -1}))
        self.assertIsNone(image_usage({"input_tokens": 80, "output_tokens": True}))


if __name__ == "__main__":
    unittest.main()
