"""验证预加载、切换失败保留草稿，以及真实本地权重复用。"""
import json
from playwright.sync_api import expect, sync_playwright
from chat_controls import open_chat, send_turn


def check(browser):
    page = browser.new_page()
    open_chat(page)
    selector = page.get_by_label('本地规划模型')
    box = page.get_by_label('任务内容')
    send = page.get_by_role('button', name='发送消息')
    expect(selector).to_have_value('2b', timeout=90000)

    box.fill('你好')
    pending = []
    page.route('**/api/task-router/prepare', lambda route: pending.append(route), times=1)
    selector.select_option('0.8b')
    expect(send).to_be_disabled()
    expect(box).to_have_value('你好')
    expect(selector).to_have_value('')
    pending[0].fulfill(status=503, json={'error': '模拟显存不足'})
    expect(page.get_by_role('alert')).to_contain_text('模拟显存不足')
    expect(send).to_be_disabled()
    page.get_by_role('button', name='重新启用 0.8B').click()
    expect(selector).to_have_value('0.8b', timeout=90000)
    expect(send).to_be_enabled()
    for i in range(2):
        if i:
            box.fill('谢谢')
        _, response = send_turn(page, 'complete')
        events = [json.loads(line) for line in response.text().splitlines() if line]
        ready = next(event for event in events if event['type'] == 'modelReady')
        assert ready['reused'] is True
        assert not any('准备本地模型' in event.get('message', '') for event in events)
        print('第', i + 1, '轮直接复用 0.8B', flush=True)
    page.reload()
    expect(selector).to_have_value('0.8b', timeout=90000)
    selector.select_option('2b')
    expect(selector).to_have_value('2b', timeout=90000)
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        try:
            check(browser)
        finally:
            browser.close()
