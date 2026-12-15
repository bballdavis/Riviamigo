/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Build-time escape hatch: `true` ships a build that unregisters the service worker. */
  readonly VITE_PWA_DISABLED?: string;
  /** Base URL of the published guides the optional help links open. Defaults to https://riviamigo.com/docs. */
  readonly VITE_DOCS_BASE_URL?: string;
}
