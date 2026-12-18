// The sign-up check's frame page (0.10.0 k4d): an outside provider's widget (hCaptcha), alone. The app shows this page in
// an iframe sandboxed without allow-same-origin (components/ui/SignUpCheck.tsx), so its origin is opaque: the provider's
// script can't read the app's storage, its cookies or the page around it. The web image's policy for this page admits
// the provider's origins and nothing else (docker/nginx/19-slandr-sign-up-check.envsh), and the desktop app's the same
// (apps/desktop/src/policy.js's framePolicy). It hands back only the token, by postMessage to the page that framed it.
// Plain script, no build step and no inline script; its words are the provider's own, in the language the app passes.
;(function () {
  'use strict'
  var TAG = 'sign-up-check'
  var p = new URLSearchParams(location.hash.slice(1))
  var provider = p.get('provider')
  var siteKey = p.get('sitekey') || ''
  var theme = p.get('theme') === 'dark' ? 'dark' : 'light'
  var lang = (p.get('hl') || '').replace(/[^A-Za-z-]/g, '').slice(0, 12)
  // The page that framed this one: its own origin (location reads the address, which a sandbox doesn't change)
  var parentOrigin = new URL(location.href).origin
  function say(type, extra) {
    var m = { slandr: TAG, type: type }
    for (var k in extra || {}) m[k] = extra[k]
    if (window.parent !== window) window.parent.postMessage(m, parentOrigin)
  }
  document.documentElement.style.colorScheme = theme
  document.body.style.margin = '0'
  document.body.style.background = 'transparent'
  document.body.style.overflow = 'hidden'
  if (provider !== 'hcaptcha' || !/^[0-9a-f-]{36}$/i.test(siteKey)) { say('error', { code: 'setup' }); return }

  // Its size, as it changes (the widget, then a challenge opened over it), so the frame can follow
  var last = ''
  function size() {
    var w = Math.ceil(document.documentElement.scrollWidth), h = Math.ceil(document.documentElement.scrollHeight)
    if (w + 'x' + h !== last) { last = w + 'x' + h; say('size', { width: w, height: h }) }
  }
  if (window.ResizeObserver) new ResizeObserver(size).observe(document.body)

  var id = null
  window.slandrCheckReady = function () {
    try {
      id = window.hcaptcha.render('widget', {
        sitekey: siteKey,
        theme: theme,
        size: window.innerWidth < 303 ? 'compact' : 'normal',
        callback: function (token) { say('token', { token: String(token) }) },
        'expired-callback': function () { say('expired') },
        'chalexpired-callback': function () { say('expired') },
        'error-callback': function (code) { say('error', { code: String(code || 'widget') }) },
        'open-callback': function () { say('open') },
        'close-callback': function () { say('close') },
      })
      say('ready')
      size()
    } catch (e) {
      say('error', { code: 'render' })
    }
  }
  // From the page that framed it, only: start over (a token was spent, or refused)
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent || !e.data || e.data.slandr !== TAG) return
    if (e.data.type === 'reset' && id !== null) { try { window.hcaptcha.reset(id) } catch (err) { say('error', { code: 'reset' }) } }
  })
  var s = document.createElement('script')
  s.src = 'https://js.hcaptcha.com/1/api.js?render=explicit&onload=slandrCheckReady&recaptchacompat=off' + (lang ? '&hl=' + encodeURIComponent(lang) : '')
  s.async = true
  s.onerror = function () { say('error', { code: 'unreachable' }) }
  document.head.appendChild(s)
})()
