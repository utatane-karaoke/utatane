import {parseLink, searchUrl, lookupTitle, searchVideos} from './sources.js';
import {badge} from './badge.js?v=5';
import {searchCatalog} from './catalog.js?v=5';
import {searchWikidata} from './wikidata.js?v=5';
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

  const dbName={vocadb:'VocaDB',utaite:'UtaiteDB',touhou:'TouhouDB',wikidata:'Wikidata',api:'YouTube'};
  let db='all',filter='both',current=null;
  const filters = [...$('providers').querySelectorAll('button')];
  for(const b of filters) {
    const site=b.dataset.site;
    if(site!=='both') b.replaceChildren(badge(site));
    b.addEventListener('click',()=>{
      filter=site;
      for(const chip of filters) chip.setAttribute('aria-pressed', String(chip===b));
      if(current) populate();
    });
  }

  function help() {
    const sources=db==='all'?'公開データベース4件':dbName[db];
    $('searchHelp').textContent=key ? sources+'の登録動画とYouTube公式検索を使います。' :
      sources+'の登録動画を検索します。曲名だけで探すのがおすすめです。';
  }

  function update() {
    search?.abort();
    search = current = null;
    results.replaceChildren();
    error();
    for (const [provider,a] of destinations) a.href=searchUrl(provider,terms(provider));
  }
  query.addEventListener('input',update);
  karaoke.addEventListener('change',()=>{
    for (const [provider,a] of destinations) a.href=searchUrl(provider,terms(provider));
    if (current && key) searchForm.requestSubmit();
    else if (current) populate();
  });

  function result(row) {
    if (current.cards.has(row.url)) return current.cards.get(row.url);
    const card=node('div','','result'), body=node('div','','resultBody');
    const line=node('div','','byline');
    line.append(badge(row.provider));
    if (row.karaoke) line.append(node('span','伴奏候補','backing'));
    if (row.catalogUrl) {
      const a=node('a', dbName[row.source], 'credit');
      a.href=row.catalogUrl; a.target='_blank'; a.rel='noopener noreferrer';
      line.append(a);
    }
    const label=node('a',row.title,'resultTitle');
    label.href=row.url; label.target='_blank'; label.rel='noopener noreferrer';
    body.append(line,label,node('small',row.artist));
    const button=node('button','予約','mono');
    button.type='button';
    button.setAttribute('aria-label',sites[row.provider]+'の「'+row.title+'」を予約');
    button.onclick=()=>add(button,()=>({title:titleOf(row.title),url:row.url}),()=>{
      button.textContent='予約済み';
      setTimeout(()=>{if (!busy.has(button)) button.textContent='予約';},2400);
    });
    card.append(body,button);
    current.cards.set(row.url,card);
    return card;
  }

  function populate() {
    const {groups,waiting,errors,term}=current;
    const take=row=>filter==='both'||row.provider===filter;
    const flat=[];
    // Interleave catalogs so a popular query does not initially hide a whole site.
    const arrays=[...groups.values()];
    const seen=new Set();
    for (let i=0;i<Math.max(0,...arrays.map(x=>x.length));i++) {
      for (const rows of arrays) {
        const row=rows[i];
        if(row && take(row) && !seen.has(row.url)) {
          seen.add(row.url);
          if (!current.entries.has(row.url)) current.entries.set(row.url,row);
          flat.push(current.entries.get(row.url));
        }
      }
    }
    const exact = v=>v.normalize('NFKC').trim().toLowerCase()===term.normalize('NFKC').trim().toLowerCase();
    const rank=r=>Number(exact(r.title))*2 + Number(r.karaoke && karaoke.checked)*3;
    flat.sort((a,b)=>rank(b)-rank(a));
    const youtube=flat.filter(r=>r.source==='api');
    const catalog=flat.filter(r=>r.source!=='api');
    const prev=results.scrollTop;
    const content=document.createDocumentFragment();
    const summary=node('div','','resultsHeader');
    if(flat.length) {
      summary.append(node('strong',flat.length+'件の動画'));
      if(karaoke.checked && !flat.some(r=>r.karaoke)) summary.append(node('small','伴奏の表記なし。歌入りの可能性があります。'));
    }
    if(waiting.size) summary.append(node('small','検索中…'));
    else if(!flat.length) summary.append(node('p',errors.size===groups.size && groups.size ?
      '曲情報を取得できませんでした。通信環境を確認してください。' :
      '該当する登録動画がありません。曲名を短くするか、動画のURLを貼ってください。','hint'));
    content.append(summary);
    if(youtube.length) {
      content.append(node('h3','YouTube 公式検索'),...youtube.map(result));
      if(catalog.length) content.append(node('h3','データベースの登録曲'));
    }
    if(catalog.length) content.append(...catalog.map(result));
    if(catalog.some(r=>r.catalogUrl && r.source!=='wikidata')) {
      const license=node('a','CC BY 4.0');
      license.href='https://creativecommons.org/licenses/by/4.0/';license.target='_blank';license.rel='noopener noreferrer';
      const note=node('small','動画情報は各出典より表示用に編集（','creditNote');
      note.append(license,'、WikidataはCC0）。');
      content.append(note);
    }
    if(errors.size) {
      const offline=node('details','','lookupError');
      offline.append(node('summary',[...errors.keys()].map(k=>dbName[k]).join('・')+' の検索に失敗'));
      for(const msg of new Set(errors.values())) offline.append(node('small',msg));
      content.append(offline);
    }
    results.replaceChildren(content);
    results.scrollTop=prev;
  }

  searchForm.addEventListener('submit', event=>{
    event.preventDefault();
    update();
    const original=query.value.trim();
    if (!original) return error('曲名やアーティスト名を入力してください。');
    const link=parseLink(original) || (/^(sm|nm|so)\d+$/.test(original)?parseLink('https://nico.ms/'+original):null);
    if(link) {
      url.value=link.url; urlTitle.value='';
      show('urlForm'); inspect(); return;
    }
    if (/https?:\/\//i.test(original)) return error('URLは「URL」タブで指定してください。');
    const term=original.replace(/\s+(?:カラオケ|ニコカラ|karaoke|off[ -]?vocal)$/i,'').trim();
    search=new AbortController();
    const {signal}=search;
    const names=db==='all'?['vocadb','utaite','touhou','wikidata']:[db];
    if (key) names.unshift('api');
    const run=current={term,cards:new Map(),entries:new Map(),groups:new Map(names.map(k=>[k,[]])),waiting:new Set(names),errors:new Map()};
    populate();
    results.scrollTop=0;
    for(const source of names) {
      const task=source==='api'?searchVideos(terms('youtube'),key,signal):
        source==='wikidata'?searchWikidata(term,signal):searchCatalog(term,signal,source);
      task.then(rows=>{
        if (signal.aborted) return;
        if(source==='api') rows=rows.map(row=>({...row,source,karaoke:/カラオケ|オフボーカル|off[ -]?vocal|karaoke/i.test(row.title)}));
        run.groups.set(source,rows);
      }).catch(e=>{if(!signal.aborted) run.errors.set(source,e.message);})
        .finally(()=>{ if (!signal.aborted && run===current) {run.waiting.delete(source);populate();} });
    }
  });

  $('config').onclick=()=>{ $('db').value=db; apiKey.value=key;settings.showModal(); };
  settings.addEventListener('close',()=>{apiKey.value='';});
  keyForm.addEventListener('submit',e=>{
    e.preventDefault();
    key=apiKey.value.trim();apiKey.value='';
    db=$('db').value;
    settings.close();
    update();help();
    if (query.value.trim()) searchForm.requestSubmit();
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
    if (settings.open) settings.close();
    key = '';db='all';filter='both';
    for(const button of filters) button.setAttribute('aria-pressed', String(button.dataset.site==='both'));
    help();
    $('moreSites').open=false;
    for (const form of [keyForm, urlForm, fileForm, searchForm]) form.reset();
    show('searchForm');
    inspect();
    update();
  }
  reset();
  function setLinksOnly(value) {
    tabs.find(tab=>tab.dataset.panel === 'fileForm').hidden = value;
    if (value && !fileForm.hidden) show('searchForm');
  }
  return {reset, setLinksOnly};
}
