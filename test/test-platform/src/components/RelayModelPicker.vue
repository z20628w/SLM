<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChatIcon from './ChatIcon.vue'

interface ModelOption { id: string; detail: string; disabled: boolean }
const props = defineProps<{ modelValue?: string[]; options: ModelOption[]; hybrid: boolean; busy: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [ids: string[] | undefined] }>()
const root = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const open = ref(false)
const caption = computed(() => {
  const ids = props.modelValue
  if (ids === undefined) return '中转模型 · 自动'
  if (!ids.length) return '待选中转模型'
  return ids.length === 1 ? ids[0] : `中转模型 · 已选 ${ids.length} 个`
})
const missingIds = computed(() => props.modelValue?.filter(id => !props.options.some(row => row.id === id)) ?? [])

function toggleModel(id: string) {
  const ids = props.modelValue ?? []
  emit('update:modelValue', ids.includes(id) ? ids.filter(current => current !== id) : [...ids, id])
}
function closeAndFocus() {
  open.value = false
  trigger.value?.focus()
}
function useAutomatic() {
  emit('update:modelValue', undefined)
  closeAndFocus()
}
function dismissOutside(event: Event) {
  if (open.value && !root.value?.contains(event.target as Node)) open.value = false
}
watch(() => props.busy, busy => { if (busy) open.value = false })
onMounted(() => {
  document.addEventListener('pointerdown', dismissOutside)
  document.addEventListener('focusin', dismissOutside)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', dismissOutside)
  document.removeEventListener('focusin', dismissOutside)
})
</script>

<template>
  <div ref="root" class="relay-picker" @keydown.esc.stop.prevent="closeAndFocus">
    <button ref="trigger" type="button" class="picker-trigger" :class="{ manual: modelValue !== undefined }"
      aria-label="中转模型" :aria-expanded="open" aria-controls="relay-model-options" :title="caption" :disabled="busy" @click="open = !open">
      <ChatIcon name="layers" :size="14" /><span>{{ caption }}</span><ChatIcon name="chevron" :size="12" />
    </button>
    <div v-if="open" id="relay-model-options" role="group" aria-label="选择中转模型" class="picker-panel">
      <header><strong>中转模型</strong><button type="button" :aria-pressed="modelValue === undefined" @click="useAutomatic">自动选择</button></header>
      <p>{{ hybrid ? '本地优先。转交中转站时使用勾选的模型。' : '勾选一个可指定模型，勾选多个会按能力和价格分配。' }}</p>
      <ul v-if="options.length || missingIds.length">
        <li v-for="row in options" :key="row.id">
          <label :class="{ unavailable: row.disabled }">
            <input type="checkbox" :aria-label="row.id" :checked="modelValue?.includes(row.id) ?? false"
              :disabled="row.disabled && !modelValue?.includes(row.id)" @change="toggleModel(row.id)">
            <span><b>{{ row.id }}</b><small>{{ row.detail }}</small></span>
          </label>
        </li>
        <li v-for="id in missingIds" :key="id"><label class="unavailable">
          <input type="checkbox" :aria-label="id" checked @change="toggleModel(id)">
          <span><b>{{ id }}</b><small>已移出目录，取消勾选可移除</small></span>
        </label></li>
      </ul>
      <p v-else>可在「中转站与模型」添加模型。</p>
    </div>
  </div>
</template>

<style scoped>
.relay-picker { position: relative; min-width: 0; }
.picker-trigger { display: flex; align-items: center; gap: 4px; border: 0; border-radius: 6px; padding: 6px; font: inherit; font-size: 12px; line-height: 1.5; color: #54665a; background: #f4f6f1; cursor: pointer; }
.picker-trigger span { max-width: 165px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.picker-trigger.manual, .picker-trigger[aria-expanded=true] { color: #285d4d; background: #e7f0e9; }
.picker-trigger:focus-visible, .picker-panel button:focus-visible { outline: 2px solid #418c71; outline-offset: 2px; }
.picker-panel { position: absolute; z-index: 6; bottom: calc(100% + 7px); left: 0; width: 328px; max-height: min(52dvh, 408px); overflow-y: auto; overscroll-behavior: contain; border: 1px solid #d6ddd3; border-radius: 11px; padding: 12px; background: white; color: #264437; box-shadow: 0 6px 22px #203a2920; }
.picker-panel header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.picker-panel header button { padding: 3px 7px; border: 1px solid #d4ded3; border-radius: 5px; background: white; color: #285d4d; font: inherit; font-size: 12px; cursor: pointer; }
.picker-panel header button[aria-pressed=true] { background: #e7f0e9; }
.picker-panel p { margin: 7px 0 2px; font-size: 12px; color: #62746a; }
.picker-panel ul { margin: 8px 0 0; padding: 5px 0 0; list-style: none; border-top: 1px solid #e6ebe5; }
.picker-panel label { display: flex; align-items: center; gap: 9px; padding: 5px 4px; border-radius: 5px; cursor: pointer; }
.picker-panel label:hover { background: #f4f6f1; }
.picker-panel input { flex: none; width: 15px; height: 15px; margin: 0; accent-color: #285d4d; }
.picker-panel label span { min-width: 0; overflow-wrap: anywhere; }
.picker-panel b, .picker-panel small { display: block; }
.picker-panel b { font-size: 13px; font-weight: 550; }
.picker-panel small, .unavailable { color: #68766c; font-size: 11px; }
@media (max-width: 1050px) {
  .relay-picker { position: static; }
  .picker-panel { right: 0; left: auto; width: min(100%, 328px); }
}
@media (max-width: 740px) {
  .picker-trigger { padding: 5px; font-size: 11px; }
  .picker-trigger span { max-width: 120px; }
}
</style>
