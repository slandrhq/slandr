import type { SignInProvider } from '@slandr/shared'
import { useTranslation } from 'react-i18next'

/**
 * Each provider's own mark, as their sign-in guidelines ask; an OIDC
 * provider (Authentik, Keycloak…) gets the first letter of its name.
 */
export function ProviderMark({ provider, size = 20 }: { provider: Pick<SignInProvider, 'kind' | 'name'>; size?: number }) {
  if (provider.kind === 'google') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="shrink-0">
        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      </svg>
    )
  }
  if (provider.kind === 'discord') {
    return (
      <svg width={size} height={size} viewBox="0 0 127.14 96.36" aria-hidden="true" className="shrink-0">
        <path fill="#5865F2" d="M107.7,8.07A105.15,105.15,0,0,0,81.47,0a72.06,72.06,0,0,0-3.36,6.83A97.68,97.68,0,0,0,49,6.83,72.37,72.37,0,0,0,45.64,0,105.89,105.89,0,0,0,19.39,8.09C2.79,32.65-1.71,56.6.54,80.21h0A105.73,105.73,0,0,0,32.71,96.36,77.7,77.7,0,0,0,39.6,85.25a68.42,68.42,0,0,1-10.85-5.18c.91-.66,1.8-1.34,2.66-2a75.57,75.57,0,0,0,64.32,0c.87.71,1.76,1.39,2.66,2a68.68,68.68,0,0,1-10.87,5.19,77,77,0,0,0,6.89,11.1A105.25,105.25,0,0,0,126.6,80.22h0C129.24,52.84,122.09,29.11,107.7,8.07ZM42.45,65.69C36.18,65.69,31,60,31,53s5-12.74,11.43-12.74S54,46,53.89,53,48.84,65.69,42.45,65.69Zm42.24,0C78.41,65.69,73.25,60,73.25,53s5-12.74,11.44-12.74S96.23,46,96.12,53,91.08,65.69,84.69,65.69Z" />
      </svg>
    )
  }
  if (provider.kind === 'github') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 text-ink">
        <path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
      </svg>
    )
  }
  return (
    <span aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}
      className="flex shrink-0 items-center justify-center rounded-md bg-ink font-bold text-surface">
      {provider.name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  )
}

/** "Continue with Google", one button per provider, in their order. */
export function ProviderButtons({ providers, onPick, busy }: {
  providers: SignInProvider[]
  onPick: (p: SignInProvider) => void
  busy?: string | null
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-2">
      {providers.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => onPick(p)}
          disabled={!!busy}
          className="flex h-11 w-full items-center justify-center gap-2.5 rounded-10 border border-edge bg-surface text-sm font-semibold text-ink hover:bg-hover disabled:cursor-wait disabled:opacity-60 max-md:h-12 max-md:text-[15px]"
        >
          <ProviderMark provider={p} />
          <span>{busy === p.id ? t('Opening {{provider}}…', { provider: p.name }) : t('Continue with {{provider}}', { provider: p.name })}</span>
        </button>
      ))}
    </div>
  )
}

/** The line between the password form and the providers. */
export function OrDivider() {
  const { t } = useTranslation()
  return (
    <div className="my-5 flex items-center gap-3 text-[13px] text-muted" aria-hidden="true">
      <span className="h-px flex-1 bg-line" />
      <span>{t('or')}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  )
}
