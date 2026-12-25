"""启动测试台后用本机 Edge 验证页面到推理进程的完整链路。"""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from playwright.sync_api import sync_playwright, expect

from chat_controls import choose_example, open_chat, open_details, send_turn


class Relay(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        assert self.headers["Authorization"] == "Bearer smoke-only"
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.called_models.append(request["model"])
        response = {"choices": [{"finish_reason": "stop", "message": {
            "content": f"{request['model']} 已交付本步骤"}}],
                    "usage": {"prompt_tokens": 40, "completion_tokens": 12}}
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(response).encode())


def submit(page, status):
    turn, _ = send_turn(page, status)
    details = open_details(turn)
    print(f"{page.get_by_label('执行方式').input_value()}：{status}，{details.locator('.step').count()} 个步骤", flush=True)
    return details


def check(server):
    server.called_models = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True)
        page = browser.new_page()
        open_chat(page)
        expect(page.get_by_label("执行方式")).to_have_value("local")
        page.get_by_label("执行方式").select_option("preview")
        page.get_by_label("任务内容").fill("给新产品画一张概念图，先出单张草稿确认方向。")
        detail = submit(page, "preview")
        expect(detail.locator(".step").first).to_contain_text("gpt-image-2.6-flare")
        expect(detail.locator(".step").first).to_contain_text("验证建议")
        expect(detail.locator(".step pre")).to_have_count(0)
        expect(detail.locator(".summary")).to_contain_text("¥0.000000")
        choose_example(page, "方案比较")
        detail = submit(page, "preview")
        expect(detail.locator(".recommendation").first).to_contain_text("claude-fable-5-2-dev")
        expect(detail.locator(".step pre")).to_have_count(0)
        choose_example(page, "混合分流")
        detail = submit(page, "preview")
        expect(detail.locator(".recommendation").nth(0)).to_contain_text("本地 · Qwen3.5-2B")
        expect(detail.locator(".recommendation").nth(1)).to_contain_text("claude-fable-5-2-dev")
        expect(detail.locator(".step pre")).to_have_count(0)
        page.get_by_label("执行方式").select_option("local")
        page.get_by_label("任务内容").fill("把这句话翻成英文：会议改到周五。")
        detail = submit(page, "complete")
        expect(detail.locator(".step pre")).to_contain_text("Friday", ignore_case=True)
        expect(detail.locator(".summary")).to_contain_text("¥0.000000")
        page.get_by_label("执行方式").select_option("hybrid")
        choose_example(page, "混合分流")
        detail = submit(page, "failed")
        expect(detail.locator(".step").nth(0)).to_contain_text("已完成")
        expect(detail.locator(".step").nth(0).locator("pre")).to_contain_text("order", ignore_case=True)
        expect(detail.locator(".step").nth(1)).to_contain_text("未派发")
        expect(detail.locator(".summary")).to_contain_text("¥0.000000")
        assert not server.called_models
        page.get_by_role("button", name="中转站与模型").click()
        page.get_by_label("API 根地址").fill(f"http://127.0.0.1:{server.server_port}/v1")
        page.get_by_label("API 密钥").fill("smoke-only")
        expect(page.locator(".model-entry")).to_have_count(7)
        # 给复杂模型更低的测试单价，验证日常任务依然只在适配档内比价。
        for index, (input_price, output_price) in enumerate([(1, 2), (0, 0), (4, 8), (2, 1.5)]):
            page.get_by_label("输入单价").nth(index).fill(str(input_price))
            page.get_by_label("输出单价").nth(index).fill(str(output_price))
        page.get_by_role("button", name="保存配置").click()
        expect(page.get_by_role("status")).to_contain_text("已保存")
        assert "smoke-only" not in page.evaluate("JSON.stringify(localStorage)")
        page.reload()
        page.get_by_role("button", name="中转站与模型").click()
        expect(page.get_by_label("API 密钥")).to_have_value("")
        expect(page.get_by_label("模型 ID 1")).to_have_value("claude-fable-5-2-dev")
        page.get_by_label("API 密钥").fill("smoke-only")
        page.get_by_role("button", name="返回对话", exact=True).click()
        page.get_by_label("执行方式").select_option("hybrid")
        choose_example(page, "混合分流")
        detail = submit(page, "complete")
        expect(detail.locator(".step")).to_have_count(2)
        translation, design = detail.locator(".step").all()
        expect(translation).to_contain_text("本地 · Qwen3.5-2B")
        expect(translation.locator("pre")).to_contain_text("order", ignore_case=True)
        expect(design).to_contain_text("中转站 · claude-fable-5-2-dev")
        expect(design.locator("pre")).to_have_text("claude-fable-5-2-dev 已交付本步骤")
        expect(design).to_contain_text("输入 40 / 输出 12 token")
        expect(detail.locator(".summary")).to_contain_text("¥0.000064")
        assert server.called_models == ["claude-fable-5-2-dev"], server.called_models
        page.get_by_label("执行方式").select_option("relay")
        page.get_by_label("任务内容").fill("把这句话翻成英文：会议改到周五。")
        detail = submit(page, "complete")
        expect(detail.locator(".step pre")).to_have_text("deepseek-v4-1-flash-261017 已交付本步骤")
        expect(detail.locator(".summary")).to_contain_text("¥0.000098")
        expect(detail.locator(".step")).to_contain_text("输入 40 / 输出 12 token")
        page.get_by_label("任务内容").fill(
            '工单列表为 ["登录失败", "支付超时", "登录失败"]。请分别用一句话写出出现最多的问题及次数、'
            '写一个接收字符串列表并返回频次字典的 Python 函数，最后结合两项结果给客服一句建议。')
        detail = submit(page, "complete")
        expect(detail.locator(".step"), "工单计划需要交付统计、函数和综合建议。实际规划为 " +
               repr(detail.locator(".step h4").all_text_contents())).to_have_count(3)
        expect(detail.locator(".step").nth(2)).to_contain_text("依赖步骤 1、2")
        expect(detail.locator(".step pre")).to_have_count(3)
        charges = {
            "claude-fable-5-2-dev": 64, "claude-opus-5-5-dev": 0,
            "claude-sonnet-5-5-dev": 256, "deepseek-v4-1-flash-261017": 98,
        }
        total = sum(charges[text.split()[0]] for text in detail.locator(".step pre").all_text_contents())
        expect(detail.locator(".summary")).to_contain_text(f"¥{total / 1_000_000:.6f}")

        # 用实际收到的请求核对手选模型。此处同一任务自动分配原会使用 DeepSeek 或 Fable。
        page.get_by_role("button", name="新建对话").click()
        selected = 'claude-sonnet-5-5-dev'
        page.get_by_label("执行方式").select_option('relay')
        picker = page.get_by_role('button', name='中转模型', exact=True)
        picker.click()
        page.get_by_role('checkbox', name=selected, exact=True).check()
        page.keyboard.press('Escape')
        offset = len(server.called_models)
        page.get_by_label('任务内容').fill('把这句话翻成英文：会议改到周五。')
        detail = submit(page, 'complete')
        expect(detail.locator('.step pre')).to_have_text(f'{selected} 已交付本步骤')
        expect(detail.locator('.summary')).to_contain_text('¥0.000256')
        assert server.called_models[offset:] == [selected]

        page.get_by_label('执行方式').select_option('hybrid')
        choose_example(page, '混合分流')
        detail = submit(page, 'complete')
        expect(detail.locator('.step').first).to_contain_text('本地 · Qwen3.5-2B')
        expect(detail.locator('.step').nth(1)).to_contain_text(f'中转站 · {selected}')
        assert server.called_models[offset:] == [selected, selected], server.called_models[offset:]

        # 已有用户的自定义目录应保留，补入预设也不能覆盖他的报价。
        old = dict(baseUrl="", budget=0.08, catalog=[dict(id="custom-text", roles=["text"],
                   input_per_million=7, output_per_million=9)])
        page.evaluate("(cfg) => localStorage.setItem('slm.task-router.config.v1', JSON.stringify(cfg))", old)
        page.reload()
        page.get_by_role("button", name="中转站与模型").click()
        page.get_by_role("button", name="补入预设模型", exact=False).click()
        expect(page.locator(".model-entry")).to_have_count(8)
        expect(page.get_by_label("模型 ID 1", exact=True)).to_have_value("custom-text")
        expect(page.get_by_label("输出单价").first).to_have_value("9")
        browser.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), Relay) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            check(server)
            print("页面混合执行、本地执行、中转执行、模型配置、密钥与费用检查通过")
        finally:
            server.shutdown()
            thread.join()
