// フリーモードのレベル（ステージ）、フィーバー、王冠、サイドのふた

import * as THREE from "three";
import { playJackpot } from "./sound";
import { CHECKER_HALF_W_END, CHECKER_HALF_W_START, FEVER_MAX, FEVER_MULTIPLIER, FEVER_TIME, HARD_MAX, JP_BASE, JP_BASE_PER_STAGE, PUSHER_FRONT_MAX, PUSHER_FRONT_MAX_HARD, PUSHER_PERIOD_END, PUSHER_PERIOD_START, SPECIAL_UNLOCK_SEVENS, STAGE_MAX, STEP } from "./freeConfig";
import { COVER_MOVE_TIME, coverPos, feverCoverColor, frameMat, scene, setCheckerWidth, sideCovers, slot, syncCovers } from "./freeBoard";
import { BONUS_KINDS, BONUS_UNLOCKS, BonusItem, SPECIAL_KIND, bonusItems, unlockedKinds } from "./freeBonus";
import { grandActive, wave } from "./freeSweep";
import { free } from "./freeState";

/** ふたを開け閉めする（物理の 1 ステップごと）。フィーバー中は閉じ、終わったら開く */
export function stepCovers(): void {
  // フィーバー中と、ビッグウェーブ・全段一掃の間は閉じる
  const target = free.feverLeft > 0 || wave || grandActive ? 1 : 0;
  if (free.coverClose === target) return;
  const d = STEP / COVER_MOVE_TIME;
  free.coverClose = target > free.coverClose ? Math.min(1, free.coverClose + d) : Math.max(0, free.coverClose - d);
  const k = free.coverClose * free.coverClose * (3 - 2 * free.coverClose); // 動き始めと終わりをなめらかにする
  for (const c of sideCovers) {
    const p = coverPos(c.side, k);
    c.body.setNextKinematicTranslation({ x: p.x, y: c.body.translation().y, z: p.z });
  }
}

// ---------------------------------------------------------------
// ステージ：レベルが上がるたびに 1 つ上がる（LEVEL 10 で最終ステージ。そこでクリア）。
// 1 段ごとに、少しずつ次のように変わる
//   ・プッシャーが速くなる（1 往復 3.2 秒 → 2.6 秒）
//   ・チェッカーが広がる（幅 1.8 → 2.8）
//   ・JP の最初の枚数が増える（150 枚 → 420 枚）
//   ・台の枠と背景の色が変わる（赤 → 紫 → 青 → 緑 → 金）
// クリア後（エンドレス）は、レベルが上がるたびに台が厳しくなる（LEVEL 20 でいちばん厳しくなる）
//   ・チェッカーが狭くなる（幅 2.8 → 1.8）
//   ・プッシャーの押し出す距離が短くなる（2.0 → 1.4）
//   ・台の枠と背景の色が、金から暗い赤へ変わる
//   ・払い出しと JP の最初の枚数は、LEVEL 10 のまま増えない（ゴールドラッシュの必要枚数は増え続ける）
// ---------------------------------------------------------------
const BG_COLOR = scene.background as THREE.Color;

/**
 * 画面に出すレベル（ゴールドラッシュの回数 + 1。上限なく増え続ける）。
 * 台の見た目などの変化（ステージ）は LEVEL 24 で止まるが、
 * 払い出しはその後も増えるので、レベルは止めずに数え続ける
 */
export function levelOf(count: number): number {
  return count + 1;
}

/**
 * いまのステージ（台の変化の段階）。レベルが上がるたびに 1 つ上がる
 * （LEVEL 1 = 0、LEVEL 2 = 1 … LEVEL 10 = 9）。STAGE_MAX で止まる
 */
export function stageLevel(): number {
  return Math.min(free.sweepCount, STAGE_MAX);
}

/** クリア後に台が厳しくなった段階（LEVEL 10 まで = 0、LEVEL 11 = 1 … LEVEL 20 = 10）。HARD_MAX で止まる */
export function hardLevel(): number {
  return THREE.MathUtils.clamp(free.sweepCount - STAGE_MAX, 0, HARD_MAX);
}
let appliedStage = 0; // 最後に台へ反映したステージ（変わったかどうかの判断に使う）
export let appliedHard = 0; // 最後に台へ反映した、クリア後の厳しさの段階

/** JP が出た後に戻る枚数（ステージで増える） */
export function jpBase(): number {
  return JP_BASE + JP_BASE_PER_STAGE * stageLevel();
}

/** いまのステージに合わせて台を変える */
export function applyStage(): void {
  appliedStage = stageLevel();
  appliedHard = hardLevel();
  const t = appliedStage / STAGE_MAX;
  const h = appliedHard / HARD_MAX;
  free.pusherPeriod = THREE.MathUtils.lerp(PUSHER_PERIOD_START, PUSHER_PERIOD_END, t);
  // チェッカーはクリアまでは広がり、クリア後は狭くなっていく
  const checkerW = THREE.MathUtils.lerp(CHECKER_HALF_W_START, CHECKER_HALF_W_END, t);
  setCheckerWidth(THREE.MathUtils.lerp(checkerW, CHECKER_HALF_W_START, h));
  free.pusherFrontMaxTarget = THREE.MathUtils.lerp(PUSHER_FRONT_MAX, PUSHER_FRONT_MAX_HARD, h);
  // 色相を赤（0.96）から、紫・青・緑を通って金（0.13 + 1）へ少しずつ回す。
  // クリア後は、金（0.13）からだいだいを通って暗い赤（-0.02）へ戻していく
  const hue = (0.96 - t * 0.83 - h * 0.15 + 2) % 1;
  // HSL は画面に見える色（sRGB）として指定する
  frameMat.color.setHSL(hue, 0.5 + h * 0.2, 0.24 + t * 0.06 - h * 0.1, THREE.SRGBColorSpace);
  BG_COLOR.setHSL(hue, 0.25 + h * 0.15, 0.1 + t * 0.02 - h * 0.05, THREE.SRGBColorSpace);
  if (free.jpPool < jpBase()) free.jpPool = jpBase();
}

// ---------------------------------------------------------------
// フィーバー：777 がそろったときと JP が出たときに始まる 30 秒間。
// サイドの落とし口にふたがされ、払い出し（スロット・ボーナス物）が 2 倍になる（JP 抽選は 2 倍にしない）
// ---------------------------------------------------------------
const feverEl = document.createElement("div");
feverEl.id = "fever";
document.body.appendChild(feverEl);

export function feverMultiplier(): number {
  return free.feverLeft > 0 ? FEVER_MULTIPLIER : 1;
}

/** フィーバーを始める（フィーバー中なら延長する） */
export function startFever(): void {
  free.feverLeft = Math.min(FEVER_MAX, free.feverLeft + FEVER_TIME);
}

/** フィーバーの表示とふたを更新する（毎フレーム） */
export function updateFever(time: number): void {
  const on = free.feverLeft > 0;
  syncCovers();
  feverCoverColor.setHSL((time * 0.8) % 1, 1, 0.6);
  for (const c of sideCovers) (c.mesh.material as THREE.MeshBasicMaterial).color.copy(feverCoverColor);
  if (on) {
    feverEl.textContent = `FEVER！ 払い出し ×${FEVER_MULTIPLIER}・サイド封鎖 残り ${Math.ceil(free.feverLeft)} 秒`;
  }
  feverEl.classList.toggle("on", on);
}

// ---------------------------------------------------------------
// 特別なボーナス物（王冠）：777 が 3 回そろうと、1 つだけ現れる
// ---------------------------------------------------------------

/** ボーナス物の解放の条件を調べ、満たしたものを台の上に 1 つ出す */
export function checkBonusUnlocks(): void {
  for (const u of BONUS_UNLOCKS) {
    if (unlockedKinds.has(u.name) || u.progress() < u.target) continue;
    unlockedKinds.add(u.name);
    const kind = BONUS_KINDS.find((k) => k.name === u.name)!;
    bonusItems.push(new BonusItem(kind, null));
    slot.announce(`${u.name}が出現！`, `${u.label} ${u.target.toLocaleString()} ${u.label === "777" ? "回" : "枚"}達成`, 4);
    playJackpot();
  }
}

export function checkSpecialUnlock(): void {
  if (free.specialUnlocked || free.sevenCount < SPECIAL_UNLOCK_SEVENS) return;
  free.specialUnlocked = true;
  bonusItems.push(new BonusItem(SPECIAL_KIND, null));
  slot.announce(`${SPECIAL_KIND.name}が出現！`, `777 ${SPECIAL_UNLOCK_SEVENS} 回達成`, 4);
  playJackpot();
}
