<script setup lang="ts">
import { usePlatform } from '@/stores/platform'
import EvidenceBadge from '@/components/EvidenceBadge.vue'

const p = usePlatform()
</script>

<template>
  <div class="card">
    <h3>报告列表（{{ p.reports.length }}）</h3>
    <table>
      <thead>
        <tr>
          <th>用例</th><th>项目</th><th>版本</th><th>场景</th><th>执行器</th>
          <th>时间</th><th>结果</th><th>证据级别</th><th>阻塞</th><th>人工</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in p.reports" :key="r.id" class="row-link" @click="$router.push('/reports/' + r.id)">
          <td>{{ r.id }}</td>
          <td>{{ r.project }}</td>
          <td>{{ r.version }}</td>
          <td>{{ r.scenario }}</td>
          <td>{{ r.executor }}</td>
          <td>{{ r.time }}</td>
          <td><span class="badge" :class="r.failure ? 'fail' : 'ok'">{{ r.failure ? '失败' : '通过' }}</span></td>
          <td><EvidenceBadge :level="r.evidence_level" /></td>
          <td>{{ r.blocking ? '是' : '—' }}</td>
          <td>{{ r.human_review_required ? '是' : '—' }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
