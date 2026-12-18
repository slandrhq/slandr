// Apply your last appearance before anything draws, so a dark theme doesn't
// flash light first (lib/appearance.ts keeps this up to date). A theme file
// of your own (0.8.0) goes on the same way: its base theme, then its tokens.
try {
  var a = JSON.parse(localStorage.getItem('slandr:appearance') || '{}')
  var t = a.theme || 'system'
  var custom = t === 'custom' && a.custom && a.custom.tokens ? a.custom : null
  if (custom) t = custom.base
  // Inside a server that wears a theme of its own (0.9.18, part ten): its look, as lib/serverThemes.ts last kept it
  // (a channel, or a server's search, media, events or welcome; never settings)
  var path = location.pathname
  var at = /\/settings(\/|$)/.test(path) ? null : path.match(/^\/channels\/([0-9a-f-]{36})(\/|$)/) || path.match(/^\/servers\/([0-9a-f-]{36})\/(search|media|events|welcome)$/)
  // Kept for an own theme that's light and one that's dark (a server may wear a partner for the other kind): this one
  // by the own theme's kind as it resolves now (System by what the device says)
  var own = t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? (a.darkTheme || 'dark') : 'light') : t
  var ownKind = own === 'light' ? 'light' : 'dark'
  document.documentElement.dataset.ownKind = ownKind
  var both = at ? (JSON.parse(localStorage.getItem('slandr:places') || '{}') || {})[at[1]] : null
  var place = both ? both[ownKind] : null
  if (place && place.base) { t = place.base; custom = { tokens: {} }; a.props = place.props || {} }
  if (t === 'system') t = matchMedia('(prefers-color-scheme: dark)').matches ? (a.darkTheme || 'dark') : 'light'
  var root = document.documentElement
  root.dataset.theme = t === 'dark' || t === 'midnight' ? t : 'light'
  // Light or dark (0.9.21, the Plugin API's data-scheme), as lib/appearance.ts sets it
  root.dataset.scheme = t === 'dark' || t === 'midnight' ? 'dark' : 'light'
  root.dataset.accent = a.accent || 'plum'
  // How much moves (0.9.13): your choice, else what the device asks for
  root.dataset.motion = a.motion === 'full' || a.motion === 'calm' || a.motion === 'off' ? a.motion : matchMedia('(prefers-reduced-motion: reduce)').matches ? 'off' : 'full'
  if (custom) {
    // The properties as the app last applied them (format 2: corners, a backdrop, a glow, display type; format 4: depth;
    // format 5: a texture on the open grounds, which the app's own tiles draw, and feed holes down the chat window).
    var props = a.props || {}
    for (var k in props) if (/^--[a-z-]+$/.test(k)) root.style.setProperty(k, String(props[k]))
    if (props['--backdrop']) root.setAttribute('data-backdrop', '')
    if (props['--backdrop-margin']) root.setAttribute('data-margin', '')
    if (props['--margin-gutter-color']) root.setAttribute('data-margin-gutter', '')
    if (props['--feed-width']) root.setAttribute('data-feed', '')
    if (props['--texture-chat-a'] || props['--texture-home-a']) root.setAttribute('data-texture', '')
    if (props['--texture-chat-a']) root.setAttribute('data-texture-chat', '')
    if (props['--texture-home-a']) root.setAttribute('data-texture-home', '')
    if (props['--theme-glow']) root.setAttribute('data-glow', '')
    if (props['--depth-shadow']) root.setAttribute('data-depth-shadow', '')
    for (var d in props) if (d.indexOf('--display-') === 0) root.setAttribute('data-display', '')
    if (!a.props) for (var t0 in custom.tokens) if (/^[a-z-]+$/.test(t0)) root.style.setProperty('--' + t0, String(custom.tokens[t0]))
  }
} catch (e) {}
// The language last drawn here (0.9.20, lib/i18n.ts), so the page is read as it from the first paint
try {
  var lang = localStorage.getItem('slandr:lang')
  if (lang && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang)) document.documentElement.lang = lang
} catch (e) {}
