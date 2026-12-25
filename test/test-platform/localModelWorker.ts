import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'

type WorkerProcess = ChildProcessByStdio<Writable, Readable, null>

// 只转发完整 JSON 行。子进程在图片的 Base64 中途退出时，浏览器仍能读到后续错误。
async function* outputLines(output: Readable) {
  let parts: Buffer[] = []
  for await (const chunk of output) {
    const bytes = chunk as Buffer
    let start = 0
    let end = bytes.indexOf(10)
    while (end >= 0) {
      parts.push(bytes.subarray(start, end + 1))
      yield parts.length === 1 ? parts[0] : Buffer.concat(parts)
      parts = []
      start = end + 1
      end = bytes.indexOf(10, start)
    }
    if (start < bytes.length) parts.push(bytes.subarray(start))
  }
}

function session(model: string, child: WorkerProcess) {
  const lines = outputLines(child.stdout)
  const closePipes = () => {
    // Windows 虚拟环境可能经启动器创建 Python，后代进程也可能继承标准输出。
    // 空闲时关闭输入结束读取，关闭本地读端避免等待其他继承者。
    child.stdin.destroy()
    child.stdout.destroy()
  }
  const kill = () => {
    closePipes()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  child.once('exit', closePipes)
  process.once('exit', kill)
  let failedToStart = false
  child.once('error', () => { failedToStart = true })
  child.stdin.on('error', kill)
  const closed = new Promise<void>(resolve => child.once('close', () => {
    process.off('exit', kill)
    resolve()
  }))
  return { model, child, lines, kill, closed, ready: false, failedToStart: () => failedToStart }
}

/** 至多保留一个本地进程。调用方占有执行槽直至流结束，任何中断都不自动重发。 */
export function localModelWorker(spawnModel: (model: string) => WorkerProcess, idleMs = 5 * 60_000) {
  let current: ReturnType<typeof session> | undefined
  let retiring: Promise<void> = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined

  function readyModel() {
    return current?.ready && current.child.exitCode === null && current.child.signalCode === null ? current.model : null
  }

  function renew() {
    clearTimeout(timer)
    timer = setTimeout(release, idleMs)
    timer.unref()
  }

  function release() {
    clearTimeout(timer)
    if (current) {
      retiring = current.closed
      current.kill()
      current = undefined
    }
    return retiring
  }

  async function run(model: string, request: string, signal: AbortSignal, output: (line: Buffer) => void | Promise<void>) {
    clearTimeout(timer)
    if (current && (current.model !== model || current.child.exitCode !== null || current.child.signalCode !== null)) release()
    await retiring
    signal.throwIfAborted()
    const active = current ??= session(model, spawnModel(model))
    const cancel = () => { if (current === active) release() }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      active.child.stdin.write(request + '\n')
      while (true) {
        const { value, done } = await active.lines.next()
        signal.throwIfAborted()
        if (done) throw new Error(active.failedToStart() ? '无法启动 Python，请配置 SLM_ROUTER_PYTHON'
          : '本地推理进程提前退出，请核对已经发出的调用')
        if (value.length === 1 || (value.length === 2 && value[0] === 13)) break
        if (!active.ready && value.length < 512 && JSON.parse(value.toString()).type === 'modelReady') active.ready = true
        await output(value)
      }
      renew()
    } catch (error) {
      cancel()
      signal.throwIfAborted()
      if ((error as NodeJS.ErrnoException)?.code === 'ERR_STREAM_PREMATURE_CLOSE') {
        throw new Error('本地推理进程提前退出，请核对已经发出的调用')
      }
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  return { run, release, readyModel, renew }
}
