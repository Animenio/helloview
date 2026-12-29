'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, loadRegistry, loadHlsProviders, configFromEnv } = require('../server');

const baseUrl = 'https://media.example.org';
const movie = { type: 'movie', id: 'tt90000001', url: baseUrl + '/movie/index.m3u8' };
const ep = (episode, rendition = 'auto', id = 'tmdb:900002') => ({
  type: 'series', id: id + ':1:' + episode, rendition,
  url: baseUrl + '/' + id + '/' + episode + '/' + rendition + '.m3u8',
});
function provider(streams, id = 'studio-a') {
  return { id, name: 'Studio A', origins: [baseUrl], streams };
}
async function withServer(config, fn) {
  const server = createServer(config);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await fn('http://127.0.0.1:' + server.address().port); }
  finally { await new Promise(resolve => server.close(resolve)); }
}
async function streams(base, type, id) {
  const res = await fetch(base + '/stream/' + type + '/' + encodeURIComponent(id) + '.json');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  return (await res.json()).streams;
}

test('authorized HLS providers resolve exact IMDb/TMDB IDs through the existing native stream endpoint', async () => {
  const series = ep(1);
  const providers = loadHlsProviders([provider([movie, series])]);
  await withServer({ providers }, async base => {
    const [film] = await streams(base, 'movie', movie.id);
    const [episode] = await streams(base, 'series', series.id);
    assert.equal(film.url, movie.url);
    assert.equal(film.name, 'Studio A — HLS');
    assert.equal(episode.url, series.url);
    for (const stream of [film, episode]) assert.equal(Object.hasOwn(stream, 'externalUrl'), false);
    assert.deepEqual(await streams(base, 'series', 'tmdb:900002:1:99'), []);
    assert.deepEqual(await streams(base, 'movie', series.id), []);
  });
});

test('bingeGroup is stable per provider, series and rendition but distinct across qualities or providers', () => {
  const entries = [ep(1), ep(2), ep(1, '1080p'), ep(2, '1080p'), ep(1, 'auto', 'tt900003')];
  const [a, b] = loadHlsProviders([provider(entries), provider([ep(1)], 'studio-b')]);
  const first = a.resolve('series', ep(1).id), second = a.resolve('series', ep(2).id);
  const group = s => s.behaviorHints.bingeGroup;
  assert.equal(group(first[0]), group(second[0]));
  assert.equal(group(first[1]), group(second[1]));
  assert.notEqual(group(first[0]), group(first[1]));
  assert.notEqual(group(first[0]), group(b.resolve('series', ep(1).id)[0]));
  assert.notEqual(group(first[0]), group(a.resolve('series', 'tt900003:1:1')[0]));
  assert.notEqual(first[0].url, second[0].url);
});

test('multiple configured providers and old MP4/HLS registry merge without duplicate URLs', async () => {
  const other = { ...movie, url: baseUrl + '/another/index.m3u8' };
  const registry = loadRegistry([movie, { ...movie, url: baseUrl + '/movie.mp4' }]);
  const providers = loadHlsProviders([provider([movie]), provider([other], 'studio-b')]);
  await withServer({ providers, registry }, async base => {
    const result = await streams(base, 'movie', movie.id);
    assert.deepEqual(result.map(s => s.url), [movie.url, other.url, baseUrl + '/movie.mp4']);
  });
});

test('optional subtitles use approved direct public URLs and stable provider-scoped IDs', async () => {
  const subs = [{ id: 'italian', lang: 'ita', url: baseUrl + '/movie/it.vtt' }];
  const providers = loadHlsProviders([provider([{ ...movie, subtitles: subs }])]);
  await withServer({ providers }, async base => {
    const [film] = await streams(base, 'movie', movie.id);
    assert.deepEqual(film.subtitles, [{ ...subs[0], id: 'studio-a:italian' }]);
  });
});

test('provider rejects headers, external pages, secret-bearing URLs, non-approved origins and invalid subtitles', () => {
  const reject = entry => assert.throws(() => loadHlsProviders([provider([entry])]));
  for (const url of [
    'https://media.example.org/watch/123',
    'http://media.example.org/movie.m3u8',
    'https://media.example.org.evil.example/movie.m3u8',
    'https://media.example.org:444/movie.m3u8',
    'https://u:secret@media.example.org/movie.m3u8',
    baseUrl + '/movie.m3u8?secret=hidden',
    baseUrl + '/movie.m3u8#fragment',
    'file:///movie.m3u8',
  ]) reject({ ...movie, url });
  reject({ ...movie, externalUrl: baseUrl + '/watch' });
  reject({ ...movie, headers: { Referer: 'https://example.org' } });
  reject({ ...movie, type: 'series' });
  reject({ ...movie, subtitles: [{ id: 'it', lang: 'it', url: 'https://unapproved.example/it.vtt' }] });
  reject({ ...movie, subtitles: [{ id: 'it', lang: 'it', url: baseUrl + '/it.html' }] });
  assert.throws(() => loadHlsProviders([{ ...provider([movie]), origins: [baseUrl + '/private'] }]));
  assert.throws(() => loadHlsProviders([provider([{ ...movie, url: baseUrl + '/movie.m3u8?secret=never-log-this' }])]), e => !e.message.includes('never-log-this'));
});

test('ambiguous duplicates and duplicate provider IDs fail closed; resolution returns independent copies', () => {
  assert.throws(() => loadHlsProviders([provider([movie, { ...movie, url: baseUrl + '/other.m3u8' }])]), /Rendition duplicata/);
  assert.throws(() => loadHlsProviders([provider([movie, { ...movie, rendition: '720p' }])]), /URL HLS duplicato/);
  assert.throws(() => loadHlsProviders([provider([movie]), provider([movie])]), /ID provider duplicato/);
  const [a] = loadHlsProviders([provider([ep(1)])]);
  const result = a.resolve('series', ep(1).id);
  result[0].behaviorHints.bingeGroup = 'mutated';
  assert.notEqual(a.resolve('series', ep(1).id)[0].behaviorHints.bingeGroup, 'mutated');
});

test('environment JSON and file configurations are interchangeable and invalid settings fail early', () => {
  const raw = JSON.stringify([provider([movie])]);
  const config = configFromEnv({ AUTHORIZED_HLS_PROVIDERS_JSON: raw });
  assert.equal(config.providers[0].resolve('movie', movie.id)[0].url, movie.url);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helloview-provider-'));
  try {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, raw);
    const fromFile = configFromEnv({ AUTHORIZED_HLS_PROVIDERS_FILE: file });
    assert.equal(fromFile.providers[0].resolve('movie', movie.id)[0].url, movie.url);
    assert.throws(() => configFromEnv({ AUTHORIZED_HLS_PROVIDERS_FILE: file, AUTHORIZED_HLS_PROVIDERS_JSON: raw }), /Specificare solo/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => configFromEnv({ AUTHORIZED_HLS_PROVIDERS_JSON: '{broken' }), /JSON non valido/);
  assert.throws(() => configFromEnv({ AUTHORIZED_HLS_PROVIDERS_JSON: '{}' }), /array JSON/);
  assert.deepEqual(configFromEnv({}).providers, []);
});

test('demo uses the same HLS provider module, preserves old IDs and bingeGroup, and ignores configured providers', async () => {
  const providers = loadHlsProviders([provider([movie, ep(1)])]);
  await withServer({ demo: true, providers, registry: loadRegistry([movie]) }, async base => {
    assert.deepEqual(await streams(base, 'movie', movie.id), []);
    assert.deepEqual(await streams(base, 'series', ep(1).id), []);
    const first = await streams(base, 'series', 'helloview-demo:series:1:1');
    const second = await streams(base, 'series', 'helloview-demo:series:1:2');
    assert.equal(first[0].url, base.replace('127.0.0.1', 'localhost') + '/demo-media/hls/episode-1/index.m3u8');
    assert.equal(first[0].behaviorHints.bingeGroup, 'helloview-demo:series:hls');
    assert.equal(second[0].behaviorHints.bingeGroup, 'helloview-demo:series:hls');
    assert.equal(first[1].behaviorHints.bingeGroup, 'helloview-demo:series:mp4');
    assert.equal(first.length, 3);
    assert.ok(first[2].externalUrl.endsWith("/adapter-demo/player?clip=episode-1&startAt=0"));
    assert.ok(first[1].url.endsWith('/episode-1.mp4'));
  });
});
