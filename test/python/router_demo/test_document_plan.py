"""校验完整文档入口、目录约束和常规任务分流。"""
import unittest
from unittest.mock import Mock

from document_plan import chapter_bounds, plan_document, validate_outline, wants_document
from planner import LocalModel


class DocumentPlanTest(unittest.TestCase):
    def test_original_request_and_shared_assumptions(self):
        model = LocalModel.__new__(LocalModel)
        model.chat = Mock(return_value='{"title":"3D 游戏开发文档","brief":"以桌面端单机为设计假设。","chapters":["第一章 游戏概述","关卡设计","发布验收"]}')
        result = plan_document(model, "帮我设计一份3d游戏开发文档")
        self.assertEqual(result["chapters"], ["游戏概述", "关卡设计", "发布验收"])
        self.assertIn("桌面端", result["brief"])
        self.assertTrue(wants_document("请写开发文档，先列大纲再逐章写正文"))
        self.assertTrue(wants_document("创建一份包含目录的完整项目开发文档"))

    def test_specialized_requests_stay_with_normal_planner(self):
        model = Mock()
        for task in ["给我设计一份游戏开发文档的大纲", "仅写游戏开发文档第三章", "写出手册的第 2 章",
                     "制作不超过500字的开发报告", "设计一页纸的产品手册", "分析这份设计文档",
                     "翻译这份设计文档", "帮我设计游戏开发文档并编写一个统计函数", "写一个 Python 函数"]:
            with self.subTest(task=task):
                self.assertIsNone(plan_document(model, task))
        model._json_reply.assert_not_called()

    def test_explicit_counts_and_ranges(self):
        self.assertEqual(chapter_bounds("文档分五章"), (5, 5))
        self.assertEqual(chapter_bounds("写十二章"), (12, 12))
        self.assertEqual(chapter_bounds("写三到六章"), (3, 6))
        self.assertEqual(chapter_bounds("最多八章"), (1, 8))
        self.assertEqual(chapter_bounds("至少 7 章"), (7, None))
        self.assertEqual(chapter_bounds("第 9 章有说明"), (2, None))
        model = LocalModel.__new__(LocalModel)
        model.chat = Mock(side_effect=['{"title":"指南","chapters":["甲","乙"]}',
                                      '{"title":"指南","chapters":["甲","乙","丙","丁"]}'])
        result = plan_document(model, "写一份四章的开发指南")
        self.assertEqual(len(result["chapters"]), 4)
        self.assertEqual(model.chat.call_count, 2)

    def test_duplicate_and_multiline_headings_are_rejected(self):
        for chapters in [["第1章 概述", "## 第2章 概述"], ["简介\n越界标题", "附录"], ["正文", "  "]]:
            with self.subTest(chapters=chapters), self.assertRaises(ValueError):
                validate_outline({"title": "开发指南", "chapters": chapters}, (2, None))
        with self.assertRaises(ValueError):
            validate_outline({"title": "开发\n指南", "chapters": ["概述", "附录"]}, (2, None))


if __name__ == "__main__":
    unittest.main()
