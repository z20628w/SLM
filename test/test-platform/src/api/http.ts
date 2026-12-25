// 执行器 API 的 fetch 封装
// 当前端需要接入真实执行器后端时，只需设置环境变量 VITE_API_BASE_URL（例如 http://localhost:8788）
// 不设置时（开发期）请求走同源 /api/*，由 vite.config.ts 里的 mock 中间件接管（数据源仍是 src/data/*.ts）

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

// 读取 Vite 注入的环境变量。用一次类型转换读取，避免与 @types/node 的 ImportMeta 全局声明冲突。
interface ViteEnv {
  readonly VITE_API_BASE_URL?: string
}
const env = (import.meta as unknown as { env?: ViteEnv }).env ?? {}

/** 执行器后端基址；为空表示同源（开发期走 mock 中间件） */
export const API_BASE: string = env.VITE_API_BASE_URL ?? ''

async function parse<T>(res: Response, label: string): Promise<T> {
  if (!res.ok) {
    let detail = ''
    try {
      const body = (await res.json()) as { error?: string }
      detail = body.error ? `: ${body.error}` : ''
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, `${label} -> HTTP ${res.status}${detail}`)
  }
  return (await res.json()) as T
}

export async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { Accept: 'application/json' },
  })
  return parse<T>(res, `GET ${path}`)
}

export async function postJson<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return parse<T>(res, `POST ${path}`)
}
