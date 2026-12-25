<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { useRoute } from 'vue-router'
import { savedReply } from '@/api/routerConversations'
import { previewDocument, replyParts } from '@/api/replyFiles'

const route = useRoute()
const page = computed(() => replyParts(savedReply(String(route.params.chat), String(route.params.turn)))
  .find(part => part.kind === 'page' && String(part.index) === route.params.file))
const file = computed(() => page.value?.kind === 'page' ? page.value : undefined)
watchEffect(() => { document.title = file.value?.name || '网页文件' })
function download() {
  if (!file.value) return
  const url = URL.createObjectURL(new Blob([file.value.html], { type: 'text/html;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.value.name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}
</script>

<template>
  <div class="file-view">
    <header><strong>{{ file?.name || '网页文件' }}</strong><button v-if="file" @click="download">下载 HTML</button></header>
    <iframe v-if="file" :title="file.name" sandbox="allow-scripts" referrerpolicy="no-referrer" :srcdoc="previewDocument(file.html)" />
    <p v-else>本浏览器找不到这份文件。请在保存了原对话的浏览器里打开。</p>
  </div>
</template>

<style scoped>
.file-view { height: 100dvh; display: flex; flex-direction: column; background: white; }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 20px; border-bottom: 1px solid #dce5df; }
header strong { overflow-wrap: anywhere; }
button { flex-shrink: 0; cursor: pointer; padding: 6px 12px; background: #edf5ef; border: 1px solid #c8dacf; border-radius: 6px; color: #23513d; }
iframe { width: 100%; border: 0; flex: 1; }
p { padding: 16px; }
</style>
