"""用本机 Edge 和真实本地模型，验证刷新后的追问和不同会话的隔离。"""

from playwright.sync_api import expect, sync_playwright

from chat_controls import open_chat, send_turn


def send(page, question):
    page.get_by_label('执行方式').select_option('local')
    page.get_by_label('任务内容').fill(question)
    turn, response = send_turn(page, 'complete')
    body = response.request.post_data_json
    assert body['mode'] == 'local' and not body['key'] and not body['baseUrl']
    return turn.locator('.assistant-text').inner_text(), body.get('history', [])


def main():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        try:
            page = browser.new_page()
            open_chat(page)
            threads = page.get_by_role('navigation', name='会话列表')
            log = page.get_by_role('region', name='对话记录')
            first = '活动暗号是青瓷松塔，集合地点是银杏书屋。请写一句集合通知，原样保留暗号和地点。'
            answer, history = send(page, first)
            assert not history
            original_title = threads.locator('[aria-current=true]').inner_text()
            assert '青瓷松塔' in answer and '银杏书屋' in answer, answer
            page.reload()
            expect(threads.locator('[aria-current=true]')).to_have_text(original_title)
            expect(log.locator('.assistant-text').last).to_contain_text(answer)
            follow_up = '把刚才的集合地点改成月台书屋。只回复新的通知，原样保留暗号。'
            rewritten, history = send(page, follow_up)
            assert len(history) == 1 and history[0]['user'] == first and answer.strip() in history[0]['assistant'], (history, answer)
            assert '青瓷松塔' in rewritten and '月台书屋' in rewritten, rewritten
            print('刷新后本地模型的追问回复：', rewritten, flush=True)
            page.get_by_role('button', name='新建对话').click()
            expect(log.locator('.conversation-turn')).to_have_count(0)
            _, history = send(page, '只输出一句问候语。')
            assert not history
            expect(log).not_to_contain_text('青瓷松塔')
            threads.get_by_role('button').filter(has_text=first[:9]).click()
            expect(log).to_contain_text(rewritten)
            print('新对话的模型请求未携带旧历史，切回旧对话可查看两轮文字。')
            page.get_by_role('button', name='新建对话').click()
            page.get_by_label('执行方式').select_option('preview')
            page.get_by_label('任务内容').fill('给书屋画一张夜读海报。')
            send_turn(page, 'preview')
            reply, plan = send(page, '之前的海报实际画好了吗？只说明当前完成状态。')
            assert len(plan) == 1 and '尚未执行' in plan[0]['assistant'], plan
            assert any(word in reply for word in ['未', '没有', '还没']), reply
            print('对预览的本地追问：', reply, flush=True)
        finally:
            browser.close()


if __name__ == '__main__':
    main()
