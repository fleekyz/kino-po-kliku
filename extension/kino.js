'use strict';

globalThis.Kino = (() => {
  function target({type, id}) {
    if (!['series','film'].includes(type) ||
        !(typeof id === 'string' || Number.isSafeInteger(id)) ||
        !/^[1-9]\d{0,14}$/.test(id)) return null;
    return 'https://www.kinokino.vip/' + type + '/' + id + '/';
  }

  function parseLink(value) {
    if (!value) return null;
    try {
      const url = new URL(value.replace(/^(?=(?:(?:www|m)\.)?kinopoisk\.ru\/)/i, 'https://'));
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port ||
          !/^(?:(?:www|m)\.)?kinopoisk\.ru$/.test(url.hostname)) return null;
      const match = url.pathname.match(/^\/(film|series)\/([1-9]\d{0,14})(?:\/|$)/);
      return match && {type: match[1], id: match[2]};
    } catch { return null; }
  }

  function posterUrl(value) {
    // Take only the image identifier. Never use a host or query supplied by search results.
    if (typeof value !== 'string' || value.length > 512) return null;
    const match = value.match(/^(?:https:)?\/\/[a-z0-9.-]+(\/get-kinopoisk-image\/\d{1,15}\/[a-zA-Z0-9_-]{1,128})\/?$/);
    return match ? 'https://avatars.mds.yandex.net' + match[1] + '/100x150' : null;
  }

  function suggestions(json) {
    const top = json?.suggest?.top;
    if (!top) {
      if (json?.suggest && top === null) return [];
      throw Error('Нет данных поиска');
    }
    const movies = Array.isArray(top.movies) ? top.movies.slice(0, 50) : [];
    const items = [top.topResult?.global, ...movies.map(x => x?.movie)];
    const seen = new Set();
    const results = [];
    for (const item of items) {
      const card = typeof item?.url === 'string' ? parseLink(item.url) : null;
      const type = card && card.id === String(item.id) ? card.type :
        item?.__typename === 'Film' ? 'film' :
        ['TvSeries','TvShow','MiniSeries'].includes(item?.__typename) ? 'series' : null;
      const title = item?.title?.russian || item?.title?.original;
      if (!type || typeof title !== 'string' || !target({type,id:item.id}) || seen.has(item.id)) continue;
      seen.add(item.id);
      const range = item.releaseYears?.[0];
      const year = range?.start || item.productionYear;
      const end = range?.end;
      const rating = item.rating?.kinopoisk;
      results.push({
        type, id: String(item.id), title,
        poster: posterUrl(item.gallery?.posters?.kpVertical?.avatarsUrl ?? item.gallery?.posters?.vertical?.avatarsUrl),
        years: year ? String(year) + (end && end !== year ? '–' + end : '') : '',
        rating: rating?.isActive && Number.isFinite(rating.value) ? rating.value.toFixed(1) : ''
      });
    }
    return results;
  }

  async function search(query, signal) {
    const url = new URL('https://www.kinopoisk.ru/api/suggest/v2/');
    url.searchParams.set('query', query);
    const response = await fetch(url, {
      signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      headers: {'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest'}
    });
    if (!response.ok) throw Error('HTTP ' + response.status);
    return suggestions(await response.json());
  }

  function cardTitle(text) {
    if (typeof text !== 'string') return '';
    return text.split(/\s+(?:[—–|-]\s+)?(?:Кинопоиск|Kinopoisk)\s*$/i)[0]
      .replace(/\s+—\s+(?:смотреть|трейлер|описание).*$/i, '')
      .replace(/\s+/g,' ').trim().slice(0,200);
  }

  return {parseLink, target, suggestions, search, cardTitle};
})();
