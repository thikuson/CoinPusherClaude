// スマホ・タブレット（タッチ操作の端末）用の操作ボタン：「↑」「↓」「投入」
//   ・↑ / ↓：押している間、投入機の向きを変える（キーボードの ↑ / ↓ と同じ。1 回押すごとにも少し回す）
//   ・投入：1 回押すごとに、コインを 1 枚投入する
// タッチ操作の端末では、画面（台）のタップやなぞりでは投入機を動かさず、コインも投入しない。
// 指とレールが重なって見づらいのと、向きだけ変えたいときにコインを無駄に投入してしまうのを防ぐため。
// PC（マウス）では、ボタンを出さず、これまでどおり台を指して向きを変え、クリックで投入する

/** タッチ操作の端末か（ボタンを出す端末。style.css の #touchPad の表示と同じ条件） */
const TOUCH_QUERY = window.matchMedia("(hover: none) and (pointer: coarse)");

/** この端末では、画面（台）のタッチ操作を使わず、ボタンで操作するか */
export function usesTouchPad(): boolean {
  return TOUCH_QUERY.matches;
}

/** 台のタップ・なぞりを、投入機の操作として受け付けてよいか（タッチ操作の端末の指の操作は受け付けない） */
export function acceptsBoardPointer(ev: PointerEvent): boolean {
  return !(usesTouchPad() && ev.pointerType !== "mouse");
}

export interface TouchPadOptions {
  /** 押し続けている間の向きの変化に使う、押されているキーの集まり（キーボードの操作と同じものを渡す） */
  keys: Set<string>;
  /** いまボタンの操作を受け付けるか */
  enabled: () => boolean;
  /** 押した瞬間に少し回す（1：奥へ、-1：手前へ） */
  nudge: (dir: 1 | -1) => void;
  /** コインを 1 枚投入する */
  drop: () => void;
  /** ボタンを押したときに、いつも行うこと（音を鳴らせるようにするなど） */
  onPress?: () => void;
  /**
   * 向きを決めるスライダー（バトルモードだけ）。帯の上で指を左右に動かすと、指の位置（0：左端〜1：右端）を渡す。
   * 指を離しても投入はしない。スライダーを見せるか（↑・↓ の代わりにするか）は style.css で決める
   */
  slide?: (pos: number) => void;
  /** 外側の枠に足すクラス（バトルの同時モードで 2 人が使うとき、左右に分けて置くのに使う） */
  className?: string;
  /** ↑ / ↓ を押している間に、keys に入れるキーの名前（2 人で使うとき、人ごとに分ける。なければ ArrowUp / ArrowDown） */
  codes?: [string, string];
}

/**
 * 「投入」ボタンを、押せる・押せない状態に切り替える（手持ちが 0 枚のときに押せなくする）。
 * 押せないときは灰色にし、押しても投入しない（状態が変わったときだけ書き換える）
 */
export function setDropEnabled(pad: HTMLElement | null, on: boolean): void {
  const drop = pad?.querySelector<HTMLButtonElement>(".drop");
  if (!drop || drop.disabled === !on) return;
  drop.disabled = !on;
}

/** 操作ボタンを作って画面に置く。返り値はボタンの外側の枠 */
export function createTouchPad(opts: TouchPadOptions): HTMLElement {
  const el = document.createElement("div");
  el.id = "touchPad";
  el.className = opts.className ? `gameUi ${opts.className}` : "gameUi";
  el.innerHTML =
    `<button class="turn up" aria-label="奥へ向ける">↑</button>` +
    `<button class="turn down" aria-label="手前へ向ける">↓</button>` +
    `<button class="drop">投入</button>`;
  document.body.appendChild(el);
  if (opts.slide) addSlider(el, opts);

  // ↑ / ↓：押している間はキーボードの矢印キーを押しているのと同じ扱いにする
  const hold = (btn: HTMLElement, code: string, dir: 1 | -1) => {
    const release = () => {
      opts.keys.delete(code);
      btn.classList.remove("held");
    };
    btn.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      opts.onPress?.();
      if (!opts.enabled()) return;
      opts.keys.add(code);
      btn.classList.add("held");
      opts.nudge(dir);
      // 指がボタンの外へずれても、離すまでは押したままにする（つかめなかったときは、そのまま続ける）
      try {
        btn.setPointerCapture(ev.pointerId);
      } catch {
        // 何もしない
      }
    });
    btn.addEventListener("pointerup", release);
    btn.addEventListener("pointercancel", release);
    btn.addEventListener("lostpointercapture", release);
    // つかめなかったときに、指がボタンの外で離されても押したままにならないようにする
    btn.addEventListener("pointerleave", release);
  };
  const [upCode, downCode] = opts.codes ?? ["ArrowUp", "ArrowDown"];
  hold(el.querySelector<HTMLElement>(".up")!, upCode, 1);
  hold(el.querySelector<HTMLElement>(".down")!, downCode, -1);

  // 投入：押した瞬間に投入する（click を待つと、素早く連打したときに取りこぼすため）
  el.querySelector<HTMLElement>(".drop")!.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    opts.onPress?.();
    if (opts.enabled() && !(ev.currentTarget as HTMLButtonElement).disabled) opts.drop();
  });
  // 長押しで出るメニュー（文字の選択など）を出さない
  el.addEventListener("contextmenu", (ev) => ev.preventDefault());
  return el;
}

/**
 * 向きを決めるスライダーを、操作ボタンの枠の先頭に足す。
 * 帯に触れた瞬間にその位置へ向け、離すまでは指の動きについていく（指が帯の外へ出ても、離すまでは続ける）
 */
function addSlider(el: HTMLElement, opts: TouchPadOptions): void {
  const bar = document.createElement("div");
  bar.className = "aimSlider";
  bar.innerHTML = `<div class="rail"></div><div class="knob"></div>`;
  el.prepend(bar);
  let pointerId = -1;
  const move = (ev: PointerEvent) => {
    const r = bar.getBoundingClientRect();
    // 端まで指を寄せなくても端に届くよう、左右に少し余白をとった内側で 0〜1 に直す
    const pad = 14;
    const pos = (ev.clientX - r.left - pad) / Math.max(1, r.width - pad * 2);
    opts.slide!(Math.max(0, Math.min(1, pos)));
  };
  const release = () => {
    pointerId = -1;
    bar.classList.remove("held");
  };
  bar.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    opts.onPress?.();
    if (!opts.enabled()) return;
    pointerId = ev.pointerId;
    bar.classList.add("held");
    try {
      bar.setPointerCapture(ev.pointerId);
    } catch {
      // つかめなくても、帯の上で動かしている間は使える
    }
    move(ev);
  });
  bar.addEventListener("pointermove", (ev) => {
    if (ev.pointerId !== pointerId) return;
    if (!opts.enabled()) return release();
    move(ev);
  });
  bar.addEventListener("pointerup", release);
  bar.addEventListener("pointercancel", release);
  bar.addEventListener("lostpointercapture", release);
}
