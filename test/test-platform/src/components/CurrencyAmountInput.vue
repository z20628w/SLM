<script setup lang="ts">
import { computed } from 'vue'
import { fromDisplay, toDisplay, type DisplayMoney } from '@/api/routerMoney'

const props = defineProps<{ modelValue?: number | '' | null; view: DisplayMoney }>()
const emit = defineEmits<{ 'update:modelValue': [value: number | ''] }>()
const displayValue = computed({
  get: () => typeof props.modelValue === 'number' ? toDisplay(props.modelValue, props.view) : '',
  set: (value: number | '') => emit('update:modelValue', value === '' ? '' : fromDisplay(value, props.view)),
})
function restoreReference(event: FocusEvent) {
  // 清空覆盖值后，自动报价可能与旧 prop 相同，Vue 不会重新写入输入框。
  const input = event.target as HTMLInputElement
  if (input.value === '' && displayValue.value !== '') input.value = String(displayValue.value)
}
</script>

<template>
  <input v-model.number="displayValue" type="number" min="0" step="any" @blur="restoreReference">
</template>
