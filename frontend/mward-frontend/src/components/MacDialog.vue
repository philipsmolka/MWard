<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ApiError, api } from '@/api/client'
import type { MacEntry } from '@/api/types'
import { DEVICE_CATEGORIES } from '@/constants'
import { normalizeMac } from '@/utils/mac'

const props = defineProps<{ entry: MacEntry | null; vlanEnabled: boolean }>()
const emit = defineEmits<{ close: []; saved: [entry: MacEntry, created: boolean] }>()

const CUSTOM = '__custom__'

const mac = ref('')
const categoryChoice = ref('')
const customCategory = ref('')
const customInput = ref<HTMLInputElement | null>(null)
const vlan = ref('')
const enabled = ref(true)
const error = ref('')
const busy = ref(false)

const isEdit = computed(() => props.entry !== null)
const normalized = computed(() => normalizeMac(mac.value))
const canSubmit = computed(() => normalized.value !== null && !busy.value)

const category = computed(() =>
  categoryChoice.value === CUSTOM ? customCategory.value.trim() : categoryChoice.value,
)

async function onCategoryChange() {
  if (categoryChoice.value !== CUSTOM) return
  await nextTick()
  customInput.value?.focus()
}

watch(
  () => props.entry,
  (entry) => {
    mac.value = entry?.mac ?? ''
    vlan.value = entry?.vlan ?? ''
    enabled.value = entry?.enabled ?? true
    error.value = ''

    // A category outside the list goes into the text field so editing keeps it.
    const current = entry?.category ?? ''
    if (!current) {
      categoryChoice.value = ''
      customCategory.value = ''
    } else if ((DEVICE_CATEGORIES as readonly string[]).includes(current)) {
      categoryChoice.value = current
      customCategory.value = ''
    } else {
      categoryChoice.value = CUSTOM
      customCategory.value = current
    }
  },
  { immediate: true },
)

async function submit() {
  if (!normalized.value) return
  error.value = ''
  busy.value = true

  const payload = {
    mac: normalized.value,
    category: category.value || null,
    // The field is skipped when the feature is off - a PATCH without it keeps the value.
    ...(props.vlanEnabled ? { vlan: vlan.value.trim() || null } : {}),
    enabled: enabled.value,
  }

  try {
    const saved = props.entry
      ? await api.updateMac(props.entry.id, payload)
      : await api.createMac(payload)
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
        <h2>{{ isEdit ? 'Edit MAC address' : 'New MAC address' }}</h2>
      </div>

      <div class="card-body dialog-body">
        <div class="field">
          <label for="dialog-mac">MAC address</label>
          <input
            id="dialog-mac"
            v-model="mac"
            type="text"
            placeholder="aabbccddeeff"
            autofocus
            required
          />
          <small v-if="mac && normalized" class="muted mono">{{ normalized }}</small>
          <small v-else-if="mac" class="hint-error">12 hex characters required</small>
        </div>

        <div class="field">
          <label for="dialog-category">Device category</label>
          <select id="dialog-category" v-model="categoryChoice" @change="onCategoryChange">
            <option value="">— none —</option>
            <option v-for="name in DEVICE_CATEGORIES" :key="name" :value="name">{{ name }}</option>
            <option :value="CUSTOM">Other…</option>
          </select>
          <input
            v-if="categoryChoice === CUSTOM"
            ref="customInput"
            v-model="customCategory"
            type="text"
            placeholder="Custom category"
            maxlength="64"
          />
        </div>

        <div v-if="vlanEnabled" class="field">
          <label for="dialog-vlan">VLAN</label>
          <input id="dialog-vlan" v-model="vlan" type="text" placeholder="e.g. 20" maxlength="32" />
          <small class="muted">Empty — the switch configuration decides the VLAN</small>
        </div>

        <label class="checkbox">
          <input v-model="enabled" type="checkbox" />
          <span>Enabled</span>
        </label>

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
  max-width: 460px;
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

.checkbox {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
}

.checkbox input {
  width: 16px;
  height: 16px;
  accent-color: var(--accent);
}

.hint-error {
  color: var(--danger);
}
</style>
