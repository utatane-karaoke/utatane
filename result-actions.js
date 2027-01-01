import {parseLink} from './sources.js';

// タイトルと画像のリンクは同じ動画を指すことがある。別の動画が混在する行は予約対象にしない。
function videoIn(row) {
  let video = null;
  for (const anchor of row.querySelectorAll('a[href]')) {
    if (anchor.hidden) continue;
    const link = parseLink(anchor.href);
    if (link?.provider !== 'youtube') continue;
    if (video && video.id !== link.id) return null;
    video = link;
  }
  return video;
}

// Google の rendered コールバックの第4引数（通常の検索結果）だけを受け取る。
// 行が消えれば、対応するボタンの状態も破棄される。
const actions = new WeakMap();

export function attachReservations(rows, reserveVideo) {
  let count = 0;
  for (const row of new Set(rows)) {
    const video = videoIn(row);
    const previous = actions.get(row);
    if (previous?.button.parentNode === row && previous.id === video?.id) {
      previous.reserve = reserveVideo;
      count++;
      continue;
    }
    if (previous) {
      previous.button.remove();
      actions.delete(row);
    }
    if (!video) continue;

    const button = row.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'resultReserve';
    button.textContent = '予約';
    const action = {id:video.id, button, reserve:reserveVideo};
    actions.set(row, action);
    button.onclick = async event => {
      event.stopPropagation();
      if (button.disabled || actions.get(row) !== action) return;
      // 表示後に行の中身が差し替わった場合、古い動画を登録しない。
      const current = videoIn(row);
      if (current?.id !== action.id) {
        attachReservations([row], action.reserve);
        return;
      }
      button.disabled = true;
      button.textContent = '予約中…';
      try {
        await action.reserve(current);
        button.textContent = '予約済み';
      } catch {
        // エラーの案内は予約処理側で表示する。
        button.textContent = '予約';
        button.disabled = false;
      }
    };
    row.append(button);
    count++;
  }
  return count;
}
