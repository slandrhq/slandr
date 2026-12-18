import i18n from 'i18next'

/**
 * What to do about a blocked microphone or camera, said for where the person is (0.10.2). "The icon to the left of the
 * address" is a computer browser's: an iPhone's or iPad's installed app has no address, Safari on an iPhone keeps its
 * answer in its Page Menu's Website Settings and in iOS's Settings, the desktop app asks once per instance itself
 * (apps/desktop's permissions), an Android installed app has no address either. A call report from an iPhone's
 * installed app (2026-11-27) couldn't find a way to unblock it.
 *
 * Pure, for the unit tests; lib/pwa's blockedHelp reads this device's signs.
 */
export type BlockedPlace = 'ios-app' | 'ios-safari' | 'desktop-windows' | 'desktop' | 'android-chrome' | 'android-app' | 'browser'

export interface PlaceSigns {
  userAgent: string
  // navigator.platform and maxTouchPoints: an iPad asks for desktop pages and says it's a Mac with a touch screen
  platform: string
  maxTouchPoints: number
  // Running as the installed app (display-mode standalone, or iOS's navigator.standalone)
  standalone: boolean
  // The desktop app's process.platform ('win32', 'linux', 'darwin'), or null in a browser
  desktopPlatform: string | null
  // navigator.brave: Brave says it's Chrome in its agent
  brave?: boolean
}

/** Where the steps point: the address, the installed app's name (the manifest's, the instance's), and in the desktop
 * app whether this is the instance's own pages (lib/desktop's instancePages), where This computer has no Reset. */
export interface Here { host: string; name: string; ownPages?: boolean }

/** An iPhone or iPad (lib/pwa's isIos). */
export const looksLikeIos = (userAgent: string, platform: string, maxTouchPoints: number) =>
  /iPhone|iPad|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)

// Browsers and apps on an iPhone other than Safari: each keeps its own microphone and camera answer in iOS, not
// Safari's, so they keep the browser's words. Chrome, Firefox (and Focus), Edge, Opera (both), the Google app,
// DuckDuckGo, Yandex, and the in-app browsers of Facebook, Messenger, Instagram, Snapchat, LinkedIn, Pinterest, TikTok,
// WeChat, LINE and KakaoTalk. (Brave on an iPhone says it's Safari and gets Safari's steps.)
const OTHER_IOS_BROWSER = /CriOS|FxiOS|Focus\/|EdgiOS|OPiOS|OPT\/|GSA\/|Ddg\/|DuckDuckGo|YaBrowser|FBAN|FBAV|FBIOS|Instagram|Snapchat|LinkedInApp|Pinterest|musical_ly|BytedanceWebview|MicroMessenger|Line\/|KAKAOTALK/

// Chrome on Android, and not a browser that says it's Chrome too (Samsung Internet, Edge, Opera, Yandex, UC, Vivaldi,
// DuckDuckGo, a web view; Brave by navigator.brave): only Chrome's menus are named
const NOT_CHROME_ANDROID = /SamsungBrowser|EdgA\/|OPR\/|YaBrowser|UCBrowser|Vivaldi|DuckDuckGo|MiuiBrowser|XiaoMi|HuaweiBrowser|HeyTapBrowser|VivoBrowser|Silk\/|; wv\)/

export function blockedPlaceOf(s: PlaceSigns): BlockedPlace {
  if (s.desktopPlatform !== null) return s.desktopPlatform === 'win32' ? 'desktop-windows' : 'desktop'
  if (looksLikeIos(s.userAgent, s.platform, s.maxTouchPoints)) return s.standalone ? 'ios-app' : OTHER_IOS_BROWSER.test(s.userAgent) ? 'browser' : 'ios-safari'
  if (s.standalone && /Android/.test(s.userAgent)) return /Chrome\//.test(s.userAgent) && !NOT_CHROME_ANDROID.test(s.userAgent) && !s.brave ? 'android-chrome' : 'android-app'
  return 'browser'
}

/**
 * The steps, in the reader's language; null in a browser on a computer (or Chrome on Android), where each notice keeps
 * its own sentence ("Click the icon to the left of the address…"). The iPhone's steps are one entry each for the
 * installed app and Safari, for the microphone and the camera, so they can change in one place (not yet checked on an
 * iPhone running iOS 26).
 */
export function blockedHelpFor(device: 'microphone' | 'camera', place: BlockedPlace, here: Here): string | null {
  const t = i18n.t.bind(i18n)
  const mic = device === 'microphone'
  const { host, name } = here
  // The desktop app's own answer first: This computer's Reset, which an instance's own pages don't show (their rows
  // open the app's own pages instead, ThisComputer.tsx)
  const reset = () => (here.ownPages
    ? t('If you chose Don’t allow when Slandr asked, open Settings → This computer, choose Open the app’s own pages, then press Reset beside {{host}}.', { host })
    : t('If you chose Don’t allow when Slandr asked, press Reset beside {{host}} in Settings → This computer.', { host }))
  switch (place) {
    case 'ios-app': return mic
      ? t('Open Settings → Apps → Safari → Microphone, choose Ask or Allow, then close {{name}} and open it again.', { name })
      : t('Open Settings → Apps → Safari → Camera, choose Ask or Allow, then close {{name}} and open it again.', { name })
    case 'ios-safari': return mic
      ? t('In Safari, tap the Page Menu button at the left of the address, tap More, then under Website Settings set Microphone to Allow, and reload the page. Or open Settings → Apps → Safari → Microphone, choose Ask or Allow, and reload the page.')
      : t('In Safari, tap the Page Menu button at the left of the address, tap More, then under Website Settings set Camera to Allow, and reload the page. Or open Settings → Apps → Safari → Camera, choose Ask or Allow, and reload the page.')
    case 'desktop-windows': return mic
      ? t('{{reset}} If not, open Windows Settings → Privacy & security → Microphone (on Windows 10: Privacy → Microphone). Turn on Microphone access. Then turn on Let desktop apps access your microphone, and try again.', { reset: reset() })
      : t('{{reset}} If not, open Windows Settings → Privacy & security → Camera (on Windows 10: Privacy → Camera). Turn on Camera access. Then turn on Let desktop apps access your camera, and try again.', { reset: reset() })
    case 'desktop': return mic
      ? t('{{reset}} If not, your computer’s sound or privacy settings may be blocking the microphone. Then try again.', { reset: reset() })
      : t('{{reset}} If not, your computer’s privacy settings may be blocking the camera. Then try again.', { reset: reset() })
    case 'android-chrome': return mic
      ? t('In Chrome, open Settings → Site settings → Microphone and allow {{host}}, or long-press the {{name}} icon and tap App info. Then close {{name}} and open it again.', { host, name })
      : t('In Chrome, open Settings → Site settings → Camera and allow {{host}}, or long-press the {{name}} icon and tap App info. Then close {{name}} and open it again.', { host, name })
    case 'android-app': return mic
      ? t('In your browser’s Site settings, allow the microphone for {{host}}, or long-press the {{name}} icon and tap App info. Then close {{name}} and open it again.', { host, name })
      : t('In your browser’s Site settings, allow the camera for {{host}}, or long-press the {{name}} icon and tap App info. Then close {{name}} and open it again.', { host, name })
    default: return null
  }
}
