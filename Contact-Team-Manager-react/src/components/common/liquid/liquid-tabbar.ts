// ============================================================
// liquid-tabbar — iOS 26 風リキッドグラスのボトムタブ（依存なし）
//
//   const bar = new LiquidTabBar(document.body, {
//     tabs: [{ id: 'home', label: 'ホーム', icon: '<svg viewBox="0 0 24 24" fill="currentColor">…</svg>' }, …],
//     active: 'home',
//     onSelect: id => router.go(id),
//   });
//   bar.setActive('list');   // 画面側から選択を変える（戻るボタンなど）。onSelect は呼ばれない
//   bar.destroy();           // 片付け
//
//   - 選択中のタブには「レンズ」。収まっている間は、バーより暗い半透明の形。
//     別のタブへ移る時は浮き上がって透明なガラスになり、
//     進む側の端が先に伸びて後ろが付いてくる（左右の端を別々のばねで動かす）
//   - 押すとレンズが浮き、そのままなぞると指について動く。離したタブを選ぶ
//   - onSelect は、レンズが着いてから呼ばれる（押してから約0.3秒後）。
//     動いている最中に次の画面を作ると、カクつくため
//
//   見た目は liquid-tabbar.css。動きの調整値は DEFAULT_TUNING。
//   元: live-tracker（2026-12-23 の版）js/components/BottomTabBar.ts と tabLensGL.ts
//   liquid-tabbar.js は、このファイルから作った物。直す時は両方をそろえる。
// ============================================================

export interface TabDef {
  id: string;
  label: string;
  /** 塗りつぶしの SVG 文字列。色は fill="currentColor"。アプリ側で書いた、信頼できる物だけを渡す */
  icon: string;
  /** リンクとして持たせる行き先（長押しや読み上げ用）。画面の切り替えは onSelect で行う */
  href?: string;
}

interface Spring { k: number; c: number; }

/** 動きの調整値。数字を変えるだけで手触りが変わる */
export const DEFAULT_TUNING = {
  /** 進む側の端のばね（k: 硬さ、c: 減衰） */
  lead:  { k: 360, c: 29 } as Spring,
  /** 後ろの端のばね。lead より柔らかいほど、移動中に横へ伸びる */
  trail: { k: 165, c: 21 } as Spring,
  /** 浮き上がり量のばね */
  lift:  { k: 300, c: 24 } as Spring,
  /** この速さ(px/s)で浮き上がりが最大になる */
  liftSpeed: 900,
  /** 浮いた時に縦・横へ膨らむ量(px)。バーの上下に少しはみ出す */
  liftGrowY: 17,
  liftGrowX: 24,
  /** 浮いた時に中のアイコンを拡大する率 */
  magnify: 0.15,
  /** レンズの基本の高さ(px)。--lgt-height を変えたら、それより 8px 小さくする */
  lensHeight: 54,
  /** レンズがタブ1つ分の幅から左右にはみ出す量(px) */
  overhang: 8,
  /** 浮いている間、バー全体が大きくなる率 */
  barGrow: 0.03,
  /** 収まっている時の暗さ(0〜1) */
  restDark: 0.55,
};
export type Tuning = typeof DEFAULT_TUNING;

export interface LiquidTabBarOptions {
  tabs: TabDef[];
  active?: string;
  /** ユーザーが別のタブを選んだ時。画面の切り替えはここで行う */
  onSelect?: (id: string) => void;
  tuning?: Partial<Tuning>;
  ariaLabel?: string;
}

/** 屈折を描く canvas がバーからはみ出す量(px) */
const GL_MARGIN_X = 28;
const GL_MARGIN_Y = 18;

export class LiquidTabBar {
  readonly nav: HTMLElement;
  private tabs: TabDef[];
  private onSelect: ((id: string) => void) | null;
  private t: Tuning;
  private bg: HTMLElement;
  private lens: HTMLElement;
  private gl = new TabLensGL(GL_MARGIN_X, GL_MARGIN_Y);
  private items: HTMLAnchorElement[] = [];
  private icons: SVGElement[] = [];
  private resize: ResizeObserver;
  private dead = false;

  /** 見た目で選ばれているタブ */
  private index: number;
  /** アプリ側が今開いている画面のタブ */
  private current: number;
  /** 測っておいた位置（動いている間に測り直すと、毎フレーム余計な計算が走る） */
  private slots: { l: number; r: number }[] = [];
  private barH = 62;
  private moving = false;
  /** 動きが着いてから知らせるタブ */
  private pending: number | null = null;

  // ばねの状態（左右の端・浮き上がり）
  private s = { L: 0, R: 0, vL: 0, vR: 0, tL: 0, tR: 0, lift: 0, vLift: 0, press: 0 };
  private running = false;
  private last = 0;
  private dragging = false;
  private grabbed = false;
  private downX = 0;
  /** 押し始めた時に選ばれていたタブ（取り消された時に戻す先） */
  private committed = 0;
  private reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  constructor(container: HTMLElement, opts: LiquidTabBarOptions) {
    this.tabs = opts.tabs;
    this.onSelect = opts.onSelect ?? null;
    this.t = { ...DEFAULT_TUNING, ...opts.tuning };
    this.index = this.current = Math.max(0, this.tabs.findIndex(t => t.id === opts.active));

    const nav = this.nav = el('nav', 'lgt');
    nav.setAttribute('aria-label', opts.ariaLabel ?? 'メインナビゲーション');
    nav.dataset.screenBottom = '';              // screen-bottom が、下端の測り直しに使う目印
    this.bg = el('div', 'lgt-bg');
    // 縁の線は別の層にして、動いている間は canvas に任せられるようにする
    const rim = el('div', 'lgt-rim');
    // 選択中の暗い形。アイコンの下に敷く
    this.lens = el('div', 'lgt-lens');
    this.lens.setAttribute('aria-hidden', 'true');
    const row = el('div', 'lgt-row');
    this.tabs.forEach((tab, i) => {
      const a = el('a', 'lgt-item');
      a.href = tab.href ?? `#${tab.id}`;
      a.draggable = false;
      a.dataset.tabId = tab.id;
      a.setAttribute('aria-label', tab.label);
      const inner = el('span', 'lgt-inner'), box = el('span', 'lgt-icon'), label = el('span', 'lgt-label');
      const svg = parseIcon(tab.icon);
      this.icons.push(svg);
      box.append(svg);
      label.textContent = tab.label;
      inner.append(box, label);
      a.append(inner);
      // キーボード（Enter）での選択。指・マウスは pointer イベントで扱う
      a.addEventListener('click', e => {
        e.preventDefault();
        if (e.detail === 0) this.choose(i);
      });
      this.items.push(a);
      row.append(a);
    });
    nav.append(this.bg, rim, this.lens, row, this.gl.canvas);
    container.append(nav);
    this.markActive();
    this.bindPointer();

    requestAnimationFrame(() => this.relayout());
    // 画面の回転やスクロールバーの出入りでバーの幅が変わったら、位置を合わせ直す
    this.resize = new ResizeObserver(() => { this.relayout(); void this.buildLens(); });
    this.resize.observe(nav);
    // 文字の形が決まってから、レンズに映す並びを描く
    void this.buildLens();
    void document.fonts?.ready.then(() => this.buildLens());
  }

  // ── 外から使う物 ────────────────────────────────────────────────────────

  get active(): string { return this.tabs[this.index].id; }

  /** 画面側から選択を変える（戻るボタンなど）。onSelect は呼ばない */
  setActive(id: string): void {
    const i = this.tabs.findIndex(t => t.id === id);
    if (i < 0 || this.dead) return;
    this.current = i;
    this.pending = null;
    if (i !== this.index && !this.dragging) this.select(i, true);
    this.committed = i;
  }

  /** 色（--lgt-* の変数）を変えた後に呼ぶ。明るい・暗いの切り替えなど */
  refresh(): void { void this.buildLens(); }

  destroy(): void {
    this.dead = true;
    this.pending = null;
    this.resize.disconnect();
    this.gl.destroy();
    this.nav.remove();
  }

  // ── 描画 ────────────────────────────────────────────────────────────────

  /** レンズの中に映す並び（アイコンと文字）を canvas に描いて渡す */
  private async buildLens(): Promise<void> {
    const w = this.nav.clientWidth, h = this.nav.clientHeight;
    if (!w || !h || this.reduceMotion || this.dead) return;
    const images = await Promise.all(this.icons.map(iconImage)).catch(() => null);
    if (!images || this.dead || w !== this.nav.clientWidth) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const c = document.createElement('canvas');
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    const nav = this.nav.getBoundingClientRect();
    const at = (e: Element) => {
      const b = e.getBoundingClientRect();
      return { x: b.left - nav.left, y: b.top - nav.top, w: b.width, h: b.height };
    };
    this.items.forEach((item, i) => {
      const ic = at(item.querySelector('.lgt-icon')!);
      ctx.drawImage(images[i], ic.x, ic.y, ic.w, ic.h);
      const label = item.querySelector<HTMLElement>('.lgt-label')!;
      const st = getComputedStyle(label);
      ctx.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
      const m = ctx.measureText(this.tabs[i].label);
      const lb = at(label);
      const baseline = lb.y + lb.h / 2 + (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
      ctx.fillText(this.tabs[i].label, lb.x + lb.w / 2, baseline);
    });
    this.gl.setRow(c, w, h, dpr);
    const css = getComputedStyle(this.nav);
    this.gl.setColors({
      accent: toRGBA(css.getPropertyValue('--lgt-accent')),
      page:   toRGBA(css.getPropertyValue('--lgt-page')),
      ink:    toRGBA(css.getPropertyValue('--lgt-ink')),
    });
    // 最初の1回は準備に時間がかかるので、見えないうちに1枚描いておく
    if (!this.moving) this.gl.draw(this.frame());
  }

  private markActive(): void {
    this.items.forEach((a, i) => {
      a.classList.toggle('is-active', i === this.index);
      if (i === this.index) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  private relayout(): void {
    if (this.dead) return;
    const o = this.t.overhang;
    this.barH = this.nav.clientHeight || 62;
    this.slots = this.items.map(a => ({ l: a.offsetLeft - o, r: a.offsetLeft + a.offsetWidth + o }));
    this.snap();
    this.draw();
  }

  private slot(i: number): { l: number; r: number } {
    return this.slots[i] ?? { l: 0, r: 0 };
  }

  private snap(): void {
    const { l, r } = this.slot(this.index), s = this.s;
    s.L = s.tL = l; s.R = s.tR = r; s.vL = s.vR = 0;
  }

  /** 見た目だけ選択を移す */
  private select(i: number, animate: boolean): void {
    this.index = i;
    this.markActive();
    const { l, r } = this.slot(i);
    this.s.tL = l; this.s.tR = r;
    if (!animate || this.reduceMotion) { this.snap(); this.draw(); return; }
    this.kick();
  }

  /** ユーザーが選んだ: 見た目を移し、着いたらアプリに知らせる（step から呼ぶ） */
  private choose(i: number): void {
    this.select(i, true);
    this.pending = i;
    if (!this.running) this.notify();
  }

  private notify(): void {
    const i = this.pending;
    this.pending = null;
    if (i === null || i === this.current) return;
    this.current = i;
    this.onSelect?.(this.tabs[i].id);
  }

  // ── ばね ────────────────────────────────────────────────────────────────

  private kick(): void {
    if (this.running || this.dead) return;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame(t => this.step(t));
  }

  private step(now: number): void {
    if (this.dead) return;
    const s = this.s, T = this.t;
    // コマが落ちても動きの速さは変えない（長く止まった時だけ打ち切る）
    const elapsed = Math.max(0, Math.min(0.064, (now - this.last) / 1000));
    this.last = now;
    const movingRight = (s.tL + s.tR) > (s.L + s.R);
    const kL = movingRight ? T.trail : T.lead;
    const kR = movingRight ? T.lead : T.trail;
    const n = Math.max(1, Math.ceil(elapsed / 0.004)), dt = elapsed / n;   // 細かく刻んで積分する（硬いばねでも暴れない）
    for (let i = 0; i < n; i++) {
      s.vL += (kL.k * (s.tL - s.L) - kL.c * s.vL) * dt; s.L += s.vL * dt;
      s.vR += (kR.k * (s.tR - s.R) - kR.c * s.vR) * dt; s.R += s.vR * dt;
      const speed = Math.abs(s.vL + s.vR) / 2;
      const liftTarget = Math.max(s.press, Math.min(1, speed / T.liftSpeed));
      s.vLift += (T.lift.k * (liftTarget - s.lift) - T.lift.c * s.vLift) * dt;
      s.lift += s.vLift * dt;
    }
    this.draw();
    const landed = Math.abs(s.tL - s.L) < 3 && Math.abs(s.tR - s.R) < 3 && s.lift < 0.5;
    if (landed && !this.dragging && this.pending !== null) this.notify();
    if (this.dead) return;                      // 知らせた先で片付けられた時
    const settled = Math.abs(s.tL - s.L) < 0.3 && Math.abs(s.tR - s.R) < 0.3
      && Math.abs(s.vL) + Math.abs(s.vR) < 4
      && Math.abs(s.lift - s.press) < 0.004 && Math.abs(s.vLift) < 0.02;
    if (settled && !this.dragging) {
      s.L = s.tL; s.R = s.tR; s.lift = s.press;
      this.running = false;
      this.draw();
      return;
    }
    requestAnimationFrame(t => this.step(t));
  }

  /** いまのばねの状態から、レンズの大きさと濃さを決める */
  private frame(): LensFrame {
    const s = this.s, T = this.t;
    const lift = Math.max(0, s.lift);
    const cur = this.slot(this.index);
    // 横に伸びている時は少し潰れる（水滴のような弾性）
    const stretch = Math.min(1, Math.max(0, (s.R - s.L) - (cur.r - cur.l)) / 90);
    const h = T.lensHeight + T.liftGrowY * lift - 6 * stretch;
    const extraW = T.liftGrowX * lift;
    const w = Math.max(T.lensHeight, s.R - s.L) + extraW;
    return {
      cx: s.L - extraW / 2 + w / 2, cy: this.barH / 2, w, h, lift,
      magnify: T.magnify,
      // 並びと縁の線も一緒に大きくできるのは、canvas で描いている時だけ
      barScale: this.gl.ready ? 1 + T.barGrow * lift : 1,
      // 収まると暗くなり、浮くと消えて透明なガラスになる
      // （WebGL が使えない時は透明にすると消えてしまうので、薄く残す）
      dark: T.restDark * Math.max(this.gl.ready ? 0 : 0.4, 1 - lift / 0.6),
    };
  }

  private draw(): void {
    const f = this.frame();
    // 動いている間は中身を canvas にまかせ、DOM はバーの拡大だけにする
    const moving = this.gl.ready && (this.running || this.dragging);
    if (moving) this.gl.draw(f);
    if (moving !== this.moving) {
      this.moving = moving;
      this.nav.classList.toggle('is-moving', moving);
    }
    this.bg.style.transform = f.barScale > 1.0005 ? `scale(${f.barScale})` : '';
    if (moving) return;
    const st = this.lens.style;
    st.left = `${f.cx - f.w / 2}px`; st.top = `${f.cy - f.h / 2}px`;
    st.width = `${f.w}px`; st.height = `${f.h}px`;
    st.backgroundColor = `rgba(0,0,0,${f.dark.toFixed(3)})`;
  }

  // ── 押す・なぞる ─────────────────────────────────────────────────────────

  private nearest(x: number): number {
    let best = 0, d = Infinity;
    this.items.forEach((a, i) => {
      const dd = Math.abs(x - (a.offsetLeft + a.offsetWidth / 2));
      if (dd < d) { d = dd; best = i; }
    });
    return best;
  }

  private bindPointer(): void {
    const nav = this.nav;
    const localX = (e: PointerEvent) => e.clientX - nav.getBoundingClientRect().left;

    nav.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      nav.setPointerCapture(e.pointerId);
      const x = localX(e);
      const i = this.nearest(x);
      this.dragging = true;
      this.downX = x;
      this.committed = this.index;
      // 選択中を掴んだ時だけ指についてくる。ほかのタブなら、そこへ移る
      this.grabbed = i === this.index;
      this.s.press = this.reduceMotion ? 0 : 1;
      if (!this.grabbed) this.select(i, true); else this.kick();
    });

    nav.addEventListener('pointermove', e => {
      if (!this.dragging) return;
      const x = localX(e);
      if (!this.grabbed && Math.abs(x - this.downX) < 6) return;
      this.grabbed = true;
      const cur = this.slot(this.index);
      const half = (cur.r - cur.l) / 2;
      const lo = this.slot(0).l, hi = this.slot(this.items.length - 1).r;
      const c = Math.max(lo + half, Math.min(hi - half, x));
      this.s.tL = c - half; this.s.tR = c + half;
      this.kick();
      const i = this.nearest(c);
      if (i !== this.index) { this.index = i; this.markActive(); }
    });

    const release = (commit: boolean) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.s.press = 0;
      if (commit) this.choose(this.index);
      else this.select(this.committed, true);
      this.kick();
    };
    nav.addEventListener('pointerup', () => release(true));
    nav.addEventListener('pointercancel', () => release(false));
    nav.addEventListener('dragstart', e => e.preventDefault());
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
}

/** SVG 文字列を要素にする。script・foreignObject・on〜属性・javascript: の参照は取り除く */
function parseIcon(icon: string): SVGElement {
  const src = /<svg[^>]*\sxmlns=/i.test(icon) ? icon : icon.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  const doc = new DOMParser().parseFromString(src, 'image/svg+xml');
  const svg = doc.documentElement as unknown as SVGElement;
  if (svg.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror'))
    throw new Error('liquid-tabbar: icon は <svg>…</svg> の文字列で渡してください');
  svg.querySelectorAll('script, foreignObject').forEach(n => n.remove());
  for (const n of [svg, ...Array.from(svg.querySelectorAll('*'))])
    for (const a of Array.from(n.attributes))
      if (/^on/i.test(a.name) || (/^(xlink:)?href$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) n.removeAttribute(a.name);
  svg.setAttribute('aria-hidden', 'true');
  return document.importNode(svg, true);
}

/** アイコンを、canvas に描ける白い画像にする */
function iconImage(svg: SVGElement): Promise<HTMLImageElement> {
  const big = svg.cloneNode(true) as SVGElement;
  big.setAttribute('width', '104'); big.setAttribute('height', '104');
  const src = new XMLSerializer().serializeToString(big).replace(/currentColor/gi, '#fff');
  const img = new Image();
  return new Promise((ok, ng) => {
    img.onload = () => ok(img);
    img.onerror = ng;
    img.src = `data:image/svg+xml,${encodeURIComponent(src)}`;
  });
}

/** CSS の色を 0〜1 の数にする。どの書き方の色でも読めるよう、1点塗って読み取る */
function toRGBA(v: string): RGBA {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = v.trim() || '#fff';
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
}

// ============================================================
// レンズ — 動いている間のタブの中身（並び・縁の線・レンズ）を WebGL で描く
//
//   iOS の Safari は backdrop-filter に SVG の屈折フィルタを使えない。
//   そこで、タブの並び（アイコンと文字）を一度テクスチャに描いておき、
//   レンズの中だけ「拡大・縁の屈折・虹色のにじみ」を付けて描き直す。
//   レンズの外の並びもここで描くので、動いている間は DOM を書き換えずに済む
//   （clip-path や位置を毎フレーム変えると、iPhone で描き直しが重くなる）。
//   ページ本体の中身は屈折させられないので、バーの外の部分は --lgt-page 色の帯で表す。
//
//   座標はすべてタブバー左上を原点にした CSS px。
// ============================================================

const FRAG = `
precision highp float;
uniform vec2 uSize;      // canvas の大きさ
uniform vec2 uMargin;    // canvas がバーからはみ出す量
uniform vec2 uBar;       // バーの大きさ
uniform vec2 uCenter;    // レンズの中心
uniform vec2 uHalf;      // レンズの半分の大きさ
uniform float uDpr;
uniform float uLift;     // 0: 収まっている / 1: 浮いている
uniform float uMagnify;
uniform float uBarScale; // 浮いている間、バーが大きくなる率
uniform float uDark;     // 収まっている時の暗い形の濃さ
uniform vec4 uInk;       // レンズの外の文字の色
uniform vec3 uAccent;
uniform vec3 uPage;
uniform sampler2D uRow;

// 角がなめらかなカプセル。n = 2 で普通の円弧、大きいほど iOS の連続曲線に近い
float pill(vec2 p, vec2 h, float n, out vec2 normal) {
  float r = min(h.x, h.y);
  vec2 q = abs(p) - h + r;
  vec2 m = max(q, 0.0001);
  vec2 g = pow(m / r, vec2(n - 1.0));
  normal = normalize(g) * sign(p + 0.0001);
  return r * pow(pow(m.x / r, n) + pow(m.y / r, n), 1.0 / n) + min(max(q.x, q.y), 0.0) - r;
}

float row(vec2 p) {                       // タブの並びの濃さ
  vec2 uv = (uCenter + p) / uBar;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
  return texture2D(uRow, uv).a;
}

float cover(float d, float px) { return smoothstep(-0.5 * px, 0.5 * px, d); }
float over(float under, float a) { return a + under * (1.0 - a); }

float line(float d, float at, float w) {  // d = at に引く細い線
  return smoothstep(w, 0.0, abs(d - at));
}

void main() {
  vec2 pos = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr - uMargin;
  pos = (pos - uBar * 0.5) / uBarScale + uBar * 0.5;
  vec2 p = pos - uCenter;
  vec2 n, bn;
  float px = 1.0 / uDpr;
  float depth = -pill(p, uHalf, mix(2.0, 2.5, uLift), n);
  float inside = smoothstep(-0.5 * px, 0.5 * px, depth);

  // ── レンズの外: 縁の細い線と、いつもの色の並び（CSS の .lgt-rim と同じ形）
  vec4 base = vec4(0.0);
  if (inside < 1.0) {
    vec2 bh = uBar * 0.5, bp = pos - bh;
    float bar  = cover(-pill(bp, bh, 2.0, bn), px);
    float ring = bar - cover(-pill(bp, bh, 2.0, bn) - 0.5, px);
    float topL = bar - bar * cover(-pill(bp - vec2(0.0, 0.7), bh, 2.0, bn), px);
    float botL = bar - bar * cover(-pill(bp + vec2(0.0, 0.7), bh, 2.0, bn), px);
    base = vec4(over(over(ring * 0.14, topL * 0.20), botL * 0.12));
    float c = texture2D(uRow, pos / uBar).a * uInk.a * step(0.0, pos.x) * step(pos.x, uBar.x) * step(0.0, pos.y) * step(pos.y, uBar.y);
    base = vec4(uInk.rgb * c, c) + base * (1.0 - c);
  }
  if (inside <= 0.0) { gl_FragColor = base; return; }

  float L = clamp(uLift, 0.0, 1.2);

  // ── バーの縁: レンズの端ほど外側が映り、縁の線が内側へ押し込まれて見える
  float o = clamp(1.0 - depth / 19.0, 0.0, 1.0);
  vec2 barHalf = uBar * 0.5;
  vec3 edge;
  for (int i = 0; i < 3; i++) {
    float k = 10.0 + (float(i) - 1.0) * 0.7;
    vec2 q = pos + n * k * o * sqrt(o) * L - barHalf;
    edge[i] = pill(q, barHalf, 2.0, bn);
  }
  float outBar = smoothstep(-0.5, 0.5, edge.g);
  vec3 rgb = vec3(0.0);
  float a = uDark;                        // 収まりかけの暗い形
  float band = outBar * 0.72 * L;
  rgb = uPage * band; a = band + a * (1.0 - band);
  vec3 rim = vec3(line(edge.r, 0.0, 0.8), line(edge.g, 0.0, 0.8), line(edge.b, 0.0, 0.8));
  rgb += rim * 0.26 * L;

  // ── アイコンと文字: 中央は拡大、縁は内側を折り返して映す。色ごとに少しずらしてにじませる
  float t = clamp(1.0 - depth / 15.0, 0.0, 1.0);
  float bend = t * t * 18.0 * L;
  float mag = 1.0 + uMagnify * L;
  vec3 ink = vec3(0.0);
  for (int i = 0; i < 7; i++) {
    float f = float(i) / 6.0;             // 0: 赤 → 1: 青
    float c = row((p - n * bend * (0.90 + 0.20 * f)) / mag);
    ink += c * max(vec3(0.0), 1.0 - abs(vec3(f) - vec3(0.0, 0.5, 1.0)) * 2.0) * vec3(0.5, 0.3333, 0.5);
  }
  ink *= 1.0 - outBar * L;                // 帯の上にはアイコンを出さない
  float ia = max(ink.r, max(ink.g, ink.b));
  rgb = rgb * (1.0 - ia) + uAccent * ink;
  a = a + ia * (1.0 - a);

  // ── レンズの縁: 外側に細い影、そのすぐ内側に虹色の光
  float corner = 4.0 * n.x * n.x * n.y * n.y;     // 斜めの所ほど強く光る
  float glow = (0.07 + 0.17 * abs(n.y) + 0.20 * corner) * L;
  vec3 spec = vec3(line(depth, 1.0, 0.7), line(depth, 1.25, 0.7), line(depth, 1.5, 0.8));
  rgb += spec * glow;
  float dark = line(depth, 0.25, 0.6) * 0.6 * L;
  rgb *= 1.0 - dark; a = a + dark * (1.0 - a);

  gl_FragColor = mix(base, vec4(min(rgb, vec3(1.0)), min(a, 1.0)), inside);
}`;

const VERT = `attribute vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

interface LensFrame {
  cx: number; cy: number; w: number; h: number;
  lift: number; magnify: number;
  barScale: number; dark: number;
}

type RGBA = [number, number, number, number];
interface Colors { accent: RGBA; page: RGBA; ink: RGBA }

class TabLensGL {
  readonly canvas = document.createElement('canvas');
  private gl: WebGLRenderingContext | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private source: HTMLCanvasElement | null = null;
  private bar = { w: 0, h: 0 };
  private dpr = 1;
  private colors: Colors | null = null;
  /** 描ける状態か（WebGL が使え、並びのテクスチャもできている） */
  ready = false;
  private dead = false;

  private marginX: number;
  private marginY: number;

  constructor(marginX: number, marginY: number) {
    this.marginX = marginX; this.marginY = marginY;
    this.canvas.className = 'lgt-lens-gl';
    this.canvas.setAttribute('aria-hidden', 'true');
    // iOS はアプリを離れると WebGL を破棄することがある。戻ったら作り直す
    this.canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.ready = false; this.gl = null; });
    this.canvas.addEventListener('webglcontextrestored', () => {
      if (!this.dead && this.source) this.setRow(this.source, this.bar.w, this.bar.h, this.dpr);
    });
  }

  private init(): boolean {
    if (this.gl) return true;
    const gl = this.canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) return false;
    const program = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      gl.attachShader(program, sh);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['uSize', 'uMargin', 'uBar', 'uCenter', 'uHalf', 'uDpr', 'uLift', 'uMagnify', 'uBarScale', 'uDark', 'uInk', 'uAccent', 'uPage', 'uRow'])
      this.loc[n] = gl.getUniformLocation(program, n);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    this.gl = gl;
    return true;
  }

  /** タブの並びを描いた canvas を渡す。バーの大きさが変わったら呼び直す */
  setRow(source: HTMLCanvasElement, barW: number, barH: number, dpr: number): void {
    if (this.dead) return;
    this.source = source; this.bar = { w: barW, h: barH }; this.dpr = dpr;
    const w = barW + this.marginX * 2, h = barH + this.marginY * 2;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.cssText = `left:${-this.marginX}px;top:${-this.marginY}px;width:${w}px;height:${h}px`;
    this.ready = this.init();
    const gl = this.gl;
    if (!gl) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.uniform2f(this.loc.uSize, w, h);
    gl.uniform2f(this.loc.uMargin, this.marginX, this.marginY);
    gl.uniform2f(this.loc.uBar, barW, barH);
    gl.uniform1f(this.loc.uDpr, dpr);
    gl.uniform1i(this.loc.uRow, 0);
    if (this.colors) this.setColors(this.colors);
  }

  setColors(c: Colors): void {
    this.colors = c;
    this.gl?.uniform3f(this.loc.uAccent, c.accent[0], c.accent[1], c.accent[2]);
    this.gl?.uniform3f(this.loc.uPage, c.page[0], c.page[1], c.page[2]);
    this.gl?.uniform4f(this.loc.uInk, ...c.ink);
  }

  draw(f: LensFrame): void {
    const gl = this.gl;
    if (!gl || !this.ready) return;
    gl.uniform2f(this.loc.uCenter, f.cx, f.cy);
    gl.uniform2f(this.loc.uHalf, f.w / 2, f.h / 2);
    gl.uniform1f(this.loc.uLift, f.lift);
    gl.uniform1f(this.loc.uMagnify, f.magnify);
    gl.uniform1f(this.loc.uBarScale, f.barScale);
    gl.uniform1f(this.loc.uDark, f.dark);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** 片付け。iOS は同時に使える WebGL の数が少ないので、使い終わったら必ず返す */
  destroy(): void {
    this.dead = true;
    this.ready = false;
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
    this.source = null;
  }
}
