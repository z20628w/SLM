<script setup lang="ts">
import { usePlatform } from '@/stores/platform'
const p = usePlatform()
</script>

<template>
  <div class="grid grid-2">
    <div v-for="pr in p.projects" :key="pr.id" class="card row-link" @click="$router.push('/projects/' + pr.id)">
      <h3>{{ pr.name }} <span class="tag">{{ pr.id }}</span></h3>
      <div class="kv">
        <dt>C 端</dt><dd>{{ pr.c_side.type }} · {{ pr.c_side.test_account }}</dd>
        <dt>B 端</dt><dd>{{ pr.b_side.type }} · {{ pr.b_side.url }}</dd>
        <dt>业务对象</dt><dd>{{ pr.business_objects.map((b) => b.name).join('、') }}</dd>
        <dt>环境</dt><dd>{{ pr.environments.join('、') }}</dd>
      </div>
    </div>
  </div>
</template>
