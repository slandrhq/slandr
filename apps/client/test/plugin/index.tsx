// A client plugin for the suites (0.9.21, the Plugin API's browser side; the client test module since 0.9.19): built
// into the app only when SLANDR_CLIENT_PLUGINS names it (`SLANDR_CLIENT_PLUGINS=./test/plugin/index.tsx pnpm --filter
// @slandr/client build`, or the dev server started so). It imports only @slandr/plugin/client and @slandr/interface, as
// a plugin outside the tree would, and uses each part of the entry once:
//   Instance admin → Test plugin   (/admin/test-plugin, for anyone in Instance admin, drawn in AdminPage)
//   Server settings → Test plugin  (for those with Manage channels, which opens none of Slandr's sections, so someone
//                                   with only it reaches Server settings through this section alone; SectionHeader)
//   Home → a card, "Test plugin"   (always, at place 95: after Themes; HomeCardFrame)
// Each draws the marker below, which CI looks for in the built files (and checks a plain build hasn't), and says what
// the entry's hooks give (useViewer, useInstance, getInstance, useLanguage, api), for the browser-plugins suite.
import { useEffect, useState } from 'react'
import { Permissions, hasPermission } from '@slandr/interface'
import { AdminPage, ApiError, HomeCardFrame, SectionHeader, api, getInstance, registerAdminPage, registerHomeCard, registerServerSettingsSection, useInstance, useLanguage, useViewer } from '@slandr/plugin/client'

const MARKER = 'slandr-client-test-plugin'
const icon = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3" /></svg>

/** What the entry's hooks say, for the suite to read. */
function Said() {
  const viewer = useViewer()
  const instance = useInstance()
  const language = useLanguage()
  const [ping, setPing] = useState('…')
  useEffect(() => {
    // The app's own requests: the server plugin's route when it's loaded, an ApiError (404) when it isn't
    api.get<{ plugin: string }>('/api/plugins/test-plugin/ping').then((r) => setPing(r.plugin), (err: unknown) => setPing(err instanceof ApiError ? `ApiError ${err.status}` : 'failed'))
  }, [])
  return (
    <dl data-said className="text-sm text-muted">
      <dt>viewer</dt><dd data-viewer>{viewer ? `${viewer.name} (${viewer.instance?.rank ?? 'no rank'})` : 'nobody'}</dd>
      <dt>instance</dt><dd data-instance>{instance?.name ?? 'not loaded'}</dd>
      <dt>language</dt><dd data-language>{language}</dd>
      <dt>ping</dt><dd data-ping>{ping}</dd>
    </dl>
  )
}

registerAdminPage({
  to: '/admin/test-plugin',
  label: 'Test plugin',
  permission: null,
  icon,
  group: 'The instance',
  element: <AdminPage title="Test plugin" subtitle="A page a client plugin registered."><p data-marker={MARKER} className="text-sm text-muted">The test plugin’s admin page.</p><Said /></AdminPage>,
})

registerServerSettingsSection({
  id: 'test-plugin',
  label: 'Test plugin',
  icon,
  visible: (access) => access.isOwner || hasPermission(BigInt(access.permissions), Permissions.MANAGE_CHANNELS),
  render: ({ serverName, access }) => (
    <>
      <SectionHeader title="Test plugin" sub={`The test plugin’s section for ${serverName}.`} />
      <p data-marker={MARKER} data-access={JSON.stringify(access)} className="text-sm text-muted">The test plugin’s section for {serverName}.</p>
    </>
  ),
})

function TestCard() {
  return <HomeCardFrame id="test-plugin" title={getInstance() ? `Test plugin on ${getInstance()!.name}` : 'Test plugin'}><p data-marker={MARKER} className="px-4 py-3 text-sm text-muted md:px-5">A card a client plugin registered.</p></HomeCardFrame>
}

// Its title as a function, read when it's shown: for a title that isn't known at registration (the instance's name)
registerHomeCard({ id: 'test-plugin', title: () => (getInstance() ? `Test plugin on ${getInstance()!.name}` : 'Test plugin'), place: 95, reads: 'nothing', shows: 'always', when: 'Always', empty: null, foot: null, Card: TestCard })
