'use strict';

const DEMO_MOVIE = 'helloview-demo:movie';
const DEMO_SERIES = 'helloview-demo:series';
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;

function validId(type, id) {
  if (typeof id !== 'string') return false;
  const base = '(?:tt[0-9]+|tmdb:[1-9][0-9]*)';
  if (type === 'movie') return new RegExp('^' + base + '$').test(id);
  if (type === 'series') return new RegExp('^' + base + ':(?:0|[1-9][0-9]*):[1-9][0-9]*$').test(id);
  return false;
}

function allowedDemoId(type, id) {
  return (type === 'movie' && id === DEMO_MOVIE) ||
    (type === 'series' && [DEMO_SERIES + ':1:1', DEMO_SERIES + ':1:2'].includes(id));
}

function plainObject(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !fields.includes(key))) {
    throw new Error('Campi non supportati');
  }
}

function label(value, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      /[\x00-\x1f\x7f]/.test(value)) throw new Error('Etichetta non valida');
  return value.trim();
}

function parsedUrl(raw, demo) {
  let url;
  try {
    if (typeof raw !== 'string') throw new Error();
    url = new URL(raw);
  } catch {
    throw new Error('URL non valido');
  }
  const localDemo = demo && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1'].includes(url.hostname);
  if ((!localDemo && url.protocol !== 'https:') || url.username || url.password ||
      url.hash || url.search) throw new Error('Solo URL diretti HTTPS pubblici, senza credenziali, query o frammenti');
  return url;
}

function approvedUrl(raw, origins, extension, demo) {
  const url = parsedUrl(raw, demo);
  if (!origins.has(url.origin)) throw new Error('Origine non autorizzata nella configurazione');
  if (!extension.test(url.pathname)) throw new Error('Formato URL non supportato');
  return url.href;
}

function makeProvider(config, { demo = false } = {}) {
  plainObject(config, ['id', 'name', 'origins', 'streams']);
  if (typeof config.id !== 'string' || !slug.test(config.id)) throw new Error('ID provider non valido');
  const name = label(config.name, config.id, 80);
  if (!Array.isArray(config.origins) || !config.origins.length) throw new Error('Origini mancanti');
  const origins = new Set(config.origins.map(raw => {
    const url = parsedUrl(raw, demo);
    if (url.pathname !== '/') throw new Error('Le origini devono contenere solo schema, host ed eventuale porta');
    return url.origin;
  }));
  if (!Array.isArray(config.streams)) throw new Error('Elenco sorgenti mancante');

  const byId = new Map(), renditionKeys = new Set();
  for (const [index, entry] of config.streams.entries()) {
    try {
      plainObject(entry, ['type', 'id', 'url', 'rendition', 'name', 'description', 'subtitles']);
      if (!(demo ? allowedDemoId : validId)(entry.type, entry.id)) throw new Error('Tipo o ID non valido');
      const rendition = entry.rendition ?? 'auto';
      if (typeof rendition !== 'string' || !slug.test(rendition)) throw new Error('Rendition non valida');
      const key = entry.type + '|' + entry.id;
      const renditionKey = key + '|' + rendition;
      if (renditionKeys.has(renditionKey)) throw new Error('Rendition duplicata per lo stesso titolo o episodio');
      renditionKeys.add(renditionKey);
      const stream = {
        name: label(entry.name, name + ' — HLS' + (rendition === 'auto' ? '' : ' ' + rendition), 120),
        description: label(entry.description, 'Riproduzione HLS nel player Stremio', 400),
        url: approvedUrl(entry.url, origins, /\.m3u8$/i, demo),
      };
      if (entry.type === 'series') {
        // Keep the 3.0.1 demo's bingeGroup. Providers group by show and rendition.
        const showId = entry.id.split(':').slice(0, -2).join(':');
        stream.behaviorHints = {
          bingeGroup: demo ? 'helloview-demo:series:hls' :
            'helloview:provider:' + config.id + ':' + showId + ':' + rendition,
        };
      }
      if (entry.subtitles !== undefined) {
        if (!Array.isArray(entry.subtitles)) throw new Error('Sottotitoli non validi');
        const ids = new Set();
        stream.subtitles = entry.subtitles.map(sub => {
          plainObject(sub, ['id', 'lang', 'url']);
          if (typeof sub.id !== 'string' || !slug.test(sub.id) || ids.has(sub.id) ||
              typeof sub.lang !== 'string' || !/^[a-z]{2,3}$/.test(sub.lang)) {
            throw new Error('ID o lingua sottotitoli non validi');
          }
          ids.add(sub.id);
          return {
            id: config.id + ':' + sub.id,
            lang: sub.lang,
            url: approvedUrl(sub.url, origins, /\.(vtt|srt)$/i, demo),
          };
        });
      }
      const streams = byId.get(key) || [];
      if (streams.some(existing => existing.url === stream.url)) throw new Error('URL HLS duplicato per lo stesso titolo o episodio');
      streams.push(stream);
      byId.set(key, streams);
    } catch (error) {
      throw new Error('Sorgente HLS #' + (index + 1) + ': ' + error.message);
    }
  }
  return {
    id: config.id,
    resolve(type, id) {
      // Return copies so callers cannot mutate the registry.
      return structuredClone(byId.get(type + '|' + id) || []);
    },
  };
}

function loadHlsProviders(configs) {
  if (!Array.isArray(configs)) throw new Error('La configurazione provider HLS deve essere un array JSON');
  const ids = new Set();
  return configs.map((config, index) => {
    try {
      const provider = makeProvider(config);
      if (ids.has(provider.id)) throw new Error('ID provider duplicato');
      ids.add(provider.id);
      return provider;
    } catch (error) {
      throw new Error('Provider HLS #' + (index + 1) + ': ' + error.message);
    }
  });
}

function demoProviderConfig(base) {
  const assets = [
    { type: 'movie', id: DEMO_MOVIE, asset: 'movie' },
    { type: 'series', id: DEMO_SERIES + ':1:1', asset: 'episode-1' },
    { type: 'series', id: DEMO_SERIES + ':1:2', asset: 'episode-2' },
  ];
  return {
    id: 'demo',
    name: 'HelloView Native Demo',
    origins: [base],
    streams: assets.map(({ asset, type, id }) => ({
      type, id, url: base + '/demo-media/hls/' + asset + '/index.m3u8',
      name: 'HelloView Native Demo — HLS',
      description: 'HLS VOD originale · 75 s · H.264 / AAC silenzioso',
    })),
  };
}

function createDemoProvider(base) {
  return makeProvider(demoProviderConfig(base), { demo: true });
}

function mergeStreams(...groups) {
  const urls = new Set();
  return groups.flat().filter(stream => {
    if (urls.has(stream.url)) return false;
    urls.add(stream.url);
    return true;
  });
}

module.exports = { validId, makeProvider, loadHlsProviders, createDemoProvider, demoProviderConfig, mergeStreams, DEMO_MOVIE, DEMO_SERIES };
