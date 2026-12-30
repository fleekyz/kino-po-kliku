import './kino.js';

// Library operations are applied in a single IndexedDB transaction, including reads
// of the previous state. No query, original URL or remote image is persisted.
export const Library = (() => {
  function card(item) {
    if (!item || !Kino.target(item)) throw Error('Invalid card');
    const result = {type:item.type, id:String(item.id)};
    if (typeof item.title === 'string') result.title = item.title.trim().slice(0,200);
    if (typeof item.years === 'string' && /^\d{4}(?:–\d{4})?$/.test(item.years)) result.years = item.years;
    if (typeof item.rating === 'string' && /^(?:[0-9]\.\d|10\.0)$/.test(item.rating)) result.rating = item.rating;
    return result;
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
    // A page button can only report its own card, never read or manage the lists.
    if (sender.frameId !== 0 || message.action !== 'visit' ||
        !/^https:\/\/(?:www\.)?kinopoisk\.ru\//.test(sender.url)) return null;
    const current = Kino.parseLink(sender.url);
    if (!current || !message.item || Kino.target(current) !== Kino.target(message.item)) return null;
    return {message:{action:'visit', item:{...current, title:Kino.cardTitle(message.item.title)}}, popup:false};
  }

  return {apply, authorize};
})();
