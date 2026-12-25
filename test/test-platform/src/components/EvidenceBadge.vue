<script setup lang="ts">
defineProps<{ level: 'L1' | 'L2' | 'L3' }>()
</script>

<template>
  <span class="badge" :class="level">{{ level }}</span>
</template>
