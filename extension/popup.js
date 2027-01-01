'use strict';

const $ = selector => document.querySelector(selector);
const input = $('form input');
const statusText = $('#status');
const list = $('#results');
let currentTab;
let currentItem;
let prefs;
let timer;
let request;
let selected = -1;
const pageSize = 4;
let records = [];
let page = 0;
let canExpand = false;
let loadingMore = false;
let view = 'search';
let library = {favorites:[], history:[]};
let favorites = new Map();
let recent = new Map();
let privateWindow = Boolean(chrome.extension.inIncognitoContext);
let ready = false;
let opening;
let savedSearch;
let expansion;
const queries = {search:'', favorites:'', history:''};
const hints = {search:input.placeholder, favorites:'Найти в избранном', history:'Найти в истории'};
const images = new WeakMap();
const posterCache = new Map();
let posterKeys = new Set();

function savedCards(item) {
  const key = Kino.key(item);
  return [favorites.get(key), recent.get(key)].filter(Boolean);
}

function localPosters(items) {
  const missing = items.filter(item => posterKeys.has(Kino.key(item)) && !posterCache.has(Kino.key(item)));
  if (!missing.length) return;
  const batch = chrome.runtime.sendMessage({action:'posters', items:missing}).then(result => result?.images);
  for (const item of missing) {
    const key = Kino.key(item);
    const image = batch.then(async values => {
      if (!values?.[key]) throw Error('Missing poster');
      const bytes = Uint8Array.from(atob(values[key]), c => c.charCodeAt(0));
      return createImageBitmap(new Blob([bytes], {type:'image/webp'}));
    }).catch(() => { posterCache.delete(key); });
    posterCache.set(key, image);
  }
  // Keep only a few pages of decoded images in the popup.
  while (posterCache.size > 24) posterCache.delete(posterCache.keys().next().value);
}

async function localPoster(item, cover) {
  const bitmap = await posterCache.get(Kino.key(item));
  if (!bitmap || !cover.isConnected) return;
  const canvas = document.createElement('canvas');
  canvas.width = 100;
  canvas.height = 150;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  cover.replaceChildren(canvas);
}

function posterReady(key) {
  posterKeys.add(key);
  const index = records.findIndex(item => Kino.key(item) === key);
  const cover = list.children[index - page * pageSize]?.querySelector('.cover');
  if (cover && !cover.querySelector('img, canvas')) {
    localPosters([records[index]]);
    localPoster(records[index], cover);
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!privateWindow && sender.id === chrome.runtime.id && !sender.tab && message?.type === 'poster-ready')
    posterReady(message.key);
});

async function backfill(item, thumbnail) {
  const response = await chrome.runtime.sendMessage({action:'backfill', item, thumbnail}).catch(() => null);
  if (response?.hasPoster) posterReady(Kino.key(item));
  if (response?.updated) {
    for (const saved of savedCards(item)) {
      for (const field of Kino.missingFields(saved,item)) saved[field] = item[field];
    }
    if (view !== 'search') showLibrary(page);
  }
}

async function renderPoster(item, cover) {
  if (view !== 'search') return localPoster(item, cover);
  const key = Kino.key(item);
  if (!privateWindow && savedCards(item).some(saved => Kino.missingFields(saved,item).length)) backfill(item);
  if (!item.poster) return localPoster(item, cover);
  if (!images.has(item)) images.set(item, Kino.loadPoster(item.poster));
  const image = await images.get(item);
  if (!image) {
    if (!privateWindow && cover.isConnected) localPosters([item]);
    return localPoster(item, cover);
  }
  images.set(item, image);
  if (cover.isConnected) cover.replaceChildren(image);
  if (!privateWindow && savedCards(item).length && !posterKeys.has(key)) {
    const thumbnail = Kino.thumbnail(image);
    if (thumbnail) backfill(item, thumbnail);
  }
}

function warn(text) {
  $('#warning').textContent = text;
  $('#warning').hidden = !text;
}

async function change(action, data = {}) {
  if (privateWindow || (!ready && action !== 'read')) return false;
  const item = data.item;
  let timeout;
  try {
    if (action === 'save' && !posterKeys.has(Kino.key(item)))
      data.thumbnail = Kino.thumbnail(images.get(item));
    const response = await Promise.race([
      chrome.runtime.sendMessage({action, ...data}),
      new Promise(resolve => { timeout = setTimeout(resolve, 2500); })
    ]);
    if (!response?.state) throw Error('Storage unavailable');
    library = response.state;
    favorites = new Map(library.favorites.map(card => [Kino.key(card), card]));
    recent = new Map(library.history.map(card => [Kino.key(card), card]));
    if (action === 'read') {
      posterKeys = new Set(response.posterKeys);
      posterCache.clear();
      ready = true;
      $('#retryLists').hidden = true;
    } else {
      if (response.hasPoster) posterReady(Kino.key(item));
      if (action !== 'save') {
        for (const key of posterKeys) if (!favorites.has(key) && !recent.has(key)) {
          posterKeys.delete(key);
          posterCache.delete(key);
        }
      }
    }
    if (ready) warn('');
    return true;
  } catch {
    ready = false;
    $('#retryLists').hidden = false;
    warn('Не удалось подтвердить состояние списков. Обновите их перед изменениями.');
    if (view !== 'search') showLibrary(0);
    else refreshVisibleSaves();
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function saveButton(item) {
  const key = Kino.key(item);
  const button = document.createElement('button');
  button.className = 'save';
  button.append($('[data-view="favorites"] svg').cloneNode(true));
  const update = () => {
    const saved = favorites.has(key);
    button.setAttribute('aria-pressed', String(saved));
    button.title = saved ? 'Убрать из избранного' : 'Добавить в избранное';
    button.setAttribute('aria-label', button.title + ' — ' + (item.title || item.id));
    button.disabled = !ready;
  };
  update();
  button.onclick = async () => {
    button.disabled = true;
    const action = favorites.has(key) ? 'unsave' : 'save';
    if (await change(action, {item})) {
      if (view === 'favorites') showLibrary(page);
      if (!button.isConnected && view !== 'favorites') refreshVisibleSaves();
    }
    update();
  };
  return button;
}

function refreshVisibleSaves() {
  if (!$('#current').hidden && !privateWindow) $('#currentSave').replaceChildren(saveButton(currentItem));
  for (const [i, row] of Array.from(list.children).entries()) {
    row.querySelector('.save')?.replaceWith(saveButton(records[page * pageSize + i]));
  }
}

function showLibrary(index) {
  if (!ready) {
    records = [];
    canExpand = false;
    display(0);
    $('#historyTools').hidden = $('#confirmation').hidden = true;
    statusText.textContent = '';
    return;
  }
  const query = input.value.trim().toLowerCase();
  const items = library[view];
  records = items.filter(item => !query || [item.title, item.id, item.years]
    .some(field => field?.toLowerCase().includes(query)));
  $('#confirmation').hidden = true;
  $('#historyTools').hidden = view !== 'history' || !library.history.length;
  display(Math.max(0, Math.min(index, Math.ceil(records.length / pageSize) - 1)));
  if (!items.length) statusText.textContent = view === 'favorites'
    ? 'Нажмите на сердечко рядом с фильмом или сериалом, чтобы добавить его сюда.'
    : 'Здесь появятся последние 100 фильмов и сериалов, открытых через расширение.';
  else if (!records.length) statusText.textContent = 'Совпадений нет. Попробуйте другое название.';
}

function switchView(next) {
  if (privateWindow || view === next || (!ready && $('#retryLists').hidden)) return;
  queries[view] = input.value;
  if (view === 'search' && records.length) savedSearch = {records, page, canExpand};
  view = next;
  for (const button of $('#sections').children) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  input.placeholder = hints[view];
  input.setAttribute('aria-label', hints[view]);
  input.value = queries[view];
  refresh();
  input.focus();
}

function visitDate(time) {
  const date = new Date(time);
  const day = date.toDateString() === new Date().toDateString() ? 'Сегодня' :
    date.toLocaleDateString('ru-RU', {day:'numeric', month:'short', year:'2-digit'});
  return day + ', ' + date.toLocaleTimeString('ru-RU', {hour:'2-digit', minute:'2-digit'});
}

function updatePager() {
  const total = Math.ceil(records.length / pageSize);
  $('nav').hidden = !canExpand && total < 2;
  $('#prev').disabled = loadingMore || page === 0;
  $('#next').disabled = loadingMore || (!canExpand && page + 1 >= total);
  $('#counter').textContent = loadingMore ? 'Загрузка…' :
    'Стр. ' + (page + 1) + (canExpand ? '' : ' из ' + total);
}

function display(index) {
  cancelChoice();
  page = index;
  selected = -1;
  list.replaceChildren();
  list.scrollTop = 0;
  const items = records.slice(page * pageSize, (page + 1) * pageSize);
  if (!privateWindow) localPosters(items.filter(item => view !== 'search' || !item.poster));
  showResults(items);
  updatePager();
}

function sendMore(id, query) {
  // Share only a live message, never an aborted tab lookup.
  if (expansion?.id === id && expansion.query === query) return expansion.result;
  let timer;
  const result = Promise.race([
    chrome.tabs.sendMessage(id, {type:'kinokino-more',query}, {frameId:0}).catch(() => null),
    new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Tab timeout')), 10000); })
  ]).finally(() => {
    clearTimeout(timer);
    if (expansion?.result === result) expansion = null;
  });
  expansion = {id, query, result};
  return result;
}

async function getMore(query, signal, openTab) {
  if (openTab) {
    const tab = await chrome.tabs.create({url:'https://www.kinopoisk.ru/', active:false});
    for (let i=0; i<32 && !signal.aborted; i++) {
      await new Promise(resolve => setTimeout(resolve,350));
      if (signal.aborted) return null;
      const result = await sendMore(tab.id, query);
      if (result) return result;
    }
    return null;
  }
  const tabs = await chrome.tabs.query({currentWindow:true, url:'https://www.kinopoisk.ru/*', discarded:false});
  for (const tab of tabs.sort((a,b) => Number(b.active)-Number(a.active))) {
    if (signal.aborted) break;
    const result = await sendMore(tab.id, query);
    if (result) return result;
  }
  return null;
}

async function advance(openTab = false) {
  if (loadingMore || $('nav').hidden) return;
  if ((page + 1) * pageSize < records.length) return display(page + 1);
  if (!canExpand) return;
  const query = input.value.trim();
  const controller = new AbortController();
  request = controller;
  loadingMore = true;
  statusText.textContent = '';
  $('#openKP').hidden = true;
  updatePager();
  try {
    const result = await getMore(query, controller.signal, openTab);
    if (request !== controller) return;
    if (!result) {
      statusText.textContent = openTab ? 'Обновите вкладку Кинопоиска и нажмите «Далее».' :
        'Для следующих страниц нужна открытая вкладка Кинопоиска в этом окне.';
      $('#openKP').hidden = openTab;
      return;
    }
    if (!Array.isArray(result.items)) throw Error('No results page');
    const first = Kino.appendCards(records, result.items);
    canExpand = false;
    if (records.length > first) {
      display(Math.floor(first / pageSize));
      if (first % pageSize) statusText.textContent = 'Добавлены новые карточки на этой странице.';
    } else {
      statusText.textContent = 'Больше подсказок нет.';
    }
  } catch {
    if (request === controller) {
      statusText.textContent = 'Не удалось загрузить страницу. Нажмите «Далее», чтобы повторить.';
    }
  } finally {
    if (request === controller) {
      request = null;
      loadingMore = false;
      updatePager();
    }
  }
}

function span(cls, text) {
  const part = document.createElement('span');
  part.className = cls;
  part.textContent = text;
  return part;
}

let autoSwitch = false;
let probing;
function canSwitch() {
  return !privateWindow && prefs?.only === 'both' && prefs.primary.id === 'kinokino';
}

async function checkedHost() {
  if (!autoSwitch || !canSwitch()) return;
  const label = $('#enterSite');
  label.textContent = 'Проверяем KinoKino…';
  probing ??= chrome.runtime.sendMessage({action:'check'}).catch(() => 'unknown')
    .finally(() => { probing = null; });
  const status = await probing;
  if (!autoSwitch || !canSwitch()) return;
  label.textContent = status === 'interrupted' ? 'KinoKino · проверка прервана' :
    status === 'unknown' ? 'KinoKino · нет данных' :
    status === 'down' ? 'LordFilm · резервный сайт' :
    Kino.kinoHosts.includes(status) ? status : 'KinoKino';
  label.title = status === 'interrupted' ? 'Можно выбрать сайт вручную. Повторная проверка через час после начала предыдущей.' :
    status === 'unknown' ? 'Проверка не дала точного ответа' : '';
  return status;
}

function cancelChoice() {
  if (!opening?.sent) opening = null;
  $('#shortId').hidden = true;
}

async function openItem(item, sourceTab, destination, allowShort = false) {
  if (opening?.sent) return;
  cancelChoice();
  const choice = opening = {};
  try {
    const host = !destination || destination.id === 'kinokino' ? await checkedHost() : null;
    if (opening !== choice || (destination && !prefs.enabled.includes(destination))) return;
    const site = destination?.id || (host === 'down' ? prefs.lord : prefs?.primary.id);
    const message = {action:'open',item,site,host,allowShort};
    if (sourceTab) message.sourceTab = {id:sourceTab.id,url:sourceTab.url};
    if (!privateWindow && !posterKeys.has(Kino.key(item))) message.thumbnail = Kino.thumbnail(images.get(item));
    choice.sent = true;
    const result = privateWindow ? await Kino.navigate(message) : await chrome.runtime.sendMessage(message);
    if (result?.ok) return window.close();
    if (result?.error === 'changed') {
      statusText.textContent = 'Страница изменилась. Откройте расширение заново.';
    } else if (result?.error === 'short') {
      const target = prefs.enabled.find(s => s.id === site);
      if (!target || (!records.slice(page * pageSize,(page + 1) * pageSize).includes(item) &&
          (item !== currentItem || $('#current').hidden))) return;
      $('#shortId').hidden = false;
      $('#byNumber').textContent = 'Искать по номеру ' + item.id;
      $('#byNumber').onclick = () => openItem(item,sourceTab,target,true);
    } else throw Error('Navigation failed');
  } catch {
    statusText.textContent = 'Не удалось открыть вкладку. Попробуйте ещё раз.';
  } finally {
    if (opening === choice) opening = null;
  }
}

function select(index) {
  list.children[selected]?.classList.remove('selected');
  selected = index;
  const row = list.children[selected];
  if (row) {
    row.classList.add('selected');
    row.scrollIntoView({block:'nearest'});
  }
}

function siteButtons(container, item, sourceTab) {
  container.replaceChildren();
  for (const site of prefs?.enabled || []) {
    const button = document.createElement('button');
    const provider = site.id === 'kinokino' ? 'kinokino' : 'lordfilm';
    button.dataset.provider = provider;
    const icon = $('#resources [data-provider="'+provider+'"] svg').cloneNode(true);
    button.append(icon,site.name);
    button.title = provider === 'kinokino' && autoSwitch && canSwitch() ?
      'Открыть на доступном адресе KinoKino' : site.action + ' · ' + site.host;
    button.setAttribute('aria-label',site.action + ' — ' + (item.title || item.id));
    button.onclick = () => openItem(item,sourceTab,site);
    container.append(button);
  }
}

function updateRow(row,item) {
  if (!prefs) return;
  row.querySelector('.open').title = (item.title || item.id) + ' · ' +
    (autoSwitch && canSwitch() ? 'KinoKino или LordFilm при сбое' : prefs.primary.action);
  siteButtons(row.querySelector('.sources'),item);
}

function showResults(items) {
  statusText.textContent = items.length ? '' : 'Ничего не найдено. Попробуйте другое название.';
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'result';
    const open = document.createElement('button');
    open.className = 'open';
    const cover = span('cover ' + item.type, '');
    cover.append($('#' + item.type + 'Icon').content.cloneNode(true));
    renderPoster(item, cover);
    const details = span('details', '');
    const kind = item.type === 'series' ? 'Сериал' : 'Фильм';
    const meta = [kind, view === 'history' ? visitDate(item.time) : item.years].filter(Boolean).join('  ·  ');
    details.append(span('title', item.title || kind + ' № ' + item.id), span('meta', meta));
    open.append(cover, details);
    if (item.rating && view !== 'history') open.append(span('rating', item.rating));
    open.onclick = () => openItem(item);
    row.append(open,span('sources',''));
    updateRow(row,item);
    if (!privateWindow) row.append(saveButton(item));
    if (view === 'history') {
      const remove = document.createElement('button');
      remove.className = 'remove';
      remove.title = 'Удалить из истории';
      remove.setAttribute('aria-label', remove.title + ' — ' + (item.title || item.id));
      remove.append($('#removeIcon').content.cloneNode(true));
      remove.onclick = async () => {
        if (await change('forget', {item}) && view === 'history') showLibrary(page);
      };
      row.append(remove);
    }
    row.onpointermove = () => { if (selected !== -1) select(-1); };
    list.append(row);
  }
  $('footer').hidden = !items.length;
  if (items.length) checkedHost();
}

async function search(query) {
  const controller = new AbortController();
  request = controller;
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const items = await Kino.search(query, controller.signal);
    if (request === controller) {
      records = items;
      canExpand = items.length > 0;
      display(0);
    }
  } catch {
    if (request !== controller) return;
    statusText.textContent = 'Кинопоиск не ответил. Повторите поиск или вставьте ссылку на фильм или сериал.';
    $('#retry').hidden = false;
  } finally {
    clearTimeout(timeout);
    if (request === controller) request = null;
  }
}

function refresh() {
  cancelChoice();
  clearTimeout(timer);
  request?.abort();
  request = null;
  loadingMore = canExpand = false;
  records = [];
  page = 0;
  $('nav').hidden = $('#openKP').hidden = true;
  selected = -1;
  list.replaceChildren();
  $('footer').hidden = $('#retry').hidden = true;
  const query = input.value.trim();
  $('#clear').hidden = !input.value;
  $('#current').hidden = view !== 'search' || Boolean(query) || !currentItem;
  if (!$('#current').hidden) {
    siteButtons($('#current .sources'),currentItem,currentTab);
    checkedHost();
  }
  if (!$('#current').hidden && !privateWindow) $('#currentSave').replaceChildren(saveButton(currentItem));
  $('#confirmation').hidden = true;
  $('#historyTools').hidden = true;
  statusText.textContent = '';
  if (view !== 'search') return showLibrary(0);
  const link = Kino.parseLink(query);
  if (link) {
    savedSearch = null;
    const item = savedCards(link)[0] || link;
    records = [!item.title && currentItem?.title && Kino.key(currentItem) === Kino.key(link)
      ? {...item, title:currentItem.title} : item];
    return display(0);
  }
  if (savedSearch) {
    records = savedSearch.records;
    canExpand = savedSearch.canExpand;
    const index = savedSearch.page;
    savedSearch = null;
    return display(index);
  }
  if (!query) {
    if (!currentItem) statusText.textContent = 'Введите название фильма или сериала и выберите сайт под нужной карточкой.';
    return;
  }
  if (!Kino.isTitle(query)) {
    statusText.textContent = query.length > 150 ? 'Введите название длиной до 150 символов.' :
      'Нужна ссылка на фильм или сериал с Кинопоиска.';
  } else {
    statusText.textContent = 'Ищем на Кинопоиске…';
    timer = setTimeout(() => search(query), 350);
  }
}

function clearInput() {
  input.value = '';
  refresh();
  input.focus();
}

for (const button of $('#sections').children) button.onclick = () => switchView(button.dataset.view);
function confirmDelete(confirming) {
  if (!ready || view !== 'history') return;
  $('#historyTools').hidden = confirming;
  $('#confirmation').hidden = !confirming;
  (confirming ? $('#cancelClear') : $('#clearHistory')).focus();
}
$('#clearHistory').onclick = () => confirmDelete(true);
$('#cancelClear').onclick = () => confirmDelete(false);
$('#confirmClear').onclick = async () => {
  if (!ready || view !== 'history' || $('#confirmation').hidden) return;
  $('#confirmClear').disabled = true;
  const cleared = await change('clear');
  $('#confirmClear').disabled = false;
  if (cleared && view === 'history') clearInput();
};
function toggleSettings() {
  cancelChoice();
  const show = $('#settings').hidden;
  $('#settings').hidden = !show;
  $('main').hidden = show;
  $('h1').hidden = show;
  $('#settingsTitle').hidden = !show;
  const button = $('#settingsButton');
  button.setAttribute('aria-expanded',String(show));
  button.title = show ? 'Закрыть настройки' : 'Настройки';
  button.setAttribute('aria-label',button.title);
  if (show) $('#themes [aria-pressed=true]').focus();
  else input.focus({preventScroll:true});
}
$('#settingsButton').onclick = $('#done').onclick = toggleSettings;

function showSwitch() {
  $('#fallback').setAttribute('aria-checked',String(autoSwitch));
  $('#fallback').hidden = privateWindow;
  $('#fallback').disabled = !canSwitch() && !autoSwitch;
  $('#checkNote').hidden = !canSwitch();
  $('#paused').hidden = privateWindow || canSwitch();
  $('#enterSite').textContent = prefs.primary.name;
  $('#enterSite').title = '';
  if (list.children.length || !$('#current').hidden) checkedHost();
  if (!$('#current').hidden) siteButtons($('#current .sources'),currentItem,currentTab);
  for (const [i,row] of Array.from(list.children).entries()) updateRow(row,records[page * pageSize + i]);
}

$('#fallback').onclick = async () => {
  const button = $('#fallback');
  button.disabled = true;
  try {
    const granted = autoSwitch ? await chrome.permissions.remove(Kino.checkPermission)
      : await chrome.permissions.request(Kino.checkPermission);
    if (granted) autoSwitch = !autoSwitch;
    $('#siteWarning').textContent = granted ? '' : 'Разрешение не изменено. Можно выбрать сайт вручную.';
    showSwitch();
  } catch {
    $('#siteWarning').textContent = 'Не удалось изменить доступ к KinoKino.';
  } finally { button.disabled = !canSwitch() && !autoSwitch; }
};

function showSettings(next,change) {
  const previous = prefs;
  prefs = next;
  const {theme,only,lord,primary,enabled} = prefs;
  for (const button of $('#themes').children) {
    button.setAttribute('aria-pressed',String(theme === button.dataset.theme));
    button.onclick = () => change({theme:button.dataset.theme});
  }
  if (previous && previous.only === only && previous.primary === primary && previous.lord === lord) return;
  cancelChoice();
  for (const button of $('#resources').children) {
    const provider = button.dataset.provider;
    button.setAttribute('aria-checked',String(only === 'both' || only === provider));
    button.disabled = only === provider;
    button.onclick = () => change({only:only !== 'both' ? 'both' : provider === 'kinokino' ? 'lordfilm' : 'kinokino'});
  }
  $('#site').replaceChildren(...enabled.map(s => new Option(s.name,s.id)));
  $('#site').value = primary.id;
  $('#site').disabled = enabled.length === 1;
  $('#site').onchange = event => change({site:event.target.value});
  $('#address').hidden = only === 'kinokino';
  $('#lord').value = lord;
  $('#lord').onchange = event => change({lord:event.target.value,
    site:primary.id === 'kinokino' ? primary.id : event.target.value});
  $('#resourceHint').hidden = only === 'both';
  showSwitch();
}
$('#prev').onclick = () => { if (page > 0 && !loadingMore) display(page - 1); };
$('#next').onclick = () => advance();
$('#openKP').onclick = () => advance(true);
document.addEventListener('keydown', event => {
  if (!$('#settings').hidden) {
    if (event.key === 'Escape') {
      event.preventDefault();
      toggleSettings();
    }
    return;
  }
  if ($('nav').hidden || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  if (event.key === 'PageDown' || event.key === 'PageUp') {
    event.preventDefault();
    (event.key === 'PageDown' ? $('#next') : $('#prev')).click();
    input.focus({preventScroll:true});
  }
});
$('#retry').onclick = refresh;
$('#retryLists').onclick = async () => {
  $('#retryLists').disabled = true;
  if (await change('read')) {
    if (view !== 'search') showLibrary(0);
    else if (Kino.parseLink(input.value)) refresh();
    else if (records.length) display(page);
    else refreshVisibleSaves();
  }
  $('#retryLists').disabled = false;
};
$('#clear').onclick = clearInput;
input.oninput = refresh;
$('form').onsubmit = event => {
  event.preventDefault();
  if (list.children.length) list.children[Math.max(0, selected)].querySelector('.open').click();
  else if (!$('#current').hidden) openItem(currentItem,currentTab);
};
input.onkeydown = event => {
  const count = list.children.length;
  if (event.key === 'Escape' && input.value) {
    event.preventDefault();
    clearInput();
  } else if (count && ['ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? selected + 1 : (selected < 0 ? count - 1 : selected - 1);
    select((next + count) % count);
  }
};

async function currentCard(tab) {
  const item = Kino.parseLink(tab?.url);
  if (!item) return null;
  let timer;
  try {
    const details = await Promise.race([
      chrome.tabs.sendMessage(tab.id, {type:'kinokino-card',key:Kino.key(item)}, {frameId:0}),
      new Promise(resolve => { timer = setTimeout(resolve, 450); })
    ]);
    item.title = Kino.cardTitle(details?.title);
    if (!privateWindow) item.poster = Kino.posterUrl(details?.poster);
  } catch {
    // Tabs opened before installation may not have a content script yet.
    item.title = Kino.cardTitle(tab.title);
  } finally { clearTimeout(timer); }
  return item;
}

async function init() {
  [currentTab] = await chrome.tabs.query({currentWindow:true, active:true}).catch(() => []);
  privateWindow ||= Boolean(currentTab?.incognito);
  const card = currentCard(currentTab);
  if (!privateWindow) autoSwitch = await chrome.permissions.contains(Kino.checkPermission).catch(() => false);
  await Kino.bindSettings(document.documentElement,privateWindow,$('#siteWarning'),showSettings);
  $('#settingsButton').disabled = false;
  currentItem = await card;
  if (privateWindow) {
    $('#settingsNote').textContent = 'В режиме инкогнито изменения действуют только до закрытия этого окна.';
    $('#sections').hidden = true;
    warn('В режиме инкогнито избранное и история отключены.');
  } else {
    await change('read');
    if (ready && await chrome.action.getBadgeText({}) === '!') {
      warn('Не удалось подтвердить запись в историю. Проверьте последние открытия.');
      await chrome.action.setBadgeText({text:''});
    }
  }
  if (view === 'search' && input.value.trim() && !Kino.parseLink(input.value)) {
    if (records.length) display(page);
    return;
  }
  refresh();
}
init();
