<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { usePlatform } from '@/stores/platform'

const route = useRoute()
const p = usePlatform()
const inChat = computed(() => route.path === '/task-router' || route.name === 'reply-file')

onMounted(() => {
  // 挂载即拉取执行器 API；开发期由 /api mock 中间件供给
  if (route.name !== 'reply-file') p.init()
})
</script>

<template>
  <div class="layout" :class="{ 'chat-shell': inChat }">
    <aside v-if="!inChat" class="sidebar">
      <h1>SLM 测试平台</h1>
      <div class="sub">跨端自动化 · 控制台 MVP</div>
      <router-link to="/dashboard" class="nav-item" active-class="active">质量大盘</router-link>
      <router-link to="/projects" class="nav-item" active-class="active">项目配置</router-link>
      <router-link to="/scenarios" class="nav-item" active-class="active">场景编排</router-link>
      <router-link to="/reports" class="nav-item" active-class="active">报告中心</router-link>
      <router-link to="/slm" class="nav-item" active-class="active">SLM 编排</router-link>
      <router-link to="/task-router" class="nav-item" active-class="active">任务分流</router-link>
    </aside>
    <main class="main">
      <div v-if="!inChat" class="topbar">
        <h2>{{ (route.meta.title as string) || '控制台' }}</h2>
        <div class="crumb">
          SLM 跨端自动化测试平台 · 前端控制台（数据经执行器 API 拉取）
        </div>
      </div>

      <div v-if="!inChat && p.loading" class="banner">正在从执行器 API 拉取数据…</div>
      <div v-else-if="!inChat && p.error" class="banner err">
        执行器 API 调用失败：{{ p.error }}
        <button class="btn" @click="p.init()">重试</button>
      </div>

      <router-view />
    </main>
  </div>
</template>

<style scoped>
.chat-shell {
  height: 100vh;
  height: 100dvh;
  min-height: 0;
}
.chat-shell > .main {
  min-width: 0;
  min-height: 0;
  width: 100%;
  max-width: none;
  padding: 0;
}
</style>
