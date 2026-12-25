import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    vue(),
    vueDevTools(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // /api/models（模型清单）和 /models/...（ONNX 权重，需 Range 请求）由
    // browser/server.mjs（8787）独家提供 —— dev 时反代过去。
    // 构建产物（dist/）也由 8787 直接服务：server.mjs 见 dist/ 存在就优先返回它，
    // 于是 CDP 验收脚本（browser/*-check.mjs，全部打 8787）测到的始终是同一份产物。
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/models': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
})
