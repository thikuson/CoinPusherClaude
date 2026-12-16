// バトルモード：プレイヤー（1P）と CPU が、1 つのプッシャー台に交互にコインを投入して戦う
//
// ・台はフリーモードの 2/3 ほどの大きさ。左の投入機が 1P、右の投入機が CPU
// ・自分のターンに受け皿までコインが落ちると、スクリーンの自分のキャラが相手を攻撃する
// ・1 ターンに投入できるのは 1 枚からキャラごとの上限（6〜8 枚）まで。30 秒たつか、ターン終了ボタンを押すか、上限まで投入すると投入を終え、
//   投入したコインが落ちきってから相手のターンになる
// ・相手の HP を 0 にすれば勝ち。手持ちのコインが尽きたら負け。15 ターンたったら HP の多い方の勝ち（同じなら引き分け）
// ・8 名のトーナメントを 3 回勝ち抜けば優勝
// ・ダブルス（?battle&mode=doubles）では、1P とバディ（CPU）の 2 人組で、敵の 2 人組と戦う。
//   左の投入機を 1P とバディが、右の投入機を敵の 2 人が使い、4 人が素早さの順に番を回す。
//   HP・手持ち・SP は 1 人ずつ別に持ち、2 人とも倒れた（または手持ちが尽きた）チームの負け
// ・デモ（?battle&demo、ダブルスは ?battle&mode=doubles&demo）では、キャラをくじで選び、1P の番も CPU が動かして、
//   トーナメントを自動で進める。終わったら、キャラを選び直して最初からやり直す
// ・同時モード（?battle&vs=1-C&rule=live。ダブルスは vs=1C-CC・vs=12-CC）では、番を待たずに両チームが同時に投入する。
//   コインには持ち主のチームの色があり、受け皿に落ちたコインの色のチームが攻撃する（battleLive.ts）
// ・デバッグ（?battle&debug、ダブルスは ?battle&mode=doubles&debug）では、試合中に数字キーで状態をすぐに変えられる
//   （1：全員の HP を 20 にする、2：全員の SP を最大にする）。それ以外は通常どおり遊べる
//
// バトルモードは、次のファイルに分けている。このファイルは入り口で、起動と毎フレームの処理を受け持つ
//   battleConfig.ts    ：URL で決まる遊び方（人数・デモなど）、台の寸法、ルールの数字
//   battleState.ts     ：試合の状態（bs）と、選手・ダメージの計算など、状態を読むだけの関数
//   battleBoard.ts     ：描画の準備、物理世界、台・プッシャー・コイン・メダル・投入機
//   battlePhysics.ts   ：物理の 1 ステップ（プッシャーを動かし、落ちたコインを調べる）
//   battleTurn.ts      ：試合の進行（コインが落ちたとき・攻撃・スキル・順番のゲージ・ターンの切り替え）
//   battleLive.ts      ：同時モードの進行（投入枠の回復・ガード・制限時間）
//   battleCpu.ts       ：CPU の動き
//   battleInput.ts     ：人の操作（マウス・タッチ・キーボード）
//   battleHud.ts       ：画面の表示（上下の枠・時計・帯・お知らせ・一時停止と音）とカメラ
//   battleTournament.ts：トーナメント（組み合わせ・表の演出・VS の画面）とデモの進め方
//   battleCeremony.ts  ：優勝の表彰の画面
//   battleMatch.ts     ：試合の準備と、勝負の終わり（結果の画面）
//   battleSelect.ts    ：キャラクター選択
//   battleSim.ts       ：調整用の自動対戦
//   battleScreen.ts・battleChars.ts：奥のスクリーンの映像と、キャラのドット絵

import * as THREE from "three";
import { CHAR_IDS, type CharId } from "./battleChars";
import { DEMO, FRONT_Z, LIVE, MAX_STEPS_PER_FRAME, RUSH_COINS, RUSH_TIME, SIM, STEP, urlParams } from "./battleConfig";
import { bs, chosenTarget, controller, isHuman, membersOf, selectedTarget, stats, turnNumber } from "./battleState";
import { BONUS_KINDS, type BonusId, Launcher, WARMUP_STEPS, bonusItems, camera, coinMesh, coinMesh2, coins, teamOfCoin, pusherBody, pusherMesh, renderer, scene, skillMedalQueue, slipColliders, world } from "./battleBoard";
import { stepPhysics } from "./battlePhysics";
import { SKILL_SLIP_TIME, applyDamage, finishInput, gainTrails, launchFallTrails, onBonusWon, onSideLost, requestDrop, setSlippery, spillFrom, updatePhase, useSkill } from "./battleTurn";
import { FAST_SPEED, dialogEl, fastForward, setFastIdle, showBigHit, showTurnResult, updateBand, updateCamera, updateOnTable, updateOrderBar, updateUi } from "./battleHud";
import { updateCpu } from "./battleCpu";
import { applyKeyTurn, updateTouchPad } from "./battleInput";
import { updateAimGuide } from "./battleGuide";
import { advanceBracket, createTournament, showBracket, shuffle, skipBracket, tour } from "./battleTournament";
import { startMatch } from "./battleMatch";
import { PICK_ORDER, showCharSelect } from "./battleSelect";
import { startSim } from "./battleSim";

// 最初に並べたコインを、プッシャーを動かして落ち着かせる（先に計算しておく）
for (let i = 0; i < WARMUP_STEPS; i++) stepPhysics();
bs.warmingUp = false;
bs.launchers = [new Launcher(0), new Launcher(1)];
document.getElementById("loading")?.remove();

// 開発中だけ、ブラウザーのコンソールから状態を調べられるようにする
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__battle = {
    // トーナメント表の演出を sec 秒進める（画面の更新が止まりがちな環境で確かめるため）
    bracket: (sec: number) => {
      for (let t = 0; t < sec; t += 0.05) advanceBracket(0.05);
    },
    skipBracket,
    stats,
    // 演出を直接起こす（確かめるため）
    fx: {
      spill: (side: 0 | 1, n: number) => spillFrom(side, n),
      rushMedal: () => onBonusWon(BONUS_KINDS.find((k) => k.id === "rush")!, { x: 0, y: -1, z: FRONT_Z + 0.5 }),
      bonus: (id: string) => onBonusWon(BONUS_KINDS.find((k) => k.id === id)!, { x: 0, y: -1, z: FRONT_Z + 0.5 }),
      // スキルで落とすメダルと、台の滑りやすさ
      medals: (...ids: BonusId[]) => skillMedalQueue.push(...ids),
      slip: (sec = SKILL_SLIP_TIME) => {
        bs.slipLeft = sec;
        setSlippery(true);
      },
      slipState: () => ({ slipLeft: bs.slipLeft, frictions: slipColliders.map((c) => c.friction()), temps: bonusItems.filter((b) => b.temp).length }),
      coinRush: () => {
        bs.payoutLeft += RUSH_COINS;
        bs.rushLeft = RUSH_TIME;
      },
      bigHit: (n: number) => showBigHit(n),
      turnResult: (side: 0 | 1, dmg: number) => showTurnResult(side, dmg, 9, 4),
      sideLost: (x: number, z: number) => onSideLost({ x, z }),
    },
    // 調整用：結果の画面を出さずに、同じ相手ともう 1 試合する
    rematch: () => {
      dialogEl.classList.remove("on", "battleResult");
      startMatch(
        membersOf(1).map((i) => bs.fighters[i].char),
        membersOf(0).map((i) => bs.fighters[i].char),
      );
    },
    aim: (deg: number) => bs.launchers[0].setAim(THREE.MathUtils.degToRad(deg)),
    world,
    coins,
    get fighters() {
      return bs.fighters;
    },
    get tour() {
      return tour;
    },
    get screen() {
      return bs.screen;
    },
    // 試合の状態そのもの（人の割り当てを変えて、2 人の試合を確かめるときなどに使う）
    get bs() {
      return bs;
    },
    target: (i: number) => (chosenTarget[Math.max(0, controller())] = i),
    state: () => ({ live: LIVE, liveTime: bs.liveTime, hands: bs.fighters?.map((f) => f.hand), guards: bs.fighters?.map((f) => f.guard), hps: bs.fighters?.map((f) => f.hp), sps: bs.fighters?.map((f) => f.sp), phase: bs.phase, koBlend: bs.koBlend, koHold: bs.koHold, half: bs.half, clock: bs.clock, turn: turnNumber(), owner: bs.owner, selectedTarget: selectedTarget(), controller: controller(), turnTarget: bs.turnTarget, drops: bs.drops, maxDrops: bs.maxDrops, combo: bs.combo, turnLeft: bs.turnLeft, phaseTime: bs.phaseTime, quietTime: bs.quietTime, coins: coins.length, payoutLeft: bs.payoutLeft, pendingHits: bs.pendingHits, turnCoins: bs.turnCoins.length, rushLeft: bs.rushLeft, rushDrop: bs.rushDrop }),
    /** 指定した秒数だけ、ゲームの進行（物理・CPU・ターン）を一気に進める */
    run: (sec: number) => {
      for (let t = 0; t < sec; t += STEP) {
        if (bs.phase === "over" || bs.phase === "bracket" || bs.phase === "select") break;
        updateCpu(STEP);
        updatePhase(STEP);
        stepPhysics();
        launchFallTrails();
        gainTrails.update(STEP);
        bs.screen.update(STEP);
        updateCamera(STEP);
      }
    },
    drop: (side = bs.owner) => requestDrop(side),
    endInput: () => finishInput("end"),
    skill: (side = bs.owner) => useSkill(side),
    setSp: (side: 0 | 1, n: number) => (bs.fighters[side].sp = n),
    setHp: (side: 0 | 1, n: number) => {
      bs.fighters[side].hp = n;
      bs.screen.setHp(side, n);
    },
    damage: (side: 0 | 1, n: number) => applyDamage(side, n),
    setHand: (side: 0 | 1, n: number) => (bs.fighters[side].hand = n),
    renderNow: () => frame(bs.lastFrame + 1000 / 60),
    // スクリーンに映している絵（確かめるため）
    screenCanvas: () => bs.screen.texture.image as HTMLCanvasElement,
  };
}

// ---------------------------------------------------------------
// 毎フレームの処理
// ---------------------------------------------------------------
const tmpMat = new THREE.Matrix4();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const one = new THREE.Vector3(1, 1, 1);
let acc = 0;

/**
 * いま早送りで進めてよいか。早送りがオンでも、人の番（コインを入れている間から、最後に入れたコインが落ちきって
 * 結果が出るまで）と、交代の確認を待っている間は、ふつうの速さで進める
 */
function fastNow(): boolean {
  // 同時モードは、いつも人が操作しているので、早送りはしない
  return !LIVE && fastForward() && !fastIdle();
}
/**
 * 早送りが効かない場面か（人の番と、交代の確認を待っている間）。
 * 人の番のあいだ、最後の 1 枚を入れた瞬間に早送りへ切り替えると、プッシャーだけが急に速くなり、
 * 入れたばかりのコインとの動きがずれて見えるので、人の番が終わって次の番に移るまでは早送りにしない
 */
function fastIdle(): boolean {
  const humanTurn = isHuman(bs.owner) && (bs.phase === "turn" || bs.phase === "settle" || bs.phase === "result");
  return LIVE || humanTurn || bs.waitingHandoff;
}

function frame(now: number): void {
  // 時刻が戻ったとき（確認用の renderNow のあとなど）に、経過時間が負にならないようにする
  const dt = Math.max(0, Math.min(0.1, (now - bs.lastFrame) / 1000));
  bs.lastFrame = now;
  // キャラ選択とトーナメント表の間は、物理を止める
  const running = bs.phase !== "select" && bs.phase !== "bracket" && !bs.paused;
  // 早送りのときは、1 フレームの間に進行を FAST_SPEED 回進める（途中で人の番になったら、そこで止める）
  let speed = 1;
  if (running) {
    applyKeyTurn(dt);
    const n = fastNow() ? FAST_SPEED : 1;
    for (let k = 0; k < n; k++) {
      if (k > 0 && !fastNow()) break;
      updateCpu(dt);
      updatePhase(dt);
      acc += dt;
      speed = k + 1;
    }
  }
  const animDt = running ? dt * speed : 0;
  let steps = 0;
  const maxSteps = MAX_STEPS_PER_FRAME * speed;
  while (acc >= STEP * 0.8 && steps < maxSteps) {
    stepPhysics();
    acc -= STEP;
    steps++;
  }
  if (steps === maxSteps) acc = 0;

  syncMeshes();
  updateCamera(animDt);
  if (bs.screen) {
    launchFallTrails();
    bs.screen.update(animDt);
    updateUi();
    updateOnTable();
    updateOrderBar(dt * speed);
  }
  updateTouchPad();
  updateAimGuide(dt);
  setFastIdle(fastIdle());
  updateBand();
  gainTrails.update(animDt);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

/** 物理の計算結果を、3D の表示（プッシャー・メダル・投入機・コイン）に写す */
export function syncMeshes(): void {
  const pp = pusherBody.translation();
  pusherMesh.position.set(pp.x, pp.y, pp.z);
  for (const b of bonusItems) b.syncMesh();
  for (const l of bs.launchers) l.syncMesh();
  // 同時モードでは、右のチームのコインを、色の違う 2 つ目のメッシュで描く
  let n1 = 0;
  let n2 = 0;
  for (let i = 0; i < coins.length; i++) {
    const t = coins[i].translation();
    const r = coins[i].rotation();
    tmpPos.set(t.x, t.y, t.z);
    tmpQuat.set(r.x, r.y, r.z, r.w);
    tmpMat.compose(tmpPos, tmpQuat, one);
    if (LIVE && teamOfCoin(coins[i]) === 1) coinMesh2.setMatrixAt(n2++, tmpMat);
    else coinMesh.setMatrixAt(n1++, tmpMat);
  }
  coinMesh.count = n1;
  coinMesh.instanceMatrix.needsUpdate = true;
  coinMesh2.count = n2;
  coinMesh2.instanceMatrix.needsUpdate = true;
}

// ?battle&vs=1-2&chars=panda,cat のようにキャラが決まっていれば（「同じキャラでもう一度」のとき）、
// 選択を飛ばしてトーナメント表から始める（キャラはキャラを選ぶ順（PICK_ORDER）に並べる）。
// これまでの ?battle&char=panda、?battle&mode=doubles&char=panda&buddy=cat も読む
const presetPicks = (urlParams.get("chars")?.split(",") ?? [urlParams.get("char"), urlParams.get("buddy")].filter((x) => !!x)) as CharId[];
/** 決まっているキャラが使えるか（人数分そろっていて、同じチームで同じキャラを選んでいない） */
const presetOk =
  presetPicks.length === PICK_ORDER.length &&
  presetPicks.every((id) => CHAR_IDS.includes(id)) &&
  presetPicks.every((id, k) => !presetPicks.some((id2, k2) => k2 !== k && id2 === id && PICK_ORDER[k2] % 2 === PICK_ORDER[k] % 2));
if (SIM) startSim();
else if (DEMO) {
  // デモ：キャラを選ぶ人（とバディ）のキャラを、くじで選ぶ（デモでは、人の番も CPU が動かす）
  createTournament(shuffle([...CHAR_IDS]).slice(0, PICK_ORDER.length));
  showBracket();
} else if (presetOk) {
  createTournament(presetPicks);
  showBracket();
} else showCharSelect();
if (!SIM) requestAnimationFrame(frame);
