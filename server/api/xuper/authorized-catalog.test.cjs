'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createXuperApi } = require('./index.cjs');
const { createRegistry } = require('../../providers/xuper/adapters.cjs');

const portal = { id: 'xuper_premium', format: 'xuper-http', name: 'Catálogo autorizado', authorized: true,
  baseUrl: 'https://catalog.example/api', authorization: 'Bearer local-only-key', streamHosts: ['video.example'] };
const json = { id: 'family', format: 'json', name: 'Familia', authorized: true, url: 'https://family.example/list.json' };
function setup(configs, fetchText, extra = {}) {
  const env = { M3U_CACHE_DIR: 'off', XUPER_PROVIDERS_JSON: JSON.stringify(configs), ...extra };
  const providers = createRegistry(env, { fetchText });
  const streams = [];
  const handler = createXuperApi({ env, providers, mediaRegistry: { register(entry) {
    streams.push(entry);
    return { token: 'test-reference' };
  } } });
  const request = async (action, args = {}) => {
    const res = { setHeader() {}, status(code) { this.code = code; return this; }, json(value) { this.data = value; } };
    await handler({ query: { action, ...args }, body: args, method: action === 'refresh' ? 'POST' : 'GET' }, res);
    assert.doesNotMatch(JSON.stringify(res.data), /local-only-key|catalog\.example|video\.example|private-origin|sensitive-response/);
    return res;
  };
  return { request, providers, streams };
}

test('an explicit Xuper connection replaces the unavailable entry and loads both VOD sections', async () => {
  const calls = [];
  const { request, streams } = setup([portal], async (raw, options) => {
    const url = new URL(raw);
    calls.push([url.pathname, url.searchParams.get('root'), options.headers.Authorization]);
    if (url.pathname === '/api/resolve') return JSON.stringify({ returnValue: true, url: 'https://video.example/f.mp4?sig=private-origin' });
    if (url.pathname === '/api/detail') return JSON.stringify({ returnValue: true, item: { id: 'f', title: 'Cine' } });
    const film = { id: 'f', title: 'Cine', description: 'Descripción', picture: 'https://art.example/film.jpg' };
    const show = { id: 's', title: 'Serie' };
    return JSON.stringify({ returnValue: true, items: [url.searchParams.get('root') === 'series' ? show : film] });
  });
  const initial = (await request('bootstrap')).data.providers.filter(p => p.id === portal.id);
  assert.equal(initial.length, 1);
  assert.equal(initial[0].configured, true);
  assert.equal(initial[0].status, 'configured');
  assert.equal(calls.length, 0);
  const result = await request('catalog', { section: 'videoteca', provider: portal.id });
  assert.equal(result.code, 200);
  assert.deepEqual(result.data.items.map(i => i.type), ['movie', 'series']);
  assert.equal(result.data.items[0].synopsis, 'Descripción');
  assert.equal(result.data.items[0].poster, 'https://art.example/film.jpg');
  assert.equal(result.data.providers.find(p => p.id === portal.id).status, 'connected');
  assert.equal((await request('catalog', { section: 'series', provider: portal.id })).data.total, 1);
  assert.equal(calls.length, 2);
  const film = { providerId: portal.id, id: result.data.items[0].id };
  assert.equal((await request('detail', film)).data.item.title, 'Cine');
  assert.match((await request('resolve', film)).data.mediaUrl, /^\/api\/media\?token=/);
  assert.equal(streams.length, 1);
  assert.deepEqual(streams[0].headers, {});
  assert.ok(calls.every(c => c[2] === portal.authorization));
});

test('the catalog accepts alternative program fields, keeps opaque IDs and discards private data', async () => {
  const rows = [
    { programId: 215, programName: 'Bosque', programType: 'movie', section: 'Cine', runtimeMinutes: 90,
      release_date: '2024-04-11', overview: 'La montaña', originalCountry: 'Colombia', genres: ['Aventura', { name: 'Drama' }],
      programPoster: 'https://art.example/bosque.jpg', landscapeUrl: 'https://art.example/fondo.webp',
      streamUrl: 'https://video.example/f.mp4', headers: { cookie: 'sensitive-response' } },
    { id: '215', title: 'Duplicada', type: 'movie' },
    { id: '../bad', programId: 'ok', programName: 'Descartar ID inválido' },
    { vodId: 'f2', original_title: 'Río', programYear: 2025, posterUrl: 'https://art.example/f.jpg?token=private-origin' }
  ];
  const { request } = setup([portal], async () => JSON.stringify({ returnValue: true, items: rows }));
  const { data } = await request('catalog', { section: 'movies', provider: portal.id });
  assert.deepEqual(data.items.map(x => x.title), ['Bosque', 'Río']);
  const [movie, other] = data.items;
  assert.match(movie.id, /^movie-[a-f0-9]{32}$/);
  assert.deepEqual([movie.category, movie.year, movie.duration, movie.country, movie.genre, movie.synopsis],
    ['Cine', '2024', 5400, 'Colombia', 'Aventura, Drama', 'La montaña']);
  assert.equal(movie.poster, 'https://art.example/bosque.jpg');
  assert.equal(movie.backdrop, 'https://art.example/fondo.webp');
  assert.equal(other.year, '2025');
  assert.equal(other.poster, '');
});

test('a mixed search can open a series and resolve an episode using different ID fields', async () => {
  const calls = [];
  const { request } = setup([portal], async raw => {
    const url = new URL(raw);
    calls.push([url.pathname, Object.fromEntries(url.searchParams)]);
    const result = { returnValue: true };
    if (url.pathname === '/api/search') result.items = [
      { programId: 's4', programName: 'Isla T4', programType: 'teleplay' },
      { vodId: 'f1', programTitle: 'Isla', programType: 'movie' },
      { program_id: 's5', name: 'Isla Norte', volumnCount: 8 }
    ];
    if (url.pathname === '/api/detail') {
      result.item = { program_id: 's4', programTitle: 'Isla T4', programUpdateContent: 'Temporada final' };
      result.seasons = [{ vodId: 's4', number: 4 }];
      result.episodes = [{ vodId: 32, programTitle: 'Capítulo dos', number: 2, duration: '00:43:00' }];
    }
    if (url.pathname === '/api/resolve') result.url = 'https://video.example/ep.mp4?sig=private-origin';
    return JSON.stringify(result);
  });
  const { data } = await request('catalog', { section: 'series', q: 'Isla', provider: portal.id });
  assert.deepEqual(data.items.map(x => x.title), ['Isla T4', 'Isla Norte']);
  const detail = await request('detail', { providerId: portal.id, id: data.items[0].id });
  assert.equal(detail.data.item.synopsis, 'Temporada final');
  const episode = detail.data.seasons[0].episodes[0];
  assert.deepEqual([episode.title, episode.season, episode.number, episode.duration], ['Capítulo dos', 4, 2, 2580]);
  assert.match((await request('resolve', { providerId: portal.id, id: episode.id })).data.mediaUrl, /^\/api\/media\?token=/);
  assert.deepEqual(calls, [['/api/search', { value: 'Isla' }], ['/api/detail', { contentId: 's4' }],
    ['/api/resolve', { contentId: '32', seriesContentId: 's4' }]]);
});

test('a bad provider never suppresses a valid catalog or enables a reserved id with an unrelated format', async () => {
  for (const invalid of [{ ...portal, authorized: false }, { ...json, id: portal.id }, { ...portal, streamHosts: [] },
    { ...portal, baseUrl: 'http://control.example' }, { ...portal, baseUrl: 'https://127.0.0.1/' }, null]) {
    const calls = [];
    const { request } = setup([invalid, json], async raw => {
      calls.push(raw);
      return JSON.stringify({ movies: [{ id: 'f', title: 'Cine' }] });
    });
    const { data } = await request('catalog', { section: 'movies' });
    assert.equal(data.total, 1);
    assert.deepEqual(calls, [json.url]);
    assert.ok(data.providers.some(p => p.id === 'provider_configuration' && !p.configured));
    assert.ok(!data.providers.some(p => p.id === portal.id && p.configured));
  }
});

test('custom connection ids do not introduce a second permanently pending entry', async () => {
  const { providers } = setup([{ ...portal, id: 'licensed_vod' }]);
  assert.equal(providers.filter(p => p.format === 'xuper-http').length, 1);
  assert.ok(!providers.some(p => p.id === 'xuper_premium' && !p.configured));
});

test('a series outage preserves movies and refresh reports a partial result', async () => {
  const { request } = setup([portal], async raw => {
    if (new URL(raw).searchParams.get('root') === 'series') throw new Error('sensitive-response');
    return JSON.stringify({ returnValue: true, items: [{ id: '1', title: 'Cine' }] });
  });
  const { data } = await request('catalog', { provider: portal.id, section: 'home' });
  assert.equal(data.total, 1);
  assert.match(data.warning, /series/i);
  assert.equal(data.providers.find(p => p.id === portal.id).status, 'partial');
  const refreshed = await request('refresh', { providerId: portal.id });
  assert.equal(refreshed.data.provider.status, 'partial');
  assert.match(refreshed.data.warning, /series/i);
});

test('provider authentication failures are distinct from expiration of a TVVIDAA session', async () => {
  const { request } = setup([portal], async () => { throw new Error('PROVIDER_AUTH_FAILED'); });
  const failed = await request('refresh', { providerId: portal.id });
  assert.equal(failed.code, 503);
  assert.equal(failed.data.errorCode, 'PROVIDER_AUTH_FAILED');
  const result = await request('catalog', { section: 'movies', provider: portal.id });
  assert.match(result.data.warning, /acceso/i);
  assert.equal(result.data.providers.find(p => p.id === portal.id).status, 'auth_failed');
});

test('the portal is optional and its absence never hides the existing private list', async () => {
  const list = '#EXTM3U\n#EXTINF:-1 group-title="Cine",Cine\nhttps://video.example/movie/a/b/1.mp4\n' +
    '#EXTINF:-1 group-title="Series",Serie S01E01\nhttps://video.example/series/a/b/2.mp4\n';
  const { request } = setup([], async () => list, { M3U_URL: 'https://list.example/get?token=local-only-key' });
  const { data } = await request('catalog', { section: 'videoteca' });
  assert.deepEqual(data.items.map(i => i.type), ['movie', 'series']);
  assert.ok(data.items.every(i => i.providerId === 'existing_private_m3u'));
  assert.equal(data.providers.find(p => p.id === portal.id).status, 'not_configured');
  assert.equal(data.providers.find(p => p.id === 'existing_private_m3u').status, 'connected');
});

test('the first home page contains movies and series even when one source has many more movies', async () => {
  const { request } = setup([json], async () => JSON.stringify({
    movies: Array.from({ length: 60 }, (_, i) => ({ id: 'm' + i, title: 'Cine ' + i })),
    series: [{ id: 's', title: 'Serie' }]
  }));
  const first = await request('catalog', { section: 'home', pageSize: '48' });
  const next = await request('catalog', { section: 'home', page: '2', pageSize: '48' });
  assert.ok(first.data.items.some(i => i.type === 'series'));
  assert.equal(new Set([...first.data.items, ...next.data.items].map(i => i.id)).size, 61);
  assert.equal(first.data.warning, '');
});

test('invalid responses are never reported as a successful empty catalog and recover after refresh', async () => {
  let available = false;
  const { request } = setup([portal], async () => JSON.stringify({
    returnValue: true, items: available ? [] : [{ status: 'sensitive-response' }]
  }));
  const failed = await request('catalog', { section: 'movies' });
  assert.equal(failed.data.providers.find(p => p.id === portal.id).status, 'unavailable');
  available = true;
  const refreshed = await request('refresh', { providerId: portal.id });
  assert.equal(refreshed.data.provider.status, 'connected');
  assert.match(refreshed.data.message, /0 películas y 0 series/);
});

test('duplicate provider IDs are both rejected, leaving unrelated sources active', async () => {
  const { providers } = setup([portal, { ...portal }, json]);
  assert.equal(providers.filter(p => p.id === portal.id && p.configured).length, 0);
  assert.ok(providers.some(p => p.id === json.id && p.configured));
  assert.ok(providers.some(p => p.status === 'invalid_config' && p.message.includes('(1, 2)')));
});

test('a server without a source returns an actionable message and makes no upstream calls', async () => {
  let calls = 0;
  const { request } = setup([], async () => { calls++; });
  for (const section of ['home', 'movies', 'series', 'videoteca']) {
    const result = await request('catalog', { section });
    assert.equal(result.data.total, 0);
    assert.match(result.data.warning, /No hay una fuente/);
  }
  assert.equal(calls, 0);
});
