// Wikidata structured metadata (CC0). The picker links each result to its Q item.
// https://www.mediawiki.org/wiki/Help:Extension:WikibaseCirrusSearch#haswbstatement
const endpoint = 'https://www.wikidata.org/w/api.php';
const agent = 'Utatane/1.0 (https://github.com/show999you2-alt/utatane)';
const instrumental = 'Q56612794', trailer = 'Q622550';
const music = new Set([
  'Q7366', 'Q134556', 'Q193977',          // song, single, music video
  'Q207628', 'Q2188189', 'Q105543609',   // musical works / compositions
  'Q55850593', instrumental,             // vocal track, instrumental version
]);
const filters = 'haswbstatement:P1651|P11176 haswbstatement:' +
  [...music].map(id => 'P31=' + id).join('|');
const qid = id => typeof id === 'string' && /^Q[1-9]\d{0,14}$/.test(id);
const cache = new Map();
const busy = 'Wikidata の検索が混み合っています。時間をおいてお試しください。';
const failed = 'Wikidata の曲情報を取得できませんでした。';
let cooldown = 0;

function clean(value, length = 100) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ')
    .replace(/\s+/g,' ').trim();
  return [...text].slice(0,length).join('');
}
function label(entity) {
  for (const language of ['ja','mul','en']) {
    const text = clean(entity?.labels?.[language]?.value);
    if (text) return text;
  }
  return '';
}
function claims(entity, property) {
  const rows = entity?.claims?.[property];
  if (!Array.isArray(rows)) return [];
  return rows.filter(r => r?.rank !== 'deprecated' && r?.mainsnak?.snaktype === 'value')
    .sort((a,b) => Number(b.rank==='preferred') - Number(a.rank==='preferred'));
}
function references(snaks) {
  if (!Array.isArray(snaks)) return [];
  return [...new Set(snaks.map(s => s?.datavalue?.value?.id).filter(qid))];
}
const ids = (entity,prop) => references(claims(entity,prop).map(r=>r.mainsnak));
const cancel = () => new DOMException('検索を中止しました。','AbortError');

async function api(params,signal) {
  if (signal.aborted) throw cancel();
  const url = endpoint+'?'+new URLSearchParams({origin:'*',format:'json',formatversion:'2',uselang:'ja',...params});
  const res = await fetch(url,{
    mode:'cors', credentials:'omit', referrerPolicy:'no-referrer', redirect:'error',
    headers:{'Api-User-Agent':agent}, signal,
  });
  const data = res.ok ? await res.json() : null;
  if (signal.aborted) throw cancel();
  if ([429,503].includes(res.status) || ['ratelimited','maxlag'].includes(data?.error?.code)) {
    const retry = Number(res.headers?.get?.('Retry-After')) || 60;
    cooldown = Date.now()+Math.max(5,retry)*1000;
    throw Error(busy);
  }
  if (!data || data.error) throw Error(failed);
  return data;
}

async function entities(list,props,signal) {
  if (!list.length) return new Map();
  const data = await api({action:'wbgetentities',ids:list.join('|'),props,languages:'ja|en|mul'},signal);
  if (!data.entities || typeof data.entities!=='object') throw Error(failed);
  const records = new Map();
  for (const entity of Object.values(data.entities)) {
    if (entity && typeof entity==='object' && !('missing' in entity) && list.includes(entity.id)) {
      records.set(entity.id,entity);
    }
  }
  return records;
}

// P11176 also contains profiles, comics and channels. Accept only video IDs
// and construct watch links locally. No media URLs are fetched by this module.
function videos(works) {
  const matches = [], seen = new Set();
  for (const work of works) {
    const title = label(work), classes = ids(work,'P31');
    if (!title || !classes.some(c=>music.has(c))) continue;
    const performers = ids(work,'P175'), composers = ids(work,'P86');
    for (const [property,provider] of [['P1651','youtube'],['P11176','nico']]) {
      let added=0;
      for (const statement of claims(work,property)) {
        const video = statement.mainsnak.datavalue?.value;
        const roles = references(statement.qualifiers?.P3831);
        if (typeof video!=='string' || roles.includes(trailer)) continue;
        const youtube = provider==='youtube';
        const pattern = youtube ? /^[a-zA-Z0-9_-]{11}$/ : /^(?:(?:sm|nm|so)[1-9]\d{0,11}|[1-9]\d{9})$/;
        if (!pattern.test(video)) continue;
        const url = (youtube?'https://www.youtube.com/watch?v=':'https://www.nicovideo.jp/watch/')+video;
        if (seen.has(url)) continue;
        seen.add(url);
        const specific = references(statement.qualifiers?.P175);
        const credits = specific.length ? specific : performers;
        matches.push({
          row:{title,artist:'',provider,url,source:'wikidata',catalogUrl:'https://www.wikidata.org/wiki/'+work.id,
            karaoke:classes.includes(instrumental) || roles.includes(instrumental)},
          artists:(credits.length ? credits : composers).slice(0,3), composed:!credits.length,
        });
        if (matches.length===12) return matches;
        if (++added===2) break;
      }
    }
  }
  return matches;
}

async function lookup(term,signal) {
  const search = await api({action:'query',list:'search',srnamespace:'0',srlimit:'10',srprop:'',
    srsearch:filters+' '+term},signal);
  if (!Array.isArray(search.query?.search)) throw Error(failed);
  const items = [...new Set(search.query.search.map(r=>r?.title).filter(qid))].slice(0,10);
  const works = await entities(items,'labels|claims',signal);
  const matches = videos(items.map(id=>works.get(id)));
  const people = [...new Set(matches.flatMap(m=>m.artists))];
  let labels;
  try { labels = await entities(people,'labels',signal); }
  catch (e) {
    if (signal.aborted) throw e;
    // A missing label service should not hide otherwise valid song results.
    labels = new Map();
  }
  return matches.map(({row,artists,composed}) => {
    const artist=artists.map(id=>label(labels.get(id))).filter(Boolean).join(' / ');
    return {...row,artist:artist && composed ? artist+'（作曲）' : artist};
  });
}

export async function searchWikidata(query,signal) {
  if (signal?.aborted) throw cancel();
  // Quote each word, excluding search operators supplied in the text box.
  const words = clean(query,80).normalize('NFKC').match(/[\p{L}\p{N}\p{M}]+/gu);
  if (!words) return [];
  const term = words.slice(0,8).map(w=>'"'+w+'"').join(' ');
  const cached = cache.get(term);
  if (cached && cached.until>Date.now()) return cached.rows.map(r=>({...r}));
  if (cooldown>Date.now()) throw Error(busy);
  const controller = new AbortController(), stop = () => controller.abort();
  const timeout = setTimeout(stop,12000);
  signal?.addEventListener('abort',stop,{once:true});
  try {
    const rows = await lookup(term,controller.signal);
    if (controller.signal.aborted) throw cancel();
    if (cache.size>=24) cache.delete(cache.keys().next().value);
    cache.set(term,{until:Date.now()+(rows.length?600000:90000),rows});
    return rows.map(r=>({...r}));
  } catch (e) {
    if (signal?.aborted) throw cancel();
    if (controller.signal.aborted) throw Error('Wikidata の検索がタイムアウトしました。');
    throw Error(e?.message===busy ? busy : failed);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort',stop);
  }
}
