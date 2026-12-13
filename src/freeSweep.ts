// フリーモードのゴールドラッシュ・ビッグウェーブ・ゴッド・ストーム

import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import { playFanfare, playJackpot, playSweep, unlockAudio } from "./sound";
import { PAYOUTS } from "./slot";
import { CLEAR_LEVEL, DEMO_MODE, FRONT_Z, MAX_BONUS_ITEMS, PUSHER_TOP, STEP, SWEEP_BASE_COST, SWEEP_END_Z, SWEEP_FADE, SWEEP_HALF, SWEEP_SPEED, SWEEP_START_Z, WAVE_EVERY } from "./freeConfig";
import { pusherFrontZ, scene, slot, wallX, world } from "./freeBoard";
import { appliedHard, applyStage, levelOf } from "./freeStage";
import { JP_RANKS, jpSeen, slotSeen } from "./freePayout";
import { BONUS_UNLOCKS, BonusItem, SPECIAL_KIND, bonusItems, pickBonusKind, unlockedKinds } from "./freeBonus";
import { launcher } from "./freeLauncher";
import { usableCredit } from "./freeScore";
import { paused } from "./freeHud";
import { CLEAR_DIALOG_DELAY } from "./freeEnd";
import { free } from "./freeState";

// ---------------------------------------------------------------
// ゴールドラッシュ：手持ちのコインを使い、光るバーで上の段（プッシャーの上）のコインを
// 下の段へまとめて押し出す。必要な枚数は 1 回ごとに 500 枚ずつ増える。
// 終わるたびに、ボーナス物がランダムに 1 つ増え、払い出し枚数が 20% 上がり、ステージが上がる
// ---------------------------------------------------------------
export const SWEEP_NAME = "ゴールドラッシュ"; // 画面に出す名前（ここを変えれば呼び名をまとめて変えられる）
/** ゴールドラッシュの進み具合（null なら動いていない） */
// grand が true のときは、全段一掃（ゴッド・ストーム）の前半（上の段を押し出す部分）として動かす
// debug が true のときは、デバッグ用（2 キー）として動かす（手持ちを使わず、レベルも上がらない）
export let sweep: { body: RAPIER.RigidBody; time: number; grand: boolean; debug?: boolean } | null = null;
// 光って見えるよう、照明の影響を受けない材質にする
const sweepMat = new THREE.MeshBasicMaterial({ color: 0xff8a20, transparent: true, opacity: 0, toneMapped: false });
const sweepMesh = new THREE.Mesh(new THREE.BoxGeometry(...SWEEP_HALF.map((v) => v * 2) as [number, number, number]), sweepMat);
sweepMesh.visible = false;
scene.add(sweepMesh);
const SWEEP_Y = PUSHER_TOP + 0.02 + SWEEP_HALF[1]; // バーの中心の高さ（下面がプッシャーの上面すれすれ）
const SWEEP_MOVE_TIME = (SWEEP_END_Z - SWEEP_START_Z) / SWEEP_SPEED;

/** 次のゴールドラッシュに必要な枚数 */
export function sweepCost(): number {
  return SWEEP_BASE_COST * (free.sweepCount + 1);
}

/** いまゴールドラッシュできるか（投入待ちのコインの分は、もう使ったものとして数える） */
function canSweep(): boolean {
  return free.gameStarted && !paused && !free.halted && !sweep && !wave && !grandActive && usableCredit() - launcher.pending >= sweepCost();
}

/** ゴールドラッシュを始める */
export function startSweep(): void {
  if (!canSweep()) return;
  free.credit -= sweepCost();
  free.sweepCount++;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, SWEEP_Y, SWEEP_START_Z),
  );
  // コインがバーに乗り上げにくいよう、摩擦は小さくする
  world.createCollider(RAPIER.ColliderDesc.cuboid(...SWEEP_HALF).setFriction(0.05), body);
  sweep = { body, time: 0, grand: false };
  sweepMesh.visible = true;
  slot.announce(`${SWEEP_NAME}！`, `${free.sweepCount} 回目`, 2.5);
  playSweep();
  updateSweepButton();
}

/** デバッグ用（2 キー）のゴールドラッシュ。手持ちを使わず、レベルも上げずに、上の段を押し出すだけ */
export function startDebugSweep(): void {
  if (debugEventBusy()) return;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, SWEEP_Y, SWEEP_START_Z),
  );
  world.createCollider(RAPIER.ColliderDesc.cuboid(...SWEEP_HALF).setFriction(0.05), body);
  sweep = { body, time: 0, grand: false, debug: true };
  sweepMesh.visible = true;
  slot.announce(`${SWEEP_NAME}！`, "デバッグ（レベルは上がりません）", 2.5);
  playSweep();
  updateSweepButton();
}

/** デバッグ用のキーで一掃を始められない状態か（ほかの一掃の途中など） */
function debugEventBusy(): boolean {
  return !free.gameStarted || free.halted || !!sweep || !!wave || grandActive;
}

/** ゴールドラッシュのバーを動かす（物理の 1 ステップごと） */
export function stepSweep(): void {
  if (!sweep) return;
  sweep.time += STEP;
  // 現れてから少し待ち、なめらかに加速・減速しながら手前へ進む
  const u = THREE.MathUtils.clamp((sweep.time - SWEEP_FADE) / SWEEP_MOVE_TIME, 0, 1);
  const k = u * u * (3 - 2 * u);
  sweep.body.setNextKinematicTranslation({ x: 0, y: SWEEP_Y, z: SWEEP_START_Z + (SWEEP_END_Z - SWEEP_START_Z) * k });
  if (sweep.time >= SWEEP_FADE * 2 + SWEEP_MOVE_TIME) {
    world.removeRigidBody(sweep.body);
    const grand = sweep.grand;
    const debug = sweep.debug ?? false;
    sweep = null;
    sweepMesh.visible = false;
    if (grand) {
      // 全段一掃の後半：続けて下の段のバーを出す（レベルは上がらない）
      startWave(0, true);
      return;
    }
    if (debug) {
      updateSweepButton();
      return;
    }
    const added = addBonusItem();
    const hardBefore = appliedHard;
    applyStage();
    const level = levelOf(free.sweepCount);
    // レベルが上がったこと・ボーナス物が増えたこと・台が変わったことをまとめて知らせる
    const items = added ? `・${added}が増えた` : "";
    if (level === CLEAR_LEVEL && !free.cleared) {
      // クリア：お知らせの後、少し待ってからクリアの画面を出す
      slot.announce(`LEVEL ${level}　CLEAR!`, `台が金色になった${items}`, 3.5);
      free.cleared = true;
      free.clearDelay = CLEAR_DIALOG_DELAY;
      playJackpot();
    } else {
      const sub =
        level <= CLEAR_LEVEL
          ? `払い出しアップ・台が変化${items}`
          : `${appliedHard !== hardBefore ? "台が厳しくなった" : "払い出しはそのまま"}${items}`;
      slot.announce(`LEVEL ${level}`, sub, 3.5);
      playFanfare();
    }
    updateSweepButton();
  }
}

/** バーの見た目を物理に合わせる（毎フレーム） */
export function syncSweepMesh(): void {
  if (!sweep) return;
  const t = sweep.body.translation();
  sweepMesh.position.set(t.x, t.y, t.z);
  // 最初と最後の SWEEP_FADE 秒で、現れたり消えたりする
  const total = SWEEP_FADE * 2 + SWEEP_MOVE_TIME;
  const a = Math.min(1, sweep.time / SWEEP_FADE, (total - sweep.time) / SWEEP_FADE);
  sweepMat.opacity = 0.85 * Math.max(0, a);
  // 明るさを細かく脈打たせる
  if (sweep.grand) setGrandColor(sweepMat, sweep.time);
  else sweepMat.color.setHex(0xff8a20).multiplyScalar(1.3 + 0.5 * Math.sin(sweep.time * 20));
}

// ---------------------------------------------------------------
// ビッグウェーブ：獲得が 5,000 枚に達するごとに 1 回起きるイベント。
// 光る青いバーが下の段をプッシャーの前から手前の端まで進み、下の段のコインをまとめて受け皿へ押し出す
// （ゴールドラッシュは上の段から下の段へ押し出すが、こちらは下の段から受け皿へ押し出す）。
// 押し出されたコインは、ふつうに獲得（チェッカーを通ればポイント）になる。
// 途中でサイドの落とし口に落ちないよう、バーが動いている間は落とし口にふたをする
// ---------------------------------------------------------------
export const WAVE_NAME = "ビッグウェーブ"; // 画面に出す名前
const WAVE_SPEED = 2.0; // バーが進む速さ（1 秒あたり）
const WAVE_FADE = 0.6; // バーが現れる・消えるのにかかる秒数（現れる間にふたを閉める）
const WAVE_TAIL = 1.5; // バーが消えてから、押し出したコインが落ち切るのを待つ秒数（その後に枚数を知らせる）
const WAVE_HALF_H = 0.3; // バーの高さの半分
const WAVE_HALF_D = 0.12; // バーの奥行きの半分
const WAVE_Y = 0.02 + WAVE_HALF_H; // バーの中心の高さ（下面が台の上面すれすれ）
const WAVE_END_Z = FRONT_Z + 0.4; // バーが止まる位置（台の手前の端より先まで押し切る）

/** 獲得が won 枚のときの、次にビッグウェーブが起きる獲得枚数 */
export function waveTargetAfter(won: number): number {
  return (Math.floor(won / WAVE_EVERY) + 1) * WAVE_EVERY;
}
/** ビッグウェーブの進み具合（null なら起きていない） */
export let wave: {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  time: number;
  wonAtStart: number;
  startZ: number; // バーが現れた位置
  moveTime: number; // バーが手前の端まで進むのにかかる秒数
  grand: boolean; // 全段一掃（ゴッド・ストーム）の後半として動かしているか
} | null = null;
const waveMat = new THREE.MeshBasicMaterial({ color: 0x40d0ff, transparent: true, opacity: 0, toneMapped: false });
// 大きさ 1 の箱を、バーの幅に合わせて伸び縮みさせて使う
const waveMesh = new THREE.Mesh(new THREE.BoxGeometry(1, WAVE_HALF_H * 2, WAVE_HALF_D * 2), waveMat);
waveMesh.visible = false;
scene.add(waveMesh);

/** 奥行き z の位置でのバーの横幅の半分（斜めの壁に合わせて、手前ほど短くする） */
function waveHalfW(z: number): number {
  return wallX(z + WAVE_HALF_D) - 0.05;
}

/** 獲得が次の区切りに達したら、ビッグウェーブを始める（物理の 1 ステップごと） */
export function checkWave(): void {
  if (wave || sweep || grandActive || free.won - free.gainInFlight < free.nextWaveAt) return;
  const reached = free.nextWaveAt;
  free.nextWaveAt = waveTargetAfter(free.won - free.gainInFlight);
  startWave(reached);
}

/** ビッグウェーブを始める（reached は達した獲得枚数） */
export function startWave(reached: number, grand = false, debug = false): void {
  // バーはプッシャーの中（前面のすぐ奥）に出す。コインと重なった位置に出すと、
  // 重なりを解こうとしてコインが大きくはじき飛ばされるため
  const startZ = pusherFrontZ(free.pusherPhase) - WAVE_HALF_D - 0.03;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, WAVE_Y, startZ),
  );
  // コインがバーに乗り上げにくいよう、摩擦は小さくする
  const collider = world.createCollider(
    RAPIER.ColliderDesc.cuboid(waveHalfW(startZ), WAVE_HALF_H, WAVE_HALF_D).setFriction(0.05),
    body,
  );
  const moveTime = (WAVE_END_Z - startZ) / WAVE_SPEED;
  // 全段一掃の後半では、獲得枚数を前半の始まりから数える
  wave = { body, collider, time: 0, wonAtStart: grand ? grandWonAtStart : free.won, startZ, moveTime, grand };
  waveMesh.visible = true;
  if (debug) slot.announce(`${WAVE_NAME}！`, "デバッグ", 3);
  else if (!grand) slot.announce(`${WAVE_NAME}！`, `獲得 ${reached.toLocaleString()} 枚達成`, 3);
  playSweep();
  updateSweepButton();
}

/** デバッグ用（3 キー）のビッグウェーブ。獲得枚数に関係なく起こす（次に起きる獲得枚数は変えない） */
export function startDebugWave(): void {
  if (debugEventBusy()) return;
  startWave(0, false, true);
}

/** ビッグウェーブのバーを動かす（物理の 1 ステップごと） */
export function stepWave(): void {
  if (!wave) return;
  wave.time += STEP;
  // 現れてから少し待ち（その間にふたが閉まる）、なめらかに加速・減速しながら手前へ進む
  const u = THREE.MathUtils.clamp((wave.time - WAVE_FADE) / wave.moveTime, 0, 1);
  const k = u * u * (3 - 2 * u);
  const z = wave.startZ + (WAVE_END_Z - wave.startZ) * k;
  wave.body.setNextKinematicTranslation({ x: 0, y: WAVE_Y, z });
  wave.collider.setHalfExtents({ x: waveHalfW(z), y: WAVE_HALF_H, z: WAVE_HALF_D });
  const moveEnd = WAVE_FADE * 2 + wave.moveTime;
  if (wave.body.isEnabled() && wave.time >= moveEnd) {
    // バーを消し、押し出したコインが落ち切るのを待つ
    wave.body.setEnabled(false);
    waveMesh.visible = false;
  }
  if (wave.time >= moveEnd + WAVE_TAIL) {
    const n = free.won - wave.wonAtStart;
    world.removeRigidBody(wave.body);
    const grand = wave.grand;
    wave = null;
    if (grand) {
      grandActive = false;
      slot.announce(`${GRAND_NAME} 終了`, `台の上から ${n} 枚獲得！`, 4);
    } else {
      slot.announce(`${WAVE_NAME}終了`, `下の段から ${n} 枚獲得！`, 3);
    }
    playFanfare();
    updateSweepButton();
  }
}

/** バーの見た目を物理に合わせる（毎フレーム） */
export function syncWaveMesh(): void {
  if (!wave || !waveMesh.visible) return;
  const t = wave.body.translation();
  waveMesh.position.set(t.x, t.y, t.z);
  waveMesh.scale.x = waveHalfW(t.z) * 2;
  // 最初と最後の WAVE_FADE 秒で、現れたり消えたりする
  const total = WAVE_FADE * 2 + wave.moveTime;
  const a = Math.min(1, wave.time / WAVE_FADE, (total - wave.time) / WAVE_FADE);
  waveMat.opacity = 0.85 * Math.max(0, a);
  // 明るさを細かく脈打たせる
  if (wave.grand) setGrandColor(waveMat, wave.time);
  else waveMat.color.setHex(0x40d0ff).multiplyScalar(1.3 + 0.5 * Math.sin(wave.time * 20));
}

// ---------------------------------------------------------------
// ゴッド・ストーム（全段一掃）：ボーナス物・スロット・JP 抽選の「？？？」がすべて解放されたときに、
// 1 回だけ起きるイベント。ゴールドラッシュのバーで上の段のコインを下の段へ押し出し、
// 続けてビッグウェーブのバーで下の段のコインを受け皿へ押し出す（台の上のコインをすべて押し出す）。
// バーは虹色に光り、間はサイドの落とし口にふたをする。レベルは上がらない
// ---------------------------------------------------------------
export const GRAND_NAME = "ゴッド・ストーム"; // 画面に出す名前
export let grandActive = false; // 全段一掃の途中か
let grandWonAtStart = 0; // 全段一掃を始めたときの獲得枚数（終わったときに獲得した枚数を知らせる）

/** ボーナス物・スロット・JP 抽選の「？？？」がすべて解放されたか */
export function allRevealed(): boolean {
  return (
    BONUS_UNLOCKS.every((u) => unlockedKinds.has(u.name)) &&
    free.specialUnlocked &&
    PAYOUTS.every((_, i) => slotSeen.has(i)) &&
    JP_RANKS.every((r) => jpSeen.has(r)) &&
    jpSeen.has("JP")
  );
}

/** すべて解放されたら、全段一掃を始める（物理の 1 ステップごと）。ほかの一掃の途中なら終わるまで待つ */
export function checkGrand(): void {
  if (free.grandDone || sweep || wave || !allRevealed()) return;
  free.grandDone = true;
  startGrand();
}

/**
 * 全段一掃を始める（まず上の段のバーを出す）
 * @param debug デバッグ用（4 キー）か。「？？？」が残っていても起こし、解放もしない（本来の 1 回は残る）
 */
export function startGrand(debug = false): void {
  if (sweep || wave) return;
  grandActive = true;
  grandWonAtStart = free.won;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, SWEEP_Y, SWEEP_START_Z),
  );
  world.createCollider(RAPIER.ColliderDesc.cuboid(...SWEEP_HALF).setFriction(0.05), body);
  sweep = { body, time: 0, grand: true };
  sweepMesh.visible = true;
  slot.announce(`${GRAND_NAME}！！`, debug ? "デバッグ" : "すべての ？？？ を解放！ 台の上を一掃", 5);
  playJackpot();
  updateSweepButton();
}

/** デバッグ用（4 キー）のゴッド・ストーム */
export function startDebugGrand(): void {
  if (debugEventBusy()) return;
  startGrand(true);
}

/** 全段一掃のバーの色：虹色に回しながら、細かく脈打たせる */
function setGrandColor(mat: THREE.MeshBasicMaterial, time: number): void {
  mat.color.setHSL((time * 0.8) % 1, 1, 0.6).multiplyScalar(1.2 + 0.5 * Math.sin(time * 20));
}

/** ボーナス物をランダムに 1 つ増やす（払い出し口から落としてくる）。増えた物の名前を返す */
function addBonusItem(): string | null {
  // 特別なボーナス物は上限の数に含めない
  if (bonusItems.filter((b) => b.kind !== SPECIAL_KIND).length >= MAX_BONUS_ITEMS) return null;
  const kind = pickBonusKind();
  bonusItems.push(new BonusItem(kind, null));
  return kind.name;
}

// ゴールドラッシュのボタン（画面の右下）
const sweepBtn = document.createElement("button");
sweepBtn.id = "sweepBtn";
sweepBtn.className = "gameUi";
document.body.appendChild(sweepBtn);
sweepBtn.addEventListener("click", () => {
  unlockAudio();
  if (!DEMO_MODE) startSweep();
});
let sweepBtnState = "";
/** ボタンの表示を更新する（内容が変わったときだけ書き換える） */
export function updateSweepButton(): void {
  const enabled = canSweep() && !DEMO_MODE;
  const state = `${sweepCost()}|${enabled}|${!!sweep}|${grandActive}`;
  if (state === sweepBtnState) return;
  sweepBtnState = state;
  sweepBtn.disabled = !enabled;
  sweepBtn.innerHTML =
    `<span class="title">${grandActive ? GRAND_NAME : sweep ? `${SWEEP_NAME}中…` : SWEEP_NAME}</span>` +
    `<span class="cost">${sweepCost()} 枚</span>` +
    `<span class="count key">G キー</span>`;
}
