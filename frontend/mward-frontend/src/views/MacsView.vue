<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ApiError, api } from '@/api/client'
import type { CategoryCount, MacEntry } from '@/api/types'
import MacDialog from '@/components/MacDialog.vue'
import { useToasts } from '@/composables/useToasts'
import { formatDate, formatRelative } from '@/utils/mac'

const toasts = useToasts()

const items = ref<MacEntry[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')

const search = ref('')
const status = ref<'all' | 'enabled' | 'disabled'>('all')
const category = ref('')
const categories = ref<CategoryCount[]>([])
const vlanEnabled = ref(false)
const limit = 25
const offset = ref(0)

const dialogOpen = ref(false)
const editing = ref<MacEntry | null>(null)
const busyId = ref<number | null>(null)

const rangeLabel = computed(() => {
  if (total.value === 0) return 'No entries'
  return `${offset.value + 1}–${Math.min(offset.value + limit, total.value)} of ${total.value}`
})

async function loadSettings() {
  try {
    vlanEnabled.value = (await api.getSettings()).vlanEnabled
  } catch {
    /* no answer = stay with the default (disabled) */
  }
}

async function loadCategories() {
  try {
    categories.value = (await api.listCategories()).items
  } catch {
    /* the category filter is an extra - its absence must not break the list */
  }
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.listMacs({
      search: search.value.trim() || undefined,
      enabled: status.value === 'all' ? undefined : status.value === 'enabled',
      category: category.value || undefined,
      limit,
      offset: offset.value,
    })
    items.value = data.items
    total.value = data.total

    // After deleting the last entry on a page, step back one page.
    if (data.items.length === 0 && offset.value > 0) {
      offset.value = Math.max(0, offset.value - limit)
      await load()
    }
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : 'Could not load the list'
  } finally {
    loading.value = false
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined
watch([search, status, category], () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    offset.value = 0
    load()
  }, 250)
})

function openCreate() {
  editing.value = null
  dialogOpen.value = true
}

function openEdit(entry: MacEntry) {
  editing.value = entry
  dialogOpen.value = true
}

function onSaved(entry: MacEntry, created: boolean) {
  dialogOpen.value = false
  toasts.success(created ? `Added ${entry.mac}` : `Saved ${entry.mac}`)
  load()
  loadCategories()
}

async function toggle(entry: MacEntry) {
  busyId.value = entry.id
  try {
    const updated = await api.updateMac(entry.id, { enabled: !entry.enabled })
    const index = items.value.findIndex((i) => i.id === entry.id)
    if (index !== -1) items.value[index] = updated
    toasts.success(`${entry.mac} — ${updated.enabled ? 'enabled' : 'disabled'}`)
    if (status.value !== 'all') load()
  } catch (err) {
    toasts.error(err instanceof ApiError ? err.message : 'Could not change the status')
  } finally {
    busyId.value = null
  }
}

async function remove(entry: MacEntry) {
  const label = entry.category ? `${entry.mac} (${entry.category})` : entry.mac
  if (!confirm(`Delete ${label}?`)) return

  busyId.value = entry.id
  try {
    await api.deleteMac(entry.id)
    toasts.success(`Deleted ${entry.mac}`)
    load()
    loadCategories()
  } catch (err) {
    toasts.error(err instanceof ApiError ? err.message : 'Could not delete')
  } finally {
    busyId.value = null
  }
}

function changePage(delta: number) {
  offset.value = Math.max(0, offset.value + delta * limit)
  load()
}

onMounted(() => {
  load()
  loadCategories()
  loadSettings()
})
</script>

<template>
  <section class="card">
    <div class="card-header">
      <h2>Allowed MAC addresses</h2>
      <div class="toolbar">
        <input
          v-model="search"
          type="text"
          placeholder="Search"
          class="search"
        />
        <select v-model="status">
          <option value="all">All</option>
          <option value="enabled">Enabled only</option>
          <option value="disabled">Disabled only</option>
        </select>
        <select v-model="category" :disabled="categories.length === 0">
          <option value="">Any category</option>
          <option v-for="item in categories" :key="item.category" :value="item.category">
            {{ item.category }} ({{ item.count }})
          </option>
          <option value="none">No category</option>
        </select>
        <button class="btn" :disabled="loading" @click="load()">Refresh</button>
        <button class="btn btn-primary" @click="openCreate">+ Add MAC</button>
      </div>
    </div>

    <p v-if="error" class="alert alert-error error-box">{{ error }}</p>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>MAC address</th>
            <th>Category</th>
            <th v-if="vlanEnabled">VLAN</th>
            <th>Status</th>
            <th>Last seen</th>
            <th>Added</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in items" :key="entry.id">
            <td class="mono nowrap">{{ entry.mac }}</td>
            <td>
              <span v-if="entry.category" class="badge badge-muted">{{ entry.category }}</span>
              <span v-else class="muted">—</span>
            </td>
            <td v-if="vlanEnabled" class="mono">{{ entry.vlan || '—' }}</td>
            <td>
              <button
                class="badge"
                :class="entry.enabled ? 'badge-success' : 'badge-muted'"
                :disabled="busyId === entry.id"
                :title="entry.enabled ? 'Click to disable' : 'Click to enable'"
                @click="toggle(entry)"
              >
                {{ entry.enabled ? 'enabled' : 'disabled' }}
              </button>
            </td>
            <td class="nowrap seen">
              <template v-if="entry.lastSeenAt">
                <span :title="formatDate(entry.lastSeenAt)">{{ formatRelative(entry.lastSeenAt) }}</span>
                <small v-if="entry.lastNasIp" class="muted">
                  {{ entry.lastNasIp }}<template v-if="entry.lastNasPort">
                    · port {{ entry.lastNasPort }}</template>
                </small>
              </template>
              <span v-else class="muted">never</span>
            </td>
            <td class="muted nowrap">{{ formatDate(entry.createdAt) }}</td>
            <td class="actions nowrap">
              <button class="btn btn-sm" @click="openEdit(entry)">Edit</button>
              <button
                class="btn btn-sm btn-danger"
                :disabled="busyId === entry.id"
                @click="remove(entry)"
              >
                Delete
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <p v-if="!loading && items.length === 0" class="empty">
        {{
          search || status !== 'all' || category
            ? 'No results'
            : 'No MAC addresses yet'
        }}
      </p>
      <p v-if="loading && items.length === 0" class="empty">Loading…</p>
    </div>

    <div class="card-footer">
      <span class="muted">{{ rangeLabel }}</span>
      <div class="pager">
        <button class="btn btn-sm" :disabled="offset === 0" @click="changePage(-1)">Previous</button>
        <button
          class="btn btn-sm"
          :disabled="offset + limit >= total"
          @click="changePage(1)"
        >
          Next
        </button>
      </div>
    </div>
  </section>

  <MacDialog
    v-if="dialogOpen"
    :entry="editing"
    :vlan-enabled="vlanEnabled"
    @close="dialogOpen = false"
    @saved="onSaved"
  />
</template>

<style scoped>
.toolbar {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.search {
  width: 240px;
}

.toolbar select {
  width: auto;
}

.actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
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

button.badge {
  border: none;
  cursor: pointer;
  font-family: inherit;
}

.seen {
  display: flex;
  flex-direction: column;
  line-height: 1.35;
}

.seen small {
  font-size: 12px;
  font-family: var(--mono);
}
</style>
