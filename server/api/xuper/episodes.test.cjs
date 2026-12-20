'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { listEpisodes, adjacentEpisode } = require('../../../web/xuper/episodes.js');

const seasons = [
  { number: 1, episodes: [
    { id: 'e1', title: 'Inicio', number: 1 },
    { id: 'e2', title: 'Regreso', number: 2, playbackRestriction: { code: 'UNSUPPORTED_FORMAT', message: 'Se requiere HLS' } }
  ] },
  { number: 2, episodes: [{ id: 'e3', number: 1 }, { id: 'e4', title: 'Final' }] }
];

test('episode browser preserves the provider order across seasons', () => {
  const list = listEpisodes(seasons);
  assert.deepEqual(list.map((episode) => episode.id), ['e1', 'e2', 'e3', 'e4']);
  assert.deepEqual(list.map((episode) => episode.seasonIndex), [0, 0, 1, 1]);
  assert.equal(list[2].title, 'Episodio 1');
  assert.equal(list[1].playbackRestriction.code, 'UNSUPPORTED_FORMAT');
});

test('next and previous episodes cross season boundaries without wrapping', () => {
  assert.equal(adjacentEpisode(seasons, 'e2', 1).id, 'e3');
  assert.equal(adjacentEpisode(seasons, 'e3', -1).id, 'e2');
  assert.equal(adjacentEpisode(seasons, 'e1', -1), null);
  assert.equal(adjacentEpisode(seasons, 'e4', 1), null);
  assert.equal(adjacentEpisode(seasons, 'unknown', 1), null);
  assert.equal(adjacentEpisode(seasons, 'e1', 0), null);
});

test('malformed or duplicated episode identifiers cannot enter player selection', () => {
  const bad = [{ episodes: [
    { id: 'ok', title: 'Primero' }, { id: 'ok', title: 'Duplicado' },
    { id: '', title: 'Vacío' }, { title: 'Falta ID' }, { id: 'x'.repeat(257) }
  ] }, null, { episodes: 'invalid' }];
  assert.deepEqual(listEpisodes(bad).map((episode) => episode.id), ['ok']);
  assert.deepEqual(listEpisodes(null), []);
  assert.deepEqual(listEpisodes([null]), []);
});

test('series resume ignores stale entries and respects the provider and episode availability', () => {
  const { startEpisode } = require('../../../web/xuper/episodes.js');
  const show = { id: 'show', providerId: 'private' };
  const entry = { id: 'e3', parentId: 'show', providerId: 'private', position: 25, duration: 60 };
  assert.equal(startEpisode(seasons, show, [entry]).seasonIndex, 1);
  assert.equal(startEpisode(seasons, show, [{ ...entry, position: 56 }]).id, 'e4');
  assert.equal(startEpisode(seasons, show, [{ ...entry, providerId: 'other' }]).id, 'e1');
  assert.equal(startEpisode(seasons, show, [{ ...entry, id: 'deleted' }]).id, 'e1');
  assert.equal(startEpisode([], show, [entry]), null);
  const only = [{ episodes: [{ id: 'preview', playbackRestriction: { code: 'CATALOG_ONLY', message: 'Solo ficha' } }] }];
  assert.equal(startEpisode(only, show, []).playbackRestriction.code, 'CATALOG_ONLY');
});
