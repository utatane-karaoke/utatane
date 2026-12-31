// The room sends transport commands only. Embedded media stays in its native
// player; a local blob URL is owned (and eventually revoked) by the caller.
const NICO = 'https://embed.nicovideo.jp';
const YOUTUBE = 'https://www.youtube.com';
const TAP = '再生がブロックされました。プレーヤーの再生ボタンを押してください。';
const UNAVAILABLE = 'ここでは再生できません。元のサイトで開いてください。';
const now = () => performance.now() / 1000;
const elapsed = s => s.seconds + (s.playing ? now() - s.at : 0);
let youtubeReady;
let playerSerial = 0;

function getYouTube() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeReady) return youtubeReady;
  youtubeReady = new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    const script = document.createElement('script');
    const timeout = setTimeout(fail, 15000);
    function fail() {
      clearTimeout(timeout);
      script.remove();
      if (window.onYouTubeIframeAPIReady === ready) window.onYouTubeIframeAPIReady = previous;
      youtubeReady = null;
      reject(new Error('YouTube SDK unavailable'));
    }
    function ready() {
      clearTimeout(timeout);
      window.onYouTubeIframeAPIReady = previous;
      resolve(window.YT);
      previous?.();
    }
    window.onYouTubeIframeAPIReady = ready;
    script.async = true;
    script.onerror = fail;
    script.src = YOUTUBE + '/iframe_api';
    document.head.append(script);
  });
  return youtubeReady;
}

function frame(ctx, url) {
  const el = document.createElement('iframe');
  el.src = url.href;
  el.title = ctx.item.title || '動画プレーヤー';
  el.referrerPolicy = 'strict-origin-when-cross-origin';
  el.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  el.allowFullscreen = true;
  el.style.cssText = 'display:block;width:100%;height:100%;min-height:208px;border:0;';
  return el;
}

function visible(el) {
  if (document.hidden) return false;
  const r = el.getBoundingClientRect();
  const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(0, r.left));
  const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(0, r.top));
  return w * h > r.width * r.height / 2;
}

async function youtube(ctx) {
  const url = new URL('/embed/' + ctx.item.id, YOUTUBE);
  url.search = new URLSearchParams({
    origin: location.origin, enablejsapi: '1', autoplay: '0', playsinline: '1', controls: '1'
  });
  const el = frame(ctx, url);
  ctx.slot.append(el);
  const yt = await getYouTube();
  if (ctx.signal.aborted) return;
  let cue = 0;
  let timer;
  const player = new yt.Player(el, { events: {
    onReady({target}) {
      if (ctx.signal.aborted) return;
      function read() {
        const code = target.getPlayerState();
        return { playing: code === 1 || code === 3,
          seconds: code === 5 || code === -1 ? cue : target.getCurrentTime() || 0 };
      }
      ctx.ready(read, goal => {
        const state = target.getPlayerState();
        // A seek from an unstarted video would start it even for a pause command.
        if (!goal.playing && [-1, 0, 5].includes(state)) {
          cue = goal.seconds;
          target.cueVideoById({videoId: ctx.item.id, startSeconds: cue});
          return;
        }
        if (goal.playing && state !== 1 && !visible(el)) {
          ctx.block('画面にプレーヤーを表示してから、再生ボタンを押してください。');
          return;
        }
        if (Math.abs(read().seconds - goal.seconds) > 0.45) target.seekTo(goal.seconds, true);
        if (goal.playing) target.playVideo();
        else target.pauseVideo();
      });
      // The IFrame API has no separate seek event.
      timer = setInterval(() => {
        if ([1, 2].includes(target.getPlayerState())) ctx.change(read());
      }, 550);
    },
    onStateChange({data, target}) {
      if (data === 0) ctx.finish();
      if (data === 1 || data === 2) {
        ctx.change({playing: data === 1, seconds: target.getCurrentTime() || 0});
      }
    },
    onAutoplayBlocked() { ctx.block(TAP); },
    onError({data}) {
      ctx.block(data === 153 ? 'YouTube が掲載元を確認できません。HTTPS の公開ページから開き直してください。' : UNAVAILABLE);
    }
  }});
  ctx.signal.addEventListener('abort', () => {
    clearInterval(timer);
    player.destroy();
  });
}

// NicoNico's iframe is native. Its optional messaging protocol is undocumented,
// so retain the iframe controls and external link even if messaging is absent.
function nico(ctx) {
  const playerId = 'utatane-' + (++playerSerial);
  const url = new URL('/watch/' + ctx.item.id, NICO);
  url.search = new URLSearchParams({jsapi: '1', playerId});
  const el = frame(ctx, url);
  let loaded = false;
  let playing = false;
  let seconds = 0;
  let seek = null;
  const read = () => ({playing, seconds});
  function send(eventName, data) {
    el.contentWindow?.postMessage({sourceConnectorType: 1, eventName, playerId, data}, NICO);
  }
  function position(time) {
    if (Math.abs(time - seconds) > 0.45) send('seek', {time: Math.round(time * 1000)});
  }
  window.addEventListener('message', e => {
    if (e.origin !== NICO || e.source !== el.contentWindow || e.data?.playerId !== playerId) return;
    const {eventName, data} = e.data;
    if (eventName === 'error') ctx.block(UNAVAILABLE);
    if (eventName === 'player-error:video:play') ctx.block(TAP);
    if (eventName === 'loadComplete' && !loaded) {
      loaded = true;
      ctx.ready(read, goal => {
        seek = null;
        if (!goal.playing) send('pause');
        if (goal.playing && !playing) {
          seek = goal.seconds;
          send('play');
        } else {
          position(goal.seconds);
        }
      });
    }
    if (!loaded || !data) return;
    if (eventName === 'playerMetadataChange' && Number.isFinite(data.currentTime)) {
      seconds = Math.max(0, data.currentTime / 1000);
      if (playing || seconds > 0) ctx.change(read());
    }
    if (eventName === 'statusChange' || eventName === 'playerStatusChange') {
      if (data.playerStatus === 4) {
        playing = false;
        ctx.finish();
      } else if (data.playerStatus === 2 || data.playerStatus === 3) {
        playing = data.playerStatus === 2;
        if (playing && seek !== null) {
          position(seek);
          seek = null;
        }
        ctx.change(read());
      }
    }
  }, {signal: ctx.signal});
  ctx.slot.append(el);
}

function localFile(ctx, objectUrl) {
  const audio = /^audio\//i.test(ctx.item.mime || '');
  const el = document.createElement(audio ? 'audio' : 'video');
  el.controls = true;
  el.preload = 'metadata';
  el.playsInline = true;
  el.setAttribute('aria-label', ctx.item.title || '伴奏ファイル');
  if (audio) {
    const cover = document.createElement('div');
    cover.style.cssText = 'display:grid;place-items:center;align-content:center;gap:22px;height:100%;min-height:208px;background:#102f35;color:#fffdf6';
    const wave = document.createElement('div');
    wave.setAttribute('aria-hidden', 'true');
    wave.style.cssText = 'display:flex;align-items:center;gap:5px';
    for (const h of [9, 21, 44, 19, 30, 60, 45, 16, 33, 49, 27, 15, 7]) {
      const bar = document.createElement('span');
      bar.style.cssText = 'width:5px;border-radius:6px;background:#8af3ce;height:' + h + 'px';
      wave.append(bar);
    }
    el.style.cssText = 'width:88%;max-width:520px';
    cover.append(wave, el);
    ctx.slot.append(cover);
  } else {
    el.style.cssText = 'display:block;width:100%;height:100%;min-height:208px;background:#102f35;object-fit:contain';
    ctx.slot.append(el);
  }
  const read = () => ({playing: !el.paused && !el.ended, seconds: el.currentTime || 0});
  function listen(name, fn) { el.addEventListener(name, fn, {signal: ctx.signal}); }
  listen('loadedmetadata', () => {
    ctx.ready(read, goal => {
      if (!goal.playing) el.pause();
      if (Math.abs(el.currentTime - goal.seconds) > 0.12) {
        el.currentTime = Number.isFinite(el.duration) ? Math.min(goal.seconds, el.duration) : goal.seconds;
      }
      if (goal.playing && el.paused) el.play().catch(err => {
        if (err.name !== 'AbortError') ctx.block(TAP);
      });
    });
  });
  for (const name of ['play', 'pause', 'seeked']) {
    listen(name, () => { if (!el.ended) ctx.change(read()); });
  }
  listen('ended', ctx.finish);
  listen('error', () => ctx.block('このファイルは再生できません。形式を確認し、別のファイルをお試しください。'));
  ctx.signal.addEventListener('abort', () => {
    el.pause();
    el.removeAttribute('src');
    el.load();
  });
  el.src = objectUrl;
}

export function createPlayer(containerElement, onPlayback, onFinish, warn) {
  let current = null;
  function destroy() {
    current?.abort();
    current = null;
    containerElement.replaceChildren();
  }

  function load(item, objectUrl = null) {
    const key = item && JSON.stringify([item.uid, item.provider, item.id, objectUrl]);
    if (current && current.key === key) return;
    destroy();
    if (!item) return;
    const isFile = item.provider === 'file' && typeof objectUrl === 'string' && objectUrl.startsWith('blob:');
    const isYouTube = item.provider === 'youtube' && /^[\w-]{11}$/.test(item.id);
    const isNico = item.provider === 'nico' && /^(?:(?:sm|nm|so)[1-9]\d{0,11}|[1-9]\d{9})$/.test(item.id);
    if (!isFile && !isYouTube && !isNico) return;

    const controller = new AbortController();
    const {signal} = controller;
    let read = null;
    let write = null;
    let pending = null;
    let expected = null;
    let finished = false;
    let last = {seconds: 0, playing: false, at: now()};

    function apply(goal) {
      if (!goal || typeof goal.playing !== 'boolean' || !Number.isFinite(goal.seconds)) return;
      const command = {playing: goal.playing, seconds: Math.max(0, goal.seconds), at: now()};
      if (!write) { pending = command; return; }
      const before = read();
      if (before.playing === command.playing && Math.abs(before.seconds - command.seconds) < 0.12) return;
      finished = false;
      last = expected = command;
      try { write(command); }
      catch { ctx.block('再生位置を合わせられません。プレーヤーから操作してください。'); }
    }
    const deadline = setTimeout(() => {
      if (!write) ctx.block('読み込みに時間がかかっています。プレーヤーから直接再生してください。');
    }, 18000);
    signal.addEventListener('abort', () => clearTimeout(deadline));
    const ctx = {
      item, signal, slot: containerElement,
      ready(reader, writer) {
        if (signal.aborted) return;
        clearTimeout(deadline);
        read = reader;
        write = writer;
        if (pending) {
          const goal = pending;
          pending = null;
          apply({playing: goal.playing, seconds: elapsed(goal)});
        }
      },
      block(message) {
        if (signal.aborted) return;
        clearTimeout(deadline);
        expected = null;
        pending = null;
        warn(message);
      },
      // Ignore the play/pause/seek echoes produced by an inbound room command.
      // Progress samples also detect local seeks on players without seek events.
      change(state) {
        if (signal.aborted || !read || !Number.isFinite(state.seconds)) return;
        if (expected && now() - expected.at < 3) {
          if (state.playing === expected.playing && Math.abs(state.seconds - elapsed(expected)) < 1) {
            expected = null;
            last = {...state, at: now()};
          }
          return;
        }
        expected = null;
        if (finished && !state.playing) return;
        finished = false;
        const changed = last.playing !== state.playing ||
          Math.abs(state.seconds - elapsed(last)) > (state.playing ? 1.15 : 0.15);
        last = {...state, at: now()};
        if (changed) onPlayback(state);
      },
      finish() {
        if (signal.aborted || finished) return;
        finished = true;
        expected = null;
        onFinish();
      }
    };
    current = {key, abort: () => controller.abort(), apply, snapshot: () => read?.() ?? null};
    if (isFile) localFile(ctx, objectUrl);
    else if (isNico) nico(ctx);
    else youtube(ctx).catch(() => ctx.block('YouTube に接続できません。元のサイトで開いてください。'));
  }
  return {load, apply: goal => current?.apply(goal), snapshot: () => current?.snapshot() ?? null, destroy};
}
