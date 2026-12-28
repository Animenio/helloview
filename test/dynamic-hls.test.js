'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, loadRegistry, loadHlsProviders, configFromEnv } = require('../server');
const { loadDynamicProviders, createDynamicDemoProvider } = require('../lib/dynamic-hls');

const movie = { type: 'movie', id: 'tt90000001' };
const ep1 = { type: 'series', id: 'tmdb:900002:1:1' };
const ep2 = { type: 'series', id: 'tmdb:900002:1:2' };
const origin = 'https://media.example.org';
const endpoint = 'https://api.example.org/playback/resolve';
const config = {
  id: 'studio-dynamic', name: 'Studio Dynamic', endpoint, origins: [origin],
  mediaIds: [movie, ep1, ep2], maxTtlSeconds: 30,
};

function jsonBody(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}
function requestId(url) {
  const request = new URL(url);
  return { type: request.searchParams.get('type'), id: request.searchParams.get('id') };
}
function goodBody(request, generation = 'v1', ttlSeconds = 120) {
  return { ...request, ttlSeconds, streams: [{
    url: origin + '/' + generation + '/' + request.id + '/master.m3u8',
    rendition: '1080p',
  }] };
}

async function withServer(options, fn) {
  const server = createServer(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await fn('http://127.0.0.1:' + server.address().port); }
  finally { await new Promise(resolve => server.close(resolve)); }
}
async function requestStreams(base, entry) {
  const res = await fetch(base + '/stream/' + entry.type + '/' + encodeURIComponent(entry.id) + '.json');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  return (await res.json()).streams;
}

test('dynamic API resolves only authorized IMDb/TMDB IDs through the native stream endpoint', async () => {
  const requests = [];
  const dynamicProviders = loadDynamicProviders([config], {
    fetchImpl: async (url, opts) => {
      requests.push({ url, opts });
      return jsonBody(goodBody(requestId(url)));
    },
  });
  await withServer({ dynamicProviders }, async base => {
    const [film] = await requestStreams(base, movie);
    const [one] = await requestStreams(base, ep1);
    const [two] = await requestStreams(base, ep2);
    assert.ok(film.url.includes(movie.id));
    assert.ok(one.url.includes(ep1.id));
    assert.ok(two.url.includes(ep2.id));
    assert.notEqual(one.url, two.url);
    assert.equal(one.behaviorHints.bingeGroup, two.behaviorHints.bingeGroup);
    assert.ok([film, one, two].every(s => !Object.hasOwn(s, 'externalUrl')));
    assert.deepEqual(await requestStreams(base, { type: 'movie', id: 'tt99999999' }), []);
    assert.deepEqual(await requestStreams(base, { type: 'movie', id: ep1.id }), []);
  });
  assert.equal(requests.length, 3);
  assert.ok(requests.every(({ url, opts }) => new URL(url).origin + new URL(url).pathname === endpoint &&
    opts.method === 'GET' && opts.redirect === 'error'));
});

test('cache TTL is capped, reused, refreshed on expiration, and returned copies are isolated', async () => {
  let clock = 0, calls = 0;
  const [p] = loadDynamicProviders([config], {
    now: () => clock,
    fetchImpl: async url => jsonBody(goodBody(requestId(url), 'v' + (++calls), 120)),
  });
  const a = await p.resolve(ep1.type, ep1.id);
  a[0].behaviorHints.bingeGroup = 'mutated';
  clock = 29_999;
  const b = await p.resolve(ep1.type, ep1.id);
  assert.ok(b[0].url.includes('/v1/'));
  assert.notEqual(b[0].behaviorHints.bingeGroup, 'mutated');
  assert.equal(calls, 1);
  clock = 30_000;
  const c = await p.resolve(ep1.type, ep1.id);
  assert.ok(c[0].url.includes('/v2/'));
  assert.equal(c[0].behaviorHints.bingeGroup, b[0].behaviorHints.bingeGroup);
  assert.equal(calls, 2);
});

test('simultaneous requests for the same ID share one upstream request', async () => {
  let calls = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const [p] = loadDynamicProviders([config], {
    fetchImpl: async url => { calls++; await gate; return jsonBody(goodBody(requestId(url))); },
  });
  const pending = Array.from({ length: 20 }, () => p.resolve(movie.type, movie.id));
  await Promise.resolve();
  assert.equal(calls, 1);
  release();
  const answers = await Promise.all(pending);
  assert.ok(answers.every(a => a.length === 1 && a[0].url === answers[0][0].url));
});

test('concurrency per provider is bounded for distinct IDs', async () => {
  let calls = 0, release;
  const mediaIds = Array.from({ length: 10 }, (_, n) => ({ type: 'movie', id: 'tt900000' + (10 + n) }));
  const gate = new Promise(resolve => { release = resolve; });
  const [p] = loadDynamicProviders([{ ...config, mediaIds }], {
    fetchImpl: async url => { calls++; await gate; return jsonBody(goodBody(requestId(url))); },
  });
  const pending = mediaIds.map(({ type, id }) => p.resolve(type, id));
  await Promise.resolve();
  assert.equal(calls, 8);
  release();
  const answers = await Promise.all(pending);
  assert.equal(answers.filter(x => x.length).length, 8);
});

test('timeout aborts lookup, keeps previous MP4 fallback and negative-caches the failure briefly', async () => {
  let calls = 0, clock = 0, signal;
  const dynamicProviders = loadDynamicProviders([{ ...config, timeoutMs: 100 }], {
    now: () => clock,
    fetchImpl: async (_url, opts) => {
      calls++; signal = opts.signal;
      return new Promise(() => {}); // Deliberately ignore abort, to exercise hard deadline.
    },
  });
  const fallback = origin + '/legacy/movie.mp4';
  await withServer({ dynamicProviders, registry: loadRegistry([{ ...movie, url: fallback }]) }, async base => {
    const first = await requestStreams(base, movie);
    assert.deepEqual(first.map(s => s.url), [fallback]);
    assert.ok(signal.aborted);
    assert.equal(calls, 1);
    await requestStreams(base, movie);
    assert.equal(calls, 1);
    clock = 2000;
    await requestStreams(base, movie);
    assert.equal(calls, 2);
  });
});

test('expired cached source is never used when refresh fails', async () => {
  let clock = 0, down = false;
  const [p] = loadDynamicProviders([config], {
    now: () => clock,
    fetchImpl: async url => down ? jsonBody({}, 503) : jsonBody(goodBody(requestId(url), 'v1', 1)),
  });
  assert.equal((await p.resolve(movie.type, movie.id)).length, 1);
  down = true;
  clock = 1000;
  assert.deepEqual(await p.resolve(movie.type, movie.id), []);
});

test('invalid API responses fail closed: wrong ID, schema, MIME, size, URL origin and credentials', async () => {
  const bad = [
    () => jsonBody(goodBody(ep2)),
    () => jsonBody({ ...goodBody(movie), ttlSeconds: -1 }),
    () => jsonBody({ ...goodBody(movie), extra: 'unexpected' }),
    () => new Response('<html>not an API</html>', { headers: { 'content-type': 'text/html' } }),
    () => new Response('x'.repeat(128 * 1024 + 1), { headers: { 'content-type': 'application/json' } }),
    () => jsonBody({ ...goodBody(movie), streams: [{ url: 'https://unapproved.example/film.m3u8' }] }),
    () => jsonBody({ ...goodBody(movie), streams: [{ url: origin + '/film.m3u8?secret=value' }] }),
    () => jsonBody({ ...goodBody(movie), streams: [{ url: origin + '/film.m3u8', headers: { Referer: 'example' } }] }),
    () => jsonBody({ ...goodBody(movie), streams: [{ url: origin + '/watch.html' }] }),
    () => jsonBody({ ...goodBody(movie), streams: [{ url: origin + '/movie.m3u8', id: 'tt90000099' }] }),
    () => jsonBody({ ...goodBody(movie), streams: Array.from({length: 17}, (_, i) => ({url: origin + '/stream' + i + '.m3u8'})) }),
  ];
  for (const fetchImpl of bad) {
    const [p] = loadDynamicProviders([config], { fetchImpl });
    assert.deepEqual(await p.resolve(movie.type, movie.id), []);
  }
});

test('API credentials are sent only to fixed HTTPS API endpoint and never appear in streams', async () => {
  const token = 'example-test-only-token';
  let request;
  const [p] = loadDynamicProviders([{ ...config, tokenEnv: 'DEMO_API_TOKEN' }], {
    env: { DEMO_API_TOKEN: token },
    fetchImpl: async (url, opts) => { request = { url, opts }; return jsonBody(goodBody(requestId(url))); },
  });
  const streams = await p.resolve(movie.type, movie.id);
  assert.equal(request.opts.headers.Authorization, 'Bearer ' + token);
  assert.equal(request.opts.redirect, 'error');
  assert.equal(new URL(request.url).pathname, '/playback/resolve');
  assert.ok(!request.url.includes(token));
  assert.ok(!JSON.stringify(streams).includes(token));
  assert.throws(() => loadDynamicProviders([{ ...config, tokenEnv: 'MISSING_TOKEN' }], { env: {} }));
});

test('startup rejects arbitrary endpoint destinations, invalid allowlists and config collisions', () => {
  for (const endpoint of [
    'http://api.example.org/resolve', 'https://127.0.0.1/resolve',
    'https://[::1]/resolve', 'https://localhost/resolve', 'https://service.internal/resolve',
    'https://api.example.org/resolve?token=value', 'https://user:pass@api.example.org/resolve',
    'https://api.example.org:8443/resolve',
  ]) assert.throws(() => loadDynamicProviders([{ ...config, endpoint }]));
  assert.throws(() => loadDynamicProviders([{ ...config, mediaIds: [] }]));
  assert.throws(() => loadDynamicProviders([{ ...config, mediaIds: [movie, movie] }]));
  assert.throws(() => loadDynamicProviders([{ ...config, mediaIds: [{ type: 'movie', id: ep1.id }] }]));
  assert.throws(() => loadDynamicProviders([config, config]));
  assert.throws(() => configFromEnv({
    AUTHORIZED_DYNAMIC_HLS_JSON: JSON.stringify([config]),
    AUTHORIZED_HLS_PROVIDERS_JSON: JSON.stringify([{ id: config.id, origins: [origin], streams: [] }]),
  }), /duplicato/);
});

test('dynamic and static HLS and legacy MP4 coexist and deduplicate by URL', async () => {
  const url = origin + '/v1/' + movie.id + '/master.m3u8';
  const dynamicProviders = loadDynamicProviders([config], { fetchImpl: async req => jsonBody(goodBody(requestId(req))) });
  const providers = loadHlsProviders([{ id: 'studio-static', origins: [origin], streams: [{ ...movie, url }] }]);
  const registry = loadRegistry([{ ...movie, url: origin + '/movie.mp4' }]);
  await withServer({ dynamicProviders, providers, registry }, async base => {
    const result = await requestStreams(base, movie);
    assert.deepEqual(result.map(s => s.url), [url, origin + '/movie.mp4']);
  });
});

test('environment JSON/file options for dynamic providers are equivalent and mutually exclusive', () => {
  const raw = JSON.stringify([config]);
  assert.equal(configFromEnv({ AUTHORIZED_DYNAMIC_HLS_JSON: raw }).dynamicProviders.length, 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helloview-dynamic-'));
  try {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, raw);
    assert.equal(configFromEnv({ AUTHORIZED_DYNAMIC_HLS_FILE: file }).dynamicProviders.length, 1);
    assert.throws(() => configFromEnv({ AUTHORIZED_DYNAMIC_HLS_JSON: raw, AUTHORIZED_DYNAMIC_HLS_FILE: file }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => configFromEnv({ AUTHORIZED_DYNAMIC_HLS_JSON: 'broken' }), /JSON non valido/);
  assert.deepEqual(configFromEnv({}).dynamicProviders, []);
});

test('demo uses dynamic fixture and preserves media URLs and autoplay after cache renewal; no upstream requests', async () => {
  let clock = 0, calls = 0;
  const base = 'https://demo.example.org';
  const p = createDynamicDemoProvider(base, { now: () => clock });
  const demoMovie = { type: 'movie', id: 'helloview-demo:movie' };
  const demoEp1 = { type: 'series', id: 'helloview-demo:series:1:1' };
  const demoEp2 = { type: 'series', id: 'helloview-demo:series:1:2' };
  const [one] = await p.resolve(demoEp1.type, demoEp1.id);
  clock = 11_000;
  const [renewed] = await p.resolve(demoEp1.type, demoEp1.id);
  const [two] = await p.resolve(demoEp2.type, demoEp2.id);
  assert.deepEqual(one, renewed);
  assert.equal(one.behaviorHints.bingeGroup, two.behaviorHints.bingeGroup);
  assert.notEqual(one.url, two.url);
  const dynamicProviders = loadDynamicProviders([config], { fetchImpl: async () => { calls++; throw Error(); } });
  await withServer({ demo: true, publicBase: base, dynamicProviders }, async live => {
    assert.equal((await requestStreams(live, demoMovie)).length, 2);
    assert.deepEqual(await requestStreams(live, movie), []);
    assert.equal((await requestStreams(live, demoEp2))[0].url, two.url);
  });
  assert.equal(calls, 0);
});

test('dynamic provider maps quality and subtitle metadata while keeping rendition groups distinct', async () => {
  const [p] = loadDynamicProviders([config], {
    fetchImpl: async url => {
      const request = requestId(url);
      return jsonBody({ ...request, streams: ['720p', '1080p'].map(rendition => ({
        rendition, url: origin + '/' + request.id + '/' + rendition + '.m3u8',
        subtitles: [{ id: 'it', lang: 'ita', url: origin + '/' + request.id + '/it.vtt' }],
      })) });
    },
  });
  const a = await p.resolve(ep1.type, ep1.id), b = await p.resolve(ep2.type, ep2.id);
  assert.notEqual(a[0].behaviorHints.bingeGroup, a[1].behaviorHints.bingeGroup);
  assert.equal(a[0].behaviorHints.bingeGroup, b[0].behaviorHints.bingeGroup);
  assert.equal(a[1].behaviorHints.bingeGroup, b[1].behaviorHints.bingeGroup);
  assert.equal(a[0].subtitles[0].lang, 'ita');
  assert.equal(a[0].subtitles[0].id, 'studio-dynamic:it');
});

test('missing upstream media is cached briefly and redirects fail closed', async () => {
  let clock = 0, calls = 0;
  const [p] = loadDynamicProviders([config], {
    now: () => clock,
    fetchImpl: async url => {
      calls++;
      if (calls === 1) return new Response(null, { status: 404 });
      if (calls === 2) return Response.redirect('https://unapproved.example/resolve');
      return jsonBody(goodBody(requestId(url)));
    },
  });
  assert.deepEqual(await p.resolve(movie.type, movie.id), []);
  clock = 4999;
  assert.deepEqual(await p.resolve(movie.type, movie.id), []);
  assert.equal(calls, 1);
  clock = 5000;
  assert.deepEqual(await p.resolve(movie.type, movie.id), []);
  clock = 7000;
  assert.equal((await p.resolve(movie.type, movie.id)).length, 1);
});

test('reflected credentials do not escape the provider response even in descriptive metadata', async () => {
  const token = 'example-private-token';
  const [p] = loadDynamicProviders([{ ...config, tokenEnv: 'DEMO_API_TOKEN' }], {
    env: { DEMO_API_TOKEN: token },
    fetchImpl: async url => jsonBody({ ...goodBody(requestId(url)), streams: [{ url: origin + '/movie.m3u8', name: token }] }),
  });
  assert.deepEqual(await p.resolve(movie.type, movie.id), []);
});
