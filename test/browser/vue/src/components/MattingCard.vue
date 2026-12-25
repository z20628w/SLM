<template>
  <section class="card matting-card" id="mattingCard" data-app="matting">
    <div class="card-head">
      <h2>抠图 / 透明 PNG <span class="dim" id="mattingMeta">选择一张图片，只保留前景主体</span></h2>
      <div class="head-act">
        <button class="ghost sm" id="btnMattingDownload" disabled>下载透明 PNG</button>
      </div>
    </div>
    <div class="matting-body">
      <div class="matting-controls">
        <div class="matting-field">
          <label for="mattingFile">选择图片（植物 / 物体照片）</label>
          <input type="file" id="mattingFile" accept="image/*">
        </div>
        <div class="matting-row">
          <label>推理后端
            <select id="mattingBackend">
              <option value="wasm">WASM（默认，已实测）</option>
              <option value="webgpu">WebGPU（实验，多数模型算子受限）</option>
              <option value="auto">自动（先 WebGPU 再回退 WASM）</option>
            </select>
          </label>
        </div>
        <div class="matting-row">
          <label>像素归一化
            <select id="mattingNorm">
              <option value="auto">跟随模型</option>
              <option value="imagenet">ImageNet (mean/std)</option>
              <option value="half">[-1, 1] (mean 0.5)</option>
              <option value="scale">[0, 1]</option>
            </select>
          </label>
          <label>掩码处理
            <select id="mattingMaskNorm">
              <option value="auto">跟随模型</option>
              <option value="minmax">min-max 拉伸</option>
              <option value="raw">原始概率</option>
            </select>
          </label>
        </div>
        <button class="big" id="btnMatting" disabled>开始抠图</button>
        <div class="status" id="mattingStatus"></div>
      </div>
      <div class="matting-previews">
        <figure>
          <figcaption>原图</figcaption>
          <div class="matting-stage"><img id="mattingOrigin" alt="待抠图的原图"></div>
        </figure>
        <figure>
          <figcaption>透明结果（棋盘格 = 透明区）</figcaption>
          <div class="matting-stage checker"><canvas id="mattingCanvas"></canvas></div>
        </figure>
      </div>
    </div>
  </section>
</template>
