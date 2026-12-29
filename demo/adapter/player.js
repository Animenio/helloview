(() => {
  'use strict';
  // Original synthetic media, configured by the server, no user URL input.
  const video = document.getElementById('video');
  const info = document.getElementById('clip-data').dataset;
  const videoId = Number(info.videoId);
  const start = Number(info.startAt);
  const parentWindow = window.parent;
  let ready = false;
  const allowedDelta = new Set([-30, -10, 10, 30]);
  function send(event) {
    if (!ready || !Number.isFinite(video.duration) || !Number.isFinite(video.currentTime)) return;
    // This public fixture sends only its synthetic-media playback state. An opaque
    // WebView2 parent has no serializable target origin. Never send secrets here.
    parentWindow.postMessage({ type: 'PLAYER_EVENT', data: {
      event, currentTime: video.currentTime, duration: video.duration, video_id: videoId,
    } }, '*');
  }
  function state(status) {
    parentWindow.postMessage({ type: 'HV_DEMO_STATE', data: { status, video_id: videoId } }, '*');
  }
  video.addEventListener('loadedmetadata', () => {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    ready = true;
    if (Number.isFinite(start) && start > 0) video.currentTime = Math.min(start, Math.max(0, video.duration - 0.1));
    send('timeupdate');
  });
  for (const name of ['play', 'pause', 'seeked', 'ended', 'timeupdate']) {
    video.addEventListener(name, () => send(name));
  }
  video.addEventListener('waiting', () => state('buffering'));
  video.addEventListener('playing', () => state('playing'));
  video.addEventListener('error', () => { ready = false; state('error'); });
  // This is the explicitly defined command API of OUR demo, not VixSrc's API.
  // Commands can only come from the immediate parent, and are limited to the four
  // discrete jumps. No arbitrary commands, URLs, credentials or host objects.
  window.addEventListener('message', event => {
    if (event.source !== parentWindow || !['null', window.location.origin].includes(event.origin)) return;
    const message = event.data;
    if (!ready || !message || message.type !== 'HV_DEMO_COMMAND' || message.video_id !== videoId) return;
    if (message.action === 'pause') { video.pause(); send('pause'); return; }
    if (message.action !== 'seekBy' || !allowedDelta.has(message.delta)) return;
    const target = Math.max(0, Math.min(Math.max(0, video.duration - 0.1), video.currentTime + message.delta));
    // Wait for the video's actual seeked event; a no-op needs no seek.
    if (target !== video.currentTime) video.currentTime = target;
    else send('timeupdate');
  });
})();
