import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import apiMock from './apiMock'
import modelServe from './modelServe'
import taskRouter from './taskRouter'

// 测试平台前端控制台（纯前端 MVP）。开发期通过 /api/* mock 中间件暴露执行器 API，
// 数据单一来源仍是 src/data/*.ts；接真实后端时设置 VITE_API_BASE_URL 即可。
export default defineConfig({
  plugins: [vue(), taskRouter(), apiMock(), modelServe()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5174, // 避开浏览器推理应用的 5173
    open: false,
  },
})
