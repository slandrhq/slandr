// The page shown while Slandr's server is down (docker/nginx/updating.html, 0.9.18): how an update is going, from
// /update-status.json (deploy/update.sh: the step, the two versions and how it ended, nothing else), asked again every
// few seconds, longer apart as it goes on; and back to where this page was opened as soon as the server answers.
(function () {
  'use strict'
  var host = location.hostname
  var STEP_WORDS = { backup: 'a backup first', fetch: 'fetching', checkout: 'switching', images: 'getting its images', restart: 'restarting', check: 'checking it answers' }
  // A status older than this isn't about now (an update long finished, or one stopped by hand)
  var RUNNING_FOR = 2 * 3600
  // A failed update is shown for a day; the helper clears it sooner, at the server's next word, and so does a start
  var FAILED_FOR = 86400
  var VERSION = /^\d{1,6}(\.\d{1,6}){2}$/
  var started = Date.now()
  var $ = function (id) { return document.getElementById(id) }

  function show(title, line, percent, note, stuck) {
    $('title').textContent = title
    document.title = title
    $('line').textContent = line
    var bar = $('bar')
    bar.hidden = percent === null
    if (percent !== null) bar.firstElementChild.style.width = Math.max(4, Math.min(100, percent)) + '%'
    $('note').textContent = note
    $('note').hidden = !note
    $('stuck').hidden = !stuck
  }

  function render(s) {
    var now = Date.now() / 1000
    var age = s && typeof s.at === 'number' ? now - s.at : Infinity
    var from = s && VERSION.test(s.from) ? s.from : null
    var to = s && VERSION.test(s.to) ? s.to : null
    var versions = from && to ? 'Slandr ' + from + ' → ' + to : to ? 'Slandr ' + to : 'Slandr'
    var waiting = 'This page checks every few seconds and takes you back when it’s done. Usually about a minute.'
    if (s && s.state === 'running' && age < RUNNING_FOR) {
      var n = Number(s.step) || 0, total = Number(s.steps) || 6
      if (s.name === 'rollback') {
        show(host + ' is going back to ' + (from || 'the version before'), (to ? to + ' wouldn’t start' : 'The new version wouldn’t start') + ', so it goes back by itself.', 90, waiting, false)
      } else {
        var word = STEP_WORDS[s.name] || 'updating'
        show(host + ' is updating', versions + ' · step ' + Math.min(n, total) + ' of ' + total + ': ' + word, n / total * 100, waiting, false)
      }
      return
    }
    if (s && s.state === 'failed' && age < FAILED_FOR) {
      show('The update didn’t finish', host + ' is down while whoever runs it looks into it.', null, '', true)
      return
    }
    show(host + ' is restarting', 'It’s back in a moment.', null, waiting, false)
  }

  // Asked every 3 seconds for the first minute, then every 5, then every 10
  function every() {
    var s = (Date.now() - started) / 1000
    return s < 60 ? 3000 : s < 300 ? 5000 : 10000
  }

  function look() {
    // The server answering again: back to where this page was opened
    fetch('/api/instance', { cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok && /json/.test(r.headers.get('Content-Type') || '') })
      .catch(function () { return false })
      .then(function (back) {
        if (back) { location.reload(); return }
        return fetch('/update-status.json', { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null })
          .catch(function () { return null })
          .then(render)
          .then(function () { setTimeout(look, every()) })
      })
  }
  look()
})()
