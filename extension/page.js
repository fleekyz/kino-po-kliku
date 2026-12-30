'use strict';

(() => {
  const host = document.createElement('span');
  host.id = 'kinokino-shortcut';
  const shadow = host.attachShadow({mode:'closed'});
  const css = document.createElement('style');
  css.textContent = `
    :host { all: initial; display: block; margin: 16px 0 0; width: fit-content; }
    :host([data-floating]) { position: fixed; bottom: 24px; right: 24px; z-index: 9999; }
    button { display: inline-flex; height: 46px; padding: 0 20px; align-items: center;
        border: none; cursor: pointer;
        gap: 10px; white-space: nowrap; border-radius: 30px;
        font: 600 15px/1 "Segoe UI", Arial, sans-serif;
        text-decoration: none; background: #1b1b20; color: white;
        box-shadow: 0 2px 6px #0002; transition: background .15s, transform .15s; }
    button::before { content: ''; width: 14px; height: 16px; background: #c5f65b;
        clip-path: polygon(0 0,100% 50%,0 100%); }
    button:hover { background: #34343b; transform: translateY(-1px); }
    @media (prefers-color-scheme: light) {
      button { background: #c5f65b; color: #191b15; }
      button::before { background: currentColor; }
      button:hover { background: #d3ff72; }
    }
    button:active { transform: translateY(1px); }
    button:focus-visible { outline: 3px solid #769f12; outline-offset: 3px; }
  `;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Открыть на KinoKino';
  shadow.append(css, button);
  let destination = null;
  function pagePoster() {
    const canonical = document.querySelector('link[rel="canonical"]')?.href ||
      document.querySelector('meta[property="og:url"]')?.content;
    if (canonical && Kino.target(Kino.parseLink(canonical)) !== destination) return null;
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
    if (message?.type === 'kinokino-poster') {
      if (destination && message.target === destination && Kino.target(Kino.parseLink(location.href)) === destination)
        reply({poster:pagePoster()});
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
    if (!card || !destination || Kino.target(card) !== destination || button.disabled) return;
    const url = destination;
    button.disabled = true;
    try {
      if (!chrome.extension.inIncognitoContext) {
        card.title = Kino.cardTitle(document.querySelector('h1')?.textContent || document.title);
        card.poster = pagePoster();
        await Promise.race([
          chrome.runtime.sendMessage({action:'visit', item:card}),
          new Promise(resolve => setTimeout(resolve, 900))
        ]);
      }
    } catch { /* Navigation still works if local storage is unavailable. */ }
    button.disabled = false;
    const current = Kino.parseLink(location.href);
    if (!current || Kino.target(current) !== url || !host.isConnected) return;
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
    destination = current && Kino.target(current);
    if (!current || !document.body) {
      host.remove();
      return;
    }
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
    if (previous !== location.pathname || (destination &&
        (!host.isConnected || host.hasAttribute('data-floating')))) refresh();
  }).observe(document.documentElement, {subtree:true, childList:true});
  window.navigation?.addEventListener('currententrychange', refresh);
  window.addEventListener('pageshow', refresh);
  window.addEventListener('resize', refresh);
  refresh();
})();

// Kinopoisk rejects smaller operations. Keep its approved query intact and user data disabled.
const SEARCH_OPERATION = "query SuggestSearchTop($keyword: String!, $yandexCityId: Int, $limit: Int, $withUserData: Boolean!, $seasonSubscriptionsSupported: Boolean = false) { suggest(keyword: $keyword) { top(yandexCityId: $yandexCityId, limit: $limit) { topResult { global { ...SuggestSearchMovieItem ...SuggestSearchMovieItemUserData @include(if: $withUserData) ...SuggestSearchPersonItem ...SuggestSearchCinemaItem ...SuggestMovieListItem __typename } __typename } movies { movie { ...SuggestSearchMovieItem ...SuggestSearchMovieItemUserData @include(if: $withUserData) __typename } __typename } persons { person { ...SuggestSearchPersonItem __typename } __typename } cinemas { cinema { ...SuggestSearchCinemaItem __typename } __typename } movieLists { movieList { ...SuggestMovieListItem __typename } __typename } __typename } __typename } } fragment MoviePosterGallery on Movie { gallery { posters { vertical { avatarsUrl __typename } __typename } logos { rightholderForPoster { avatarsUrl __typename } __typename } __typename } __typename } fragment KpRatingValue on RatingValue { value isActive count __typename } fragment KpTicketOptionPurchasable on Movie { ticketOption { purchasable __typename } __typename } fragment MovieIsTicketsAvailable on Movie { ...KpTicketOptionPurchasable __typename } fragment SuggestSearchMovieItemReleases on Distribution { rusRelease: releases(types: [CINEMA], rerelease: false, countryId: 2, limit: 1) { items { date { date accuracy __typename } __typename } __typename } worldPremiere { incompleteDate { date accuracy __typename } __typename } allReleases: releases(limit: 1) { items { date { date accuracy __typename } __typename } __typename } __typename } fragment MovieRatingListsItem on MovieInList { movieListSlug position __typename } fragment PersonIncompleteDate on IncompleteDate { date accuracy __typename } fragment SuggestSearchMovieItem on Movie { id contentId title { russian original __typename } ...MoviePosterGallery countries { id name __typename } genres { id name __typename } cast: members(role: [ACTOR], limit: 3) { items { details person { name originalName __typename } __typename } __typename } directors: members(role: [DIRECTOR], limit: 1) { items { details person { name originalName __typename } __typename } __typename } url rating { kinopoisk { ...KpRatingValue __typename } plannedToWatch { ...KpRatingValue __typename } __typename } mainTrailer { id isEmbedded __typename } viewOption(context: {seasonSubscriptionsSupported: $seasonSubscriptionsSupported}) { buttonText originalButtonText isAvailableOnline: isWatchable(filter: {anyDevice: false, anyRegion: false}) purchasabilityStatus contentPackageToBuy { billingFeatureName __typename } subscriptionBadge { image { avatarsUrl __typename } __typename } type availabilityAnnounce { groupPeriodType announcePromise availabilityDate type __typename } __typename } ...MovieIsTicketsAvailable distribution { ...SuggestSearchMovieItemReleases __typename } ... on Film { productionYear duration isShortFilm ratingLists { top250 { ...MovieRatingListsItem __typename } __typename } __typename } ... on TvSeries { releaseYears { start end __typename } totalDuration ratingLists { top250 { ...MovieRatingListsItem __typename } __typename } __typename } ... on TvShow { releaseYears { start end __typename } totalDuration ratingLists { top250 { ...MovieRatingListsItem __typename } __typename } __typename } ... on MiniSeries { releaseYears { start end __typename } totalDuration ratingLists { top250 { ...MovieRatingListsItem __typename } __typename } __typename } ... on Video { productionYear duration isShortFilm __typename } __typename } fragment SuggestSearchMovieItemUserData on Movie { userData { watchStatuses { notInterested { value __typename } watched { value __typename } __typename } voting { value votedAt __typename } isPlannedToWatch __typename } __typename } fragment SuggestSearchPersonItem on Person { id name originalName dateOfBirth { ...PersonIncompleteDate __typename } dateOfDeath { ...PersonIncompleteDate __typename } age poster { avatarsUrl fallbackUrl __typename } roles: roles(isCareer: true, limit: 3) { items { role { title { russian __typename } __typename } __typename } __typename } __typename } fragment SuggestSearchCinemaItem on Cinema { id ctitle: title city { id name geoId __typename } address phones __typename } fragment SuggestMovieListItem on MovieListMeta { id cover { avatarsUrl __typename } coverBackground { avatarsUrl __typename } name url description movies(limit: 0) { total __typename } __typename } ";
