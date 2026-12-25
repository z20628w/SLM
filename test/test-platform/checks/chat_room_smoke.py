"""用模拟执行流验证聊天室多轮交互、账单归属及桌面和窄屏布局。"""
import base64
import json

from playwright.sync_api import expect, sync_playwright

from chat_controls import open_chat, open_details, send_turn
from image_smoke import IMAGE_URL, PNG


def reply_events(output, *, image=False, direct=False):
    role = 'image' if image else 'text'
    model = 'gpt-image-2.6-flare' if image else 'Qwen3.5-2B'
    charge = '0.018' if image else '0'
    step = dict(role=role, deps=[], task='绘制活动海报' if image else '写活动邀请')
    result = dict(type='result', number=1, answer=output, charge=charge, total=charge,
                  estimated=False, usage=[60, 90] if image else None)
    if image:
        result['image'] = {'url': IMAGE_URL}
    return [
        dict(type='modelReady', loadSeconds=0 if image else 2.4, reused=image),
        dict(type='phase', message='正在直接回答' if direct else '正在规划'),
        dict(type='plan', steps=[step], **({'directReply': True} if direct else {'planningSeconds': 0.25})),
        dict(type='route', number=1, executor='relay' if image else 'local', model=model,
             estimate=charge, reason='按交付物选择', verification='核对成品', promptGuide=''),
        dict(type='start', number=1), result, dict(type='complete', **({'replySeconds': 0.8} if direct else {})),
    ]


def fulfill(route, events):
    route.fulfill(content_type='application/x-ndjson', body=''.join(
        json.dumps(event, ensure_ascii=False) + '\n' for event in events))


def check_streamed_reply(browser):
    page = browser.new_page()
    try:
        page.route('**/api/task-router/run', lambda route: route.abort())
        page.add_init_script("""(() => {
            const nativeFetch = window.fetch.bind(window)
            window.fetch = (path, options) => {
                if (path !== '/api/task-router/run') return nativeFetch(path, options)
                const stream = new ReadableStream({start(controller) {
                    window.sendEvent = data => controller.enqueue(new TextEncoder().encode(JSON.stringify(data) + '\\n'))
                    window.closeEvents = () => { controller.close(); delete window.sendEvent }
                }})
                return Promise.resolve(new Response(stream, {headers: {'Content-Type':'application/x-ndjson'}}))
            }
        })()""")
        open_chat(page, mock_model=True)
        turn = page.locator('.conversation-turn').last
        def send(event):
            page.evaluate('event => window.sendEvent(event)', event)
        def begin(question):
            page.get_by_label('任务内容').fill(question)
            page.get_by_role('button', name='发送消息').click()
            page.wait_for_function('typeof window.sendEvent === "function"')
            send(dict(type='plan', directReply=True, steps=[dict(role='text', task=question, deps=[])]))
            send(dict(type='start', number=1))
        begin('你能做什么？')
        send(dict(type='replyDelta', number=1, text='我可以'))
        expect(turn.locator('.assistant-text')).to_have_text('我可以')
        send(dict(type='replyDelta', number=1, text='帮你翻译。'))
        expect(turn.locator('.assistant-text')).to_have_text('我可以帮你翻译。')
        send(dict(type='replyDeltaReset', number=1))
        expect(turn.locator('.assistant-text')).to_have_count(0)
        send(dict(type='replyDelta', number=1, text='我能帮你写作'))
        expect(turn.locator('.assistant-text')).to_have_text('我能帮你写作')
        send(dict(type='result', number=1, answer='我能帮你写作或翻译。', charge='0', total='0'))
        send(dict(type='complete', replySeconds=0.56))
        page.evaluate('window.closeEvents()')
        expect(turn).to_have_attribute('data-status', 'complete')
        expect(turn.locator('.assistant-text')).to_have_text('我能帮你写作或翻译。')
        expect(open_details(turn).locator('.summary')).to_contain_text('首段文字等待')
        begin('解释一下写作')
        send(dict(type='replyDelta', number=1, text='本轮临时草稿'))
        expect(turn.locator('.assistant-text')).to_have_text('本轮临时草稿')
        send(dict(type='error', message='模拟中断'))
        page.evaluate('window.closeEvents()')
        expect(turn).to_have_attribute('data-status', 'failed')
        expect(turn.locator('.assistant-text')).to_have_text('模拟中断')
        page.reload()
        expect(page.locator('.conversation-turn').first.locator('.assistant-text')).to_have_text('我能帮你写作或翻译。')
        expect(turn).not_to_contain_text('临时草稿')
    finally:
        page.close()


def check(browser):
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    try:
        requests = []
        first_response = []
        rate_online = False
        def prices(route):
            if rate_online:
                route.fulfill(json={'exchangeRate': 7.5, 'prices': {
                    'claude-fable-5-2': {'kind': 'token', 'input': 14.25, 'output': 28.5},
                }})
            else:
                route.fulfill(status=503, json={'error': '模拟汇率服务离线'})
        page.route('**/api/task-router/babelark-pricing', prices)
        invitation = '周六来青瓷书屋听一场故事。'
        def run(route):
            body = route.request.post_data_json
            requests.append(body)
            if len(requests) == 1:
                # 第一轮由用例手动结束，以稳定检验发送中的反馈和重复提交。
                first_response.append(route)
            elif body['task'] == '生成未授权的图片':
                fulfill(route, [*reply_events('', image=True)[:5],
                                dict(type='failed', number=1, message='模拟中转站拒绝调用'),
                                dict(type='error', message='模拟中转站拒绝调用')])
            elif body['mode'] == 'hybrid':
                fulfill(route, reply_events('海报已生成。', image=True))
            else:
                fulfill(route, reply_events('你好！'))
        page.route('**/api/task-router/run', run)
        page.route(IMAGE_URL, lambda route: route.fulfill(content_type='image/png', body=base64.b64decode(PNG)))
        open_chat(page, mock_model=True)
        box = page.get_by_label('任务内容')
        threads = page.get_by_role('navigation', name='会话列表')
        turns = page.locator('.conversation-turn')
        expect(page.get_by_label('执行方式')).to_have_value('local')
        box.fill('给青瓷书屋写一句邀请')
        box.press('Shift+Enter')
        box.press('End')
        box.press('1')
        box.dispatch_event('compositionstart')
        box.dispatch_event('keydown', {'key': 'Enter', 'isComposing': True, 'keyCode': 229})
        box.dispatch_event('compositionend')
        expect(box).to_have_value('给青瓷书屋写一句邀请\n1')
        expect(turns).to_have_count(0)
        assert not requests
        with page.expect_request(lambda request: request.url.endswith('/api/task-router/run')):
            box.press('Enter')
        expect(turns).to_have_count(1)
        expect(turns.first).to_have_attribute('data-status', 'running')
        box.dispatch_event('keydown', {'key': 'Enter'})
        assert len(requests) == 1 and not requests[0].get('history')
        fulfill(first_response.pop(), reply_events(invitation, direct=True))
        expect(turns.first).to_have_attribute('data-status', 'complete')
        expect(turns.first.locator('.assistant-text')).to_have_text(invitation)
        expect(turns.first.locator('details.run-fold')).not_to_have_attribute('open', '')
        first_detail = open_details(turns.first)
        expect(first_detail.locator('.fold-meta')).to_contain_text('直接回答')
        expect(first_detail.locator('.fold-meta')).to_contain_text('总耗时')
        expect(first_detail.locator('.summary')).to_contain_text('本轮加载模型2.4 秒')
        expect(first_detail.locator('.summary')).to_contain_text('直接回答用时0.8 秒')
        expect(first_detail.locator('.summary')).not_to_contain_text('拆解')
        expect(first_detail.locator('.summary')).to_contain_text('¥0.000000')
        expect(first_detail.locator('.step')).to_contain_text('Qwen3.5-2B')
        first_detail.locator('details.run-fold > summary').click()

        page.get_by_label('执行方式').select_option('hybrid')
        box.fill('用刚才的邀请画一张海报')
        image_turn, _ = send_turn(page, 'complete')
        expect(image_turn.locator('.image-result img')).to_have_js_property('naturalWidth', 1)
        assert len(requests[1]['history']) == 1 and invitation in requests[1]['history'][0]['assistant']
        expect(open_details(image_turn).locator('.summary')).to_contain_text('¥0.018000')
        expect(image_turn.locator('.summary')).to_contain_text('复用已加载模型')
        expect(image_turn.locator('.summary')).to_contain_text('本地拆解耗时')
        expect(image_turn.locator('.step')).to_contain_text('gpt-image-2.6-flare')
        expect(turns.first).not_to_contain_text('gpt-image-2.6-flare')
        # 首次汇率不可用时保留人民币，再以模拟的站方汇率换算既有账单。
        currency = page.get_by_label('价格显示币种')
        currency.select_option('USD')
        expect(page.get_by_role('status').filter(has_text='尚未取得 BabelArk 汇率')).to_be_visible()
        expect(image_turn.locator('.summary')).to_contain_text('¥0.018000')
        rate_online = True
        page.get_by_role('button', name='重试汇率').click()
        expect(image_turn.locator('.summary')).to_contain_text('$0.002400')
        expect(image_turn.locator('.step')).to_contain_text('$0.002400')
        page.reload()
        expect(currency).to_have_value('USD')
        expect(turns).to_have_count(2)
        expect(turns.first.locator('.assistant-text')).to_have_text(invitation)
        expect(open_details(turns.first).locator('.summary')).to_contain_text('直接回答用时0.8 秒')
        expect(open_details(turns.nth(1)).locator('.summary')).to_contain_text('$0.002400')
        page.get_by_role('button', name='中转站与模型', exact=True).click()
        budget = page.get_by_label('单次预算')
        budget.fill('0.2')
        model_input = page.get_by_label('输入单价').first
        expect(model_input).to_have_value('1.9')
        model_input.fill('')
        model_input.blur()
        expect(model_input).to_have_value('1.9')
        model_input.fill('0.14')
        currency.select_option('CNY')
        expect(budget).to_have_value('1.5')
        expect(model_input).to_have_value('1.05')
        currency.select_option('USD')
        expect(budget).to_have_value('0.2')
        expect(model_input).to_have_value('0.14')
        page.get_by_role('button', name='返回对话', exact=True).click()
        currency.select_option('CNY')
        expect(open_details(turns.first).locator('.summary')).to_contain_text('¥0.000000')
        expect(open_details(turns.nth(1)).locator('.summary')).to_contain_text('¥0.018000')

        page.set_viewport_size({'width': 390, 'height': 720})
        expect(box).to_be_in_viewport()
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        page.get_by_role('button', name='会话列表', exact=True).click()
        expect(threads).to_be_visible()
        page.get_by_role('button', name='新建对话', exact=True).click()
        expect(turns).to_have_count(0)
        page.get_by_label('执行方式').select_option('local')
        box.fill('问声好')
        send_turn(page, 'complete')
        assert requests[-1]['budget'] == 1.5 and requests[-1]['catalog'][0]['input_per_million'] == 1.05
        assert not requests[-1].get('history')
        page.get_by_role('button', name='会话列表', exact=True).click()
        threads.get_by_role('button').filter(has_text='给青瓷书屋写一句邀请').click()
        expect(turns).to_have_count(2)
        expect(turns.first.locator('.assistant-text')).to_have_text(invitation)
        expect(box).to_be_in_viewport()
        box.fill('生成未授权的图片')
        page.get_by_label('执行方式').select_option('hybrid')
        failed, _ = send_turn(page, 'failed')
        expect(failed).to_contain_text('模拟中转站拒绝调用')
        failed.get_by_role('button', name='重新填入').click()
        expect(box).to_have_value('生成未授权的图片')
        assert len(requests) == 4
        # 上一版会话只有问答文字，没有运行详情。
        old_record = dict(user='旧版活动通知', assistant='旧版答复仍可阅读', status='complete', createdAt=1)
        page.evaluate("(record) => localStorage.setItem('slm.task-router.conversations.v1.turn.legacy.earlier', JSON.stringify(record))", old_record)
        page.reload()
        page.get_by_role('button', name='会话列表', exact=True).click()
        threads.get_by_role('button', name='旧版活动通知').click()
        expect(turns).to_have_count(1)
        expect(turns.first.locator('.assistant-text')).to_have_text(old_record['assistant'])
        expect(turns.first.locator('.run-detail')).to_have_count(0)
        print('已验证多轮聊天、回车与输入法、图片、分轮账单、刷新恢复、窄屏会话切换。')
    finally:
        page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        try:
            check(browser)
            check_streamed_reply(browser)
        finally:
            browser.close()
