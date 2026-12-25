<script setup lang="ts">
import CaptionCard from './CaptionCard.vue'
import ChatCard from './ChatCard.vue'
import MattingCard from './MattingCard.vue'
</script>

<template>
    <main class="main">

      <div class="status err" id="bootErr" hidden></div>

      <!-- ---------- 工作台身份条：这台调试台是给哪个模型配的 ---------- -->
      <section class="card work-hero" id="workHero">
        <div class="wk-left">
          <div class="wk-name" id="wkName">—</div>
          <div class="wk-focus" id="wkFocus">正在读取模型清单 …</div>
        </div>
        <div class="wk-apps">
          <div class="lab">本调试台已装配的面板</div>
          <div class="row2" id="wkApps"></div>
        </div>
      </section>

      <!-- ---------- 任务流程步骤条：三态跟着加载 / 输入 / 推理实时变，点一下跳到对应面板 ---------- -->
      <nav class="card flowbar" id="flowBar" aria-label="调试流程">
        <button class="fstep todo" type="button" id="fsLoad" data-goto="envCard">
          <span class="no">1</span>
          <span class="tx"><b>把权重加载进来</b><span id="fsLoadSub">去侧栏「运行环境」点「加载模型」</span></span>
        </button>
        <span class="farrow" aria-hidden="true">&#9656;</span>
        <button class="fstep todo" type="button" id="fsInput" data-goto="inputCard">
          <span class="no">2</span>
          <span class="tx"><b>写下要问的</b><span id="fsInputSub">在对话区底部写，或从「一键预设」点一条自动填好</span></span>
        </button>
        <span class="farrow" aria-hidden="true">&#9656;</span>
        <button class="fstep todo" type="button" id="fsRun" data-goto="btnRun">
          <span class="no">3</span>
          <span class="tx"><b>开始推理</b><span id="fsRunSub">结果会流式出现在中列对话区</span></span>
        </button>
      </nav>

      <!-- ---------- 官方明确不推荐的场景 / 本机实测坑 ---------- -->
      <div class="notice" id="workNotice" hidden></div>

      <!-- ---------- 实时画面字幕台（仅当该模型官方推荐"实时字幕"类用途时装配）---------- -->
      <CaptionCard />
      <!-- ---------- HERO 遥测三栏 ---------- -->
      <section class="hero">
        <div class="hcell">
          <div class="hcell-head"><span>解码速度</span><span class="hcell-tag" id="gTag">IDLE</span></div>
          <canvas id="gauge"></canvas>
          <div class="gauge-foot">
            <span>峰值 <b id="gPeak">—</b></span>
            <span>量程 <b id="gScale">—</b></span>
          </div>
        </div>
        <div class="hcell">
          <div class="hcell-head"><span>上下文窗口占用</span><span class="hcell-tag" id="ctxHead">—</span></div>
          <canvas id="ctxRing"></canvas>
          <div class="legend" id="ctxLegend"></div>
        </div>
        <div class="hcell">
          <div class="hcell-head"><span>模型能力雷达</span><span class="hcell-tag" id="radarHead">—</span></div>
          <canvas id="radar"></canvas>
          <div class="legend" id="radarLegend"></div>
        </div>
      </section>

      <!-- ---------- 推理阶段时序 ---------- -->
      <section class="card">
        <div class="card-head">
          <h2>推理阶段时序 <span class="dim" id="pipeInfo">等待推理 …</span></h2>
        </div>
        <canvas id="pipe" class="pipe-canvas"></canvas>
      </section>

      <!-- ---------- 抠图 / 透明 PNG（仅 image-matting 模型装配） ---------- -->
      <MattingCard />
      <!-- ---------- 对话（大屏视觉主流，撑满剩余高度） ---------- -->
      <ChatCard />
      <!-- ---------- 吞吐遥测：累计曲线 + 间隔抖动 ---------- -->
      <section class="card">
        <div class="card-head">
          <h2>吞吐遥测 <span class="dim" id="chartInfo">等待推理 ...</span></h2>
          <span class="hcell-tag" id="jitterInfo">—</span>
        </div>
        <div class="chart-wrap"><canvas id="chart"></canvas></div>
        <div class="sub-h">逐 token 间隔（抖动）</div>
        <div class="chart-wrap short"><canvas id="jitter"></canvas></div>
      </section>

    </main>
</template>
