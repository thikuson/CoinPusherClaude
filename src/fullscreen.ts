// スマホ・タブレット（Android の Chrome など）では、ゲームを全画面で表示する。
//
// 全画面にすると、画面下の「戻る・ホーム」などのボタンとブラウザーのバーが消え、台とボタンを広く使える。
// 消えたボタンは、画面の下から上へスワイプしたときだけ出て、数秒で自動的にまた隠れる（OS の動き）。
// ・ブラウザーの決まりで、全画面にできるのは画面をタップしたときだけなので、最初のタップで全画面にする
//   （メニューとバトルモードはページが別なので、ページを移るたびに、最初のタップでまた全画面にする）。
// ・「戻る」の操作などで全画面をやめたときは、そのタブでは勝手に全画面に戻さない。
//   切り替えボタン（一時停止の画面など）から、いつでも全画面にし直せる。
// ・iPhone の Safari はページの全画面に対応していないので、何もしない
//   （「ホーム画面に追加」から開くと、Safari のバーなしで表示される。index.html と public/manifest.webmanifest）。
import { usesTouchPad } from "./touchPad";

const DECLINE_KEY = "coinPusherClaude.fullscreenOff"; // 全画面をやめたタブの目印（sessionStorage）
const buttons: HTMLButtonElement[] = [];
let exitingByButton = false; // 切り替えボタンで全画面をやめているところか

/** この端末で全画面を使うか（タッチ操作の端末で、ブラウザーが対応していて、ホーム画面から全画面で開いていないとき） */
export function fullscreenAvailable(): boolean {
  return usesTouchPad() && !!document.fullscreenEnabled && !window.matchMedia("(display-mode: fullscreen)").matches;
}

function declined(): boolean {
  try {
    return sessionStorage.getItem(DECLINE_KEY) === "1";
  } catch {
    return false;
  }
}

function setDeclined(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(DECLINE_KEY, "1");
    else sessionStorage.removeItem(DECLINE_KEY);
  } catch {
    // 覚えておけなくても続ける
  }
}

function enter(): void {
  if (document.fullscreenElement) return;
  // 全画面にできなかったとき（タップの直後でないときなど）は、そのままの表示で遊ぶ
  document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
}

function updateButtons(): void {
  const on = !!document.fullscreenElement;
  for (const b of buttons) {
    b.textContent = on ? "全画面を解除" : "⛶ 全画面";
    b.classList.toggle("active", on);
  }
}

/**
 * 全画面の切り替えボタンを作る（全画面を使わない端末では null）。置く場所は呼ぶ側で決める
 */
export function createFullscreenButton(): HTMLButtonElement | null {
  if (!fullscreenAvailable()) return null;
  const b = document.createElement("button");
  b.className = "fsToggle";
  b.addEventListener("pointerup", () => {
    if (document.fullscreenElement) {
      exitingByButton = true;
      setDeclined(true);
      document.exitFullscreen().catch(() => {});
    } else {
      setDeclined(false);
      enter();
    }
  });
  buttons.push(b);
  updateButtons();
  return b;
}

/** 全画面の仕組みを始める（entry.ts から、起動したときに呼ぶ） */
export function setupFullscreen(): void {
  if (!fullscreenAvailable()) return;
  // 最初のタップ（とそれ以降のタップ）で全画面にする。切り替えボタンを押したときは、ボタンに任せる。
  // click では、それまでの処理でタップの扱いが使い切られて全画面にできないことがあるので、指を離した瞬間（pointerup）に行う
  document.addEventListener(
    "pointerup",
    (ev) => {
      if (document.fullscreenElement || declined()) return;
      if ((ev.target as Element | null)?.closest?.(".fsToggle")) return;
      enter();
    },
    true,
  );
  document.addEventListener("fullscreenchange", () => {
    // 「戻る」の操作などで全画面をやめたときは、このタブでは勝手に戻さない
    if (!document.fullscreenElement && !exitingByButton) setDeclined(true);
    exitingByButton = false;
    updateButtons();
  });
}
