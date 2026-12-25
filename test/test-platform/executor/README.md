# 执行器后端（最小桩）

`server.mjs` 是一个**独立的 Node HTTP 服务**，实现与 `apiMock.ts`（Vite 开发期中间件）**完全相同**的 API 契约。
它的存在意义：让前端能在「真实后端模式」下完整跑通，而不是只依赖 Vite mock 中间件。

> 这是「最小桩」，不是生产后端：
> - 数据集是内置的桩数据（真实环境应由配置中心 / 数据库提供）；
> - 运行产生的报告存在**内存**里，进程重启即丢失（真实环境应落库）；
> - 执行是**确定性模拟**（沿用已知规则：mall-A 的 B 端金额 UI 格式化断言必失败），
>   真实环境由 Playwright / API Driver 替换。

## 启动

```bash
npm run executor
# 等价于：node executor/server.mjs（默认端口 8788）
```

输出示例：

```
[executor] 真实执行器后端桩已启动: http://localhost:8788/api
[executor] 前端接入: set VITE_API_BASE_URL=http://localhost:8788 && npm run dev
```

## 前端接入真实后端

另开一个终端：

```bash
# Windows (cmd)
set VITE_API_BASE_URL=http://localhost:8788 && npm run dev

# Windows (PowerShell)
$env:VITE_API_BASE_URL="http://localhost:8788"; npm run dev

# Linux / macOS
VITE_API_BASE_URL=http://localhost:8788 npm run dev
```

前端 `src/api/http.ts` 读到 `VITE_API_BASE_URL` 后，请求直接发往 `http://localhost:8788/api/...`，
Vite 的 mock 中间件自动让位（浏览器请求的是绝对地址，不会落到 `/api` 中间件）。

本服务已开启 CORS（`Access-Control-Allow-Origin: *` 并响应 `OPTIONS` 预检），
因此跨端口（5174 → 8788）调用不会被浏览器拦下。

## 可选：真实浏览器烟测（Playwright）

默认不依赖 Playwright。若要真跑一次浏览器：

```bash
npm i -D playwright
npx playwright install chromium

# Windows (cmd)
set PLAYWRIGHT=1
set TARGET_URL=https://admin.example.test
npm run executor
```

- `PLAYWRIGHT=1` 时尝试 `import('playwright')`，用 `chromium` 打开 `TARGET_URL`（缺省取项目 `b_side.url`），
  记录 `GET → status / 耗时 / title` 作为第 1 条步骤证据；
- **装不上或没配 `TARGET_URL` 会自动降级为模拟执行**，并在日志里说明，不会崩。

## API 契约

| 方法 | 路径 | 说明 |
|------|------|------|
| GET  | `/api/projects` | 项目配置列表 |
| GET  | `/api/projects/:id` | 单个项目 |
| GET  | `/api/scenarios` | 场景列表 |
| GET  | `/api/scenarios/:id` | 单个场景 |
| POST | `/api/scenarios/:id/runs` | 触发执行，body 可带 `{ plan }`（浏览器内 SLM 生成的编排计划） |
| GET  | `/api/probes` | 探针列表 |
| GET  | `/api/probes/:id` | 单个探针 |
| GET  | `/api/reports` | 报告列表（新生成的在前） |
| GET  | `/api/reports/:id` | 单个报告 |

`POST .../runs` 返回：

```json
{ "run_id": "run-1760...", "status": "completed", "scenario_id": "order_cross_check", "report_id": "R-order_cross_check-MABC123" }
```
