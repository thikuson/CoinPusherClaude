// フリーモードの操作（マウス・キーボード）と、デモモードの自動操作

import * as THREE from "three";
import { playChecker, unlockAudio } from "./sound";
import { acceptsBoardPointer } from "./touchPad";
import { CHECKER_POINTS, DEBUG_MODE, DEMO_MODE, PUSHER_TOP } from "./freeConfig";
import { camera, renderer, slot } from "./freeBoard";
import { jpCamBlend, onChecker } from "./freePayout";
import { AIM_KEY_SPEED, AIM_NUDGE, MAX_AIM, MIN_AIM, launcher, launcherTargetAim, setLauncherAim } from "./freeLauncher";
import { usableCredit } from "./freeScore";
import { startDebugGrand, startDebugSweep, startDebugWave, startSweep, sweepCost } from "./freeSweep";
import { paused, setPaused, toggleSound } from "./freeHud";
import { free } from "./freeState";

// ---------------------------------------------------------------
// マウス操作
//   台の上を指すと、投入機がその点を狙う角度に向く（12〜72 度の範囲）。
//   1 回クリックするごとに、コインを 1 枚投入する。
// ---------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -PUSHER_TOP);
const pointer = new THREE.Vector2();
const hitPoint = new THREE.Vector3();

function aimByPointer(ev: PointerEvent): void {
  // カメラが JP の皿へ寄っている間は、指した点が台の上と対応しないので狙いを変えない
  if (jpCamBlend > 0.05) return;
  pointer.set((ev.clientX / window.innerWidth) * 2 - 1, -(ev.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  if (!raycaster.ray.intersectPlane(aimPlane, hitPoint)) return;
  const dx = hitPoint.x - launcher.pivot.x;
  const dz = hitPoint.z - launcher.pivot.z;
  setLauncherAim(Math.atan2(-dz, Math.max(dx, 0.01)));
}

/** いま投入機を操作できるか（デモモード・タイトル画面・一時停止中・コンティニューの確認中とゲームオーバーの後はできない） */
export function canOperate(): boolean {
  return !DEMO_MODE && free.gameStarted && !paused && !free.halted;
}

// スマホ・タブレットでは、台のタップ・なぞりでは操作せず、画面の「↑」「↓」「投入」ボタンで操作する（touchPad.ts）
renderer.domElement.addEventListener("pointerdown", (ev) => {
  unlockAudio();
  if (!canOperate() || !acceptsBoardPointer(ev)) return;
  aimByPointer(ev);
  launcher.drop();
});
window.addEventListener("pointermove", (ev) => {
  if (canOperate() && acceptsBoardPointer(ev)) aimByPointer(ev);
});

// ---------------------------------------------------------------
// キーボード操作
//   ↑ / ←：投入機が奥（画面の上）の方へ向く（最大 72 度）
//   ↓ / →：投入機が手前の方へ戻る（最小 12 度）
//   スペース / エンター：コインを 1 枚投入する
// ---------------------------------------------------------------
export const keys = new Set<string>();
const KEY_TURN: Record<string, number> = { ArrowUp: 1, ArrowLeft: 1, ArrowDown: -1, ArrowRight: -1 };
const HANDLED_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "Enter", "NumpadEnter"]);

window.addEventListener("keydown", (ev) => {
  if (!free.gameStarted) return; // タイトル画面の間は受け付けない
  if (free.halted) return; // コンティニューの確認中とゲームオーバーの後は受け付けない
  // P：一時停止と再開、M：音の ON/OFF（どちらもデモモードや一時停止中でも使える）
  if (ev.code === "KeyP") {
    if (!ev.repeat) setPaused(!paused);
    return;
  }
  if (ev.code === "KeyM") {
    unlockAudio();
    if (!ev.repeat) toggleSound();
    return;
  }
  if (paused) {
    if (HANDLED_KEYS.has(ev.code)) ev.preventDefault();
    return;
  }
  // デバッグモード：確かめるまでに時間のかかる効果を、数字キーですぐに起こす
  //   1：777、2：ゴールドラッシュ、3：ビッグウェーブ、4：ゴッド・ストーム
  if (DEBUG_MODE && /^(Digit|Numpad)[234]$/.test(ev.code)) {
    unlockAudio();
    if (ev.repeat || free.halted) return;
    const n = ev.code.slice(-1);
    if (n === "2") startDebugSweep();
    else if (n === "3") startDebugWave();
    else startDebugGrand();
    return;
  }
  // 1：コインがチェッカーを 5 枚通ったのと同じ扱いにする
  // （獲得と手持ちが 5 枚増え、スロットが 1 回分たまる）。次に回るスロットは必ず 777 がそろう
  if (DEBUG_MODE && (ev.code === "Digit1" || ev.code === "Numpad1")) {
    unlockAudio();
    if (ev.repeat) return;
    slot.forceNext(0);
    free.checkerFlash = 1.0;
    playChecker();
    for (let i = 0; i < CHECKER_POINTS; i++) {
      free.won++;
      free.credit++;
      onChecker();
    }
    return;
  }
  if (DEMO_MODE) {
    // デモモードでは操作を受け付けない（矢印キーなどでページが動かないようにだけしておく）
    if (HANDLED_KEYS.has(ev.code)) ev.preventDefault();
    unlockAudio();
    return;
  }
  // S：スロットの目押し（回り始めに保留を 1 つ使って切り替え、目押し中はリールを止める）
  if (ev.code === "KeyS") {
    unlockAudio();
    if (!ev.repeat) slot.pressStop();
    return;
  }
  // G：ゴールドラッシュする
  if (ev.code === "KeyG") {
    unlockAudio();
    if (!ev.repeat) startSweep();
    return;
  }
  if (!HANDLED_KEYS.has(ev.code)) return;
  ev.preventDefault();
  unlockAudio();
  if (ev.repeat) return; // 押しっぱなしの自動連打は無視する
  keys.add(ev.code);
  const turn = KEY_TURN[ev.code];
  // 1 回押すごとに少し回す（押し続けた分は applyKeyTurn で回す）
  if (turn) setLauncherAim(launcherTargetAim + turn * AIM_NUDGE);
  if (ev.code === "Space" || ev.code === "Enter" || ev.code === "NumpadEnter") launcher.drop();
});
window.addEventListener("keyup", (ev) => keys.delete(ev.code));

// 画面のボタンを押しても、ボタンにフォーカスを残さない。
// 残ると、あとでスペース・エンターキーでコインを投入したときに、そのボタンも押されてしまう
document.addEventListener("pointerdown", (ev) => {
  if ((ev.target as Element | null)?.closest?.("button.gameUi, .gameUi button")) ev.preventDefault();
});
window.addEventListener("blur", () => keys.clear());

// ---------------------------------------------------------------
// デモモード（URL の末尾に ?demo）
//   投入機の向きとコインの投入を自動で行う。手持ちが 0 枚の間は投入を休み、獲得で増えたら続ける。
// ---------------------------------------------------------------
const DEMO_DROP_INTERVAL = 0.45; // コインを投入する間隔（秒）
const DEMO_SWING_PERIOD = 9; // 投入機が端から端へ行って戻ってくるまでの秒数
let demoTime = 0;
let demoDropTimer = 0;
const demoEl = document.createElement("div");
demoEl.id = "modeBadge";

if (DEMO_MODE) {
  demoEl.textContent = "デモ";
  document.body.appendChild(demoEl);
} else if (DEBUG_MODE) {
  demoEl.innerHTML = "デバッグ<small>1：777　2：ゴールドラッシュ　3：ビッグウェーブ　4：ゴッド・ストーム</small>";
  demoEl.classList.add("debug");
  document.body.appendChild(demoEl);
}

/** デモモードの自動操作（毎フレーム） */
export function updateDemo(dt: number): void {
  if (!DEMO_MODE) return;
  // 手持ちが 0 枚の間は投入を休む。コインを獲得して手持ちが増えたら、そのまま続ける
  // （右上の「デモ」の表示は変えない）
  if (usableCredit() <= 0) return;
  demoTime += dt;
  // 手持ちに余裕ができたら、ゴールドラッシュも使ってみせる
  if (usableCredit() - launcher.pending >= sweepCost() + 100) startSweep();
  // 投入機をゆっくり左右（奥と手前）に振る
  const s = 0.5 - 0.5 * Math.cos((demoTime / DEMO_SWING_PERIOD) * Math.PI * 2);
  setLauncherAim(MIN_AIM + (MAX_AIM - MIN_AIM) * s);
  demoDropTimer -= dt;
  if (demoDropTimer <= 0) {
    demoDropTimer = DEMO_DROP_INTERVAL;
    launcher.drop();
  }
}

/** ↑← / ↓→ を押し続けている間、投入機の向きを変える */
export function applyKeyTurn(dt: number): void {
  const up = keys.has("ArrowUp") || keys.has("ArrowLeft");
  const down = keys.has("ArrowDown") || keys.has("ArrowRight");
  const dir = (up ? 1 : 0) - (down ? 1 : 0);
  if (dir !== 0) setLauncherAim(launcherTargetAim + dir * AIM_KEY_SPEED * dt);
}
