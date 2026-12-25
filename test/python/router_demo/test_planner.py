"""验证第二张图中的范围边界、场景判定和拆解依赖。"""
import unittest
from unittest.mock import Mock

from planner import (
    LOCAL_STEP_OUTPUT_LIMIT, LocalModel, LocalOutputLimit, add_profiles,
    change_scope, explicit_profile, single_image_request, validate,
)


class PlannerTest(unittest.TestCase):
    def test_explicit_image_deliverable_keeps_original_request(self):
        worker = LocalModel.__new__(LocalModel)
        worker.chat = Mock(return_value="L")
        for request in ("帮我找一张喜羊羊的图片并将它真人化", "帮我生成一张写实国风人物图片", "画一张夕阳下的山谷",
                        "帮我画一直灵动的小鸟", "帮我画一只灵动的小鸟", "请帮我绘制一条游动的小鱼"):
            step, = worker.plan(request)
            self.assertEqual((step["role"], step["task"]), ("image", request))
            self.assertEqual(worker.chat.call_args.kwargs["choices"], "LM")
        for request in ("画一张图要多少钱？", "写文案并生成一张配图", "生成一张图片并附上文案",
                        "解释怎么生图", "请帮我生成一张图片的提示词", "把“画一张月亮”翻译成英文",
                        "帮我画一只鸟，只要提示词", "用字符画一只小鸟", "帮我画一只小鸟，并做一个展示它的网页"):
            self.assertFalse(single_image_request(request))

    def test_mixed_writing_and_drawing_keep_both_outputs(self):
        worker = LocalModel.__new__(LocalModel)
        worker.chat = Mock(side_effect=["A", "L"])
        welcome, poster = worker.plan("为书店写一句欢迎语，并生成一张开业海报。")
        self.assertEqual((welcome["role"], poster["role"], poster["deps"]), ("text", "image", []))
        worker.chat = Mock(side_effect=["Y", "L", "A"])
        image, page = worker.plan("帮我生成一张开业海报，并做一个展示这张海报的网页。")
        self.assertEqual((image["role"], page["role"], page["deps"]), ("image", "code", [1]))

    def test_long_worker_output(self):
        worker = LocalModel.__new__(LocalModel)
        worker.chat = Mock(return_value="开发文档")
        messages = [{"role": "user", "content": "设计一份 3D 游戏开发文档"}]
        self.assertEqual(worker.generate_step(messages), "开发文档")
        worker.chat.assert_called_once_with(messages, LOCAL_STEP_OUTPUT_LIMIT)
        self.assertGreater(LOCAL_STEP_OUTPUT_LIMIT, 480)

    def test_truncated_reply_keeps_draft_and_accepts_alternate_eos(self):
        worker = LocalModel.__new__(LocalModel)
        worker.tokenizer = Mock(eos_token_id=9)
        worker.tokenizer.decode.return_value = " 游戏目标与机制 "
        worker.model = Mock()
        worker.model.generation_config.eos_token_id = [8, 9]
        self.assertEqual(worker._decode_reply([1, 2, 8], 3, False), "游戏目标与机制")
        with self.assertRaises(LocalOutputLimit) as caught:
            worker._decode_reply([1, 2, 3], 3, False)
        self.assertEqual(caught.exception.partial_text, "游戏目标与机制")
        self.assertEqual(caught.exception.limit, 3)
        worker.tokenizer.decode.return_value = "A"
        self.assertEqual(worker._decode_reply([1], 1, True), "A")

    def test_scope_depends_on_impact(self):
        self.assertEqual(change_scope("单个接口的变更会影响多个调用方", "narrow"), "broad")
        self.assertEqual(change_scope("不要改动多个模块，只修改指定组件", "broad"), "narrow")
        self.assertEqual(change_scope("如果影响多个流程，再补验收", "narrow"), "narrow")

    def test_preserves_order_and_separate_risk(self):
        plan = validate([
            dict(id="A", role="analysis", task="评审跨模块改动", deps=[]),
            dict(id="B", role="text", task="整理审查纪要", deps=["A"]),
        ])
        result = add_profiles(plan, [["review", "routine", "narrow"], ["routine", "routine", "narrow"]],
                              "评审跨模块改动，再整理为一页纪要")
        self.assertEqual(result[0]["complexity"], "complex")
        self.assertIn("冒烟", result[0]["verification"])
        self.assertEqual(result[1]["deps"], [1])
        self.assertEqual(result[1]["scope"], "narrow")
        self.assertNotIn("冒烟", result[1]["verification"])

    def test_explicit_constraints(self):
        design = explicit_profile({"role": "analysis"}, "给出两个方案，比较取舍，等我选定后再开发")
        self.assertEqual(design[0], "design")
        script = explicit_profile({"role": "text"}, "只写一个分镜脚本")
        self.assertEqual(script[0], "routine")
        self.assertEqual(explicit_profile({"role": "analysis"}, "技术方案评审"), None)

    def test_constrained_classification(self):
        model = LocalModel.__new__(LocalModel)
        model.chat = Mock(return_value="M")
        result = model.classify({"role": "image", "task": "设计商品配图"}, "给保温杯设计配图")
        self.assertEqual(result, ["marketing_image", "routine", "narrow"])
        self.assertEqual(model.chat.call_args.args[1], 1)
        self.assertEqual(model.chat.call_args.kwargs["choices"], "LM")
        explicit = explicit_profile({"role": "code", "task": "验证金额格式"},
                                    "只改订单列表中的金额格式，保留两位小数。先验证该模块的金额格式单测。")
        self.assertEqual(explicit, ["routine", "routine", "narrow"])

    def test_quoted_subject_is_not_assignment(self):
        for request in ["把这句话翻成英文：会议改到周五。", "把‘比较这两种方案’翻译成英文", "把「原因未定位，请排查故障」转述为英文"]:
            profile = explicit_profile({"role": "text", "task": "翻译句子"}, request)
            self.assertEqual(profile, ["routine", "routine", "narrow"])
        design = explicit_profile({"role": "analysis"}, "请比较“A”和“B”两种方案")
        self.assertEqual(design[0], "design")
        self.assertIsNone(explicit_profile({"role": "text", "task": "翻译小说"},
                                           "请翻译整部长篇小说，同时保留双关语"))

    def test_incomplete_dependency_rejected_in_multistep(self):
        with self.assertRaises(ValueError):
            validate([dict(id="A", role="code", task="写函数"), dict(id="B", role="text", task="写结论")])


if __name__ == "__main__":
    unittest.main()
