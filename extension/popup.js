'use strict';

const $ = selector => document.querySelector(selector);
const input = $('form input');
const statusText = $('#status');
const list = $('#results');
let currentTab;
let currentItem;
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
let privateWindow = Boolean(chrome.extension.inIncognitoContext);
let ready = false;
let opening = false;
let savedSearch;
const queries = {search:'', favorites:'', history:''};
const hints = {search:input.placeholder, favorites:'Найти в избранном', history:'Найти в истории'};
const images = new WeakMap();

function posterFor(item) {
  if (!images.has(item)) images.set(item, Kino.loadPoster(item.poster));
  return images.get(item);
}

async function localPoster(item, cover) {
  try {
    const {thumbnail} = await chrome.runtime.sendMessage({action:'poster', item});
    if (!thumbnail || !cover.isConnected) return;
    const bytes = Uint8Array.from(atob(thumbnail), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/webp'}));
    const canvas = document.createElement('canvas');
    canvas.width = 100;
    canvas.height = 150;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, 100, 150);
    bitmap.close();
    cover.replaceChildren(canvas);
  } catch { /* Leave the film or series icon if the local image cannot be read. */ }
}

async function renderPoster(item, cover) {
  if (view !== 'search' || !item.poster) {
    if (!privateWindow) await localPoster(item, cover);
    return;
  }
  const image = await posterFor(item);
  if (!cover.isConnected) return;
  if (image) cover.replaceChildren(image);
  if (privateWindow || !(matching(library.favorites, item) || matching(library.history, item))) return;
  if (!image) return localPoster(item, cover);
  // Upgrade 1.3.0 cards only from an already displayed search result.
  const thumbnail = Kino.thumbnail(image);
  if (thumbnail) chrome.runtime.sendMessage({action:'backfill', item, thumbnail}).catch(() => {});
}

function warn(text) {
  $('#warning').textContent = text;
  $('#warning').hidden = !text;
}

async function change(action, data = {}) {
  if (privateWindow) return false;
  try {
    if ((action === 'save' || action === 'visit') && data.item.poster) {
      data.thumbnail = await Promise.race([
        posterFor(data.item).then(Kino.thumbnail),
        new Promise(resolve => setTimeout(resolve, 750, null))
      ]);
    }
    const response = await Promise.race([
      chrome.runtime.sendMessage({action, ...data}),
      new Promise(resolve => setTimeout(resolve, 2500))
    ]);
    if (!response?.state) throw Error('Storage unavailable');
    library = response.state;
    warn('');
    return true;
  } catch {
    warn('Не удалось обновить списки. Откройте расширение ещё раз.');
    return false;
  }
}

function matching(items, item) {
  return items.find(saved => saved.type === item.type && saved.id === item.id);
}

function saveButton(item) {
  const button = document.createElement('button');
  button.className = 'save';
  button.append($('[data-view="favorites"] svg').cloneNode(true));
  const update = () => {
    const saved = Boolean(matching(library.favorites, item));
    button.setAttribute('aria-pressed', String(saved));
    button.title = saved ? 'Убрать из избранного' : 'Добавить в избранное';
    button.setAttribute('aria-label', button.title + ' — ' + (item.title || item.id));
    button.disabled = !ready;
  };
  update();
  button.onclick = async () => {
    button.disabled = true;
    const action = matching(library.favorites, item) ? 'unsave' : 'save';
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
  if (!ready || view === next) return;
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
  page = index;
  selected = -1;
  list.replaceChildren();
  list.scrollTop = 0;
  showResults(records.slice(page * pageSize, (page + 1) * pageSize));
  updatePager();
}

async function getMore(query, signal, openTab) {
  const send = id => chrome.tabs.sendMessage(id, {type:'kinokino-more',query}, {frameId:0}).catch(() => null);
  if (openTab) {
    const tab = await chrome.tabs.create({url:'https://www.kinopoisk.ru/', active:false});
    for (let i=0; i<32 && !signal.aborted; i++) {
      await new Promise(resolve => setTimeout(resolve,350));
      if (signal.aborted) return null;
      const result = await send(tab.id);
      if (result) return result;
    }
    return null;
  }
  const tabs = await chrome.tabs.query({currentWindow:true, url:'https://www.kinopoisk.ru/*', discarded:false});
  for (const tab of tabs.sort((a,b) => Number(b.active)-Number(a.active))) {
    if (signal.aborted) break;
    const result = await send(tab.id);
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
    const seen = new Set(records.map(item => item.id));
    for (const item of result.items) {
      if (!seen.has(item.id) && Kino.target(item)) records.push(item);
      seen.add(item.id);
    }
    canExpand = false;
    const next = (page + 1) * pageSize;
    if (records.length > next) display(page + 1);
    else {
      display(page);
      statusText.textContent = 'Показаны все найденные карточки.';
    }
  } catch {
    if (request === controller) statusText.textContent = 'Не удалось загрузить страницу. Нажмите «Далее», чтобы повторить.';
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

async function openItem(item, tabId) {
  const url = Kino.target(item);
  if (!url || opening) return;
  opening = true;
  try {
    // Opening the tab can destroy the popup immediately. Commit the choice first.
    if (!privateWindow) await change('visit', {item});
    if (tabId !== undefined) await chrome.tabs.update(tabId, {url});
    else await chrome.tabs.create({url});
    window.close();
  } catch {
    statusText.textContent = 'Не удалось открыть вкладку. Попробуйте ещё раз.';
  } finally {
    opening = false;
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
    open.title = 'Открыть на KinoKino в новой вкладке';
    open.onclick = () => openItem(item);
    row.append(open);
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
  if (!$('#current').hidden && !privateWindow) $('#currentSave').replaceChildren(saveButton(currentItem));
  $('#confirmation').hidden = true;
  $('#historyTools').hidden = true;
  statusText.textContent = '';
  if (view !== 'search') return showLibrary(0);
  if (savedSearch) {
    records = savedSearch.records;
    canExpand = savedSearch.canExpand;
    const index = savedSearch.page;
    savedSearch = null;
    return display(index);
  }
  if (!query) {
    if (!currentItem) statusText.textContent = 'Найдите фильм или сериал, чтобы открыть его на KinoKino в новой вкладке.';
    return;
  }
  const link = Kino.parseLink(query);
  if (link) {
    records = [matching(library.favorites, link) || matching(library.history, link) || link];
    display(0);
  } else if (/:\/\/|^(?:\w+\.)?kinopoisk\.ru\b/i.test(query)) {
    statusText.textContent = 'Нужна ссылка на фильм или сериал с Кинопоиска.';
  } else if (query.length > 150) {
    statusText.textContent = 'Введите название короче 150 символов.';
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
  $('#historyTools').hidden = confirming;
  $('#confirmation').hidden = !confirming;
  (confirming ? $('#cancelClear') : $('#clearHistory')).focus();
}
$('#clearHistory').onclick = () => confirmDelete(true);
$('#cancelClear').onclick = () => confirmDelete(false);
$('#confirmClear').onclick = async () => {
  const cleared = await change('clear');
  if (view !== 'history') return;
  confirmDelete(false);
  if (cleared) clearInput();
};
$('#go').onclick = () => openItem(currentItem, currentTab.id);
$('#prev').onclick = () => { if (page > 0 && !loadingMore) display(page - 1); };
$('#next').onclick = () => advance();
$('#openKP').onclick = () => advance(true);
document.addEventListener('keydown', event => {
  if ($('nav').hidden || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  if (event.key === 'PageDown' || event.key === 'PageUp') {
    event.preventDefault();
    (event.key === 'PageDown' ? $('#next') : $('#prev')).click();
    input.focus({preventScroll:true});
  }
});
$('#retry').onclick = refresh;
$('#clear').onclick = clearInput;
input.oninput = refresh;
$('form').onsubmit = event => {
  event.preventDefault();
  if (list.children.length) list.children[Math.max(0, selected)].querySelector('.open').click();
  else if (!$('#current').hidden) $('#go').click();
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

async function init() {
  [currentTab] = await chrome.tabs.query({currentWindow:true, active:true}).catch(() => []);
  privateWindow ||= Boolean(currentTab?.incognito);
  if (privateWindow) {
    $('#sections').hidden = true;
    warn('В режиме инкогнито избранное и история отключены.');
  } else {
    await change('read');
    ready = true;
  }
  currentItem = Kino.parseLink(currentTab?.url);
  if (currentItem) {
    currentItem.title = Kino.cardTitle(currentTab.title);
    const item = currentItem;
    if (!privateWindow) chrome.tabs.sendMessage(currentTab.id, {
      type:'kinokino-poster', target:Kino.target(item)
    }, {frameId:0}).then(result => {
      item.poster = Kino.posterUrl(result?.poster);
    }).catch(() => {});
  }
  refresh();
}
init();
