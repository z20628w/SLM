"""用模拟执行流检查中转模型选择器和实际提交的请求。"""
from playwright.sync_api import expect, sync_playwright

from chat_controls import open_chat, send_turn
from chat_room_smoke import fulfill, reply_events


WRITER = 'claude-sonnet-5-5-dev'
IMAGE = 'gpt-image-2.6-flare'
VIDEO = 'doubao-seedance-2-5-260628'


def check(browser):
    page = browser.new_page(viewport={'width': 390, 'height': 760})
    try:
        requests = []
        def mock_run(route):
            requests.append(route.request.post_data_json)
            fulfill(route, reply_events('模拟回复'))
        page.route('**/api/task-router/run', mock_run)
        open_chat(page, mock_model=True)
        picker = page.get_by_role('button', name='中转模型', exact=True)
        panel = page.get_by_role('group', name='选择中转模型')
        mode = page.get_by_label('执行方式')
        box = page.get_by_label('任务内容')
        header = page.locator('.chat-header h2')
        send = page.get_by_role('button', name='发送消息', exact=True)
        settings = page.get_by_role('button', name='中转站与模型', exact=True)
        back = page.get_by_role('button', name='返回对话', exact=True)
        writer = panel.get_by_role('checkbox', name=WRITER, exact=True)
        image = panel.get_by_role('checkbox', name=IMAGE, exact=True)
        def submit(expected_mode, ids=None):
            box.fill('写一条读书会邀请')
            _, response = send_turn(page, 'preview' if expected_mode == 'preview' else 'complete')
            data = response.request.post_data_json
            assert data['mode'] == expected_mode
            if ids is None:
                assert 'relayModelIds' not in data, data.get('relayModelIds')
            else:
                assert sorted(data['relayModelIds']) == sorted(ids), data['relayModelIds']
                assert len(data['catalog']) > len(ids)

        def assert_blocked():
            box.fill('检查未确认的选择')
            before = len(requests)
            expect(send).to_be_disabled()
            box.press('Enter')
            expect(box).to_have_value('检查未确认的选择')
            assert len(requests) == before

        expect(picker).to_have_count(0)
        settings.click()
        page.get_by_label('API 根地址').fill('http://127.0.0.1:1/v1')
        page.get_by_label('API 密钥').fill('picker-smoke')
        back.click()
        mode.select_option('hybrid')
        submit('hybrid')
        picker.click()
        expect(panel).to_be_visible()
        expect(panel.get_by_role('checkbox', name=VIDEO, exact=True)).to_be_disabled()
        rect = panel.bounding_box()
        assert rect and rect['x'] >= 0 and rect['x'] + rect['width'] <= 391, rect
        assert rect['y'] >= 0 and rect['y'] + rect['height'] <= 761, rect
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        writer.check()
        page.keyboard.press('Escape')
        expect(panel).to_be_hidden()
        expect(picker).to_be_focused()
        submit('hybrid', [WRITER])

        mode.select_option('relay')
        picker.click()
        expect(writer).to_be_checked()
        image.check()
        header.click()
        expect(panel).to_be_hidden()
        submit('relay', [WRITER, IMAGE])
        for standalone in ('local', 'preview'):
            mode.select_option(standalone)
            expect(picker).to_have_count(0)
            submit(standalone)

        mode.select_option('relay')
        picker.click()
        expect(image).to_be_checked()
        writer.uncheck()
        image.uncheck()
        header.click()
        assert_blocked()
        picker.click()
        writer.check()
        header.click()
        settings.click()
        row = next(row for row in page.locator('.model-entry').all()
                   if row.get_by_role('textbox', name='模型 ID').input_value() == WRITER)
        row.get_by_role('button', name='移除模型').click()
        back.click()
        assert_blocked()
        picker.click()
        panel.get_by_role('button', name='自动选择', exact=True).click()
        header.click()
        submit('relay')
        print('通过单选、多选、模式切换、取消与删除已选模型、恢复自动及窄屏回归。')
    finally:
        page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        try:
            check(browser)
        finally:
            browser.close()
