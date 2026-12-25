<script setup lang="ts">
import type { RunDetail } from '@/api/routerRunDetails'

defineProps<{ entries?: RunDetail['progress']; running: boolean }>()
</script>

<template>
  <details v-if="entries?.length" class="progress-log" :open="running">
    <summary>工作过程</summary>
    <ol>
      <li v-for="(entry, index) in entries" :key="index">
        <span>{{ entry.seconds.toFixed(1) }} 秒</span>{{ entry.message }}
      </li>
    </ol>
  </details>
</template>

<style scoped>
.progress-log { margin: 4px 0 8px; color: #526b60; font-size: 12px; }
summary { cursor: pointer; width: fit-content; }
ol { list-style: none; margin: 8px 0; padding: 0 0 0 12px; border-left: 2px solid #d8e6dc; }
li { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 8px; padding: 3px 0; line-height: 1.6; overflow-wrap: anywhere; }
li span { color: #62746a; font-variant-numeric: tabular-nums; }
</style>
