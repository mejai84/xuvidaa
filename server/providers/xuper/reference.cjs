'use strict';

const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { fetchText } = require('./safe-http.cjs');

// The same public, dated index is bundled by both desktop and TV clients.
// Pin the exact bytes, parse as inert data and never import third-party code.
const SOURCE = 'https://raw.githubusercontent.com/cristianco7/XUPER-HYDRA-PORT-WEBOS/70888e3eebe2cb3c2a4522b61378b5dea8d47e6f/webos/fidelity/data/portal.js';
const DIGEST = '13dceb480fc5c3a4bbbbb01450219500b7f2821f7ef7edf1cfd9a932cb97f59c';
// Only the sanitized, fixed snapshot can be packaged with a private build.
const SNAPSHOT = path.join(__dirname, 'reference.snapshot.json');
const SNAPSHOT_DIGEST = '858c32a8ec668dd220ce33b2621cd68f1b81acb6435fc41705f1c3d9296aeaa7';
const genreNames = {
  Adventure: 'Aventura', Action: 'Acción', Comedy: 'Comedia', Animation: 'Animación',
  Thriller: 'Suspenso', Family: 'Familia', Fantasy: 'Fantasía', Cartoon: 'Dibujos animados',
  Crime: 'Crimen', Horror: 'Terror', 'Sci-Fi': 'Ciencia ficción', Mystery: 'Misterio',
  History: 'Historia', Biography: 'Biografía', Documentary: 'Documental', War: 'Bélico',
  Western: 'Oeste', Short: 'Cortometraje', Music: 'Música', Sport: 'Deportes', 'Reality-TV': 'Reality',
  'Science Fiction': 'Ciencia ficción', 'Game Show': 'Concurso', 'TV Movie': 'Telefilme', News: 'Noticias'
};

function parseIndex(source) {
  if (typeof source !== 'string' || createHash('sha256').update(source).digest('hex') !== DIGEST) {
    throw new Error('INVALID_REFERENCE');
  }
  // The pinned file uses unquoted field names and both kinds of string quotes.
  const literal = source.replace(/^window\.XUPERTV_PORTAL=/, '').replace(/;$/, '');
  const json = literal.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(\w+)\s*:/g, (value, key) => {
    if (key) return JSON.stringify(key) + ':';
    if (value[0] !== "'") return value;
    return JSON.stringify(value.slice(1, -1).replace(/\\(['"\\n])/g, (_, c) => c === 'n' ? '\n' : c));
  });
  return cleanIndex(JSON.parse(json));
}

function cleanIndex(data) {
  if (!Array.isArray(data?.items) || data.items.length > 2000 ||
      !/^\d{4}-\d\d-\d\dT/.test(data.generatedAt)) throw new Error('INVALID_REFERENCE');
  const clean = (v, max) => typeof v === 'string' ? v.replace(/https?:\/\/\S+/gi, '')
    .replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max) : '';
  const items = [];
  for (const row of data.items) {
    const title = clean(row?.title, 220);
    if (!title || !['movie', 'teleplay', 'trailer'].includes(row.type)) continue;
    const genres = Array.isArray(row.genres) ? row.genres.slice(0, 10).map(v => clean(v, 48))
      .filter(v => v && !/^\d+$/.test(v)).map(v => Object.hasOwn(genreNames, v) ? genreNames[v] : v) : [];
    const clock = /^(\d{1,2}):([0-5]\d):[0-5]\d$/.exec(row.duration);
    const score = Number(row.score);
    items.push({ title, type: row.type === 'teleplay' ? 'series' : row.type,
      genres: [...new Set(genres)], synopsis: clean(row.synopsis, 1800),
      minutes: clock ? Number(clock[1]) * 60 + Number(clock[2]) : 0,
      score: score > 0 && score <= 10 ? score : 0 });
  }
  if (!items.length) throw new Error('INVALID_REFERENCE');
  return { date: data.generatedAt.slice(0, 10), catalogOnly: true, items };
}

async function readBundled() {
  try { return await readFile(SNAPSHOT); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function createReference(fetch = fetchText, now = Date.now, read = readBundled) {
  async function load() {
    const data = await read();
    if (data !== null) {
      // Do not silently replace a damaged local file with a remote response.
      if (createHash('sha256').update(data).digest('hex') !== SNAPSHOT_DIGEST) throw new Error('INVALID_SNAPSHOT');
      return JSON.parse(data.toString('utf8'));
    }
    return parseIndex(await fetch(SOURCE, {
      allowedHosts: ['raw.githubusercontent.com'], maxBytes: 600000, timeout: 12000
    }));
  }
  let cached, pending, retryAfter = 0;
  return async function loadReference() {
    if (cached) return cached;
    if (pending) return pending;
    if (now() < retryAfter) throw new Error('REFERENCE_UNAVAILABLE');
    pending = load().then(data => (cached = data)).catch(() => {
      retryAfter = now() + 30000;
      throw new Error('REFERENCE_UNAVAILABLE');
    }).finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { createReference, cleanIndex, parseIndex };
