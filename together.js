// One host-owned playback timeline. Commands are metadata only. The room
// clock uses round trips and a monotonic local clock, not aligned device clocks.
import {canControl, embedded, validPosition} from './queue.js?v=5';

const timestamp = () => performance.timeOrigin + performance.now();
const safeDelay = (now, sent) => Number.isFinite(sent) && now >= sent && now-sent < 10000 ? (now-sent)/1000 : 0;
const sample = p => ({playing:p.playing,seconds:p.seconds});

export function together({id, send, player, audience, now=timestamp, update=()=>{}}) {
  const host = id === 'host';
  let track = null, mark = null, lastSeq = 0, lastPulse = 0, lastInput = 0;
  let offset = 0, measurements = [], asked = new Set(), forceUntil = 0, blocked = false;
  let lastClock = -Infinity, seen = -Infinity, lastApply = -Infinity;
  let pauseRetries = 0;
  const hostTime = () => now() + offset;
  function clock() {
    if (host) return;
    const stamp = now();
    if (asked.size >= 4) asked.delete(asked.values().next().value);
    asked.add(stamp);
    lastClock = stamp;
    send({t:'clock',stamp});
  }
  function measure(msg,from) {
    if (!Number.isFinite(msg.stamp) || msg.stamp < 0) return;
    if (host) return send({t:'clock',stamp:msg.stamp,hostTime:now()},from);
    if (from!=='host'|| !asked.delete(msg.stamp) || !Number.isFinite(msg.hostTime)) return;
    const end = now(), rtt = end-msg.stamp;
    if (rtt<0 || rtt>6000) return;
    const shift = msg.hostTime - (end+msg.stamp)/2;
    measurements = measurements.filter(p=>end-p.time<100000).slice(-4);
    measurements.push({rtt,shift,time:end});
    offset = measurements.reduce((a,b)=>a.rtt<b.rtt ? a : b).shift;
  }
  function current() {
    if (!mark) return null;
    const elapsed = mark.playing ? Math.max(0,(now()-mark.at)/1000) : 0;
    return {playing:mark.playing,seconds:Math.min(604800,mark.seconds+elapsed)};
  }
  function state() {
    const position = current();
    return position && {...position,sentAt:hostTime(),seq:lastSeq,origin:mark.origin};
  }
  function publish(to) {
    if (!track || !mark || !host) return;
    if (!to) lastPulse = now();
    send({t:'play',uid:track.uid,...state()},to);
  }
  function follow(force=false) {
    const target = current();
    if (!target || !track || (blocked && target.playing && !force)) return;
    const actual = player.snapshot();
    if (!force && actual && actual.playing === target.playing &&
      Math.abs(actual.seconds-target.seconds) < (target.playing ? 0.72 : 0.18)) return;
    lastApply = now();
    pauseRetries = !target.playing && track.provider==='nico' ? 3 : 0;
    player.apply(target);
  }
  function set(value,origin,transit=0) {
    const at = now();
    mark={playing:value.playing, seconds:Math.min(604800,value.seconds+(value.playing?transit:0)),at,origin};
    if (!value.playing) blocked=false;
    seen=at;
  }
  function local(value) {
    if (!track || !validPosition(value)) return;
    // The first play after autoplay was denied is local permission, not a seek
    // back to the beginning of the room's track.
    if (blocked && mark?.playing && value.playing) {
      blocked=false; follow(true); update(); return;
    }
    if (!canControl(track,id)) {
      if (value.playing && mark?.playing) { blocked=false; follow(); }
      return;
    }
    blocked = false;
    pauseRetries = 0;
    lastInput = now();
    set(value,id);
    if (host) {lastSeq++;publish();}
    else send({t:'play',uid:track.uid,...sample(value),origin:id,...(measurements.length?{sentAt:hostTime()}:{})});
    update();
  }
  function receive(from,msg) {
    if (msg.t==='clock') return measure(msg,from);
    if (!track || msg.uid!==track.uid) return;
    if (host && msg.t==='sync') {
      if (mark) publish(from);
      else send({t:'play',uid:track.uid,playing:false,seconds:0,sentAt:now(),origin:'host',seq:lastSeq},from);
      return;
    }
    if (msg.t!=='play'||!validPosition(msg)) return;
    if (host) {
      if (!canControl(track,from) || from==='host') return;
      set(msg,from,Math.min(2,safeDelay(now(),msg.sentAt)));
      lastSeq++; lastInput=now();
      follow(true);
      publish();
    } else {
      if (from!=='host') return;
      const seq = Number.isSafeInteger(msg.seq) ? msg.seq : lastSeq+1;
      if (seq<lastSeq) return;
      const resync = forceUntil > now();
      const explicit = !mark || seq>lastSeq;
      // Late arrival of a previous periodic update must not undo a new singer action.
      if (!explicit && !resync && mark.origin===id && now()-lastInput<1500) return;
      lastSeq=seq;
      const age = measurements.length ? safeDelay(hostTime(),msg.sentAt) : 0;
      set(msg,msg.origin,age);
      forceUntil=0;
      if (resync || msg.origin !== id || !explicit) follow(resync || explicit);
    }
    update();
  }
  function select(item) {
    if ((track?.uid || '') === (item?.uid || '')) return;
    track=embedded(item) ? item : null;
    mark=null;lastSeq=0;lastPulse=lastInput=0;forceUntil=0;
    seen=lastApply=-Infinity;blocked=false;
    pauseRetries=0;
    if (track && !host && now()-lastClock>8000) clock();
  }
  function resync() {
    if (!track) return;
    blocked=false;
    if (host) {
      const actual = player.snapshot();
      if (actual && validPosition(actual)) local(actual);
      else publish();
    } else {
      forceUntil = now()+8000;
      follow(true);
      clock();
      send({t:'sync',uid:track.uid});
    }
    update();
  }
  function tick() {
    const time = now();
    if (!host && time-lastClock>30000) clock();
    if (!track || !mark) return;
    // A missed pause otherwise waits for the next 20s heartbeat. Retry only
    // the local iframe, and never publish this correction as a singer action.
    if (!mark.playing && !blocked && pauseRetries && time-lastApply>=1200) {
      const real = player.snapshot();
      if (real && !real.deferred && (real.playing || Math.abs(real.seconds-mark.seconds)>0.4)) {
        lastApply=time;
        pauseRetries--;
        player.apply(current());
      } else pauseRetries=0;
    }
    if (host) {
      if (audience() && time-lastPulse >= (mark.playing ? 4500 : 20000)) {
        const real = player.snapshot();
        if (!blocked && !real?.buffering && validPosition(real) && real.playing===mark.playing && time-lastInput>1800) {
          // Rebase on the host, including after buffering.
          set(real,mark.origin);
        }
        publish();
      }
    } else if (time-seen>13500 && mark.playing && time-lastApply>6000) {
      seen = time;
      send({t:'sync',uid:track.uid});
    }
  }
  function read() {
    return {target:current(),local:player.snapshot(),blocked,age:now()-seen};
  }
  return {clock,select,local,receive,resync,tick,state,read,
    retryLocal() {blocked=false;},
    ready() {if (mark && !blocked) follow();update();},
    block() {blocked=true;update();},
    resume() {if (!host && track && mark?.playing) {clock();follow();send({t:'sync',uid:track.uid});}}
  };
}
