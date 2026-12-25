<template>
      <section class="card output-card" id="outputCard">
        <div class="card-head">
          <h2>对话 <span class="dim" id="chatMeta">多轮上下文 · 0 轮</span></h2>
          <div class="head-act">
            <button class="ghost sm" id="btnExpand">满屏</button>
            <button class="ghost sm" id="btnCopy">复制</button>
            <button class="ghost sm" id="btnExport">导出 JSON</button>
            <button class="ghost sm danger" id="btnClear">清空对话</button>
          </div>
        </div>
        <div class="stream" id="stream">
          <div class="chat" id="chat"></div>
        </div>
        <div class="stream-note" id="streamNote"></div>
        <!-- ---------- 提问输入：与对话合为一体（README 6.32） ----------
             从侧栏搬来的「输入」卡，id 一个不改（prompt / btnRun / btnStop / mediaField /
             runGate / runStatus / tools / segImage / segVideo / paneImage / paneVideo …），
             JS 与验收脚本零改动；id="inputCard" + data-app="*" 保留，
             流程条 data-goto="inputCard" 照旧能跳，装配逻辑照旧看得见。 -->
        <div class="composer" id="inputCard" data-app="*">
          <div class="composer-media" id="mediaField">
            <div class="seg" id="mediaSeg">
              <button class="seg-b on" data-m="image" id="segImage">图片</button>
              <button class="seg-b" data-m="video" id="segVideo" disabled>视频（抽帧）</button>
            </div>
            <span class="mini-state" id="mediaState">—</span>
            <div id="paneImage">
              <input type="file" class="filein" id="image" accept="image/*" multiple>
              <div class="dim wrap">可多选；多张会按顺序拼接进同一次对话。</div>
              <div class="thumbs" id="previewWrap"></div>
            </div>
            <div id="paneVideo" hidden>
              <div class="zones">
                <div class="zone" id="btnVidFile" title="选择本地视频文件">
                  <div class="big">▤</div>
                  <div class="t">本地视频</div>
                  <div class="s">mp4 / webm</div>
                </div>
                <div class="zone" id="btnVidUrl" title="填入在线视频地址">
                  <div class="big">⌁</div>
                  <div class="t">在线地址</div>
                  <div class="s">需允许 CORS</div>
                </div>
              </div>
              <input type="file" id="videoFile" accept="video/*" hidden>
              <input type="text" id="videoUrl" placeholder="https://.../a.mp4" hidden style="margin-top:8px">
              <div class="vid-wrap" id="vidWrap" hidden><video id="vid" playsinline muted crossorigin="anonymous"></video></div>
              <div class="field" style="margin-top:9px">
                <label>抽帧数 <span class="val" id="vFrames">4</span></label>
                <input type="range" id="frames" min="2" max="16" step="1" value="4">
              </div>
              <div class="row"><button class="ghost sm" id="btnGrab">从视频抽帧</button></div>
              <div class="thumbs" id="frameWrap"></div>
              <div class="dim wrap" id="frameHint">视频按等间隔抽成 N 张静帧，当作多图一次性送入。Qwen3.5 原生支持视频但本版 transformers.js 未实现视频处理器，所以统一走抽帧。</div>
            </div>
          </div>
          <div class="composer-row">
            <textarea id="prompt" placeholder="输入问题，回车发送（Shift + 回车换行）。每轮都会自动带上之前的全部对话。">用一句话说明你是什么模型。</textarea>
            <div class="composer-act">
              <button class="big" id="btnRun" disabled>开始推理</button>
              <button class="ghost" id="btnStop" disabled>停止</button>
            </div>
          </div>
          <details class="adv">
            <summary>工具定义（JSON 数组）</summary>
            <textarea id="tools" spellcheck="false" placeholder='[{"type":"function","function":{"name":"get_weather","description":"查天气","parameters":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}}]'></textarea>
            <div class="row"><button class="ghost sm" id="btnToolSample">填入示例</button></div>
          </details>
          <div class="gate" id="runGate">先去侧栏「运行环境」加载模型，这个按钮才能点。</div>
          <div class="status" id="runStatus"></div>
        </div>
      </section>
</template>
