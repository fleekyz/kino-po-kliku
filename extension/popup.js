'use strict';

const $ = selector => document.querySelector(selector);
const input = $('input');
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
  if (!url) return;
  try {
    if (tabId !== undefined) await chrome.tabs.update(tabId, {url});
    else await chrome.tabs.create({url});
    window.close();
  } catch {
    statusText.textContent = 'Не удалось открыть вкладку. Попробуйте ещё раз.';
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
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'result';
    const cover = span('cover', '▶');
    if (item.poster) {
      const poster = new Image();
      poster.alt = '';
      // Only anonymous cross-origin images. Keep the placeholder on errors.
      poster.crossOrigin = 'anonymous';
      poster.referrerPolicy = 'no-referrer';
      poster.onload = () => cover.replaceChildren(poster);
      poster.src = item.poster;
    }
    const details = span('details', '');
    const kind = item.type === 'series' ? 'Сериал' : 'Фильм';
    const meta = [kind, item.years].filter(Boolean).join('  ·  ');
    details.append(span('title', item.title || kind + ' № ' + item.id), span('meta', meta));
    row.append(cover, details);
    if (item.rating) row.append(span('rating', item.rating));
    row.append(span('arrow', '↗'));
    row.title = 'Открыть на KinoKino в новой вкладке';
    row.onclick = () => openItem(item);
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
  $('#current').hidden = Boolean(query) || !currentItem;
  statusText.textContent = '';
  if (!query) {
    if (!currentItem) statusText.textContent = 'Найдите фильм или сериал, чтобы открыть его на KinoKino в новой вкладке.';
    return;
  }
  const link = Kino.parseLink(query);
  if (link) {
    showResults([link]);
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
  if (list.children.length) list.children[Math.max(0, selected)].click();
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

refresh();
chrome.tabs.query({currentWindow:true, active:true}).then(([tab]) => {
  currentTab = tab;
  currentItem = Kino.parseLink(tab?.url);
  if (!input.value.trim()) refresh();
}).catch(() => {});
