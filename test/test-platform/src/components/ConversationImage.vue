<script setup lang="ts">
import { ref, watch } from 'vue'
import { saveImage, storedImage } from '@/api/conversationImages'

const props = defineProps<{ storageKey: string; source?: string; number: number; error?: string }>()
const restored = ref('')
const note = ref('')
const failed = ref(false)
watch(() => [props.storageKey, props.source] as const, async ([key, source], _, onCleanup) => {
  let active = true
  let objectUrl = ''
  onCleanup(() => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) })
  restored.value = note.value = ''
  failed.value = false
  try {
    if (source) {
      await saveImage(key, source)
    } else {
      const blob = await storedImage(key)
      if (!active) return
      if (blob) restored.value = objectUrl = URL.createObjectURL(blob)
      else note.value = props.error ? '这条记录未保存可用的原图。' : '本地未找到原图。旧版聊天记录或已清理的站点数据无法恢复图片。'
    }
  } catch {
    if (active) note.value = source ? '原图未能保存到浏览器，请在刷新前保存原图。' : '未能读取本地原图，请检查浏览器存储权限。'
  }
}, { immediate: true })
</script>

<template>
  <figure class="image-result">
    <img v-if="(source || restored) && !failed" :src="source || restored" :alt="`步骤 ${number} 生成的图片`"
      referrerpolicy="no-referrer" @error="failed = true">
    <figcaption>
      <span v-if="note || failed">{{ note || '图片预览加载失败，可打开原图查看。' }}</span>
      <a v-if="restored || source?.startsWith('data:')" :href="restored || source" :download="`步骤${number}-生成图片`">保存原图</a>
      <a v-else-if="source" :href="source" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">打开原图</a>
    </figcaption>
  </figure>
</template>

<style scoped>
.image-result { margin: 0 0 12px; }
img { display: block; max-inline-size: 100%; max-height: 55vh; object-fit: contain; border-radius: 10px; }
figcaption { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 5px; font-size: 12px; color: #62746a; }
a { color: var(--run-accent); }
</style>
