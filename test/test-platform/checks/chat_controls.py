"""浏览器回归共同使用的任务聊天室入口。"""
import os
import re

from playwright.sync_api import expect


def open_chat(page, *, mock_model=False):
    if mock_model:
        page.route("**/api/task-router/prepare", lambda route: route.fulfill(
            json={"readyModel": route.request.post_data_json["planner"]}))
    base = os.environ.get("SLM_TEST_URL", "http://127.0.0.1:5174/").split("#")[0]
    page.goto(base.rstrip("/") + "/#/task-router")
    expect(page.get_by_label("任务内容")).to_be_visible()


def send_turn(page, status, *, timeout=180_000):
    turns = page.locator(".conversation-turn")
    turn = turns.nth(turns.count())
    with page.expect_response(lambda r: r.url.endswith("/api/task-router/run")) as received:
        page.get_by_role("button", name="发送消息").click()
    expect(turn).to_have_attribute("data-status", re.compile("^(complete|preview|failed)$"), timeout=timeout)
    assert turn.get_attribute("data-status") == status, turn.inner_text()
    return turn, received.value


def open_details(turn):
    fold = turn.locator("details.run-fold")
    expect(fold).to_have_count(1)
    if fold.get_attribute("open") is None:
        fold.locator(":scope > summary").click()
    return turn.locator(".run-detail")


def choose_example(page, name):
    page.get_by_label("任务示例", exact=True).click()
    page.get_by_role("button", name=name, exact=True).last.click()
