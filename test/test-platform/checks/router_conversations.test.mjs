import assert from 'node:assert/strict'
import test from 'node:test'
import { useRouterConversations } from '../src/api/routerConversations.ts'

function memoryStorage() {
  const entries = new Map()
  return { get length() { return entries.size }, key: index => [...entries.keys()][index] ?? null,
    getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) }
}

function browserStorage(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const session = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const storage = memoryStorage()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, writable: true, value: undefined })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
    if (session) Object.defineProperty(globalThis, 'sessionStorage', session)
    else delete globalThis.sessionStorage
  })
  return storage
}

const previewLabel = '【分流预览，步骤尚未执行】\n'

test('调整设置后重试沿用原话和原先的上下文，刷新、多次失败及旧的错误文本回复也适用', t => {
  browserStorage(t)
  const store = useRouterConversations()
  const id = store.activeConversation.value.id
  store.finishTurn(id, store.beginTurn(id, '人物穿红衣'), { status: 'complete', assistant: '记下了' })
  const prompt = '帮我找一张喜羊羊的图片并将它真人化'
  const source = store.beginTurn(id, prompt)
  store.finishTurn(id, source, { status: 'complete', assistant: '我无法直接执行图片生成任务。' })
  const expected = { task: prompt, retryOf: source, history: [{ user: '人物穿红衣', assistant: '记下了' }] }
  for (let i = 0; i < 8; i++) {
    const command = i % 2 ? '重试' : '配置改好了，再试一次'
    const request = store.requestFor(id, command)
    assert.deepEqual(request, expected)
    store.finishTurn(id, store.beginTurn(id, command, request.retryOf), { status: 'failed', assistant: 'HTTP 403' })
  }
  assert.deepEqual(useRouterConversations().requestFor(id, '重试'), expected)
  assert.equal(store.historyFor(id).at(-1).user, prompt)
  assert.equal(store.requestFor(id, '不要重试').task, '不要重试')
  assert.throws(() => store.requestFor(store.newConversation(), '重试'), /没有可重试/)
})

test('有部分成功的任务先指定要重试的步骤', t => {
  browserStorage(t)
  const store = useRouterConversations()
  const id = store.activeConversation.value.id
  store.finishTurn(id, store.beginTurn(id, '生成海报和邀请函'), { status: 'failed', assistant: '第二步失败',
    detail: { mode: 'hybrid', planner: '2B', total: '1', steps: [{ role: 'image', task: '生成海报', state: '已完成', deps: [] }] } })
  assert.throws(() => store.requestFor(id, '重试'), /已有部分步骤完成/)
})

test('旧会话恢复未派发的原需求，已尝试出图后不再标记待办', t => {
  browserStorage(t)
  const store = useRouterConversations()
  const id = store.activeConversation.value.id
  const original = '帮我找一张喜羊羊的图片并将它真人化行不行'
  store.finishTurn(id, store.beginTurn(id, original), { status: 'failed',
    assistant: '本地模型只能处理文本，图片生成请选择混合执行或中转站执行。已展示模型推荐，所有步骤均未派发。' })
  store.finishTurn(id, store.beginTurn(id, '我开启混合执行了'), { status: 'complete', assistant: '请问要执行什么任务？' })
  assert.equal(useRouterConversations().historyFor(id)[0].pendingLocalImage, true)
  store.finishTurn(id, store.beginTurn(id, '就上面说的那个需求呀'), { status: 'complete', assistant: '生成了一张图',
    detail: { mode: 'hybrid', planner: '2B', total: '1', steps: [{ role: 'image', task: original, deps: [], state: '已完成' }] } })
  assert.equal(useRouterConversations().historyFor(id)[0].pendingLocalImage, undefined)
})

test('各标签页刷新时恢复自己的会话，重新打开或禁用会话存储时恢复最近选择', t => {
  browserStorage(t)
  const tabA = memoryStorage()
  const tabB = memoryStorage()
  globalThis.sessionStorage = tabA
  const a = useRouterConversations()
  const first = a.activeConversation.value.id
  a.finishTurn(first, a.beginTurn(first, '甲的问题'), { status: 'complete', assistant: '甲的回答' })
  globalThis.sessionStorage = tabB
  const b = useRouterConversations()
  assert.equal(b.activeConversation.value.id, first)
  const second = b.newConversation()
  b.finishTurn(second, b.beginTurn(second, '乙的问题'), { status: 'complete', assistant: '乙的回答' })
  globalThis.sessionStorage = tabA
  assert.equal(useRouterConversations().activeConversation.value.id, first)
  globalThis.sessionStorage = tabB
  assert.equal(useRouterConversations().activeConversation.value.id, second)
  globalThis.sessionStorage = memoryStorage()
  assert.equal(useRouterConversations().activeConversation.value.id, second)
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('被禁用') } })
  const fallback = useRouterConversations()
  assert.equal(fallback.activeConversation.value.id, second)
  fallback.selectConversation(first)
  assert.equal(useRouterConversations().activeConversation.value.id, first)
})

test('刷新恢复多个独立会话，失败和中断保留原需求及未完成状态', t => {
  browserStorage(t)
  const running = useRouterConversations()
  const first = running.activeConversation.value.id
  for (const status of ['preview', 'failed', 'complete']) {
    const turn = running.beginTurn(first, status)
    running.finishTurn(first, turn, { status, assistant: status + '结果' })
  }
  const interrupted = running.beginTurn(first, '中途关闭')
  const second = running.newConversation()
  const secondTurn = running.beginTurn(second, '另一项任务')
  running.finishTurn(second, secondTurn, { status: 'complete', assistant: '第二段会话' })

  const restored = useRouterConversations()
  assert.equal(restored.activeConversation.value.id, second)
  restored.selectConversation(first)
  assert.deepEqual(restored.historyFor(first), [
    { user: 'preview', assistant: previewLabel + 'preview结果' }, { user: 'failed', assistant: '此轮未取得完整结果。' },
    { user: 'complete', assistant: 'complete结果' }, { user: '中途关闭', assistant: '此轮未取得完整结果。' },
  ])
  assert.equal(restored.activeConversation.value.turns.find(turn => turn.id === interrupted).status, 'failed')
  assert.deepEqual(restored.activeConversation.value.turns.map(turn => turn.status), ['preview', 'failed', 'complete', 'failed'])
  assert.deepEqual(restored.historyFor(second), [{ user: '另一项任务', assistant: '第二段会话' }])
  assert.deepEqual(restored.historyFor(restored.newConversation()), [])
})

test('记忆最多六轮，长回复共用六千个字符并保留末尾，回看保留完整文本', t => {
  browserStorage(t)
  const store = useRouterConversations()
  const chat = store.activeConversation.value.id
  for (let n = 1; n <= 9; n++) {
    const id = store.beginTurn(chat, '问题' + n)
    store.finishTurn(chat, id, { status: n % 2 ? 'complete' : 'preview', assistant: '答' + n })
  }
  assert.deepEqual(store.historyFor(chat).map(turn => turn.user), ['问题4', '问题5', '问题6', '问题7', '问题8', '问题9'])
  const user = '🥭'.repeat(3500)
  const answer = '起点' + '🍑'.repeat(5800) + '终点'
  const long = store.beginTurn(chat, user)
  store.finishTurn(chat, long, { status: 'complete', assistant: answer })
  const history = store.historyFor(chat)
  assert.equal(history.length, 1)
  assert.equal(Array.from(history[0].user + history[0].assistant).length, 6000)
  assert.ok(history[0].assistant.startsWith('起点') && history[0].assistant.endsWith('终点'))
  assert.equal(useRouterConversations().activeConversation.value.turns.at(-1).assistant, answer)
})

test('裁剪超长预览保留完整的未执行标记，剩余空间太小时整轮舍弃', t => {
  browserStorage(t)
  const store = useRouterConversations()
  for (const remaining of [6000, previewLabel.length + 4, previewLabel.length + 3, 2]) {
    const chat = store.newConversation()
    const plan = store.beginTurn(chat, '甲'.repeat(4000))
    store.finishTurn(chat, plan, { status: 'preview', assistant: '🌵'.repeat(7000) })
    if (remaining < 6000) {
      const recent = store.beginTurn(chat, '问')
      store.finishTurn(chat, recent, { status: 'complete', assistant: '🌙'.repeat(5999 - remaining) })
    }
    const history = store.historyFor(chat)
    const size = Array.from(history.map(turn => turn.user + turn.assistant).join('')).length
    if (remaining >= previewLabel.length + 4) {
      assert.ok(history[0].assistant.startsWith(previewLabel + '🌵'))
      assert.equal(size, 6000)
    } else {
      assert.equal(history.length, 1)
      assert.equal(history[0].user, '问')
      assert.equal(size, 6000 - remaining)
    }
  }
})

test('切换会话时延迟的回复保存在原会话，存储只包含文字', t => {
  const storage = browserStorage(t)
  const store = useRouterConversations()
  const first = store.activeConversation.value.id
  const turn = store.beginTurn(first, '生成图片')
  const second = store.newConversation()
  store.finishTurn(first, turn, { status: 'complete', assistant: '生成成功 data:image/png;base64,QQ==', settings: { key: '私有密钥' } })
  assert.equal(store.activeConversation.value.id, second)
  assert.deepEqual(store.historyFor(second), [])
  const restored = useRouterConversations()
  assert.equal(restored.activeConversation.value.id, second)
  assert.deepEqual(restored.historyFor(first), [{ user: '生成图片', assistant: '生成成功 〔已省略文件数据〕' }])
  const saved = Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i))).join('')
  assert.doesNotMatch(saved, /私有密钥|base64/)
})

test('存储空间不足时保留本页对话并显示错误', t => {
  const storage = browserStorage(t)
  storage.setItem = () => { throw new Error('无可用空间') }
  const store = useRouterConversations()
  const chat = store.activeConversation.value.id
  const id = store.beginTurn(chat, '问题')
  store.finishTurn(chat, id, { status: 'complete', assistant: '答案' })
  assert.match(store.storageError.value, /未能保存/)
  assert.deepEqual(store.historyFor(chat), [{ user: '问题', assistant: '答案' }])
})

test('每轮独立保存模型、费用与错误，成品正文只写一次，图片数据不写入文字记录', t => {
  const storage = browserStorage(t)
  const store = useRouterConversations()
  const chat = store.activeConversation.value.id
  const turn = store.beginTurn(chat, '撰写章节并配图')
  const content = '章节正文只保存一次'
  const assistant = '# 目录\n\n' + content
  const detail = { mode: 'hybrid', planner: '2B', total: '0.002', planningSeconds: 2.7,
    documentResult: { title: '目录', content: assistant }, steps: [
      { role: 'text', deps: [], task: '写章节', state: '已完成', executor: 'local', answer: content },
      { role: 'image', deps: [1], task: '绘图', state: '已完成', model: 'image-sample', charge: '0.002',
        usage: [20, 30], imageUrl: 'data:image/png;base64,QWJjZA==', error: '诊断包含 my-private-key' },
    ], settings: { key: 'my-private-key' } }
  store.finishTurn(chat, turn, { status: 'complete', assistant, detail }, 'my-private-key')
  assert.equal(store.activeConversation.value.turns[0].detail.steps[1].imageUrl, 'data:image/png;base64,QWJjZA==')
  detail.steps[1].model = '下一轮的模型'
  const saved = Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i))).join('')
  assert.doesNotMatch(saved, /my-private-key|base64|下一轮的模型/)
  assert.equal(saved.split(content).length - 1, 1)
  const restored = useRouterConversations().activeConversation.value.turns[0].detail
  assert.equal(restored.total, '0.002')
  assert.equal(restored.documentResult.content, assistant)
  assert.equal(restored.steps[0].answer, content)
  assert.deepEqual(restored.steps[1].usage, [20, 30])
  assert.equal(restored.steps[1].model, 'image-sample')
  assert.equal(restored.steps[1].imageUrl, undefined)
  assert.equal(restored.steps[1].imageError, undefined)
  assert.equal(restored.steps[1].error, '诊断包含 ••••')
  assert.deepEqual(store.historyFor(chat), [{ user: '撰写章节并配图', assistant }])
})

test('详情超出浏览器容量时仍保存本轮问答', t => {
  const storage = browserStorage(t)
  const set = storage.setItem
  storage.setItem = (key, value) => {
    if (value.length > 500) throw new Error('空间不足')
    set(key, value)
  }
  const store = useRouterConversations()
  const id = store.activeConversation.value.id
  const turn = store.beginTurn(id, '问候')
  store.finishTurn(id, turn, { status: 'complete', assistant: '早上好', detail: {
    mode: 'local', planner: '2B', total: '0', steps: [{ role: 'text', state: '已完成', task: '步骤', deps: [], reason: '长'.repeat(700) }],
  } })
  assert.ok(store.activeConversation.value.turns[0].detail)
  assert.match(store.storageError.value, /文字已保存/)
  const restored = useRouterConversations()
  assert.deepEqual(restored.historyFor(id), [{ user: '问候', assistant: '早上好' }])
  assert.equal(restored.activeConversation.value.turns[0].detail, undefined)
})
