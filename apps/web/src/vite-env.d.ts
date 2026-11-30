/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Build-time escape hatch: `true` ships a build that unregisters the service worker. */
  readonly VITE_PWA_DISABLED?: string;
}
