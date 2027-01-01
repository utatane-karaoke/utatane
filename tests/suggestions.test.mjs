import test from 'node:test';
import assert from 'node:assert/strict';
import {suggestQueries} from '../suggestions.js';

test('曲名、歌手名、読みと表記ゆれ', () => {
  for (const query of ['レモン 米須', 'れもん よねづ', 'レモン 米津', 'ﾖﾈﾂﾞ　ﾚﾓﾝ',
    '米津玄師ＬＥＭＯＮ', 'lemon / Yonezu Kenshi', 'Kenshi Yonezu lemon']) {
    assert.deepEqual(suggestQueries(query), ['Lemon 米津玄師'], query);
  }
  assert.deepEqual(suggestQueries('あいどる よあそび'), ['アイドル YOASOBI']);
  assert.deepEqual(suggestQueries('残酷な天使'), ['残酷な天使のテーゼ 高橋洋子']);
  assert.deepEqual(suggestQueries('ぐれんげ'), ['紅蓮華 LiSA']);
  assert.deepEqual(suggestQueries('炎'), ['炎 LiSA']);
});

test('検索の目的を表す末尾のキーワードを残す', () => {
  assert.deepEqual(suggestQueries('夜にかける カラオケ'), ['夜に駆ける YOASOBI カラオケ']);
  assert.deepEqual(suggestQueries('残酷な天使 ニコカラ Off Vocal'), ['残酷な天使のテーゼ 高橋洋子 ニコカラ Off Vocal']);
  assert.deepEqual(suggestQueries('ﾚﾓﾝ　米須　ガイドメロディなし'), ['Lemon 米津玄師 ガイドメロディなし']);
});

test('1文字の挿入、脱字、置換、隣接文字の入れ替え', () => {
  for (const typo of ['Lemoon', 'Lemn', 'Lemom', 'Lmeon']) {
    assert.deepEqual(suggestQueries(typo), ['Lemon 米津玄師'], typo);
  }
  assert.deepEqual(suggestQueries('ぐれんけ'), ['紅蓮華 LiSA']);
});

test('歌手名候補を優先し、重複と入力済みの語を除いて最大4件', () => {
  const choices = suggestQueries('よねづ');
  assert.equal(choices[0], '米津玄師');
  assert.equal(choices.length, 4);
  assert.equal(new Set(choices).size, 4);
  assert.ok(!suggestQueries('米津玄師').includes('米津玄師'));
  assert.deepEqual(suggestQueries('Lemon 米津玄師'), []);
});

test('曖昧すぎる入力、関係のない曲、外部リンクに候補を出さない', () => {
  for (const q of [null, 5, '', '　', 'よ', 'あい', 'レモン汁', 'Lemon水', 'レモン YOASOBI',
    '米津玄師 未登録の曲', 'Ado ヒゲダン', 'https://youtu.be/M7lc1UVf-VE', 'れもん'.repeat(100)]) {
    assert.deepEqual(suggestQueries(q), [], String(q));
  }
});
