"""按所选模型档位、步骤用途、影响范围验证混合执行位置。"""
import unittest

from hybrid_policy import hybrid_route


class HybridPolicyTest(unittest.TestCase):
    def assert_route(self, route, model, role, intent="routine", **fields):
        step = {"role": role, "intent": intent, **fields}
        destination, reason = hybrid_route(step, model)
        self.assertEqual(destination, route, reason)
        self.assertTrue(reason)

    def test_size_changes_default_local_scope(self):
        for model in ("0.8b", "2b", "4b"):
            with self.subTest(model=model):
                self.assert_route("local", model, "text", "batch")
                for role in ("code", "analysis"):
                    self.assert_route("relay" if model == "0.8b" else "local", model, role)
                self.assert_route("local" if model == "4b" else "relay", model, "code", "review")

    def test_reasoning_scope_and_media_take_precedence(self):
        for model in ("0.8b", "2b", "4b"):
            with self.subTest(model=model):
                for role in ("image", "video"):
                    self.assert_route("relay", model, role)
                for intent in ("design", "diagnosis", "longform"):
                    self.assert_route("relay", model, "text", intent)
                self.assert_route("relay", model, "code", "review", complexity="complex")
                self.assert_route("relay", model, "code", scope="broad")

    def test_bounded_chapters_preserve_local_writing_and_specialist_routing(self):
        fields = {"complexity": "complex", "scope": "narrow", "chapter": "操作步骤"}
        for model in ("0.8b", "2b", "4b"):
            self.assert_route("relay" if model == "0.8b" else "local", model, "text", "longform", **fields)
        fields["chapter"] = "缓存方案比较与取舍"
        self.assert_route("relay", "4b", "text", "longform", **fields)

    def test_unavailable_local_profile(self):
        with self.assertRaisesRegex(ValueError, "本地模型档位"):
            hybrid_route({"role": "text"}, "unknown")


if __name__ == "__main__":
    unittest.main()
