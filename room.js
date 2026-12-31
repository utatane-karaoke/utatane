// Star topology. The app sees guest IDs on the host and only "host" on a guest.
// WebRTC via PeerJS between browsers, BroadcastChannel between tabs of one origin.
const utf8 = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const random = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const validGuest = id => typeof id === 'string' && /^g[a-f0-9]{32}$/.test(id);
const LIMIT = 48 * 1024 + 32;
const fits = s => typeof s === 'string' && s.length <= LIMIT && utf8.encode(s).length <= LIMIT;
const authError = '合言葉が違います。主催者に確認してください。';
const lost = '主催者との接続が切れました。もう一度参加してください。';
const notFound = 'ルームに接続できません。主催者の接続状態と部屋IDを確認してください。';

// Derive once per tab. Neither the password nor a reusable credential is sent.
async function makeKey(code, password) {
  const source = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'PBKDF2', hash: 'SHA-256', iterations: 180000, salt: utf8.encode('utatane/v1/' + code),
  }, source, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
}

export function openRoom({host, code, password = '', name, onStatus, onMessage, onPeer, onlineOnly = false}) {
  const id = host ? 'host' : 'g' + random();
  // PeerJS requires non-repeated separators; lowercase x is outside the code alphabet.
  const room = 'utatane-v1-' + String(code).replaceAll('-', 'x');
  const links = new Map(); // keyed by the guest ID on both ends
  const instance = random();
  let key, peer, lobby, closed = false, status, signalUp = false;
  let dial, deadline, heartbeat, retry, localDelay;
  const event = (fn, ...args) => queueMicrotask(() => !closed && fn?.(...args));
  function report(state, detail) {
    if (!closed && state !== status) { status = state; event(onStatus, state, detail); }
  }
  function localOnly() {
    if (lobby) report('local', '同じブラウザーの別タブから参加できます。外部接続は待機中です。');
    else if (!links.size) fail('通信を開始できません。ネットワークとブラウザーを確認してください。');
  }
  function end(state, detail) {
    if (closed) return;
    closed = true;
    [dial, deadline, heartbeat, retry, localDelay].forEach(clearTimeout);
    globalThis.removeEventListener?.('pagehide', close);
    for (const link of links.values()) {
      if (link.ready) write(link, '{"t":"bye"}');
      drop(link);
    }
    lobby?.close();
    peer?.destroy();
    queueMicrotask(() => onStatus?.(state, detail));
  }
  const fail = detail => end('error', detail);
  const close = () => end('closed', 'ルームを退出しました。');
  function drop(link, reason = lost) {
    if (links.get(link.id) !== link) return;
    links.delete(link.id);
    clearTimeout(link.timer);
    link.lane?.close();
    link.conn?.close();
    if (!host) fail(reason);
    else if (link.ready) event(onPeer, link.id, link.name, false);
  }

  // Only discovery and the handshake pass through the shared lobby. After
  // mutual verification, a local pair uses a separate secret channel name.
  function write(link, text) {
    if (links.get(link.id) !== link) return;
    try {
      if (link.conn) link.conn.send(text);
      else if (link.lane) link.lane.postMessage(text);
      else lobby.postMessage({id:link.id, fromHost:host, text});
    } catch { drop(link); }
  }
  function send(data, to) {
    if (closed || (!host && to != null && to !== 'host')) return;
    let text;
    try { text = JSON.stringify({t:'data', data}); } catch { return; }
    if (!fits(text)) return;
    for (const link of links.values()) {
      if (link.ready && (!host || to == null || link.id === to)) write(link, text);
    }
  }
  function ready(link) {
    clearTimeout(link.timer);
    link.ready = true;
    link.seen = Date.now();
    if (host) {
      if (!signalUp && !link.conn) localOnly();
      event(onPeer, link.id, link.name, true);
    } else {
      clearTimeout(deadline);
      write(link, '{"t":"ready"}');
      if (link.conn) report('online', '主催者に接続しました。');
      else report('local', '同じブラウザーの主催者に接続しました。');
    }
  }

  async function authenticate(link, msg) {
    if (link.busy || (host && link.accepted)) return;
    link.busy = true;
    const nonce = host ? link.nonce : msg.nonce;
    const guest = host ? msg.name : name;
    if (typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce) ||
        typeof guest !== 'string' || !guest.trim() || guest.length > 64) return drop(link);
    const secret = await key;
    const input = role => utf8.encode(JSON.stringify([role, link.id, nonce, guest]));
    const sign = async role => hex(await crypto.subtle.sign('HMAC', secret, input(role)));
    if (!host && msg.t === 'challenge') {
      if (link.nonce) return;
      link.nonce = nonce;
      const sig = await sign('guest');
      link.busy = false;
      write(link, JSON.stringify({t:'answer', name, sig}));
      return;
    }
    const sig = msg.sig;
    if ((host || nonce === link.nonce) && typeof sig === 'string' && /^[a-f0-9]{64}$/.test(sig) &&
        await crypto.subtle.verify('HMAC', secret, Uint8Array.from(sig.match(/../g), x => parseInt(x, 16)),
          input(host ? 'guest' : 'host'))) {
      const lane = link.conn ? null : await sign('local-channel');
      const proof = host ? await sign('host') : null;
      if (closed || links.get(link.id) !== link) return;
      if (host) {
        link.name = guest;
        link.accepted = true;
        write(link, JSON.stringify({t:'welcome', nonce, sig:proof}));
      }
      if (lane) {
        link.lane = new BroadcastChannel(room + '-' + lane);
        link.lane.onmessage = e => receive(link, e.data);
      }
      if (!host) ready(link);
    } else if (host) {
      write(link, '{"t":"denied"}');
      clearTimeout(link.timer);
      link.timer = setTimeout(() => drop(link), 400);
    } else fail(authError);
  }
  function receive(link, raw) {
    if (closed || links.get(link.id) !== link || !fits(raw)) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'bye') return drop(link, 'ホストが部屋を閉じました。');
    if (link.ready) {
      link.seen = Date.now();
      if (msg.t === 'data' && 'data' in msg) event(onMessage, host ? link.id : 'host', msg.data);
    } else if (host && msg.t === 'ready' && link.accepted) ready(link);
    else if (!host && msg.t === 'denied') fail(authError);
    else if (host ? msg.t === 'answer' : msg.t === 'challenge' || msg.t === 'welcome') {
      authenticate(link, msg).catch(() => drop(link, '認証に失敗しました。HTTPS で開き直してください。'));
    }
  }
  function attach(guest, conn = null) {
    if (closed || links.size >= 64 || links.has(guest) || !validGuest(guest)) {
      conn?.close();
      return;
    }
    const link = {id:guest, conn, nonce:host ? random() : null};
    links.set(guest, link);
    link.timer = setTimeout(() => drop(link, notFound), 15000);
    const challenge = () => write(link, JSON.stringify({t:'challenge', nonce:link.nonce}));
    if (conn) {
      conn.on('data', raw => receive(link, raw));
      conn.on('close', () => drop(link));
      conn.on('error', () => drop(link));
    }
    if (host) {
      if (!conn || conn.open) challenge();
      else conn.on('open', challenge);
    }
    return link;
  }

  // Prefer the local route briefly before dialing, so one tab never joins twice.
  function setupLobby() {
    try { lobby = new BroadcastChannel(room); } catch { return; }
    lobby.onmessage = ({data:m}) => {
      if (closed || !m) return;
      if (host && m.claim) return lobby.postMessage({taken:m.claim});
      if (host && m.taken === instance) return fail('このIDの部屋は別タブで開かれています。');
      if (!host && m.claim && !peer && !links.size) return lobby.postMessage({id, fromHost:false, seek:true});
      if (!validGuest(m.id) || (!host && m.id !== id) || m.fromHost !== !host) return;
      let link = links.get(m.id);
      if (host && m.seek) { if (!link) attach(m.id); return; }
      if (!host && !link && !peer) {
        clearTimeout(dial);
        link = attach(id);
      }
      if (link && !link.conn && !link.lane) receive(link, m.text);
    };
    if (host) lobby.postMessage({claim:instance});
    else lobby.postMessage({id, fromHost:false, seek:true});
  }
  function connect() {
    if (closed || (!host && links.size)) return;
    try {
      peer = new globalThis.Peer(host ? room : id, {secure:true, debug:0});
    } catch {
      if (host) localOnly();
      else fail(notFound);
      return;
    }
    peer.on('open', () => {
      if (closed) return;
      signalUp = true;
      if (host) report('online', 'ルームを開きました。招待リンクから参加できます。');
      else if (!links.size) {
        try {
          // PeerJS binary mode fragments messages over 16 KB. JSON mode does not.
          const conn = peer.connect(room, {reliable:true, serialization:'binary'});
          if (!conn) return fail(notFound);
          attach(id, conn);
        } catch { fail(notFound); }
      }
    });
    peer.on('connection', conn => host ? attach(conn.peer, conn) : conn.close());
    peer.on('call', call => call.close());
    peer.on('error', err => {
      if (closed) return;
      if (err.type === 'unavailable-id') return fail('この部屋IDは使用中です。別のIDを選んでください。');
      if (host) { if (!signalUp) localOnly(); }
      else if (!links.get(id)?.ready) fail(notFound);
    });
    peer.on('disconnected', () => {
      if (closed || !host) return;
      signalUp = false;
      localOnly();
      clearTimeout(retry);
      retry = setTimeout(() => {
        if (!closed && peer.disconnected && !peer.destroyed) {
          try { peer.reconnect(); } catch { localOnly(); }
        }
      }, 4000);
    });
    peer.on('close', () => {
      if (closed) return;
      signalUp = false;
      if (host) localOnly();
      else fail(lost);
    });
  }

  queueMicrotask(() => {
    if (closed) return;
    if (!/^[A-Z0-9-]{4,24}$/.test(code)) return fail('部屋IDは英大文字、数字、ハイフンの4〜24文字です。');
    if (!crypto.subtle) return fail('HTTPS または localhost で開き直してください。');
    report('connecting', host ? 'ルームを開いています…' : '主催者に接続しています…');
    key = makeKey(code, password);
    key.catch(() => fail('合言葉の認証を準備できませんでした。'));
    globalThis.addEventListener?.('pagehide', close, {once:true});
    if (host || !onlineOnly) setupLobby();
    heartbeat = setInterval(() => {
      for (const link of links.values()) {
        if (!link.ready) continue;
        if (Date.now() - link.seen > 95000) drop(link);
        else write(link, '{"t":"ping"}');
      }
    }, 12000);
    if (host) localDelay = setTimeout(() => { if (!signalUp) localOnly(); }, 5000);
    else deadline = setTimeout(() => fail(notFound), 18000);
    dial = setTimeout(connect, !host && lobby ? 350 : 0);
  });
  return {id, send, close};
}
