// ============================================
// screen-bottom — 画面の下端に置く物（タブバーなど）を、いつも本当の下端に保つ
//
//   iOS 26 以降のホーム画面アプリでは、キーボードをしまった後も
//   「画面の高さ」がキーボードの分だけ短いまま（または上へずれたまま）残ることがある。
//   その間 position: fixed; bottom は、画面の途中を下端とみなす（WebKit bug 297779）。
//
//   1. キーボードが閉じて落ち着いたら、iOS に測り直させる
//   2. それでもずれていたら、ずれた分を --screen-drop に入れる
//
//   使い方: 下端に置く物は、bottom から --screen-drop を引く。
//     bottom: calc(20px - var(--screen-drop, 0px));
//   さらに data-screen-bottom 属性を付けると、測り直しの対象になる（LiquidTabBar は自分で付ける）。
//   アプリの始めに initScreenBottom() を1回呼ぶ。戻り値の関数で片付けられる。
//   ずれていない時は 0px。ホーム画面から開いた iPhone / iPad 以外では何もしない。
//
//   元: live-tracker js/screenBottom.ts（2026-12-27 の版）。
//   作り物のずれでは確かめたが、iPhone の実機で直ったかは未確認。
//   screen-bottom.js は、このファイルから作った物。
// ============================================

const FIELD = 'input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=file]), textarea, select, [contenteditable]';
/** これより短く見えていたら、キーボードが出ているとみなす */
const KEYBOARD = 120;
/** これ以下の差は直さない */
const SLACK = 8;

const isHomeScreenIOS = (): boolean => (navigator as Navigator & { standalone?: boolean }).standalone === true;

let stop: (() => void) | null = null;

export function initScreenBottom(): () => void {
  if (stop) return stop;                        // 2回呼ばれても、動くのは1つ
  const vv = window.visualViewport;
  if (!vv || !isHomeScreenIOS()) return () => {};

  // 補正をかけない物差し。iOS が今どこを下端とみなしているかを、ここで読む
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;z-index:-1;';
  document.body.appendChild(probe);

  /** キーボードが出る直前の、正しい下端。画面の向きごとに、幅で分けて覚える */
  const good = new Map<number, number>();
  let drop = 0, frame = 0, quiet = 0, watch = 0;
  let timers: number[] = [];

  const editing = () => !!document.activeElement?.matches(FIELD);
  const zoomed = () => Math.abs(vv.scale - 1) > 0.01;
  const bottomNow = () => probe.getBoundingClientRect().bottom - vv.offsetTop;

  const setDrop = (px: number) => {
    if (px === drop) return;
    drop = px;
    if (px) document.documentElement.style.setProperty('--screen-drop', `${px}px`);
    else document.documentElement.style.removeProperty('--screen-drop');
    // iOS が知らせずに直った時に、下げたままにしない
    clearInterval(watch);
    if (px) watch = window.setInterval(check, 400);
  };

  /** 今のずれを測って、補正を合わせる。入力中は測らない（キーボードの分をずれと間違える） */
  const check = () => {
    if (zoomed()) return;
    const bottom = good.get(window.innerWidth);
    if (bottom === undefined) { setDrop(0); return; }
    if (editing() && bottom - vv.height > KEYBOARD) return;
    const off = Math.round(bottom - bottomNow());
    setDrop(off > SLACK ? off : 0);
  };

  /** iOS に画面の大きさを測り直させる。同じ瞬間に戻すので、見た目には何も起きない */
  const remeasure = () => {
    if (editing()) return;
    const els = [probe, ...Array.from(document.querySelectorAll<HTMLElement>('[data-screen-bottom]'))];
    const was = els.map(el => el.style.display);
    els.forEach(el => { el.style.display = 'none'; });
    void document.documentElement.offsetHeight;
    els.forEach((el, i) => { el.style.display = was[i] ?? ''; });
    void document.documentElement.offsetHeight;
    check();
    if (!drop) return;
    const y = window.scrollY;
    window.scrollTo(window.scrollX, y > 0 ? y - 1 : 1);
    window.scrollTo(window.scrollX, y);
    check();
  };

  /** キーボードのしまわれる動きが終わる頃に。遅い時のために、もう一度 */
  const settle = () => {
    timers.forEach(clearTimeout);
    timers = [350, 700, 1400].map(ms => window.setTimeout(remeasure, ms));
  };

  /** 直している間は、動きに合わせてすぐ追う。ふだんは、動きが止まってから一度だけ確かめる */
  const moved = () => {
    if (drop) { frame ||= requestAnimationFrame(() => { frame = 0; check(); }); return; }
    if (!good.size) return;
    clearTimeout(quiet);
    quiet = window.setTimeout(check, 350);
  };

  // キーボードが出る前の位置を覚える。すでにずれている時や、欄から欄へ移った時は覚え直さない
  const remember = (e: Event) => {
    if (drop || zoomed() || !(e.target as Element).matches?.(FIELD)) return;
    if (vv.offsetTop > 1 || window.innerHeight - vv.height > SLACK) return;
    good.set(window.innerWidth, Math.max(bottomNow(), good.get(window.innerWidth) ?? 0));
  };
  const shown = () => { if (!document.hidden) settle(); };

  const list: [EventTarget, string, (e: Event) => void][] = [
    [document, 'focusin', remember],
    [document, 'focusout', settle],
    [document, 'visibilitychange', shown],
    [vv, 'resize', moved],
    [vv, 'scroll', moved],
    [window, 'resize', moved],
    [window, 'scroll', moved],
    [window, 'orientationchange', settle],
    [window, 'pageshow', settle],
  ];
  list.forEach(([on, type, fn]) => on.addEventListener(type, fn, { passive: true }));

  stop = () => {
    list.forEach(([on, type, fn]) => on.removeEventListener(type, fn));
    timers.forEach(clearTimeout);
    clearTimeout(quiet);
    cancelAnimationFrame(frame);
    setDrop(0);
    probe.remove();
    stop = null;
  };
  return stop;
}
