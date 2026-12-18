import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
// Client plugins (0.9.21; client modules since 0.9.19): their register…() calls run here, before the app renders
// (vite.config.ts, SLANDR_CLIENT_PLUGINS)
import 'virtual:slandr-client-plugins'
import { startLeaving } from './lib/leave'
import { startServiceWorker } from './lib/pwa'
import { startScrollbars } from './lib/scrollbars'
import { watchErrors } from './lib/problemDetails'
import { startLanguage } from './lib/i18n'
import { followLanguage } from './lib/appLanguage'

// The errors the app hits, kept in memory for Report a problem (0.9.19, part eleven)
watchErrors()
startLeaving()
startServiceWorker()
startScrollbars()

// The app's words in the language last drawn here (0.9.20, lib/i18n.ts): English's are in the app, another's catalogs
// arrive first, so the first paint isn't English and then something else
void startLanguage().then(() => {
  // …and from then on the account's, the instance's languages and a choice made signed out (lib/appLanguage)
  followLanguage()
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
})
