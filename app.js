import {openRoom} from './room.js?v=2';
import {createFiles} from './files.js';
import {createPlayer} from './player.js';
import {setupPicker} from './picker.js?v=3';
import {providers, embedded, canControl, clean, validPosition, change, readState} from './queue.js';

const $ = id => document.getElementById(id);
const show = (el, value) => { el.hidden = !value; };
const say = (id, text) => { $(id).textContent = text; show($(id),text); };
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
const codeChars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeCode = () => [...crypto.getRandomValues(new Uint8Array(6))].map(n => codeChars[n%32]).join('');
const codeOf = value => value.normalize('NFKC').toUpperCase().trim();
const inviteCode = () => codeOf(new URLSearchParams(location.hash.slice(1)).get('room') || '');
const validCode = code => /^[A-Z0-9-]{4,24}$/.test(code);
const node = (tag,text) => {const el = document.createElement(tag); el.textContent = text; return el;};
const homeTitle = document.title;
const onlineOnly = new URLSearchParams(location.search).get('transport') === 'webrtc';
let hosting = true, created = makeCode(), invited = inviteCode(), session, toastTimer;
const picker = setupPicker(reserve);

function toast(message) {
  clearTimeout(toastTimer);
  say('toast',message);
  toastTimer = setTimeout(() => show($('toast'),false),3200);
}

function confirmAction(title,message,label,accept) {
  const dialog = $('confirm'), previous = session;
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = message;
  $('yes').textContent = label;
  dialog.returnValue = '';
  dialog.onclose = () => {
    if (previous === session && dialog.returnValue === 'yes') accept();
  };
  dialog.showModal();
}

function relayToken() {
  const value = new URLSearchParams(location.hash.slice(1)).get('relay');
  return /^[0-9a-f]{64}$/.test(value || '') ? value : '';
}
function roomHash(s) {
  return '#room=' + s.code + (s.token ? '&relay=' + s.token : '');
}
function relayUI() {
  const invitedLite = !hosting && !!relayToken();
  $('code').readOnly = invitedLite;
  show($('relayLabel'),hosting);
  show($('relayHint'),hosting ? $('lite').checked : invitedLite);
  if(invitedLite) $('doorTip').textContent = '予約専用モードの招待を受けています';
}
$('lite').onchange = relayUI;

function mode(host) {
  if (session) return;
  if (hosting !== host) {
    if (hosting) created = $('code').value || created;
    else invited = $('code').value;
  }
  hosting = host;
  $('make').setAttribute('aria-pressed', String(host));
  $('joinRoom').setAttribute('aria-pressed', String(!host));
  show($('random'),host);
  $('code').value = host ? created : invited;
  $('pass').value = '';
  $('passHint').textContent = host ? '任意' : '設定されている場合';
  $('codeHint').textContent = host ? '好きなIDに変更できます' : 'ホストから届いたID';
  $('doorTip').textContent = host ? '作成後に招待リンクをコピーできます' : '部屋IDは大文字・小文字を区別しません';
  if (!host && onlineOnly) $('doorTip').textContent = 'タブ間接続を使わず、WebRTCで接続します';
  relayUI();
  say('doorError','');
  busy(false);
}
function busy(active) {
  for (const input of $('doorForm').elements) input.disabled = active;
  $('make').disabled = $('joinRoom').disabled = active;
  $('enter').querySelector('span').textContent = active ? '接続中…' : hosting ? '部屋をつくる' : '部屋に入る';
}

function leave(reason = '') {
  const s = session;
  if (!s) return;
  session = null;
  clearTimeout(s.deadline);
  s.room?.close();
  s.player?.destroy();
  s.files?.destroy();
  picker.reset();
  for (const entry of s.pending.values()) {clearTimeout(entry.timer); entry.reject(Error('接続が終了しました。'));}
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  for (const id of ['room','leave','toast']) show($(id),false);
  show($('home'),true); show($('foot'),true);
  $('pass').value = '';
  busy(false);
  if (!reason) history.replaceState(null,'',location.pathname + location.search);
  if (!s.host && !s.token && reason.includes('接続できません')) {
    reason += ' つながらない場合は、ホストに「予約専用モード」での作成をお願いしてください。';
  }
  relayUI();
  say('doorError',reason);
  document.title = homeTitle;
  window.scrollTo(0,0);
}

function connected(s, status, detail) {
  if (s !== session || status === 'connecting') return;
  if (status === 'error' || status === 'closed') return leave(detail);
  if (!s.active) {
    s.active = true;
    busy(false);
    $('pass').value = '';
    document.title = s.code + ' | うたたね';
    history.replaceState(null,'',roomHash(s));
    picker.setLite(!!s.token);
    show($('home'),false); show($('foot'),false);
    show($('room'),true); show($('leave'),true);
    $('roomCode').textContent = s.code;
    say('mediaWarning','');
    window.scrollTo(0,0);
    render(s);
    if (!s.host && !s.members.has('host')) {
      s.deadline = setTimeout(() => {if(session === s) leave('部屋の情報を受信できませんでした。もう一度お試しください。');},15000);
    }
  }
  $('status').className = status;
  $('status').textContent = status === 'local' ? 'タブ間接続' : s.host ? 'ホスト' : '接続済み';
  say('notice',s.token ? '予約専用モード　招待リンクで参加できます。曲は各自で公式サイトから再生してください。' : status === 'local' ? detail : '');
}

async function start(event) {
  event.preventDefault();
  if (session) return;
  const name = clean($('nickname').value,16);
  const code = codeOf($('code').value);
  if (!name) return say('doorError','ニックネームを入力してください。');
  if (!validCode(code)) return say('doorError','部屋IDは英数字とハイフンで4〜24文字にしてください。');
  const password = $('pass').value;
  $('code').value = code;
  say('doorError','');
  busy(true);
  const s = session = {name, code, host:hosting, queue:[], members:new Map(), pending:new Map(),
    active:false, current:null, position:null, loaded:''};
  try {
    let open = openRoom;
    if (s.host ? $('lite').checked : !!relayToken()) {
      const {openRelay, newRelayToken} = await import('./relay.js?v=4');
      s.token = s.host ? await newRelayToken() : relayToken();
      if (s !== session) return;
      open = openRelay;
    }
    s.room = open({host:s.host,code,password,name,onlineOnly,token:s.token,
      onStatus:(status,detail)=>connected(s,status,detail),
      onPeer:(id,who,joined)=>{
        if (session !== s || !s.host) return;
        if (joined) s.members.set(id,clean(who,16)||'ゲスト');
        else {
          s.members.delete(id);
          s.queue = s.queue.filter(q => q.owner !== id || q.provider !== 'file' || s.files.get(q.uid).url);
        }
        publish(s);
        toast((clean(who,16)||'ゲスト')+(joined ? 'さんが参加しました' : 'さんが退出しました'));
      },
      onMessage:(from,msg)=>{if(session === s) receive(s,from,msg);}
    });
    s.id = s.room.id;
    s.members.set(s.id,name);
    s.files = createFiles({host:s.host,send:s.room.send,onUpdate:key=>{
      if(session === s && s.queue[0]?.uid === key) media(s);
    }});
    s.player = createPlayer($('media'),pos=>{
      const item = s.queue[0];
      if (session !== s || !canControl(item,s.id)) return;
      const msg = {t:'play',uid:item.uid,playing:pos.playing,seconds:pos.seconds};
      if (s.host) play(s,s.id,msg);
      else s.room.send(msg);
    },()=>{
      if(session === s && s.host && s.queue.length) action({action:'skip',uid:s.queue[0].uid});
    },msg=>{if(session === s) say('mediaWarning',msg);});
  } catch {
    leave('部屋を開けませんでした。HTTPSまたはlocalhostで開き直してください。');
  }
}

function position(s) {
  const p = s.position;
  if (!p) return null;
  return {playing:p.playing,seconds:p.seconds + (p.playing ? (performance.now()-p.time)/1000 : 0)};
}

function play(s,from,msg) {
  const first = s.queue[0];
  if (!embedded(first) || msg.uid !== first.uid || !validPosition(msg) ||
      (s.host && !canControl(first,from))) return;
  s.position = {playing:msg.playing,seconds:msg.seconds,time:performance.now()};
  const origin = s.host ? from : msg.origin;
  if (origin !== s.id && s.loaded) s.player.apply(position(s));
  if (s.host) s.room.send({t:'play',uid:first.uid,origin,...position(s)});
}

function publish(s) {
  render(s);
  s.room.send({t:'state',queue:s.queue,members:[...s.members],position:position(s)});
}

function receive(s,from,msg) {
  if (!msg || typeof msg !== 'object' || (s.host && !s.members.has(from))) return;
  if (s.token && (['file','play','sync'].includes(msg.t) || msg.provider === 'file')) return;
  if (msg.t === 'file') return s.files.receive(from,msg);
  if (msg.t === 'play') return play(s,from,msg);
  if (s.host) {
    if (msg.t === 'command' && typeof msg.request === 'string' && msg.request.length === 32) {
      let error = '';
      try {s.queue = change(s.queue,s.members,from,msg);}
      catch (e) {error = e.message;}
      if (!error) publish(s);
      s.room.send({t:'reply',request:msg.request,error},from);
    } else if (msg.t === 'sync' && msg.uid && s.queue[0]?.uid === msg.uid) {
      const p = position(s) || s.player.snapshot() || {playing:false,seconds:0};
      s.room.send({t:'play',uid:msg.uid,...p,origin:'host'},from);
    }
  } else if (msg.t === 'state') {
    const state = readState(msg);
    if (!state || !state.members.has(s.id) || (s.token && state.queue.some(item=>item.provider==='file'))) return;
    clearTimeout(s.deadline);
    const newTrack = s.current !== (state.queue[0]?.uid ?? null);
    s.queue = state.queue;
    s.members = state.members;
    render(s);
    if (newTrack && validPosition(msg.position)) play(s,from,{...msg.position,uid:s.current,origin:'host'});
  } else if (msg.t === 'reply') {
    const pending = s.pending.get(msg.request);
    if (!pending) return;
    s.pending.delete(msg.request);
    clearTimeout(pending.timer);
    if (msg.error) pending.reject(Error(clean(msg.error)));
    else pending.resolve();
  }
}

async function command(data) {
  const s = session;
  if (!s?.active) throw Error('部屋への接続を確認してください。');
  if (s.host) {
    s.queue = change(s.queue,s.members,s.id,data);
    publish(s);
    return;
  }
  const request = uid();
  return new Promise((resolve,reject)=>{
    const timer = setTimeout(()=>{
      s.pending.delete(request);
      reject(Error('応答がありません。再操作の前に予約リストを確認してください。'));
    },12000);
    s.pending.set(request,{timer,resolve,reject});
    s.room.send({...data,t:'command',request});
  });
}
function action(data) {command(data).catch(e=>toast(e.message));}
async function reserve({title,url,file}) {
  const s = session, key = uid();
  if (s.queue.length >= 30) throw Error('予約が上限の30曲に達しました。');
  if (s.token && file) throw Error('この部屋ではファイルを共有できません。');
  const data = {action:'add',uid:key,title,url};
  if (file) {
    if (!s.files.keep(key,file)) throw Error('このファイルを読み込めません。');
    Object.assign(data,{provider:'file',size:file.size,mime:file.type});
  }
  await command(data);
  if (session === s) toast(s.current === key ? '最初の曲をセットしました' : '予約リストに追加しました');
}

function control(symbol,title,fn,disabled=false) {
  const b = node('button','');
  b.className = 'icon'; b.title = title; b.setAttribute('aria-label',title);
  b.innerHTML = '<svg aria-hidden="true"><use href="#' + symbol + '"/></svg>';
  b.disabled = disabled; b.onclick = fn;
  return b;
}

function render(s) {
  const first = s.queue[0], key = first?.uid ?? null;
  if (s.current !== key) {
    s.player.destroy();
    s.loaded = '';
    s.current = key;
    s.position = null;
    say('mediaWarning','');
  }
  s.files.sync(s.queue);
  $('count').textContent = s.members.size + '人';
  $('names').replaceChildren(...[...s.members].map(([id,who])=>node('li',who+
    (id === 'host' ? '　ホスト' : '')+(id === s.id ? '（あなた）' : ''))));
  const can = canControl(first,s.id), external = first && (s.token || !embedded(first));
  $('source').textContent = first ? providers[first.provider] : '選曲待ち';
  $('trackTitle').textContent = first?.title ?? '';
  $('singer').textContent = first ? '予約　'+first.name+(first.owner === s.id ? '（あなた）':'') : '';
  document.querySelector('.stage').classList.toggle('idle',!first);
  show($('official'),first?.url);
  if (first?.url) $('official').href = first.url;
  else $('official').removeAttribute('href');
  show($('next'),can);
  show($('sync'),!s.token && embedded(first) && !s.host);
  $('playerHelp').textContent = !first ? '歌声はDiscordで。ホストはこのタブを開いたままにしてください。' :
    external ? '再生が終わったら、ホストか予約者が「次の曲へ」を押してください。' :
    (can ? 'プレーヤーの操作を参加者に共有します。' : 'ホストと予約者の操作に合わせて再生します。') +
    (first.provider === 'nico' ? ' ニコニコ動画の同期は試験対応です。' : '') +
    ' 自動で始まらないときは、各自で再生してください。';
  media(s);
  $('total').textContent = Math.max(0,s.queue.length-1)+'曲待ち';
  $('empty').textContent = first ? '次の予約はまだありません。' : '最初の曲を予約してみましょう。';
  show($('empty'),s.queue.length <= 1);
  const rows = [];
  s.queue.slice(1).forEach((song,index)=>{
    const row = node('li',''), body = node('div',''), buttons = node('div','');
    body.append(node('strong',song.title),node('small',providers[song.provider]+' ・ '+song.name));
    buttons.className = 'row';
    if (s.host) for (const delta of [-1,1]) {
      buttons.append(control(delta < 0 ? 'up':'down', song.title+(delta < 0 ? 'を上へ':'を下へ'),
        ()=>action({action:'move',uid:song.uid,delta}), delta < 0 ? !index : index === s.queue.length-2));
    }
    if (canControl(song,s.id)) buttons.append(control('close',song.title+'の予約を取り消す',()=>{
      confirmAction('予約を取り消しますか？',song.title,'取り消す',()=>action({action:'remove',uid:song.uid}));
    }));
    row.append(node('span',String(index+1).padStart(2,'0')),body,buttons);
    rows.push(row);
  });
  $('listItems').replaceChildren(...rows);
}

function media(s) {
  const first = s.queue[0], file = first?.provider === 'file' && s.files.get(first.uid);
  const playable = !s.token && embedded(first) && (!file || file.url);
  show($('media'),playable); show($('cover'),!playable);
  show($('retry'),file?.error);
  if (playable) {
    if (s.loaded !== first.uid) {
      s.loaded = first.uid;
      s.player.load(first,file?.url);
      if (s.position) s.player.apply(position(s));
    }
    return;
  }
  $('coverTitle').textContent = !first ? 'なにを歌いますか？' : file ?
    (file.error ? '音源を読み込めません' : '音源を受信中　'+file.progress+'%') : providers[first.provider]+'で再生';
  $('coverText').textContent = !first ? '予約した曲がここに表示されます' : file ?
    file.error || '受信が終わるとプレーヤーが表示されます' : '「公式で開く」から各自で再生してください';
}

$('make').onclick = ()=>{if(!hosting) mode(true);};
$('joinRoom').onclick = ()=>{if(hosting) mode(false);};
$('random').onclick = ()=>{ $('code').value = created = makeCode(); say('doorError',''); };
$('doorForm').onsubmit = start;
$('guide').onclick = ()=>$('how').showModal();
for (const x of document.querySelectorAll('dialog .x')) x.onclick = ()=>x.closest('dialog').close();
$('members').onclick = ()=>$('memberList').showModal();
$('leave').onclick = ()=>confirmAction(session.host?'部屋を閉じますか？':'退出しますか？',
  session.host?'全員が退出し、予約リストが消えます。':'未転送のファイル予約は取り消されます。',
  session.host?'部屋を閉じる':'退出する',()=>leave());
$('invite').onclick = async ()=>{
  const text = location.origin+location.pathname+roomHash(session);
  try {await navigator.clipboard.writeText(text);toast('招待リンクをコピーしました。合言葉は別に伝えてください。');}
  catch { $('share').value = text; $('copy').showModal(); $('share').select(); }
};
$('sync').onclick = ()=>{
  if(session.position) session.player.apply(position(session));
  session.room.send({t:'sync',uid:session.current});
  toast('再生位置をリクエストしました');
};
$('retry').onclick = ()=>session.files.retry(session.current);
$('next').onclick = ()=>{
  const current = session.queue[0];
  if(current) confirmAction('この曲を終了しますか？',current.title,'次の曲へ',()=>action({action:'skip',uid:current.uid}));
};
window.addEventListener('hashchange',()=>{
  if(session || !validCode(inviteCode())) return;
  invited = inviteCode();
  mode(false);
});
window.addEventListener('pagehide',()=>{if(session) leave();});
if (location.protocol === 'file:') say('doorError','公開ページまたはlocalhostで開いてください。');
else mode(!validCode(invited));
