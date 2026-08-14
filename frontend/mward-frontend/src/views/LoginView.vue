<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '@/api/client'
import { useAuth } from '@/composables/useAuth'

const { login } = useAuth()
const router = useRouter()
const route = useRoute()

const username = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)

async function submit() {
  error.value = ''
  busy.value = true
  try {
    await login(username.value, password.value)
    const next = typeof route.query.next === 'string' ? route.query.next : '/macs'
    await router.replace(next)
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : 'Could not sign in'
    password.value = ''
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <form class="card login-card" @submit.prevent="submit">
      <div class="brand">
        <h1>Mward</h1>
        <p class="muted">Network access control - RADIUS MAB</p>
      </div>

      <div class="field">
        <label for="username">Username</label>
        <input
          id="username"
          v-model="username"
          type="text"
          autocomplete="username"
          autofocus
          required
        />
      </div>

      <div class="field">
        <label for="password">Password</label>
        <input
          id="password"
          v-model="password"
          type="password"
          autocomplete="current-password"
          required
        />
      </div>

      <p v-if="error" class="alert alert-error">{{ error }}</p>

      <button class="btn btn-primary" type="submit" :disabled="busy">
        {{ busy ? 'Signing in…' : 'Sign in' }}
      </button>
    </form>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px;
}

.login-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 360px;
  padding: 28px;
}

.brand {
  text-align: center;
  margin-bottom: 4px;
}

.brand h1 {
  font-size: 26px;
  letter-spacing: -0.02em;
}

.brand p {
  margin: 4px 0 0;
  font-size: 13px;
}
</style>
