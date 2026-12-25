// 本地 ONNX 模型静态服务（Vite 插件，位于 src 之外，由 tsconfig.node 提供 node 类型）
// 把 E:\SLM\model 以 /models/* 同源暴露，让浏览器内 SLM 面板无需另起 8787 即可读本地模型。
// 逻辑与 browser/server.mjs 的 /models 处理一致，并补了 Range 支持（大 .onnx_data 断点续传更稳）。
import type { Plugin, ViteDevServer, Connect } from 'vite'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'

const MODEL_ROOT = 'E:/SLM/model'

const TYPES: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.onnx': 'application/octet-stream',
  '.onnx_data': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.jinja': 'text/plain; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
}

export default function modelServe(): Plugin {
  return {
    name: 'slm-model-serve',
    configureServer(server: ViteDevServer) {
      const handler: Connect.NextHandleFunction = async (req, res) => {
        try {
          const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '')
          const abs = path.resolve(MODEL_ROOT, rel)
          // 防目录穿越
          if (abs !== path.resolve(MODEL_ROOT) && !abs.startsWith(path.resolve(MODEL_ROOT) + path.sep)) {
            res.statusCode = 403
            return res.end('forbidden')
          }
          let st
          try {
            st = await stat(abs)
          } catch {
            res.statusCode = 404
            return res.end('not found')
          }
          if (st.isDirectory()) {
            res.statusCode = 404
            return res.end('no directory listing')
          }
          const ext = path.extname(abs).toLowerCase()
          res.setHeader('Access-Control-Allow-Origin', '*')
          res.setHeader('Content-Type', TYPES[ext] || 'application/octet-stream')
          res.setHeader('Accept-Ranges', 'bytes')
          const total = st.size
          const range = req.headers.range
          if (range && /^bytes=/.test(range)) {
            const m = /bytes=(\d*)-(\d*)/.exec(range as string)
            const start = m && m[1] ? parseInt(m[1], 10) : 0
            let end = m && m[2] ? parseInt(m[2], 10) : total - 1
            if (isNaN(start) || isNaN(end) || start > end || end >= total) {
              res.statusCode = 416
              return res.end('Range Not Satisfiable')
            }
            res.statusCode = 206
            res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`)
            res.setHeader('Content-Length', String(end - start + 1))
            createReadStream(abs, { start, end }).pipe(res)
          } else {
            res.setHeader('Content-Length', String(total))
            createReadStream(abs).pipe(res)
          }
        } catch (e) {
          res.statusCode = 500
          res.end(String(e))
        }
      }
      server.middlewares.use('/models', handler)
    },
  }
}
