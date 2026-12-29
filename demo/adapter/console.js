(() => {
  'use strict';
  // The documented PLAYER_EVENT contract is read-only. Our synthetic fixture
  // additionally advertises an explicitly implemented and limited seek protocol.
  const origin = 'https://helloview-native-demo.onrender.com';
  const sources = Object.freeze({ movie: 1001, 'episode-1': 1002, 'episode-2': 1003 });
  const ids = Object.freeze({ movie: 'movie:helloview-demo', 'episode-1': 'series:helloview-demo:1:1', 'episode-2': 'series:helloview-demo:1:2' });
  const display = document.getElementById('viewport');
  const select = document.getElementById('clip');
  const status = document.getElementById('status');
  const position = document.getElementById('position');
  const bar = document.getElementById('progress');
  const buttons = [-30, -10, 10, 30].map(delta => ({ delta, node: document.getElementById('jump' + delta) }));
  const progress = new Map();
  const seed = document.getElementById('resume-data').dataset;
  const maxMs = 75000;
  // Only the standalone HTTPS test console uses browser storage. The Windows
  // about:blank host stores its snapshot through the existing Rust persistence.
  const hosted = window.location.origin === origin;
  const storageKey = 'helloview-adapter-demo-4.1';
  let browserSeed = {};
  if (hosted) {
    try { browserSeed = JSON.parse(window.localStorage.getItem(storageKey) || '{}') || {}; } catch { /* disabled storage */ }
  }
  for (const [key, value] of Object.entries({ movie: seed.movie, 'episode-1': seed.episodeOne, 'episode-2': seed.episodeTwo })) {
    const ms = hosted ? browserSeed[ids[key]] ?? Number(value) : Number(value);
    progress.set(key, Number.isSafeInteger(ms) && ms >= 0 && ms <= maxMs ? ms : 0);
  }
  let selected = 'movie';
  let frame = null;
  let ready = false;
  let generation = 0;
  const events = new Set(['play', 'pause', 'seeked', 'ended', 'timeupdate']);
  function clock(ms) {
    const s = Math.floor(ms / 1000);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  function snapshot() { return Object.fromEntries(Object.entries(ids).map(([key, id]) => [id, progress.get(key)])); }
  function persist() { if (hosted) { try { window.localStorage.setItem(storageKey, JSON.stringify(snapshot())); } catch { /* optional browser test storage */ } } }
  function enable(value) { ready = value; for (const {node} of buttons) node.disabled = !value; }
  function draw(ms, duration) {
    position.textContent = clock(ms) + ' / ' + (duration ? clock(duration) : '--:--');
    bar.value = duration ? Math.min(100, ms / duration * 100) : 0;
  }
  function send(action, delta) {
    if (!ready || !frame?.contentWindow) return;
    frame.contentWindow.postMessage({ type: 'HV_DEMO_COMMAND', action, delta, video_id: sources[selected] }, origin);
  }
  function suspend() {
    send('pause');
    generation++;
    if (frame) { frame.remove(); frame = null; }
    enable(false);
    persist();
    return snapshot();
  }
  function load(key) {
    if (!Object.hasOwn(sources, key)) return;
    suspend();
    selected = key;
    const current = ++generation;
    const saved = progress.get(key);
    status.textContent = saved > 0 ? 'Ripresa da ' + clock(saved) + '…' : 'Caricamento…';
    draw(saved, 0);
    // A fresh frame per selection prevents late messages from the prior episode
    // (including navigation/reload of the same video ID) from changing progress.
    const next = document.createElement('iframe');
    next.title = 'Player originale di prova';
    next.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    next.setAttribute('allow', 'fullscreen');
    next.setAttribute('allowfullscreen', '');
    next.setAttribute('referrerpolicy', 'no-referrer');
    next.src = origin + '/adapter-demo/player?clip=' + key + '&startAt=' + (saved / 1000).toFixed(3);
    frame = next;
    display.appendChild(next);
    window.setTimeout(() => {
      if (current === generation && !ready) status.textContent = 'Nessun segnale dal player. Ricarica il contenuto.';
    }, 15000);
  }
  window.addEventListener('message', event => {
    // Exact origin AND actual sender window, not merely a matching video ID.
    if (event.origin !== origin || !frame || event.source !== frame.contentWindow) return;
    const message = event.data;
    if (!message || typeof message !== 'object' || !message.data || typeof message.data !== 'object') return;
    const data = message.data;
    if (data.video_id !== sources[selected]) return;
    if (message.type === 'HV_DEMO_STATE') {
      if (data.status === 'error') { enable(false); status.textContent = 'Video non disponibile.'; }
      if (data.status === 'buffering') status.textContent = 'Buffering…';
      if (data.status === 'playing') status.textContent = 'Riproduzione';
      return;
    }
    if (message.type !== 'PLAYER_EVENT' || !events.has(data.event)) return;
    // Only the explicit three-clip VOD inventory: reject malformed, cross-episode
    // and out-of-bounds telemetry. Never interpret a message as executable code.
    if (!Number.isFinite(data.currentTime) || !Number.isFinite(data.duration) || data.duration <= 0 || data.duration > 75 || data.currentTime < 0 || data.currentTime > data.duration) return;
    const ms = Math.round(data.currentTime * 1000), duration = Math.round(data.duration * 1000);
    const wasReady = ready;
    enable(true);
    progress.set(selected, data.event === 'ended' ? 0 : ms);
    draw(ms, duration);
    if (data.event === 'play') status.textContent = 'Riproduzione';
    else if (data.event === 'pause') status.textContent = 'In pausa';
    else if (data.event === 'ended') status.textContent = 'Completato';
    else if (data.event === 'seeked') status.textContent = 'Posizione aggiornata';
    else if (!wasReady) status.textContent = ms ? 'Riprendi da ' + clock(ms) : 'Premi Riproduci';
    persist();
  });
  for (const {delta, node} of buttons) node.addEventListener('click', () => send('seekBy', delta));
  select.addEventListener('change', () => load(select.value));
  document.getElementById('reload').addEventListener('click', () => load(selected));
  // The WebView2 host reads only bounded synthetic playback positions.
  Object.defineProperties(window, {
    helloViewProgressSnapshot: { value: snapshot, writable: false, configurable: false },
    helloViewSuspend: { value: suspend, writable: false, configurable: false },
    helloViewResume: { value: () => { if (!frame) load(selected); }, writable: false, configurable: false },
  });
  load(selected);
})();
