import { ref } from 'vue'

export interface Toast {
  id: number
  type: 'success' | 'error'
  message: string
}

const toasts = ref<Toast[]>([])
let nextId = 1

function push(type: Toast['type'], message: string): void {
  const id = nextId++
  toasts.value.push({ id, type, message })
  setTimeout(() => dismiss(id), 4000)
}

function dismiss(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id)
}

export function useToasts() {
  return {
    toasts,
    dismiss,
    success: (message: string) => push('success', message),
    error: (message: string) => push('error', message),
  }
}
