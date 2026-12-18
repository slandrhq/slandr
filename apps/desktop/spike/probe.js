// One look at the call from inside the page: the voice store's view and
// LiveKit's (both are on window in development), with RTP stats for every
// track sent and received. Shared by the app-side driver and the peer.
export const PROBE = `(async () => {
  const st = window.slandrVoice && window.slandrVoice.getState()
  const room = window.slandrRoom
  const out = { path: location.pathname, voice: st ? { status: st.connection && st.connection.status, hasMic: st.connection && st.connection.hasMic, micLost: st.connection && st.connection.micLost, weak: st.connection && st.connection.weak, muted: st.muted, problem: st.problem, mediaProblem: st.mediaProblem, audioBlocked: st.audioBlocked } : null }
  if (!room) return out
  out.room = { state: room.state, participants: [...room.remoteParticipants.values()].map((p) => p.identity), localTracks: [], remoteTracks: [] }
  for (const pub of room.localParticipant.trackPublications.values()) {
    const t = pub.track
    const info = { source: pub.source, kind: pub.kind, muted: pub.isMuted, label: t && t.mediaStreamTrack && t.mediaStreamTrack.label, ready: t && t.mediaStreamTrack && t.mediaStreamTrack.readyState }
    try { if (t && t.sender) for (const r of (await t.sender.getStats()).values()) if (r.type === 'outbound-rtp') { info.bytesSent = r.bytesSent; info.packetsSent = r.packetsSent } } catch (e) { info.statsError = String(e) }
    out.room.localTracks.push(info)
  }
  for (const p of room.remoteParticipants.values()) for (const pub of p.trackPublications.values()) {
    const t = pub.track
    const info = { from: p.identity, source: pub.source, kind: pub.kind, subscribed: pub.isSubscribed, muted: pub.isMuted }
    try { if (t && t.receiver) for (const r of (await t.receiver.getStats()).values()) if (r.type === 'inbound-rtp') { info.bytesReceived = r.bytesReceived; info.packetsReceived = r.packetsReceived; info.packetsLost = r.packetsLost; info.jitter = r.jitter; info.audioLevel = r.audioLevel; info.concealedSamples = r.concealedSamples; info.totalSamplesReceived = r.totalSamplesReceived } } catch (e) { info.statsError = String(e) }
    out.room.remoteTracks.push(info)
  }
  return out
})()`
