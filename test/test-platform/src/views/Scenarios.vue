<script setup lang="ts">
import { usePlatform } from '@/stores/platform'
const p = usePlatform()
</script>

<template>
  <div class="grid grid-2">
    <div v-for="s in p.scenarios" :key="s.id" class="card row-link" @click="$router.push('/scenarios/' + s.id)">
      <h3>{{ s.name }}</h3>
      <div class="kv">
        <dt>项目</dt><dd>{{ s.project }} · {{ s.environment }}</dd>
        <dt>业务对象</dt><dd>{{ s.business_object }}</dd>
        <dt>步骤</dt><dd>{{ s.steps.length }}</dd>
        <dt>断言</dt><dd>{{ s.asserts.length }}</dd>
      </div>
    </div>
  </div>

  <div class="card">
    <h3>防抖 / 节流 / 重复提交探针（计数型证据 · 文档第 6 节）</h3>
    <table>
      <thead>
        <tr>
          <th>探针</th><th>目标</th><th>点击</th><th>订单请求</th>
          <th>支付请求</th><th>实际订单</th><th>重复</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="pr in p.probes" :key="pr.id">
          <td>{{ pr.name }}</td>
          <td>{{ pr.target.side }}/{{ pr.target.page }}/{{ pr.target.element }}</td>
          <td>{{ pr.result.click_count }}</td>
          <td>{{ pr.result.create_requests }}</td>
          <td>{{ pr.result.payment_requests }}</td>
          <td>{{ pr.result.orders_created }}</td>
          <td><span class="badge" :class="pr.result.duplicate ? 'fail' : 'ok'">{{ pr.result.duplicate ? '是' : '否' }}</span></td>
        </tr>
      </tbody>
    </table>
    <p style="color: var(--muted); font-size: 12px; margin: 10px 0 0">
      平台自检示例：第二个探针（B 端退款按钮）连点 5 次产生 3 个退款请求 —— 重复提交 bug，平台应抓到。
    </p>
  </div>
</template>
