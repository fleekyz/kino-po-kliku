import './kino.js';

// Library operations are applied in a single IndexedDB transaction, including reads
// of the previous state. The separate thumbnail store never contains remote URLs.
export const Library = (() => {
  function keys(state) {
    return new Set([...(state?.favorites ?? []), ...(state?.history ?? [])].map(Kino.key));
  }

  function validThumbnail(value) {
    if (typeof value !== 'string' || value.length < 40 || value.length > 32768 || value.length % 4 ||
        !/^UklGR[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
    const header = atob(value.slice(0,40));
    if (header.length < 30) return false;
    const bytes = new DataView(Uint8Array.from(header, c => c.charCodeAt(0)).buffer);
    const length = value.length * 3 / 4 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
    if (bytes.getUint32(4,true) + 8 !== length || header.slice(8,15) !== 'WEBPVP8') return false;
    // Chrome can emit plain VP8 or VP8X with a colour profile.
    if (header[15] === 'X') return bytes.getUint32(16,true) === 10 &&
      (bytes.getUint8(20) & 2) === 0 && (bytes.getUint32(24,true) & 0xffffff) === 99 &&
      (bytes.getUint32(26,true) >>> 8) === 149;
    return header[15] === ' ' && bytes.getUint16(26,true) === 100 && bytes.getUint16(28,true) === 150;
  }

  function card(item) {
    if (!Kino.key(item)) throw Error('Invalid card');
    const result = {type:item.type, id:String(item.id)};
    if (typeof item.title === 'string') result.title = item.title.trim().slice(0,200);
    if (typeof item.years === 'string' && /^\d{4}(?:–\d{4})?$/.test(item.years)) result.years = item.years;
    if (typeof item.rating === 'string' && /^(?:[0-9]\.\d|10\.0)$/.test(item.rating)) result.rating = item.rating;
    return result;
  }

  function fillDetails(state, source) {
    const item = card(source);
    const key = Kino.key(item);
    let changed = false;
    for (const list of [state?.favorites, state?.history]) {
      const saved = list?.find(entry => Kino.key(entry) === key);
      if (!saved) continue;
      for (const field of Kino.missingFields(saved,item)) {
        saved[field] = item[field];
        changed = true;
      }
    }
    return changed;
  }

  function apply(state = {favorites:[], history:[]}, message, now = Date.now()) {
    switch (message.action) {
      case 'read': return state;
      case 'clear':
        state.history = [];
        return state;
      case 'visit': case 'save': case 'unsave': case 'forget': break;
      default: throw Error('Invalid operation');
    }
    const item = card(message.item);
    const matches = saved => saved.id === item.id && saved.type === item.type;
    const favorite = state.favorites.find(matches);
    const recent = state.history.find(matches);
    const details = {
      ...item, title:item.title || favorite?.title || recent?.title || '',
      years:item.years || favorite?.years || recent?.years || '',
      rating:item.rating || favorite?.rating || recent?.rating || ''
    };
    if (message.action === 'save' || message.action === 'unsave') {
      state.favorites = state.favorites.filter(saved => !matches(saved));
      if (message.action === 'save') state.favorites.unshift(details);
    } else {
      state.history = state.history.filter(saved => !matches(saved));
      if (message.action === 'visit') {
        state.history.unshift({...details, time:now});
        state.history.length = Math.min(state.history.length, 100);
        if (favorite) Object.assign(favorite, details);
      }
    }
    return state;
  }

  function authorize(message, sender, runtime) {
    if (sender.id !== runtime.id || !message || sender.tab?.incognito) return null;
    if (sender.url === runtime.getURL('popup.html')) return {message, popup:true};
    // A page can only open its own card in its own tab.
    // After pushState Chrome keeps the original document URL in sender.url.
    const origin = sender.url?.match(/^https:\/\/(?:www\.)?kinopoisk\.ru\//)?.[0];
    if (sender.frameId !== 0 || message.action !== 'open' || !origin ||
        !Number.isInteger(sender.tab?.id) || !sender.tab.url?.startsWith(origin) || sender.tab.pendingUrl) return null;
    const current = Kino.parseLink(sender.tab.url);
    if (!current || Kino.key(current) !== Kino.key(message.item)) return null;
    const visit = {action:'open', item:{...current, title:Kino.cardTitle(message.item.title)},
      site:message.site, allowShort:message.allowShort === true, sourceTab:{id:sender.tab.id,url:sender.tab.url}};
    if (message.item.poster && Kino.posterUrl(message.item.poster) === message.item.poster)
      visit.item.poster = message.item.poster;
    return {message:visit, popup:false};
  }

  return {apply, authorize, fillDetails, keys, validThumbnail};
})();
