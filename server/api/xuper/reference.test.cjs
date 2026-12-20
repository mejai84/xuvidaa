'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createReference, cleanIndex, parseIndex } = require('../../providers/xuper/reference.cjs');
const { createXuperApi } = require('./index.cjs');

const fixture = { generatedAt: '2026-10-27T00:30:02.105Z', items: [
  { title: 'Luna, sol', type: 'movie', score: '7.5', duration: '01:37:00', genres: ['Adventure'],
    id: 'origin-id', streamUrl: 'https://video.example/test', poster: 'https://example.com/poster.jpg', headers: { Cookie: 'private' } },
  { title: 'Isla T2', type: 'teleplay', synopsis: 'El mar', episodes: [{ id: 'hidden' }] },
  { title: 'Verano', type: 'trailer' },
  { title: 'Excluded', type: 'live' }
] };

async function request(handler, action, params = {}) {
  const res = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
  await handler({ method: 'GET', query: { action, ...params } }, res);
  return res;
}

test('the dated collection is metadata only, with no IDs or links that could become a media source', async () => {
  const data = cleanIndex(fixture);
  assert.equal(data.date, '2026-10-27');
  assert.equal(data.catalogOnly, true);
  assert.deepEqual(data.items.map(x => x.type), ['movie', 'series', 'trailer']);
  assert.deepEqual(data.items[0], { title: 'Luna, sol', type: 'movie', genres: ['Aventura'], score: 7.5, minutes: 97, synopsis: '' });
  assert.doesNotMatch(JSON.stringify(data), /origin-id|https:|Cookie|private|hidden/);
  let calls = 0;
  const app = createXuperApi({ providers: [], reference: async () => { calls++; return data; } });
  await request(app, 'bootstrap');
  await request(app, 'catalog', { section: 'home' });
  assert.equal(calls, 0);
  const result = await request(app, 'reference');
  assert.deepEqual(result.body.items, data.items);
  assert.equal(calls, 1);
  assert.equal((await request(app, 'resolve', { providerId: 'reference', id: 'origin-id' })).code, 404);
});

test('the reference importer pins its source, coalesces failures and never executes the response', async () => {
  let time = 0, calls = 0;
  const bad = 'window.XUPERTV_PORTAL={};throw new Error("not data")';
  assert.throws(() => parseIndex(bad), /INVALID_REFERENCE/);
  const load = createReference(async (url, options) => {
    calls++;
    assert.equal(new URL(url).host, 'raw.githubusercontent.com');
    assert.deepEqual(options.allowedHosts, ['raw.githubusercontent.com']);
    assert.equal(options.headers, undefined);
    return bad;
  }, () => time, async () => null);
  await Promise.all([assert.rejects(load(), /REFERENCE_UNAVAILABLE/), assert.rejects(load(), /REFERENCE_UNAVAILABLE/)]);
  const app = createXuperApi({ providers: [], reference: load });
  const failed = await request(app, 'reference', { url: 'https://different.example' });
  assert.equal(failed.code, 503);
  assert.doesNotMatch(JSON.stringify(failed.body), /not data|XUPERTV_PORTAL/);
  assert.equal(calls, 1);
  time += 30001;
  await assert.rejects(load(), /REFERENCE_UNAVAILABLE/);
  assert.equal(calls, 2);
});

test('a damaged private index is rejected without falling back to an external request', async () => {
  let reads = 0, external = 0;
  const load = createReference(async () => { external++; }, Date.now, async () => {
    reads++;
    return Buffer.from(JSON.stringify({ ...cleanIndex(fixture), privateData: 'do not serve' }));
  });
  const app = createXuperApi({ providers: [], reference: load });
  const responses = await Promise.all([request(app, 'reference'), request(app, 'reference')]);
  for (const result of responses) {
    assert.equal(result.code, 503);
    assert.doesNotMatch(JSON.stringify(result.body), /do not serve|INVALID_SNAPSHOT/);
  }
  assert.equal(reads, 1);
  assert.equal(external, 0);
});

test('search understands punctuation, accents, word order and year and ranks exact titles first', async () => {
  const source = { id: 'library', configured: true, name: 'Local', sections: ['movies'],
    load: async () => ({ movies: [{ id: 's', title: 'Otro', synopsis: 'Una historia de María y del río.' },
      { id: 'm', title: 'María, el río', year: '2023' }, { id: 'n', title: 'Luna' }] }) };
  const app = createXuperApi({ providers: [source] });
  const query = async q => (await request(app, 'catalog', { q, section: 'movies' })).body.items.map(x => x.id);
  assert.deepEqual(await query('maria el rio'), ['m']);
  assert.deepEqual(await query('RIO maria'), ['m', 's']);
  assert.deepEqual(await query('2023 MARÍA'), ['m']);
});

test('a paged source keeps its second page alongside a longer private M3U list', async () => {
  const source = { id: 'library', name: 'Local', configured: true, sections: ['movies'],
    load: async () => ({ movies: ['A', 'B', 'C'].map(id => ({ id, type: 'movie', title: id })) }) };
  const remote = { ...source, id: 'remote', load: async (_, { page }) => ({
    movies: [{ id: 'r' + page, type: 'movie', title: 'Otro' }], pagination: { total: 2, page, pageSize: 1, hasMore: page < 2 }
  }) };
  const app = createXuperApi({ providers: [source, remote] });
  const get = async page => (await request(app, 'catalog', { section: 'movies', page, pageSize: '2' })).body;
  const a = await get('1'), b = await get('2');
  assert.equal(a.total, 5);
  assert.equal(b.hasMore, false);
  assert.deepEqual(a.items.concat(b.items).map(row => row.id).sort(), ['A', 'B', 'C', 'r1', 'r2']);
});

test('a provider can return a translated title matching an alternate search name', async () => {
  const source = { id: 'authorized', configured: true, sections: ['movies'], name: 'Proveedor',
    load: async () => ({ searchApplied: true, movies: [{ id: 'a', type: 'movie', title: 'La isla' }] }) };
  const app = createXuperApi({ providers: [source] });
  const response = await request(app, 'catalog', { q: 'The island', section: 'movies' });
  assert.equal(response.body.items[0].title, 'La isla');
});
