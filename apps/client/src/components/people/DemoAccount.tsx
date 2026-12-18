import { Trans, useTranslation } from 'react-i18next'
import { DEMO_AVATAR } from '@slandr/shared'
import { useServerStore } from '../../stores/serverStore'

/**
 * Demo accounts (0.9.19) on a profile card: the showcase's cast, written to show the features. They have no online
 * status and take no messages or friend requests, so their card says so in place of the presence line, and points to
 * where a real person answers.
 */

/** Whether someone is a demo account: its flag, or the picture only demo accounts wear. */
export const isDemoAccount = (who: { demo?: boolean; image?: string | null } | null | undefined) => !!who && (!!who.demo || who.image === DEMO_AVATAR)

const MASK = 'M5.5 5h13v6.5a6.5 6.5 0 0 1-13 0zM8.6 9.2c.6-.5 1.4-.5 2 0M13.4 9.2c.6-.5 1.4-.5 2 0M9.3 13.3a3.3 3.3 0 0 0 5.4 0'

/** "Demo account · no online status", where a person's card says whether they're around. */
export function DemoStatusLine() {
  const { t } = useTranslation()
  return (
    <p className="mt-3 flex items-center gap-2 text-sm">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-ink-soft"><path d={MASK} /></svg>
      <span className="font-semibold">{t('Demo account')}</span>
      <span className="text-muted">· {t('no online status')}</span>
    </p>
  )
}

/**
 * In place of Message and Add friend: why there are none, and where a real person answers (`elsewhere`: not opened in a
 * server). A demo server's help channel (0.9.19, set when an instance admin marked it) is named: "in #say-hi".
 */
export function DemoNote({ elsewhere, serverId }: { elsewhere?: boolean; serverId?: string | null }) {
  const { t } = useTranslation()
  const help = useServerStore((s) => {
    const id = serverId ? s.servers.find((x) => x.id === serverId)?.demoHelpChannelId : null
    return id ? s.channels[serverId!]?.find((c) => c.id === id)?.name ?? null : null
  })
  return (
    <p className="mt-3.5 flex gap-2.5 rounded-xl bg-selected px-3 py-2.5 text-[13px] leading-normal text-ink-soft">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0"><path d="M4 5h16v11H9l-5 4zM3 3l18 18" /></svg>
      <span>{help && !elsewhere
        ? <Trans t={t}>Demo accounts don’t take messages or friend requests. A real person answers in <strong className="font-semibold text-ink">{{ channel: `#${help}` }}</strong>.</Trans>
        : elsewhere ? t('Demo accounts don’t take messages or friend requests. A real person answers in the help channel of the server it’s in.')
          : t('Demo accounts don’t take messages or friend requests. A real person answers in this server’s help channel.')}</span>
    </p>
  )
}
