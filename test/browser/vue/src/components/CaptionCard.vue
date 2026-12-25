<template>
      <section class="card cap-card" id="capCard" hidden>
        <div class="card-head">
          <h2>实时画面字幕台 <span class="dim" id="capWhy"></span></h2>
          <div class="head-act">
            <button class="ghost sm" id="btnCapClear">清空字幕</button>
          </div>
        </div>
        <div class="cap-how" id="capHow">
          <i id="capHow1"><b>1</b>先在侧栏「运行环境」加载一个带视觉塔的模型</i>
          <i id="capHow2"><b>2</b>打开摄像头，或选本地视频当信号源</i>
          <i id="capHow3"><b>3</b>字幕会逐条冒出来，右边可调帧间隔与抓帧尺寸</i>
        </div>
        <div class="row">
          <!-- 这个按钮【故意】不设 disabled：真禁用了，用户点了没反应也看不到原因。
               统一交给 capReady() 给出「先加载模型 / 该模型没有视觉塔」这类可执行的提示。 -->
          <button id="btnCam">打开摄像头</button>
          <button class="ghost" id="btnCamStop" disabled>停止</button>
          <button class="ghost" id="btnCamFile">用本地视频当信号源</button>
          <!-- 逐帧出的是"这一帧写了什么"；这个按钮问的是"这一整段讲了什么"。
               做法是等间隔抽 N 帧、一次性当多图送入，让它综合着回答。 -->
          <button class="ghost" id="btnCapSum">总结这一整段</button>
          <input type="file" id="capFile" accept="video/*" hidden>
        </div>
        <div class="cap-stage">
          <div class="cap-video">
            <video id="cam" autoplay muted playsinline></video>
            <div class="ph" id="camPlaceholder">摄像头未开启 · 也可选本地视频文件当信号源</div>
          </div>
          <div class="cap-feed">
            <div class="cap-now idle" id="caption">字幕会显示在这里。</div>
            <div class="cap-list" id="capList"></div>
            <div class="cap-foot" id="camFps">—</div>
          </div>
        </div>
        <div class="cap-sum" id="capSumOut" hidden></div>
        <canvas id="camCanvas" hidden></canvas>
        <div class="cap-tune">
          <div class="field">
            <label>帧间隔 <span class="val" id="vInterval">1500 ms</span></label>
            <input type="range" id="interval" min="200" max="6000" step="100" value="1500">
          </div>
          <div class="field">
            <label>抓帧长边 <span class="val" id="vFrame">320 px</span></label>
            <input type="range" id="frameSize" min="128" max="768" step="32" value="320">
          </div>
          <div class="field">
            <label>字幕条数上限 <span class="val" id="vCapMax">20 条</span></label>
            <input type="range" id="capMax" min="5" max="80" step="5" value="20">
          </div>
          <div class="field">
            <!-- 帧数越多越准，但 prompt 里的视觉 token 是累加的：450M 这类小模型别贪多 -->
            <label>整段抽帧数 <span class="val" id="vSumFrames">8 帧</span></label>
            <input type="range" id="sumFrames" min="2" max="16" step="1" value="8">
          </div>
        </div>
        <div class="status" id="camStatus"></div>
      </section>
</template>
