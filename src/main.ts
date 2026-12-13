// フリーモード（とメニュー画面）の入り口：起動と毎フレームの処理
//
// フリーモードは、次のファイルに分けている
//   freeConfig.ts  ：動作モード（?debug・?demo）、台の寸法、ボーナス物などの数字
//   freeState.ts   ：遊びの状態（free）。いくつものファイルから読み書きするもの
//   freeBoard.ts   ：描画の準備、物理世界、台・壁・チェッカー・スクリーン・ランプ・プッシャー
//   freeBonus.ts   ：ボーナス物（宝箱・ボール・フィギュア・コインの束・王冠）
//   freeLauncher.ts：コインと投入機
//   freeScore.ts   ：手持ち・獲得・台の上・サイド落ちの表示
//   freeInput.ts   ：マウス・キーボードの操作と、デモモードの自動操作
//   freePayout.ts  ：チェッカーのツメ、スロット・JP 抽選との連携、払い出し、獲得の光の演出
//   freeSweep.ts   ：ゴールドラッシュ・ビッグウェーブ・ゴッド・ストーム
//   freeStage.ts   ：レベル（ステージ）、フィーバー、王冠、サイドのふた
//   freeHud.ts     ：画面左の情報、左下の操作ボタン（保存・一時停止・音）、目押しのボタンなど
//   freeSave.ts    ：保存と、タイトル画面（はじめから・つづきから）
//   freeEnd.ts     ：コンティニュー・ゲームオーバー・クリア
//   freePhysics.ts ：物理の 1 ステップ
//   slot.ts・jackpot.ts：スロットと JP 抽選のクルーン
//
// どのファイルも、読み込んだときには準備（材質や画面の部品を作るなど）だけを行い、
// ほかのファイルの関数を呼ぶ処理（一時停止の初期化・最初のコインのならしなど）は、このファイルで行う

import * as THREE from "three";
import { PAYOUTS } from "./slot";
import { COIN_R, FRONT_Z, MAX_STEPS_PER_FRAME, PUSHER_FRONT_MAX, STEP } from "./freeConfig";
import { CAM_NORMAL, camera, checkerHalfW, pusherBody, pusherMesh, renderer, scene, sideGapCenter, slot, updateLamps, wallX, world } from "./freeBoard";
import { applyStage, hardLevel, stageLevel, startFever, updateFever } from "./freeStage";
import { JP_RANKS, bonusLog, checkerCount, gainQueue, gainTrails, jp, jpSeen, launchGainTrails, sideQueue, slotSeen, updateCamera, updateCheckerGate } from "./freePayout";
import { BONUS_UNLOCKS, bonusItems, pickBonusKind, unlockedKinds } from "./freeBonus";
import { coinMesh, coins, launcherAim, launchers, setLauncherAim, spawnCoin, totalPending } from "./freeLauncher";
import { updateHud } from "./freeScore";
import { applyKeyTurn, updateDemo } from "./freeInput";
import { startGrand, startSweep, startWave, syncSweepMesh, syncWaveMesh, updateSweepButton } from "./freeSweep";
import { paused, setPaused, updateCreditItem, updateInfo, updateManualButton, updateSaveButton } from "./freeHud";
import { saveGame } from "./freeSave";
import { showTitle, updateClear, updateDemoRestart, updateZeroCredit, zeroTime } from "./freeEnd";
import { stepPhysics } from "./freePhysics";
import { free } from "./freeState";

setPaused(false);

// 開発中だけ、ブラウザーのコンソールから状態を調べられるようにする
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__debug = {
    world,
    scene,
    coins,
    /** ふだんのカメラの位置と注視点（書き換えると、見る向きを変えて確かめられる） */
    camNormal: CAM_NORMAL,
    launchers,
    setLauncherAim,
    launcherAim: () => launcherAim,
    /** 指定した秒数だけ物理演算を一気に進める */
    simulate: (sec: number) => {
      for (let i = 0; i < sec / STEP; i++) stepPhysics();
    },
    /** 処理の重さを確かめるため、下の段の上空からコインを n 枚まとめて落とす */
    drop: (n: number) => {
      const q = new THREE.Quaternion();
      for (let i = 0; i < n; i++) {
        const z = PUSHER_FRONT_MAX + 0.6 + Math.random() * (FRONT_Z - 1.4 - PUSHER_FRONT_MAX);
        const w = wallX(z) - COIN_R - 0.1;
        q.setFromEuler(new THREE.Euler((Math.random() - 0.5) * 0.4, Math.random() * 6.3, (Math.random() - 0.5) * 0.4));
        spawnCoin({ x: (Math.random() * 2 - 1) * w, y: 2 + Math.random() * 1.5, z }, q);
      }
    },
    stats: () => ({
      credit: free.credit,
      won: free.won,
      sideLost: free.sideLost,
      coins: coins.length,
      pending: totalPending(),
      payoutLeft: free.payoutLeft,
      jpPool: free.jpPool,
      stock: slot.stock,
      jpActive: jp.active,
      checkerCount,
      checkerPoints: free.checkerPoints,
      sweepCount: free.sweepCount,
      stage: stageLevel(),
      hard: hardLevel(),
      cleared: free.cleared,
      playTime: free.playTime,
      inserted: free.insertedTotal,
      pusherFrontMax: free.pusherFrontMax,
      checkerHalfW,
      checkerLocked: free.checkerLocked,
      checkerGate: free.checkerGate,
      feverLeft: free.feverLeft,
      bonusItems: bonusItems.map((b) => (b.body ? { name: b.kind.name, ...b.body.translation() } : null)),
    }),
    /** JP 抽選の玉をすぐに出す */
    jp: () => jp.start(),
    jpBowl: jp,
    slot,
    /** スロットの保留を 1 つ増やす（図柄の番号を渡すと、その図柄で必ずそろう） */
    spin: (symbol?: number) => slot.debugSpin(symbol),
    /** 獲得の演出を試す（x の位置から受け皿へ落ちたことにする） */
    gain: (x: number) => {
      free.won++;
      free.credit++;
      gainQueue.push({ x, y: -1.8, z: FRONT_Z + 0.3, viaChecker: Math.abs(x) < checkerHalfW });
    },
    /** サイド落ちの演出を試す（左右どちらかの落とし口へ落ちたことにする） */
    side: (s: number) => {
      free.sideLost++;
      const [x, z] = sideGapCenter(Math.sign(s || 1));
      sideQueue.push({ x, y: -1.8, z });
    },
    /** 手持ちを増やす（ゴールドラッシュを試すときに使う） */
    addCredit: (n: number) => {
      free.credit += n;
    },
    /** ゴールドラッシュする（手持ちが足りなければ何もしない） */
    sweep: () => startSweep(),
    /** ビッグウェーブを起こす */
    wave: () => startWave(free.nextWaveAt),
    /** 全段一掃（ゴッド・ストーム）を起こす */
    grand: () => startGrand(),
    /** 「？？？」をすべて解放した状態にする（ボーナス物は台に出さない。全段一掃が起きるのを試すときに使う） */
    revealAll: () => {
      for (const u of BONUS_UNLOCKS) unlockedKinds.add(u.name);
      free.specialUnlocked = true;
      PAYOUTS.forEach((_, i) => slotSeen.add(i));
      JP_RANKS.forEach((r) => jpSeen.add(r));
      jpSeen.add("JP");
    },
    /** フィーバーを始める */
    fever: () => startFever(),
    /** サイド落ちの枚数を増やす（フィギュアの出現を試すときに使う） */
    addSide: (n: number) => {
      free.sideLost += n;
    },
    save: () => saveGame(),
    bonusLog,
    /** ボーナス物の種類をくじで選ぶ（出やすさの確認用） */
    pickBonus: () => pickBonusKind().name,
    bonusItems,
    /** 手持ちが 0 枚の時間を、指定した秒数だけ進める（コンティニューの確認用） */
    zeroTick: (sec: number) => {
      for (let t = 0; t < sec; t += 0.1) if (!free.halted) updateZeroCredit(0.1);
      return { zeroTime, continueUsed: free.continueUsed, halted: free.halted };
    },
    /** 1 フレーム分の描画をすぐに行う（ブラウザーの画面更新が止まっているときの確認用） */
    renderNow: () => frame(free.lastFrame + 1000 / 60),
    /** 指定した枚数を払い出す */
    payout: (n: number) => {
      free.payoutLeft += n;
    },
  };
}

// 最初に並べたコインを落ち着かせる（約 2 秒分を先に計算する）
for (let i = 0; i < 240; i++) stepPhysics();
free.warmingUp = false;
applyStage();
updateHud();
document.getElementById("loading")!.remove();
if (!free.gameStarted) showTitle();

// ---------------------------------------------------------------
// 毎フレームの処理
// ---------------------------------------------------------------
const tmpMat = new THREE.Matrix4();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const one = new THREE.Vector3(1, 1, 1);
let acc = 0;
let animTime = 0; // ランプの点滅などに使う時刻（一時停止の間は進めない）

function frame(now: number): void {
  const dt = Math.min(0.1, (now - free.lastFrame) / 1000);
  free.lastFrame = now;

  // タイトル画面と一時停止の間は、物理を止めて描画だけ行う
  if (free.gameStarted && !paused) updateDemoRestart(dt);
  if (free.gameStarted && !paused && !free.halted) {
    free.playTime += dt;
    updateClear(dt);
    updateZeroCredit(dt);
    applyKeyTurn(dt);
    updateDemo(dt);
    acc += dt;
  }
  // 一時停止の間は、スロットや光の軌跡などの動きも止める
  const animDt = paused || free.halted ? 0 : dt;
  animTime += animDt;
  let steps = 0;
  // 描画の間隔は 1/60 秒ちょうどにはならず少し揺れるので、少し足りないときも 1 ステップ進める
  // （そうしないと、ステップが 0 回と 2 回のフレームが交互に出て、動きがカクつく）
  while (acc >= STEP * 0.8 && steps < MAX_STEPS_PER_FRAME) {
    stepPhysics();
    acc -= STEP;
    steps++;
  }
  // 処理が追いつかないときは遅れを捨てる（追いつこうとして余計に重くなり、さらに遅れるのを防ぐ）
  if (steps === MAX_STEPS_PER_FRAME) acc = 0;

  const pp = pusherBody.translation();
  pusherMesh.position.set(pp.x, pp.y, pp.z);
  for (const b of bonusItems) b.syncMesh();
  syncSweepMesh();
  syncWaveMesh();
  jp.syncMesh();
  updateCamera(animDt);
  for (const l of launchers) l.syncMesh();

  for (let i = 0; i < coins.length; i++) {
    const t = coins[i].translation();
    const r = coins[i].rotation();
    tmpPos.set(t.x, t.y, t.z);
    tmpQuat.set(r.x, r.y, r.z, r.w);
    tmpMat.compose(tmpPos, tmpQuat, one);
    coinMesh.setMatrixAt(i, tmpMat);
  }
  coinMesh.count = coins.length;
  coinMesh.instanceMatrix.needsUpdate = true;

  slot.payoutLeft = free.payoutLeft;
  slot.jpPool = Math.floor(free.jpPool);
  slot.hold = jp.active || free.jpQueue > 0;
  slot.jpChance = jp.active;
  slot.update(animDt);
  free.checkerFlash = Math.max(0, free.checkerFlash - animDt);
  updateCheckerGate(animDt);
  updateLamps(animTime);
  updateFever(animTime);
  updateInfo();
  updateSaveButton();

  launchGainTrails();
  gainTrails.update(animDt);
  updateHud();
  updateSweepButton();
  updateManualButton();
  updateCreditItem();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
