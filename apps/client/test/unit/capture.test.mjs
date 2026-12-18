// 0.10.2 (0102-capture S1, lib/capture.ts): a capture device shared as a screen share. Its name for the others, the
// sound paired with it (never the system's choice or the call's microphone), which device looks like a capture card,
// what's asked of the browser, and how Share offers the choice.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { callMicOf, captureConstraints, captureName, captureOrder, captureSound, coreOf, fitWithin, isCallMic, likelyCapture, looksLikeCapture, offeredDevices, pairSound, refusedSound, retakeAtStep, shareRoute, soundSources } from '../../src/lib/capture.ts'

test('the name is the label without Chromium\'s USB id, at most 200 characters', () => {
  assert.equal(captureName('Cam Link 4K (0fd9:0066)'), 'Cam Link 4K')
  assert.equal(captureName('Game Capture HD60 S+ (0fd9:006f)'), 'Game Capture HD60 S+')
  assert.equal(captureName('  Live Gamer   Portable 2 Plus  '), 'Live Gamer Portable 2 Plus')
  assert.equal(captureName('Elgato 4K60 Pro'), 'Elgato 4K60 Pro')
  assert.equal(captureName(''), '')
  assert.equal(captureName('x'.repeat(500)).length, 200)
})

// The owner's card, as an init script stands it in (the suites), and as Windows and Linux name it
const hd60 = { deviceId: 'v-hd60', label: 'Game Capture HD60 S+ (0fd9:006f)', groupId: 'g-hd60' }
const webcam = { deviceId: 'v-cam', label: 'Integrated Camera (04f2:b6dd)', groupId: 'g-cam' }
const sys = [
  { deviceId: 'default', label: 'Default - Microphone (Realtek(R) Audio)', groupId: 'g-realtek' },
  { deviceId: 'communications', label: 'Communications - Microphone (Realtek(R) Audio)', groupId: 'g-realtek' },
  { deviceId: 'a-realtek', label: 'Microphone (Realtek(R) Audio)', groupId: 'g-realtek' },
]

test('the same groupId pairs first', () => {
  const audio = [...sys, { deviceId: 'a-hd60', label: 'Something else entirely', groupId: 'g-hd60' }]
  assert.equal(pairSound(hd60, audio, 'a-realtek'), 'a-hd60')
})

test('a label pairs on Windows (Digital Audio Interface, numbered duplicates) and Linux (Analog Stereo, IEC958)', () => {
  const win = [...sys, { deviceId: 'a1', label: 'Digital Audio Interface (Game Capture HD60 S+)', groupId: 'x1' }]
  assert.equal(pairSound({ ...hd60, groupId: 'other' }, win, ''), 'a1')
  const winTwo = [...sys, { deviceId: 'a2', label: 'Digital Audio Interface (2- Cam Link 4K)', groupId: 'x2' }]
  assert.equal(pairSound({ deviceId: 'v', label: 'Cam Link 4K (0fd9:0066)', groupId: '' }, winTwo, ''), 'a2')
  const linux = [{ deviceId: 'default', label: 'Default', groupId: 'd' }, { deviceId: 'a3', label: 'Game Capture HD60 S+ Analog Stereo', groupId: 'x3' }]
  assert.equal(pairSound({ deviceId: 'v', label: 'Game Capture HD60 S+: Game Capt (0fd9:006f)', groupId: 'vv' }, linux, ''), 'a3')
  const linuxCamLink = [{ deviceId: 'a4', label: 'Cam Link 4K Digital Stereo (IEC958)', groupId: 'x4' }]
  assert.equal(pairSound({ deviceId: 'v', label: 'Cam Link 4K: Cam Link 4K (0fd9:0066)', groupId: '' }, linuxCamLink, ''), 'a4')
})

test('AVerMedia\'s Video Capture / Audio Capture and Line (…) labels pair', () => {
  assert.equal(pairSound({ deviceId: 'v', label: 'AVerMedia GC513 Video Capture', groupId: '' }, [...sys, { deviceId: 'a', label: 'AVerMedia GC513 Audio Capture', groupId: 'y' }], ''), 'a')
  assert.equal(pairSound({ deviceId: 'v', label: 'Live Gamer Portable 2 Plus', groupId: '' }, [...sys, { deviceId: 'b', label: 'Line (AVerMedia Live Gamer Portable 2 Plus)', groupId: 'y' }], ''), 'b')
})

test('a generic "USB Video" grabber pairs with nothing on its label alone', () => {
  const audio = [...sys, { deviceId: 'u', label: 'USB Audio', groupId: 'z' }, { deviceId: 'u2', label: 'USB Audio Device', groupId: 'z2' }]
  assert.equal(pairSound({ deviceId: 'v', label: 'USB Video', groupId: 'q' }, audio, ''), null)
  assert.equal(coreOf('USB Video'), 'usb')
})

test('never the system\'s choice, never the call\'s microphone (by id, or the device "Default" stands for)', () => {
  // The capture card's sound is the call's microphone: not paired (the others would hear it twice)
  const audio = [{ deviceId: 'default', label: 'Default - Digital Audio Interface (Game Capture HD60 S+)', groupId: 'g-hd60' },
    { deviceId: 'communications', label: 'Communications - Digital Audio Interface (Game Capture HD60 S+)', groupId: 'g-hd60' },
    { deviceId: 'a-hd60', label: 'Digital Audio Interface (Game Capture HD60 S+)', groupId: 'g-hd60' }]
  assert.equal(pairSound(hd60, audio, 'a-hd60'), null)
  assert.equal(pairSound(hd60, audio, ''), null, 'the call follows the system default, which is the card')
  assert.equal(pairSound(hd60, audio, 'default'), null)
  assert.equal(callMicOf(audio, ''), 'a-hd60')
  assert.equal(callMicOf(sys, 'default'), 'a-realtek')
  assert.equal(callMicOf(sys, 'a-x'), 'a-x')
  // The call uses another mic: the card's sound pairs
  assert.equal(pairSound(hd60, [...audio, ...sys.slice(2)], 'a-realtek'), 'a-hd60')
  // Only the system's entries: nothing
  assert.equal(pairSound(hd60, sys.slice(0, 2), 'zzz'), null)
})

test('capture-looking labels: cards yes, webcams no', () => {
  for (const label of ['Game Capture HD60 S+', 'Cam Link 4K', 'AVerMedia GC513 Video Capture', 'Live Gamer Ultra', 'Elgato 4K60 Pro', 'USB3.0 Video', 'HDMI to USB', 'Blackmagic UltraStudio Recorder 3G'])
    assert.ok(looksLikeCapture(label), label)
  for (const label of ['Integrated Camera', 'HD Pro Webcam C920', 'FaceTime HD Camera', 'USB Video', 'fake_device_0'])
    assert.ok(!looksLikeCapture(label), label)
})

test('order: capture-looking first, otherwise as listed', () => {
  const list = [webcam, { deviceId: 'u', label: 'USB Video' }, hd60, { deviceId: 'c', label: 'Cam Link 4K' }]
  assert.deepEqual(captureOrder(list).map((d) => d.deviceId), ['v-hd60', 'c', 'v-cam', 'u'])
})

test('the dialog starts on a capture card that isn\'t the call\'s camera, else the first other one, else the first', () => {
  assert.equal(likelyCapture([webcam, hd60], 'v-cam'), 'v-hd60')
  assert.equal(likelyCapture([webcam, hd60], ''), 'v-hd60')
  assert.equal(likelyCapture([hd60, webcam], 'v-hd60'), 'v-cam', 'the card is the call\'s camera: the other one')
  assert.equal(likelyCapture([webcam, { deviceId: 'u', label: 'USB Video' }], 'v-cam'), 'u')
  assert.equal(likelyCapture([webcam], 'v-cam'), 'v-cam')
  assert.equal(likelyCapture([], ''), null)
  assert.equal(likelyCapture([{ deviceId: '', label: '' }], ''), null, 'unlabelled, unallowed entries have no id')
})

// The owner's hand check, 2026-12-07 (Windows 11, the desktop app and Edge): a MacroSilicon-style HDMI grabber, a
// webcam, OBS's virtual camera and a Scarlett as the call's microphone, labelled as Chromium listed them. The dialog
// started on the card, with its sound "Comes with this device" and the Scarlett refused: Windows gave the card's
// picture and sound one groupId (one USB device). Their labels alone say only "USB3.0", too plain to pair on.
test('the owner\'s real devices: the card is chosen, its sound pairs by groupId, never by "USB3.0" alone', () => {
  const card = { deviceId: 'v-card', label: 'USB3.0 Video (345f:2131)', groupId: 'g-card' }
  const lenovo = { deviceId: 'v-lenovo', label: 'Lenovo FHD Webcam', groupId: 'g-lenovo' }
  const obs = { deviceId: 'v-obs', label: 'OBS Virtual Camera', groupId: 'g-obs' }
  const scarlett = [
    { deviceId: 'default', label: 'Default - Microphone (Scarlett 2i2 USB) (1235:8016)', groupId: 'g-scarlett' },
    { deviceId: 'communications', label: 'Communications - Microphone (Scarlett 2i2 USB) (1235:8016)', groupId: 'g-scarlett' },
    { deviceId: 'a-scarlett', label: 'Microphone (Scarlett 2i2 USB) (1235:8016)', groupId: 'g-scarlett' },
  ]
  const cardSound = { deviceId: 'a-card', label: 'Digital Audio Interface (USB3.0 Audio)', groupId: 'g-card' }
  assert.equal(captureName(card.label), 'USB3.0 Video')
  assert.ok(looksLikeCapture(card.label))
  assert.ok(!looksLikeCapture(lenovo.label) && !looksLikeCapture(obs.label))
  assert.deepEqual(captureOrder([lenovo, obs, card]).map((d) => d.deviceId), ['v-card', 'v-lenovo', 'v-obs'])
  assert.equal(likelyCapture([card, lenovo, obs], 'v-lenovo'), 'v-card')
  assert.equal(likelyCapture([lenovo, obs, card], ''), 'v-card')
  for (const mic of ['a-scarlett', 'default', '']) assert.equal(pairSound(card, [...scarlett, cardSound], mic), 'a-card', mic)
  // Without the shared groupId (another engine, or Windows listing them apart): No sound, not a guess
  assert.equal(coreOf(card.label), 'usb3.0')
  assert.equal(pairSound(card, [...scarlett, { ...cardSound, groupId: 'g-other' }], 'a-scarlett'), null)
  // The Scarlett is never the card's sound, whatever the call uses
  assert.equal(pairSound(card, scarlett, ''), null)
})

test('constraints: the picture at the screen step (by its height, no less than 720: the width is the device\'s shape), the sound unprocessed and stereo where offered', () => {
  const step = { width: 1920, height: 1080, fps: 30 }
  assert.deepEqual(captureConstraints(step, 'v1', 'a1'), {
    video: { deviceId: { exact: 'v1' }, height: { ideal: 1080 }, frameRate: { ideal: 30 }, resizeMode: 'crop-and-scale' },
    audio: { deviceId: { exact: 'a1' }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 } },
  })
  assert.equal(captureConstraints({ width: 640, height: 360, fps: 15 }, 'v1', null).audio, false)
  assert.deepEqual(captureConstraints({ width: 640, height: 360, fps: 15 }, 'v1', null).video, { deviceId: { exact: 'v1' }, height: { ideal: 720 }, frameRate: { ideal: 15 }, resizeMode: 'crop-and-scale' }, 'opened at 720 at the 360p step (scaled after), not at an SD mode\'s 480')
  assert.equal(captureConstraints({ width: 1280, height: 720, fps: 30 }, 'v1', null).video.height.ideal, 720)
})

test('Share\'s route: the app\'s own picker lists devices; elsewhere a menu while any camera is listed; else one click', () => {
  assert.equal(shareRoute({ hasDevicesBridge: true, videoInputs: 0 }), 'picker-with-devices')
  assert.equal(shareRoute({ hasDevicesBridge: true, videoInputs: 3 }), 'picker-with-devices')
  assert.equal(shareRoute({ hasDevicesBridge: false, videoInputs: 1 }), 'menu')
  assert.equal(shareRoute({ hasDevicesBridge: false, videoInputs: 0 }), 'picker')
})

test('fitWithin: past the step, scaled to it at the device\'s own shape; within it, nothing', () => {
  const s360 = { width: 640, height: 360, fps: 15 }, s720 = { width: 1280, height: 720, fps: 30 }, s1080 = { width: 1920, height: 1080, fps: 30 }
  assert.deepEqual(fitWithin(1920, 1080, s360), { width: 640, height: 360 })
  assert.deepEqual(fitWithin(1440, 1080, s720), { width: 960, height: 720 }, 'a 4:3 card stays 4:3')
  assert.deepEqual(fitWithin(3840, 2160, s1080), { width: 1920, height: 1080 })
  assert.deepEqual(fitWithin(1080, 1920, s720), { width: 720, height: 1280 }, 'turned as it is')
  assert.equal(fitWithin(1280, 720, s720), null)
  assert.equal(fitWithin(640, 480, s720), null)
  assert.equal(fitWithin(0, 0, s720), null, 'not known yet')
  assert.deepEqual(fitWithin(1707, 720, s360), { width: 640, height: 270 }, 'to the nearest pixel (2560×1080 opened at 1707×720)')
  assert.deepEqual(fitWithin(1707, 720, s720), { width: 1280, height: 540 })
  assert.deepEqual(fitWithin(405, 720, s360), { width: 360, height: 640 }, 'turned, within the step')
  assert.deepEqual(fitWithin(1919, 1080, s720), { width: 1279, height: 720 }, 'never past the step')
})

// 0102-capture fix round 4: an engine that answers the scale and keeps the size (Firefox's fake camera) gets the device
// opened again at the step, as the camera is
test('retakeAtStep: past the step, stopped and opened again by its deviceId for no more than the step; within it, left alone', async () => {
  const s360 = { width: 640, height: 360, fps: 15 }
  const track = (width, height) => { const t = { stopped: false, getSettings: () => ({ width, height, deviceId: 'v-hd60' }), stop() { t.stopped = true } }; return t }
  const asked = []
  const open = async (c) => { asked.push(c); return { getVideoTracks: () => [track(640, 360)] } }
  const big = track(640, 720)
  const next = await retakeAtStep(big, s360, open)
  assert.equal(big.stopped, true, 'the old track stopped first')
  assert.deepEqual(asked, [{ video: { deviceId: { exact: 'v-hd60' }, height: { ideal: 360, max: 360 }, width: { max: 640 }, frameRate: { ideal: 15 }, resizeMode: 'crop-and-scale' } }])
  assert.deepEqual([next.getSettings().width, next.getSettings().height], [640, 360])
  const fits = track(640, 360)
  assert.equal(await retakeAtStep(fits, s360, open), fits, 'within the step: the same track, nothing opened')
  assert.equal(fits.stopped, false)
  assert.equal(asked.length, 1)
  const refused = track(1280, 720)
  await assert.rejects(retakeAtStep(refused, s360, async () => { throw new DOMException('too small', 'OverconstrainedError') }), { name: 'OverconstrainedError' })
  assert.equal(refused.stopped, true)
})

// 0102-capture S2: what Share offers the desktop app's picker for its Devices row
test('offered to the app\'s picker: named cameras only, capture-looking first, the call\'s camera marked, nothing else', () => {
  const listed = [
    { kind: 'audioinput', deviceId: 'mic', label: 'Blue Yeti', groupId: 'y' },
    { kind: 'videoinput', deviceId: 'cam', label: 'HD Pro Webcam C920 (046d:082d)', groupId: 'c' },
    { kind: 'videoinput', deviceId: 'card', label: 'Cam Link 4K (0fd9:0066)', groupId: 'k' },
    { kind: 'videoinput', deviceId: 'unnamed', label: '', groupId: 'u' },
    { kind: 'videoinput', deviceId: '', label: 'No id', groupId: '' },
    { kind: 'videoinput', deviceId: 'default', label: 'Default', groupId: '' },
    { kind: 'videoinput', deviceId: 'blank', label: '   ', groupId: '' },
  ]
  assert.deepEqual(offeredDevices(listed, 'cam'), [
    { deviceId: 'card', label: 'Cam Link 4K (0fd9:0066)', groupId: 'k' },
    { deviceId: 'cam', label: 'HD Pro Webcam C920 (046d:082d)', groupId: 'c', camera: true },
  ])
  assert.deepEqual(offeredDevices(listed, '').map((d) => d.camera), [undefined, undefined])
  // Before the camera is allowed nothing is named: nothing offered
  assert.deepEqual(offeredDevices([{ kind: 'videoinput', deviceId: '', label: '', groupId: '' }], ''), [])
  assert.deepEqual(offeredDevices([], ''), [])
})

// S4: "Sound from" on your own share. What it lists, and which input a share may not take its sound from.
const inputs = [
  { deviceId: 'default', label: 'Default - Microphone (USB Headset) (0b0e:245d)', groupId: 'g-head' },
  { deviceId: 'communications', label: 'Communications - Microphone (USB Headset) (0b0e:245d)', groupId: 'g-head' },
  { deviceId: 'a-head', label: 'Microphone (USB Headset) (0b0e:245d)', groupId: 'g-head' },
  { deviceId: 'a-cable', label: 'CABLE Output (VB-Audio Virtual Cable)', groupId: 'g-cable' },
  { deviceId: 'a-hd60', label: 'Digital Audio Interface (Game Capture HD60 S+) (0fd9:006f)', groupId: 'g-hd60' },
  { deviceId: 'a-blank', label: '   ', groupId: '' },
  { deviceId: 'a-cable', label: 'CABLE Output (VB-Audio Virtual Cable)', groupId: 'g-cable' },
]

test('Sound from lists the screen\'s own sound when there is one, every named input once, then No sound', () => {
  const list = soundSources({ screenSound: true, audioInputs: inputs, callMicId: 'a-cable' })
  assert.deepEqual(list.map((s) => s.from), ['', 'a-head', 'a-cable', 'a-hd60', 'none'])
  assert.deepEqual(list.map((s) => s.label), ['', 'Microphone (USB Headset)', 'CABLE Output (VB-Audio Virtual Cable)', 'Digital Audio Interface (Game Capture HD60 S+)', ''])
  // A capture device's share (or a screen shared without its sound) has no screen's sound to go back to
  assert.deepEqual(soundSources({ screenSound: false, audioInputs: inputs, callMicId: 'a-cable' }).map((s) => s.from), ['a-head', 'a-cable', 'a-hd60', 'none'])
  // Nothing named yet (no input allowed): the screen's sound and No sound only
  assert.deepEqual(soundSources({ screenSound: true, audioInputs: [{ deviceId: '', label: '' }], callMicId: '' }).map((s) => s.from), ['', 'none'])
})

test('Sound from marks the call\'s microphone, also when the call follows the system\'s default', () => {
  const marked = (callMicId) => soundSources({ screenSound: false, audioInputs: inputs, callMicId }).filter((s) => s.callMic).map((s) => s.from)
  assert.deepEqual(marked('a-cable'), ['a-cable'])
  assert.deepEqual(marked('default'), ['a-head'])
  assert.deepEqual(marked(''), ['a-head'])
  // A microphone that isn't listed any more: nothing marked
  assert.deepEqual(marked('a-gone'), [])
})

test('a share may not take its sound from the call\'s microphone or the system\'s pseudo-devices', () => {
  assert.equal(refusedSound('a-head', inputs, 'default'), true)
  assert.equal(refusedSound('a-head', inputs, 'a-head'), true)
  assert.equal(refusedSound('default', inputs, 'a-cable'), true)
  assert.equal(refusedSound('communications', inputs, 'a-cable'), true)
  assert.equal(refusedSound('', inputs, 'a-cable'), true)
  assert.equal(refusedSound('none', inputs, 'a-cable'), true)
  assert.equal(refusedSound('a-cable', inputs, 'default'), false)
  assert.equal(refusedSound('a-hd60', inputs, 'a-head'), false)
})

test('the capture dialog and the store refuse the call\'s microphone as a capture\'s sound, a real input only (fix round 1, A-B1)', () => {
  // The call's mic by its own id, and the device the system's choice stands for when the call follows it
  assert.equal(isCallMic('a-head', inputs, 'a-head'), true)
  assert.equal(isCallMic('a-head', inputs, 'default'), true)
  assert.equal(isCallMic('a-head', inputs, ''), true)
  assert.equal(isCallMic('a-cable', inputs, 'default'), false)
  // No sound and the system's choice aren't inputs here: never "the call's microphone"
  for (const id of ['none', 'default', 'communications', '', null, undefined]) assert.equal(isCallMic(id, inputs, 'a-head'), false, String(id))
})

test('a share\'s sound from an input is asked for as it is: no processing, stereo and 48 kHz where offered', () => {
  assert.deepEqual(captureSound('a-cable'), { deviceId: { exact: 'a-cable' }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 } })
  assert.deepEqual(captureConstraints({ width: 1280, height: 720, fps: 30 }, 'v', 'a-cable').audio, captureSound('a-cable'))
})
