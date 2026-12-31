import {openChannel} from './broker.js?v=5';

// Invite-only URL queue and playback controls. Never relay media bytes.
// All application content (including names, signatures and public keys)
// is inside AES-GCM. A new invitation pins a new, tab-local host signing key.
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8',{fatal:true});
const hex = a => Array.from(new Uint8Array(a), x => x.toString(16).padStart(2,'0')).join('');
const bytes = n => crypto.getRandomValues(new Uint8Array(n));
const hash = async a => hex(await crypto.subtle.digest('SHA-256',a));
const curve = {name:'ECDSA',namedCurve:'P-256'}, signature = {name:'ECDSA',hash:'SHA-256'};
const pending = new Map();
const LIMIT = 50*1024;
const connectionError = '中継サービスに接続できません。ネットワークを確認し、もう一度お試しください。';
const noHost = 'ホストから応答がありません。招待リンクと合言葉、ホストの接続を確認してください。';
async function identity() {
  const pair = await crypto.subtle.generateKey(curve,false,['sign','verify']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
  return {pub, privateKey:pair.privateKey};
}
export async function newRelayToken() {
  const keys = await identity();
  const token = await hash(keys.pub);
  if (pending.size >= 4) pending.delete(pending.keys().next().value);
  pending.set(token,keys);
  return token;
}

async function sessionKey(token,password,code) {
  const raw = await crypto.subtle.importKey('raw',encoder.encode(token+'\0'+password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({
    name:'PBKDF2', hash:'SHA-256', iterations:180000, salt:encoder.encode('utatane/relay/'+code)
  },raw,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}

async function seal(message,keys,aes) {
  const body = encoder.encode(JSON.stringify(message));
  if (body.length > LIMIT) throw Error('size');
  const sig = new Uint8Array(await crypto.subtle.sign(signature,keys.privateKey,body));
  const packet = new Uint8Array([...keys.pub,...sig,...body]);
  const iv=bytes(12);
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},aes,packet);
  return btoa(String.fromCharCode(...iv,...new Uint8Array(encrypted)));
}
const uid = value => typeof value==='string' && /^[0-9a-f]{32}$/.test(value);
const participant = value => typeof value==='string' && /^(host|g[0-9a-f]{32})$/.test(value);
const timestamp = n => Number.isFinite(n) && n>=0 && n<=Number.MAX_SAFE_INTEGER;
const fields = (o,keys) => !!o && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).every(k=>keys.includes(k));
const positionKeys = ['seconds','playing','sentAt','origin','seq'];
function position(p,from,standalone=false) {
  return fields(p,standalone?['t','uid',...positionKeys]:positionKeys) &&
    typeof p.playing==='boolean' && Number.isFinite(p.seconds) && p.seconds>=0 && p.seconds<=604800 &&
    (p.sentAt===undefined || timestamp(p.sentAt)) &&
    (p.seq===undefined || (Number.isSafeInteger(p.seq) && p.seq>=0)) &&
    (p.origin===undefined || (participant(p.origin) && (from==='host' || p.origin===from)));
}

// Apply the same schema before signing and after signature verification.
// The application checks song ownership against the host's current queue.
function allowed(data,from) {
  if (!data || typeof data!=='object' || data.provider==='file') return false;
  const fromHost=from==='host';
  switch (data.t) {
    case 'play':
      return uid(data.uid) && position(data,from,true);
    case 'sync':
      return !fromHost && fields(data,['t','uid']) && uid(data.uid);
    case 'clock':
      return fields(data,['t','stamp','hostTime']) && timestamp(data.stamp) &&
        (data.hostTime===undefined || (fromHost && timestamp(data.hostTime)));
    case 'command':
      return !fromHost && fields(data,['t','action','uid','title','url','request','delta','provider']) &&
        Object.entries(data).every(([k,v])=>k==='delta' ? v===-1 || v===1 : typeof v==='string');
    case 'reply':
      return fromHost && fields(data,['t','request','error']) &&
        Object.values(data).every(v=>typeof v==='string');
    case 'state':
      return fromHost && fields(data,['t','position','queue','members']) &&
        (data.position==null || position(data.position,from)) &&
        (data.members===undefined || (Array.isArray(data.members) && data.members.length<=65 &&
          data.members.every(m=>Array.isArray(m) && m.length===2 && participant(m[0]) && typeof m[1]==='string'))) &&
        Array.isArray(data.queue) && data.queue.length<=30 && data.queue.every(song=>
          fields(song,['uid','title','owner','name','id','url','provider']) && song.provider!=='file' &&
          Object.values(song).every(v=>typeof v==='string'));
    default:
      return false;
  }
}

export function openRelay({host,code,password='',token,name,onStatus,onPeer,onMessage,channel=openChannel}) {
  const id=host?'host':'g'+hex(bytes(16));
  const members=new Map(), departed=new Set();
  let topic,broker,aes,keys,deadline,heartbeat,goodbye,hostSeen=0,hostLast=0,sequence=0,connected=false,active=false,closed=false;
  let inbox=Promise.resolve(),outbox=Promise.resolve(),batch=[],scheduled=false;
  const notify=(fn,...args)=>queueMicrotask(()=>{if(!closed) fn?.(...args);});
  function end(status,detail) {
    if (closed) return;
    closed=true;
    clearTimeout(deadline); clearInterval(heartbeat);
    globalThis.removeEventListener?.('pagehide',close);
    if (active && status==='closed' && goodbye) {
      try { broker.post(goodbye); } catch {}
    }
    try { broker?.close(); } catch {}
    members.clear();batch=[];
    queueMicrotask(()=>onStatus?.(status,detail));
  }
  const close=()=>end('closed','ルームを退出しました。');
  const fail=message=>end('error',message);
  function online() {
    active=true;
    hostSeen=Date.now();
    clearTimeout(deadline);
    heartbeat=setInterval(()=>{
      if(closed) return;
      if(!host && Date.now()-hostSeen>100000) return fail('ホストとの接続が切れました。もう一度参加してください。');
      for(const [guest,member] of members) {
        if(Date.now()-member.seen>100000) {
          members.delete(guest);departed.add(guest);
          notify(onPeer,guest,member.name,false);
        }
      }
      enqueue('ping',null,host?'':'host');
    },25000);
    notify(onStatus,'online','中継モードで接続しました。');
  }

  // Coalesce a welcome, a state update and a command reply in the same turn.
  // Ordered publication keeps updates in the same order as the app callbacks.
  function enqueue(kind,value,to='') {
    if (closed) return;
    if (kind==='data' && value.t==='state') batch=batch.filter(e=>e[1]!==to || e[2]?.t!=='state');
    batch.push([kind,to,value]);
    if (scheduled) return;
    scheduled=true;
    queueMicrotask(()=>{
      scheduled=false;
      if(closed) return;
      const list=batch;
      batch=[];
      list.sort((a,b)=>Number(a[2]?.t==='reply')-Number(b[2]?.t==='reply'));
      const packet=[topic,id,++sequence,Date.now(),list];
      outbox=outbox.then(async()=>{
        if (closed) return;
        const encrypted=await seal(packet,keys,aes);
        if(!closed) broker.post(encrypted);
      }).catch(e=>{
        fail(e.message==='size'?'予約データが大きすぎます。曲数や曲名を減らしてください。':connectionError);
      });
    });
  }
  function send(data,to) {
    if (!active || closed || !allowed(data,id)) return;
    if (host ? (to!=null && !members.has(to)) : (to!=null && to!=='host')) return;
    enqueue('data',structuredClone(data),host ? to??'' : 'host');
  }

  async function deliver(packet) {
    if (packet.length<131 || packet.length>LIMIT+130) return;
    const pub=packet.slice(0,65), signed=packet.subarray(129);
    const fingerprint=await hash(pub);
    if (host ? fingerprint===token : fingerprint!==token) return;
    const vk=await crypto.subtle.importKey('raw',pub,curve,false,['verify']);
    if (!await crypto.subtle.verify(signature,vk,packet.subarray(65,129),signed)) return;
    const body=signed;
    if (closed || body.length>LIMIT) return;
    const [room,from,seq,time,events]=JSON.parse(decoder.decode(body));
    if(room!==topic) return;
    if (!Number.isSafeInteger(seq) || !Array.isArray(events) || !events.length || events.length>70) return;
    const bye=events.length===1 && events[0][0]==='bye';
    if (!bye && (!Number.isFinite(time) || Math.abs(Date.now()-time)>180000)) return;
    let member=members.get(from);
    if(host) {
      if (typeof from!=='string'||!/^g[0-9a-f]{32}$/.test(from)||departed.has(from)) return;
      if (member && (member.fingerprint!==fingerprint || seq<=member.seq)) return;
      if (member) {member.seq=seq;member.seen=Date.now();}
    } else {
      if(from!=='host'||seq<=hostLast) return;
      hostLast=seq; hostSeen=Date.now();
    }
    for(const [kind,to,value] of events) {
      if (to!=='' && to!==id) continue;
      if (host && kind==='join' && !member && members.size<64 &&
          typeof value==='string' && value.trim() && value.length<=64) {
        member={fingerprint,seq,name:value,seen:Date.now()};
        members.set(from,member);
        // Let the host's onPeer callback add the initial state to this same batch.
        notify(onPeer,from,value,true);
        enqueue('welcome',null,from);
      } else if (!host && kind==='welcome' && to===id && !active) online();
      else if (bye) {
        if(!host) return fail('ホストがルームを閉じました。');
        if(member) {
          members.delete(from);departed.add(from);
          notify(onPeer,from,member.name,false);
        }
      } else if(kind==='data' && active && (!host||member) && allowed(value,from)) {
        notify(onMessage,from,value);
      }
    }
  }
  async function receive(text) {
    if(closed || typeof text!=='string' || text.length>80*1024 || text.length<200) return;
    const raw=Uint8Array.from(atob(text),x=>x.charCodeAt(0));
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.subarray(0,12)},aes,raw.subarray(12));
    if(!closed) await deliver(new Uint8Array(plain));
  }
  async function start() {
    if (closed) return;
    if(!/^[0-9a-f]{64}$/.test(token)||!/^[A-Z0-9-]{4,24}$/.test(code)) return fail('有効な招待リンクから参加してください。');
    notify(onStatus,'connecting','予約共有サービスに接続しています…');
    keys=host?pending.get(token):await identity();
    if (!keys) return fail('招待リンクを新しく作成してください。');
    if(host) pending.delete(token);
    topic='uta-'+(await hash(encoder.encode('utatane/topic/'+code+'/'+token))).slice(0,32);
    aes=await sessionKey(token,password,code);
    // Prepare the signed departure in advance for unload / pagehide.
    goodbye=await seal([topic,id,Number.MAX_SAFE_INTEGER,0,[['bye','',null]]],keys,aes);
    if (closed) return;
    deadline=setTimeout(()=>fail(!host && connected?noHost:connectionError),18000);
    globalThis.addEventListener?.('pagehide',close,{once:true});
    broker=channel(topic,{
      onOpen() {
        if(closed || connected) return;
        connected=true;
        if(host) online();
        else enqueue('join',name,'host');
      },
      onText(text) {
        if(connected && !closed) inbox=inbox.then(()=>receive(text)).catch(()=>{});
      },
      onError(message) { fail(message||connectionError); }
    });
    if(closed) broker.close();
  }
  queueMicrotask(()=>start().catch(()=>fail(connectionError)));
  return {id,send,close};
}
