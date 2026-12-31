// VocaDB・UtaiteDB・TouhouDBの曲情報と動画IDのみを使う。各結果の catalogUrl を出典として表示する。
// https://wiki.vocadb.net/docs/public-api  /  https://wiki.vocadb.net/docs/license
import {parseLink} from './sources.js';

const catalogs = new Map([
  ['vocadb', {name:'VocaDB', base:'https://vocadb.net'}],
  ['utaite', {name:'UtaiteDB', base:'https://utaitedb.net'}],
  ['touhou', {name:'TouhouDB', base:'https://touhoudb.com'}],
]);
const LIMIT = 20;
const cache = new Map();
const aborted = () => new DOMException('検索を中止しました。', 'AbortError');
class CatalogError extends Error {}

function text(value, limit = 180) {
  if (typeof value !== 'string') return '';
  return Array.from(value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim()).slice(0, limit).join('');
}

function normalize(s) {
  return s.normalize('NFKC').toLowerCase().replace(/[\u30a1-\u30f6]/g, c =>
    String.fromCharCode(c.charCodeAt(0) - 96)).replace(/\s/g, '');
}

function alternateKana(s) {
  if (/^[ぁ-ゖー\s]+$/.test(s)) return s.replace(/[ぁ-ゖ]/g, c => String.fromCharCode(c.charCodeAt(0) + 96));
  if (/^[ァ-ヶー\s]+$/.test(s)) return s.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96));
  return '';
}

function names(row) {
  const aliases = Array.isArray(row?.names) ? row.names.map(entry => entry?.value) : [];
  return [row?.name, row?.defaultName, ...aliases].map(n => text(n)).filter(Boolean);
}

function matches(row, query) {
  const normalized = normalize(query);
  return names(row).some(n => normalize(n) === normalized);
}

function valid(row) {
  return Number.isSafeInteger(row?.id) && row.id > 0 && !row.deleted && !row.mergedTo;
}

async function get({base, name, signal}, kind, params) {
  const url = base + '/api/' + kind + '?' + new URLSearchParams({lang:'Japanese', ...params});
  const response = await fetch(url, {
    credentials: 'omit', mode: 'cors', redirect: 'error', referrerPolicy: 'strict-origin', signal,
  });
  if (response.status === 429) throw new CatalogError(name + 'の検索が混み合っています。しばらく待ってからお試しください。');
  if (!response.ok) throw new CatalogError(name + 'に接続できません。公式サイトの検索をお試しください。');
  const data = await response.json();
  if (signal.aborted) throw aborted();
  if (!Array.isArray(data?.items)) throw new CatalogError(name + 'の検索結果を読み取れませんでした。');
  return data.items.filter(valid);
}

function songs(ctx, params) {
  return get(ctx, 'songs', {
    fields:'PVs,Names', onlyWithPvs:true, maxResults:32,
    preferAccurateMatches:true, nameMatchMode:'Words', sort:'RatingScore', ...params,
  });
}

async function byArtist(ctx, query, partial) {
  const artists = await get(ctx, 'artists', {
    query, fields:'Names', maxResults:4, sort:'SongCount', preferAccurateMatches:true,
    nameMatchMode: partial ? 'Partial' : 'Exact',
  });
  const artist = artists.find(row => matches(row, query)) || (partial && artists.length === 1 && artists[0]);
  if (!artist) return [];
  return songs(ctx, {'artistId[]':artist.id});
}

function source(pv) {
  if (!pv || pv.disabled) return null;
  const service = text(pv.service).toLowerCase();
  const prefix = service === 'niconicodouga' ? 'https://nico.ms/'
    : service === 'youtube' ? 'https://youtu.be/' : null;
  if (!prefix) return null;
  const link = parseLink(pv.pvId ? prefix + pv.pvId : pv.url);
  if (!link || link.provider !== (service === 'youtube' ? 'youtube' : 'nico')) return null;
  if (pv.pvId && link.id !== pv.pvId) return null;
  return link;
}

// PVType は Original / Other / Reprint の別で、伴奏かどうかは表さない。
// 動画名の明示を優先し、インスト曲も伴奏の候補とする。歌入り表記は除く。
function backing(song, pv) {
  const label = text(pv.name).normalize('NFKC');
  const on = /on[\s_-]*vocals?|オン[\s_-]*(?:ボ|ヴォ)|歌(?:入り|あり|有り)|ボーカル入り|歌ってみた/i;
  const off = /off[\s_-]*vocals?|オフ[\s_-]*(?:ボ|ヴォ)|歌(?:無し|なし)|ボーカルなし|カラオケ|karaoke|ニコカラ|\binst(?:rumental)?\b/i;
  if (on.test(label)) return false;
  if (off.test(label)) return true;
  const title = text(song.name || song.defaultName).normalize('NFKC');
  return !on.test(title) && (song.songType === 'Instrumental' || off.test(title));
}

function collect({base, db}, rows, query) {
  const seen = new Set();
  const count = {youtube:0, nico:0};
  const items = [];
  // Exact alias matches first. Keep VocaDB's rating order within each group.
  const ranked = rows.map(song => ({song, exact:matches(song, query)})).sort((a,b) => b.exact - a.exact);
  for (const {song} of ranked) {
    if (!Array.isArray(song.pvs)) continue;
    // Keep at most one regular and one backing version per song and platform.
    const candidates = new Map();
    for (const pv of song.pvs) {
      const link = source(pv);
      if (!link || seen.has(link.url)) continue;
      const karaoke = backing(song, pv);
      const priority = pv.pvType === 'Original' ? 0 : pv.pvType === 'Reprint' ? 2 : 1;
      const key = link.provider + ':' + karaoke;
      if (priority >= (candidates.get(key)?.priority ?? Infinity)) continue;
      const title = text(song.name) || text(song.defaultName) || names(song)[0] || text(pv.name);
      if (!title) continue;
      candidates.set(key, {priority, item:{
        title, artist:text(song.artistString) || text(pv.author),
        url:link.url, provider:link.provider, source:db, catalogUrl:base + '/S/' + song.id, karaoke,
      }});
    }
    for (const {item} of candidates.values()) {
      if (count[item.provider] >= LIMIT || seen.has(item.url)) continue;
      count[item.provider]++;
      seen.add(item.url);
      items.push(item);
    }
    if (count.youtube === LIMIT && count.nico === LIMIT) break;
  }
  return items;
}

export async function searchCatalog(query, signal, db = 'vocadb') {
  if (signal?.aborted) throw aborted();
  if (!catalogs.has(db)) throw new CatalogError('検索先を選び直してください。');
  const q = text(query, 120).normalize('NFKC');
  if (!q) return [];
  const key = db + ':' + q.toLowerCase();
  const prior = cache.get(key);
  if (prior && prior.until > Date.now()) return prior.items.map(item => ({...item}));
  const ctrl = new AbortController();
  const ctx = {...catalogs.get(db), db, signal:ctrl.signal};
  const cancel = () => ctrl.abort();
  signal?.addEventListener('abort', cancel, {once:true});
  const timer = setTimeout(cancel, 12000);
  let rows = [];
  try {
    rows = await songs(ctx, {query:q});
    if (!rows.length) {
      const alternate = alternateKana(q);
      if (alternate && alternate !== q) rows = await songs(ctx, {query:alternate});
    }
    if (!rows.some(song => matches(song, q))) {
      const fromArtist = await byArtist(ctx, q, !rows.length);
      if (fromArtist.length) rows.unshift(...fromArtist);
    }
    if (signal?.aborted) throw aborted();
    const items = collect(ctx, rows, q);
    // Short-lived, bounded, in-memory cache. No persistence or background polling.
    if (cache.size >= 24) cache.delete(cache.keys().next().value);
    cache.set(key, {until: Date.now() + 5 * 60 * 1000, items});
    return items.map(item => ({...item}));
  } catch (error) {
    if (signal?.aborted) throw aborted();
    // Artist lookup is supplementary; preserve usable title matches if it fails.
    const partial = collect(ctx, rows, q);
    if (partial.length) return partial;
    if (ctrl.signal.aborted) throw new CatalogError(ctx.name + 'の検索がタイムアウトしました。');
    if (error instanceof CatalogError) throw error;
    throw new CatalogError(ctx.name + 'から曲情報を取得できません。公式サイトでも検索できます。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
