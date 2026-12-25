<script setup lang="ts">
import { useRoute } from 'vue-router'
import { usePlatform } from '@/stores/platform'
import type { ProjectConfig } from '@/types'

const route = useRoute()
const p = usePlatform()
p.ensure()
const pr = p.projects.find((x) => x.id === route.params.id) as ProjectConfig | undefined
</script>

<template>
  <div v-if="p.loading" class="card">加载中…</div>
  <div v-else-if="pr">
    <router-link to="/projects">← 返回项目列表</router-link>
    <div class="card">
      <h3>{{ pr.name }} <span class="tag">{{ pr.id }}</span></h3>
      <pre>{{ JSON.stringify(pr, null, 2) }}</pre>
    </div>
    <div v-for="b in pr.business_objects" :key="b.name" class="card">
      <h3>业务对象：{{ b.name }}</h3>
      <div class="kv">
        <dt>字段</dt><dd>{{ b.fields.join('、') }}</dd>
        <dt>状态机</dt>
        <dd><span v-for="st in b.state_machine" :key="st" class="tag">{{ st }}</span></dd>
        <dt>金额规则</dt>
        <dd><code v-if="b.amount_rules">{{ JSON.stringify(b.amount_rules) }}</code><span v-else>—</span></dd>
      </div>
    </div>
  </div>
  <div v-else class="card">未找到项目 {{ route.params.id }}</div>
</template>
