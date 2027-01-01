import test from 'node:test';
import assert from 'node:assert/strict';
import {createSearchEngine} from '../google-search.js';
import {orderedBookings,withStyle} from '../search-ui.js';
import {change, readState} from '../queue.js';
import {parseLink} from '../sources.js';

const one = parseLink('https://www.youtube.com/watch?v=abc123DEF_-');
const two = parseLink('https://youtu.be/987zyxWVU_-');
const members = new Map([['host','ホスト'],['g'+'1'.repeat(32),'参加者']]);

test('連続操作でも押した順に予約し、参加者のキューに同じ動画が届く',async()=>{
  const queue = [];
  let releaseTitle;
  const append = orderedBookings(({url,title})=>{
    const msg = {action:'add', uid:String(queue.length+1).padStart(32,'0'), title, url};
    queue.push(change(queue,members,'g'+'1'.repeat(32),msg).at(-1));
  }, link=>link.id===one.id ? new Promise(resolve=>{ releaseTitle=resolve; }) : Promise.resolve('二曲目'));
  const a=append.enqueue(one), b=append.enqueue(two);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(queue.length,0);
  releaseTitle('一曲目');
  await Promise.all([a,b]);
  assert.deepEqual(queue.map(x=>x.id),[one.id,two.id]);
  assert.deepEqual(queue.map(x=>x.name),['参加者','参加者']);
  assert.deepEqual(readState(JSON.parse(JSON.stringify({members:[...members],queue}))).queue,queue);
});

test('タイトルを取得できなくても予約可。満員エラー後も別の操作を受け付ける',async()=>{
  const sent=[];
  const orders=orderedBookings(data=>{
    if (data.url===one.url) throw Error('上限');
    sent.push(data);
  }, async()=>{throw Error('offline');});
  await assert.rejects(orders.enqueue(one),/上限/);
  await orders.enqueue(two);
  assert.deepEqual(sent,[{title:'YouTube ・ '+two.id,url:two.url}]);
});

test('退出直前に選んだ動画は別室に追加しない',async()=>{
  const orders=orderedBookings(()=>assert.fail('別室の予約'),async()=>'テスト');
  const task=orders.enqueue(one);
  orders.abort();
  await assert.rejects(task,{name:'AbortError'});
});

test('キーワードの二重追加を避ける',()=>{
  assert.equal(withStyle('Ｌｅｍｏｎ　米津玄師','カラオケ'),'Lemon 米津玄師 カラオケ');
  assert.equal(withStyle('Lemon カラオケ','カラオケ ガイドメロディなし'),'Lemon カラオケ ガイドメロディなし');
  assert.equal(withStyle('曲名 OFF VOCAL','off vocal'),'曲名 OFF VOCAL');
  assert.equal(withStyle('','ニコカラ'),'');
  assert.equal(withStyle('曲',''),'曲');
});

test('検索ボタンを押すまで通信せず、待機中の再入力は最後の1回だけ実行する',async t=>{
  const calls=[],scripts=[],rows=[],errors=[];
  const ctrl={execute(v){calls.push(v)},clearAllResults(){}};
  let mounted=false;
  global.window={google:{search:{cse:{element:{
    getElement:()=>mounted?ctrl:null,
    render(opts){assert.equal(opts.tag,'searchresults-only');assert.equal(opts.attributes.autoSearchOnLoad,false);mounted=true;}
  }}}}};
  global.document={createElement:()=>({remove(){}}),head:{append(s){scripts.push(s)}}};
  t.after(()=>{delete global.window;delete global.document;});
  const params={cx:'test12345',results:{id:'results'},onResults:v=>rows.push(v),onError:e=>errors.push(e)};
  const search=createSearchEngine(params);
  assert.equal(scripts.length,0);
  const first=search.submit('入力1');
  const second=search.submit('入力2');
  assert.equal(scripts.length,1);
  assert.equal(new URL(scripts[0].src).searchParams.get('cx'),params.cx);
  window.__gcse.callback();
  await Promise.all([first,second]);
  assert.deepEqual(calls,['入力2']);
  const draw=window.__gcse.searchCallbacks.web.rendered;
  draw('utatane','入力2',['promotion'],['first']);
  draw('utatane','入力2',['promotion'],['page2']);
  search.clear();
  draw('utatane','入力2',[],['stale']);
  assert.deepEqual(rows,[['first'],['page2']]);
  assert.deepEqual(errors,[]);
  const blocked=createSearchEngine({...params,cx:''});
  await blocked.submit('test');
  assert.equal(scripts.length,1);
  assert.match(errors[0],/未設定/);
});
test('ニコニコ動画はURLから予約でき、URLに余分な情報を渡さない',()=>{
  const url='https://www.nicovideo.jp/watch/sm12345?from=test';
  const [entry]=change([],members,'host',{uid:'a'.repeat(32),action:'add',title:'テスト',url});
  assert.equal(entry.url,url.split('?')[0]);
  assert.equal(entry.provider,'nico');
});
