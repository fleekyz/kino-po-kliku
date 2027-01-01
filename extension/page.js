'use strict';

(() => {
  const host = document.createElement('span');
  host.id = 'kinokino-shortcut';
  const shadow = host.attachShadow({mode:'closed'});
  const css = document.createElement('style');
  css.textContent = `
    :host { all: initial; display: grid; grid-auto-flow: column; margin: 16px 0 0; width: fit-content; color-scheme: dark; }
    :host([data-floating]) { position: fixed; bottom: 24px; right: 24px; z-index: 9999; }
    button, label { display: inline-flex; height: 46px; align-items: center;
        border: none; cursor: pointer; white-space: nowrap;
        font: 600 15px/1 "Segoe UI", Arial, sans-serif;
        text-decoration: none; background: #1b1b20; color: white;
        transition: background .15s; }
    button { border-radius: 30px 0 0 30px; gap: 10px; padding: 0 15px 0 20px; }
    label { position: relative; border-radius: 0 30px 30px 0; width: 42px; justify-content: center; }
    label[hidden] { display: none; }
    button:has(+ label[hidden]) { border-radius: 30px; padding-right: 20px; }
    label::before { content: ''; position: absolute; left: 0; height: 22px; border-left: 1px solid; opacity: .25; }
    label::after { content: ''; width: 7px; height: 7px; margin: -4px 4px 0 0;
        border: solid currentColor; border-width: 0 2px 2px 0; transform: rotate(45deg); }
    select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
    [role=alert]:empty { display: none; }
    [role=alert] { grid-row: 2; grid-column: 1 / span 2; width: 0; min-width: 100%; box-sizing: border-box;
        margin-top: 6px; padding: 6px 12px; border-radius: 12px;
        background: #1b1b20; color: #ffe1a3; font: 13px/1.35 "Segoe UI", Arial, sans-serif; }
    button::before { content: ''; width: 14px; height: 16px; background: #c5f65b;
        clip-path: polygon(0 0,100% 50%,0 100%); }
    button:hover, label:hover { background: #34343b; }
    :host([data-theme=light]) { color-scheme: light; }
    :host([data-theme=light]) :is(button,label) { background: #c5f65b; color: #191b15; }
    :host([data-theme=light]) button::before { background: currentColor; }
    :host([data-theme=light]) :is(button,label):hover { background: #d3ff72; }
    button:active { transform: translateY(1px); }
    button:focus-visible, label:focus-within { outline: 3px solid #769f12; outline-offset: 3px; }
  `;
  const button = document.createElement('button');
  button.type = 'button';
  const label = document.createElement('label');
  const select = document.createElement('select');
  select.setAttribute('aria-label','Где открыть фильм или сериал');
  label.append(select);
  const notice = document.createElement('span');
  notice.setAttribute('role','alert');
  shadow.append(css, button, label, notice);
  let cardKey = null;
  let lastTitle = '';
  let staleTitle = null;
  let site;
  let shortWarning;
  Kino.bindSettings(host,chrome.extension.inIncognitoContext,notice,({primary,enabled},change) => {
    site = primary;
    button.textContent = site.action;
    button.title = site.host;
    label.hidden = enabled.length === 1;
    select.replaceChildren(...enabled.map(s => new Option(s.name + ' · ' + s.host,s.id)));
    select.value = site.id;
    select.onchange = () => change({site:select.value});
  });
  // During same-document navigation the tab title can lag behind both the URL and h1.
  const heading = () => Kino.cardTitle(document.querySelector('h1')?.textContent ||
    (staleTitle === null ? document.title : ''));

  function pageDetails() {
    lastTitle = heading();
    const urls = [document.querySelector('link[rel="canonical"]')?.href,
      document.querySelector('meta[property="og:url"]')?.content];
    // The address can change before the heading or the metadata. Use only the ID then.
    if ((staleTitle !== null && (!lastTitle || lastTitle === staleTitle)) ||
        urls.some(url => url && Kino.key(Kino.parseLink(url)) !== cardKey))
      return {title:'',poster:null};
    return {title:lastTitle,poster:pagePoster()};
  }

  function pagePoster() {
    const header = document.querySelector('h1')?.closest('[class*="styles_header__"]');
    for (const candidate of [
      document.querySelector('meta[property="og:image"]')?.content,
      document.querySelector('link[rel="image_src"]')?.href,
      header?.querySelector('[class*="poster" i] img, img[class*="poster" i]')?.src
    ]) {
      if (!/^(?:https:)?\/\/avatars\.mds\.yandex\.net\//.test(candidate)) continue;
      const url = Kino.posterUrl(candidate);
      if (url) return url;
    }
    return null;
  }

  const pending = new Map();
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) return;
    if (message?.type === 'kinokino-card') {
      const matches = cardKey && message.key === cardKey && Kino.key(Kino.parseLink(location.href)) === cardKey;
      reply(matches ? pageDetails() : null);
      return;
    }
    if (location.origin !== 'https://www.kinopoisk.ru' || message?.type !== 'kinokino-more' ||
        !Kino.isTitle(message.query)) return;
    const query = message.query.trim();
    if (!pending.has(query)) {
      pending.set(query, moreResults(query).catch(() => ({error:true})).finally(() => pending.delete(query)));
    }
    pending.get(query).then(reply);
    return true;
  });

  async function moreResults(keyword) {
    const response = await fetch('https://graphql.kinopoisk.ru/graphql/?operationName=SuggestSearchTop', {
      method:'POST', credentials:'omit', referrerPolicy:'no-referrer', redirect:'error',
      signal:AbortSignal.timeout(9000), cache:'no-store',
      headers:{'Content-Type':'application/json', 'service-id':'25'},
      body:JSON.stringify({operationName:'SuggestSearchTop', query:SEARCH_OPERATION,
        variables:{keyword,limit:50,withUserData:false,seasonSubscriptionsSupported:true}})
    });
    if (!response.ok) throw Error('HTTP ' + response.status);
    const {data} = await response.json();
    if (!Array.isArray(data?.suggest?.top?.movies)) throw Error('Missing results');
    return {items:Kino.suggestions(data)};
  }

  button.addEventListener('click', async event => {
    event.stopImmediatePropagation();
    if (!event.isTrusted || event.defaultPrevented || !host.isConnected) return;
    const card = Kino.parseLink(location.href);
    if (!card || Kino.key(card) !== cardKey || button.disabled || !site) return;
    Object.assign(card, pageDetails());
    const allowShort = shortWarning === cardKey;
    const warnShort = () => {
      shortWarning = Kino.key(card);
      notice.textContent = 'Короткий номер может дать неточные результаты. Нажмите ещё раз для поиска по номеру.';
    };
    if (!chrome.extension.inIncognitoContext) {
      button.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({action:'open',item:card,site:site.id,allowShort});
        if (Kino.key(card) !== cardKey) return;
        if (result?.error === 'short') warnShort();
        else if (!result?.ok) notice.textContent = 'Не удалось открыть карточку. Обновите страницу.';
      } catch { notice.textContent = 'Обновите страницу и повторите переход.'; }
      finally { button.disabled = false; }
      return;
    }
    if (site.id !== 'kinokino' && !allowShort && !Kino.lordQuery(card)) return warnShort();
    const url = Kino.target(card,site.id);
    if (!url) return;
    // Keep the link outside the shared page DOM, with an explicit target and no referrer.
    const link = document.createElement('a');
    link.href = url;
    link.target = '_self';
    link.referrerPolicy = 'no-referrer';
    link.rel = 'noreferrer noopener';
    link.click();
  });

  function update() {
    const current = Kino.parseLink(location.href);
    const next = Kino.key(current);
    if (shortWarning && shortWarning !== next) {
      shortWarning = null;
      notice.textContent = '';
    }
    if (cardKey && cardKey !== next) staleTitle = lastTitle;
    cardKey = next;
    if (!current || !document.body) {
      host.remove();
      return;
    }
    lastTitle = heading();
    const actions = [...document.querySelectorAll('[class*="styles_header__"] > [class*="styles_buttons__"]')]
      .find(node => node.getClientRects().length);
    if (actions) {
      host.removeAttribute('data-floating');
      if (actions.nextElementSibling !== host) actions.after(host);
    } else {
      if (!host.hasAttribute('data-floating')) host.setAttribute('data-floating', '');
      if (host.parentNode !== document.body) document.body.append(host);
    }
  }

  let previous = '';
  let scheduled = false;
  function refresh() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      previous = location.pathname;
      update();
    });
  }
  // A replaced toolbar can stay in the DOM inside a hidden header.
  new ResizeObserver(() => {
    if (host.isConnected && !host.getClientRects().length) refresh();
  }).observe(host);
  new MutationObserver(() => {
    if (previous !== location.pathname || (cardKey &&
        (!host.isConnected || host.hasAttribute('data-floating') || !lastTitle || lastTitle === staleTitle))) refresh();
  }).observe(document.documentElement, {subtree:true, childList:true});
  window.navigation?.addEventListener('currententrychange', refresh);
  window.addEventListener('pageshow', refresh);
  window.addEventListener('resize', refresh);
  refresh();
})();

// Kinopoisk rejects smaller operations. Keep its approved query intact and user data disabled.
const SEARCH_OPERATION = "query SuggestSearchTop($keyword: String!, $yandexCityId: Int, $limit: Int, $withUserData: Boolean!, $seasonSubscriptionsSupported: Boolean = false) { suggest(keyword: $keyword) { top(yandexCityId: $yandexCityId, limit: $limit) { topResult { global { ...SuggestSearchMovieItem ...SuggestSearchMovieItemUserData @include(if: $withUserData) ...SuggestSearchPersonItem ...SuggestSearchCinemaItem ...SuggestMovieListItem __typename } __typename } movies { movie { ...SuggestSearchMovieItem ...SuggestSearchMovieItemUserData @include(if: $withUserData) __typename } __typename } persons { person { ...SuggestSearchPersonItem __typename } __typename } cinemas { cinema { ...SuggestSearchCinemaItem __typename } __typename } movieLists { movieList { ...SuggestMovieListItem __typename } __typename } __typename } __typename } } fragment MoviePosterGallery on Movie { gallery { posters { vertical { avatarsUrl __typename } __typename } logos { rightholderForPoster { avatarsUrl __typename } __typename } __typename } __typename } fragment KpRatingValue on RatingValue { value isActive count __typename } fragment KpTicketOptionPurchasable on Movie { ticketOption { purchasable __typename } __typename } fragment MovieIsTicketsAvailable on Movie { ...KpTicketOptionPurchasable __typename } fragment SuggestSearchMovieItemReleases on Distribution { rusRelease: releases(types: [CINEMA], rerelease: false, countryId: 2, limit: 1) { items { date { date accuracy __typename } __typename } __typename } worldPremiere { incompleteDate { date accuracy __typename } __typename } allReleases: releases(limit: 1) { items { date { date accuracy __typename } __typename } __typename } __typename } fragment MovieRatingListsItem on MovieInList { movieListSlug position __typename } fragment PersonIncompleteDate on IncompleteDate { date accuracy __typename } fragment SuggestSearchMovieItem on Movie { id contentId title { russian original __typename } ...MoviePosterGallery countries { id name __typename } genres { id name __typename } cast: members(role: [ACTOR], limit: 3) { items { details person { name originalName __typename } __typename } __typename } directors: members(role: [DIRECTOR], limit: 1) { items { details person { name originalName __typename } __typename } __typename } url rating { kinopoisk { ...KpRatingValue __typename } plannedToWatch { ...KpRatingValue __typename } __typename } mainTrailer { id isEmbedded __typename } viewOption(context: {seasonSubscriptionsSupported: $seasonSubscriptionsSupported}) { buttonText originalButtonText isAvailableOnline: isWatchable(filter: {anyDevice: false, anyRegion: false}) purchasabilityStatus contentPackageToBuy { billingFeatureName __typename } subscriptionBadge { image { avatarsUrl __typename } __typename } type availabilityAnnounce { groupPeriodType announcePromise availabilityDate type __typename } __typename } ...MovieIsTicketsAvailable distribution { ...SuggestSearchMovieItemReleases __typename } ... on Film { productionYear duration isShortFilm ratingLists { top250 { ...MovieRatingListsItem __typename } __typename } __typename } ... on TvSeries { releaseYears { start end __typename } totalDuration ratingLists { top250 { ...MovieRatingListsItem __typename } __typename } __typename } ... on TvShow { releaseYears { start end __typename } totalDuration ratingLists { top250 { ...MovieRatingListsItem __typename } __typename } __typename } ... on MiniSeries { releaseYears { start end __typename } totalDuration ratingLists { top250 { ...MovieRatingListsItem __typename } __typename } __typename } ... on Video { productionYear duration isShortFilm __typename } __typename } fragment SuggestSearchMovieItemUserData on Movie { userData { watchStatuses { notInterested { value __typename } watched { value __typename } __typename } voting { value votedAt __typename } isPlannedToWatch __typename } __typename } fragment SuggestSearchPersonItem on Person { id name originalName dateOfBirth { ...PersonIncompleteDate __typename } dateOfDeath { ...PersonIncompleteDate __typename } age poster { avatarsUrl fallbackUrl __typename } roles: roles(isCareer: true, limit: 3) { items { role { title { russian __typename } __typename } __typename } __typename } __typename } fragment SuggestSearchCinemaItem on Cinema { id ctitle: title city { id name geoId __typename } address phones __typename } fragment SuggestMovieListItem on MovieListMeta { id cover { avatarsUrl __typename } coverBackground { avatarsUrl __typename } name url description movies(limit: 0) { total __typename } __typename } ";
