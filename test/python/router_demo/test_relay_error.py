"""中转拒绝请求时，错误记录应保留诊断线索并隐藏凭证。"""
from contextlib import redirect_stdout
from decimal import Decimal
from email.message import Message
from io import BytesIO, StringIO
import json
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from demo import execute, parse_catalog
from relay_error import MAX_ERROR_BYTES, relay_http_error


MODEL = "gpt-image-2.6"
KEY = "private-test-value"
URL = "https://example.invalid/v1/images/generations"


def denied(body, content_type="application/json", **headers):
    headers["Content-Type"] = content_type
    response_headers = Message()
    for name, value in headers.items():
        response_headers[name] = value
    return HTTPError(URL, 403, "Forbidden", response_headers, BytesIO(body))


class RelayErrorTest(unittest.TestCase):
    def test_upstream_permission_message_survives_cli_and_failed_event(self):
        payload = {"error": {"code": "model_not_allowed",
                             "message": "This group cannot use the image model. Bearer " + KEY}}
        row = {"id": MODEL, "roles": ["image"], "input_per_million": 1, "output_per_million": 1,
               "image_reserve_cny": 10}
        plan = [{"role": "image", "task": "生成图片", "intent": "concept_image", "deps": []}]
        for mode in ("relay", "hybrid"):
            with self.subTest(mode=mode), patch("demo.build_opener") as opener, redirect_stdout(StringIO()):
                open_request = opener.return_value.open
                open_request.side_effect = denied(json.dumps(payload).encode(), **{"X-OneAPI-Request-ID": "req-123"})
                events = []
                with self.assertRaises(ValueError) as caught:
                    execute(plan, "生成图片", parse_catalog([row]), Mock(), mode,
                            ("https://example.invalid/v1/chat/completions", KEY), Decimal(100),
                            lambda kind, **data: events.append((kind, data)), model_size="2b")
                open_request.assert_called_once()
                failed, = [data for kind, data in events if kind == "failed"]
                for msg in (failed["message"], str(caught.exception)):
                    self.assertIn("HTTP 403", msg)
                    self.assertIn("This group cannot use the image model", msg)
                    self.assertIn("model_not_allowed", msg)
                    self.assertIn("req-123", msg)
                    self.assertNotIn(KEY, msg)

    def test_plain_text_redaction(self):
        body = (f"Group denied. {KEY} sk-otherToken Bearer other-secret\n"
                "Debug https://storage.example/result?sig=signed-secret\n"
                "Set-Cookie: sid=private-session").encode()
        msg = relay_http_error(denied(body, "text/plain"), MODEL, KEY)
        self.assertIn("Group denied", msg)
        for hidden in (KEY, "otherToken", "other-secret", "signed-secret", "private-session"):
            self.assertNotIn(hidden, msg)

    def test_html_large_and_empty_responses_only_surface_available_metadata(self):
        for body, content_type in ((b"<html>internal-page</html>", "text/html"),
                                   (b"internal-page" * MAX_ERROR_BYTES, "text/plain"),
                                   (b"", "application/json")):
            with self.subTest(content_type=content_type):
                failure = denied(body, content_type, **{"X-Request-Id": "req-client"})
                msg = relay_http_error(failure, MODEL, KEY)
                self.assertIn("req-client", msg)
                self.assertIn("模型访问权限", msg)
                self.assertNotIn("internal-page", msg)
                self.assertLessEqual(failure.fp.tell(), MAX_ERROR_BYTES + 1)


if __name__ == "__main__":
    unittest.main()
