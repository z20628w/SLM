import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Connect, Plugin } from 'vite'
import { loadBabelArkPricing } from './babelArkPricing.ts'
import { babelArkBase, readBabelArkUsage } from './babelArkUsage.ts'
import { localModelWorker } from './localModelWorker.ts'

const script = fileURLToPath(new URL('../python/router_demo/web_run.py', import.meta.url))
const installed = join(homedir(), '.workbuddy/binaries/python/envs/slmchk/Scripts/python.exe')
const loopback = new Set(['::1', '127.0.0.1', '::ffff:127.0.0.1'])
const imageModels = ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']

function sendJson(res: ServerResponse, status: number, data: object) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function checkBabelArkModel(res: ServerResponse, body: Buffer) {
  let input
  try { input = JSON.parse(body.toString('utf8')) }
  catch { return sendJson(res, 400, { error: '模型检查请求需要有效的 JSON' }) }
  const { baseUrl, key, model } = input ?? {}
  if (typeof baseUrl !== 'string' || baseUrl.trim().replace(/\/+$/, '') !== babelArkBase) {
    return sendJson(res, 400, { error: '此检查仅支持 BabelArk 的 API 根地址 https://api.babelark.ai/v1' })
  }
  if (typeof key !== 'string' || !key.trim() || /[\r\n]/.test(key.trim()) || typeof model !== 'string' || !model.trim()) {
    return sendJson(res, 400, { error: '请填写 API 密钥和模型 ID' })
  }

  const signal = AbortSignal.timeout(12000)
  try {
    const upstream = await fetch(babelArkBase + '/models', {
      method: 'GET', headers: { Authorization: 'Bearer ' + key.trim(), Accept: 'application/json' },
      redirect: 'manual', signal,
    })
    if (!upstream.ok) {
      await upstream.body?.cancel()
      const status = upstream.status
      const hint = status === 401 ? '请核对当前密钥是否有效。'
        : status === 403 ? '该次目录查询被拒绝，请核对密钥所属分组和读取模型目录的权限。'
        : status === 429 ? '查询过于频繁，请稍后再试。'
        : '请到中转站核对模型目录。'
      return sendJson(res, status >= 400 ? status : 502, { error: `BabelArk 模型目录返回 HTTP ${status}。${hint}` })
    }
    const catalog = await upstream.json()
    if (!Array.isArray(catalog?.data) || !catalog.data.every((entry: { id?: unknown } | null) => typeof entry?.id === 'string')) {
      return sendJson(res, 502, { error: 'BabelArk 返回了无法识别的模型目录' })
    }
    const ids = new Set<string>(catalog.data.map((entry: { id: string }) => entry.id))
    return sendJson(res, 200, { listed: ids.has(model.trim()), availableImageModels: imageModels.filter(id => ids.has(id)) })
  } catch {
    return sendJson(res, signal.aborted ? 504 : 502, { error: signal.aborted ? 'BabelArk 模型目录查询超时' : '未能读取 BabelArk 模型目录，请检查网络连接' })
  }
}

/** 同源本机接口。模型目录检查独立于占用 GPU 的运行请求。 */
export default function taskRouter(): Plugin {
  let busy = false
  let preparing: { model: string; done: Promise<void> } | undefined
  let reloadAfterRun = false
  const worker = localModelWorker(model => spawn(process.env.SLM_ROUTER_PYTHON || (existsSync(installed) ? installed : 'python'),
    ['-B', '-u', script, '--worker', model, String(process.pid)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_PROGRESS_BARS: '1' },
    }))
  const handle: Connect.NextHandleFunction = async (req, res, next) => {
    const checking = req.url === '/api/task-router/check-model'
    const pricing = req.url === '/api/task-router/babelark-pricing'
    const usage = req.url === '/api/task-router/babelark-usage'
    const prepare = req.url === '/api/task-router/prepare'
    if (!checking && !pricing && !usage && !prepare && req.url !== '/api/task-router/run') return next()
    const reject = (status: number, message: string) => sendJson(res, status, { error: message })
    const host = req.headers.host || ''
    if (!loopback.has(req.socket.remoteAddress || '') || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
      || (req.headers.origin && !['http://' + host, 'https://' + host].includes(req.headers.origin))) {
      return reject(403, '请从本机测试台打开任务分流')
    }
    if (pricing) {
      if (req.method !== 'GET') return reject(405, '请使用 GET 查询报价')
      const signal = AbortSignal.timeout(12000)
      try { sendJson(res, 200, await loadBabelArkPricing(signal)) }
      catch (error) {
        const message = error instanceof Error && error.message.startsWith('BabelArk') ? error.message : '无法读取 BabelArk 公开报价，请稍后再试'
        reject(signal.aborted ? 504 : 502, signal.aborted ? 'BabelArk 公开报价查询超时' : message)
      }
      return
    }
    if (req.method !== 'POST') return reject(405, '请使用 POST 提交任务')
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reject(415, '需要 JSON 请求')
    const chunks: Buffer[] = []
    let length = 0
    try {
      for await (const chunk of req) {
        length += chunk.length
        if (length > 128 * 1024) return reject(413, '请求过大')
        chunks.push(chunk)
      }
    } catch { return }
    if (checking) return checkBabelArkModel(res, Buffer.concat(chunks))
    if (usage) {
      const result = await readBabelArkUsage(Buffer.concat(chunks))
      return sendJson(res, result.status, result.data)
    }
    let data
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    catch { return reject(400, '任务需要有效的 JSON') }
    if (!['0.8b', '2b', '4b'].includes(data?.planner)) return reject(400, '本地模型型号无效')
    if (prepare) {
      const model: string = data.planner
      try {
        if (preparing?.model === model) await preparing.done
        else if (worker.readyModel() === model && !preparing) {
          if (!busy) worker.renew()
        } else if (!data.existingOnly) {
          if (busy) return reject(409, '本地执行器正忙，请稍后重试')
          busy = true
          const done = worker.run(model, JSON.stringify({ operation: 'prepare', planner: model }),
            new AbortController().signal, line => {
              const event = JSON.parse(line.toString())
              if (event.type === 'error') throw new Error(event.message)
            }).finally(() => {
              preparing = undefined
              busy = false
              if (reloadAfterRun) { void worker.release(); reloadAfterRun = false }
            })
          preparing = { model, done }
          await done
          if (worker.readyModel() !== model) return reject(503, '所选模型尚未就绪，请重试')
        }
        return sendJson(res, 200, { readyModel: preparing ? null : worker.readyModel() })
      } catch (error) {
        return reject(503, error instanceof Error ? error.message : '本地模型加载失败')
      }
    }
    if (busy) return reject(409, '本地模型正在处理另一个任务，请稍后重试')
    if (data.requireReady && worker.readyModel() !== data.planner) {
      return sendJson(res, 409, { code: 'model_not_ready', error: '所选模型已释放或已切换，请重新启用后发送。' })
    }
    delete data.operation
    busy = true
    const controller = new AbortController()
    const cancel = () => controller.abort()
    res.once('close', cancel)
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' })
    res.flushHeaders()
    try {
      if (!res.destroyed) {
        await worker.run(data.planner, JSON.stringify(data), controller.signal, async line => {
          if (!res.write(line)) await once(res, 'drain', { signal: controller.signal })
        })
      }
    } catch (e) {
      if (!res.destroyed) {
        const message = e instanceof Error && (e.message.startsWith('本地推理进程') || e.message.startsWith('无法启动 Python'))
          ? e.message : '本地执行连接中断，请核对已经发出的调用'
        res.write(JSON.stringify({ type: 'error', message }) + '\n')
      }
    } finally {
      res.off('close', cancel)
      if (reloadAfterRun) {
        void worker.release()
        reloadAfterRun = false
      }
      busy = false
      if (!res.destroyed) res.end()
    }
  }
  return {
    name: 'local-task-router',
    configureServer(server) {
      server.httpServer?.once('close', worker.release)
      if (server.watcher) {
        const directories = [dirname(script), resolve(dirname(script), '../scripts')]
        server.watcher.add(directories)
        server.watcher.on('all', (event, path) => {
          if (event === 'add' || !path.endsWith('.py') || basename(path).startsWith('test_')
              || !directories.includes(dirname(resolve(path)))) return
          // 热更新等待本轮交付，后续请求使用修改后的代码。
          if (busy) reloadAfterRun = true
          else void worker.release()
        })
      }
      server.middlewares.use(handle)
    },
    configurePreviewServer(server) {
      server.httpServer?.once('close', worker.release)
      server.middlewares.use(handle)
    },
    closeBundle: worker.release,
  }
}
