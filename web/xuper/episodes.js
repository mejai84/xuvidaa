/* Helpers shared by Xuper Premium's TV, desktop and mobile episode selector.
 * Operates only on catalog metadata; never handles media URLs or credentials.
 */
(function (root, factory) {
  'use strict';
  var helpers = factory();
  if (typeof module === 'object' && module.exports) module.exports = helpers;
  if (root) root.XuperEpisodes = helpers;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  function listEpisodes(seasons) {
    if (!Array.isArray(seasons)) return [];
    var entries = [], used = Object.create(null);
    seasons.slice(0, 200).forEach(function (season, seasonIndex) {
      if (!season || !Array.isArray(season.episodes)) return;
      var name = String(season.title || ('Temporada ' + (season.number || seasonIndex + 1))).slice(0, 100);
      season.episodes.slice(0, 500).forEach(function (episode, index) {
        if (!episode || typeof episode.id !== 'string' || !episode.id || episode.id.length > 256 || used[episode.id]) return;
        used[episode.id] = true;
        entries.push({
          id: episode.id,
          title: String(episode.title || ('Episodio ' + (episode.number || index + 1))).slice(0, 220),
          number: Number(episode.number) > 0 ? Number(episode.number) : index + 1,
          seasonTitle: name,
          seasonIndex: seasonIndex,
          playbackRestriction: episode.playbackRestriction && ['CATALOG_ONLY', 'UNSUPPORTED_FORMAT'].indexOf(episode.playbackRestriction.code) !== -1
            ? { code: episode.playbackRestriction.code, message: String(episode.playbackRestriction.message || '').slice(0, 700) } : null
        });
      });
    });
    return entries;
  }
  function adjacentEpisode(seasons, currentId, direction) {
    if (direction !== 1 && direction !== -1) return null;
    var episodes = listEpisodes(seasons);
    for (var i = 0; i < episodes.length; i++) {
      if (episodes[i].id === currentId) return episodes[i + direction] || null;
    }
    return null;
  }
  // A history entry must still exist under this provider and this series.
  function startEpisode(seasons, series, history, selected) {
    var entries = listEpisodes(seasons), records = Array.isArray(history) ? history : [];
    if (selected) records = [selected].concat(records);
    for (var i = 0; i < records.length; i++) {
      var record = records[i];
      if (!record || record.parentId !== series.id || record.providerId !== series.providerId) continue;
      for (var j = 0; j < entries.length; j++) {
        if (entries[j].id !== record.id) continue;
        if (record.duration && record.position >= record.duration - 15 && entries[j + 1]) return entries[j + 1];
        return entries[j];
      }
    }
    return entries[0] || null;
  }
  return { listEpisodes: listEpisodes, adjacentEpisode: adjacentEpisode, startEpisode: startEpisode };
});
