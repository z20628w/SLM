<script setup lang="ts">
defineProps<{ name: string; size?: number }>()

const paths: Record<string, string> = {
  brand: 'M3 14.5 9.5 5h5L8 14.5H3Zm7 4.5 6.5-9.5h5L15 19h-5Z',
  plus: 'M12 5v14M5 12h14',
  chat: 'M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5.5 4v-4H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z',
  panel: 'M4 4.5h16a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18V6A1.5 1.5 0 0 1 4 4.5ZM9 5v14',
  sliders: 'M4 7h6m4 0h6M4 17h10m4 0h2M10 4.5v5m6 5v5',
  layout: 'M3.5 3.5h7v7h-7zM14 3.5h6.5v7H14zM3.5 14h7v6.5h-7zM14 14h6.5v6.5H14z',
  pen: 'm4 16-.8 4.8L8 20l12-12a2 2 0 0 0 0-2.8l-1.2-1.3a2 2 0 0 0-2.9 0L4 16Zm10.5-10.5 4 4',
  layers: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5',
  code: 'm8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16',
  arrow: 'M12 19V5m-6 6 6-6 6 6',
  diagonal: 'M5.5 18.5 18 6M8 6h10v10',
  back: 'm10 5-7 7 7 7M3 12h17',
  device: 'M4 4.5h16v12H4zM2 20h20',
  chevron: 'm8 10 4 4 4-4',
  ideas: 'M9 16c-.2-2-3-3.1-3-6.5a6 6 0 1 1 12 0c0 3.4-2.7 4.5-3 6.5H9Zm1 3h4',
  tray: 'M3 13h5l2 3h4l2-3h5M6 4h12l3 9v6H3v-6L6 4Z',
  close: 'm6 6 12 12M18 6 6 18',
  copy: 'M8 8h12v13H8zM16 8V3H3v14h5',
  redo: 'M3 11a9 9 0 1 1 2 7M3 4v7h7',
}
</script>

<template>
  <svg :width="size ?? 18" :height="size ?? 18" viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    :fill="name === 'brand' ? 'currentColor' : 'none'" :stroke="name === 'brand' ? 'none' : 'currentColor'"
    stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
    <path :d="paths[name]" />
  </svg>
</template>
