import { onDevice } from '../../lib/devicePrefs'
import { Navigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuthStore } from '../../stores/authStore'
import { SettingsLayout, type SettingsNavItem } from '../../components/layout/SettingsLayout'
import { ProfileSettings } from './Profile'
import { SecuritySettings } from './Security'
import { SessionsSettings } from './Sessions'
import { AppearanceSettings } from './Appearance'
import { AccessibilitySettings } from './Accessibility'
import { LanguageSettings } from './Language'
import { NotificationSettings } from './Notifications'
import { VoiceSettingsPage } from './Voice'
import { PrivacySettings } from './Privacy'
import { InstallSettings } from './Install'
import { ThisComputerSettings } from './ThisComputer'
import { BotsSettings } from './Bots'
import { useTitle } from '../../lib/title'
import { known } from '../../lib/known'
import { useDesktop } from '../../lib/media'
import { canOpenInstanceAdmin, tk } from '@slandr/shared'
import { MenuGroup, MenuRow, PhoneMenu } from '../../components/layout/PhoneSettings'
import { BookIcon, ScrollIcon } from '../../components/layout/GettingStarted'
import { useAboutTitle, useAboutWritten, usePrivacyWritten } from '../../lib/about'
import { Avatar } from '../../components/ui/Avatar'
import { myAvatar } from '../../lib/avatar'

// Accessibility (0.9.13) stands beside Appearance: how the app looks, then how it moves and what it says; Language
// (0.9.20) under Appearance
const SECTIONS = ['profile', 'security', 'appearance', 'language', 'accessibility', 'notifications', 'privacy', 'voice', 'sessions', 'bots', 'install', 'computer'] as const
type Section = (typeof SECTIONS)[number]
// The desktop app is the installed app: no page about installing one, and a page for this computer (0.9.7).
const shownSections = SECTIONS.filter((s) => (onDevice ? s !== 'install' : s !== 'computer'))

const INSTALL_ICON = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M12 7v7M9 11l3 3 3-3M10.5 18.5h3" /></svg>
const ICONS: Record<Section, JSX.Element> = {
  profile: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5" /><path d="M5 20c1.2-3.5 3.8-5 7-5s5.8 1.5 7 5" /></svg>,
  security: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="4" y="11" width="16" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>,
  appearance: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" /></svg>,
  language: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" /></svg>,
  accessibility: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="4.5" r="1.75" /><path d="M5 9.5c4.5 1.2 9.5 1.2 14 0M12 10.5v4.5M12 15l-3.5 6M12 15l3.5 6" /></svg>,
  notifications: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4a5 5 0 0 0-5 5v3.5c0 .8-.3 1.6-.9 2.1L4.5 16h15l-1.6-1.4c-.6-.5-.9-1.3-.9-2.1V9a5 5 0 0 0-5-5z" /><path d="M9.5 19a2.5 2.5 0 0 0 5 0" /></svg>,
  privacy: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>,
  voice: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="2.5" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>,
  sessions: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>,
  bots: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="3" /><path d="M12 8V4M9 4h6M9 14h.01M15 14h.01M2 13v3M22 13v3" /></svg>,
  install: INSTALL_ICON,
  computer: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>,
}
const ADMIN_ICON = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="1.5" /><rect x="3" y="14" width="18" height="6" rx="1.5" /><path d="M7 7h.01M7 17h.01" /></svg>
const ACCOUNT_SECTION_LABELS: Record<Section, string> = { profile: tk('Profile'), security: tk('Security'), appearance: tk('Appearance'), language: tk('Language'), accessibility: tk('Accessibility'), notifications: tk('Notifications'), privacy: tk('Privacy'), voice: tk('Voice'), sessions: tk('Sessions'), bots: tk('Bots'), install: tk('Install the app'), computer: tk('This computer') }

/** /settings/:section: your account (5.2 Profile, 5.4 Security, 5.5 Appearance, 5.12 Privacy, 5.10 Voice, 5.7 Sessions). */
export default function AccountSettings() {
  const { t } = useTranslation()
  const { section } = useParams()
  const user = useAuthStore((s) => s.user)
  const access = useAuthStore((s) => s.instance)
  const desktop = useDesktop()
  const sectionLabel = known(ACCOUNT_SECTION_LABELS, section, '')
  useTitle(sectionLabel ? t(sectionLabel) : t('Your account'), t('Your account'))
  const aboutWritten = useAboutWritten()
  const aboutTitle = useAboutTitle()
  const privacyWritten = usePrivacyWritten()
  if (!user) return null
  // Pages elsewhere (0.7.2): the Guide, and About <instance> once it's written.
  const links: SettingsNavItem[] = [
    { to: '/guide', label: t('Guide'), icon: <BookIcon size={20} /> },
    ...(aboutWritten ? [{ to: '/about', label: aboutTitle, icon: <ScrollIcon /> }] : []),
    // The privacy notice (1.0.0), once it's written
    ...(privacyWritten ? [{ to: '/privacy', label: t('Privacy notice'), icon: <ScrollIcon /> }] : []),
  ]
  // Phones open on the menu of sections; computers on Profile.
  if (!section && !desktop) {
    return (
      <PhoneMenu back={{ to: '/', label: t('Back to chat') }} title={t('Your account')} sub={user.name}>
        <MenuGroup>
          {shownSections.map((s) => <MenuRow key={s} to={`/settings/${s}`} icon={ICONS[s]} label={t(ACCOUNT_SECTION_LABELS[s])} />)}
        </MenuGroup>
        <MenuGroup>
          {links.map((l) => <MenuRow key={l.to} to={l.to} icon={l.icon} label={l.label} />)}
        </MenuGroup>
        {(canOpenInstanceAdmin(access) || !!access?.passwordFirst) && (
          <MenuGroup>
            <MenuRow to="/admin" icon={ADMIN_ICON} label={t('Control panel')} />
          </MenuGroup>
        )}
      </PhoneMenu>
    )
  }
  if (!shownSections.includes(section as Section)) return <Navigate to="/settings/profile" replace />

  const items: SettingsNavItem[] = shownSections.map((s) => ({ to: `/settings/${s}`, label: t(ACCOUNT_SECTION_LABELS[s]), icon: ICONS[s] }))
  return (
    <SettingsLayout back={{ to: '/', label: t('Back to chat') }} heading={user.name} headingImage={<Avatar id={user.id} name={user.name} image={myAvatar(user)} size={44} />} subheading={t('Your account')} items={items} links={links} wide={section === 'appearance'}
      menu={{ to: '/settings', label: t('Back to Your account') }}>
      {section === 'profile' && <ProfileSettings />}
      {section === 'security' && <SecuritySettings />}
      {section === 'appearance' && <AppearanceSettings />}
      {section === 'language' && <LanguageSettings />}
      {section === 'accessibility' && <AccessibilitySettings />}
      {section === 'notifications' && <NotificationSettings />}
      {section === 'privacy' && <PrivacySettings />}
      {section === 'voice' && <VoiceSettingsPage />}
      {section === 'sessions' && <SessionsSettings />}
      {section === 'bots' && <BotsSettings />}
      {section === 'install' && <InstallSettings />}
      {section === 'computer' && <ThisComputerSettings />}
    </SettingsLayout>
  )
}
