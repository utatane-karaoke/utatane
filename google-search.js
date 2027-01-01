// Search Element を最初の利用時だけ初期化。部屋の招待情報と検索履歴を分離する。
const name = 'utatane';
const loadError = 'Google 検索を読み込めません。通信やブラウザーの設定を確認するか、YouTubeで探してURLを貼ってください。';

export function createSearchEngine({cx, results, onResults, onError}) {
  let loading, control, active = null, timer;

  function rendered(gname, query, _promotions, rows) {
    if (gname !== name || active === null) return;
    clearTimeout(timer);
    // 通常結果の要素だけを渡す。広告や Google が返す順序は変更しない。
    onResults(rows || []);
  }

  function load() {
    if (control) return Promise.resolve(control);
    if (loading) return loading;
    if (!/^[a-zA-Z0-9_:-]{6,100}$/.test(cx)) {
      return Promise.reject(Error('検索エンジンが未設定です。YouTubeで探してURLを貼ってください。'));
    }
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      let done = false;
      function fail() {
        if (done) return;
        done = true;
        clearTimeout(deadline);
        script.remove();
        reject(Error(loadError));
      }
      const deadline = setTimeout(fail, 15000);
      function callback() {
        if (done) return;
        try {
          const engine = window.google.search.cse.element;
          if (!engine.getElement(name)) {
            engine.render({
              div: results.id, tag: 'searchresults-only', gname: name,
              attributes: {
                autoSearchOnLoad: false, enableHistory: false, ivt: true,
                webSearchResultSetSize: 20, linkTarget: '_blank',
              },
            });
          }
          const element = engine.getElement(name);
          if (!element?.execute) return fail();
          control = element;
          done = true;
          clearTimeout(deadline);
          resolve(element);
        } catch { fail(); }
      }
      window.__gcse = {parsetags:'explicit', callback, searchCallbacks:{web:{rendered}}};
      script.async = true;
      script.src = 'https://cse.google.com/cse.js?cx=' + encodeURIComponent(cx) + '&hl=ja';
      script.onerror = fail;
      document.head.append(script);
    }).finally(() => { loading = null; });
    return loading;
  }

  function clear() {
    active = null;
    clearTimeout(timer);
    control?.clearAllResults?.();
  }

  // 検索語の入力だけでは通信しない。明示的な検索操作1回につき1クエリ。
  async function submit(term) {
    clear();
    const current = active = {};
    try {
      const engine = await load();
      if (current !== active) return;
      timer = setTimeout(() => {
        if (current === active) onError('検索結果が届きません。もう一度検索するか、URLで予約してください。');
      }, 16000);
      engine.execute(term);
    } catch (err) {
      if (current !== active) return;
      clearTimeout(timer);
      onError(err.message?.startsWith('検索エンジン') ? err.message : loadError);
    }
  }
  return {submit, clear};
}
