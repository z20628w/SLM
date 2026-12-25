"""多轮记忆需要同时覆盖规划、实际消息及派发前的预算。"""
from contextlib import redirect_stdout
from decimal import Decimal
from io import StringIO
import json
import unittest
from unittest.mock import Mock, patch

from conversation import direct_chat_history, resolve_followup, resume_local_image, validate_history
from planner import LocalModel
from web_run import run


class ConversationTest(unittest.TestCase):
    def test_resume_undispatched_task_across_mode_note(self):
        original = "帮我找一张喜羊羊的图片并将它真人化行不行"
        history = [dict(user=original, assistant="本地执行未派发图片任务。", pendingLocalImage=True)]
        self.assertEqual(resume_local_image("我开启混合执行了", history, "hybrid"), (original, []))
        self.assertIsNone(resume_local_image("我开启混合执行了", history, "local"))
        history.append(dict(user="我开启混合执行了", assistant="你需要执行什么任务？"))
        self.assertEqual(resume_local_image("就上面说的那个需求呀", history, "hybrid"), (original, []))
        self.assertIsNone(resume_local_image("先别生成图片", history, "hybrid"))
        history.append(dict(user="帮我翻译另一段话", assistant="好的"))
        self.assertIsNone(resume_local_image("继续", history, "hybrid"))

    def setUp(self):
        self.history = [dict(user="为花园生成一张图片，女孩穿酒红色外套", assistant="已生成 1 张图片。"),
                        dict(user="帮我起草标题", assistant="周末的小书店")]
        self.catalog = [dict(id="writer", roles=["text"], input_per_million=1, output_per_million=1),
                        dict(id="artist", roles=["image"], input_per_million=1, output_per_million=1,
                             image_reserve_cny=0.1)]
        self.local = LocalModel.__new__(LocalModel)
        self.local.generate_step = Mock(return_value="回答")

    def submit(self, task, turns, resolved, role, mode="hybrid"):
        selection = ["B", json.dumps(dict(turns=turns, task=resolved))] if turns else ["A"]
        self.local.chat = Mock(side_effect=selection + [json.dumps([dict(id="A", role=role, task=resolved, deps=[])]),
                                                        "L" if role == "image" else "A"])
        events = []
        with patch("web_run.LocalModel", return_value=self.local), redirect_stdout(StringIO()):
            run(dict(history=self.history, task=task, mode=mode, planner="2b", budget=1,
                     catalog=self.catalog, baseUrl="https://example.invalid/v1", key="test"),
                lambda kind, **fields: events.append((kind, fields)))
        return events

    def test_local_chat_without_relay_models(self):
        self.catalog = []
        with patch("demo.send_step") as remote:
            events = dict(self.submit("请打个招呼", [], "问候", "text", mode="local"))
        remote.assert_not_called()
        self.assertEqual(events["result"]["answer"], "回答")
        self.assertEqual(events["result"]["charge"], "0")

    def test_capability_and_unanswered_followup_use_original_question_without_planning(self):
        history = [dict(user="你能做什么", assistant="你能做什么")]
        for mode, task, previous in [("local", "你能做什么？", []), ("hybrid", "我在问你啊", history)]:
            events = []
            self.local.chat = Mock(return_value="我可以解释代码、翻译文字或整理资料。")
            with self.subTest(mode=mode), patch("web_run.LocalModel", return_value=self.local), \
                    patch("web_run.plan_task") as plan, patch("demo.send_step") as relay, redirect_stdout(StringIO()):
                run(dict(task=task, history=previous, planner="2b", mode=mode, budget=0, catalog=self.catalog),
                    lambda kind, **fields: events.append((kind, fields)))
            self.local.chat.assert_called_once()
            messages = self.local.chat.call_args.args[0]
            self.assertEqual(messages[-1], {"role": "user", "content": task})
            self.assertIn("协作台", messages[0]["content"])
            self.assertTrue(callable(self.local.chat.call_args.kwargs["on_text"]))
            if previous:
                self.assertIn("你能做什么", messages[1]["content"])
                self.assertNotEqual(messages[2]["content"], messages[1]["content"])
            plan.assert_not_called()
            relay.assert_not_called()
            self.assertTrue(dict(events)["plan"]["directReply"])
            self.assertEqual(dict(events)["route"]["model"], "Qwen3.5-2B")
            self.assertEqual(dict(events)["result"]["charge"], "0")
            self.assertIn("replySeconds", dict(events)["complete"])

    def test_simple_questions_select_one_relevant_turn_or_plan_complex_tasks(self):
        self.local.chat = Mock(side_effect=["A", "2", "P"])
        self.assertEqual(direct_chat_history(self.local, "什么是潮汐？", self.history), [])
        self.assertEqual(direct_chat_history(self.local, "这个名字是什么意思？", self.history), self.history[1:])
        self.assertIsNone(direct_chat_history(self.local, "能证明这个结论吗？", []))
        for task in ["能不能画一张海报？", "能帮我比较这两个技术方案吗？", "你好，先翻译，再生成一张图片"]:
            self.assertIsNone(direct_chat_history(self.local, task, []))
        self.assertEqual(self.local.chat.call_count, 3)

    def test_local_direct_chat_keeps_known_facts_even_when_classifier_votes_independent(self):
        history = [dict(user="我们的暗号是青瓷松塔。", assistant="我记住了，暗号是青瓷松塔。"),
                   dict(user="明天上午集合。", assistant="明白。")]
        for mode in ["local", "hybrid"]:
            task = "我之前说的暗号是什么？"
            self.local.chat = Mock(side_effect=["A", "我们的暗号是青瓷松塔。"])
            with self.subTest(mode=mode), patch("web_run.LocalModel", return_value=self.local), \
                    patch("web_run.plan_task") as plan, redirect_stdout(StringIO()):
                run(dict(task=task, history=history, planner="2b", mode=mode, budget=0, catalog=self.catalog),
                    lambda *args, **kwargs: None)
            plan.assert_not_called()
            messages = self.local.chat.call_args.args[0]
            self.assertEqual([item["content"] for item in messages[1:]],
                             [history[0]["user"], history[0]["assistant"], history[1]["user"], history[1]["assistant"], task])
            self.assertIn("一至三句", messages[0]["content"])
            self.assertIn("详细解释时再展开", messages[0]["content"])

    def test_new_topic_uses_local_memory_but_only_selected_material_is_sent_on_fallback(self):
        self.local.chat = Mock(side_effect=["A", ValueError("模拟本地执行失败")])
        history = [dict(user="我的暗号是青瓷松塔", assistant="好。")]
        with patch("web_run.LocalModel", return_value=self.local), patch("demo.relay", return_value=("散射形成蓝色天空。", (8, 4))) as relay, redirect_stdout(StringIO()):
            run(dict(task="天空为什么是蓝色的？", history=history, mode="hybrid", planner="2b", budget=1,
                     catalog=self.catalog, baseUrl="https://example.invalid/v1", key="test"), lambda *args, **kwargs: None)
        local_messages = self.local.chat.call_args.args[0]
        self.assertIn("直接回答新问题", local_messages[0]["content"])
        self.assertIn("青瓷松塔", str(local_messages))
        self.assertNotIn("青瓷松塔", str(relay.call_args.args[2]))

    def test_echo_is_retried_once_and_hybrid_fallback_uses_selected_model(self):
        self.local.chat = Mock(side_effect=["你能做什么？", "你能做什么"])
        events = []
        with patch("web_run.LocalModel", return_value=self.local), patch("demo.relay", return_value=("我可以整理资料。", (8, 4))) as relay, redirect_stdout(StringIO()):
            run(dict(task="你能做什么", history=[], mode="hybrid", planner="2b", budget=1, catalog=self.catalog,
                     baseUrl="https://example.invalid/v1", key="test", relayModelIds=["writer"]),
                lambda kind, **fields: events.append((kind, fields)))
        self.assertEqual(self.local.chat.call_count, 2)
        self.assertIn("replyDeltaReset", dict(events))
        self.assertEqual(relay.call_args.args[1], "writer")
        self.assertEqual(dict(events)["result"]["answer"], "我可以整理资料。")

    def test_empty_history_and_limits(self):
        self.assertEqual(resolve_followup(None, "新任务", []), ("新任务", []))
        self.assertEqual(len(validate_history(self.history * 3)), 6)
        for invalid in (self.history * 4, {"user": "甲"}, [dict(user="甲", assistant="")],
                        [dict(user="甲", assistant="乙" * 6000)]):
            with self.subTest(invalid=type(invalid)), self.assertRaises(ValueError):
                validate_history(invalid)

    def test_image_question_is_text_with_original_setting_only(self):
        with patch("demo.send_step") as remote:
            events = self.submit("上一张衣服什么颜色？", [1], "用文字回答上一张花园插画里外套的设定颜色", "text")
        remote.assert_not_called()
        self.assertEqual(dict(events)["plan"]["steps"][0]["role"], "text")
        messages = self.local.generate_step.call_args.args[0]
        self.assertEqual([row["role"] for row in messages], ["system", "user", "assistant", "user"])
        self.assertEqual(messages[1]["content"], self.history[0]["user"])
        self.assertEqual("上一张衣服什么颜色？", messages[-1]["content"])
        self.assertNotIn("小书店", str(messages))

    def test_context_repair_keeps_current_question_and_original_deliverables(self):
        task = "提取上一个方案的名称并写一句建议"
        self.local.chat = Mock(side_effect=["B", '{"turns":[2],"task":"书店名称"',
                                            '{"turns":[2],"task":"之前的书店方案"}'])
        planning, selected = resolve_followup(self.local, task, self.history)
        self.assertTrue(planning.startswith(task))
        self.assertEqual(selected, self.history[1:])
        for call in self.local.chat.call_args_list[1:]:
            self.assertTrue(call.args[0][-1]["content"].endswith(task))

    def test_image_followup_uses_relevant_original_description(self):
        with patch("demo.relay_json", return_value={"data": [{"url": "https://example.org/new.png"}]}) as send:
            self.submit("把上一张的外套改成蓝色", [1], "按前图的文字设定生成蓝色外套的新图片", "image")
        body = send.call_args.args[1]
        self.assertIn("女孩穿酒红色外套", body["prompt"])
        self.assertIn("把上一张的外套改成蓝色", body["prompt"])
        self.assertEqual(set(body), {"model", "prompt"})
        self.assertNotIn("小书店", body["prompt"])

    def test_relay_uses_selected_answer_and_quotes_messages(self):
        with patch("demo.relay", return_value=("改好的标题", (10, 8))) as send:
            events = self.submit("把刚才的标题改短", [2], "缩短书店标题", "text", mode="relay")
        messages = send.call_args.args[2]
        self.assertEqual(messages[2]["content"], "周末的小书店")
        self.assertNotIn("酒红色", str(messages))
        cost = Decimal(64 + 480 + sum(len(m["content"].encode()) for m in messages)) / 1_000_000
        self.assertEqual(Decimal(dict(events)["route"]["estimate"]), cost)

    def test_new_topic_does_not_repeat_old_plan_or_share_old_turns(self):
        self.history.insert(0, dict(user="写一份园艺指南", assistant="第一章……"))
        with patch("demo.relay", return_value=("4", None)) as send:
            self.submit("2+2等于多少", [], "旧记录里说要画花园图", "text", mode="relay")
        messages = send.call_args.args[2]
        self.assertEqual(len(messages), 2)
        self.assertIn("2+2", messages[-1]["content"])
        self.assertNotIn("小书店", str(messages))
        self.assertNotIn("园艺指南", str(messages))
        self.assertNotIn("酒红色", str(messages))


if __name__ == "__main__":
    unittest.main()
