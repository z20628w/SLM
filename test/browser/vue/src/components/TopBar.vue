<template>
  <header class="topbar">
    <div class="brand">
      <div class="logo">SLM</div>
      <div class="brand-txt">
        <b>LOCAL SLM</b>
        <i>ONNX RUNTIME</i>
      </div>
    </div>
    <div class="banner">
      <h1>本地小模型实时推理监控中心</h1>
      <p>LOCAL SMALL LANGUAGE MODEL · LIVE INFERENCE TELEMETRY</p>
    </div>
    <div class="topbar-right">
      <div class="pill mono acc" id="pillModel" title="当前模型 / 档位 / 设备">未选择模型</div>
      <div class="pill mono" id="pillCtx" title="上下文窗口 / 语种">—</div>
      <div class="pill"><span class="dot" id="stateDot"></span><span id="stateText">未加载模型</span></div>
      <button class="icon-btn" id="btnHome" title="返回模型索引">▤ 模型索引</button>
      <button class="icon-btn" id="btnTheme" title="切换深浅色">◐ 主题</button>
    </div>
  </header>
</template>
