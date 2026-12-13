// フリーモードのチェッカーのツメ、スロット・JP 抽選との連携、払い出し、獲得の光の演出

import * as THREE from "three";
import { playBallRelease, playFanfare, playJackpot } from "./sound";
import { STOCK_MAX } from "./slot";
import { JackpotBowl, type Pocket } from "./jackpot";
import { GainTrails, type ScreenPoint } from "./gainTrails";
import { BONUS_RESPAWN, CHECKER_POINTS, COIN_R, FRONT_Z, MAX_COINS, STEP, WALL_Z } from "./freeConfig";
import { CAM_NORMAL, CHECK_GATE_TIME, EDGE_CLOSED_COLOR, EDGE_CLOSED_EMISSIVE, EDGE_OPEN_COLOR, EDGE_OPEN_EMISSIVE, HOOD_BOTTOM, PAYOUT_HALF_W, SCREEN_H, SCREEN_W, SCREEN_Y, camera, checkSignClosedTex, checkSignOpenTex, checkerEdgeMat, checkerHalfW, checkerOpen, checkerPit, checkerPitMat, checkerPitTex, checkerSignMat, drawCheckerPit, scene, slot, world } from "./freeBoard";
import { feverMultiplier, jpBase, startFever } from "./freeStage";
import { SPECIAL_KIND, bonusGot, bonusItems, bonusValue, boosted, pickBonusKind } from "./freeBonus";
import { Y_AXIS, coins, spawnCoin } from "./freeLauncher";
import { sideEl, wonEl } from "./freeScore";
import { free } from "./freeState";

/** ツメを閉じる・開くの判断（毎フレーム） */
function updateCheckerLock(): void {
  if (slot.stock >= STOCK_MAX) free.checkerLocked = true;
  else if (free.checkerLocked && slot.stock === 0 && !jp.active && free.jpQueue === 0) free.checkerLocked = false;
}

/** ツメの動きと、落ち口の内側・看板の見た目を更新する（毎フレーム） */
export function updateCheckerGate(dt: number): void {
  updateCheckerLock();
  const target = checkerOpen() ? 0 : 1;
  const d = dt / CHECK_GATE_TIME;
  // 目標と同じときは動かさない（以前は閉じきった状態で毎フレーム少し開いてしまい、すき間がちらついていた）
  if (target > free.checkerGate) free.checkerGate = Math.min(1, free.checkerGate + d);
  else if (target < free.checkerGate) free.checkerGate = Math.max(0, free.checkerGate - d);
  const k = free.checkerGate * free.checkerGate * (3 - 2 * free.checkerGate);
  const hw = checkerHalfW;
  checkerPit.scale.x = hw * 2;
  // 扉は光る板の絵に描き込む（閉まり具合が変わったときだけ描き直す）
  const drawK = Math.round(k * 64) / 64;
  if (drawK !== free.checkerPitDrawnK) {
    drawCheckerPit(drawK);
    free.checkerPitDrawnK = drawK;
    checkerPitTex.needsUpdate = true;
  }
  // 台の手前の縁の水色も、閉じている間は暗い赤にする（コインのすき間から水色の線に見えないように）
  checkerEdgeMat.color.lerpColors(EDGE_OPEN_COLOR, EDGE_CLOSED_COLOR, k);
  checkerEdgeMat.emissive.lerpColors(EDGE_OPEN_EMISSIVE, EDGE_CLOSED_EMISSIVE, k);
  const closed = free.checkerGate > 0.5;
  const tex = closed ? checkSignClosedTex : checkSignOpenTex;
  if (checkerSignMat.map !== tex) {
    checkerSignMat.map = tex;
    checkerSignMat.needsUpdate = true;
  }
  // 通過したときは看板と内側を点滅させ、ふだんは少し暗め
  const flash = free.checkerFlash > 0 ? (Math.floor(free.checkerFlash * 10) % 2 ? 2.2 : 0.6) : 0.85;
  checkerSignMat.color.setScalar(closed ? 0.85 : flash);
  checkerPitMat.color.setScalar(!closed && free.checkerFlash > 0 ? (Math.floor(free.checkerFlash * 10) % 2 ? 1.6 : 0.9) : 1);
}
// スロットの払い出しも、ボーナス物と同じようにゴールドラッシュで増える
slot.payoutBoost = (base) => boosted(base);

// ---------------------------------------------------------------
// スロットとの連携・払い出し
// ---------------------------------------------------------------
const PAYOUT_INTERVAL = 0.07; // 払い出しでコインを 1 枚出す間隔（秒）
const JP_START_DELAY = 2.5; // 7 がそろってから JP 抽選の玉が出てくるまでの秒数
let payoutTimer = 0;
let jpDelay = 0;

export const jp = new JackpotBowl(world.gravity, scene, new THREE.Vector3(0, 7.35, -7.6));

// JP 抽選中は、カメラを皿の正面へ寄せて、玉の動きがよく見えるようにする
const JP_CAM = jp.cameraPose(7);
// 玉が穴に入ってから、カメラを戻し始めるまでの秒数。
// 結果が決まったら、スクリーンの表示とコインの払い出しが見えるよう、すぐに元の視点へ戻す
const JP_CAM_HOLD = 0;
export let jpCamBlend = 0; // 0 ならふだんの位置、1 なら皿へ寄った位置
let jpCamHold = 0;
const camTarget = new THREE.Vector3();

/** カメラの位置を更新する（毎フレーム） */
export function updateCamera(dt: number): void {
  jpCamHold = Math.max(0, jpCamHold - dt);
  const want = jp.active || jpCamHold > 0 ? 1 : 0;
  // 寄るときはゆっくり、戻るときは素早く動かす
  const rate = want > jpCamBlend ? 2.5 : 6;
  jpCamBlend += (want - jpCamBlend) * Math.min(1, dt * rate);
  const k = jpCamBlend * jpCamBlend * (3 - 2 * jpCamBlend); // 動き始めと終わりをなめらかにする
  camera.position.lerpVectors(CAM_NORMAL.position, JP_CAM.position, k);
  camTarget.lerpVectors(CAM_NORMAL.target, JP_CAM.target, k);
  camera.lookAt(camTarget);
}

// 初めてそろった図柄（スロットの払い出し表で「？？？」を外し、初回だけ払い出しを 2 倍にする）
export const slotSeen = new Set<number>();
slot.isFirstWin = (symbol) => !slotSeen.has(symbol);

slot.onWin = (n, symbol) => {
  slotSeen.add(symbol);
  free.payoutLeft += n * feverMultiplier();
  // 7 がそろったら JP 抽選へ。フィーバーも始まる
  if (symbol === 0) {
    free.sevenCount++;
    free.jpQueue++;
    jpDelay = JP_START_DELAY;
    startFever();
    free.checkerLocked = true; // 777 がそろったらツメを閉じる
  }
};

export const JP_RANKS = ["A", "B", "C", "D"] as const;
// 玉が入ったことのある JP 抽選のランク（払い出し表で「？？？」を外し、初回だけ払い出しを 2 倍にする）。
// JP の穴も、玉が入ったら "JP" を加えて表の「？？？」を外す（JP は枚数が多いので、初回 ×2 にはしない）
export const jpSeen = new Set<string>();

/** JP 抽選の穴のランクごとの払い出し枚数（ゴールドラッシュ 0 回のとき） */
const POCKET_VALUES: Record<Exclude<Pocket, "JP">, number> = { A: 80, B: 40, C: 20, D: 10 };

/** JP 抽選の穴のいまの払い出し枚数（ボーナス物・スロットと同じく、ゴールドラッシュで 20% ずつ増える） */
export function pocketValue(p: Exclude<Pocket, "JP">): number {
  return boosted(POCKET_VALUES[p]);
}

// JP 抽選の払い出しは、フィーバー中でも 2 倍にしない
// （JP 抽選は 777 がそろってフィーバーが始まった直後に行うので、2 倍にすると払い出しが多くなりすぎるため）
jp.onResult = (pocket) => {
  jpCamHold = JP_CAM_HOLD;
  if (pocket === "JP") {
    const n = Math.floor(free.jpPool);
    free.payoutLeft += n;
    jpSeen.add("JP");
    free.jpPool = jpBase();
    slot.announce("JACKPOT!!", `+${n} 枚`, 7);
    playJackpot();
    startFever();
  } else {
    // 初めて玉が入ったランクは、払い出しを 2 倍にする
    const first = !jpSeen.has(pocket);
    jpSeen.add(pocket);
    const n = pocketValue(pocket) * (first ? 2 : 1);
    free.payoutLeft += n;
    slot.announce(`${n} 枚 獲得！`, `JP 抽選 ${pocket} ランク${first ? "（初回 ×2）" : ""}`, 3);
    playFanfare();
  }
};

/** JP 抽選の進行（物理の 1 ステップごと） */
export function stepJackpot(): void {
  jp.step(STEP);
  if (free.jpQueue > 0 && !jp.active) {
    jpDelay -= STEP;
    if (jpDelay <= 0) {
      free.jpQueue--;
      jpDelay = JP_START_DELAY;
      jp.start();
      playBallRelease();
    }
  }
}
export let checkerCount = 0; // チェッカーを通った枚数（開発中の確認用）
// ---------------------------------------------------------------
// 獲得の演出：受け皿に落ちたコインから光が飛び、表示に届いたら数字に反映する
//   ふつうの獲得      ：金色の光が、画面左上の「獲得」の表示へ飛ぶ
//   チェッカーを通過  ：水色の大きな光が、スクリーンの CHECK の丸へ飛ぶ。
//                       着くと CHECK の丸が 1 つ点き、そこから金色の光が「獲得」へ飛ぶ
//   サイド落ち        ：暗い紫の光が、画面上の「サイド落ち」の表示へ飛ぶ
// ---------------------------------------------------------------
const GAIN_COLOR = "#ffd040";
const CHECK_COLOR = "#40e8ff";
const SIDE_COLOR = "#5a4880"; // サイド落ち（損をした感じが出るよう、暗い色にする）
const SIDE_CORE_COLOR = "#8a78b0"; // サイド落ちの光の玉の中心の色（白く光らせない）
const MAX_TRAILS = 80; // 同時に飛ばす光の上限（これを超えた分は光を出さず、すぐに数字へ反映する）
export const gainTrails = new GainTrails();
/** 物理の計算中に受け皿へ落ちたコイン（描画のときに光を出す） */
export const gainQueue: { x: number; y: number; z: number; viaChecker: boolean }[] = [];
/** 物理の計算中にサイドの落とし口へ落ちたコイン */
export const sideQueue: { x: number; y: number; z: number }[] = [];
const wonItemEl = wonEl.parentElement!;
const sideItemEl = sideEl.parentElement!;

/** 3D の位置を、画面上の位置（CSS ピクセル）に変換する */
function toScreen(x: number, y: number, z: number): ScreenPoint {
  const v = new THREE.Vector3(x, y, z).project(camera);
  return { x: ((v.x + 1) / 2) * window.innerWidth, y: ((1 - v.y) / 2) * window.innerHeight };
}

/** 「獲得」の表示の位置 */
function wonDisplayPos(): ScreenPoint {
  const r = wonEl.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** スクリーンの CHECK の i 番目の丸の位置 */
function checkerDotScreenPos(i: number): ScreenPoint {
  const { u, v } = slot.checkerDotPos(i);
  return toScreen((u - 0.5) * SCREEN_W, SCREEN_Y + (0.5 - v) * SCREEN_H, WALL_Z + 0.02);
}

/** 表示を少し弾ませる（className でアニメーションの種類を選ぶ） */
function popDisplay(el: HTMLElement, className: string): void {
  el.classList.remove(className);
  void el.offsetWidth; // アニメーションを最初からやり直すため
  el.classList.add(className);
}

function popWonDisplay(): void {
  popDisplay(wonItemEl, "pop");
}

/** 「サイド落ち」の表示の位置 */
function sideDisplayPos(): ScreenPoint {
  const r = sideEl.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** 金色の光を「獲得」の表示へ飛ばす（光を出せないときは、すぐに反映する） */
function flyToWon(from: ScreenPoint): void {
  if (gainTrails.count >= MAX_TRAILS) {
    free.gainInFlight--;
    popWonDisplay();
    return;
  }
  gainTrails.spawn(from, wonDisplayPos, GAIN_COLOR, 0.75, 5, () => {
    free.gainInFlight--;
    popWonDisplay();
  });
}

/** 受け皿に落ちたコインの光を出す（毎フレーム） */
export function launchGainTrails(): void {
  for (const c of gainQueue) {
    free.gainInFlight++;
    const from = toScreen(c.x, c.y, c.z);
    if (!c.viaChecker) {
      flyToWon(from);
      continue;
    }
    if (gainTrails.count >= MAX_TRAILS) {
      onChecker();
      flyToWon(from);
      continue;
    }
    // 次に点く丸をめがけて飛ばす
    const dot = (free.checkerPoints + pendingCheckTrails) % CHECKER_POINTS;
    pendingCheckTrails++;
    gainTrails.spawn(from, () => checkerDotScreenPos(dot), CHECK_COLOR, 0.9, 8, () => {
      pendingCheckTrails--;
      onChecker();
      flyToWon(checkerDotScreenPos(dot));
    });
  }
  gainQueue.length = 0;

  for (const c of sideQueue) {
    free.sideInFlight++;
    const done = () => {
      free.sideInFlight--;
      popDisplay(sideItemEl, "popDark");
    };
    if (gainTrails.count >= MAX_TRAILS) done();
    else gainTrails.spawn(toScreen(c.x, c.y, c.z), sideDisplayPos, SIDE_COLOR, 1.0, 4, done, SIDE_CORE_COLOR);
  }
  sideQueue.length = 0;
}
let pendingCheckTrails = 0; // CHECK へ飛んでいる途中の光の数

/** チェッカーを通ってコインが受け皿に落ちたとき：ポイントがたまり、規定数でスロットの保留を得る */
export function onChecker(): void {
  checkerCount++;
  free.checkerPoints++;
  if (free.checkerPoints >= CHECKER_POINTS) {
    free.checkerPoints = 0;
    slot.addStock();
    slot.notice("スロット GET！");
  } else {
    slot.notice(`チェッカー通過！ ${free.checkerPoints} / ${CHECKER_POINTS}`);
  }
  slot.checkerPoints = free.checkerPoints;
}

/** ボーナス物の処理（物理の 1 ステップごと）：受け皿に落ちたら払い出し、代わりを出す */
/** ボーナス物の種類ごとの記録（開発中の調整用） */
export const bonusLog: Record<string, { won: number; side: number; time: number }> = {};

export function stepBonusItems(): void {
  for (const item of bonusItems) {
    if (item.body) {
      item.age += STEP;
      const p = item.body.translation();
      if (p.y < -1.8) {
        if (!free.warmingUp) {
          // 開発中の調整用に、種類ごとの獲得・サイド落ちの回数と、出てから落ちるまでの時間を記録する
          const log = (bonusLog[item.kind.name] ??= { won: 0, side: 0, time: 0 });
          if (p.z > FRONT_Z - 0.5) log.won++;
          else log.side++;
          log.time += item.age;
        }
        if (p.z > FRONT_Z - 0.5 && !free.warmingUp) {
          // 初めて受け皿に落ちた種類は、払い出しを 2 倍にする（フィーバー中ならさらに 2 倍）
          const first = !bonusGot.has(item.kind.name);
          bonusGot.add(item.kind.name);
          const n = bonusValue(item.kind) * feverMultiplier() * (first ? 2 : 1);
          free.payoutLeft += n;
          const notes = `${first ? "（初回 ×2）" : ""}${free.feverLeft > 0 ? "（フィーバー ×2）" : ""}`;
          slot.announce(`${item.kind.name}ゲット！`, `+${n} 枚${notes}`, 3);
          playFanfare();
        }
        world.removeRigidBody(item.body);
        item.body = null;
        item.mesh.visible = false;
        item.respawn = BONUS_RESPAWN;
        // 代わりに出てくる物は、出やすさに合わせてくじで決める（王冠は必ず王冠のまま）
        if (item.kind !== SPECIAL_KIND) item.setKind(pickBonusKind());
      }
    } else if (item.respawn >= 0) {
      item.respawn -= STEP;
      if (item.respawn < 0) {
        // 払い出し口から、代わりを落とす。
        // 出口のすぐ下に別のボーナス物があるときは、重ならないよう少し待つ
        const pos = {
          x: (Math.random() * 2 - 1) * 2.5,
          y: HOOD_BOTTOM - item.kind.halfHeight - 0.15,
          z: WALL_Z + item.kind.halfDepth + 0.1,
        };
        const blocked = bonusItems.some((o) => {
          if (!o.body) return false;
          const q = o.body.translation();
          return Math.hypot(q.x - pos.x, q.y - pos.y, q.z - pos.z) < 1.6;
        });
        if (blocked) item.respawn = 0.2;
        else item.spawn(pos);
      }
    }
  }
}

/**
 * 払い出し：ひさしの下の口から、コインを 1 枚ずつ壁沿いに落とす。
 * コインは立った姿勢で（表か裏を手前に向けて）落ち、少し手前に傾けておくので、
 * 着地するとプッシャーの上へ倒れる。出口がふさがっているときは空くまで待つ。
 */
export function stepPayout(): void {
  if (free.payoutLeft <= 0) return;
  payoutTimer -= STEP;
  if (payoutTimer > 0 || coins.length >= MAX_COINS) return;

  const x = (Math.random() * 2 - 1) * PAYOUT_HALF_W;
  const pos = { x, y: HOOD_BOTTOM - COIN_R + 0.15, z: WALL_Z + 0.22 };
  for (const c of coins) {
    const p = c.translation();
    if ((p.x - pos.x) ** 2 + (p.y - pos.y) ** 2 + (p.z - pos.z) ** 2 < (COIN_R * 2 + 0.05) ** 2) return;
  }

  const lean = 0.12 + Math.random() * 0.15; // 手前への傾き
  const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2 + lean);
  // 裏を手前に向けるときは、コインの面の向きを反対にする
  if (Math.random() < 0.5) rot.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI));
  rot.multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.random() * Math.PI * 2));
  if (spawnCoin(pos, rot, { x: 0, y: -1.5, z: 0.1 })) {
    free.payoutLeft--;
    payoutTimer = PAYOUT_INTERVAL;
  }
}
