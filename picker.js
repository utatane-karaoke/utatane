import {parseLink, searchUrl, lookupTitle, searchSongs, searchVideos} from './sources.js';
import {validFile} from './files.js';

const sites = {
  youtube: 'YouTube', nico: 'ニコニコ動画', spotify: 'Spotify',
  apple: 'Apple Music', soundcloud: 'SoundCloud', vimeo: 'Vimeo',
};
const fallbackTypes = new Map(Object.entries({
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', aac: 'audio/aac',
  flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus',
  weba: 'audio/webm', webm: 'video/webm', mp4: 'video/mp4', m4v: 'video/x-m4v',
  ogv: 'video/ogg', mov: 'video/quicktime',
}));
const titleOf = text => Array.from(text.trim()).slice(0, 100).join('');

function mediaFile(file) {
  if (!file || !file.size) throw new Error('空ではない音声・動画ファイルを選んでください。');
  if (file.size > 25 * 1024 * 1024) throw new Error('ファイルは25 MiB以内にしてください。');
  if (validFile(file.type, file.size)) return file;
  // 一部の端末では拡張子があってもブラウザーが種類を判別できない。
  const ext = file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  const mime = fallbackTypes.get(ext);
  if (['', 'application/octet-stream', 'application/ogg'].includes(file.type) && validFile(mime, file.size)) {
    return file.slice(0, file.size, mime);
  }
  throw new Error('この形式には対応していません。MP3・M4A・WAV・MP4などを選んでください。');
}

function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}

export function setupPicker(reserve) {
  const $ = id => document.getElementById(id);
  const tabs = [...document.querySelectorAll('.picker [data-panel]')];
  const searchForm = $('searchForm'), urlForm = $('urlForm'), fileForm = $('fileForm');
  const query = $('query'), karaoke = $('karaoke'), results = $('results'), choices = $('choices');
  const url = $('url'), urlTitle = $('urlTitle'), info = $('linkInfo');
  const fileInput = $('fileInput'), fileTitle = $('fileTitle');
  const settings = $('settings'), keyForm = $('keyForm'), apiKey = $('apiKey');
  let lite = false;
  let key = '', search, lookup, timer, autoTitle = '', request;
  const busy = new Set();

  function error(message = '') {
    $('addError').textContent = message;
    $('addError').hidden = !message;
  }

  function show(id) {
    error();
    for (const tab of tabs) {
      const selected = tab.dataset.panel === id;
      tab.setAttribute('aria-pressed', String(selected));
      $(tab.dataset.panel).hidden = !selected;
    }
  }
  for (const tab of tabs) {
    tab.setAttribute('aria-controls', tab.dataset.panel);
    tab.addEventListener('click', () => show(tab.dataset.panel));
  }

  // 予約中の重複操作を防ぎ、退出前の処理結果を次の部屋に反映しない。
  async function add(button, build, success) {
    if (busy.has(button)) return;
    const room = request;
    const label = button.firstChild;
    const original = label.textContent;
    busy.add(button);
    button.disabled = true;
    label.textContent = '予約中…';
    error();
    try {
      const item = await build();
      if (room !== request || !item) return;
      await reserve(item);
      if (room === request) success?.();
    } catch (e) {
      if (room === request) error(e.message || '予約できませんでした。もう一度お試しください。');
    } finally {
      if (room === request) {
        button.disabled = false;
        label.textContent = original;
        busy.delete(button);
      }
    }
  }

  // 公式サイトのリンクは入力中も更新。外部APIを使うのは検索を実行したときだけ。
  const destinations = new Map();
  for (const [provider, name] of Object.entries(sites)) {
    const a = node('a', name, 'mono');
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(icon.namespaceURI, 'use');
    use.setAttribute('href', '#out');
    icon.setAttribute('aria-hidden', 'true');
    icon.append(use);
    a.append(icon);
    choices.append(a);
    destinations.set(provider, a);
  }

  function terms(provider) {
    const text = query.value.trim();
    const addSuffix = karaoke.checked && text && /^(youtube|nico|vimeo|soundcloud)$/.test(provider)
      && !/カラオケ|オフボーカル|karaoke|off\s*vocal/i.test(text);
    return addSuffix ? text + ' カラオケ' : text;
  }

  function update() {
    search?.abort();
    search = null;
    results.replaceChildren();
    error();
    for (const [provider, a] of destinations) a.href = searchUrl(provider, terms(provider));
  }
  query.addEventListener('input', update);
  karaoke.addEventListener('change', update);

  function result(row) {
    const card = node('div', '', 'result'), text = node('div');
    text.append(node('strong', row.title), node('small', row.artist || sites[row.provider]));
    const button = node('button', '予約', 'mono');
    button.type = 'button';
    button.setAttribute('aria-label', row.title + 'を予約');
    button.addEventListener('click', () => add(button, () => ({
      title: titleOf(row.title), url: row.url,
    })));
    card.append(text, button);
    return card;
  }

  async function group(provider, response, signal) {
    const section = node('div');
    const status = node('p', sites[provider] + ' を検索中…', 'hint');
    section.append(status);
    results.append(section);
    try {
      const rows = await response;
      if (signal.aborted) return;
      if (!rows.length) {
        status.textContent = sites[provider] + ' で見つかりませんでした。別のキーワードをお試しください。';
        return;
      }
      status.textContent = sites[provider] + '　' + rows.length + '件'
        + (lite || provider === 'apple' ? ' ・ 公式サイトで再生' : ' ・ 埋め込み再生');
      section.append(...rows.map(result));
    } catch (e) {
      if (signal.aborted) return;
      status.className = 'warning';
      status.textContent = sites[provider] + '　' + e.message;
    }
  }

  searchForm.addEventListener('submit', event => {
    event.preventDefault();
    update();
    const q = query.value.trim();
    if (!q) return error('曲名やアーティスト名を入力してください。');
    search = new AbortController();
    const {signal} = search;
    if (key) group('youtube', searchVideos(terms('youtube'), key, signal), signal);
    group('apple', searchSongs(q, signal), signal);
  });

  $('config').addEventListener('click', () => {
    apiKey.value = key;
    settings.showModal();
    apiKey.focus();
  });
  settings.addEventListener('close', () => { apiKey.value = ''; });
  keyForm.addEventListener('submit', event => {
    event.preventDefault();
    key = apiKey.value.trim();
    apiKey.value = '';
    settings.close();
    update();
    results.append(node('p', key ? 'Apple MusicとYouTubeを検索します。' : 'Apple Musicを検索します。', 'hint'));
  });

  function cancelLookup() {
    clearTimeout(timer);
    lookup?.controller.abort();
    lookup = null;
  }

  function titleFor(link) {
    if (lookup?.url === link.url) return lookup.task;
    cancelLookup();
    const controller = new AbortController();
    const task = lookupTitle(link, controller.signal).then(title => {
      if (controller.signal.aborted) return '';
      if (title && !urlTitle.value.trim()) {
        autoTitle = titleOf(title);
        urlTitle.value = autoTitle;
      }
      return title;
    });
    lookup = {url: link.url, controller, task};
    return task;
  }

  function inspect() {
    error();
    cancelLookup();
    if (autoTitle && urlTitle.value === autoTitle) urlTitle.value = '';
    autoTitle = '';
    const link = parseLink(url.value);
    if (!link) {
      info.textContent = 'YouTube・ニコニコ動画・Spotify・Apple Music・SoundCloud・Vimeoの共有URLに対応しています。';
      return;
    }
    info.textContent = sites[link.provider] + (!lite && ['youtube', 'nico'].includes(link.provider)
      ? ' ・ 対応動画をここで再生します。' : ' ・ 公式サイトで開きます。');
    if (!urlTitle.value.trim()) timer = setTimeout(() => titleFor(link), 300);
  }
  url.addEventListener('input', inspect);
  urlTitle.addEventListener('input', () => { autoTitle = ''; cancelLookup(); error(); });
  urlForm.addEventListener('submit', event => {
    event.preventDefault();
    const link = parseLink(url.value);
    if (!link) return error('対応サービスの共有URLを https:// から入力してください。');
    const raw = url.value;
    add(urlForm.querySelector('button'), async () => {
      if (!urlTitle.value.trim()) await titleFor(link);
      if (raw !== url.value) return null;
      return {url: link.url, title: titleOf(urlTitle.value || '') || titleOf(sites[link.provider] + ' ・ ' + link.id)};
    }, () => {
      if (url.value === raw) { urlForm.reset(); inspect(); }
    });
  });

  fileInput.addEventListener('change', () => error());
  fileForm.addEventListener('submit', event => {
    event.preventDefault();
    const file = fileInput.files[0];
    add(fileForm.querySelector('button'), () => ({
      file: mediaFile(file), title: titleOf(fileTitle.value) || titleOf(file.name.replace(/\.[^.]+$/, '')) || '伴奏',
    }), () => {
      if (fileInput.files[0] === file) fileForm.reset();
    });
  });

  function reset() {
    request = {};
    for (const button of busy) button.disabled = false;
    busy.clear();
    urlForm.querySelector('button').firstChild.textContent = '予約する';
    fileForm.querySelector('button').firstChild.textContent = '共有して予約';
    if (settings.open) settings.close();
    key = '';
    for (const form of [keyForm, urlForm, fileForm, searchForm]) form.reset();
    show('searchForm');
    inspect();
    update();
  }
  reset();
  function setLite(value) {
    lite = value;
    tabs.find(tab=>tab.dataset.panel === 'fileForm').hidden = lite;
    inspect();
  }
  return {reset, setLite};
}
