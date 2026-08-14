<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ApiError, api } from '@/api/client'
import type { AuthLogEntry } from '@/api/types'
import { formatDate } from '@/utils/mac'

const items = ref<AuthLogEntry[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')

const macFilter = ref('')
const autoRefresh = ref(false)
const limit = 50
const offset = ref(0)

let timer: ReturnType<typeof setInterval> | undefined
let filterTimer: ReturnType<typeof setTimeout> | undefined

const rangeLabel = computed(() => {
  if (total.value === 0) return 'No records'
  return `${offset.value + 1}–${Math.min(offset.value + limit, total.value)} of ${total.value}`
})

const accepted = computed(() => items.value.filter((i) => i.result === 'accept').length)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.listLogs({
      mac: macFilter.value.trim() || undefined,
      limit,
      offset: offset.value,
    })
    items.value = data.items
    total.value = data.total
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : 'Could not load the history'
  } finally {
    loading.value = false
  }
}

watch(macFilter, () => {
  clearTimeout(filterTimer)
  filterTimer = setTimeout(() => {
    offset.value = 0
    load()
  }, 250)
})

watch(autoRefresh, (on) => {
  clearInterval(timer)
  if (on) timer = setInterval(load, 5000)
})

function changePage(delta: number) {
  offset.value = Math.max(0, offset.value + delta * limit)
  load()
}

onMounted(load)
onUnmounted(() => {
  clearInterval(timer)
  clearTimeout(filterTimer)
})
</script>

<template>
  <section class="card">
    <div class="card-header">
      <h2>Authentication history</h2>
      <div class="toolbar">
        <input v-model="macFilter" type="text" placeholder="Search" class="search" />
        <label class="auto">
          <input v-model="autoRefresh" type="checkbox" />
          <span>Auto refresh</span>
        </label>
        <button class="btn" :disabled="loading" @click="load()">Refresh</button>
      </div>
    </div>

    <p v-if="error" class="alert alert-error error-box">{{ error }}</p>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Result</th>
            <th>MAC address</th>
            <th>Value from packet</th>
            <th>Attribute</th>
            <th>NAS</th>
            <th>Reason</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in items" :key="entry.id">
            <td class="muted nowrap">{{ formatDate(entry.created_at) }}</td>
            <td>
              <span class="badge" :class="entry.result === 'accept' ? 'badge-success' : 'badge-danger'">
                {{ entry.result === 'accept' ? 'accept' : 'reject' }}
              </span>
            </td>
            <td class="mono nowrap">{{ entry.mac || '—' }}</td>
            <td class="mono raw">{{ entry.raw_user || '—' }}</td>
            <td class="muted nowrap">{{ entry.source_attr || '—' }}</td>
            <td class="mono nowrap">
              {{ entry.nas_ip || '—' }}<span v-if="entry.nas_port" class="muted"
                >:{{ entry.nas_port }}</span
              >
            </td>
            <td class="muted">{{ entry.reason || '—' }}</td>
          </tr>
        </tbody>
      </table>

      <p v-if="!loading && items.length === 0" class="empty">
        {{
          macFilter ? 'No results' : 'No RADIUS requests yet'
        }}
      </p>
      <p v-if="loading && items.length === 0" class="empty">Loading…</p>
    </div>

    <div class="card-footer">
      <span class="muted">
        {{ rangeLabel }}
        <template v-if="items.length"> · {{ accepted }} × accept on this page </template>
      </span>
      <div class="pager">
        <button class="btn btn-sm" :disabled="offset === 0" @click="changePage(-1)">Newer</button>
        <button class="btn btn-sm" :disabled="offset + limit >= total" @click="changePage(1)">
          Starsze
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.search {
  width: 200px;
}

.auto {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
}

.auto input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}

.raw {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.error-box {
  margin: 16px;
}

.card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
  font-size: 13px;
}

.pager {
  display: flex;
  gap: 8px;
}
</style>
