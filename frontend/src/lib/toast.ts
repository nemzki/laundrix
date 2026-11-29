type ToastVariant = 'success' | 'error' | 'warning' | 'info'

declare global {
  interface Window {
    laundrixToast?: (variant: ToastVariant, title: string, description?: string) => void
  }
}

export function showToast(variant: ToastVariant, title: string, description?: string) {
  window.laundrixToast?.(variant, title, description)
}
