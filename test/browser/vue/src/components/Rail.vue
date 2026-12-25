<template>
    <aside class="rail">

      <div class="metrics">
        <div class="metric hi"><div class="k">首 token 延迟</div><div class="v" id="mTtft">—</div></div>
        <div class="metric hi"><div class="k">解码速度</div><div class="v" id="mTps">—</div></div>
        <div class="metric"><div class="k">端到端</div><div class="v" id="mE2e">—</div></div>
        <div class="metric"><div class="k">生成 token</div><div class="v" id="mGen">—</div></div>
        <div class="metric"><div class="k">输入 token</div><div class="v" id="mPrompt">—</div></div>
        <div class="metric"><div class="k">总耗时</div><div class="v" id="mTotal">—</div></div>
      </div>

      <section class="card">
        <div class="card-head">
          <h2>运行记录 <span class="dim">长度 = 解码速度</span></h2>
          <button class="ghost sm" id="btnClearRuns">清空</button>
        </div>
        <div class="runs" id="runs">
          <div class="empty" id="runsEmpty">还没有运行记录</div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2>模型体量分布 <span class="dim">面积 = 磁盘</span></h2>
          <span class="hcell-tag" id="treemapInfo">—</span>
        </div>
        <div class="treemap-wrap"><canvas id="treemap"></canvas></div>
      </section>

      <section class="card">
        <h2>系统信息</h2>
        <div class="kv" id="sysInfo"></div>
      </section>

    </aside>
</template>
