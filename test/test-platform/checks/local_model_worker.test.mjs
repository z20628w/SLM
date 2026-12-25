import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { localModelWorker } from '../localModelWorker.ts'

// 和 Python 常驻进程使用相同的逐行协议，不加载权重或连接中转站。
const script = `
const { createInterface } = require('node:readline')
createInterface({ input: process.stdin }).on('line', line => {
  const input = JSON.parse(line)
  process.stdout.write(JSON.stringify({ type: 'start', task: input.task, pid: process.pid }) + '\\n')
  if (input.task === 'wait') return
  if (input.task === 'image') {
    process.stdout.write(JSON.stringify({ type: 'image', data: 'A'.repeat(2 * 1024 * 1024) }) + '\\n\\n')
    return
  }
  if (input.task === 'crash') {
    process.stdout.write('{"partial":', () => process.exit(4))
    return
  }
  const text = Buffer.from(JSON.stringify({ type: 'result', answer: '生成回复' }) + '\\r\\n\\r\\n')
  const split = text.indexOf(Buffer.from('生')) + 1
  process.stdout.write(text.subarray(0, split))
  setImmediate(() => process.stdout.write(text.subarray(split)))
})
`

function fixture(t, idleMs) {
  const children = []
  const worker = localModelWorker(() => {
    for (const old of children) assert.ok(old.exitCode !== null || old.signalCode !== null, '旧进程应先退出')
    const child = spawn(process.execPath, ['-e', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    children.push(child)
    return child
  }, idleMs)
  t.after(() => worker.release())
  async function run(model, task, abort = new AbortController(), output = () => {}) {
    const events = []
    await worker.run(model, JSON.stringify({ task }), abort.signal, line => {
      const event = JSON.parse(line.toString())
      events.push(event)
      return output(event)
    })
    return events
  }
  return { children, worker, run }
}

test('连续请求复用进程且响应独立，切型后释放旧进程，闲置后重新冷启', async t => {
  const { children, run } = fixture(t, 120)
  const first = await run('2b', '第一轮')
  const second = await run('2b', '第二轮')
  assert.deepEqual(first.map(item => item.type), ['start', 'result'])
  assert.equal(first[1].answer, '生成回复')
  assert.equal(second[0].task, '第二轮')
  assert.equal(first[0].pid, second[0].pid)
  const third = await run('4b', '换型号')
  assert.notEqual(third[0].pid, second[0].pid)
  await once(children.at(-1), 'close')
  assert.notEqual((await run('4b', '重新发送'))[0].pid, third[0].pid)
})

test('断开立即停止执行，中途退出丢弃残行，恢复时不自动重派', async t => {
  const { children, run } = fixture(t)
  const abort = new AbortController()
  await assert.rejects(run('2b', 'wait', abort, () => abort.abort()), /aborted/i)
  const events = []
  await assert.rejects(run('2b', 'crash', undefined, event => events.push(event)), /提前退出/)
  assert.deepEqual(events.map(event => event.type), ['start'])
  assert.equal(children.length, 2)
  assert.equal((await run('2b', '继续'))[1].answer, '生成回复')
  assert.equal(children.length, 3)
})

test('大图片逐行交付，慢客户端可暂停后续输出', async t => {
  const { run } = fixture(t)
  let drained = false
  await run('2b', 'image', undefined, async event => {
    if (event.type === 'start') {
      await new Promise(resolve => setTimeout(resolve, 80))
      drained = true
    } else {
      assert.equal(drained, true)
      assert.equal(event.data.length, 2 * 1024 * 1024)
    }
  })
})

test('虚拟环境启动器与继承输出的后代不会阻塞退役', async t => {
  const installed = join(homedir(), '.workbuddy/binaries/python/envs/slmchk/Scripts/python.exe')
  const python = process.env.SLM_ROUTER_PYTHON || (existsSync(installed) ? installed : 'python')
  const inner = [
    'import subprocess,sys,json',
    'p=subprocess.Popen([sys._base_executable,"-B","-c","import time;time.sleep(5)"],stdin=subprocess.DEVNULL)',
    'for line in sys.stdin:',
    ' print(json.dumps({"helper":p.pid}),flush=True)',
    ' print(flush=True)',
  ].join('\n')
  const launcher = 'import subprocess,sys;subprocess.run([sys.executable,"-B","-u","-c",sys.argv[1]])'
  const worker = localModelWorker(() => spawn(python, ['-B', '-u', '-c', launcher, inner],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }))
  t.after(() => worker.release())
  let helper
  await worker.run('2b', '{}', new AbortController().signal, line => { helper = JSON.parse(line).helper })
  assert.ok(Number.isSafeInteger(helper) && helper > 0)
  const begin = Date.now()
  try {
    await worker.release()
    assert.ok(Date.now() - begin < 3000, 'Python 后代仍持输出管道时即可释放执行槽')
  } finally {
    try { process.kill(helper, 'SIGKILL') } catch { /* 直接进程退出时也可能已被系统一并回收。 */ }
  }
})
