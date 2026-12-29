'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createServer, loadRegistry, validId, configFromEnv } = require('../server');

const fixture = [
  { type: 'movie', id: 'tt90000001', url: 'https://media.example.org/owned/movie.mp4', name: 'HD' },
  { type: 'movie', id: 'tt90000001', url: 'https://media.example.org/owned/movie.mp4', name: 'Duplicate' },
  { type: 'movie', id: 'tt90000001', url: 'https://media.example.org/owned/movie.m3u8', name: 'HLS' },
  { type: 'series', id: 'tt90000002:1:1', url: 'https://media.example.org/owned/s1e1.mp4', bingeGroup: 'my-series' },
  { type: 'series', id: 'tt90000002:1:2', url: 'https://media.example.org/owned/s1e2.mp4', bingeGroup: 'my-series' },
  { type: 'movie', id: 'tmdb:900001', url: 'https://media.example.org/owned/tmdb.mp4' },
  { type: 'series', id: 'tmdb:900002:0:1', url: 'https://media.example.org/owned/special.mp4' },
];

async function withServer(config, fn) {
  const server = createServer(config);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;
  try { await fn(base); } finally { await new Promise(resolve => server.close(resolve)); }
}

async function body(base, path) {
  const res = await fetch(base + path);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  return res.json();
}

test('production manifest is v3 stream-only, movie + series; original add-on ID retained', async () => {
  await withServer({ registry: loadRegistry(fixture) }, async base => {
    const m = await body(base, '/manifest.json');
    assert.equal(m.id, 'com.eugenio.vixsrc');
    assert.equal(m.version, '3.2.0');
    assert.deepEqual(m.types, ['movie', 'series']);
    assert.deepEqual(m.resources, ['stream']);
    assert.deepEqual(m.catalogs, []);
    assert.deepEqual(m.idPrefixes, ['tt', 'tmdb:']);
  });
});

test('native movie stream includes direct URL, no external browser, duplicates removed', async () => {
  await withServer({ registry: loadRegistry(fixture) }, async base => {
    const { streams } = await body(base, '/stream/movie/tt90000001.json');
    assert.equal(streams.length, 2);
    assert.deepEqual(streams.map(s => s.url), [fixture[0].url, fixture[2].url]);
    for (const stream of streams) assert.equal(Object.hasOwn(stream, 'externalUrl'), false);
  });
});

test('series use episode-specific URLs and consistent bingeGroup', async () => {
  await withServer({ registry: loadRegistry(fixture) }, async base => {
    const one = (await body(base, '/stream/series/tt90000002:1:1.json')).streams[0];
    const two = (await body(base, '/stream/series/tt90000002:1:2.json')).streams[0];
    assert.equal(one.url, fixture[3].url);
    assert.equal(two.url, fixture[4].url);
    assert.notEqual(one.url, two.url);
    assert.equal(one.behaviorHints.bingeGroup, two.behaviorHints.bingeGroup);
    assert.equal(Object.hasOwn(two, 'externalUrl'), false);
  });
});

test('TMDB movie and series special are valid and percent-decoded', async () => {
  await withServer({ registry: loadRegistry(fixture) }, async base => {
    assert.equal((await body(base, '/stream/movie/tmdb%3A900001.json')).streams[0].url, fixture[5].url);
    assert.equal((await body(base, '/stream/series/tmdb%3A900002%3A0%3A1.json')).streams[0].url, fixture[6].url);
  });
});

test('unknown, malformed and cross-type IDs yield no sources', async () => {
  await withServer({ registry: loadRegistry(fixture) }, async base => {
    for (const endpoint of [
      '/stream/movie/tt99999999.json',
      '/stream/series/tt90000002.json',
      '/stream/movie/tt90000002:1:1.json',
      '/stream/series/tt90000002:-1:1.json',
      '/stream/series/tt90000002:1:0.json',
      '/stream/movie/helloview-demo:movie.json'
    ]) assert.deepEqual(await body(base, endpoint), { streams: [] });
    assert.equal((await fetch(base + '/stream/movie/%ZZ.json')).status, 400);
    assert.equal((await fetch(base + '/demo-media/movie.mp4')).status, 404);
  });
});

test('configuration rejects HTML pages, non-HTTPS, embedded credentials and invalid types', () => {
  for (const url of [
    'https://media.example.org/watch/123',
    'http://media.example.org/movie.mp4',
    'https://u:password@media.example.org/movie.mp4',
    'https://media.example.org/movie.mp4#fragment',
    'file:///movie.mp4',
    'https://media.example.org/watch?file=movie.mp4'
  ]) {
    assert.throws(() => loadRegistry([{ type: 'movie', id: 'tt90000001', url }]));
  }
  assert.throws(() => loadRegistry([{ type: 'series', id: 'tt90000001', url: fixture[0].url }]));
  assert.throws(() => configFromEnv({ AUTHORIZED_STREAMS_JSON: '{broken' }), /JSON non valido/);
  assert.throws(() => configFromEnv({ AUTHORIZED_STREAMS_JSON: '[]', AUTHORIZED_STREAMS_FILE: 'file' }));
  assert.equal(validId('series', 'tmdb:123:0:2'), true);
});

test('demo has separate manifest, two catalogs, episode metadata and native video URLs', async () => {
  await withServer({ demo: true, publicBase: 'https://demo.example.org' }, async base => {
    const m = await body(base, '/manifest.json');
    assert.equal(m.id, 'com.eugenio.helloview.native.demo');
    assert.equal(m.catalogs.length, 2);
    const movie = await body(base, '/catalog/movie/native_demo_movies.json');
    assert.equal(movie.metas[0].id, 'helloview-demo:movie');
    const series = await body(base, '/catalog/series/native_demo_series.json');
    const { meta } = await body(base, '/meta/series/' + series.metas[0].id + '.json');
    assert.equal(meta.videos.length, 2);
    const movieStream = await body(base, '/stream/movie/' + movie.metas[0].id + '.json');
    const first = await body(base, '/stream/series/' + meta.videos[0].id + '.json');
    const second = await body(base, '/stream/series/' + meta.videos[1].id + '.json');
    assert.deepEqual(movieStream.streams.map(s => s.url), [
      'https://demo.example.org/demo-media/hls/movie/index.m3u8',
      'https://demo.example.org/demo-media/movie.mp4',
      undefined,
    ]);
    assert.deepEqual(first.streams.map(s => s.url), [
      'https://demo.example.org/demo-media/hls/episode-1/index.m3u8',
      'https://demo.example.org/demo-media/episode-1.mp4',
      undefined,
    ]);
    assert.deepEqual(second.streams.map(s => s.url), [
      'https://demo.example.org/demo-media/hls/episode-2/index.m3u8',
      'https://demo.example.org/demo-media/episode-2.mp4',
      undefined,
    ]);
    assert.equal(first.streams[0].behaviorHints.bingeGroup, second.streams[0].behaviorHints.bingeGroup);
    assert.equal(first.streams[1].behaviorHints.bingeGroup, second.streams[1].behaviorHints.bingeGroup);
    assert.notEqual(first.streams[0].behaviorHints.bingeGroup, first.streams[1].behaviorHints.bingeGroup);
    for (const [result, clip] of [[movieStream,'movie'],[first,'episode-1'],[second,'episode-2']]) {
      assert.ok(result.streams.slice(0,2).every(s => !Object.hasOwn(s, 'externalUrl')));
      assert.equal(result.streams[2].externalUrl, 'https://demo.example.org/adapter-demo/player?clip=' + clip + '&startAt=0');
      assert.ok(!Object.hasOwn(result.streams[2], 'url'));
    }
    assert.equal(first.streams[2].behaviorHints.bingeGroup, second.streams[2].behaviorHints.bingeGroup);
    assert.deepEqual(await body(base, '/stream/movie/tt90000001.json'), { streams: [] });
  });
});

test('public demo MP4 supports HEAD, HTTP Range and suffix seeks; no arbitrary paths', async () => {
  await withServer({ demo: true }, async base => {
    const file = path.join(__dirname, '../demo/movie.mp4');
    const bytes = fs.readFileSync(file);
    const size = bytes.length;
    const url = base + '/demo-media/movie.mp4';
    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), 'video/mp4');
    assert.equal(head.headers.get('content-length'), String(size));
    assert.equal(head.headers.get('accept-ranges'), 'bytes');
    const partial = await fetch(url, { headers: { Range: 'bytes=100-199' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-range'), 'bytes 100-199/' + size);
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(100, 200));
    const suffix = await fetch(url, { headers: { Range: 'bytes=-20' } });
    assert.equal(suffix.status, 206);
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), bytes.subarray(-20));
    const invalid = await fetch(url, { headers: { Range: 'bytes=' + size + '-' } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('content-range'), 'bytes */' + size);
    assert.equal((await fetch(base + '/demo-media/not-a-file.mp4')).status, 404);
    assert.equal((await fetch(base + '/demo-media/../package.json')).status, 404);
  });
});

test('health endpoint, CORS preflight and HTTP methods', async () => {
  await withServer({}, async base => {
    assert.deepEqual(await body(base, '/healthz'), { ok: true, version: '3.2.0', mode: 'production' });
    const options = await fetch(base + '/manifest.json', { method: 'OPTIONS' });
    assert.equal(options.status, 204);
    assert.equal(options.headers.get('access-control-allow-origin'), '*');
    assert.equal((await fetch(base + '/manifest.json', { method: 'POST' })).status, 405);
  });
});

test('HLS VOD playlists are served with correct MIME and contain five 15-second independent segments', async () => {
  await withServer({ demo: true }, async base => {
    for (const asset of ['movie', 'episode-1', 'episode-2']) {
      const prefix = base + '/demo-media/hls/' + asset + '/';
      const response = await fetch(prefix + 'index.m3u8');
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/vnd.apple.mpegurl');
      assert.equal(response.headers.get('access-control-allow-origin'), '*');
      const playlist = await response.text();
      assert.ok(playlist.startsWith('#EXTM3U'));
      assert.ok(playlist.includes('#EXT-X-PLAYLIST-TYPE:VOD'));
      assert.ok(playlist.includes('#EXT-X-INDEPENDENT-SEGMENTS'));
      assert.ok(playlist.trim().endsWith('#EXT-X-ENDLIST'));
      const durations = [...playlist.matchAll(/#EXTINF:([0-9.]+),/g)].map(m => Number(m[1]));
      assert.deepEqual(durations, [15, 15, 15, 15, 15]);
      const segments = playlist.split('\n').filter(line => /^segment-\d{2}\.ts$/.test(line));
      assert.equal(segments.length, 5);
      for (const segment of segments) {
        const res = await fetch(prefix + segment);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('content-type'), 'video/mp2t');
        assert.equal(res.headers.get('access-control-allow-origin'), '*');
        const bytes = Buffer.from(await res.arrayBuffer());
        assert.equal(bytes.length % 188, 0);
        assert.equal(bytes[0], 0x47); // MPEG-TS sync byte
        assert.equal(bytes[188], 0x47);
      }
    }
  });
});

test('HLS transport segments support HEAD, byte-range, and disallow arbitrary filenames', async () => {
  await withServer({ demo: true }, async base => {
    const prefix = base + '/demo-media/hls/movie/';
    const head = await fetch(prefix + 'segment-00.ts', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('accept-ranges'), 'bytes');
    const size = Number(head.headers.get('content-length'));
    const res = await fetch(prefix + 'segment-00.ts', { headers: { Range: 'bytes=0-187' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes 0-187/' + size);
    assert.equal((await res.arrayBuffer()).byteLength, 188);
    for (const suffix of ['segment-05.ts', 'index.html', '%2e%2e/%2e%2e/server.js']) {
      assert.equal((await fetch(prefix + suffix)).status, 404);
    }
  });
});

test('production never exposes demo HLS assets', async () => {
  await withServer({}, async base => {
    assert.equal((await fetch(base + '/demo-media/hls/movie/index.m3u8')).status, 404);
    assert.equal((await fetch(base + '/demo-media/hls/movie/segment-00.ts')).status, 404);
  });
});
