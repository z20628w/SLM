<script setup lang="ts">
import { computed, ref } from 'vue'
import { previewDocument, replyParts, type ReplyPart } from '@/api/replyFiles'
import { savedReply } from '@/api/routerConversations'
import ChatIcon from './ChatIcon.vue'

const props = defineProps<{ answer: string; conversationId: string; turnId: string }>()
const parts = computed(() => replyParts(props.answer))
const inlineIndex = ref<number>()
function openFile(event: MouseEvent, part: Extract<ReplyPart, { kind: 'page' }>) {
  // 浏览器禁用存储或空间用尽时，当前聊天仍有完整文件。
  if (!savedReply(props.conversationId, props.turnId)) {
    event.preventDefault()
    inlineIndex.value = part.index
  }
}
</script>

<template>
  <div>
    <template v-for="(part, index) in parts" :key="index">
      <div v-if="part.kind === 'text'" class="assistant-text">{{ part.text.trim() }}</div>
      <router-link v-else class="page-file" :to="{ name: 'reply-file', params: { chat: conversationId, turn: turnId, file: part.index } }"
        target="_blank" rel="noopener noreferrer" @click="openFile($event, part)">
        <ChatIcon name="code" /><strong>{{ part.name }}</strong><span>打开网页 ↗</span>
      </router-link>
      <iframe v-if="part.kind === 'page' && part.index === inlineIndex" :title="part.name"
        sandbox="allow-scripts" referrerpolicy="no-referrer" :srcdoc="previewDocument(part.html)" />
    </template>
  </div>
</template>

<style scoped>
.assistant-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14.5px; line-height: 1.8; margin: 2px 0 4px; }
.page-file { display: flex; align-items: center; gap: 12px; width: fit-content; max-width: 100%; padding: 12px 16px;
  margin: 8px 0; border: 1px solid #cfdfd5; border-radius: 10px; background: #f4f8f5; color: #285c49; text-decoration: none; }
.page-file strong { overflow-wrap: anywhere; }
.page-file span { flex-shrink: 0; font-size: 12px; }
.page-file:hover { border-color: #699981; }
iframe { display: block; width: 100%; height: 55vh; border: 1px solid #cfdfd5; }
</style>
