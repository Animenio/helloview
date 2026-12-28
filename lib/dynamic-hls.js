'use strict';

const net = require('node:net');
const { makeProvider, validId, demoProviderConfig } = require('./hls-providers');

const MAX_BYTES = 128 * 1024;
const MAX_STREAMS = 16;
const MAX_IDS = 2000;
const MAX_CACHE = 256;
const MAX_CONCURRENT = 8;
const ERROR_TTL = 2;

function objectWithOnly(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !fields.includes(key))) {
    throw new Error('Campi non supportati nel provider dinamico');
  }
}

function integer(value, fallback, min, max) {
  const x = value === undefined ? fallback : value;
  if (!Number.isInteger(x) || x < min || x > max) throw new Error('Limite o durata non valida');
  return x;
}

function fixedEndpoint(raw) {
  let url;
  try {
    if (typeof raw !== 'string') throw new Error();
    url = new URL(raw);
  } catch { throw new Error('Endpoint API non valido'); }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.port || !host.includes('.') || net.isIP(host) ||
      /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host)) {
    throw new Error('Endpoint API HTTPS fisso di un fornitore autorizzato richiesto');
  }
  return url.href;
}

function idSet(entries, demo = false) {
  if (!Array.isArray(entries) || !entries.length || entries.length > MAX_IDS) {
    throw new Error('Inventario ID autorizzati non valido');
  }
  const keys = new Set();
  for (const entry of entries) {
    objectWithOnly(entry, ['type', 'id']);
    // The internal demo entries are generated exclusively from our own three assets.
    if (!demo && !validId(entry.type, entry.id)) throw new Error('Tipo o ID non valido');
    const key = entry.type + '|' + entry.id;
    if (keys.has(key)) throw new Error('ID autorizzato duplicato');
    keys.add(key);
  }
  return keys;
}

async function boundedJson(response) {
  if (!response.ok) throw new Error('API non disponibile');
  const contentType = response.headers.get('content-type') || '';
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) {
    throw new Error('Risposta non JSON');
  }
  if (Number(response.headers.get('content-length')) > MAX_BYTES || !response.body) {
    throw new Error('Risposta API non valida');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('Risposta API troppo grande');
      chunks.push(Buffer.from(value));
    }
  } finally {
    // Cancel any unread body without allowing an unbounded cancellation wait.
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function createCachedResolver({ provider, ids, lookup, maxTtlSeconds = 60, timeoutMs = 2500,
  demo = false, now = Date.now }) {
  // Reuse the same stream and subtitle validation as the 3.1 registry.
  makeProvider({ ...provider, streams: [] }, { demo });
  const allowed = idSet(ids, demo);
  const cache = new Map(), pending = new Map();

  function cacheResult(key, streams, ttl) {
    cache.delete(key);
    cache.set(key, { streams, until: now() + ttl * 1000 });
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    return streams;
  }

  async function refresh(type, id, key) {
    const controller = new AbortController();
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Timeout API'));
        }, timeoutMs);
      });
      const response = await Promise.race([
        Promise.resolve().then(() => lookup(type, id, controller.signal)), deadline,
      ]);
      objectWithOnly(response, ['type', 'id', 'ttlSeconds', 'streams']);
      if (response.type !== type || response.id !== id || !Array.isArray(response.streams) ||
          response.streams.length > MAX_STREAMS) throw new Error('Risposta API non coerente');
      const ttl = Math.min(integer(response.ttlSeconds, maxTtlSeconds, 1, 3600), maxTtlSeconds);
      const entries = response.streams.map(entry => {
        objectWithOnly(entry, ['url', 'rendition', 'name', 'description', 'subtitles']);
        return { ...entry, type, id };
      });
      const validated = makeProvider({ ...provider, streams: entries }, { demo }).resolve(type, id);
      return cacheResult(key, validated, validated.length ? ttl : Math.min(ttl, 5));
    } catch {
      controller.abort();
      // Fail closed; do not log provider response bodies, URLs or credentials.
      // A brief negative cache avoids repeatedly hammering a failing provider.
      return cacheResult(key, [], ERROR_TTL);
    } finally { clearTimeout(timer); }
  }

  return {
    id: provider.id,
    async resolve(type, id) {
      const key = type + '|' + id;
      if (!allowed.has(key)) return [];
      const cached = cache.get(key);
      if (cached && cached.until > now()) return structuredClone(cached.streams);
      cache.delete(key);
      if (pending.has(key)) return structuredClone(await pending.get(key));
      if (pending.size >= MAX_CONCURRENT) return [];
      const inFlight = refresh(type, id, key);
      pending.set(key, inFlight);
      try { return structuredClone(await inFlight); }
      finally { pending.delete(key); }
    },
  };
}

function loadDynamicProviders(configs, { env = process.env, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  if (!Array.isArray(configs) || configs.length > 8) throw new Error('Array provider dinamici non valido (massimo 8)');
  const ids = new Set();
  return configs.map((config, index) => {
    try {
      objectWithOnly(config, ['id', 'name', 'origins', 'endpoint', 'mediaIds', 'tokenEnv',
        'timeoutMs', 'maxTtlSeconds']);
      const provider = { id: config.id, name: config.name, origins: config.origins };
      if (ids.has(provider.id)) throw new Error('ID provider dinamico duplicato');
      ids.add(provider.id);
      const endpoint = fixedEndpoint(config.endpoint);
      const timeoutMs = integer(config.timeoutMs, 2500, 100, 5000);
      const maxTtlSeconds = integer(config.maxTtlSeconds, 60, 1, 300);
      let token;
      if (config.tokenEnv !== undefined) {
        if (typeof config.tokenEnv !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(config.tokenEnv)) {
          throw new Error('Nome variabile credenziale non valido');
        }
        token = env[config.tokenEnv];
        if (typeof token !== 'string' || !token || token.length > 4096 || /[\x00-\x20\x7f]/.test(token)) {
          throw new Error('Credenziale del provider non configurata o non valida');
        }
      }
      return createCachedResolver({
        provider, ids: config.mediaIds, timeoutMs, maxTtlSeconds, now,
        async lookup(type, id, signal) {
          // Clients can select only an explicitly registered ID; the request
          // destination and credentials are exclusively administrator-controlled.
          const url = new URL(endpoint);
          url.searchParams.set('type', type);
          url.searchParams.set('id', id);
          const headers = { Accept: 'application/json' };
          if (token) headers.Authorization = 'Bearer ' + token;
          const response = await fetchImpl(url.href, { method: 'GET', headers, redirect: 'error', signal });
          if (response.status === 404) {
            if (response.body) response.body.cancel().catch(() => {});
            return { type, id, ttlSeconds: 5, streams: [] };
          }
          if (!response.ok || response.redirected) {
            if (response.body) response.body.cancel().catch(() => {});
            throw new Error('API non disponibile');
          }
          const payload = await boundedJson(response);
          // A trusted API must not reflect the backend's bearer credential.
          if (token && JSON.stringify(payload).includes(token)) throw new Error('Risposta API non valida');
          return payload;
        },
      });
    } catch (error) {
      throw new Error('Provider HLS dinamico #' + (index + 1) + ': ' + error.message);
    }
  });
}

function createDynamicDemoProvider(base, { now = Date.now } = {}) {
  const { streams, ...provider } = demoProviderConfig(base);
  return createCachedResolver({
    provider, demo: true, now, maxTtlSeconds: 10,
    ids: streams.map(({ type, id }) => ({ type, id })),
    async lookup(type, id) {
      // In-process fixture exercises the exact resolver contract, validation,
      // cache and refresh, without contacting any third-party media service.
      const entry = streams.find(s => s.type === type && s.id === id);
      const { type: _type, id: _id, ...source } = entry;
      return { type, id, ttlSeconds: 10, streams: [source] };
    },
  });
}

module.exports = { loadDynamicProviders, createDynamicDemoProvider };
