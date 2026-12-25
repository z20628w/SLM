"""使用模拟用量接口核对密钥提交、按 ID 展示、币种换算和请求取消。"""
from playwright.sync_api import expect, sync_playwright

from chat_controls import open_chat


def check(browser):
    page = browser.new_page(viewport={'width': 390, 'height': 760})
    try:
        pending, queries = [], []
        def usage(route):
            queries.append(route.request.post_data_json)
            pending.append(route)
        start, end = '2026-12-01', '2026-12-03'
        writer, image = 'claude-sonnet-5-5-dev', 'gpt-image-2.6-flare'
        path = '**/api/task-router/babelark-usage'
        price_path = '**/api/task-router/babelark-pricing'
        page.route(path, usage)
        page.route(price_path, lambda route: route.fulfill(status=503, json={'error': '模拟离线'}))
        open_chat(page, mock_model=True)
        settings = page.get_by_role('button', name='中转站与模型', exact=True)
        settings.click()
        panel = page.get_by_role('region', name='BabelArk 本月用量与额度')
        expect(panel).to_contain_text('模型月额度')
        expect(panel).to_contain_text('站方未公开')
        expect(panel.get_by_role('link', name='令牌管理')).to_have_attribute('href', 'https://api.babelark.ai/console/token')
        panel.locator('summary').click()
        key = page.get_by_label('API 密钥')
        key.press_sequentially('usage-fixture', delay=25)
        assert not queries
        with page.expect_request(path):
            key.press('Tab')
        assert len(queries) == 1 and queries[0]['key'] == 'usage-fixture'
        assert len(queries[0]['modelIds']) == 7 and writer in queries[0]['modelIds']
        pending.pop().fulfill(json={'startDate': start, 'endDate': end, 'spentUsd': {
            writer: 0.05, image: 0, 'claude-sonnet-5-5': 100,
        }})
        expect(panel.locator('summary')).to_contain_text(f'{start} 至 {end}')
        expect(panel).to_contain_text('按接口返回的美元显示')
        expect(panel.get_by_role('row').filter(has_text=writer)).to_contain_text('$0.05')
        expect(panel.get_by_role('row').filter(has_text=image)).to_contain_text('$0')
        expect(panel.get_by_role('row').filter(has_text='claude-opus')).to_contain_text('本期未返回记录')
        expect(panel).not_to_contain_text('$100')

        page.unroute(price_path)
        page.route(price_path, lambda route: route.fulfill(json={'exchangeRate': 7.5, 'prices': {}}))
        page.get_by_role('button', name='刷新公开报价').click()
        expect(panel.get_by_role('row').filter(has_text=writer)).to_contain_text('¥0.375')
        page.get_by_label('价格显示币种').select_option('USD')
        expect(panel.get_by_role('row').filter(has_text=writer)).to_contain_text('$0.05')
        assert len(queries) == 1
        key.fill('usage-fixture-next')
        expect(panel.get_by_role('table')).to_have_count(0)
        assert len(queries) == 1
        with page.expect_request(path):
            key.blur()
        page.get_by_label('API 根地址').fill('https://example.test/v1')
        expect(panel).to_have_count(0)
        pending.pop().fulfill(json={'startDate': start, 'endDate': end, 'spentUsd': {writer: 91.75}})
        page.get_by_label('API 根地址').fill('https://api.babelark.ai/v1')
        panel.locator('summary').click()
        expect(panel.get_by_role('table')).to_have_count(0)
        assert len(queries) == 2
        with page.expect_request(path):
            panel.get_by_role('button', name='刷新本月用量').click()
        pending.pop().fulfill(status=502, json={'error': '站方暂不可用'})
        expect(panel).to_contain_text('站方暂不可用')
        with page.expect_request(path):
            panel.get_by_role('button', name='重试用量查询').click()
        pending.pop().fulfill(json={'startDate': start, 'endDate': end, 'spentUsd': {}})
        expect(panel.get_by_text('本期未返回记录', exact=True)).to_have_count(7)
        page.get_by_role('button', name='返回对话', exact=True).click()
        with page.expect_request(path):
            settings.click()
        pending.pop().fulfill(json={'startDate': start, 'endDate': end, 'spentUsd': {writer: 0.02}})
        panel.locator('summary').click()
        expect(panel.get_by_role('row').filter(has_text=writer)).to_contain_text('$0.02')
        stored = page.evaluate('JSON.stringify(localStorage) + JSON.stringify(sessionStorage)')
        assert 'usage-fixture' not in stored and 'spentUsd' not in stored
        print('已验证本月用量、空记录、两币显示、密钥确认、换站取消、重试及重新进入设置。')
    finally:
        page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        try:
            check(browser)
        finally:
            browser.close()
