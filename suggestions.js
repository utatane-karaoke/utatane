// 表記は「表示名|読み|別名」の順。動画の検索結果とは独立した、端末内の入力候補。
const dictionary = [
  ['米津玄師|米津|米須|よねづけんし|よねずけんし|よねづ|よねず|Kenshi Yonezu|Yonezu Kenshi|Yonezu', [
    'Lemon|れもん', 'KICK BACK|きっくばっく', 'アイネクライネ', 'ピースサイン', '馬と鹿|うまとしか',
  ]],
  ['YOASOBI|よあそび', ['アイドル|Idol', '夜に駆ける|夜にかける|よるにかける', '群青|ぐんじょう', '怪物|かいぶつ']],
  ['高橋洋子|たかはしようこ', ['残酷な天使のテーゼ|ざんこくなてんしのてーぜ', '魂のルフラン|たましいのるふらん']],
  ['LiSA|りさ', ['紅蓮華|ぐれんげ', '炎|ほむら']],
  ['Aimer|えめ', ['残響散歌|ざんきょうさんか', 'カタオモイ']],
  ['Ado|あど', ['うっせぇわ|うっせえわ', '新時代|しんじだい', '唱|しょう']],
  ['Official髭男dism|ひげだん|髭男|ヒゲダンディズム', ['Pretender|ぷりてんだー', 'Subtitle|さぶたいとる', 'ミックスナッツ']],
  ['Mrs. GREEN APPLE|ミセス|ミセスグリーンアップル', ['青と夏|あおとなつ', 'ライラック', 'ケセラセラ']],
  ['あいみょん|Aimyon', ['マリーゴールド', '君はロックを聴かない|きみはろっくをきかない']],
  ['スピッツ|Spitz', ['チェリー', '空も飛べるはず|そらもとべるはず', 'ロビンソン']],
  ['BUMP OF CHICKEN|バンプ|バンプオブチキン', ['天体観測|てんたいかんそく', 'アカシア']],
  ['King Gnu|キングヌー', ['白日|はくじつ', '一途|いちず']],
  ['ポルノグラフィティ|ポルノ', ['サウダージ', 'アゲハ蝶|あげはちょう']],
  ['黒うさP|くろうさぴー', ['千本桜|せんぼんざくら']],
  ['DECO*27|でこにーな', ['ヴァンパイア|ばんぱいあ', 'ゴーストルール']],
  ['ハチ', ['砂の惑星|すなのわくせい', 'マトリョシカ']],
];

function fold(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, c =>
    String.fromCharCode(c.charCodeAt(0) - 96)).replace(/[\s・/]+/g, '');
}

function entry(spec) {
  const labels = spec.split('|');
  return {name:labels[0], keys:labels.map(fold)};
}
const artists = dictionary.map(([artist, songs]) => ({...entry(artist), songs:songs.map(entry)}));
const modifiers = /(?:\s+(?:カラオケ|ニコカラ|原曲|ガイドメロディー?なし|オフボーカル|off[ _-]?vocals?|karaoke|inst|歌詞付き))+$/i;

// 4文字以上の候補だけ、1文字の挿入・削除・置換か隣接文字の入れ替えを許す。
function near(a, b) {
  if (Math.min(a.length,b.length) < 4 || Math.abs(a.length-b.length) > 1) return false;
  if (/^[a-z]+$/.test(a) !== /^[a-z]+$/.test(b)) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length)
    return a.length > b.length ? a.slice(i+1) === b.slice(i) : a.slice(i) === b.slice(i+1);
  return a.slice(i+1) === b.slice(i+1) ||
    (a[i] === b[i+1] && a[i+1] === b[i] && a.slice(i+2) === b.slice(i+2));
}

function match(q, keys) {
  if (keys.includes(q)) return 3;
  if (q.length >= 3 && keys.some(key => key.includes(q))) return 2;
  return keys.some(key => near(q, key)) ? 1 : 0;
}

// 曲名と歌手名を組み合わせる場合は、少なくとも片方の表記が一致すること。
function pair(q, first, second) {
  let best = 0;
  for (const key of first) {
    if (q.startsWith(key)) best = Math.max(best, match(q.slice(key.length), second));
    if (q.endsWith(key)) best = Math.max(best, match(q.slice(0,-key.length), second));
  }
  return best;
}

export function suggestQueries(input) {
  if (typeof input !== 'string' || input.length > 160) return [];
  const text = input.normalize('NFKC').trim().replace(/\s+/g,' ');
  const suffix = text.match(modifiers)?.[0] || '';
  const q = fold(text.slice(0,text.length-suffix.length));
  if (!q || /[:?#]/.test(q)) return [];
  const scores = new Map();
  function offer(label, score) {
    const candidate = label + suffix;
    if (score && candidate !== text && candidate.length <= 160)
      scores.set(candidate, Math.max(score, scores.get(candidate) || 0));
  }
  for (const artist of artists) {
    const byArtist = match(q, artist.keys);
    offer(artist.name, byArtist*2);
    for (const song of artist.songs) {
      const both = Math.max(pair(q,artist.keys,song.keys), pair(q,song.keys,artist.keys));
      offer(song.name+' '+artist.name, Math.max(both*4, match(q,song.keys)*2, byArtist));
    }
  }
  return [...scores].sort((a,b) => b[1]-a[1]).slice(0,4).map(([value]) => value);
}
