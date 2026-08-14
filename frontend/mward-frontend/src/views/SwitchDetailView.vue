<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError, api } from '@/api/client'
import type { SwitchDetail, SwitchPort, SwitchSummary } from '@/api/types'
import SwitchDialog from '@/components/SwitchDialog.vue'
import { useToasts } from '@/composables/useToasts'
import { formatRelative } from '@/utils/mac'

const route = useRoute()
const router = useRouter()
const toasts = useToasts()

const id = computed(() => Number(route.params.id))
const data = ref<SwitchDetail | null>(null)
const loading = ref(false)
const error = ref('')
const dialogOpen = ref(false)

const selected = ref<number | null>(null)
const labelDraft = ref('')
const labelInput = ref<HTMLInputElement | null>(null)
const saving = ref(false)

const labelledCount = computed(() => data.value?.ports.filter((p) => p.label).length ?? 0)
const selectedPort = computed<SwitchPort | null>(
  () => data.value?.ports.find((p) => p.number === selected.value) ?? null,
)
const describedPorts = computed(() => data.value?.ports.filter((p) => p.label) ?? [])

async function load() {
  loading.value = true
  error.value = ''
  try {
    data.value = await api.getSwitch(id.value)
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : 'Could not load the switch'
  } finally {
    loading.value = false
  }
}

async function selectPort(port: SwitchPort) {
  selected.value = port.number
  labelDraft.value = port.label ?? ''
  await nextTick()
  labelInput.value?.focus()
}

async function saveLabel() {
  if (selected.value === null || !data.value) return
  saving.value = true
  try {
    const label = labelDraft.value.trim() || null
    const saved = await api.setSwitchPort(data.value.id, selected.value, label)
    const port = data.value.ports.find((p) => p.number === saved.number)
    if (port) port.label = saved.label
    toasts.success(label ? `Port ${saved.number}: ${label}` : `Port ${saved.number} — label removed`)
    selected.value = null
  } catch (err) {
    toasts.error(err instanceof ApiError ? err.message : 'Could not save the label')
  } finally {
    saving.value = false
  }
}

function onSaved(entry: SwitchSummary) {
  dialogOpen.value = false
  toasts.success(`Saved ${entry.name}`)
  load()
}

async function removeSwitch() {
  if (!data.value) return
  if (!confirm(`Delete ${data.value.name}?`)) return
  try {
    await api.deleteSwitch(data.value.id)
    toasts.success('Switch deleted')
    router.push('/switches')
  } catch (err) {
    toasts.error(err instanceof ApiError ? err.message : 'Could not delete')
  }
}

watch(id, load)
onMounted(load)
</script>

<template>
  <p v-if="error" class="alert alert-error">{{ error }}</p>

  <section v-if="data" class="card">
    <div class="card-header">
      <div class="title">
        <h2>{{ data.name }}</h2>
        <p v-if="data.description" class="muted subtitle">{{ data.description }}</p>
      </div>
      <div class="toolbar">
        <RouterLink to="/switches" class="btn btn-sm">← List</RouterLink>
        <button class="btn btn-sm" @click="dialogOpen = true">Edit</button>
        <button class="btn btn-sm btn-danger" @click="removeSwitch">Delete</button>
      </div>
    </div>

    <div class="card-body">
      <!-- Faceplate layout: odd ports on the top row, even ones right below. -->
      <div class="faceplate">
        <div class="ports" :style="{ gridTemplateColumns: `repeat(${Math.ceil(data.portCount / 2)}, 34px)` }">
          <button
            v-for="port in data.ports"
            :key="port.number"
            class="port"
            :class="{
              labelled: !!port.label,
              active: selected === port.number,
              accept: port.lastResult === 'accept',
              reject: port.lastResult === 'reject',
            }"
            :title="port.label || `Port ${port.number} — no label`"
            @click="selectPort(port)"
          >
            <span class="num">{{ port.number }}</span>
          </button>
        </div>
      </div>

      <div class="legend muted">
        <span><i class="chip labelled"></i> labelled</span>
        <span><i class="chip accept"></i> last accepted</span>
        <span><i class="chip reject"></i> last rejected</span>
        <span>{{ labelledCount }} of {{ data.portCount }} ports labelled</span>
      </div>

      <div v-if="selectedPort" class="editor">
        <div class="field">
          <label for="port-label">Port {{ selectedPort.number }}</label>
          <input
            id="port-label"
            ref="labelInput"
            v-model="labelDraft"
            type="text"
            maxlength="128"
            placeholder="e.g. wall socket 12/A, room 204"
            @keyup.enter="saveLabel"
            @keyup.esc="selected = null"
          />
        </div>
        <div class="editor-actions">
          <button class="btn btn-primary btn-sm" :disabled="saving" @click="saveLabel">Save</button>
          <button class="btn btn-sm" @click="selected = null">Cancel</button>
        </div>
        <p v-if="selectedPort.lastMac" class="muted last">
          Last: <span class="mono">{{ selectedPort.lastMac }}</span> ·
          {{ selectedPort.lastResult }} · {{ formatRelative(selectedPort.lastSeenAt) }}
        </p>
      </div>
      <p v-else class="muted hint">Click a port to assign a wall socket or describe the link.</p>
    </div>

    <div v-if="describedPorts.length" class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Port</th>
            <th>Wall socket / label</th>
            <th>Last device</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="port in describedPorts" :key="port.number">
            <td class="mono nowrap">{{ port.number }}</td>
            <td>{{ port.label }}</td>
            <td class="mono nowrap">
              <template v-if="port.lastMac">
                {{ port.lastMac }}
                <span class="muted">· {{ formatRelative(port.lastSeenAt) }}</span>
              </template>
              <span v-else class="muted">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <p v-else-if="loading" class="empty">Loading…</p>

  <SwitchDialog v-if="dialogOpen" :entry="data" @close="dialogOpen = false" @saved="onSaved" />
</template>

<style scoped>
.title h2 {
  margin: 0;
}

.subtitle {
  margin: 4px 0 0;
  font-size: 13px;
}

.toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
}

.toolbar a {
  text-decoration: none;
}

.faceplate {
  padding: 14px;
  border-radius: var(--radius);
  background: var(--surface-alt);
  border: 1px solid var(--border);
  overflow-x: auto;
}

.ports {
  display: grid;
  grid-auto-flow: column;
  grid-template-rows: repeat(2, 34px);
  gap: 4px;
  width: max-content;
}

.port {
  position: relative;
  width: 34px;
  height: 34px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  cursor: pointer;
  font-size: 11px;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  transition:
    border-color 0.15s,
    background 0.15s;
}

.port:hover {
  border-color: var(--accent);
}

.port.labelled {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}

.port.active {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* Kropka w rogu = ostatnia decyzja RADIUS na tym porcie. */
.port.accept::after,
.port.reject::after {
  content: '';
  position: absolute;
  top: 3px;
  right: 3px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.port.accept::after {
  background: var(--success);
}

.port.reject::after {
  background: var(--danger);
}

.legend {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  align-items: center;
  margin-top: 10px;
  font-size: 12px;
}

.chip {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 3px;
  margin-right: 4px;
  vertical-align: -1px;
}

.chip.labelled {
  background: var(--accent-soft);
  border: 1px solid var(--accent);
}

.chip.accept {
  background: var(--success);
}

.chip.reject {
  background: var(--danger);
}

.editor {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

.editor .field {
  flex: 1;
  min-width: 220px;
}

.editor-actions {
  display: flex;
  gap: 6px;
}

.last {
  width: 100%;
  margin: 0;
  font-size: 12px;
}

.hint {
  margin-top: 16px;
  font-size: 13px;
}
</style>
