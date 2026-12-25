<script setup lang="ts">
import TopBar from './components/TopBar.vue'
import ModelWall from './components/ModelWall.vue'
import WorkbenchScreen from './components/WorkbenchScreen.vue'
import ModelInfoModal from './components/ModelInfoModal.vue'
</script>

<template>
  <div class="app">
    <TopBar />
    <ModelWall />
    <WorkbenchScreen />
  </div>
  <!-- 弹窗是 position:fixed，与 .app 平级即可，不进 flex 流 -->
  <ModelInfoModal />
</template>
