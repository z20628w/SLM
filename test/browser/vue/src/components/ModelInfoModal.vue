<template>
<!-- ==================== 模型信息弹窗：静态数据集中放这里，不占侧栏 ==================== -->
<div class="modal-back" id="modelInfoModal" hidden>
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="miName">
    <div class="modal-head">
      <b id="miName">模型信息</b>
      <span class="dim" id="miSub"></span>
      <button class="icon-btn sm" id="miClose" title="关闭（Esc）">✕ 关闭</button>
    </div>
    <div class="modal-body">
      <div class="capbar" id="modelMeta"></div>
      <div id="focusBox"></div>
      <div class="mi-sec">
        <div class="h">调试面板装配清单</div>
        <div class="mi-apps" id="miApps"></div>
      </div>
    </div>
  </div>
</div>
</template>
