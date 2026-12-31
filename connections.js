import {openRoom} from './room.js?v=2';
import {openRelay} from './relay.js?v=5';

// The host owns one queue. Invitation links use the encrypted relay. People
// typing only the room ID can also arrive directly through PeerJS or a local tab.
export function connectRoom(options) {
  if (!options.token) return openRoom(options);
  if (!options.host) return openRelay(options);
  const routes = new Map();
  let closed=false, active=false, direct;
  function callbacks(route) {
    return {
      onPeer(id,name,joined) {
        if (closed) return;
        if (joined) {
          if (routes.has(id) || routes.size >=64) return;
          routes.set(id,route);
        } else {
          if (routes.get(id)!==route) return;
          routes.delete(id);
        }
        options.onPeer(id,name,joined);
      },
      onMessage(id,msg) {
        if (!closed && routes.get(id)===route) options.onMessage(id,msg);
      }
    };
  }
  const relay=openRelay({...options,...callbacks('relay'),onStatus(status,detail) {
    if (closed) return;
    if (status==='online' && !active) {
      active=true;
      direct=openRoom({...options,...callbacks('direct'),onStatus(state,reason){
        if (closed || state==='connecting') return;
        if (state==='error' && /使用中|別タブで開かれ/.test(reason)) {
          return options.onStatus('error',reason);
        }
        options.onDirect?.(state);
        if (state==='error' || state==='closed') {
          for(const [id,route] of routes) if (route==='direct') callbacks('direct').onPeer(id,'ゲスト',false);
        }
      }});
    }
    options.onStatus(status,detail);
  }});
  function send(data,to) {
    if (closed) return;
    if (!to || routes.get(to)==='relay') relay.send(data,to);
    if (!to || routes.get(to)==='direct') {
      direct?.send(data.t==='state'?{...data,linksOnly:true}:data,to);
    }
  }
  function close() {closed=true;relay.close();direct?.close();routes.clear();}
  return {id:'host',send,close};
}
