<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ApiError, api } from '@/api/client'
import type { SwitchSummary } from '@/api/types'

const props = defineProps<{ entry: SwitchSummary | null }>()
const emit = defineEmits<{ close: []; saved: [entry: SwitchSummary, created: boolean] }>()

const name = ref('')
const description = ref('')
const portCount = ref('24')
const nasIp = ref('')
const error = ref('')
const busy = ref(false)

const isEdit = computed(() => props.entry !== null)
const ports = computed(() => Number.parseInt(portCount.value, 10))
const portsValid = computed(() => Number.isFinite(ports.value) && ports.value >= 1 && ports.value <= 96)
const canSubmit = computed(() => name.value.trim() !== '' && portsValid.value && !busy.value)

// Shrinking the port count removes labels that fall off - warn about it up front.
const removedPorts = computed(() => {
  if (!props.entry || !portsValid.value) return 0
  return Math.max(0, props.entry.portCount - ports.value)
})

watch(
  () => props.entry,
  (entry) => {
    name.value = entry?.name ?? ''
    description.value = entry?.description ?? ''
    portCount.value = String(entry?.portCount ?? 24)
    nasIp.value = entry?.nasIp ?? ''
    error.value = ''
  },
  { immediate: true },
)

async function submit() {
  if (!canSubmit.value) return
  error.value = ''
  busy.value = true

  const payload = {
    name: name.value.trim(),
    description: description.value.trim() || null,
    portCount: ports.value,
    nasIp: nasIp.value.trim() || null,
  }

  try {
    const saved = props.entry
      ? await api.updateSwitch(props.entry.id, payload)
      : await api.createSwitch(payload)
    emit('saved', saved, !props.entry)
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : 'Could not save'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <form class="card dialog" @submit.prevent="submit">
      <div class="card-header">
        <h2>{{ isEdit ? 'Edit switch' : 'New switch' }}</h2>
      </div>

      <div class="card-body dialog-body">
        <div class="field">
          <label for="sw-name">Name</label>
          <input
            id="sw-name"
            v-model="name"
            type="text"
            placeholder="SW-Serwerownia"
            maxlength="64"
            autofocus
            required
          />
        </div>

        <div class="field">
          <label for="sw-ports">Port count</label>
          <input id="sw-ports" v-model="portCount" type="text" inputmode="numeric" required />
          <small v-if="portCount && !portsValid" class="hint-error">Between 1 and 96</small>
          <small v-else-if="removedPorts > 0" class="hint-error">
            {{ removedPorts }} port {{ removedPorts === 1 ? 'label' : 'labels' }} will be removed
          </small>
        </div>

        <div class="field">
          <label for="sw-desc">Description</label>
          <input
            id="sw-desc"
            v-model="description"
            type="text"
            placeholder="model, location"
            maxlength="255"
          />
        </div>

        <div class="field">
          <label for="sw-nas">Switch IP address</label>
          <input id="sw-nas" v-model="nasIp" type="text" placeholder="10.0.0.1" maxlength="45" />
          <small class="muted">Lets the ports show their latest authentications</small>
        </div>

        <p v-if="error" class="alert alert-error">{{ error }}</p>
      </div>

      <div class="dialog-actions">
        <button class="btn" type="button" @click="emit('close')">Cancel</button>
        <button class="btn btn-primary" type="submit" :disabled="!canSubmit">
          {{ busy ? 'Saving…' : isEdit ? 'Save changes' : 'Add' }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(9, 12, 17, 0.55);
  display: grid;
  place-items: center;
  padding: 20px;
  z-index: 50;
}

.dialog {
  width: 100%;
  max-width: 420px;
}

.dialog-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 16px;
  border-top: 1px solid var(--border);
}

.hint-error {
  color: var(--danger);
}
</style>
