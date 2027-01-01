import {parseLink, lookupTitle} from './sources.js';
import {badge} from './badge.js?v=5';
import {setupSearch} from './search-ui.js?v=110';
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

export function setupPicker(reserve) {
  const $ = id => document.getElementById(id);
  const tabs = [...document.querySelectorAll('.picker [data-panel]')];
  const urlForm = $('urlForm'), fileForm = $('fileForm');
  const url = $('url'), urlTitle = $('urlTitle'), info = $('linkInfo');
  const fileInput = $('fileInput'), fileTitle = $('fileTitle');

  let lookup, timer, autoTitle = '', request;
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
      if (room === request) queueMicrotask(()=>{if (room===request) success?.();});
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

  const search = setupSearch({
    reserve,
    error,
    openURL(link) {
      show('urlForm');
      if (link) {
        url.value = link.url;
        urlTitle.value = '';
        inspect();
      }
      url.focus();
    },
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
    $('linkSite').replaceChildren(...(link?[badge(link.provider)]:[]));
    if (!link) {
      info.textContent = 'YouTube・ニコニコ動画・Spotify・Apple Music・SoundCloud・Vimeoの共有URLに対応しています。';
      return;
    }
    info.textContent = (['youtube', 'nico'].includes(link.provider)
      ? '埋め込み可能な動画は部屋で同期再生できます。' : '各自で公式サイトから再生するリンクです。');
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
    search.reset();
    for (const form of [urlForm, fileForm]) form.reset();
    show('searchForm');
    inspect();
  }
  reset();
  function setLinksOnly(value) {
    tabs.find(tab=>tab.dataset.panel === 'fileForm').hidden = value;
    if (value && !fileForm.hidden) show('searchForm');
  }
  return {reset, setLinksOnly};
}
