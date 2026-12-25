"""用真实本地规划器和本机中转服务核对图片派发、两种图片回包及费用。"""
import base64
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from chat_controls import open_chat, open_details, send_turn


PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMoXxUKAAMSAXd6GJEVAAAAAElFTkSuQmCC"
IMAGE_URL = "https://images.example.test/result.png"
TASK = "帮我生成一张写实国风人物图片，一位身穿酒红色西装的成年女性靠在河边的栏杆上，背景有东方明珠。"


def check_direct_pricing(browser):
    """首次从聊天室提交时等待公开价目表，价格只随本次请求发送。"""
    page = browser.new_page()
    try:
        pending, submissions = [], []
        def preview(route):
            submissions.append(route.request.post_data_json)
            route.fulfill(content_type="application/x-ndjson", body='{"type":"plan","steps":[]}\n{"type":"complete"}\n')
        page.route("**/api/task-router/run", preview)
        page.route("**/api/task-router/babelark-pricing", lambda route: pending.append(route))
        open_chat(page, mock_model=True)
        with page.expect_request("**/api/task-router/babelark-pricing"):
            page.get_by_label("执行方式").select_option("preview")
        page.get_by_label("任务内容").fill("为一场分享会拟一个标题")
        page.get_by_role("button", name="发送消息").click()
        assert len(pending) == 1 and not submissions
        pending[0].fulfill(json={"exchangeRate": 7.3, "prices": {
            "deepseek-v4-1-flash-261017": {"kind": "token", "input": 0, "output": 1.3},
            "claude-opus-5-5-dev": {"kind": "per_call", "amount": 2},
            "claude-opus-5-5": {"kind": "token", "input": 12, "output": 36},
            "claude-sonnet-5-5": {"kind": "token", "input": 9, "output": 15}}})
        expect(page.locator(".conversation-turn").last).to_have_attribute("data-status", "preview")
        rows = {row["id"]: row for row in submissions[0]["catalog"]}
        assert rows["deepseek-v4-1-flash-261017"]["input_per_million"] == 0
        assert rows["deepseek-v4-1-flash-261017"]["output_per_million"] == 1.3
        assert rows["claude-opus-5-5-dev"]["input_per_million"] == 12
        assert rows["claude-opus-5-5-dev"]["output_per_million"] == 36
        assert rows["claude-sonnet-5-5-dev"]["input_per_million"] == 9
        assert rows["claude-sonnet-5-5-dev"]["output_per_million"] == 15
        assert "claude-sonnet-5-5" not in rows
        assert not submissions[0]["key"]
    finally:
        page.close()


class ImageRelay(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path not in ("/v1/images/generations", "/v1/chat/completions") or self.headers.get("Authorization") != "Bearer image-smoke":
            self.send_error(400)
            return
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/v1/chat/completions":
            self.server.text_models.append(payload["model"])
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": "已完成翻译"}}],
                                         "usage": {"prompt_tokens": 40, "completion_tokens": 12}}).encode())
            return
        self.server.calls.append(payload)
        status = 200
        if payload["model"] == "gpt-image-2.6":
            status = 403
            response = {"error": {"message": "当前分组未授权该模型", "code": "model_denied"}, "request_id": "img-check-403"}
        elif len(self.server.calls) == 2:
            response = {"data": [{"b64_json": PNG}], "usage": {"input_tokens": 80, "output_tokens": 120}}
        else:
            response = {"data": [{"url": IMAGE_URL}]}
        encoded = json.dumps(response).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)


def check(server):
    server.calls = []
    server.text_models = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True)
        try:
            check_direct_pricing(browser)
            page = browser.new_page()
            page.route("**/api/task-router/babelark-usage", lambda route: route.fulfill(json={
                "startDate": "2026-01-01", "endDate": "2026-01-02", "spentUsd": {},
            }))
            page.route(IMAGE_URL, lambda route: route.fulfill(content_type="image/png",
                       headers={"Access-Control-Allow-Origin": "*"}, body=base64.b64decode(PNG)))
            prices = {"gpt-image-2.6-flare": {"kind": "token", "input": 36.5, "output": 219, "cache": 9.125},
                      "deepseek-v4-1-flash-261017": {"kind": "token", "input": 1.2, "output": 3.4},
                      "claude-fable-5-2": {"kind": "token", "input": 30, "output": 60},
                      "claude-opus-5-5": {"kind": "token", "input": 12, "output": 36},
                      "claude-sonnet-5-5": {"kind": "token", "input": 9, "output": 15},
                      "claude-other": {"kind": "token", "input": 3, "output": 4}}
            page.route("**/api/task-router/babelark-pricing",
                       lambda route: route.fulfill(json={"exchangeRate": 7.3, "prices": prices}))
            queries = []
            def check_visibility(route):
                queries.append(route.request.post_data_json["model"])
                route.fulfill(json={"listed": False, "availableImageModels": ["gpt-image-2.6-flare"]})
            page.route("**/api/task-router/check-model", check_visibility)
            open_chat(page)
            settings = page.get_by_role("button", name="中转站与模型", exact=True)
            run_tab = page.get_by_role("button", name="返回对话", exact=True)
            settings.click()
            expect(page.get_by_label("API 根地址")).to_have_value("https://api.babelark.ai/v1")
            fable = page.locator(".model-entry").first
            for index, source in enumerate(("claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5")):
                row = page.locator(".model-entry").nth(index)
                expect(row.get_by_role("textbox", name="模型 ID")).to_have_value(source + "-dev")
                expect(row.locator(".reference")).to_contain_text("参考报价来源")
                expect(row.locator(".reference").get_by_role("link", name=source, exact=True)).to_have_attribute(
                    "href", "https://api.babelark.ai/models/" + source)
                expect(row.get_by_label("输入单价")).to_have_value(str(prices[source]["input"]))
                expect(row.get_by_label("输出单价")).to_have_value(str(prices[source]["output"]))
            fable.get_by_role("textbox", name="模型 ID").fill("claude-other-dev")
            expect(fable.get_by_label("输入单价")).to_have_value("")
            expect(fable.get_by_label("输出单价")).to_have_value("")
            expect(fable.locator(".reference")).to_contain_text("未列出")
            fable.get_by_role("textbox", name="模型 ID").fill("claude-fable-5-2-dev")
            fable.get_by_label("输入单价").fill("1.5")
            deepseek = next(row for row in page.locator(".model-entry").all()
                            if row.get_by_role("textbox", name="模型 ID").input_value() == "deepseek-v4-1-flash-261017")
            expect(deepseek.get_by_label("输入单价")).to_have_value("1.2")
            deepseek.get_by_label("输入单价").fill("0")
            prices["deepseek-v4-1-flash-261017"]["input"] = 6
            page.get_by_role("button", name="刷新公开报价").click()
            expect(fable.get_by_label("输入单价")).to_have_value("1.5")
            expect(fable.get_by_label("输出单价")).to_have_value("60")
            expect(deepseek.get_by_label("输入单价")).to_have_value("0")
            expect(deepseek.get_by_label("输出单价")).to_have_value("3.4")
            flare = next(row for row in page.locator(".model-entry").all()
                         if row.get_by_role("textbox", name="模型 ID").input_value() == "gpt-image-2.6-flare")
            page.get_by_label("API 密钥").fill("image-smoke")
            flare.get_by_role("textbox", name="模型 ID").fill("gpt-image-2.6")
            expect(flare.get_by_label("输入单价")).to_have_value("")
            flare.get_by_role("button", name="检查密钥可见模型").click()
            expect(flare).to_contain_text("当前密钥的目录未列出 gpt-image-2.6")
            assert queries == ["gpt-image-2.6"] and not server.calls
            flare.get_by_role("button", name="使用 gpt-image-2.6-flare").click()
            assert float(flare.get_by_label("输入单价").input_value()) == 36.5
            assert float(flare.get_by_label("输出单价").input_value()) == 219
            page.get_by_label("单次预算").fill("1")
            page.get_by_role("button", name="保存配置").click()
            saved = page.evaluate("JSON.parse(localStorage.getItem('slm.task-router.config.v1')).catalog")
            assert next(row for row in saved if row["id"] == "claude-fable-5-2-dev")["input_per_million"] == 1.5
            assert next(row for row in saved if row["id"] == "gpt-image-2.6-flare")["input_per_million"] is None
            assert next(row for row in saved if row["id"].startswith("deepseek"))["input_per_million"] == 0
            # 保留页面生成的模型与报价，只将测试请求的中转地址指向本机。
            def local_relay(route):
                payload = route.request.post_data_json
                assert payload["baseUrl"] == "https://api.babelark.ai/v1"
                assert payload["relayModelIds"] == ["claude-fable-5-2-dev"]
                row = next(row for row in payload["catalog"] if row["id"] == "claude-fable-5-2-dev")
                assert row["input_per_million"] == 1.5 and row["output_per_million"] == 60
                payload["baseUrl"] = f"http://127.0.0.1:{server.server_port}/v1"
                route.continue_(post_data=json.dumps(payload))
            page.route("**/api/task-router/run", local_relay, times=1)
            run_tab.click()
            page.get_by_label("执行方式").select_option("relay")
            page.get_by_role("button", name="中转模型", exact=True).click()
            page.get_by_role("checkbox", name="claude-fable-5-2-dev", exact=True).check()
            page.keyboard.press("Escape")
            page.get_by_label("任务内容").fill("把“会议改到周五”翻成英文。")
            sent, _ = send_turn(page, "complete")
            expect(open_details(sent).locator(".step pre")).to_have_text("已完成翻译")
            assert server.text_models == ["claude-fable-5-2-dev"]
            page.get_by_role("button", name="中转模型", exact=True).click()
            page.get_by_role("button", name="自动选择", exact=True).click()
            page.get_by_role("button", name="新建对话", exact=True).click()
            settings.click()
            page.get_by_label("API 根地址").fill(f"http://127.0.0.1:{server.server_port}/v1")
            expect(flare.get_by_label("输入单价")).to_have_value("")
            expect(flare.get_by_label("输出单价")).to_have_value("")
            flare.get_by_label("输入单价").fill("36.5")
            flare.get_by_label("输出单价").fill("219")
            flare.get_by_role("textbox", name="模型 ID").fill("gpt-image-2.6")
            flare.get_by_label("每张预留").fill("0.04")
            page.get_by_label("单次预算").fill("0.01")
            page.get_by_role("button", name="保存配置").click()
            run_tab.click()
            page.get_by_label("执行方式").select_option("hybrid")
            page.get_by_label("任务内容").fill(TASK)
            turn, _ = send_turn(page, "failed")
            detail = open_details(turn)
            expect(detail.locator(".step")).to_contain_text("超过预算")
            assert not server.calls

            settings.click()
            page.get_by_label("单次预算").fill("0.05")
            page.get_by_role("button", name="保存配置").click()
            run_tab.click()
            page.get_by_label("任务内容").fill("重试")
            turn, _ = send_turn(page, "failed")
            detail = open_details(turn)
            denied = detail.locator(".step")
            for detail in ("HTTP 403", "当前分组未授权该模型", "img-check-403"):
                expect(denied).to_contain_text(detail)
            assert len(server.calls) == 1
            settings.click()
            flare.get_by_role("textbox", name="模型 ID").fill("gpt-image-2.6-flare")
            page.get_by_role("button", name="保存配置").click()
            run_tab.click()
            page.get_by_label("任务内容").fill("配置改好了，再试一次")
            turn, _ = send_turn(page, "complete")
            detail = open_details(turn)
            img = detail.locator(".image-result img")
            expect(img).to_have_count(1)
            assert img.get_attribute("src").startswith("data:image/png;base64,")
            expect(detail.locator(".image-result img")).to_have_js_property("naturalWidth", 1)
            expect(detail.locator(".summary")).to_contain_text("¥0.029200")
            assert len(server.calls) == 2
            assert server.calls[1]["model"] == "gpt-image-2.6-flare"
            assert "东方明珠" in server.calls[1]["prompt"]

            page.get_by_label("执行方式").select_option("relay")
            page.get_by_label("任务内容").fill(TASK)
            turn, _ = send_turn(page, "complete")
            detail = open_details(turn)
            expect(detail.locator(".image-result img")).to_have_attribute("src", IMAGE_URL)
            expect(detail.locator(".image-result img")).to_have_js_property("naturalWidth", 1)
            expect(detail.locator(".summary")).to_contain_text("¥0.040000")
            expect(detail).to_contain_text("估")
            assert len(server.calls) == 3
            # 远程链接失效后刷新，两种来源的图片都应从本地原图恢复，不产生新的生成请求。
            def expired_link(route):
                route.abort()
            page.route(IMAGE_URL, expired_link)
            page.reload()
            restored = page.locator(".image-result img")
            expect(restored).to_have_count(2)
            for image in restored.all():
                expect(image).to_have_js_property("naturalWidth", 1)
                assert image.get_attribute("src").startswith("blob:")
            assert len(server.calls) == 3
            page.unroute(IMAGE_URL, expired_link)
            # 本地拦下的图片需求，刷新会话、切换为混合后仍可指代原文。
            page.get_by_role("button", name="新建对话").click()
            page.get_by_label("执行方式").select_option("local")
            original = "帮我找一张喜羊羊的图片并将它真人化"
            page.get_by_label("任务内容").fill(original)
            send_turn(page, "failed")
            assert len(server.calls) == 3
            page.reload()
            settings.click()
            page.get_by_label("API 密钥").fill("image-smoke")
            run_tab.click()
            page.get_by_label("执行方式").select_option("hybrid")
            page.get_by_label("任务内容").fill("我开启混合执行了")
            picker = page.get_by_role("button", name="中转模型", exact=True)
            picker.click()
            page.get_by_role("checkbox", name="gpt-image-2.6-flare", exact=True).check()
            page.keyboard.press("Escape")
            turn, response = send_turn(page, "complete")
            assert response.request.post_data_json["history"][-1]["pendingLocalImage"] is True
            assert len(server.calls) == 4 and original in server.calls[-1]["prompt"]
            expect(open_details(turn).locator(".image-result img")).to_have_count(1)
            # 旧版曾把这句话作为普通文字答完。保留那条记录，在同一会话发送重试。
            page.get_by_role("button", name="新建对话").click()
            legacy_events = [
                {"type": "plan", "steps": [{"role": "text", "task": original, "deps": []}]},
                {"type": "start", "number": 1},
                {"type": "result", "number": 1, "answer": "我无法直接执行图片生成任务。"},
                {"type": "complete"},
            ]
            page.route("**/api/task-router/run", lambda route: route.fulfill(content_type="application/x-ndjson",
                       body="\n".join(json.dumps(event) for event in legacy_events) + "\n"), times=1)
            page.get_by_label("任务内容").fill(original)
            send_turn(page, "complete")
            page.get_by_label("任务内容").fill("重试")
            turn, response = send_turn(page, "complete")
            assert response.request.post_data_json["task"] == original
            assert len(server.calls) == 5 and original in server.calls[-1]["prompt"]
            expect(open_details(turn).locator(".image-result img")).to_have_count(1)
            page.get_by_role("button", name="新建对话").click()
            picker.click()
            page.get_by_role("button", name="自动选择", exact=True).click()
            bird = "帮我画一直灵动的小鸟"
            page.get_by_label("任务内容").fill(bird)
            turn, _ = send_turn(page, "complete")
            assert len(server.calls) == 6 and bird in server.calls[-1]["prompt"]
            assert server.calls[-1]["model"] == "gpt-image-2.6-flare"
            expect(open_details(turn).locator(".image-result img")).to_have_count(1)
            print("两种图片回包均在页面成功显示，费用分别按返回用量和单张预留核对。")
        finally:
            browser.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), ImageRelay) as server:
        worker = Thread(target=server.serve_forever)
        worker.start()
        try:
            check(server)
        finally:
            server.shutdown()
            worker.join()
