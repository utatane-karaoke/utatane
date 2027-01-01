import {parseLink, searchUrl, lookupTitle} from './sources.js';
import {badge} from './badge.js?v=5';
import {suggestQueries} from './suggestions.js?v=110';
import {attachReservations} from './result-actions.js?v=110';
import {createSearchEngine} from './google-search.js?v=110';
import {SEARCH_ENGINE_ID} from './search-config.js?v=110';

export function withStyle(raw, phrase) {
  const term = raw.normalize('NFKC').trim().replace(/\s+/g,' ');
  if (!term) return '';
  const words = phrase.split(' ').filter(word => !term.toLowerCase().includes(word.toLowerCase()));
  return [term,...words].join(' ').trim();
}

// 取得の遅い曲が後ろへ回らないよう、予約の確定は押した順に行う。
export function orderedBookings(reserve, lookup = lookupTitle) {
  const controller = new AbortController();
  const signal = controller.signal;
  let previous = Promise.resolve();
  function enqueue(link) {
    const title = lookup(link,signal).catch(()=>'');
    const task = previous.then(async () => {
      const text = await title;
      signal.throwIfAborted();
      await reserve({url:link.url, title:Array.from(text.trim() || 'YouTube ・ '+link.id).slice(0,100).join('')});
    });
    previous = task.catch(()=>{});
    return task;
  }
  return {enqueue, abort:()=>controller.abort()};
}

export function setupSearch({reserve, error, openURL}) {
  const $ = id => document.getElementById(id);
  const form = $('songSearch'), query = $('query'), message = $('searchMessage');
  const suggestions = $('suggestions'), backup = $('searchBackup'), area = $('resultArea');
  const clearButton = $('clearSearch'), styles = [...$('styles').querySelectorAll('button')];
  const results = $('googleResults');
  let style = '', bookings;
  $('searchSource').append(badge('youtube'));

  const engine = createSearchEngine({
    cx:SEARCH_ENGINE_ID, results,
    onError(text) { message.textContent = text; },
    onResults(rows) {
      const room = bookings;
      const count = attachReservations(rows, async link => {
        if (room !== bookings) throw Error('部屋を退出しました。');
        error();
        try { await room.enqueue(link); }
        catch (err) {
          if (room === bookings) message.textContent = err.message || '予約できませんでした。';
          throw err;
        }
      });
      message.textContent = count ? 'このページで予約できる動画　'+count+'件' :
        '予約できる動画が見つかりません。曲名を短くするか、URLで予約できます。';
      area.scrollTop = 0;
    },
  });

  function displaySuggestions() {
    suggestions.replaceChildren();
    const entries = suggestQueries(query.value);
    suggestions.hidden = !entries.length;
    if (!entries.length) return;
    const label = document.createElement('small');
    label.textContent = 'この曲ですか？';
    suggestions.append(label);
    for (const value of entries) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = value;
      button.onclick = () => {
        query.value = value;
        suggestions.hidden = true;
        form.requestSubmit();
      };
      suggestions.append(button);
    }
  }

  function clear() {
    engine.clear();
    message.textContent = '';
    area.hidden = clearButton.hidden = backup.hidden = true;
    $('youtubeLink').removeAttribute('href');
    $('searchHelp').hidden = false;
    error();
  }
  function select(button) {
    style = button.dataset.phrase;
    for (const b of styles) b.setAttribute('aria-pressed',String(b === button));
  }
  for (const button of styles) {
    button.onclick = () => {
      if (style === button.dataset.phrase) return;
      select(button);
      if (!area.hidden && query.value.trim()) form.requestSubmit();
      else query.focus();
    };
  }
  clearButton.onclick = () => { clear(); query.focus(); };
  $('pasteLink').onclick = () => openURL();
  query.addEventListener('input', e => {
    if (!area.hidden) clear();
    if (!e.isComposing) displaySuggestions();
  });
  query.addEventListener('compositionend',displaySuggestions);
  form.addEventListener('submit', e => {
    e.preventDefault();
    error();
    const raw = query.value.trim();
    if (!raw) return error('曲名やアーティスト名を入力してください。');
    const link = parseLink(raw) || (/^(sm|nm|so)\d+$/.test(raw) ? parseLink('https://nico.ms/'+raw) : null);
    if (link) return openURL(link);
    if (/https?:\/\/|#room=|&relay=/i.test(raw)) return error('動画リンクは「URL」から予約してください。');
    const term = withStyle(raw,style);
    $('youtubeLink').href = searchUrl('youtube',term);
    $('searchHelp').hidden = true;
    area.hidden = clearButton.hidden = backup.hidden = false;
    message.textContent = '検索中…';
    engine.submit(term);
  });

  return {reset() {
    bookings?.abort();
    bookings = orderedBookings(reserve);
    clear();
    form.reset();
    select(styles[0]);
    displaySuggestions();
  }};
}
