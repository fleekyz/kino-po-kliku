'use strict';

globalThis.Kino = (() => {
  function key(item) {
    if (!item) return null;
    const {type,id} = item;
    if (!['series','film'].includes(type) ||
        !(typeof id === 'string' || Number.isSafeInteger(id)) ||
        !/^[1-9]\d{0,14}$/.test(id)) return null;
    return type + '/' + id;
  }

  const kinoHosts = ['kinokino.vip','kinokino.red','brogiro.lat'];
  const sites = [
    {id:'lordfilm', name:'LordFilm', host:'303.lordfilm64.com', action:'Найти на LordFilm'},
    {id:'mirror', name:'LordFilm', host:'rm.lordfilm5.pro', action:'Найти на LordFilm'},
    {id:'kinokino', name:'KinoKino', host:kinoHosts[0], action:'Открыть на KinoKino'}
  ];

  function lordQuery(item) {
    // LordFilm also matches parts of longer IDs. Prefer a title for short numbers.
    const id = String(item.id);
    if (id.length >= 6) return id;
    const title = cardTitle(item.title).replace(/\s+\((?:фильм|сериал|мини-сериал|мультсериал|мультфильм|аниме|\d{4})(?=[\s,)]).*$/iu,'').trim();
    return title.length >= 3 && isTitle(title) ? title : null;
  }

  function target(item, siteId, checkedHost) {
    const path = key(item);
    const site = sites.find(s => s.id === siteId);
    if (!path || !site) return null;
    const host = site.id === 'kinokino' && kinoHosts.includes(checkedHost) ? checkedHost : site.host;
    const origin = 'https://' + host;
    if (site.id === 'kinokino') return origin + '/' + path + '/';
    const url = new URL('/index.php?do=search&subaction=search',origin);
    url.searchParams.set('story',lordQuery(item) || item.id);
    return url.href;
  }

  async function navigate({item,site,host,sourceTab,allowShort}) {
    const url = target(item,site,host);
    if (!url) return {error:'invalid'};
    if (site !== 'kinokino' && !allowShort && !lordQuery(item)) return {error:'short'};
    if (sourceTab) {
      const tab = await chrome.tabs.get(sourceTab.id);
      if (tab.pendingUrl || !tab.url || tab.url !== sourceTab.url ||
          key(parseLink(tab.url)) !== key(item)) return {error:'changed'};
      await chrome.tabs.update(tab.id, {url});
    } else await chrome.tabs.create({url});
    return {ok:true};
  }

  function preferences(raw) {
    const theme = ['light','dark'].includes(raw.theme) ? raw.theme : 'auto';
    const only = ['kinokino','lordfilm'].includes(raw.only) ? raw.only : 'both';
    // Older builds stored the chosen LordFilm address in "site".
    const lord = raw.site === 'mirror' || (raw.site !== 'lordfilm' && raw.lord === 'mirror') ? 'mirror' : 'lordfilm';
    const enabled = [];
    if (only !== 'lordfilm') enabled.push(sites.find(s => s.id === 'kinokino'));
    if (only !== 'kinokino') enabled.push(sites.find(s => s.id === lord));
    const primary = enabled.find(s => s.id === raw.site) || enabled[0];
    return {theme,only,lord,enabled,primary};
  }

  async function bindSettings(root, privateWindow, notice, render) {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const keys = ['site','only','lord','theme'];
    let values;
    let prefs;
    function applyTheme() {
      root.setAttribute('data-theme',prefs.theme === 'auto' ? (media.matches ? 'light' : 'dark') : prefs.theme);
    }
    function show(raw, warning = '') {
      const next = preferences(raw);
      if (prefs && prefs.theme === next.theme && prefs.only === next.only &&
          prefs.lord === next.lord && prefs.primary === next.primary && notice.textContent === warning) return;
      prefs = next;
      notice.textContent = warning;
      applyTheme();
      render(prefs,change);
    }
    async function change(patch) {
      if (!privateWindow && !values) {
        values = await chrome.storage.local.get(keys).catch(() => null);
        if (values) show(values);
      }
      const raw = {...prefs,site:prefs.primary.id,...patch};
      show(raw);
      if (privateWindow) return;
      // Only a provider change can require moving the default to a visible site.
      if (!values) {
        notice.textContent = 'Не удалось прочитать настройки. Изменения временные.';
        return;
      }
      if (patch.only && prefs.primary.id !== raw.site) patch.site = prefs.primary.id;
      try { await chrome.storage.local.set(patch); }
      catch {
        notice.textContent = 'Не удалось сохранить настройки. Изменения временные.';
      }
    }
    if (privateWindow) show({});
    else {
      values = await chrome.storage.local.get(keys).catch(() => null);
      show(values || {}, values ? '' : 'Не удалось прочитать настройки. Используются исходные значения.');
      chrome.storage.local.onChanged.addListener(changes => {
        if (!values || !keys.some(key => changes[key])) return;
        for (const key of keys) if (changes[key]) values[key] = changes[key].newValue;
        show(values);
      });
    }
    media.addEventListener('change',applyTheme);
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

  const checkPermission = {origins:kinoHosts.map(host => 'https://' + host + '/*')};
  return {parseLink, isTitle, key, target, lordQuery, navigate, preferences, bindSettings, kinoHosts, checkPermission, missingFields, appendCards, suggestions, search,
    cardTitle, posterUrl, loadPoster, thumbnail};
})();
