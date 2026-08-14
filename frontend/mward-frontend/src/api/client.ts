import type {
  AuthLogResponse,
  CategoryCount,
  Settings,
  SwitchDetail,
  SwitchPayload,
  SwitchSummary,
  LoginResponse,
  MacEntry,
  MacListResponse,
  MacPayload,
} from './types'

// In dev, requests go through the Vite proxy (see vite.config.ts), so the base is empty.
// For a production build set VITE_API_URL when the API lives elsewhere.
const BASE_URL = import.meta.env.VITE_API_URL ?? ''

const TOKEN_KEY = 'mward.token'

export class ApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token)
  else localStorage.removeItem(TOKEN_KEY)
}

/** Called on 401 - lets the auth layer clear its state and return to the login screen. */
let onUnauthorized: (() => void) | null = null

export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken()

  let response: Response
  try {
    response = await fetch(BASE_URL + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(0, 'Cannot reach the API server')
  }

  let data: unknown = null
  try {
    data = await response.json()
  } catch {
    /* response without a body */
  }

  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Error ${response.status}`

    if (response.status === 401 && path !== '/api/auth/login') onUnauthorized?.()
    throw new ApiError(response.status, message)
  }

  return data as T
}

function query(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const qs = search.toString()
  return qs ? `?${qs}` : ''
}

export const api = {
  login: (username: string, password: string) =>
    request<LoginResponse>('POST', '/api/auth/login', { username, password }),

  logout: () => request<{ ok: boolean }>('POST', '/api/auth/logout'),

  me: () => request<{ admin: { id: number; username: string } }>('GET', '/api/auth/me'),

  listMacs: (params: {
    search?: string
    enabled?: boolean
    category?: string
    limit?: number
    offset?: number
  }) => request<MacListResponse>('GET', `/api/macs${query(params)}`),

  listCategories: () => request<{ items: CategoryCount[] }>('GET', '/api/macs/categories'),

  getSettings: () => request<Settings>('GET', '/api/settings'),

  listSwitches: () => request<{ items: SwitchSummary[] }>('GET', '/api/switches'),

  getSwitch: (id: number) => request<SwitchDetail>('GET', `/api/switches/${id}`),

  createSwitch: (payload: SwitchPayload) => request<SwitchSummary>('POST', '/api/switches', payload),

  updateSwitch: (id: number, payload: SwitchPayload) =>
    request<SwitchSummary>('PATCH', `/api/switches/${id}`, payload),

  deleteSwitch: (id: number) => request<{ ok: boolean }>('DELETE', `/api/switches/${id}`),

  setSwitchPort: (id: number, port: number, label: string | null) =>
    request<{ number: number; label: string | null }>('PUT', `/api/switches/${id}/ports/${port}`, {
      label,
    }),

  createMac: (payload: MacPayload) => request<MacEntry>('POST', '/api/macs', payload),

  updateMac: (id: number, payload: MacPayload) =>
    request<MacEntry>('PATCH', `/api/macs/${id}`, payload),

  deleteMac: (id: number) => request<{ ok: boolean }>('DELETE', `/api/macs/${id}`),

  listLogs: (params: { mac?: string; limit?: number; offset?: number }) =>
    request<AuthLogResponse>('GET', `/api/logs${query(params)}`),
}
