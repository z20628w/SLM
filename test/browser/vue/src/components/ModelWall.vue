<template>
  <!-- ==================== 屏幕 1：模型索引 ==================== -->
  <section class="screen wall" id="screenIndex" hidden>
    <div class="wall-hero">
      <h2>选择一个模型开始调试</h2>
      <p id="wallSub">每个模型都有自己的专属调试台 —— 面板是按它的官方推荐用途装配出来的</p>
    </div>
    <div class="wall-filter" id="wallFilter">
      <span class="lab">家族</span>
      <span class="fbtnwrap" id="famBtns"></span>
      <span class="sep"></span>
      <span class="lab">能做什么</span>
      <span class="fbtnwrap" id="capBtns"></span>
      <div class="wall-search"><input type="search" id="wallSearch" placeholder="搜名字 / 架构 / 用途，如「字幕」「LFM」"></div>
    </div>
    <div id="indexGrid"></div>
  </section>
</template>
