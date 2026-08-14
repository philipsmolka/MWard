export interface Admin {
  id: number
  username: string
}

export interface LoginResponse {
  token: string
  expiresIn: string
  admin: Admin
}

export interface MacEntry {
  id: number
  mac: string
  category: string | null
  /** Dynamic VLAN assignment (RFC 3580); null = the server sends no Tunnel-* attributes. */
  vlan: string | null
  enabled: boolean
  /** Last successful authentication; null when the device never showed up. */
  lastSeenAt: string | null
  lastNasIp: string | null
  lastNasPort: string | null
  createdAt: string
  updatedAt: string
}

export interface MacListResponse {
  total: number
  items: MacEntry[]
}

export interface MacPayload {
  mac?: string
  category?: string | null
  vlan?: string | null
  enabled?: boolean
}

export interface Settings {
  /** Whether the server sends VLAN attributes - drives the field visibility in the panel. */
  vlanEnabled: boolean
}

export interface SwitchSummary {
  id: number
  name: string
  description: string | null
  portCount: number
  nasIp: string | null
  labelledPorts: number
  createdAt: string
  updatedAt: string
}

export interface SwitchPort {
  number: number
  /** Wall socket number, or a description of where the cable goes. */
  label: string | null
  lastMac: string | null
  lastResult: 'accept' | 'reject' | null
  lastSeenAt: string | null
}

export interface SwitchDetail extends SwitchSummary {
  ports: SwitchPort[]
}

export interface SwitchPayload {
  name?: string
  description?: string | null
  portCount?: number
  nasIp?: string | null
}

export interface CategoryCount {
  category: string
  count: number
}

export interface AuthLogEntry {
  id: number
  mac: string | null
  raw_user: string | null
  source_attr: string | null
  nas_ip: string | null
  nas_port: string | null
  result: 'accept' | 'reject'
  reason: string | null
  created_at: string
}

export interface AuthLogResponse {
  total: number
  items: AuthLogEntry[]
}
