'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const VERSION = require('./package.json').version;
const { validId, loadHlsProviders, mergeStreams, DEMO_MOVIE, DEMO_SERIES } = require('./lib/hls-providers');
const { loadDynamicProviders, createDynamicDemoProvider } = require('./lib/dynamic-hls');

const types = ['movie', 'series'];
// Explicit whitelist: only original demo files can be served.
const demoAssets = Object.create(null);
for (const asset of ['movie', 'episode-1', 'episode-2']) {
  demoAssets[asset + '.mp4'] = { filepath: path.join(__dirname, 'demo', asset + '.mp4'), contentType: 'video/mp4' };
  const playlist = 'hls/' + asset + '/index.m3u8';
  demoAssets[playlist] = { filepath: path.join(__dirname, 'demo', playlist), contentType: 'application/vnd.apple.mpegurl' };
  for (let i = 0; i < 5; i++) {
    const segment = 'hls/' + asset + '/segment-' + String(i).padStart(2, '0') + '.ts';
    demoAssets[segment] = { filepath: path.join(__dirname, 'demo', segment), contentType: 'video/mp2t' };
  }
}
const demoVideos = [
  { id: DEMO_SERIES + ':1:1', title: 'Episodio di prova 1', season: 1, episode: 1, released: '2026-01-01T00:00:00.000Z' },
  { id: DEMO_SERIES + ':1:2', title: 'Episodio di prova 2', season: 1, episode: 2, released: '2026-01-02T00:00:00.000Z' },
];

function sourceUrl(raw) {
  if (typeof raw !== 'string') throw new Error('URL mancante');
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('Ogni sorgente deve usare HTTPS, senza credenziali incorporate o frammenti');
  }
  if (!/\.(mp4|m3u8)$/i.test(url.pathname)) {
    throw new Error('Serve un URL diretto MP4 o HLS (.m3u8), non una pagina HTML');
  }
  return url.href;
}

function loadRegistry(entries) {
  if (!Array.isArray(entries)) throw new Error('La configurazione deve essere un array JSON');
  const registry = new Map();
  entries.forEach((entry, index) => {
    try {
      if (!entry || !validId(entry.type, entry.id)) throw new Error('Tipo o ID non valido');
      const stream = {
        name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : 'HelloView Native',
        description: typeof entry.description === 'string' && entry.description.trim() ? entry.description.trim() : 'Riproduzione nel player Stremio',
        url: sourceUrl(entry.url),
      };
      if (entry.type === 'series' && typeof entry.bingeGroup === 'string' && entry.bingeGroup.trim()) {
        stream.behaviorHints = { bingeGroup: 'helloview:' + entry.bingeGroup.trim() };
      }
      const key = entry.type + '|' + entry.id;
      const streams = registry.get(key) || [];
      if (!streams.some(s => s.url === stream.url)) streams.push(stream);
      registry.set(key, streams);
    } catch (error) {
      // Do not leak URL tokens or supplied configuration into logs.
      throw new Error('Configurazione sorgente #' + (index + 1) + ' non valida: ' + (error instanceof TypeError ? 'URL non valido' : error.message));
    }
  });
  return registry;
}

function configFromEnv(env) {
  if (env.AUTHORIZED_STREAMS_JSON && env.AUTHORIZED_STREAMS_FILE) {
    throw new Error('Specificare solo AUTHORIZED_STREAMS_JSON oppure AUTHORIZED_STREAMS_FILE');
  }
  let raw = '[]';
  if (env.AUTHORIZED_STREAMS_JSON) raw = env.AUTHORIZED_STREAMS_JSON;
  if (env.AUTHORIZED_STREAMS_FILE) raw = fs.readFileSync(env.AUTHORIZED_STREAMS_FILE, 'utf8');
  let sources;
  try { sources = JSON.parse(raw); } catch { throw new Error('Configurazione sorgenti: JSON non valido'); }
  if (env.AUTHORIZED_HLS_PROVIDERS_JSON && env.AUTHORIZED_HLS_PROVIDERS_FILE) {
    throw new Error('Specificare solo AUTHORIZED_HLS_PROVIDERS_JSON oppure AUTHORIZED_HLS_PROVIDERS_FILE');
  }
  let providersRaw = env.AUTHORIZED_HLS_PROVIDERS_JSON || '[]';
  if (env.AUTHORIZED_HLS_PROVIDERS_FILE) {
    try { providersRaw = fs.readFileSync(env.AUTHORIZED_HLS_PROVIDERS_FILE, 'utf8'); }
    catch { throw new Error('File configurazione provider HLS non leggibile'); }
  }
  let providerConfigs;
  try { providerConfigs = JSON.parse(providersRaw); }
  catch { throw new Error('Configurazione provider HLS: JSON non valido'); }
  if (env.AUTHORIZED_DYNAMIC_HLS_JSON && env.AUTHORIZED_DYNAMIC_HLS_FILE) {
    throw new Error('Specificare solo AUTHORIZED_DYNAMIC_HLS_JSON oppure AUTHORIZED_DYNAMIC_HLS_FILE');
  }
  let dynamicRaw = env.AUTHORIZED_DYNAMIC_HLS_JSON || '[]';
  if (env.AUTHORIZED_DYNAMIC_HLS_FILE) {
    try { dynamicRaw = fs.readFileSync(env.AUTHORIZED_DYNAMIC_HLS_FILE, 'utf8'); }
    catch { throw new Error('File configurazione provider dinamici non leggibile'); }
  }
  let dynamicConfigs;
  try { dynamicConfigs = JSON.parse(dynamicRaw); }
  catch { throw new Error('Configurazione provider dinamici: JSON non valido'); }
  const providers = loadHlsProviders(providerConfigs);
  const dynamicProviders = loadDynamicProviders(dynamicConfigs, { env });
  if (dynamicProviders.some(p => providers.some(s => s.id === p.id))) {
    throw new Error('ID duplicato tra provider HLS statici e dinamici');
  }
  return {
    registry: loadRegistry(sources),
    providers,
    dynamicProviders,
    demo: env.ENABLE_DEMO === 'true',
    publicBase: env.PUBLIC_BASE_URL || env.RENDER_EXTERNAL_URL || '',
  };
}

function getManifest(demo) {
  return {
    id: demo ? 'com.eugenio.helloview.native.demo' : 'com.eugenio.vixsrc',
    version: VERSION,
    name: demo ? 'HelloView Native Demo' : 'Eugenio Native Addon',
    description: demo
      ? 'Collaudo nativo MP4 e HLS VOD tramite resolver dinamico, con video sintetici originali.'
      : 'Riproduzione nativa di contenuti autorizzati per film e serie TV.',
    resources: demo ? ['stream', 'catalog', 'meta'] : ['stream'],
    types,
    idPrefixes: demo ? ['helloview-demo:'] : ['tt', 'tmdb:'],
    catalogs: demo ? [
      { type: 'movie', id: 'native_demo_movies', name: 'HelloView Native — Film' },
      { type: 'series', id: 'native_demo_series', name: 'HelloView Native — Serie TV' },
    ] : [],
  };
}

function demoMeta(type) {
  if (type === 'movie') return {
    id: DEMO_MOVIE, type, name: 'Film di prova HelloView', description: 'Video sintetico di 75 secondi, senza audio; test di seek e ripresa.',
  };
  return {
    id: DEMO_SERIES, type, name: 'Serie di prova HelloView', description: 'Due episodi sintetici per collaudare la riproduzione nativa.', videos: demoVideos,
  };
}

async function getStreams(type, id, options) {
  if (options.demo) {
    let asset;
    if (type === 'movie' && id === DEMO_MOVIE) asset = 'movie';
    if (type === 'series' && id === DEMO_SERIES + ':1:1') asset = 'episode-1';
    if (type === 'series' && id === DEMO_SERIES + ':1:2') asset = 'episode-2';
    if (!asset) return { streams: [] };
    const hls = await (options.demoProvider || createDynamicDemoProvider(options.base)).resolve(type, id);
    const mp4 = {
      name: 'HelloView Native Demo — MP4',
      description: 'MP4 originale · 75 s · senza audio',
      url: options.base + '/demo-media/' + asset + '.mp4',
    };
    if (type === 'series') {
      // Preserve the selected transport for the next episode.
      mp4.behaviorHints = { bingeGroup: 'helloview-demo:series:mp4' };
    }
    // The existing original silent synthetic fixture is also available
    // through the same externalUrl contract used by ordinary Stremio addons.
    // The 4.2 client can route this exact validated player page internally.
    const embedded = {
      name: 'HelloView Native Demo — Player incorporato 4.2',
      description: 'Player originale del progetto · solo video sintetico',
      externalUrl: options.base + '/adapter-demo/player?clip=' + asset + '&startAt=0',
    };
    if (type === 'series') embedded.behaviorHints = { bingeGroup: 'helloview-demo:series:embed' };
    return { streams: [...hls, mp4, embedded] };
  }
  if (!validId(type, id)) return { streams: [] };
  const nativeProviders = (options.providers || []).map(provider => provider.resolve(type, id));
  const dynamicResults = await Promise.allSettled((options.dynamicProviders || []).map(async provider => provider.resolve(type, id)));
  const dynamicStreams = dynamicResults.filter(result => result.status === 'fulfilled').map(result => result.value);
  return { streams: mergeStreams(...dynamicStreams, ...nativeProviders, options.registry.get(type + '|' + id) || []) };
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range',
};

function json(res, status, value, head = false) {
  const body = JSON.stringify(value);
  res.writeHead(status, { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(head ? undefined : body);
}

function sendDemoMedia(req, res, { filepath, contentType }) {
  const size = fs.statSync(filepath).size;
  const range = req.headers.range;
  const headers = { ...cors, 'Content-Type': contentType, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600' };
  let start = 0, end = size - 1, status = 200;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const invalid = () => {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size, 'Content-Length': 0 });
      res.end();
    };
    if (!match || (!match[1] && !match[2])) return invalid();
    if (!match[1]) {
      const suffix = Number(match[2]);
      if (!Number.isSafeInteger(suffix) || suffix <= 0) return invalid();
      start = Math.max(0, size - suffix);
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return invalid();
    status = 206;
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(filepath, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function normalizeBase(value, port) {
  if (!value) return 'http://localhost:' + port;
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('PUBLIC_BASE_URL deve usare HTTPS (HTTP ammesso solo in locale)');
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('PUBLIC_BASE_URL deve essere la sola origine');
  return url.origin;
}

// The adapter fixture is separate from the Stremio manifest and stream routes.
// Only the three original demo clips are allowed; never accept an external URL.
const adapterDir = path.join(__dirname, 'demo', 'adapter');
const adapterIds = Object.freeze({ movie: 1001, 'episode-1': 1002, 'episode-2': 1003 });
function adapterResponse(res, url, head) {
  const pathname = url.pathname;
  if (pathname === '/adapter-demo/status' && !url.search) {
    return json(res, 200, { ok: true, adapterVersion: '4.1', media: 'synthetic', seek: [-30, -10, 10, 30], events: 'PLAYER_EVENT' }, head);
  }
  let body, contentType, csp;
  if (pathname === '/adapter-demo/player.js' && !url.search) {
    body = fs.readFileSync(path.join(adapterDir, 'player.js'), 'utf8');
    contentType = 'application/javascript; charset=utf-8';
  } else if (pathname === '/adapter-demo/player') {
    const clip = url.searchParams.get('clip'), raw = url.searchParams.get('startAt');
    if ([...url.searchParams].length !== 2 || !Object.hasOwn(adapterIds, clip) ||
      typeof raw !== 'string' || !/^\d{1,2}(?:\.\d{1,3})?$/.test(raw) || Number(raw) > 75) {
      return json(res, 400, { error: 'invalid_demo_clip' }, head);
    }
    body = fs.readFileSync(path.join(adapterDir, 'player.html'), 'utf8')
      .replace('__CLIP__', clip).replace('__VIDEO_ID__', String(adapterIds[clip])).replace('__START_AT__', String(Number(raw)));
    contentType = 'text/html; charset=utf-8';
    csp = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; media-src 'self'; frame-src 'none'; form-action 'none'; base-uri 'none'; connect-src 'none'";
  } else if (pathname === '/adapter-demo/console' && !url.search) {
    const script = fs.readFileSync(path.join(adapterDir, 'console.js'), 'utf8');
    body = fs.readFileSync(path.join(adapterDir, 'console.html'), 'utf8')
      .replace('__MOVIE_MS__', '0').replace('__EPISODE_ONE_MS__', '0').replace('__EPISODE_TWO_MS__', '0').replace('<!-- PLAYER_SCRIPT -->', () => script);
    contentType = 'text/html; charset=utf-8';
    // The local WebView2 host and the browser console share the exact same CSP
    // and parent script; the public console has no native host or credentials.
  } else {
    return json(res, 404, { error: 'not_found' }, head);
  }
  const headers = { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()' };
  if (csp) headers['Content-Security-Policy'] = csp;
  res.writeHead(200, headers);
  res.end(head ? undefined : body);
}

function createServer({ registry = new Map(), providers = [], dynamicProviders = [], demo = false, publicBase = '' } = {}) {
  const manifest = getManifest(demo);
  const configuredOrigin = publicBase ? normalizeBase(publicBase) : '';
  if (demo) {
    for (const asset of Object.values(demoAssets)) {
      if (!fs.existsSync(asset.filepath)) throw new Error('File demo mancante');
    }
  }
  let demoProvider;
  const server = http.createServer(async (req, res) => {
    const head = req.method === 'HEAD';
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      return json(res, 405, { error: 'method_not_allowed' }, head);
    }
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;
      if (pathname.startsWith('/adapter-demo/')) {
        return demo ? adapterResponse(res, url, head) : json(res, 404, { error: 'not_found' }, head);
      }
      if (pathname === '/healthz') return json(res, 200, { ok: true, version: VERSION, mode: demo ? 'demo' : 'production' }, head);
      if (pathname === '/manifest.json') return json(res, 200, manifest, head);
      if (demo && pathname.startsWith('/demo-media/')) {
        const name = pathname.slice('/demo-media/'.length);
        if (!Object.hasOwn(demoAssets, name)) return json(res, 404, { error: 'not_found' }, head);
        return sendDemoMedia(req, res, demoAssets[name]);
      }
      const match = /^\/(stream|catalog|meta)\/(movie|series)\/([^/]+)\.json$/.exec(pathname);
      if (!match) return json(res, 404, { error: 'not_found' }, head);
      const [, resource, type, encodedId] = match;
      let id;
      try { id = decodeURIComponent(encodedId); } catch { return json(res, 400, { error: 'invalid_id' }, head); }

      if (resource === 'stream') {
        const base = configuredOrigin || normalizeBase('', server.address().port);
        if (demo && !demoProvider) demoProvider = createDynamicDemoProvider(base);
        const result = await getStreams(type, id, { registry, providers, dynamicProviders, demo, demoProvider, base });
        return json(res, 200, result, head);
      }
      if (!demo) return json(res, 404, { error: 'not_found' }, head);
      if (resource === 'catalog') {
        const expected = type === 'movie' ? 'native_demo_movies' : 'native_demo_series';
        const meta = demoMeta(type);
        delete meta.videos;
        return json(res, 200, { metas: id === expected ? [meta] : [] }, head);
      }
      if (resource === 'meta') {
        const meta = demoMeta(type);
        return json(res, 200, { meta: id === meta.id ? meta : null }, head);
      }
      return json(res, 404, { error: 'not_found' }, head);
    } catch {
      if (!res.headersSent) return json(res, 500, { error: 'internal_error' }, head);
      res.destroy();
    }
  });
  return server;
}

if (require.main === module) {
  try {
    const config = configFromEnv(process.env);
    const port = Number(process.env.PORT || 7000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT non valida');
    const server = createServer(config);
    server.listen(port, '0.0.0.0', () => console.log('[startup] HelloView ' + VERSION + ' listening on port ' + port + ' (' + (config.demo ? 'demo' : 'production') + ', ' + config.registry.size + ' registered media IDs, ' + (config.providers.length + config.dynamicProviders.length) + ' configured HLS providers)'));
  } catch (error) {
    console.error('[startup] ' + error.message);
    process.exitCode = 1;
  }
}
module.exports = { createServer, getManifest, validId, loadRegistry, configFromEnv, getStreams, loadHlsProviders, loadDynamicProviders };
