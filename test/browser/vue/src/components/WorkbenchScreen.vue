<script setup lang="ts">
import Sidebar from './Sidebar.vue'
import MainColumn from './MainColumn.vue'
import Rail from './Rail.vue'
</script>

<template>
  <!-- ==================== 屏幕 2：模型专属工作台 ==================== -->
  <div class="body" id="screenWork" hidden>
    <!-- ==================== 侧栏：控制台 ==================== -->
    <Sidebar />
    <!-- ==================== 主区：仪表盘 ==================== -->
    <MainColumn />
    <!-- ==================== 右列：指标与记录 ==================== -->
    <Rail />
  </div>
</template>
