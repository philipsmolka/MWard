<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ApiError, api } from '@/api/client'
import type { SwitchSummary } from '@/api/types'
import SwitchDialog from '@/components/SwitchDialog.vue'
import { useToasts } from '@/composables/useToasts'

const router = useRouter()
const toasts = useToasts()

const items = ref<SwitchSummary[]>([])
const loading = ref(false)
const error = ref('')
const dialogOpen = ref(false)

async function load() {
  loading.value = true
  error.value = ''
  try {
    items.value = (await api.listSwitches()).items
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : 'Could not load the list'
  } finally {
    loading.value = false
  }
}

function onSaved(entry: SwitchSummary) {
  dialogOpen.value = false
  toasts.success(`Added ${entry.name}`)
  router.push(`/switches/${entry.id}`)
}

onMounted(load)
</script>

<template>
  <section class="card">
    <div class="card-header">
      <h2>Switches</h2>
      <div class="toolbar">
        <button class="btn" :disabled="loading" @click="load()">Refresh</button>
        <button class="btn btn-primary" @click="dialogOpen = true">+ Add switch</button>
      </div>
    </div>

    <p v-if="error" class="alert alert-error error-box">{{ error }}</p>

    <div class="card-body">
      <div v-if="items.length" class="grid">
        <RouterLink v-for="item in items" :key="item.id" :to="`/switches/${item.id}`" class="tile">
          <strong>{{ item.name }}</strong>
          <span v-if="item.description" class="muted desc">{{ item.description }}</span>
          <span class="meta">
            <span class="badge badge-muted">{{ item.portCount }} ports</span>
            <span class="badge" :class="item.labelledPorts ? 'badge-success' : 'badge-muted'">
              labelled: {{ item.labelledPorts }}
            </span>
          </span>
          <span v-if="item.nasIp" class="muted mono ip">{{ item.nasIp }}</span>
        </RouterLink>
      </div>

      <p v-else-if="!loading" class="empty">No switches yet</p>
      <p v-else class="empty">Loading…</p>
    </div>
  </section>

  <SwitchDialog v-if="dialogOpen" :entry="null" @close="dialogOpen = false" @saved="onSaved" />
</template>

<style scoped>
.toolbar {
  display: flex;
  gap: 8px;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 12px;
}

.tile {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: inherit;
  text-decoration: none;
  transition:
    border-color 0.15s,
    background 0.15s;
}

.tile:hover {
  border-color: var(--accent);
  background: var(--surface-alt);
}

.desc {
  font-size: 13px;
}

.meta {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.ip {
  font-size: 12px;
}

.error-box {
  margin: 16px;
}
</style>
