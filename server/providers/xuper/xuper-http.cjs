'use strict';

const { XuperLocators, idFor } = require('./xuper-locators.cjs');
const { validateUrl, fetchText } = require('./safe-http.cjs');

// The four routes belong to an operator-authorized HTTPS catalog service. The
// provider never contacts a device portal, forwards media headers or uses a local proxy.
const ROUTES = new Set(['home', 'search', 'detail', 'resolve']);
const TTL = 60000;
const upstreamId = value => typeof value === 'string' || Number.isSafeInteger(value)
  ? (/^[A-Za-z0-9][A-Za-z0-9._:-]{0,160}$/.test(String(value)) ? String(value) : '') : '';
// Use the same identifier for lists, detail checks and restored favorites.
// Never invent a positional ID or switch to a secondary ID if the first is invalid.
const sourceId = raw => upstreamId(raw?.id ?? raw?.vodId ?? raw?.programId ?? raw?.program_id ?? raw?.tmdb_id);

function contentType(raw, category) {
  for (const value of [raw.type, raw.programType, raw.kind, raw.media_type]) {
    if (typeof value !== 'string') continue;
    const kind = value.trim().toLowerCase();
    if (['teleplay', 'series', 'serie', 'tvshows', 'tv'].includes(kind)) return 'series';
    if (['movie', 'movies', 'film', 'película', 'pelicula'].includes(kind)) return 'movie';
  }
  if (/\bseries?\b/i.test(category) || (Array.isArray(raw.episodes) && raw.episodes.length) ||
      (Array.isArray(raw.seasons) && raw.seasons.length) || Number(raw.volumeCount || raw.volumnCount) > 1) return 'series';
  return '';
}

function store(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value);
}

function records(value, max) {
  if (!Array.isArray(value) || value.length > max) throw new Error('INVALID_PROVIDER_RESPONSE');
  return value;
}

function durationSeconds(value) {
  const clock = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(String(value || ''));
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return numeric > 100000 ? numeric / 1000 : numeric;
}

function directMime(url, data) {
  const reported = String(data.mime || '').split(';')[0].trim().toLowerCase();
  const hls = 'application/vnd.apple.mpegurl';
  const mediaTypes = { 'application/x-mpegurl': hls, 'audio/mpegurl': hls, [hls]: hls,
    'video/mp4': 'video/mp4', 'video/mp2t': 'video/mp2t' };
  const mime = Object.hasOwn(mediaTypes, reported) ? mediaTypes[reported] : '';
  if (reported && !mime && reported !== 'application/octet-stream') return '';
  const suffix = /\.(m3u8|mp4|m2ts|ts)$/i.exec(url.pathname)?.[1].toLowerCase();
  if (!suffix) {
    if (/\.(?:mkv|avi|mpd|webm|mov|flv|m4s|aac|mp3)$/i.test(url.pathname)) return '';
    // A loopback HLS wrapper can describe a different format than the raw URL.
    if (mime === hls && data.proxyPath && data.proxyPath !== data.url) return '';
    return mime;
  }
  const expected = { m3u8: hls, mp4: 'video/mp4', ts: 'video/mp2t', m2ts: 'video/mp2t' }[suffix];
  if (!mime || mime === expected) return expected;
  // The upstream development dispatcher changes the MIME for its own TS proxy.
  if (expected === 'video/mp2t' && mime === hls && data.proxyPath && data.proxyPath !== data.url) return expected;
  return '';
}

class XuperHttpAdapter {
  constructor(config, streamHosts, secrets, options = {}) {
    this.base = validateUrl(config.baseUrl);
    if (this.base.search || config.url || config.username || config.password || !streamHosts.length) throw new Error('INVALID_PROVIDERS');
    if (!this.base.pathname.endsWith('/')) this.base.pathname += '/';
    this.id = config.id;
    this.name = config.name;
    this.format = 'xuper-http';
    this.configured = true;
    this.sections = ['movies', 'series'];
    this.streamHosts = streamHosts;
    this.secrets = secrets;
    this.authorization = config.authorization || '';
    this.fetch = options.fetchText || fetchText;
    this.now = options.now || Date.now;
    this.status = 'configured';
    this.message = 'Conexión pendiente de validar.';
    this.known = new Map();
    this.locators = new XuperLocators(options.cacheDir, options.locatorKey, config, streamHosts, secrets);
    this.cache = new Map();
    this.pending = new Map();
  }

  async request(route, params) {
    if (!ROUTES.has(route)) throw new Error('INVALID_ROUTE');
    const url = new URL(route, this.base);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const headers = this.authorization ? { Authorization: this.authorization } : {};
    try {
      const body = await this.fetch(url.href, { allowedHosts: [this.base.hostname], headers, maxBytes: 2 * 1024 * 1024, timeout: 8000 });
      const response = JSON.parse(body);
      if (response?.returnValue !== true) throw new Error('INVALID_PROVIDER_RESPONSE');
      return response;
    } catch (error) {
      if (error?.message === 'PROVIDER_AUTH_FAILED') {
        this.cache.clear();
        this.status = 'auth_failed';
        this.message = 'El proveedor rechazó el acceso. Revisa la autorización en el servidor.';
        throw new Error('PROVIDER_AUTH_FAILED');
      }
      throw new Error('PROVIDER_UNAVAILABLE');
    }
  }

  async cached(key, force, get) {
    if (force) this.cache.delete(key);
    const cached = this.cache.get(key);
    if (!force && cached && this.now() - cached.at < TTL) return cached.data;
    if (this.pending.has(key)) return this.pending.get(key);
    if (this.pending.size >= 8) throw new Error('PROVIDER_BUSY');
    const task = get().then(data => {
      store(this.cache, key, { at: this.now(), data }, 32);
      return data;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }

  text(value, max = 220) {
    if (typeof value !== 'string' && typeof value !== 'number') return '';
    let result = String(value).replace(/https?:\/\/\S+/gi, '[enlace privado]').replace(/[\x00-\x1f\x7f]/g, ' ');
    for (const secret of this.secrets) result = result.split(secret).join('[privado]').split(encodeURIComponent(secret)).join('[privado]');
    return result.trim().slice(0, max);
  }

  // Project all supported card shapes onto the same allowlist before caching.
  readRecord(raw, episodeIndex = -1) {
    const source = sourceId(raw);
    if (!source) return null;
    const number = Number(raw.number);
    const episode = Number.isSafeInteger(number) && number > 0 ? number : episodeIndex + 1;
    const title = this.text(raw.title || raw.name || raw.programName || raw.programTitle || raw.original_title) ||
      (episodeIndex >= 0 ? 'Episodio ' + episode : '');
    if (!title) return null;
    const category = this.text(raw.category || raw.section || raw.collection || raw.homeSection, 128);
    const genres = raw.genres || raw.genre;
    const genre = Array.isArray(genres) ? genres.map(g => typeof g === 'string' ? g : g?.name)
      .filter(g => typeof g === 'string' && g.trim()).join(', ') : genres;
    const release = this.text(raw.releaseDate || raw.releaseTime || raw.release_date, 10);
    const minutes = Number(raw.runtimeMinutes ?? raw.runtime);
    const item = {
      title, category, genre: this.text(genre, 120), country: this.text(raw.country || raw.originalCountry, 64),
      year: this.text(raw.year || raw.release_year || raw.programYear || /^\d{4}/.exec(release)?.[0], 8),
      synopsis: this.text(raw.synopsis || raw.description || raw.overview || raw.programUpdateContent, 4000),
      duration: durationSeconds(raw.duration) || (Number.isFinite(minutes) && minutes > 0 && minutes < 6000 ? minutes * 60 : 0)
    };
    // The API separately validates artwork extension, URL policy and credentials.
    const artwork = {
      poster: raw.poster || raw.picture || raw.posterUrl || raw.poster_url || raw.programPoster || raw.programImage ||
        raw.imageUrl || raw.image || raw.coverUrl || raw.cover || raw.poster_path,
      backdrop: raw.backdrop || raw.landscape || raw.backdropUrl || raw.backdrop_url || raw.landscapeUrl ||
        raw.landscape_url || raw.wideImage || raw.bannerImage || raw.backdrop_path
    };
    for (const [key, imageUrl] of Object.entries(artwork)) {
      if (typeof imageUrl !== 'string' || this.secrets.some(s => imageUrl.includes(s) || imageUrl.includes(encodeURIComponent(s)))) continue;
      try {
        const picture = validateUrl(imageUrl);
        if (!picture.search && /\.(?:png|jpe?g|webp|avif)$/i.test(picture.pathname)) item[key] = picture.href;
      } catch { /* Optional artwork. */ }
    }
    if (episodeIndex >= 0) item.number = episode;
    return { source, type: contentType(raw, category), item };
  }

  card(record, type, parent = '') {
    if (!record) return null;
    const { source } = record;
    const item = { ...record.item, id: idFor(type, parent, source), type };
    store(this.known, item.id, { source, parent, item }, 10000);
    return item;
  }

  async load(force = false, query = {}) {
    const root = query.section || 'home';
    const q = String(query.q || '').trim().slice(0, 120);
    const scopes = ['movies', 'series', 'anime', 'kids'].includes(root) ? [root] : ['movies', 'series'];
    const requests = q ? [this.cached('q:' + q, force, () => this.list('search', { value: q }))] :
      scopes.map(section => this.cached('home:' + section, force, () => this.list('home', { root: section })));
    const groups = await Promise.allSettled(requests);
    const catalog = { movies: [], series: [] };
    if (q) catalog.searchApplied = true;
    const seen = new Map();
    const missing = [];
    const denied = groups.some(group => group.status === 'rejected' && group.reason?.message === 'PROVIDER_AUTH_FAILED');
    for (const [index, group] of groups.entries()) {
      if (group.status === 'rejected') {
        missing.push(scopes[index] === 'series' ? 'series' : 'películas');
        continue;
      }
      const fallback = (q ? root : scopes[index]) === 'series' ? 'series' : 'movie';
      for (const record of group.value) {
        const type = record.type || fallback;
        const key = type + ':' + record.source;
        if (seen.has(key)) continue;
        const item = this.card(record, type);
        seen.set(key, this.known.get(item.id));
        catalog[type === 'series' ? 'series' : 'movies'].push(item);
      }
    }
    if (missing.length === groups.length) {
      this.status = denied ? 'auth_failed' : 'unavailable';
      this.message = denied ? 'El proveedor rechazó el acceso. Revisa la autorización en el servidor.' :
        'No se pudo consultar el catálogo. Verifica la conexión y el formato de la respuesta.';
      throw new Error(denied ? 'PROVIDER_AUTH_FAILED' : 'PROVIDER_UNAVAILABLE');
    }
    this.locators.remember([...seen.values()]);
    this.status = missing.length ? 'partial' : 'connected';
    this.message = missing.length ? 'No se pudo cargar la sección de ' + missing[0] +
      (denied ? '. El proveedor rechazó el acceso.' : '. Inténtalo de nuevo.') : '';
    this.updatedAt = this.now();
    return catalog;
  }

  async list(route, params) {
    const response = await this.request(route, params);
    const rows = records(response.items, 1000);
    const valid = rows.map(raw => this.readRecord(raw)).filter(Boolean);
    if (rows.length && !valid.length) throw new Error('INVALID_PROVIDER_RESPONSE');
    return valid;
  }

  async getItem(id) {
    const known = this.known.get(id);
    if (known?.item.type === 'episode') return known.item;
    const ref = known || this.locators.get(id);
    if (!ref) return null;
    return this.cached('detail:' + id, false, async () => {
      if (ref.item.type !== 'episode') return this.detail(ref);
      const data = await this.request('detail', { contentId: ref.parent });
      if (sourceId(data.item) !== ref.parent) return null;
      const episodes = records(data.episodes || [], 500);
      const index = episodes.findIndex(entry => sourceId(entry) === ref.source);
      if (index === -1) return null;
      const item = this.card(this.readRecord(episodes[index], index), 'episode', ref.parent);
      if (item) item.season = ref.item.season;
      return item;
    });
  }

  async detail(known) {
    const response = await this.request('detail', { contentId: known.source });
    if (sourceId(response.item) !== known.source) throw new Error('INVALID_PROVIDER_RESPONSE');
    const item = this.card(this.readRecord(response.item), known.item.type) || (known.item.title ? known.item : null);
    if (!item) return null;
    if (item.type !== 'series') return item;
    const declared = records(response.seasons || [], 40);
    const unique = new Map();
    for (const raw of declared) {
      const season = sourceId(raw);
      if (season && !unique.has(season)) unique.set(season, Number(raw.number) || unique.size + 1);
    }
    if (!unique.has(known.source) && (!unique.size || response.episodes?.length)) {
      const label = /\bS(\d+)\b/i.exec(String(response.item.alias || '')) || /\bT(\d+)\b/i.exec(item.title);
      unique.set(known.source, label ? Math.max(1, Number(label[1])) : 1);
    }
    const entries = [...unique.entries()].sort((a, b) => a[1] - b[1]);
    const seasons = [];
    for (let i = 0; i < entries.length; i += 3) {
      const batch = await Promise.all(entries.slice(i, i + 3).map(async ([season, number]) => {
        const data = season === known.source ? response : await this.request('detail', { contentId: season });
        if (sourceId(data.item) !== season) throw new Error('INVALID_PROVIDER_RESPONSE');
        const episodes = [];
        for (const [index, raw] of records(data.episodes || [], 500).entries()) {
          const episode = this.card(this.readRecord(raw, index), 'episode', season);
          if (episode) { episode.season = number; episodes.push(episode); }
        }
        return { id: idFor('season', known.source, season), number, title: 'Temporada ' + number, episodes };
      }));
      seasons.push(...batch);
      this.locators.remember(batch.flatMap(season => season.episodes.map(ep => this.known.get(ep.id))));
    }
    return { ...item, seasons };
  }

  async resolve(id, signal = 0) {
    if (signal !== 0) return null;
    let known = this.known.get(id);
    if (!known) {
      const item = await this.getItem(id);
      if (item) known = this.known.get(id) || this.locators.get(id);
    }
    if (!known || known.item.type === 'series') return null;
    const params = { contentId: known.source };
    if (known.parent) params.seriesContentId = known.parent;
    const data = await this.request('resolve', params);
    if (data.headers && Object.keys(data.headers).length) return null;
    let url;
    try { url = validateUrl(data.url, this.streamHosts); } catch { return null; }
    const mime = directMime(url, data);
    if (!mime) return null;
    return { found: true, streamUrl: url.href, mime, duration: durationSeconds(data.duration) || known.item.duration,
      isHls: mime === 'application/vnd.apple.mpegurl', live: false };
  }
}

module.exports = { XuperHttpAdapter };
