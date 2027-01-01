// The room sends transport commands only. Embedded media stays in its native
// player; a local blob URL is owned (and eventually revoked) by the caller.
const NICO = 'https://embed.nicovideo.jp';
const YOUTUBE = 'https://www.youtube.com';
const TAP = '再生がブロックされました。プレーヤーの再生ボタンを押してください。';
const UNAVAILABLE = 'ここでは再生できません。元のサイトで開いてください。';
const now = () => performance.now() / 1000;
const elapsed = s => s.seconds + (s.playing ? now() - s.at : 0);
let playerSerial = 0;

function getYouTube(signal) {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  return new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    const script = document.createElement('script');
    const timeout = setTimeout(fail, 15000);
    function cleanup() {
      clearTimeout(timeout);
      script.onerror = null;
      signal.removeEventListener('abort', cancel);
      if (window.onYouTubeIframeAPIReady === ready) window.onYouTubeIframeAPIReady = previous;
    }
    function cancel() {
      cleanup();
      script.remove();
      resolve(null);
    }
    function fail() {
      cleanup();
      script.remove();
      reject(new Error('YouTube SDK unavailable'));
    }
    function ready() {
      cleanup();
      resolve(window.YT);
      previous?.();
    }
    signal.addEventListener('abort', cancel);
    window.onYouTubeIframeAPIReady = ready;
    script.async = true;
    script.onerror = fail;
    script.src = YOUTUBE + '/iframe_api';
    document.head.append(script);
  });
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
  const yt = await getYouTube(ctx.signal);
  if (ctx.signal.aborted) return;

  let cue = 0, running = false, seek = null, deferred = null, timer, loadingTimer, stalled = false;
  function buffering(active) {
    if (!active) {
      clearTimeout(loadingTimer);
      loadingTimer = undefined;
      if (stalled) ctx.notice('');
      stalled = false;
    } else if (loadingTimer === undefined) {
      loadingTimer = setTimeout(()=>{
        stalled = true;
        ctx.notice('動画の読み込みに時間がかかっています。下の「この端末の動画だけ再読み込み」をお試しください。');
      }, 15000);
    }
  }
  const player = new yt.Player(el, { events: {
    onReady({target}) {
      if (ctx.signal.aborted || timer != null) return;
      function read() {
        const code = target.getPlayerState();
        return {playing: code === 1 || (code === 3 && running),
          ...(code === 3 ? {buffering:true} : {}),
          seconds: code === 5 || code === -1 ? cue : target.getCurrentTime() || 0};
      }
      function write(goal) {
        const code = target.getPlayerState();
        deferred = seek = null;
        if (!goal.playing && [-1, 0, 5].includes(code)) {
          // A plain seek on a cued video would start it.
          cue = goal.seconds;
          target.cueVideoById({videoId: ctx.item.id, startSeconds: cue});
          ctx.change({playing:false, seconds:cue});
          return;
        }
        if (goal.playing && code !== 1 && !visible(el)) {
          deferred = goal;
          ctx.notice('プレーヤーが画面に表示されると再生を試みます。');
          return;
        }
        // Do not seek through prerolls or unstarted media. Apply the last
        // requested offset once the SDK confirms the new play/pause state.
        if (code === (goal.playing ? 1 : 2)) {
          if (Math.abs(read().seconds - goal.seconds) > 0.35) target.seekTo(goal.seconds, true);
        } else {
          seek = goal;
          if (goal.playing) target.playVideo();
          else target.pauseVideo();
        }
      }
      // YouTube exposes no separate user-seek event. Observe actual time, never
      // infer a seek merely because the player stopped advancing during buffering.
      timer = setInterval(() => {
        if (ctx.signal.aborted) return;
        if (deferred && visible(el)) {
          const goal = deferred;
          deferred = null;
          ctx.notice('');
          ctx.resume(goal);
          return;
        }
        if (!deferred && !seek && [1, 2].includes(target.getPlayerState())) ctx.change(read());
      }, 450);
      ctx.ready(read, write);
    },
    onStateChange({data, target}) {
      if (ctx.signal.aborted) return;
      buffering(data === 3);
      if (data === 5) running = false;
      if (data === 0) {
        running = false;
        if (!seek && !deferred) {
          ctx.finish(target.getCurrentTime(), target.getDuration?.(), () => target.getPlayerState() === 0);
        }
        return;
      }
      if (data !== 1 && data !== 2) return;
      running = data === 1;
      if (deferred && !running) return;
      if (running) deferred = null;
      if (seek) {
        if (seek.playing !== running) return;
        const goal = seek;
        seek = null;
        const offset = elapsed(goal);
        if (Math.abs(target.getCurrentTime() - offset) > 0.35) target.seekTo(offset, true);
      }
      ctx.change({playing: running, seconds: target.getCurrentTime() || 0});
    },
    onAutoplayBlocked() { buffering(false); seek = deferred = null; ctx.block(TAP); },
    onError({data}) {
      buffering(false);
      seek = deferred = null;
      if (data === 101 || data === 150) {
        ctx.block('この動画は埋め込み再生が許可されていません。別の動画を予約し、ホストか予約者が「次の曲へ」を押してください。');
        return;
      }
      ctx.block(data === 153 ? 'YouTube が掲載元を確認できません。HTTPS の公開ページから開き直してください。' : UNAVAILABLE);
    }
  }});
  const dispose = () => {
    clearInterval(timer);
    clearTimeout(loadingTimer);
    player.destroy();
  };
  if (ctx.signal.aborted) dispose();
  else ctx.signal.addEventListener('abort', dispose);
}

// The native embed's postMessage interface is undocumented. Keep the built-in
// controls and external link available even when the message channel is absent.
function nico(ctx) {
  const playerId = 'utatane-' + (++playerSerial);
  const url = new URL('/watch/' + ctx.item.id, NICO);
  url.search = new URLSearchParams({jsapi: '1', playerId});
  const el = frame(ctx, url);
  let loaded = false, playing = false, seeking = false, started = false;
  let seconds = 0, duration = 0, seek = null;
  let pauseAt = null, settle, waitForStart = false;
  const read = () => ({playing, seconds, ...(waitForStart ? {deferred:true} : {})});
  function send(eventName, data) {
    el.contentWindow?.postMessage({sourceConnectorType: 1, eventName, playerId, data}, NICO);
  }
  function position(time) {
    if (Math.abs(time - seconds) > 0.35) send('seek', {time: Math.round(time * 1000)});
  }
  ctx.signal.addEventListener('abort', () => clearTimeout(settle));
  function write(goal) {
    const inFlight = seek;
    seek = null;
    clearTimeout(settle);
    pauseAt = null;
    waitForStart = !started && !goal.playing && goal.seconds > 0.35;
    if (goal.playing && !playing) {
      seek = goal;
      send('play');
    } else if (!goal.playing && (playing || inFlight)) {
      // A seek sent in the same turn may cancel the pause in the live embed.
      pauseAt = goal.seconds;
      send('pause');
    } else {
      position(goal.seconds);
    }
  }

  window.addEventListener('message', e => {
    if (e.origin !== NICO || e.source !== el.contentWindow || e.data?.playerId !== playerId) return;
    const {eventName, data, sourceConnectorType} = e.data;
    if (sourceConnectorType != null && sourceConnectorType !== 0) return;
    if (eventName === 'error' || eventName === 'player-error:video:play') {
      clearTimeout(settle);
      pauseAt = null;
      seek = null;
      playing = false;
      ctx.block(eventName === 'error' ? UNAVAILABLE : TAP);
      return;
    }
    if (eventName === 'loadComplete' && !loaded) {
      loaded = true;
      duration = Number(data?.videoInfo?.lengthInSeconds) || 0;
      ctx.ready(read, write);
      return;
    }
    if (!loaded || !data) return;
    if (eventName === 'playerMetadataChange') {
      // Unlike videoInfo.lengthInSeconds, transport fields are milliseconds.
      if (Number.isFinite(data.duration) && data.duration > 0) duration ||= data.duration / 1000;
      if (!Number.isFinite(data.currentTime)) return;
      seconds = Math.max(0, data.currentTime / 1000);
      if (seconds > 0) waitForStart = false;
      if (!seeking && !seek && (started || seconds > 0)) ctx.change(read());
    }
    if (eventName !== 'statusChange' && eventName !== 'playerStatusChange') return;
    seeking = Boolean(data.seekStatus);
    if (seeking) return;
    if (data.playerStatus === 4) {
      playing = false;
      if (started && !seek) ctx.finish(seconds, duration, () => !playing);
    } else if (data.playerStatus === 2 || data.playerStatus === 3) {
      playing = data.playerStatus === 2;
      if (playing) {
        clearTimeout(settle);
        waitForStart = false;
        started = true;
        if (seek) {
          position(elapsed(seek));
          seek = null;
        }
      } else if (pauseAt !== null) {
        const target = pauseAt;
        pauseAt = null;
        // Let the player report its final time before deciding to seek.
        settle = setTimeout(() => { if (!playing && !seeking) position(target); }, 180);
      } else if (seek) {
        // Some browsers reject the first play with only a paused transition.
        if (!started) {
          seek = null;
          ctx.block(TAP);
        }
        return;
      }
      if (started) ctx.change(read());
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
    listen(name, () => { if (!el.ended) ctx.change(read(), name === 'seeked'); });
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

export function createPlayer(containerElement, onPlayback, onFinish, warn, onReady = () => {}) {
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
    let read = null, write = null, pending = null, expected = null;
    let finished = false, started = false, blocked = false, slow = false, endTimer;
    let last = {seconds: 0, playing: false, at: now()};

    function apply(goal) {
      if (signal.aborted || typeof goal?.playing !== 'boolean' || !Number.isFinite(goal.seconds)) return;
      const command = {playing: goal.playing, seconds: Math.max(0, goal.seconds), at: now()};
      if (!write) { pending = command; return; }
      clearTimeout(endTimer);
      endTimer = null;
      try {
        const before = read();
        if (!expected && !blocked && before.playing === command.playing &&
            Math.abs(before.seconds - command.seconds) <= (isFile ? 0.12 : 0.35)) return;
        if (blocked) warn('');
        blocked = finished = false;
        expected = command;
        write(command);
      } catch { ctx.block('再生位置を合わせられません。プレーヤーから操作してください。'); }
    }
    const deadline = setTimeout(() => {
      if (!write) {
        slow = true;
        ctx.notice('読み込みに時間がかかっています。プレーヤーから直接再生してください。');
      }
    }, 18000);
    signal.addEventListener('abort', () => {
      clearTimeout(deadline);
      clearTimeout(endTimer);
    });
    const ctx = {
      item, signal, slot: containerElement,
      resume(goal) { apply({playing: goal.playing, seconds: elapsed(goal)}); },
      ready(reader, writer) {
        if (signal.aborted || read) return;
        clearTimeout(deadline);
        read = reader;
        write = writer;
        if (slow) warn('');
        if (pending) {
          ctx.resume(pending);
          pending = null;
        }
        if (!signal.aborted) onReady(item);
      },
      notice(message) { if (!signal.aborted) warn(message); },
      block(message) {
        if (signal.aborted) return;
        clearTimeout(deadline);
        clearTimeout(endTimer);
        endTimer = null;
        blocked = true;
        pending = expected = null;
        warn(message,true);
      },
      // A delayed acknowledgement must not turn into a new room command.
      change(state, explicitSeek = false) {
        if (signal.aborted || !read || !Number.isFinite(state.seconds)) return;
        if (state.playing) {
          started = true;
          finished = false;
          clearTimeout(endTimer);
          endTimer = null;
          if (blocked) {
            blocked = false;
            warn('');
          }
        }
        if (finished || blocked || endTimer) return;
        if (expected) {
          const after = now() - expected.at;
          const close = state.seconds >= expected.seconds - 1.1 && state.seconds <= elapsed(expected) + 1.1;
          if (after > 4 || (state.playing === expected.playing && close)) expected = null;
          last = {...state, at: now()};
          return;
        }
        const delta = state.seconds - last.seconds;
        const changed = last.playing !== state.playing ||
          (explicitSeek && Math.abs(state.seconds - elapsed(last)) > 0.12) ||
          (state.playing ? delta < -0.4 || state.seconds - elapsed(last) > 1.05 : Math.abs(delta) > 0.15);
        last = {...state, at: now()};
        if (changed) onPlayback(state);
      },
      finish(seconds, duration, stillEnded) {
        if (signal.aborted || finished || blocked || endTimer || !started || expected) return;
        if (isFile) {
          finished = true;
          onFinish();
          return;
        }
        // Embedded players can emit transient ended states while switching
        // content. Require a plausible end, a visible tab and a stable state.
        if (document.hidden || !Number.isFinite(duration) || duration <= 0 ||
            Math.abs(duration - Math.max(last.seconds, seconds || 0)) > Math.min(2, duration / 4)) return;
        endTimer = setTimeout(() => {
          endTimer = null;
          if (signal.aborted || document.hidden || blocked || !stillEnded()) return;
          finished = true;
          onFinish();
        }, 500);
      }
    };
    current = {key, abort: () => controller.abort(), apply, snapshot: () => read?.() ?? null};
    if (isFile) localFile(ctx, objectUrl);
    else if (isNico) nico(ctx);
    else youtube(ctx).catch(() => ctx.block('YouTube に接続できません。元のサイトで開いてください。'));
  }
  return {load, apply: goal => current?.apply(goal), snapshot: () => current?.snapshot() ?? null, destroy};
}
