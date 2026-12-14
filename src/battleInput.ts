// バトルモードの人の操作（マウス・タッチ・キーボード）と、デバッグのキー

import * as THREE from "three";
import { unlockAudio } from "./sound";
import { acceptsBoardPointer, createTouchPad } from "./touchPad";
import { DEBUG, DEMO, HUMANS, LIVE, PUSHER_TOP, SP_MAX } from "./battleConfig";
import { alive, bs, controller, isHuman, liveTwoNow, teamOf, whoLabel } from "./battleState";
import { AIM_KEY_SPEED, AIM_NUDGE, type Launcher, MAX_AIM, MIN_AIM, camera, renderer } from "./battleBoard";
import { canEndTurn, finishInput, requestDrop, useSkill } from "./battleTurn";
import { hideHandoff, setPaused, showToast, toggleFast, toggleGuide, toggleSound } from "./battleHud";

// ---------------------------------------------------------------
// 操作（人。1 台の端末を交代で使うので、どの人も同じ操作で、番の人の投入機を動かす）
//   マウス・タッチ：台の上を指すと投入機がその方向を向き、押すと 1 枚投入
//   キーボード：↑← / ↓→ で向きを変え、スペース・エンターで投入。E でターン終了、S でスキル
// ---------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -PUSHER_TOP);
const pointer = new THREE.Vector2();
const hitPoint = new THREE.Vector3();

/**
 * いま操作している人が向きを変えられる投入機（その人のチームの投入機。なければ null）。
 * 同じチームの CPU（バディ）が使っている最中は、向きを変えられない
 */
export function aimLauncher(): Launcher | null {
  if (!bs.launchers) return null;
  const c = controller();
  if (c < 0) return null;
  const team = teamOf(c);
  if (bs.owner >= 0 && bs.owner !== c && teamOf(bs.owner) === team && (bs.phase === "turn" || bs.phase === "settle")) return null;
  return bs.launchers[team];
}

/**
 * 同時モードで、人が 2 人で遊ぶ設定か（1 台の端末で同時に操作する。番の交代はない）。
 * 2 人の試合（liveTwoNow）では、キーボードを左右に分け（左の人：A・D・W・S、右の人：←・→・↑・↓）、
 * スマホの操作ボタンも左右に 2 組出す。人と CPU の試合では、1 人用の操作にする
 */
const LIVE_TWO = LIVE && HUMANS === 2 && !DEMO;

/** 人の番なら、その人の投入機からコインを 1 枚投入する（同時モードでは、いま操作している人） */
function humanDrop(): void {
  if (LIVE) {
    if (isHuman(controller())) requestDrop(controller());
    return;
  }
  if (isHuman(bs.owner)) requestDrop(bs.owner);
}

/** 人の番なら、その人のスキルを使う（同時モードでは、いま操作している人） */
export function humanSkill(): void {
  if (LIVE) {
    if (isHuman(controller())) useSkill(controller());
    return;
  }
  if (isHuman(bs.owner)) useSkill(bs.owner);
}

/** 同時モードの 2 人用のキー（キーの名前 → 選手の番号（左の人が 0、右の人が 1）と、することと、向きを変える向き） */
const LIVE_KEYS: Record<string, { side: number; act: "aim" | "drop" | "skill"; dir?: number }> = {
  // 左の人（左の投入機）：A でコインが左へ、D で右へ行く向きにする
  KeyA: { side: 0, act: "aim", dir: 1 },
  KeyD: { side: 0, act: "aim", dir: -1 },
  KeyW: { side: 0, act: "drop" },
  Space: { side: 0, act: "drop" },
  KeyS: { side: 0, act: "skill" },
  // 右の人（右の投入機）：右の投入機は左右が逆なので、← で向きを小さく、→ で大きくする
  ArrowLeft: { side: 1, act: "aim", dir: -1 },
  ArrowRight: { side: 1, act: "aim", dir: 1 },
  ArrowUp: { side: 1, act: "drop" },
  Enter: { side: 1, act: "drop" },
  NumpadEnter: { side: 1, act: "drop" },
  ArrowDown: { side: 1, act: "skill" },
};

/** 同時モードの 2 人用のキーを処理する（処理したら true） */
function liveTwoKey(ev: KeyboardEvent): boolean {
  const k = LIVE_KEYS[ev.code];
  if (!k) return false;
  ev.preventDefault();
  if (ev.repeat) return true;
  if (k.act === "aim") {
    keys.add(ev.code);
    const l = bs.launchers[k.side];
    l.setAim(l.targetAim + k.dir! * AIM_NUDGE);
  } else if (k.act === "drop") requestDrop(k.side);
  else useSkill(k.side);
  return true;
}

function aimByPointer(ev: PointerEvent): void {
  const l = aimLauncher();
  if (!l || bs.koBlend > 0.05) return;
  pointer.set((ev.clientX / window.innerWidth) * 2 - 1, -(ev.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  if (!raycaster.ray.intersectPlane(aimPlane, hitPoint)) return;
  // 右の投入機は、左の投入機を左右に裏返した向きで数える（setAim を参照）
  const dx = (hitPoint.x - l.pivot.x) * (l.side === 0 ? 1 : -1);
  const dz = hitPoint.z - l.pivot.z;
  l.setAim(Math.atan2(-dz, Math.max(dx, 0.01)));
}

function inputEnabled(): boolean {
  if (DEMO) return false; // デモでは、マウス・タッチの操作を受け付けない
  return bs.phase !== "select" && bs.phase !== "bracket" && bs.phase !== "over" && !bs.paused;
}

// スマホ・タブレットでは、台のタップ・なぞりでは操作せず、画面の「↑」「↓」「投入」ボタンで操作する（touchPad.ts）
renderer.domElement.addEventListener("pointerdown", (ev) => {
  unlockAudio();
  if (!inputEnabled() || !acceptsBoardPointer(ev)) return;
  aimByPointer(ev);
  humanDrop();
});
window.addEventListener("pointermove", (ev) => {
  if (inputEnabled() && acceptsBoardPointer(ev)) aimByPointer(ev);
});

export const keys = new Set<string>();
const KEY_TURN: Record<string, number> = { ArrowUp: 1, ArrowLeft: 1, ArrowDown: -1, ArrowRight: -1 };
const HANDLED_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "Enter", "NumpadEnter"]);
window.addEventListener("keydown", (ev) => {
  if (bs.phase === "select" || bs.phase === "bracket" || bs.phase === "over") return;
  if (ev.code === "KeyP") {
    if (!ev.repeat) setPaused(!bs.paused);
    return;
  }
  if (ev.code === "KeyM") {
    unlockAudio();
    if (!ev.repeat) toggleSound();
    return;
  }
  if (ev.code === "KeyF") {
    if (!ev.repeat) toggleFast();
    return;
  }
  if (ev.code === "KeyG") {
    if (!ev.repeat) toggleGuide();
    return;
  }
  // デモでは、一時停止と音のキーだけを受け付ける（矢印キーなどでページが動かないようにだけしておく）
  if (bs.paused || DEMO) {
    if (HANDLED_KEYS.has(ev.code)) ev.preventDefault();
    unlockAudio();
    return;
  }
  unlockAudio();
  // 交代の確認：スペース・エンターで開始する（そのキーでは、コインを投入しない）
  if (bs.waitingHandoff && (ev.code === "Space" || ev.code === "Enter" || ev.code === "NumpadEnter")) {
    ev.preventDefault();
    if (!ev.repeat) hideHandoff();
    return;
  }
  // デバッグ：確かめるまでに時間のかかる状態を、数字キーですぐに作る（1：全員の HP を 20、2：全員の SP を最大）
  if (DEBUG && /^(Digit|Numpad)[12]$/.test(ev.code)) {
    if (!ev.repeat) debugKey(ev.code.slice(-1) === "1" ? "hp" : "sp");
    return;
  }
  if (liveTwoNow() && liveTwoKey(ev)) return;
  if (ev.code === "KeyE") {
    if (!ev.repeat && canEndTurn()) finishInput("end");
    return;
  }
  if (ev.code === "KeyS") {
    if (!ev.repeat) humanSkill();
    return;
  }
  if (!HANDLED_KEYS.has(ev.code)) return;
  ev.preventDefault();
  if (ev.repeat) return;
  keys.add(ev.code);
  const turn = KEY_TURN[ev.code];
  const l = aimLauncher();
  if (turn && l) l.setAim(l.targetAim + turn * AIM_NUDGE);
  if (ev.code === "Space" || ev.code === "Enter" || ev.code === "NumpadEnter") humanDrop();
});
window.addEventListener("keyup", (ev) => keys.delete(ev.code));
window.addEventListener("blur", () => keys.clear());

const DEBUG_HP = 20; // デバッグの 1 キーで、全員の HP をこの値にする
/** デバッグ用の数字キーの処理。戦える選手の全員（ダブルスでは 4 人）を対象にする */
function debugKey(kind: "hp" | "sp"): void {
  // 勝負がついたあと（KO の演出の途中も含む）は変えない。キーの受け付けでも止めているが、念のためここでも確かめる
  if (bs.phase === "over" || !bs.fighters) return;
  for (const f of bs.fighters) {
    if (!alive(f.idx)) continue;
    if (kind === "hp") {
      // 早く決着をつけるためなので、HP が 20 より少ないときは増やさない
      f.hp = Math.min(f.hp, DEBUG_HP);
      bs.screen.setHp(f.idx, f.hp);
    } else {
      f.sp = SP_MAX;
    }
  }
  // 上と下の段の表示（HP・SP のバー、「SP」の光、スキルのボタン）は、updateUi が次のフレームで変化を見つけて描き直す
  showToast(kind === "hp" ? `デバッグ：全員の HP を ${DEBUG_HP} にしました` : "デバッグ：全員の SP を最大にしました");
}

// スマホ・タブレット用の「↑」「↓」「投入」ボタン（タッチ操作の端末だけに出す。PC では style.css で隠す）。
// 試合の間だけ出す（キャラ選択・トーナメント表の間は隠す。updateTouchPad を参照）
const touchPadEl = DEMO
  ? null
  : LIVE_TWO
    ? livePad(0)
    : createTouchPad({
        keys,
        enabled: inputEnabled,
        nudge: (dir) => {
          const l = aimLauncher();
          if (l) l.setAim(l.targetAim + dir * AIM_NUDGE);
        },
        drop: humanDrop,
        onPress: unlockAudio,
        slide: (pos) => {
          const l = aimLauncher();
          if (l) l.setAim(aimOfSlider(l, pos));
        },
      });
/** 同時モードで 2 人が遊ぶときの、2P の操作ボタン（1P の分は touchPadEl） */
const touchPadEl2 = LIVE_TWO ? livePad(1) : null;

/** 同時モードの 2 人用の操作ボタン（side の人の投入機だけを動かす。1P は画面の左、2P は右に置く） */
function livePad(side: 0 | 1): HTMLElement {
  return createTouchPad({
    keys,
    enabled: inputEnabled,
    nudge: (dir) => {
      const l = bs.launchers?.[side];
      if (l) l.setAim(l.targetAim + dir * AIM_NUDGE);
    },
    drop: () => requestDrop(side),
    onPress: unlockAudio,
    slide: (pos) => {
      const l = bs.launchers?.[side];
      if (l) l.setAim(aimOfSlider(l, pos));
    },
    className: `livePad p${side}`,
    codes: side === 0 ? ["P1Up", "P1Down"] : ["P2Up", "P2Down"],
  });
}

/**
 * スライダーの位置（0：左端〜1：右端）を投入機の向きに直す。コインが台に落ちる左右の位置と、
 * 指の左右の位置がそろうようにする（左の投入機は向きが大きいほど左へ、右の投入機は小さいほど左へ落ちる）
 */
function aimOfSlider(l: Launcher, pos: number): number {
  const t = l.side === 0 ? 1 - pos : pos;
  return MIN_AIM + t * (MAX_AIM - MIN_AIM);
}
/** 投入機の向きを、スライダーの位置（0〜1）に直す（aimOfSlider の逆） */
function sliderOfAim(l: Launcher, aim: number): number {
  const t = (aim - MIN_AIM) / (MAX_AIM - MIN_AIM);
  return l.side === 0 ? 1 - t : t;
}
/** 操作ボタンの表示を、いまの段階に合わせる（毎フレーム） */
export function updateTouchPad(): void {
  if (!touchPadEl) return;
  if (LIVE_TWO) {
    const two = liveTwoNow();
    updateLivePad(touchPadEl, 0, two);
    updateLivePad(touchPadEl2!, 1, two);
    return;
  }
  touchPadEl.classList.toggle("hidden", bs.phase === "select" || bs.phase === "bracket" || bs.phase === "over");
  // 人の番でないときは、押せないことがわかるよう暗くする
  const active = LIVE ? bs.phase === "live" : bs.phase === "turn" && isHuman(bs.owner);
  touchPadEl.classList.toggle("idle", !(active && !bs.paused));
  // スライダーのつまみを、いま操作している人の投入機の向きに合わせる（↑↓ キーや、番の前に向けた分も映す）
  const knob = touchPadEl.querySelector<HTMLElement>(".aimSlider .knob");
  const l = aimLauncher() ?? (bs.launchers && bs.owner >= 0 ? bs.launchers[teamOf(bs.owner)] : null);
  if (knob && l) {
    const left = `calc(14px + (100% - 28px) * ${sliderOfAim(l, l.targetAim).toFixed(4)})`;
    if (knob.style.left !== left) knob.style.left = left;
  }
  // 人が 2 人以上のときは、いま操作している人の番号を「投入」に添え、そのチームの色にする
  if (HUMANS > 1) {
    const c = controller();
    const label = c >= 0 ? `${whoLabel(c)} 投入` : "投入";
    const drop = touchPadEl.querySelector<HTMLElement>(".drop")!;
    if (drop.textContent !== label) drop.textContent = label;
    touchPadEl.classList.toggle("team1", c >= 0 && teamOf(c) === 1);
  }
}
/** 同時モードの 2 人用の操作ボタンの表示を、いまの段階に合わせる（毎フレーム） */
function updateLivePad(el: HTMLElement, side: 0 | 1, two: boolean): void {
  // 人と CPU の試合では、人の側のボタンだけを、1 人用と同じ大きさで出す
  const mine = !!bs.fighters && isHuman(side);
  el.classList.toggle("hidden", bs.phase === "select" || bs.phase === "bracket" || bs.phase === "over" || !mine);
  el.classList.toggle("solo", !two);
  el.classList.toggle("idle", !(bs.phase === "live" && !bs.paused));
  el.classList.toggle("team1", side === 1);
  const knob = el.querySelector<HTMLElement>(".aimSlider .knob");
  const l = bs.launchers?.[side];
  if (knob && l) {
    const left = `calc(14px + (100% - 28px) * ${sliderOfAim(l, l.targetAim).toFixed(4)})`;
    if (knob.style.left !== left) knob.style.left = left;
  }
  const drop = el.querySelector<HTMLElement>(".drop")!;
  const label = mine ? `${whoLabel(side)} 投入` : "投入";
  if (drop.textContent !== label) drop.textContent = label;
}
// 画面のボタンにフォーカスを残さない（スペースキーで投入したときに、ボタンまで押されないように）
document.addEventListener("pointerdown", (ev) => {
  if ((ev.target as Element | null)?.closest?.("button")) ev.preventDefault();
});

export function applyKeyTurn(dt: number): void {
  if (liveTwoNow()) {
    // 同時モードの 2 人：1P は A・D（とボタンの ↑・↓）、2P は ←・→（とボタンの ↑・↓）で、それぞれの投入機を回す
    if (!bs.launchers) return;
    const held = (...codes: string[]) => (codes.some((c) => keys.has(c)) ? 1 : 0);
    const dirs = [held("KeyA", "P1Up") - held("KeyD", "P1Down"), held("ArrowRight", "P2Up") - held("ArrowLeft", "P2Down")];
    dirs.forEach((d, side) => {
      const l = bs.launchers[side];
      if (d !== 0) l.setAim(l.targetAim + d * AIM_KEY_SPEED * dt);
    });
    return;
  }
  const up = keys.has("ArrowUp") || keys.has("ArrowLeft");
  const down = keys.has("ArrowDown") || keys.has("ArrowRight");
  const dir = (up ? 1 : 0) - (down ? 1 : 0);
  const l = dir !== 0 ? aimLauncher() : null;
  if (l) l.setAim(l.targetAim + dir * AIM_KEY_SPEED * dt);
}
