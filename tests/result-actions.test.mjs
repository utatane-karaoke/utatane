import test from 'node:test';
import assert from 'node:assert/strict';
import {attachReservations} from '../result-actions.js';

const id1 = 'abc123DEF_-', id2 = '987zyxWVU_-';
const url = id => 'https://www.youtube.com/watch?v=' + id;

function result(...hrefs) {
  return {
    anchors: hrefs.map(href => ({href})),
    buttons: [],
    querySelectorAll(selector) {
      assert.equal(selector, 'a[href]');
      return this.anchors;
    },
    ownerDocument: {
      createElement(tag) {
        assert.equal(tag, 'button');
        return {
          disabled: false,
          click() { return this.onclick({stopPropagation(){}}); },
          remove() {
            const row = this.parentNode;
            if (row) row.buttons.splice(row.buttons.indexOf(this), 1);
            this.parentNode = null;
          },
        };
      },
    },
    append(button) {
      this.buttons.push(button);
      button.parentNode = this;
    },
  };
}

test('同じ動画の別形式は1件にまとめ、行の順番に依存せず選択した動画だけを渡す', async () => {
  const first = result(url(id1) + '&t=2', 'https://youtu.be/' + id1);
  const second = result('https://m.youtube.com/shorts/' + id2);
  const original = structuredClone(first.anchors);
  const picked = [];
  const reserve = link => picked.push(link);
  assert.equal(attachReservations([first, second, first], reserve), 2);
  assert.equal(attachReservations([second, first], reserve), 2);
  assert.equal(first.buttons.length, 1);
  assert.equal(first.buttons[0].type, 'button');
  assert.equal(first.buttons[0].className, 'resultReserve');
  assert.equal(first.buttons[0].textContent, '予約');
  assert.deepEqual(picked, []);
  await second.buttons[0].click();
  await first.buttons[0].click();
  assert.deepEqual(picked, [id2,id1].map(id => ({provider:'youtube', id, url:url(id)})));
  assert.deepEqual(first.anchors, original);
});

test('動画のない行、別サイト、曖昧なリンクは変更しない', () => {
  const rows = [result(), result('https://www.youtube.com/@channel'),
    result('https://example.org/?url=' + url(id1)), result('https://nico.ms/sm123'),
    result(url(id1) + '&v=' + id2), result(url(id1), url(id2)), result(url(id2))];
  rows.at(-1).anchors[0].hidden = true;
  assert.equal(attachReservations(rows, assert.fail), 0);
  assert.ok(rows.every(row => row.buttons.length === 0));
});

test('通信中の連打と同じ行の再描画では重複登録せず、新しい検索では再び選べる', async () => {
  const row = result(url(id1));
  const pending = Promise.withResolvers();
  let calls = 0;
  const reserve = () => { calls++; return pending.promise; };
  attachReservations([row], reserve);
  const [button] = row.buttons;
  const waiting = button.click();
  assert.equal(button.textContent, '予約中…');
  assert.equal(button.disabled, true);
  attachReservations([row], reserve);
  await row.buttons[0].click();
  pending.resolve();
  await waiting;
  assert.equal(button.textContent, '予約済み');
  assert.equal(button.disabled, true);
  await button.click();
  assert.equal(calls, 1);
  const fresh = result(url(id1));
  attachReservations([fresh], reserve);
  await fresh.buttons[0].click();
  assert.equal(calls, 2);
});

test('予約失敗時は同じボタンで再試行できる', async () => {
  const row = result(url(id1));
  let tries = 0;
  attachReservations([row], async () => { if (++tries === 1) throw Error('予約上限'); });
  const [button] = row.buttons;
  await button.click();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, '予約');
  await button.click();
  assert.equal(tries, 2);
  assert.equal(button.textContent, '予約済み');
});

test('行の再利用で古い予約ボタンが残らず、クリック直前の差し替えも誤予約にならない', async () => {
  const row = result(url(id1));
  const ids = [];
  const reserve = link => ids.push(link.id);
  attachReservations([row], reserve);
  const [old] = row.buttons;
  row.anchors[0].href = url(id2);
  await old.click();
  await old.click();
  assert.deepEqual(ids, []);
  assert.equal(row.buttons.length, 1);
  await row.buttons[0].click();
  assert.deepEqual(ids, [id2]);
  row.anchors.push({href:url(id1)});
  assert.equal(attachReservations([row], reserve), 0);
  assert.equal(row.buttons.length, 0);
});
