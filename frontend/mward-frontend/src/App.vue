<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import { useToasts } from '@/composables/useToasts'

const { admin, isLoggedIn, logout } = useAuth()
const { toasts, dismiss } = useToasts()
const route = useRoute()
const router = useRouter()

const showChrome = computed(() => isLoggedIn.value && route.name !== 'login')

async function onLogout() {
  await logout()
  await router.replace({ name: 'login' })
}
</script>

<template>
  <header v-if="showChrome" class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <span class="logo">E</span>
        <div>
          <strong>Mward</strong>
          <span class="muted tagline">RADIUS MAB</span>
        </div>
      </div>

      <nav class="nav">
        <RouterLink to="/macs">MAC addresses</RouterLink>
        <RouterLink to="/switches">Switches</RouterLink>
        <RouterLink to="/logs">History</RouterLink>
      </nav>

      <div class="user">
        <span class="muted">{{ admin?.username }}</span>
        <button class="btn btn-sm" @click="onLogout">Sign out</button>
      </div>
    </div>
  </header>

  <main :class="{ container: showChrome }">
    <RouterView />
  </main>

  <div class="toasts">
    <div
      v-for="toast in toasts"
      :key="toast.id"
      class="toast"
      :class="toast.type === 'success' ? 'toast-success' : 'toast-error'"
      @click="dismiss(toast.id)"
    >
      {{ toast.message }}
    </div>
  </div>
</template>

<style scoped>
.topbar {
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  position: sticky;
  top: 0;
  z-index: 20;
}

.topbar-inner {
  max-width: 1180px;
  margin: 0 auto;
  padding: 10px 20px;
  display: flex;
  align-items: center;
  gap: 24px;
  flex-wrap: wrap;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand div {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}

.logo {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 7px;
  background: var(--accent);
  color: #fff;
  font-weight: 700;
}

.tagline {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.nav {
  display: flex;
  gap: 4px;
  margin-right: auto;
}

.nav a {
  padding: 6px 12px;
  border-radius: var(--radius);
  color: var(--text-muted);
  text-decoration: none;
  font-weight: 500;
}

.nav a:hover {
  background: var(--surface-alt);
  color: var(--text);
}

.nav a.router-link-active {
  background: var(--accent-soft);
  color: var(--accent);
}

.user {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.container {
  max-width: 1180px;
  margin: 0 auto;
  padding: 24px 20px;
}

.toasts {
  position: fixed;
  right: 20px;
  bottom: 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 100;
}

.toast {
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  box-shadow: var(--shadow);
  font-size: 13px;
  cursor: pointer;
}

.toast-success {
  border-left: 3px solid var(--success);
}

.toast-error {
  border-left: 3px solid var(--danger);
}
</style>
