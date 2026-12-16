export type ToastVariant = 'error' | 'warning' | 'success' | 'info';

export interface ToastPayload {
  title: string;
  message: string;
  code?: string;
  variant?: ToastVariant;
  /** A link shown under the message, opened in a new tab. Use for a guide, not for an in-app action. */
  action?: { label: string; href: string };
  /** How long the toast stays, in milliseconds. Defaults to 7 seconds; raise it only when the toast carries a link. */
  durationMs?: number;
}

export function emitToast(payload: ToastPayload) {
  window.dispatchEvent(new CustomEvent<ToastPayload>('riviamigo:toast', { detail: payload }));
}

export function emitAuthError(title: string, message: string) {
  emitToast({ title, message, variant: 'error' });
}
