import { computed, ref } from 'vue'
import { api, getToken, setToken, setUnauthorizedHandler } from '@/api/client'
import type { Admin } from '@/api/types'

const admin = ref<Admin | null>(null)
const checking = ref(false)

const isLoggedIn = computed(() => admin.value !== null)

function clear(): void {
  admin.value = null
  setToken(null)
}

setUnauthorizedHandler(clear)

/** Checks the stored token on start-up (for example after a page reload). */
async function restore(): Promise<void> {
  if (!getToken()) return
  checking.value = true
  try {
    const { admin: current } = await api.me()
    admin.value = current
  } catch {
    clear() // the token expired or is invalid
  } finally {
    checking.value = false
  }
}

async function login(username: string, password: string): Promise<void> {
  const result = await api.login(username, password)
  setToken(result.token)
  admin.value = result.admin
}

async function logout(): Promise<void> {
  try {
    await api.logout()
  } catch {
    /* clear the local state regardless of the server answer */
  }
  clear()
}

export function useAuth() {
  return { admin, isLoggedIn, checking, login, logout, restore }
}
