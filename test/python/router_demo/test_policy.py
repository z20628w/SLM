"""验证已登记模型在相同角色、不同任务上下文下的选择和预算边界。"""
import unittest
from contextlib import redirect_stdout
from decimal import Decimal
from io import StringIO
from unittest.mock import Mock, patch

from demo import EXAMPLE, execute, parse_catalog, read_catalog
from policy import choose


def step(role, intent, scope="narrow", complexity="routine", deps=None):
    return dict(role=role, task="交付成果", intent=intent, scope=scope, complexity=complexity, deps=deps or [])


class PolicyTest(unittest.TestCase):
    def setUp(self):
        self.catalog = read_catalog(EXAMPLE)

    def selected(self, task):
        choice = choose(self.catalog, task, [], 480)
        return self.catalog[choice.model][3]

    def test_task_fit_beats_cheapest_in_other_tier(self):
        self.catalog = parse_catalog([
            dict(id="日常开发", profile="sonnet", roles=["code"], input_per_million=5, output_per_million=5),
            dict(id="日常编程", profile="deepseek", roles=["code"], input_per_million=1, output_per_million=1),
            dict(id="复杂排错", profile="opus", roles=["code"], input_per_million=10, output_per_million=10)])
        self.assertEqual(self.selected(step("code", "routine")), "deepseek")
        self.assertEqual(self.selected(step("code", "review")), "sonnet")
        self.assertEqual(self.selected(step("code", "review", "broad")), "opus")
        self.assertEqual(self.selected(step("code", "diagnosis")), "opus")

    def test_specialties(self):
        self.assertEqual(self.selected(step("analysis", "review", complexity="complex")), "opus")
        cases = [("analysis", "design", "fable"), ("text", "longform", "fable"),
                 ("text", "batch", "deepseek"), ("image", "concept_image", "flare"),
                 ("image", "marketing_image", "sunburst"), ("video", "video", "seedance")]
        for role, intent, expected in cases:
            with self.subTest(intent=intent):
                self.assertEqual(self.selected(step(role, intent)), expected)

    def test_hybrid_image_uses_an_affordable_compatible_quote(self):
        for first_price in (None, 10):
            catalog = parse_catalog([
                dict(id="artist", roles=["image"], profile="flare", input_per_million=1,
                     output_per_million=1, image_reserve_cny=first_price),
                dict(id="other-artist", roles=["image"], profile="sunburst", input_per_million=1,
                     output_per_million=1, image_reserve_cny=1),
                dict(id="writer", roles=["text"], input_per_million=0, output_per_million=0)])
            selected = choose(catalog, step("image", "concept_image"), [], 480, remaining_budget=Decimal(2))
            self.assertEqual(selected.model, "other-artist")
            self.assertIn("剩余预算", selected.reason)

    def test_media_and_mixed_preview(self):
        plan = [step("text", "longform"), step("image", "concept_image", deps=[1])]
        local, emitted = Mock(), []
        def emit(kind, **fields):
            emitted.append((kind, fields))
        with patch("demo.relay") as relay, redirect_stdout(StringIO()):
            execute(plan, "文案与插图", self.catalog, local, "preview", None, Decimal(0), emit)
            self.assertEqual([kind for kind, _ in emitted], ["route", "route"])
            self.assertIsNone(emitted[0][1]["estimate"])
            self.assertIsNone(emitted[1][1]["estimate"])
            for mode, error in (("relay", "输入和输出单价"), ("local", "所有步骤均未派发")):
                with self.assertRaisesRegex(ValueError, error):
                    execute(plan, "文案与插图", self.catalog, local, mode, None, Decimal(10), emit)
            relay.assert_not_called()
            local.chat.assert_not_called()

    def test_missing_price_for_later_task_blocks_first_call(self):
        self.catalog = parse_catalog([
            dict(id="问答", profile="deepseek", roles=["text"], input_per_million=0, output_per_million=0),
            dict(id="评审", profile="opus", roles=["analysis"], input_per_million="", output_per_million="")])
        with patch("demo.relay") as relay, self.assertRaisesRegex(ValueError, "输入和输出单价"):
            execute([step("text", "routine"), step("analysis", "diagnosis", deps=[1])],
                    "先提取，再排错", self.catalog, None, "relay", None, Decimal(10))
        relay.assert_not_called()

    def test_legacy_prices_and_risk_guidance_counted_in_quote(self):
        catalog = parse_catalog([dict(id="自选", roles=["code"], input_per_million=1, output_per_million=2)])
        events = []
        with patch("demo.relay", return_value=("文本结果", (10, 3))) as relay, redirect_stdout(StringIO()):
            execute([step("code", "review", "broad")], "审查", catalog, None, "relay", None,
                    Decimal(20), lambda kind, **fields: events.append((kind, fields)))
        chosen = next(fields for kind, fields in events if kind == "route")
        messages = relay.call_args.args[2]
        self.assertIn("回归", messages[0]["content"])
        wire_bytes = sum(len(m["content"].encode("utf-8")) for m in messages)
        self.assertEqual(Decimal(chosen["estimate"]), Decimal(64 + wire_bytes + 480 * 2) / 1_000_000)


if __name__ == "__main__":
    unittest.main()
