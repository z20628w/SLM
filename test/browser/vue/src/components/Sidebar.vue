<template>
    <aside class="side">

      <section class="card" data-app="*">
        <h2 class="has-sub"><span class="step">1</span>模型<span class="csub">换一个模型 = 换一整套调试台。这个下拉和顶栏「模型索引」里的卡片是同一件事，改哪边都生效。</span></h2>
        <div class="field">
          <label>选择模型 <span class="val" id="modelCount"></span></label>
          <select id="modelSelect"><option value="">正在读取模型清单 ...</option></select>
        </div>
        <div class="mini-meta" id="modelMetaMini"></div>
        <div class="row">
          <button class="ghost sm" id="btnModelInfo">ⓘ 模型信息（能力 / 档位 / 官方用途）</button>
        </div>
        <div class="status" id="modelStatus"></div>
      </section>

      <section class="card" id="appCard" data-app="*">
        <h2 class="has-sub">本模型调试能力 <span class="dim" id="appCount"></span><span class="csub">鼠标移到任意一枚上看它是干什么的；带 <b>&#9888;</b> 的表示官方原文明确写了「不推荐」，面板照样留着（文件确实在），但主用途不会选它。完整清单见上方「模型信息」。</span></h2>
        <div class="apps" id="appList"></div>
      </section>

      <section class="card" id="envCard" data-app="*">
        <h2 class="has-sub"><span class="step">2</span>运行环境<span class="csub">把权重加载进显存 —— 这一步不做，「开始推理」会一直是灰的。同一个模型只加载一次，换模型才需要重来。</span></h2>
        <div class="status" id="envProbe"></div>
        <div id="envLoadControls">
          <div class="field">
            <label>计算设备</label>
            <select id="device">
              <option value="webgpu">WebGPU（推荐，走显卡）</option>
              <option value="wasm">WASM（CPU，兼容性最好）</option>
            </select>
          </div>
          <div class="field">
            <label>权重量化档 <span class="val" id="dtypeSize"></span></label>
            <select id="dtype"><option value="">— 请先选择模型 —</option></select>
            <div class="dim wrap" id="dtypeHint">下拉项按所选模型磁盘上「真实存在」的档位动态生成，不会列出没下载的档。</div>
          </div>
          <div class="row">
            <button class="big" id="btnLoad">加载模型</button>
            <button class="ghost" id="btnUnload" disabled>卸载</button>
          </div>
        </div>
        <div class="gate" id="loadGate">这是流程的第 <b>①</b> 步：点上面的「加载模型」，把权重读进显存。</div>
        <div class="progress" id="loadProgress" hidden>
          <div class="track"><div class="bar" id="loadBar"></div></div>
          <div class="txt" id="loadTxt"></div>
        </div>
        <div class="status" id="loadStatus"></div>
      </section>

      <section class="card" data-app="*">
        <h2 class="has-sub"><span class="step">3</span>生成参数<span class="csub">不知道该调什么就别动 —— 点「一键预设」时这些值会被自动设好。想要稳定复现就保持 0 贪心；但贪心 + 小模型容易复读（同一小块字无限循环），先开「复读自动掐断」，压不住再把温度抬到 0.6~0.7、重复惩罚 1.1~1.2。</span></h2>
        <div class="field">
          <label>最大新 token <span class="val" id="vMax">256</span></label>
          <input type="range" id="maxTokens" min="16" max="2048" step="16" value="256">
        </div>
        <div class="field">
          <label>温度 <span class="val" id="vTemp">0 贪心</span></label>
          <input type="range" id="temperature" min="0" max="1.5" step="0.05" value="0">
        </div>
        <div class="field">
          <label>top_p <span class="val" id="vTopP">0.90</span></label>
          <input type="range" id="topP" min="0.1" max="1" step="0.05" value="0.9">
        </div>
        <div class="field">
          <label>重复惩罚 <span class="val" id="vRepPen">1.00 关</span></label>
          <input type="range" id="repPen" min="1" max="1.5" step="0.05" value="1">
        </div>
        <label class="check"><input type="checkbox" id="chkLoop" checked> 复读自动掐断（生成里出现同一小块 token 连续重复就停，标注 LOOP）</label>
        <label class="check"><input type="checkbox" id="thinking"> 思考模式（Qwen3.5 走开关；Liquid 的 Thinking 版自带）</label>
        <div class="status" id="thinkWarn"></div>
      </section>

      <details class="card collapse" id="presetCard" data-app="preset">
        <summary><span class="step">4</span>官方推荐任务 · 一键预设<span class="sum" id="presetSum">点开看看 ▾</span></summary>
        <div class="hint">不想自己想问什么就点这里 —— 下面每一项都对应官方推荐用途里的一条原文，点一下自动把提问、生成参数、思考开关、工具定义全部填好。</div>
        <div class="presets" id="presetList"></div>
        <div class="status" id="presetStatus"></div>
      </details>
    </aside>
</template>
