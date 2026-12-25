"""混合模式的实际派发、依赖传递和费用边界。"""
from contextlib import redirect_stdout
from decimal import Decimal
from io import BytesIO, StringIO
import json
import unittest
from unittest.mock import Mock, patch

from demo import CHAPTER_RELAY_OUTPUT_LIMIT, TRUNCATION_RELAY_OUTPUT_LIMIT
from planner import LocalOutputLimit
from web_run import run


def step(task, deps=(), *, role="text", intent="routine", complexity="routine", **extra):
    return dict(role=role, task=task, deps=list(deps), intent=intent,
                complexity=complexity, scope="narrow", **extra)


class HybridRunTest(unittest.TestCase):
    def setUp(self):
        self.local = Mock()
        self.events = []
        self.catalog = [
            dict(id="writer", roles=["text"], input_per_million=1, output_per_million=2),
            dict(id="reviewer", roles=["analysis"], input_per_million=2, output_per_million=3),
        ]

    def execute(self, plan, document=None, **options):
        data = dict(task="整理材料并提出建议", planner="2b", mode="hybrid", budget=1,
                    catalog=self.catalog, baseUrl="https://example.invalid/v1", key="local-test")
        data.update(options)
        with patch("web_run.LocalModel", return_value=self.local), \
                patch("web_run.plan_task", return_value=(plan, document)):
            run(data, lambda event, **fields: self.events.append((event, fields)))

    def fields(self, event):
        return [fields for kind, fields in self.events if kind == event]

    def test_preview_missing_candidates_still_routes_every_step_without_dispatch(self):
        plan = [step("提取文本"), step("比较方案", [1], role="analysis", intent="design")]
        for catalog, expected in [([], ["", ""]), (self.catalog[:1], ["writer", ""])]:
            with self.subTest(catalog=catalog), patch("demo.relay") as remote, redirect_stdout(StringIO()):
                self.events.clear()
                self.execute(plan, mode="preview", catalog=catalog, key="", baseUrl="")
                self.assertEqual([s["hybridExecutor"] for s in self.fields("plan")[0]["steps"]],
                                 ["local", "relay"])
                self.assertEqual([row["model"] for row in self.fields("route")], expected)
                self.assertIn("分析能力", self.fields("route")[-1]["reason"])
                self.assertIsNone(self.fields("route")[-1]["estimate"])
                self.assertTrue(self.fields("complete"))
                self.assertFalse(self.fields("start"))
                self.local.generate_step.assert_not_called()
                remote.assert_not_called()

    def test_all_local_needs_no_relay_configuration(self):
        self.local.generate_step.return_value = "译文"
        with patch("demo.relay") as remote:
            self.execute([step("翻译")], catalog=[], budget=0, baseUrl="", key="")
        remote.assert_not_called()
        self.assertEqual(self.fields("route")[0]["model"], "Qwen3.5-2B")
        self.assertEqual(self.fields("route")[0]["estimate"], "0")
        self.assertEqual(self.fields("result")[0]["charge"], "0")
        self.assertTrue(self.fields("complete"))

    def test_mixed_steps_pass_both_local_and_paid_results_downstream(self):
        self.local.generate_step.side_effect = ["已整理的材料", "最终简报"]
        plan = [step("整理"), step("比较方案", [1], role="analysis", intent="design"),
                step("将两份结果整理成简报", [1, 2])]
        with patch("demo.relay", return_value=("评审结果", (100, 20))) as remote:
            self.execute(plan)
        self.assertEqual([item["executor"] for item in self.fields("route")], ["local", "relay", "local"])
        self.assertIn("已整理的材料", remote.call_args.args[2][1]["content"])
        prompt = self.local.generate_step.call_args_list[-1].args[0][1]["content"]
        self.assertIn("已整理的材料", prompt)
        self.assertIn("评审结果", prompt)
        self.assertEqual([Decimal(item["charge"]) for item in self.fields("result")],
                         [0, Decimal("0.000260"), 0])
        self.assertEqual(Decimal(self.fields("result")[-1]["total"]), Decimal("0.000260"))

    def test_truncated_local_response_is_replaced_once(self):
        self.local.generate_step.side_effect = [LocalOutputLimit("只有半句", 4096), "整理后的终稿"]
        with patch("demo.relay", return_value=("完整译文", None)) as remote:
            self.execute([step("翻译"), step("汇总", [1])])
        remote.assert_called_once()
        messages, limit = remote.call_args.args[2], remote.call_args.kwargs["output_limit"]
        self.assertEqual(limit, TRUNCATION_RELAY_OUTPUT_LIMIT)
        reserved_input = 64 + sum(len(m["content"].encode("utf-8")) for m in messages)
        self.assertEqual(Decimal(self.fields("route")[1]["estimate"]),
                         Decimal(reserved_input + 2 * limit) / 1_000_000)
        self.assertEqual([item["number"] for item in self.fields("result")], [1, 2])
        self.assertEqual(self.fields("fallback")[0]["partialAnswer"], "只有半句")
        first = self.fields("result")[0]
        self.assertTrue(first["estimated"])
        self.assertEqual(first["charge"], self.fields("route")[1]["estimate"])
        downstream = self.local.generate_step.call_args.args[0][1]["content"]
        self.assertIn("完整译文", downstream)
        self.assertNotIn("只有半句", downstream)

    def test_paid_failure_keeps_local_draft_usage_and_remote_partial(self):
        self.local.generate_step.side_effect = LocalOutputLimit("本地草稿", 4096)
        payload = {"usage": {"prompt_tokens": 70, "completion_tokens": 50},
                   "choices": [{"finish_reason": "length", "message": {"content": "中转草稿"}}]}
        with patch("demo.build_opener") as opener, self.assertRaisesRegex(ValueError, "未完整交付"):
            opener.return_value.open.return_value = BytesIO(json.dumps(payload).encode())
            self.execute([step("翻译"), step("汇总", [1])])
        opener.return_value.open.assert_called_once()
        self.assertEqual(self.fields("fallback")[0]["partialAnswer"], "本地草稿")
        failed, = self.fields("failed")
        self.assertEqual(failed["partialAnswer"], "中转草稿")
        self.assertEqual(failed["usage"], (70, 50))
        self.assertEqual(Decimal(failed["total"]), Decimal("0.000170"))
        self.assertFalse(self.fields("result"))
        self.assertFalse(self.fields("complete"))

    def test_fallback_configuration_or_budget_can_block_before_paid_dispatch(self):
        for options, error in [
            (dict(budget=0.01), "超过预算"), (dict(key=""), "根地址和密钥"),
            (dict(catalog=[]), "模型目录"), (dict(catalog=[dict(id="writer", roles=["text"])]), "单价"),
        ]:
            with self.subTest(options=options):
                self.events.clear()
                self.local.generate_step.side_effect = ["先前结果", LocalOutputLimit("第二步草稿", 4096)]
                plan = [step("整理"), step("改写", [1]), step("汇总", [2])]
                with patch("demo.relay") as remote, self.assertRaisesRegex(ValueError, error):
                    self.execute(plan, **options)
                remote.assert_not_called()
                self.assertEqual(self.fields("result")[0]["answer"], "先前结果")
                self.assertEqual(self.fields("fallback")[0]["partialAnswer"], "第二步草稿")
                self.assertEqual(self.fields("start"), [{"number": 1}, {"number": 2}])
                self.assertEqual(self.fields("failed")[0]["number"], 2)
                self.assertFalse(self.fields("complete"))

    def test_second_relay_uses_remaining_budget(self):
        plan = [step("比较甲", intent="design"), step("比较乙", [1], intent="design")]
        with patch("demo.relay", return_value=("甲", (500, 600))) as remote, \
                self.assertRaisesRegex(ValueError, "超过预算"):
            self.execute(plan, budget=0.0025)
        remote.assert_called_once()
        self.assertEqual(self.fields("failed")[0]["number"], 2)
        self.assertEqual(Decimal(self.fields("result")[0]["total"]), Decimal("0.001700"))

    def test_document_can_switch_executors_and_merge(self):
        document = dict(title="操作手册", chapters=["产品简介", "产品验收"], brief="桌面客户端")
        plan = [step("撰写简介", intent="longform", complexity="complex", chapter="产品简介"),
                step("撰写验收", [1], intent="longform", complexity="complex", chapter="产品验收")]
        self.local.generate_step.side_effect = ["产品简介", "本地验收正文"]
        with patch("demo.relay", return_value=("中转简介正文", (50, 50))) as remote:
            self.execute(plan, document)
        self.assertIn("缺少正文", self.fields("fallback")[0]["message"])
        self.assertEqual(remote.call_args.kwargs["output_limit"], CHAPTER_RELAY_OUTPUT_LIMIT)
        self.assertIn("中转简介正文", self.local.generate_step.call_args.args[0][1]["content"])
        self.assertEqual(self.fields("documentResult")[0]["content"],
                         "# 操作手册\n\n## 产品简介\n\n中转简介正文\n\n## 产品验收\n\n本地验收正文\n")

    def test_unquoted_image_never_dispatches_and_local_work_is_kept(self):
        plan = [step("生成图片", role="image", intent="concept_image"), step("写配图说明")]
        self.local.generate_step.return_value = "配图说明"
        catalog = [dict(id="pic", roles=["image"])]
        with patch("demo.relay_json") as remote, self.assertRaisesRegex(ValueError, "单张预留"):
            self.execute(plan, catalog=catalog)
        remote.assert_not_called()
        self.assertEqual(self.fields("result")[0]["number"], 2)
        self.assertEqual(self.fields("failed")[0]["number"], 1)

    def test_relay_limits_price_comparison_to_selected_exact_ids(self):
        chosen = "claude-sonnet-5-5-dev"
        rows = [dict(id=name, roles=["text"], input_per_million=rate, output_per_million=rate)
                for name, rate in [(chosen, 2), ("deepseek-v4-1-flash-261017", 1), ("other", 0)]]
        # 自动分配会优先选低价的 DeepSeek；单选保持完整的 -dev ID，多选再按原规则比价。
        for ids, expected in (([chosen], chosen), ([chosen, rows[1]["id"]], rows[1]["id"])):
            self.events.clear()
            with self.subTest(ids=ids), patch("demo.relay", return_value=("译文", (3, 2))) as send, redirect_stdout(StringIO()):
                self.execute([step("翻译")], mode="relay", catalog=rows, relayModelIds=ids)
            self.assertEqual(send.call_args.args[1], expected)
            self.assertIn("手动选择", self.fields("route")[0]["reason"])

    def test_relay_checks_whole_manual_plan_before_sending(self):
        plan = [step("整理"), step("综合判断", [1], role="analysis")]
        for ids, rows, budget, message in [
            (["writer"], self.catalog, 1, "所选中转模型均不支持本步的分析能力"),
            (["writer", "reviewer"], [self.catalog[0], dict(id="reviewer", roles=["analysis"])], 1, "单价"),
            (["writer", "reviewer"], self.catalog, 0.002, "整份计划.*超过预算"),
            (["writer", "removed-dev"], self.catalog, 1, "已不在当前目录.*removed-dev"),
            ([], self.catalog, 1, "至少勾选"), (None, self.catalog, 1, "至少勾选"),
        ]:
            self.events.clear()
            with self.subTest(ids=ids, message=message), patch("demo.relay") as send, \
                    self.assertRaisesRegex(ValueError, message), redirect_stdout(StringIO()):
                self.execute(plan, mode="relay", catalog=rows, relayModelIds=ids, budget=budget)
            send.assert_not_called()
            self.assertFalse(self.fields("start"))

    def test_hybrid_manual_selection_applies_on_fallback_only(self):
        self.local.generate_step.return_value = "本地答案"
        with patch("demo.relay") as send:
            self.execute([step("翻译")], relayModelIds=[], budget=0, key="")
        send.assert_not_called()
        self.assertEqual(self.fields("route")[0]["executor"], "local")
        self.assertEqual(self.fields("result")[0]["charge"], "0")

        self.events.clear()
        self.local.generate_step.side_effect = LocalOutputLimit("草稿", 4096)
        pinned = "claude-fable-5-2-dev"
        rows = self.catalog + [dict(id=pinned, roles=["text"], input_per_million=5, output_per_million=9)]
        with patch("demo.relay", return_value=("中转答案", (10, 10))) as send:
            self.execute([step("翻译")], catalog=rows, relayModelIds=[pinned])
        self.assertEqual(send.call_args.args[1], pinned)
        self.assertEqual([event["executor"] for event in self.fields("route")], ["local", "relay"])
        self.assertIn("手动选择", self.fields("route")[-1]["reason"])

        for ids, reason in [([], "至少勾选"), (["removed-dev"], "已不在当前目录"), (["reviewer"], "文本能力")]:
            with self.subTest(ids=ids), patch("demo.relay") as send, self.assertRaisesRegex(ValueError, reason):
                self.execute([step("翻译")], catalog=rows, relayModelIds=ids)
            send.assert_not_called()

    def test_manual_image_model_keeps_image_endpoint_and_video_remains_preview_only(self):
        def media(name, role):
            return dict(id=name, roles=[role], input_per_million=1, output_per_million=2, image_reserve_cny=0.01)
        chosen = "gpt-image-2.6-sunburst"
        video = "doubao-seedance-2-5-260628"
        catalog = [media("gpt-image-2.6-flare", "image"), media(chosen, "image"), media(video, "video")]
        for mode in ["hybrid", "relay"]:
            with self.subTest(mode=mode), patch("demo.relay_json", return_value={"data": [{"url": "https://example.test/i.png"}]}) as send, redirect_stdout(StringIO()):
                self.execute([step("生成概念图", role="image", intent="concept_image")], catalog=catalog,
                             mode=mode, relayModelIds=[chosen])
                self.assertTrue(send.call_args.kwargs["image"])
                self.assertEqual(send.call_args.args[1]["model"], chosen)
            with patch("demo.relay_json") as send, self.assertRaisesRegex(ValueError, "视频(?:生成)?接口"), redirect_stdout(StringIO()):
                self.execute([step("制作短片", role="video", intent="video")], catalog=catalog,
                             mode=mode, relayModelIds=[video])
            send.assert_not_called()


if __name__ == "__main__":
    unittest.main()
