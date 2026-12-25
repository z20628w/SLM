"""在本地执行模式验证工作过程、可访问的网页文件、刷新和下载。"""
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from chat_controls import open_chat, send_turn


def check():
    with sync_playwright() as pw, TemporaryDirectory() as directory:
        browser = pw.chromium.launch(channel="msedge", headless=True)
        try:
            page = browser.new_page()
            open_chat(page)
            page.get_by_label("执行方式").select_option("local")
            page.get_by_label("任务内容").fill("帮我写一个网页，标题和主标题都叫星光书屋，正文写欢迎光临。交付完整的单文件 HTML。")
            turn, _ = send_turn(page, "complete")
            log = turn.locator("details.progress-log")
            log.locator("summary").click()
            expect(log).to_contain_text("开始执行")
            expect(log).to_contain_text("已返回结果")
            assert "<html" not in " ".join(turn.locator(".assistant-text").all_text_contents()).lower()
            page.reload()
            link = page.get_by_role("link", name="打开网页", exact=False).first
            with page.expect_popup() as popup:
                link.click()
            preview = popup.value
            frame = preview.frame_locator("iframe")
            expect(frame.get_by_role("heading", name="星光书屋")).to_be_visible()
            assert preview.locator("iframe").get_attribute("sandbox") == "allow-scripts"
            preview.reload()
            expect(frame.get_by_role("heading", name="星光书屋")).to_be_visible()
            with preview.expect_download() as data:
                preview.get_by_role("button", name="下载 HTML").click()
            destination = Path(directory) / "page.html"
            data.value.save_as(destination)
            assert "星光书屋" in destination.read_text(encoding="utf-8")
            print("真实本地模型生成的网页已通过打开、刷新、下载和工作过程检查。")
        finally:
            browser.close()


if __name__ == "__main__":
    check()
