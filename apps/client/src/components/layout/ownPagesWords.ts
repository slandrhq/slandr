import { useTranslation } from 'react-i18next'

/**
 * What an instance's own pages may do with this computer's keys (0.10.0 P1, wording A on board P1): in the
 * strip, This computer's Pages row and Encryption. Encryption is experimental: nothing more is claimed.
 */
export function useOwnPagesKeys() {
  const { t } = useTranslation()
  return (host: string) => t('Its pages can read and change what this computer keeps for {{host}}: its encryption keys and this computer’s device mark. Turning its pages off later doesn’t undo what they changed. To start fresh, remove {{host}} from this computer and add it again.', { host })
}
