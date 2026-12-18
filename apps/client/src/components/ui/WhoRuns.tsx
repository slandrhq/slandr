import { Trans, useTranslation } from 'react-i18next'
import { useInstanceStore } from '../../stores/instanceStore'
import { useProblemReport } from '../ProblemReportDialog'

/**
 * Who runs this community (0.10.0, K9's G3; board K9.3): one line saying the instance is run by the people who set it
 * up, not by Slandr, on the sign-in page, the front page (/about) and the Guide. Signed out, the line alone; signed in,
 * with how to report a problem to them (the dialog: it reaches whoever holds Manage access). It names no role. Hidden
 * when the Front page's switch, Say who runs, is off. The name is the instance's domain, so a long one has no spaces to
 * break at: it breaks anywhere (fix round 2).
 */
export function WhoRuns({ signedIn = false, className = '' }: { signedIn?: boolean; className?: string }) {
  const { t } = useTranslation()
  const info = useInstanceStore((s) => s.info)
  const show = useProblemReport((s) => s.show)
  if (!info || info.whoRunsLine === false) return null
  const instance = info.name
  return (
    <p className={`[overflow-wrap:anywhere] ${className}`}>
      {t('{{instance}} is run by the people who set it up. Slandr makes the app they use, and can’t see or change anything here.', { instance })}
      {signedIn && <>{' '}<Trans t={t} values={{ instance }}>For help with {'{{instance}}'}, <button type="button" className="font-medium text-accent underline-offset-2 hover:underline" onClick={show}>report a problem</button>: it goes to them.</Trans></>}
    </p>
  )
}
