// 公開ページのリンクと、曲名・投稿者などの文字情報だけを扱う。
const YOUTUBE = /^[\w-]{11}$/;
const NUMBER = /^[1-9]\d{0,17}$/;
const VIDEO = 'https://www.youtube.com/watch?v=';
const JP_STORE = 'https://itunes.apple.com/';
const LIMIT = 12;

function link(provider, id, url) {
  return { provider, id, url };
}

// 通常の共有URL・短縮URL・埋め込みURLを共通の形にする。
// リダイレクトをたどらず、許可したホストとパスだけから公開用のURLを作り直す。
export function parseLink(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  const text = raw.trim().replace(/^<([^<>]+)>$/, '$1');
  if (!/^https:\/\/[a-z0-9.-]+\//i.test(text) || /[\s\\<>\u0000-\u001f\u007f]/.test(text)) return null;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  const { hostname: host, pathname, searchParams: params } = parsed;
  const path = pathname.replace(/\/$/, '');
  const only = name => params.getAll(name).length === 1 ? params.get(name) : '';
  const yt = id => YOUTUBE.test(id) ? link('youtube', id, VIDEO + id) : null;
  let match;

  if (host === 'youtu.be') return yt(path.slice(1));
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(host)) {
    if (path === '/watch') return yt(only('v'));
    return yt(path.match(/^\/(?:shorts|live|embed|v)\/([\w-]+)$/)?.[1] || '');
  }
  if (host === 'www.youtube-nocookie.com' || host === 'youtube-nocookie.com') {
    return yt(path.match(/^\/embed\/([\w-]+)$/)?.[1] || '');
  }

  if (['www.nicovideo.jp', 'nicovideo.jp', 'sp.nicovideo.jp', 'embed.nicovideo.jp', 'nico.ms'].includes(host)) {
    const id = host === 'nico.ms' ? path.slice(1) : path.match(/^\/watch\/([a-z0-9]+)$/)?.[1] || '';
    return /^(?:(?:sm|nm|so)[1-9]\d{0,11}|[1-9]\d{9})$/.test(id)
      ? link('nico', id, 'https://www.nicovideo.jp/watch/' + id) : null;
  }

  if (['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(host)) {
    match = host === 'player.vimeo.com' ? path.match(/^\/video\/(\d+)$/)
      : path.match(/^\/(?:channels\/[\w-]+\/|groups\/[\w-]+\/videos\/)?(\d+)$/);
    if (!match || !NUMBER.test(match[1]) || params.has('h')) return null;
    return link('vimeo', match[1], 'https://vimeo.com/' + match[1]);
  }

  if (host === 'open.spotify.com') {
    match = path.match(/^\/(?:intl-[a-z]{2}\/)?(?:embed\/)?(track|album|playlist|episode)\/([0-9A-Za-z]{22})$/);
    return match ? link('spotify', match[2], 'https://open.spotify.com/' + match[1] + '/' + match[2]) : null;
  }

  if (['music.apple.com', 'itunes.apple.com'].includes(host)) {
    match = path.match(/^\/([a-z]{2})\/(album|song|music-video)\/(?:([^/]+)\/)?(?:id)?([1-9]\d{0,17})$/);
    if (!match) return null;
    const [, country, kind, slug, item] = match;
    const track = only('i');
    if (params.has('i') && (kind !== 'album' || !NUMBER.test(track))) return null;
    if (slug && /%(?:2f|5c|00)/i.test(slug)) return null;
    const canonical = 'https://music.apple.com/' + country + '/' + kind + '/'
      + (slug ? slug + '/' : '') + item + (track ? '?i=' + track : '');
    return link('apple', track || item, canonical);
  }

  if (['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'].includes(host)) {
    match = path.match(/^\/([a-z0-9_-]{1,100}\/(?:sets\/)?[a-z0-9_-]{1,255})$/i);
    if (!match || /^(?:search|discover|settings|you|connect|redirect)\//i.test(match[1])) return null;
    return link('soundcloud', match[1], 'https://soundcloud.com/' + match[1]);
  }

  // 公式の短縮サービスの不透明なIDはそのまま保持。追加パラメーターは引き継がない。
  if ((host === 'on.soundcloud.com' || host === 'spotify.link') && /^\/[a-zA-Z0-9_-]{4,64}$/.test(path)) {
    return link(host === 'spotify.link' ? 'spotify' : 'soundcloud', path.slice(1), 'https://' + host + path);
  }
  return null;
}

function clean(value, size = 180) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(text).slice(0, size).join('');
}

// 外部サイトで開く検索先。入力したキーワードにURLの構造を変えさせない。
export function searchUrl(provider, q) {
  const term = encodeURIComponent(clean(q).replace(/[\ud800-\udfff]/gu, '\ufffd'));
  switch (provider) {
    case 'youtube': return 'https://www.youtube.com/results?search_query=' + term;
    case 'nico': return 'https://www.nicovideo.jp/search/' + term;
    case 'vimeo': return 'https://vimeo.com/search?q=' + term;
    case 'spotify': return 'https://open.spotify.com/search/' + term;
    case 'apple': return 'https://music.apple.com/jp/search?term=' + term;
    case 'soundcloud': return 'https://soundcloud.com/search/sounds?q=' + term;
    default: return '';
  }
}

const oEmbed = new Map([
  ['youtube', 'https://www.youtube.com/oembed'],
  ['vimeo', 'https://vimeo.com/api/oembed.json'],
  ['soundcloud', 'https://soundcloud.com/oembed'],
  ['spotify', 'https://open.spotify.com/oembed'],
]);

function abortError() {
  return new DOMException('検索を中止しました。', 'AbortError');
}

class ServiceError extends Error {}

async function metadata(endpoint, params, signal, key = '', timeout = 10000) {
  if (signal?.aborted) throw abortError();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, timeout);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const res = await fetch(endpoint + '?' + new URLSearchParams(params), {
      mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: key ? 'strict-origin' : 'no-referrer',
      headers: key ? { 'X-Goog-Api-Key': key } : {},
      signal: controller.signal,
    });
    if (res.status === 429) throw new ServiceError('検索が集中しています。時間をおいてもう一度お試しください。');
    if (key && [400, 401, 403].includes(res.status)) {
      throw new ServiceError('YouTube の API キー、サイトの利用制限、検索上限をご確認ください。');
    }
    if (!res.ok) throw new ServiceError('検索サービスが応答しません。公式サイトでお試しください。');
    const data = await res.json();
    if (signal?.aborted) throw abortError();
    return data;
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (controller.signal.aborted) throw new Error('検索がタイムアウトしました。もう一度お試しください。');
    if (error instanceof ServiceError) throw error;
    throw new Error('検索結果を取得できません。通信環境を確認するか、公式サイトで検索してください。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

// CORS制限や非公開動画などで取得できない場合は、入力された曲名をそのまま使う。
export async function lookupTitle(linkOrUrl, signal) {
  try {
    const target = parseLink(typeof linkOrUrl === 'string' ? linkOrUrl : linkOrUrl?.url);
    if (!target) return '';
    if (target.provider === 'apple') {
      const country = new URL(target.url).pathname.split('/')[1];
      const data = await metadata(JP_STORE + 'lookup', { country, id: target.id, lang: 'ja_jp' }, signal, '', 4000);
      const row = data?.results?.[0];
      return clean(row?.trackName || row?.collectionName);
    }
    const endpoint = oEmbed.get(target.provider);
    if (!endpoint) return '';
    const data = await metadata(endpoint, { format: 'json', url: target.url }, signal, '', 4000);
    return clean(data?.title);
  } catch {
    return '';
  }
}

function results(rows, mapper) {
  if (!Array.isArray(rows)) throw new Error('検索結果を読み取れません。公式サイトで検索してください。');
  const seen = new Set();
  const output = [];
  for (const row of rows) {
    const { source, title, artist } = mapper(row);
    if (!source || !title) continue;
    const id = source.provider + ':' + source.id;
    if (seen.has(id)) continue;
    seen.add(id);
    output.push({ title, artist, url: source.url, provider: source.provider });
    if (output.length === LIMIT) break;
  }
  return output;
}

// iTunes Search API（日本ストア）。試聴URL・画像・歌詞は取得先として使わない。
export async function searchSongs(query, signal) {
  const term = clean(query);
  if (!term) return [];
  const data = await metadata(JP_STORE + 'search', {
    term, country: 'JP', lang: 'ja_jp', media: 'music', entity: 'song', limit: LIMIT,
  }, signal);
  return results(data?.results, row => {
    const source = parseLink(row?.trackViewUrl);
    return {
      source: source?.provider === 'apple' ? source : null,
      title: clean(row?.trackName), artist: clean(row?.artistName),
    };
  });
}

// YouTube の検索結果には文字参照が含まれる。HTMLとして解釈せず、文字列だけを返す。
function displayText(value) {
  const named = { amp: '&', quot: '"', lt: '<', gt: '>', apos: "'", nbsp: ' ' };
  if (typeof value !== 'string') return '';
  return clean(value.replace(/&(amp|quot|lt|gt|apos|nbsp|#\d{1,7}|#x[\da-fA-F]{1,6});/g, (token, name) => {
    if (name[0] !== '#') return named[name];
    const cp = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : token;
  }));
}

export async function searchVideos(query, apiKey, signal) {
  const q = clean(query);
  if (!q) return [];
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key || /\s/.test(key)) throw new Error('YouTube Data API のキーを入力してください。');
  const data = await metadata('https://youtube.googleapis.com/youtube/v3/search', {
    part: 'snippet', q, type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true',
    relevanceLanguage: 'ja', regionCode: 'JP', maxResults: LIMIT,
    fields: 'items(id/videoId,snippet(title,channelTitle))',
  }, signal, key);
  return results(data?.items, item => {
    const id = item?.id?.videoId;
    return {
      source: typeof id === 'string' && YOUTUBE.test(id) ? parseLink(VIDEO + id) : null,
      title: displayText(item?.snippet?.title), artist: displayText(item?.snippet?.channelTitle),
    };
  });
}
