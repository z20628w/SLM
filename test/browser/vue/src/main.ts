import { createApp } from 'vue'
import App from './App.vue'

// 全局样式：原单文件 <style> 拆成 6 个文件，由 index.css 统一引入
import './styles/index.css'

// 【顺序很重要】必须先 mount('#app')，再 boot()。
// 理由：Vue 接管 #app 之前它是空壳，$("btnRun") 之类一律取到 null，
// 所以原单文件里铺在顶层的 DOM 绑定统一由 boot() 在挂载之后重放。
// 详见 src/js/boot.ts 头部注释（那里按原文件行号逐条列了重放清单）。
import { boot } from './js/boot'

createApp(App).mount('#app')

boot()
