// TVVIDAA's read-only catalog. No portal identifiers, sessions or playback links.
(function (root) {
  'use strict';
  var labels = { movie: 'Película', series: 'Serie', trailer: 'Avance' };
  var months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  function normalized(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function element(tag, cls, value) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (value != null) el.textContent = value;
    return el;
  }
  function button(cls, label, action) {
    var el = element('button', cls, label);
    el.type = 'button';
    el.addEventListener('click', action);
    return el;
  }
  function empty(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function termsMatch(haystack, terms) {
    return terms.every(function (term) { return haystack.indexOf(term) !== -1; });
  }
  function searchTitle(item) {
    return item.type === 'series' ? item.title.replace(/\s+(?:T|S|Temporada\s*)\d+\s*$/i, '').trim() : item.title;
  }
  function mount(container, data, options) {
    options = options || {};
    var current = 'all', limit = 24, opener, matches = [], counts = { all: data.items.length, movie: 0, series: 0, trailer: 0 };
    var genres = [], entries = data.items.map(function (item, index) {
      counts[item.type]++;
      item.genres.forEach(function (g) { if (genres.indexOf(g) < 0) genres.push(g); });
      var title = normalized(item.title);
      return { item: item, index: index, title: title, fields: title + ' ' + normalized(item.genres.join(' ') + ' ' + item.synopsis) };
    });
    genres.sort(function (a, b) { return a.localeCompare(b, 'es'); });
    empty(container);
    var app = element('section', 'ref-app');
    container.appendChild(app);
    var heading = element('header', 'ref-intro'), date = data.date.split('-');
    var dateLabel = Number(date[2]) + ' de ' + months[Number(date[1]) - 1] + ' de ' + date[0];
    heading.appendChild(element('h1', '', 'Catálogo Xuper'));
    heading.appendChild(element('p', '', 'Copia del ' + dateLabel + ' · ' +
      (options.lookup ? 'Busca la señal de cada título en tus proveedores.' : 'Consulta sin conexión. Incluye fichas, sin video.')));
    app.appendChild(heading);
    var form = element('form', 'ref-search');
    form.setAttribute('role', 'search');
    var input = element('input');
    input.id = 'ref-query'; input.type = 'search'; input.maxLength = 120;
    input.autocomplete = 'off'; input.placeholder = 'Buscar título, género o sinopsis';
    input.setAttribute('aria-label', 'Buscar en el catálogo Xuper');
    var genre = element('select');
    genre.setAttribute('aria-label', 'Filtrar por género');
    var all = element('option', '', 'Todos los géneros'); all.value = ''; genre.appendChild(all);
    genres.forEach(function (g) { genre.appendChild(element('option', '', g)); });
    form.appendChild(input); form.appendChild(genre);
    form.appendChild(button('ref-clear', 'Limpiar', function () {
      input.value = ''; genre.value = ''; current = 'all'; filter(); input.focus();
    }));
    app.appendChild(form);
    var filters = element('div', 'ref-tabs');
    filters.setAttribute('role', 'group'); filters.setAttribute('aria-label', 'Tipo de contenido');
    var tabs = {};
    [['all', 'Todo'], ['movie', 'Películas'], ['series', 'Series'], ['trailer', 'Avances']].forEach(function (pair) {
      var key = pair[0], tab = button('', pair[1], function () { current = key; filter(); });
      tab.appendChild(element('span', '', counts[key])); tabs[key] = tab; filters.appendChild(tab);
    });
    app.appendChild(filters);
    var status = element('p', 'ref-status');
    status.setAttribute('role', 'status'); app.appendChild(status);
    var grid = element('div', 'ref-grid'); app.appendChild(grid);
    var more = button('ref-more', 'Ver más títulos', function () { appendPage(true); });
    app.appendChild(more);
    var overlay = element('section', 'ref-overlay'); overlay.id = 'ref-sheet'; overlay.hidden = true;
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-labelledby', 'ref-title');
    app.appendChild(overlay);
    function close() {
      if (overlay.hidden) return;
      overlay.hidden = true;
      empty(overlay);
      if (opener && document.contains(opener)) opener.focus();
    }
    function show(entry, source) {
      opener = source;
      var item = entry.item;
      empty(overlay);
      var sheet = element('div', 'ref-panel ref-color-' + entry.index % 6);
      var back = button('ref-dismiss', 'Volver', close);
      var head = element('div', 'ref-panel-head');
      head.appendChild(element('span', 'ref-kind', labels[item.type])); head.appendChild(back);
      sheet.appendChild(head);
      var title = element('h2', '', item.title); title.id = 'ref-title'; sheet.appendChild(title);
      var meta = item.genres.slice();
      if (item.minutes) meta.push(item.minutes + ' min');
      if (item.score) meta.push(item.score.toFixed(1).replace('.', ',') + ' / 10');
      sheet.appendChild(element('p', 'ref-meta', meta.join(' · ')));
      sheet.appendChild(element('p', 'ref-body', item.synopsis || 'Esta ficha no incluye sinopsis.'));
      var note = element('p', 'ref-caption', 'Catálogo del ' + dateLabel + '. Esta copia solo contiene información de los títulos.');
      sheet.appendChild(note);
      if (options.lookup && item.type !== 'trailer') {
        var results = element('div', 'ref-matches'); results.setAttribute('aria-live', 'polite');
        var find = button('ref-primary', 'Buscar en mis proveedores', function () {
          find.disabled = true;
          results.textContent = 'Buscando coincidencias…';
          options.lookup(searchTitle(item), item.type).then(function (rows) {
            if (!document.contains(sheet)) return;
            find.disabled = false;
            empty(results);
            if (!rows.length) {
              results.textContent = 'No encontramos coincidencias en las fuentes disponibles de TVVIDAA.';
              return;
            }
            results.appendChild(element('p', '', 'Elige una ficha para comprobar la reproducción con ese proveedor.'));
            rows.forEach(function (row) {
              var choice = button('ref-choice', row.title, function () { close(); options.select(row); });
              choice.appendChild(element('span', '', options.providerName(row.providerId))); results.appendChild(choice);
            });
            results.querySelector('button').focus();
          }).catch(function () {
            find.disabled = false; results.textContent = 'No se pudieron consultar los proveedores. Inténtalo de nuevo.';
          });
        });
        sheet.appendChild(find); sheet.appendChild(results);
      }
      overlay.appendChild(sheet);
      overlay.hidden = false; back.focus();
    }
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    function renderCard(entry) {
      var item = entry.item, card = button('ref-card ref-color-' + entry.index % 6, '', function () { show(entry, card); });
      var top = element('span', 'ref-card-top'); top.appendChild(element('span', 'ref-kind', labels[item.type]));
      if (item.score) top.appendChild(element('span', 'ref-rating', '★ ' + item.score.toFixed(1).replace('.', ',')));
      card.appendChild(top);
      card.appendChild(element('strong', '', item.title));
      var detail = item.genres.slice(0, 2);
      if (item.minutes) detail.push(item.minutes + ' min');
      card.appendChild(element('span', 'ref-genre', detail.join(' · ') || 'Ver ficha'));
      return card;
    }
    function appendPage(restore) {
      var start = grid.childElementCount;
      matches.slice(start, start + limit).forEach(function (entry) { grid.appendChild(renderCard(entry)); });
      more.hidden = grid.childElementCount >= matches.length;
      if (!matches.length) status.textContent = 'Sin coincidencias. Prueba con menos palabras o cambia el género.';
      else status.textContent = matches.length === 1 ? '1 título' : matches.length + ' títulos';
      if (restore && grid.children[start]) grid.children[start].focus();
    }
    function filter() {
      var q = normalized(input.value), words = q.split(' '), primary = [], partial = [], other = [];
      Object.keys(tabs).forEach(function (key) { tabs[key].setAttribute('aria-pressed', String(current === key)); });
      entries.forEach(function (entry) {
        var item = entry.item;
        if ((current !== 'all' && current !== item.type) || (genre.value && item.genres.indexOf(genre.value) < 0)) return;
        if (!q || entry.title === q) primary.push(entry);
        else if (termsMatch(entry.title, words)) partial.push(entry);
        else if (termsMatch(entry.fields, words)) other.push(entry);
      });
      matches = primary.concat(partial, other); empty(grid); appendPage(false);
    }
    input.addEventListener('input', filter); genre.addEventListener('change', filter);
    form.addEventListener('submit', function (e) { e.preventDefault(); if (grid.firstChild) grid.firstChild.focus(); });
    app.addEventListener('keydown', function (e) {
      if (overlay.hidden) return;
      if (e.key === 'Escape' || e.keyCode === 461 || e.keyCode === 10009 || e.keyCode === 8) {
        e.preventDefault(); e.stopPropagation(); close();
      }
      if (e.key === 'Tab') {
        var buttons = overlay.querySelectorAll('button:not([disabled])');
        if (buttons.length && document.activeElement === buttons[e.shiftKey ? 0 : buttons.length - 1]) {
          e.preventDefault(); e.stopPropagation(); buttons[e.shiftKey ? buttons.length - 1 : 0].focus();
        }
      }
    });
    filter();
    return { close: close, focusSearch: function () { input.focus(); } };
  }
  root.TVReference = { mount: mount };
})(window);
