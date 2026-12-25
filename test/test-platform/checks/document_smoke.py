"""通过测试台的本地执行入口验证按章生成、费用和最终合并稿。"""
import argparse
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from chat_controls import open_chat, open_details, send_turn


TASK = "帮我设计一份3d游戏开发文档"


def check():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True)
        try:
            page = browser.new_page()
            open_chat(page)
            page.get_by_label("执行方式").select_option("local")
            page.get_by_label("任务内容").fill(TASK)
            turn, response = send_turn(page, 'complete', timeout=900_000)
            assert response.ok, f"分流接口返回 HTTP {response.status}"
            events = [json.loads(line) for line in response.text().splitlines() if line.strip()]
            detail = open_details(turn)
            document = next(event["document"] for event in events if event["type"] == "plan")
            chapters = document["chapters"]
            assert len(chapters) >= 2, f"目录章节过少：{chapters}"

            outline = detail.get_by_role("region", name="文档目录")
            expect(outline.locator("ol li")).to_have_count(len(chapters))
            for index, chapter in enumerate(chapters):
                expect(outline.locator("li").nth(index)).to_contain_text(chapter)

            steps = detail.locator(".step")
            expect(steps).to_have_count(len(chapters))
            for index in range(len(chapters)):
                expect(steps.nth(index)).to_contain_text("已完成")
                expect(steps.nth(index).locator("pre")).not_to_be_empty()
            expect(detail.locator(".summary")).to_contain_text("¥0.000000")
            result = detail.get_by_role("region", name="合并后的全文")
            text = result.locator("pre").text_content()
            expect(result.get_by_role("button", name="复制全文")).to_be_enabled()
            assert text and document["title"] in text.splitlines()[0], "合并稿缺少文档标题"
            final = [event for event in events if event["type"] == "documentResult"]
            assert len(final) == 1 and final[0]["content"] == text, "页面全文与执行器合并稿不一致"
            position = 0
            for chapter, body in zip(chapters, steps.locator("pre").all_text_contents(), strict=True):
                section = f"## {chapter}\n\n{body}"
                index = text.find(section, position)
                assert index >= 0, f"合并稿缺少本章正文或次序有误：{chapter}"
                position = index + len(section)
            print(f"《{document['title']}》共 {len(chapters)} 章，合计 {len(text)} 个字符，中转费用为 0 元。")
            for index, chapter in enumerate(chapters, 1):
                print(f"  {index}. {chapter}")
            return text
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="将实测合并稿保存为新的 Markdown 文件")
    target = parser.parse_args().output
    if target is not None and target.exists():
        parser.error(f"输出文件已存在，请使用新文件名：{target}")
    content = check()
    if target is not None:
        with target.open("x", encoding="utf-8", newline="\n") as stream:
            stream.write(content.rstrip() + "\n")
        print(f"已保存：{target.resolve()}")
