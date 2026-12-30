'use strict';

globalThis.Kino = (() => {
  function key({type, id}) {
    if (!['series','film'].includes(type) ||
        !(typeof id === 'string' || Number.isSafeInteger(id)) ||
        !/^[1-9]\d{0,14}$/.test(id)) return null;
    return type + '/' + id;
  }

  function target(item) {
    const path = item && key(item);
    return path ? 'https://www.kinokino.vip/' + path + '/' : null;
  }

  function parseLink(value) {
    if (!value) return null;
    try {
      const url = new URL(value.trim().replace(/^\/\//, 'https://')
        .replace(/^(?=(?:(?:www|m)\.)?kinopoisk\.ru\/)/i, 'https://'));
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port ||
          !/^(?:(?:www|m)\.)?kinopoisk\.ru$/.test(url.hostname)) return null;
      const match = url.pathname.match(/^\/(film|series)\/([1-9]\d{0,14})(?:\/|$)/);
      return match && {type: match[1], id: match[2]};
    } catch { return null; }
  }

  function isTitle(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 150) return false;
    const text = value.trim().normalize('NFKC');
    // Pasted paths and query parameters can contain private tokens.
    if (/^(?:[./]*\/|\?\S)|[?#&][^\s?#&=]+=/.test(text)) return false;
    return !/\/\/|\\|@|^(?:https?|mailto|tel|file|data|javascript|ftp|blob|chrome|magnet):/i.test(text) &&
      !/^[a-z][a-z0-9+.-]*:\S/i.test(text) &&
      !/(?:^|[^\p{L}\d-])(?:(?:[\p{L}\d-]+\.)+(?:[\p{L}]{2,}|xn--[a-z\d-]+)|(?:\d+\.){3}\d+|localhost|\[[\da-f:]+\])(?=[:/?#\s)\]>"'»]|$)/iu.test(text);
  }

  function posterUrl(value) {
    // Take only the image identifier. Never use a host or query supplied by search results.
    if (typeof value !== 'string' || value.length > 512) return null;
    const match = value.match(/^(?:https:)?\/\/[a-z0-9.-]+(\/get-kinopoisk-image\/\d{1,15}\/[a-zA-Z0-9_-]{1,128})(?:\/[a-zA-Z0-9_-]{1,32})?\/?$/);
    return match ? 'https://avatars.mds.yandex.net' + match[1] + '/100x150' : null;
  }

  function loadPoster(url) {
    return new Promise(resolve => {
      if (!url || posterUrl(url) !== url) return resolve(null);
      const image = new Image();
      image.alt = '';
      image.crossOrigin = 'anonymous';
      image.referrerPolicy = 'no-referrer';
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = url;
    });
  }

  function thumbnail(image) {
    if (!image?.naturalWidth || !image.naturalHeight) return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 100;
      canvas.height = 150;
      canvas.getContext('2d').drawImage(image, 0, 0, 100, 150);
      const data = canvas.toDataURL('image/webp', 0.85);
      return data.startsWith('data:image/webp;base64,') ? data.split(',')[1] : null;
    } catch { return null; }
  }

  function missingFields(saved, item) {
    return ['title','years','rating'].filter(field => !saved[field] && item[field]);
  }

  function appendCards(records, items) {
    const seen = new Set(records.map(key));
    const first = records.length;
    for (const item of items) {
      const id = item && key(item);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      records.push({...item, id:String(item.id)});
    }
    return first;
  }

  function suggestions(json) {
    const top = json?.suggest?.top;
    if (!top) {
      if (json?.suggest && top === null) return [];
      throw Error('Нет данных поиска');
    }
    const movies = Array.isArray(top.movies) ? top.movies.slice(0, 50) : [];
    const items = [top.topResult?.global, ...movies.map(x => x?.movie)];
    const cards = [];
    for (const item of items) {
      const card = typeof item?.url === 'string' ? parseLink(item.url) : null;
      const type = card && card.id === String(item.id) ? card.type :
        item?.__typename === 'Film' ? 'film' :
        ['TvSeries','TvShow','MiniSeries'].includes(item?.__typename) ? 'series' : null;
      const title = item?.title?.russian || item?.title?.original;
      if (!type || typeof title !== 'string') continue;
      const range = item.releaseYears?.[0];
      const year = range?.start || item.productionYear;
      const end = range?.end;
      const rating = item.rating?.kinopoisk;
      cards.push({
        type, id:item.id, title,
        poster: posterUrl(item.gallery?.posters?.kpVertical?.avatarsUrl ?? item.gallery?.posters?.vertical?.avatarsUrl),
        years: year ? String(year) + (end && end !== year ? '–' + end : '') : '',
        rating: rating?.isActive && Number.isFinite(rating.value) ? rating.value.toFixed(1) : ''
      });
    }
    const results = [];
    appendCards(results, cards);
    return results;
  }

  async function search(query, signal) {
    if (!isTitle(query)) throw Error('Нужно название фильма или сериала');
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

  return {parseLink, isTitle, key, target, missingFields, appendCards, suggestions, search,
    cardTitle, posterUrl, loadPoster, thumbnail};
})();
