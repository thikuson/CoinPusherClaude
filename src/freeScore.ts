// フリーモードの得点の表示（手持ち・獲得・台の上・サイド落ち）

import { MAX_COINS } from "./freeConfig";
import { coins } from "./freeLauncher";
import { free } from "./freeState";

// ---------------------------------------------------------------
// 得点表示
// ---------------------------------------------------------------
export const creditEl = document.getElementById("credit")!;

/**
 * いま使える手持ちの枚数（画面に出している枚数）。
 * 獲得したコインは光の軌跡が表示に届いてから手持ちに数えるので、飛んでいる途中の分はまだ使えない。
 * これを引かずに使えるようにすると、飛んでいる分を先に使ってしまい、表示がマイナスになることがある
 */
export function usableCredit(): number {
  return free.credit - free.gainInFlight;
}
export const wonEl = document.getElementById("won")!;
const onTableEl = document.getElementById("onTable")!;
const onTableItemEl = document.getElementById("onTableItem")!;
export const sideEl = document.getElementById("side")!;
export function updateHud(): void {
  // 光の軌跡が飛んでいる途中のコインは、着いたときに数字へ反映する
  creditEl.textContent = String(usableCredit());
  wonEl.textContent = String(free.won - free.gainInFlight);
  // 上限（MAX_COINS）に達している間は「MAX」と出す（投入と払い出しが止まっていることがわかるように）。
  // 1 枚でも減ったら、すぐに枚数の表示に戻す
  const full = coins.length >= MAX_COINS;
  onTableEl.textContent = full ? "MAX" : String(coins.length);
  onTableItemEl.classList.toggle("max", full);
  sideEl.textContent = String(free.sideLost - free.sideInFlight);
}
