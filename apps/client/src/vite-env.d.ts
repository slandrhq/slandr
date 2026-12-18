/// <reference types="vite/client" />

interface ImportMetaEnv {
  // Base URL of the API server. Unset in dev, where Vite proxies /api and
  // /socket.io to the server.
  readonly VITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

// This build's version, from apps/client/package.json (vite.config.ts)
declare const __SLANDR_CLIENT_VERSION__: string
// The plugins compiled into this build (1.0.0, vite.config.ts from SLANDR_CLIENT_PLUGINS): names and package fields, for /source
declare const __SLANDR_CLIENT_PLUGINS__: { name: string; version?: string; license?: string; source?: string }[]

// Client plugins (0.9.21, vite.config.ts): one import per plugin SLANDR_CLIENT_PLUGINS names, for what they register
declare module 'virtual:slandr-client-plugins' {}
