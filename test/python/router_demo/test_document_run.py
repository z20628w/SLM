"""覆盖分章顺序、长文计费和半途停止后的交付边界。"""
import unittest
from contextlib import redirect_stdout
from decimal import Decimal
from io import StringIO
from unittest.mock import Mock, patch

from demo import CHAPTER_RELAY_OUTPUT_LIMIT, execute, parse_catalog
from document_draft import plan_task
from planner import LocalOutputLimit


class DocumentRunTest(unittest.TestCase):
    def setUp(self):
        self.local = Mock()
        self.request = "写一份指南"
        directory = {"title": "产品指南", "brief": "桌面端", "chapters": ["概述", "验收"]}
        with patch("document_draft.plan_document", return_value=directory):
            self.plan, self.document = plan_task(self.local, self.request)
        self.catalog = parse_catalog([dict(id="writer", roles=["text"], input_per_million=1,
                                           output_per_million=1)])
        self.events = []

    def run_mode(self, mode, budget=1):
        with redirect_stdout(StringIO()):
            execute(self.plan, self.request, self.catalog, self.local, mode, None, Decimal(budget),
                    lambda kind, **data: self.events.append((kind, data)), document=self.document)

    def test_preview_only_returns_routes(self):
        self.run_mode("preview")
        self.assertEqual([kind for kind, _ in self.events], ["route", "route"])
        self.local.generate_step.assert_not_called()

    def test_local_order_and_final_text(self):
        self.local.generate_step.side_effect = ["## 概述\n\n正文甲", "正文乙"]
        self.run_mode("local")
        first, second = (call.args[0][1]["content"] for call in self.local.generate_step.call_args_list)
        self.assertIn("桌面端", first)
        self.assertIn("验收", first)
        self.assertIn("正文甲", second)
        self.assertEqual(self.events[-1][1]["content"], "# 产品指南\n\n## 概述\n\n正文甲\n\n## 验收\n\n正文乙\n")

    def test_partial_is_separate_from_complete_document(self):
        self.local.generate_step.side_effect = ["完整第一章", LocalOutputLimit("第二章草稿", 4096)]
        with self.assertRaises(LocalOutputLimit):
            self.run_mode("local")
        completed = [row["answer"] for kind, row in self.events if kind == "result"]
        self.assertEqual(completed, ["完整第一章"])
        self.assertEqual(self.events[-1][1]["partialAnswer"], "第二章草稿")
        self.assertNotIn("documentResult", [kind for kind, _ in self.events])

    def test_relay_uses_chapter_quote_and_bills_unusable_body(self):
        with patch("demo.relay", side_effect=[("正文甲", (30, 10)), ("## 验收", (30, 20))]) as relay:
            with self.assertRaisesRegex(ValueError, "缺少正文"):
                self.run_mode("relay")
        self.assertEqual(relay.call_args.kwargs["output_limit"], CHAPTER_RELAY_OUTPUT_LIMIT)
        routed = self.events[0][1]
        messages = relay.call_args_list[0].args[2]
        bytes_in = sum(len(m["content"].encode()) for m in messages)
        self.assertEqual(Decimal(routed["estimate"]), Decimal(64 + bytes_in + CHAPTER_RELAY_OUTPUT_LIMIT) / 1_000_000)
        self.assertEqual(self.events[-1][0], "failed")
        self.assertEqual(Decimal(self.events[-1][1]["total"]), Decimal("0.000090"))

    def test_chapter_over_budget_is_rejected_before_sending(self):
        with patch("demo.relay") as relay, self.assertRaisesRegex(ValueError, "超过预算"):
            self.run_mode("relay", "0.001")
        relay.assert_not_called()


if __name__ == "__main__":
    unittest.main()
