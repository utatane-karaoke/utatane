// Only the current track is transferred. The owner serves its file to the host,
// which fans out a complete copy to requesting guests via ordered room messages.
const TYPES = new Set([
  'audio/mpeg','audio/mp3','audio/x-mp3','audio/mp4','audio/m4a','audio/x-m4a',
  'audio/aac','audio/x-aac','audio/ogg','audio/opus','audio/webm','audio/wav',
  'audio/x-wav','audio/wave','audio/vnd.wave','audio/flac','audio/x-flac',
  'video/mp4','video/webm','video/ogg','video/x-m4v','video/quicktime',
]);
export function validFile(mime, size) {
  return typeof mime === 'string' && TYPES.has(mime.toLowerCase()) &&
    Number.isSafeInteger(size) && size > 0 && size <= 25 * 1024 * 1024;
}

const CHUNK = 30 * 1024; // 40 KiB Base64, below the 48 KiB room limit
const WINDOW = 12, TIMEOUT = 45000;
const missing = '音源を取得できません。曲を追加した人の接続を確認してください。';
const timeout = '音源の転送が止まりました。再試行してください。';
const badFile = '音源の形式またはサイズを確認してください。';
const token = () => crypto.getRandomValues(new Uint32Array(2)).join('-');
const encode = b => b.toBase64 ? b.toBase64() : btoa(String.fromCharCode(...b));
const decode = s => Uint8Array.fromBase64 ? Uint8Array.fromBase64(s) : Uint8Array.from(atob(s), c => c.charCodeAt(0));
const validId = s => typeof s === 'string' && s.length > 0 && s.length <= 128;

export function createFiles({host, send, onUpdate}) {
  const files = new Map(), uploads = new Map(), waiting = new Map();
  let current, download, earlyRequest, tick, busy = false, dead = false;
  let error = '', progress = 0;
  const update = uid => queueMicrotask(() => { if (!dead) onUpdate?.(uid); });
  const post = (to, op, key, fields) => send({t:'file', uid:current.uid, op, key, ...fields}, to);
  function discard(uid) {
    const item = files.get(uid);
    if (!item) return;
    clearTimeout(item.staged);
    URL.revokeObjectURL(item.url);
    files.delete(uid);
  }
  function remember(uid, blob, local) {
    discard(uid);
    const item = {blob, local, url:URL.createObjectURL(blob)};
    // The queue update confirming a guest's submission may arrive later.
    if (local && current?.uid !== uid) item.staged = setTimeout(() => discard(uid), 90000);
    files.set(uid, item);
    update(uid);
  }
  function keep(uid, file) {
    if (dead || !validId(uid) || !(file instanceof Blob) || !validFile(file.type, file.size)) return false;
    if (current?.uid === uid && !matches(current, file)) return false;
    remember(uid, file, true);
    if (current?.uid === uid) complete();
    return true;
  }
  function matches(track, blob) {
    return track.size === blob.size && typeof track.mime === 'string' && track.mime.toLowerCase() === blob.type.toLowerCase();
  }
  function get(uid) {
    const url = files.get(uid)?.url || '';
    if (url) return {url, progress:100, error:''};
    return current?.uid === uid ? {url, progress, error} : {url, progress:0, error:''};
  }

  // One paced, round-robin sender for all recipients. At most WINDOW parts can
  // be outstanding per recipient. A vanished tab cannot queue an entire file.
  function stopUpload(to) {
    clearTimeout(uploads.get(to)?.timer);
    uploads.delete(to);
  }
  function schedule() {
    if (!tick && !busy && !dead) tick = setTimeout(pump, 7);
  }
  async function pump() {
    tick = null;
    const job = [...uploads.values()].find(j => j.sent - j.acked < WINDOW);
    if (!job) return;
    const {to, key, blob} = job;
    uploads.delete(to); uploads.set(to, job);
    busy = true;
    try {
      const index = job.sent, start = index * CHUNK;
      const bytes = new Uint8Array(await blob.slice(start, start + CHUNK).arrayBuffer());
      if (uploads.get(to) !== job) return;
      job.sent++;
      if (job.sent * CHUNK >= blob.size) stopUpload(to);
      post(to, 'part', key, {index, text:encode(bytes)});
    } catch {
      if (uploads.get(to) === job) { stopUpload(to); post(to, 'error', key); }
    } finally {
      busy = false;
      if (uploads.size) schedule();
    }
  }
  function serve(to, key) {
    const item = files.get(current.uid);
    if (uploads.get(to)?.key === key) return;
    stopUpload(to);
    if (!item || (!host && !item.local)) {
      if (host && download && to !== current.owner) {
        waiting.set(to, key);
        post(to, 'wait', key);
      } else post(to, 'error', key);
      return;
    }
    const job = {to, key, blob:item.blob, sent:0, acked:0};
    job.timer = setTimeout(() => stopUpload(to), TIMEOUT);
    uploads.set(to, job);
    schedule();
  }

  function stopDownload() {
    clearTimeout(download?.timer);
    download = null;
  }
  function fail(message) {
    stopDownload();
    error = message;
    for (const [to, key] of waiting) post(to, 'error', key);
    waiting.clear();
    update(current.uid);
  }
  function complete() {
    stopDownload();
    progress = 100; error = '';
    for (const [to, key] of waiting) serve(to, key);
    waiting.clear();
  }
  function refresh() {
    clearTimeout(download.timer);
    download.timer = setTimeout(() => fail(timeout), TIMEOUT);
  }
  function retry(uid) {
    if (dead || !current || current.uid !== uid || files.has(uid)) return;
    stopDownload();
    progress = 0; error = '';
    if (!validFile(current.mime, current.size)) return fail(badFile);
    const from = host ? current.owner : 'host';
    if (!validId(from) || (host && from === 'host')) return fail(missing);
    download = {from, key:token(), parts:[], ping:Date.now()};
    refresh();
    post(from, 'get', download.key);
    update(uid);
  }
  function accept(msg) {
    const {parts, from, key} = download;
    const expected = Math.min(CHUNK, current.size - parts.length * CHUNK);
    if (msg.index !== parts.length || typeof msg.text !== 'string' ||
        msg.text.length !== Math.ceil(expected / 3) * 4) return fail(badFile);
    let bytes;
    try { bytes = decode(msg.text); } catch { return fail(badFile); }
    if (bytes.length !== expected) return fail(badFile);
    parts.push(bytes);
    refresh();
    if (parts.length * CHUNK >= current.size) {
      try { remember(current.uid, new Blob(parts, {type:current.mime}), false); }
      catch { return fail(badFile); }
      complete();
      return;
    }
    if (parts.length % 4 === 0) post(from, 'ack', key, {count:parts.length});
    if (Date.now() - download.ping > 8000) {
      for (const [to, pending] of waiting) post(to, 'wait', pending);
      download.ping = Date.now();
    }
    const next = Math.floor(parts.length * CHUNK * 100 / current.size);
    if (next !== progress) { progress = next; update(current.uid); }
  }
  function receive(from, msg) {
    if (dead || msg?.t !== 'file' || !validId(msg.uid) || !validId(msg.key) ||
        !validId(from) || (host ? from === 'host' : from !== 'host')) return;
    const {uid, key, op} = msg;
    if (!current || uid !== current.uid) {
      // The host can request the owner's upload just before broadcasting state.
      if (!host && op === 'get') earlyRequest = {uid, key};
      return;
    }
    if (op === 'get') return serve(from, key);
    if (op === 'ack') {
      const job = uploads.get(from);
      if (job?.key === key && Number.isInteger(msg.count) && msg.count > job.acked && msg.count <= job.sent) {
        job.acked = msg.count;
        clearTimeout(job.timer);
        job.timer = setTimeout(() => stopUpload(from), TIMEOUT);
        schedule();
      }
      return;
    }
    if (!download || from !== download.from || key !== download.key) return;
    if (op === 'part') accept(msg);
    else if (op === 'error') fail(missing);
    else if (!host && op === 'wait') refresh();
  }

  function reset() {
    stopDownload();
    clearTimeout(tick); tick = null;
    for (const to of uploads.keys()) stopUpload(to);
    waiting.clear();
    progress = 0; error = '';
    current = null;
  }
  function sync(queue) {
    if (dead) return;
    const queued = new Map(queue.filter(q => q.provider === 'file' && validId(q.uid)).map(q => [q.uid, q]));
    for (const [uid, item] of files) {
      const q = queued.get(uid);
      if (!q && item.staged) continue;
      if (!q || !validFile(q.mime, q.size) || !matches(q, item.blob)) discard(uid);
      else { clearTimeout(item.staged); item.staged = null; }
    }
    const next = queued.get(queue[0]?.uid);
    if (current && next && current.uid === next.uid && current.size === next.size &&
        current.mime === next.mime && current.owner === next.owner) return;
    reset();
    if (!next) return;
    current = {uid:next.uid, size:next.size, mime:next.mime, owner:next.owner};
    if (!files.has(next.uid)) retry(next.uid);
    if (earlyRequest?.uid === next.uid) {
      serve('host', earlyRequest.key);
      earlyRequest = null;
    }
  }
  function destroy() {
    dead = true;
    reset();
    earlyRequest = null;
    for (const uid of files.keys()) discard(uid);
  }
  return {keep, get, sync, receive, retry, destroy};
}
