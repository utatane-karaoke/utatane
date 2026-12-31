// Ephemeral, non-commercial test mode, used only when a host opts in.
// Only opaque topics and encrypted text frames reach the public MQTT sandbox.
const endpoint = 'wss://broker.emqx.io:8084/mqtt';
const unavailable = '予約専用の中継に接続できません。通常の部屋を使うか、少し待ってからお試しください。';
const MAX = 80 * 1024;

export function openChannel(topic, {onOpen,onText,onError}) {
  if (!/^[a-zA-Z0-9_-]{16,128}$/.test(topic)) throw Error('中継先を確認できません。');
  const name = 'utatane/v1/' + topic;
  const rand = crypto.getRandomValues(new Uint8Array(10));
  const id = 'uta' + Array.from(rand,b=>b.toString(16).padStart(2,'0')).join('');
  let client, ready = false, closed = false;
  const timeout = setTimeout(fail,13000);
  function stop() {
    try { if (client?.isConnected()) client.disconnect(); } catch {}
  }
  function close() {
    clearTimeout(timeout);
    closed = true;
    stop();
  }
  function fail(result) {
    if (closed) return;
    close();
    onError(unavailable + (Number.isInteger(result?.errorCode) ? "（通信コード " + result.errorCode + "）" : ""));
  }
  function post(text) {
    if (closed || !ready || typeof text !== 'string' || text.length > MAX) throw Error(unavailable);
    try { client.send(name,text,0,false); } catch { fail(); }
  }
  try {
    client = new globalThis.Paho.Client(endpoint,id);
    client.onConnectionLost = fail;
    client.onMessageArrived = msg=>{
      if (closed || !ready || msg.retained || msg.destinationName !== name || msg.payloadBytes.length > MAX) return;
      let text;
      try {text=msg.payloadString;} catch {return;}
      onText(text);
    };
    client.connect({
      useSSL:true,cleanSession:true,mqttVersion:4,keepAliveInterval:45,timeout:9,
      onFailure:fail,
      onSuccess() {
        if (closed) return stop();
        try {
          client.subscribe(name,{
            qos:0,timeout:6,onFailure:fail,
            onSuccess(result) {
              if (closed) return stop();
              if (result?.grantedQos?.[0] === 128) return fail();
              clearTimeout(timeout);
              ready=true;
              onOpen();
            }
          });
        } catch { fail(); }
      }
    });
  } catch { queueMicrotask(fail); }
  return {post,close};
}
