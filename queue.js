import {parseLink} from './sources.js';
import {validFile} from './files.js';

export const providers = {
  youtube: 'YouTube', nico: 'ニコニコ動画', spotify: 'Spotify', apple: 'Apple Music',
  soundcloud: 'SoundCloud', vimeo: 'Vimeo', file: 'ファイル', check: '同期テスト',
};
export const embedded = song => ['youtube', 'nico', 'file', 'check'].includes(song?.provider);
export const canControl = (song, user) => !!song && (song.owner === user || user === 'host');
export const validId = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
const userId = id => typeof id === 'string' && /^(host|g[0-9a-f]{32})$/.test(id);
export function clean(value, limit = 100) {
  if (typeof value !== 'string') return '';
  return Array.from(value.toWellFormed?.() ?? value).slice(0,limit).join('')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
}
export const validPosition = p => typeof p?.playing === 'boolean' && Number.isFinite(p.seconds) &&
  p.seconds >= 0 && p.seconds <= 604800;

// Never treat a remote title as HTML, or an unverified URL as a link or a frame.
// Only the host attaches the sender's authenticated ID and nickname.
function normalize(raw, owner, name) {
  if (!validId(raw?.uid) || !userId(owner)) return null;
  const song = {uid:raw.uid, title:clean(raw.title), owner, name:clean(name,16)};
  if (!song.name || !song.title) return null;
  if (raw.provider === 'check') return owner === 'host' ? {...song,provider:'check',title:'同期テスト（60秒・無音）'} : null;
  if (raw.provider === 'file') {
    return validFile(raw.mime,raw.size) ? {...song,provider:'file',mime:raw.mime,size:raw.size} : null;
  }
  const link = parseLink(raw.url);
  if (!link || link.url.length > 640) return null;
  return {...song, ...link};
}

export function readState(msg) {
  if (!Array.isArray(msg?.members) || !msg.members.length || msg.members.length > 65 ||
      !Array.isArray(msg.queue) || msg.queue.length > 30) return null;
  const members = new Map();
  for (const member of msg.members) {
    if (!Array.isArray(member)) return null;
    const [id, name] = member;
    if (!userId(id) || !clean(name,16) || members.has(id)) return null;
    members.set(id, clean(name,16));
  }
  if (!members.has('host')) return null;
  const queue = msg.queue.map(raw => normalize(raw, raw?.owner, raw?.name));
  if (queue.includes(null) || new Set(queue.map(s=>s.uid)).size !== queue.length) return null;
  return {members, queue};
}

export function change(queue, members, from, msg) {
  if (!members.has(from) || !validId(msg?.uid)) throw Error('予約を確認できません。');
  const i = queue.findIndex(song => song.uid === msg.uid);
  const next = queue.slice();
  if (msg.action === 'add') {
    if (queue.length >= 30) throw Error('予約が上限の30曲に達しました。');
    if (i >= 0) throw Error('この予約はすでに登録されています。');
    const song = normalize(msg, from, members.get(from));
    if (!song) throw Error('曲名、URLの長さ、またはファイルの形式を確認してください。');
    next.push(song);
  } else if (i < 0) {
    throw Error('曲順が変わりました。予約リストを確認してください。');
  } else if (msg.action === 'move' && from === 'host' && [-1,1].includes(msg.delta)
      && i > 0 && i+msg.delta > 0 && i+msg.delta < queue.length) {
    next.splice(i+msg.delta, 0, ...next.splice(i,1));
  } else if ((msg.action === 'skip' ? i === 0 : msg.action === 'remove' && i > 0)
      && canControl(queue[i], from)) {
    next.splice(i, 1);
  } else throw Error('この操作はできません。ホストに確認してください。');
  // Also account for multibyte names and URL escaping within transport limits.
  if (new TextEncoder().encode(JSON.stringify(next)).length > 39000) {
    throw Error('予約データがいっぱいです。曲名やURLを短くしてください。');
  }
  return next;
}
