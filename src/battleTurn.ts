// バトルモードの試合の進行：コインやメダルが落ちたとき、攻撃とダメージ、スキル、順番のゲージ、ターンの切り替え

import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import { playDodge, playFanfare, playHeal, playHit, playJackpot, playKo, playMiss, playReach, playReelStop, playSkill, playTurn, playWin } from "./sound";
import { GainTrails, type ScreenPoint } from "./gainTrails";
import { BIG_HIT_EVERY, BIG_HIT_FROM, COMBO_BONUS_COINS, COMBO_BONUS_EVERY, COMBO_WINDOW, DEMO, DOUBLES, LIVE, LIVE_AWAY_RATE, LIVE_COMBO_BONUS_COINS, LIVE_GOLD_AT, LIVE_HASTE_SELF_TIME, LIVE_MEDAL_SPEED_TIME, LIVE_PANDA_ADD, LIVE_RUSH_COINS, LIVE_SLIP_TIME, LIVE_SPILL_DAMAGE, LIVE_TANUKI_COINS, LIVE_TIME, LIVE_SKILL_COOLDOWN, LIVE_SPEED_TIME, GOLD_TURNS, GOLD_TURN_COINS, GUARD_BASE_DROPS, GUARD_PER_SLOT, HUMANS, MAX_TURNS, PAYOUT_HALF_W, PUSHER_FRONT_MAX, PUSHER_FRONT_MIN, PUSHER_PERIOD, QUIET_TIME, QUIET_TIME_EMPTY, RETURN_RATE, RUSH_COINS, RUSH_COMBO, RUSH_TIME, SCREEN_H, SCREEN_W, SCREEN_Y, SETTLE_MAX, SETTLE_MAX_EMPTY, SETTLE_SPEED, SIDE_GAP_W, SIM, SPILL_DAMAGE, SPILL_MAX_PER_TURN, SP_PER_COIN, TABLE_HALF_W, TURN_TIME, WALL_Z } from "./battleConfig";
import { PINCH_ATK, type TeamNo, addSp, alive, aliveOf, bs, controller, forgetTarget, heal, humansOf, inPinch, isHuman, liveFront, membersOf, mods, otherTeam, pickTarget, rollDamage, spillQueue, stats, swapping, teamOf, turnNumber, wonCoins } from "./battleState";
import { type BonusKind, MAX_PENDING, SLIP_COIN_FRICTION, camera, coins, setCoinSlippery, setSideLid, skillMedalQueue, skillMedalTeams, slipCoin, slipColliders, slipFrictions, tableMat } from "./battleBoard";
import { BAND_SRC_BOTTOM, type EndReason, KO_AFTERGLOW, KO_CAM_TIME, KO_CAM_TIME_SUB, TURN_RESULT_TIME, bandRect, hideBanner, hideTurnResult, popPanel, showBanner, showBigHit, showBonusToast, showEndNotice, showHandoff, showToast, showTurnResult } from "./battleHud";
import { cpuBegin } from "./battleCpu";
import { liveDrop, startLive, stepForward, updateLive } from "./battleLive";
import { endGame } from "./battleMatch";

/** ダメージを与える（HP が 0 になったら、KO の演出をしてから勝負がつく） */
export function applyDamage(side: number, n: number): void {
  if (bs.phase === "over" || !alive(side)) return;
  const f = bs.fighters[side];
  if (LIVE) {
    // 同時モード：攻撃したのは相手のチームの、前に出ている選手。与えたダメージの合計が区切りを越えるごとに、コインが飛び散る
    const att = liveFront(otherTeam(f.team));
    const A = bs.fighters[att];
    const before = Math.floor(A.dmgDealt / LIVE_SPILL_DAMAGE);
    A.dmgDealt += Math.min(n, f.hp);
    stats.dmg[att] += Math.min(n, f.hp);
    if (bs.liveTime < LIVE_GOLD_AT[0]) stats.dmgEarly[att] += Math.min(n, f.hp);
    const spill = Math.floor(A.dmgDealt / LIVE_SPILL_DAMAGE) - before;
    if (spill > 0) spillFrom(side, spill);
  } else if (bs.owner >= 0 && f.team !== teamOf(bs.owner)) {
    const before = Math.floor(bs.turnDamage / SPILL_DAMAGE);
    bs.turnDamage += Math.min(n, f.hp);
    stats.dmg[bs.owner] += Math.min(n, f.hp);
    // このターンのダメージの合計が SPILL_DAMAGE の区切りを越えるごとに、殴られたキャラからコインが飛び散る（ボムメダルの分も数える）
    const spill = Math.floor(bs.turnDamage / SPILL_DAMAGE) - before;
    if (spill > 0) spillFrom(side, spill);
  }
  const wasPinch = inPinch(side);
  f.hp = Math.max(0, f.hp - n);
  bs.screen.setHp(side, f.hp);
  // ピンチになった瞬間に知らせる
  if (!wasPinch && inPinch(side)) {
    bs.screen.popText(side, `ピンチ！ ⚔×${PINCH_ATK}`, "#ff8060");
    bs.screen.flash(side);
  }
  if (f.hp <= 0) {
    // JP 抽選のように、カメラをスクリーンへ寄せ、キャラの動きをスローモーションで見せる
    f.down = true;
    playKo();
    if (aliveOf(f.team).length > 0) {
      // ダブルスで、まだ仲間が残っている：KO の演出だけをして、試合は続ける
      bs.screen.ko(side, false);
      bs.koHold = KO_CAM_TIME_SUB;
      showToast(`${f.char.name}が K.O.！`);
      forgetTarget(side);
      // 同時モード：前の選手が倒れたら、後ろの選手が前に出る
      if (LIVE && liveFront(f.team) === side) stepForward(f.team);
      return;
    }
    bs.screen.ko(side, true);
    bs.koHold = KO_CAM_TIME;
    const names = membersOf(f.team).map((i) => bs.fighters[i].char.name).join("・");
    endGame(otherTeam(f.team), `決まり手：K.O.（${names}${DOUBLES ? "が全員ダウン" : "の HP が 0"}）`, KO_CAM_TIME + KO_AFTERGLOW);
  }
}

/** ダブルスで手持ちが尽きた選手を、戦えなくする（チームの全員が戦えなくなったら負け） */
function knockOutByEmpty(i: number): boolean {
  const f = bs.fighters[i];
  f.down = true;
  bs.screen.ko(i, false);
  playKo();
  showToast(`${f.char.name}は手持ちが尽きて、ダウン`);
  forgetTarget(i);
  if (aliveOf(f.team).length > 0) return false;
  const names = membersOf(f.team).map((k) => bs.fighters[k].char.name).join("・");
  endGame(otherTeam(f.team), `決まり手：手持ち 0 枚（${names}が全員ダウン）`);
  return true;
}

// ---------------------------------------------------------------
// コインやボーナス物が受け皿に落ちたとき
// ---------------------------------------------------------------
export const gainTrails = new GainTrails();
const MAX_TRAILS = 40;
// mul：ダメージの倍率（同時モードで、自分の色のコインが受け皿の相手側の半分に落ちたときは LIVE_AWAY_RATE。ほかは 1）
export const fallQueue: { x: number; y: number; z: number; att: number; mul: number }[] = []; // 物理の計算中に受け皿へ落ちたコイン（描画のときに光を出す）

/** 3D の位置を、画面上の位置（CSS ピクセル）に変換する */
function toScreen(x: number, y: number, z: number): ScreenPoint {
  const v = new THREE.Vector3(x, y, z).project(camera);
  return { x: ((v.x + 1) / 2) * window.innerWidth, y: ((1 - v.y) / 2) * window.innerHeight };
}

/** スクリーンに映ったキャラの位置（画面上）。スマホで帯を出しているときは、帯に映ったキャラの位置 */
function charScreenPos(side: number): ScreenPoint {
  const { u, v } = bs.screen.charUV(side);
  if (bs.screenDark) {
    const k = (v * 512 - bs.screen.viewTop) / (BAND_SRC_BOTTOM - bs.screen.viewTop);
    return { x: bandRect.left + u * bandRect.width, y: bandRect.top + k * bandRect.height };
  }
  return toScreen((u - 0.5) * SCREEN_W, SCREEN_Y + (0.5 - v) * SCREEN_H, WALL_Z + 0.02);
}

/** 受け皿にコインが落ちた（物理の 1 ステップの中で呼ぶ）。手持ちと SP が増え、攻撃の光を出す */
export function onCoinWon(p: { x: number; y: number; z: number }, team: number = -1): void {
  if (LIVE) {
    onCoinWonLive(p, team);
    return;
  }
  if (bs.owner === -1 || bs.phase === "over" || bs.phase === "intro") return;
  // 落ちたコインは攻撃に使われ、手持ちには一部（RETURN_RATE の割合）だけ戻る
  const f = bs.fighters[bs.owner];
  stats.won[bs.owner]++;
  f.returnAcc += RETURN_RATE;
  if (f.returnAcc >= 1) {
    f.returnAcc -= 1;
    f.hand++;
  }
  // スキルを使ったターンは、コインが落ちても SP はたまらない（毎ターン続けてスキルを使えないようにする）
  if (!bs.skillUsed) addSp(bs.owner, SP_PER_COIN * f.char.spRate);
  bs.turnWon++;
  if (bs.turnWon >= BIG_HIT_FROM && (bs.turnWon - BIG_HIT_FROM) % BIG_HIT_EVERY === 0) showBigHit(bs.turnWon);
  bs.quietTime = 0; // まだ落ちてくるので、待ち続ける
  playWin();
  fallQueue.push({ x: p.x, y: p.y, z: p.z, att: bs.owner, mul: 1 });
}

/**
 * 同時モードの持ち主の選手（そのチームの、前に出ている選手）。
 * 持ち主のないコイン・メダルは、受け皿の左右どちらの半分に落ちたかで、チームを決める
 */
function liveOwner(team: number, x: number): number {
  return liveFront(team >= 0 ? (team as TeamNo) : x < 0 ? 0 : 1);
}

/** 同時モードで、受け皿にコインが落ちた：コインの色のチームが攻撃し、SP がたまる（手持ちには戻らない） */
function onCoinWonLive(p: { x: number; y: number; z: number }, team: number): void {
  // 時間切れのあとに落ちたコインは数えない（判定までの待ちが延び続けないように）
  if (bs.phase !== "live" || bs.liveTime >= LIVE_TIME) return;
  const att = liveOwner(team, p.x);
  if (!alive(att)) return;
  stats.won[att]++;
  addSp(att, SP_PER_COIN * bs.fighters[att].char.spRate);
  playWin();
  // 受け皿の相手側の半分に落ちたコインは、ダメージが半分になる（自分の側で押し出すほど得になるように）
  const away = (p.x < 0 ? 0 : 1) !== teamOf(att);
  fallQueue.push({ x: p.x, y: p.y, z: p.z, att, mul: away ? LIVE_AWAY_RATE : 1 });
}

/**
 * サイドの落とし口に落ちたコイン：攻撃にも手持ちにもならない。
 * さらに、落とした枚数だけ、相手の次のターンの始めにスクリーンから相手の台へ降ってくる（相手の得になる）
 */
let sideNoticeAt = -1;
export function onSideLost(p: { x: number; z: number }, team: number = -1): void {
  let gift = true; // 相手の台にコインが 1 枚降るか（文字の「相手に +1」を出すか）
  if (LIVE) {
    // 同時モード：落としたチームの損になり、相手の側へ、相手の色のコインがすぐに 1 枚降る
    if (bs.phase !== "live") return;
    const who = liveOwner(team, p.x);
    stats.side[who]++;
    // ペンギンのスキルで滑りやすくなっている間は、自分のコインがサイドに落ちても、相手の台には降らない
    // （滑らせたコインがサイドへ多く落ち、相手の得ばかりになって弱すぎたため）
    gift = !(slipCoin.team >= 0 && slipCoin.team === teamOf(who) && team === slipCoin.team);
    if (gift) bs.payoutTeam[otherTeam(teamOf(who))]++;
  } else {
    if (bs.owner === -1 || bs.phase === "over" || bs.phase === "intro") return;
    stats.side[bs.owner]++;
    bs.fighters[bs.owner].sideLost++;
  }
  // 続けて落ちたときに文字が重ならないよう、少し間をあける
  if (performance.now() - sideNoticeAt < 400) return;
  sideNoticeAt = performance.now();
  // 落ちた穴の上に「サイド落ち」と出す
  const hx = Math.sign(p.x) * (TABLE_HALF_W - SIDE_GAP_W / 2);
  showSideNotice(toScreen(hx, 0.15, p.z), gift);
  playMiss();
}

/** 台の上の、サイドの穴の上に浮かべる文字 */
function showSideNotice(at: ScreenPoint, gift: boolean): void {
  const el = document.createElement("div");
  el.className = "sideNotice gameUi";
  el.innerHTML = gift ? `サイド落ち<small>相手に +1</small>` : "サイド落ち";
  el.style.left = `${at.x}px`;
  el.style.top = `${at.y}px`;
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), 1300);
}

/** 殴られたキャラから、コインを n 枚はじき飛ばす（スクリーンのそのキャラの下から台へ降る） */
export function spillFrom(side: number, n: number): void {
  if (bs.phase === "over") return;
  // 同時モードには「1 ターン」がないので、1 ターンの上限は設けない
  if (!LIVE) {
    n = Math.min(n, SPILL_MAX_PER_TURN - bs.spillCount);
    if (n <= 0) return;
    bs.spillCount += n;
  }
  const { u } = bs.screen.charUV(side);
  let x = THREE.MathUtils.clamp((u - 0.5) * SCREEN_W, -PAYOUT_HALF_W, PAYOUT_HALF_W);
  // 同時モードでは、攻撃した側の台（半分）に降らせ、攻撃した側の色のコインになる（降らせる位置で色が決まる）
  if (LIVE) x = (teamOf(side) === 0 ? 1 : -1) * (0.6 + Math.random() * (PAYOUT_HALF_W - 0.9));
  for (let i = 0; i < n; i++) spillQueue.push(x);
  // 同時モード：殴られた側の投入枠は減らさない（枠は 4〜8 枚しかなく、減らすとすぐ玉切れになるため）。
  // 殴った側へのごほうびとして、殴った側の台にコインが降るだけにする
  if (LIVE) {
    const att = liveFront(otherTeam(teamOf(side)));
    bs.screen.popText(att, `🪙+${n}`, "#ffe060");
    return;
  }
  // 殴られた側の手持ちから、コインがこぼれ落ちる（手持ちが減り、こぼれたコインは相手の台へ落ちる）
  const f = bs.fighters[side];
  f.hand = Math.max(0, f.hand - n);
  bs.screen.spill(side, n);
}

/** 光を飛ばし、届いたら onArrive を呼ぶ（自動対戦では光を飛ばさず、すぐに呼ぶ） */
function spawnTrail(from: ScreenPoint, to: () => ScreenPoint, color: string, duration: number, size: number, onArrive: () => void): void {
  if (SIM) onArrive();
  else gainTrails.spawn(from, to, color, duration, size, onArrive);
}

/** 落ちたコインから光を飛ばし、スクリーンのキャラに届いたら攻撃させる（毎フレーム） */
export function launchFallTrails(): void {
  for (const p of fallQueue) {
    if (!LIVE && bs.owner === -1) break;
    const att = p.att;
    // 前のコインから COMBO_WINDOW 秒以内ならコンボが続き、途切れていれば 1 から数え直す
    // （同時モードでは、チームごとに数える）
    let c: number;
    if (LIVE) {
      const f = bs.fighters[att];
      f.combo = f.comboTimer > 0 ? f.combo + 1 : 1;
      f.comboTimer = COMBO_WINDOW;
      c = f.combo;
    } else {
      bs.combo = bs.comboTimer > 0 ? bs.combo + 1 : 1;
      bs.comboTimer = COMBO_WINDOW;
      c = bs.combo;
    }
    stats.maxCombo[att] = Math.max(stats.maxCombo[att], c);
    bs.turnMaxCombo = Math.max(bs.turnMaxCombo, c);
    // コンボの数は、攻撃の演出（順番待ちで遅れる）を待たずに、落ちた瞬間に出す
    bs.screen.showCombo(teamOf(att), c);
    // コインラッシュは、交互モードでは 1 ターンに 1 回。同時モードでは、10 コンボに届くたびに起きる
    if (c === RUSH_COMBO && (LIVE || !bs.rushDone)) {
      bs.rushDone = true;
      // 10 コンボごと：コインラッシュ。スクリーンからコインがどっと降り、しばらくプッシャーが速くなる
      const rushCoins = LIVE ? LIVE_RUSH_COINS : RUSH_COINS;
      if (LIVE) bs.payoutTeam[teamOf(att)] += rushCoins;
      else bs.payoutLeft += rushCoins;
      bs.rushLeft = Math.max(bs.rushLeft, RUSH_TIME);
      bs.screen.showCutIn(att, "コインラッシュ！", `${c} COMBO　🪙×${rushCoins}`);
      bs.screen.flash(att);
      playJackpot();
    } else if (c % COMBO_BONUS_EVERY === 0 && c < RUSH_COMBO) {
      // コンボの節目：スクリーンからコインのごほうびが降ってくる（このターンの投入分として待つ）
      const bonusCoins = LIVE ? LIVE_COMBO_BONUS_COINS : COMBO_BONUS_COINS;
      if (LIVE) bs.payoutTeam[teamOf(att)] += bonusCoins;
      else bs.payoutLeft += bonusCoins;
      bs.screen.popText(att, `🪙×${bonusCoins}`, "#ffe060");
      bs.screen.flash(att);
      playReach();
    }
    popPanel(att, "gain");
    const hit = () => {
      bs.pendingHits--;
      // 同時モード：光が届くまでに交代していたら、いま前に出ている選手が攻撃する
      const who = LIVE ? liveFront(teamOf(att)) : att;
      // 相手とダメージは、攻撃の動きを始めるときに決める（それまでに相手が倒れていたら、もう 1 人を狙う）
      bs.screen.attack(who, c, () => {
        const target = pickTarget(who);
        if (target < 0) return null;
        const roll = rollDamage(who, target, c, p.mul);
        const dmg = roll.dmg;
        // 相手が交代で入れ替わっている間は、攻撃が当たらない
        const miss = roll.miss || (LIVE && swapping(teamOf(target)));
        return {
          target,
          text: String(dmg),
          miss,
          lethal: !miss && dmg >= bs.fighters[target].hp,
          onImpact: () => {
            if (miss) playDodge();
            else {
              playHit(c);
              applyDamage(target, dmg);
            }
          },
        };
      });
    };
    bs.pendingHits++;
    if (gainTrails.count >= MAX_TRAILS) hit();
    else spawnTrail(toScreen(p.x, p.y, p.z), () => charScreenPos(att), teamOf(att) === 0 ? "#ffd040" : "#40c8ff", 0.6, 6, hit);
  }
  fallQueue.length = 0;
}

/** ボーナス物が受け皿に落ちた：そのターンのキャラに特殊効果 */
export function onBonusWon(kind: BonusKind, p: { x: number; y: number; z: number }, owner = -1): void {
  if (LIVE ? bs.phase !== "live" || bs.liveTime >= LIVE_TIME : bs.owner === -1 || bs.phase === "over" || bs.phase === "intro") return;
  // 同時モードでは、台のメダルに持ち主はなく、受け皿の左右どちらの半分に落ちたかで、得をするチームが決まる。
  // スキルで落としたメダル（ウサギ・コアラ）は、どちらの半分に落ちても、スキルを使ったチームの得になる
  // （素早さダウンのメダルなら、受け皿に落とせば相手の回復が遅くなる）
  const side = LIVE ? liveOwner(owner, p.x) : bs.owner;
  const f = bs.fighters[side];
  const n = Math.round(kind.amount * f.char.bonusRate);
  bs.quietTime = 0;
  playFanfare();
  switch (kind.id) {
    case "heal":
      heal(side, n);
      showBonusToast(side, kind.name, `HP ＋${n}`);
      break;
    case "bomb": {
      // 敵への効果は、狙っている相手 1 人だけに効く
      const foe = pickTarget(side);
      bs.pendingHits++;
      spawnTrail(toScreen(p.x, p.y, p.z), () => charScreenPos(side), "#ff6020", 0.6, 10, () => {
        bs.pendingHits--;
        bs.screen.attack(side, 0, () => {
          // 光が届くまでに相手が倒れていたら、もう 1 人を狙う
          const target = alive(foe) ? foe : pickTarget(side);
          if (target < 0) return null;
          // 同時モード：相手が交代で入れ替わっている間は、ボムも当たらない
          const miss = LIVE && swapping(teamOf(target));
          return {
            target,
            text: `BOMB ${n}`,
            miss,
            lethal: !miss && n >= bs.fighters[target].hp,
            onImpact: () => {
              if (miss) {
                playDodge();
                return;
              }
              playHit(6);
              applyDamage(target, n);
            },
          };
        });
      });
      showBonusToast(side, kind.name, DOUBLES && foe >= 0 ? `${bs.fighters[foe].char.name}に ${n} ダメージ` : `相手に ${n} ダメージ`);
      break;
    }
    case "bag":
      // 同時モードでは、投入枠が増える（上限を超えてもよい。超えた分を使い切るまで、枠は回復しない）
      f.hand += n;
      bs.screen.popText(side, `🪙+${n}`, "#ffe060");
      popPanel(side, "gain");
      showBonusToast(side, kind.name, `コイン ＋${n}`);
      break;
    case "shower":
      if (LIVE) bs.payoutTeam[teamOf(side)] += n;
      else bs.payoutLeft += n;
      bs.screen.popText(side, `台🪙+${n}`, "#80d0ff");
      showBonusToast(side, kind.name, `台にコイン ＋${n}`);
      break;
    case "rush":
      if (LIVE) bs.rushDropTeam[teamOf(side)] += n;
      else bs.rushDrop += n;
      bs.rushLeft = Math.max(bs.rushLeft, RUSH_TIME);
      bs.screen.showCutIn(side, "ラッシュ！", `🪙×${n}`);
      showBonusToast(side, kind.name, `上の段にコイン ＋${n}`);
      break;
    case "sp":
      addSp(side, n);
      bs.screen.popText(side, `SP +${n}`, "#d090ff");
      bs.screen.flash(side);
      showBonusToast(side, kind.name, `SP ＋${n}`);
      break;
    case "spdUp":
      // 同時モードでは、しばらく投入枠の回復が速くなる
      if (LIVE) f.hasteLeft = LIVE_MEDAL_SPEED_TIME;
      else addAtb(side, n / 100);
      bs.screen.popText(side, "素早さ↑", "#60f0a0");
      bs.screen.flash(side);
      showBonusToast(side, kind.name, "素早さ↑");
      break;
    case "spdDown": {
      const foe = pickTarget(side);
      if (foe < 0) break;
      // 同時モードでは、しばらく相手の投入枠の回復が遅くなる
      if (LIVE) bs.fighters[foe].slowLeft = LIVE_MEDAL_SPEED_TIME;
      else addAtb(foe, -n / 100);
      bs.screen.popText(foe, "素早さ↓", "#90a0ff");
      showBonusToast(side, kind.name, DOUBLES ? `${bs.fighters[foe].char.name}の素早さ↓` : "相手の素早さ↓");
      break;
    }
  }
}

// ---------------------------------------------------------------
// スキル（1 キャラに 1 つ。自分のターンの投入中に、SP を使って発動する。1 ターンに 1 回まで）
// ---------------------------------------------------------------
const SKILL_RUSH_TIME = 10; // タヌキのスキルで、プッシャーが速く動く秒数
export const SKILL_SLIP_TIME = 6; // ペンギンのスキルで、台の上が滑りやすい秒数（10 秒では、はまったときに強すぎた）
// 滑りやすいときの床とプッシャーの摩擦（ふだんは 0.3〜0.5）。
// ふだんはコインの摩擦 0.55 との平均（床 0.43・プッシャー 0.53）がかかるが、滑りやすいときはこの値がそのままかかる。
// 0.03 や 0.15 では滑りすぎて、ペンギンが強くなりすぎたので 0.2 にした（床はふだんの約半分）
const SLIP_FRICTION = 0.2;

/** 台の上の滑りやすさを切り替える（床とプッシャーの摩擦を下げ、床を氷のような青に光らせる） */
export function setSlippery(on: boolean, team = -1): void {
  // 同時モード：台は両チームで使うので、スキルを使ったチームのコインだけを滑りやすくする
  if (LIVE) {
    // 滑っている間は、その側のサイドの落とし口にふたをする（滑ったコインが横へ逃げず、前の受け皿へ向かうように）
    if (on && team >= 0) {
      setCoinSlippery(team, true, SLIP_COIN_FRICTION);
      setSideLid(team, true);
    } else if (!on && slipCoin.team >= 0) {
      setSideLid(slipCoin.team, false);
      setCoinSlippery(slipCoin.team, false, SLIP_COIN_FRICTION);
    }
    return;
  }
  slipColliders.forEach((c, i) => {
    c.setFriction(on ? SLIP_FRICTION : slipFrictions[i]);
    // コインの摩擦と平均せずに、低い方（床の値）を使わせる
    c.setFrictionCombineRule(on ? RAPIER.CoefficientCombineRule.Min : RAPIER.CoefficientCombineRule.Average);
  });
  tableMat.emissive.setHex(on ? 0x2060a0 : 0x000000);
  tableMat.roughness = on ? 0.05 : 0.35;
}

export function canUseSkill(side: number): boolean {
  // 同時モード：試合中はいつでも使える（使ったあと、しばらくは使えない）
  if (LIVE) {
    const f = bs.fighters?.[side];
    if (!f || bs.phase !== "live" || bs.paused || bs.koHold > 0 || !alive(side) || bs.liveTime >= LIVE_TIME) return false;
    // ダブルスでは、前に出ている選手だけが使える（後ろの選手の SP は、そのまま残る）
    if (liveFront(f.team) !== side) return false;
    return f.skillCd <= 0 && f.sp >= f.char.skill.cost;
  }
  if (bs.phase !== "turn" || bs.owner !== side || bs.paused || bs.skillUsed) return false;
  return bs.fighters[side].sp >= bs.fighters[side].char.skill.cost;
}

export function useSkill(side: number): void {
  if (!canUseSkill(side)) return;
  const f = bs.fighters[side];
  const sk = f.char.skill;
  f.sp -= sk.cost;
  if (LIVE) f.skillCd = LIVE_SKILL_COOLDOWN;
  else bs.skillUsed = true;
  const team = teamOf(side);
  stats.skill[side]++;
  bs.screen.showCutIn(side, sk.name, "");
  bs.screen.skillPose(side);
  bs.screen.flash(side);
  playSkill();
  switch (sk.effect) {
    case "maxDrops10":
      // 同時モード：投入枠が 5 枚増える（10 枚まで。上限を超えた分を使い切るまで、枠は回復しない）。
      // 以前は「10 枚にする」だったが、撃ち切ってから使うと一気に 10 枚戻り、攻撃力の高さと合わせて強すぎたので変えた
      // さらに 5 枚から 4 枚に減らした（自動対戦で、まだ勝率が高かったため）
      if (LIVE) f.hand = Math.max(f.hand, Math.min(10, f.hand + LIVE_PANDA_ADD));
      else bs.maxDrops = Math.max(bs.maxDrops, 10);
      break;
    case "speedMedals":
      // メダルの効果は、ふだんのメダルと同じく、受け皿に落ちたときの番のキャラに出る
      skillMedalQueue.push("spdUp", "spdDown");
      skillMedalTeams.push(team, team);
      break;
    case "rushBombMedals":
      skillMedalQueue.push("rush", "bomb");
      skillMedalTeams.push(team, team);
      break;
    case "slipperyTable":
      if (bs.slipLeft > 0) setSlippery(false);
      // 同時モードでは自分の色のコインにしか効かないので、長めにする
      bs.slipLeft = LIVE ? LIVE_SLIP_TIME : SKILL_SLIP_TIME;
      setSlippery(true, team);
      bs.screen.popText(side, "つるつる！", "#a0e0ff");
      break;
    case "slowFoe": {
      // 狙っている相手 1 人だけに効く
      const foe = pickTarget(side);
      if (foe < 0) break;
      if (LIVE) bs.fighters[foe].slowLeft = LIVE_SPEED_TIME;
      else addAtb(foe, -SLOW_FOE);
      bs.screen.popText(foe, "⚡↓", "#90a0ff");
      break;
    }
    case "hasteSelf":
      // 同時モード：しばらく投入枠の回復が速くなる
      if (LIVE) {
        // 投入枠をすぐ満タンにすると、撃ち切ってから使ったときに一気に戻って強すぎたので、回復が速くなるだけにした
        f.hasteLeft = LIVE_HASTE_SELF_TIME;
      } else addAtb(side, HASTE_SELF);
      bs.screen.popText(side, "⚡↑", "#60f0a0");
      break;
    case "pusherRush":
      bs.rushLeft = Math.max(bs.rushLeft, SKILL_RUSH_TIME);
      // 同時モード：プッシャーは 1 本なので相手にも効く。その分、自分の側の上の段にコインを降らせ、自分の得を多くする
      if (LIVE) {
        bs.rushDropTeam[team] += LIVE_TANUKI_COINS;
        bs.screen.popText(side, `🪙+${LIVE_TANUKI_COINS}`, "#ffd75a");
      }
      break;
    case "upperRain6":
      if (LIVE) bs.rushDropTeam[team] += 6;
      else bs.rushDrop += 6;
      bs.screen.popText(side, "🪙+6", "#ffd75a");
      break;
  }
}

// ---------------------------------------------------------------
// ターンの進め方
// ---------------------------------------------------------------
/** コインを 1 枚投入する（そのキャラのターンで、上限に達していないときだけ） */
export function requestDrop(side: number): void {
  if (LIVE) {
    liveDrop(side);
    return;
  }
  if (bs.phase !== "turn" || bs.owner !== side || bs.paused) return;
  const l = bs.launchers[teamOf(side)];
  if (bs.drops >= bs.maxDrops || bs.fighters[side].hand - l.pending <= 0 || l.pending >= MAX_PENDING) return;
  stats.put[side]++;
  bs.drops++;
  l.pending++;
  // 上限まで投入したら、コインが落ちきるのを待つ段階へ
  if (bs.drops >= bs.maxDrops) finishInput();
}

/**
 * 投入を終えて、コインが落ちきるのを待つ段階へ
 * @param why 終えた理由（full：上限まで投入した／end：ターン終了の操作／time：時間切れ／empty：手持ちが尽きた）
 */
export function finishInput(why: EndReason = "full"): void {
  if (bs.phase !== "turn") return;
  // 投入しなかった枠（基準の 6 枚に足りない分）が、相手の次のターンのガードになる
  const side = bs.owner;
  const guard = guardFor(bs.drops);
  bs.fighters[side].guard = guard;
  // 上限まで使わずに終えたときは、なぜ終わったのかを画面の真ん中に出す
  if (why !== "full" && bs.drops < bs.maxDrops) showEndNotice(side, why, guard);
  if (guard > 0) {
    bs.screen.popText(side, `🛡${Math.round(guard * 100)}%`, "#90e0ff");
    playHeal();
  }
  bs.phase = "settle";
  bs.phaseTime = 0;
  bs.quietTime = 0;
}

/** 投入した枚数から決まるガードの割合（基準の 6 枚に足りない枠 1 つにつき 10%。キャラの上限には関係しない） */
export function guardFor(n: number): number {
  return Math.max(0, GUARD_BASE_DROPS - n) * GUARD_PER_SLOT;
}

/** 投了するチーム（いま操作している人のチーム。人がいなければ -1） */
function resignTeam(): TeamNo | -1 {
  const c = controller();
  return c >= 0 ? teamOf(c) : -1;
}

/**
 * 投了できるか：いま操作している人のチームの人が、全員「ダウン」か「手持ちが 0 枚」のときだけ
 * （何もできずに待つしかないため）。手持ちが 0 枚の人がいるときは、その人の番のときだけ。
 * 同じチームに人が 2 人いるときは、もう 1 人がまだ戦えるなら投了できない（1 人の判断でチームの負けにしない）。
 * 押し間違えないよう、投了できないときはボタン自体を出さない
 */
export function canResign(): boolean {
  if (DEMO || LIVE) return false; // デモでは投了しない（CPU が最後まで戦う）。同時モードは手持ちが尽きないので、投了はない
  if (bs.paused || (bs.phase !== "turn" && bs.phase !== "settle")) return false;
  const team = resignTeam();
  if (team === -1) return false;
  const hs = humansOf(team);
  // ダブルスで人が全員先に倒れたときは、バディの戦いを見守るか、投了して終えるかを選べる
  if (hs.every((i) => bs.fighters[i].down)) return true;
  const empty = (i: number) => bs.fighters[i].down || bs.fighters[i].hand - (bs.owner === i ? bs.launchers[teamOf(i)].pending : 0) <= 0;
  return hs.includes(bs.owner) && hs.every(empty);
}

export function resign(): void {
  if (!canResign()) return;
  // ダブルスでも、投了するとチームの負けになる
  const team = resignTeam() as TeamNo;
  const hs = humansOf(team);
  const names = hs.map((i) => bs.fighters[i].char.name).join("・");
  const why = hs.every((i) => bs.fighters[i].down) ? "がダウンし" : "の手持ちが 0 枚で";
  endGame(otherTeam(team), `決まり手：投了（${names}${why}、投了）`, 1);
}

/** ターン終了ボタン（人の番で、1 枚以上投入した後だけ押せる） */
export function canEndTurn(): boolean {
  return !DEMO && bs.phase === "turn" && isHuman(bs.owner) && bs.drops >= 1 && !bs.paused;
}

// ---------------------------------------------------------------
// 順番（素早さ）：両者のゲージが素早さの速さで進み、先に右端（1）に届いた方の番になる。
// 番を終えると、そのキャラのゲージは左端へ戻る。素早いキャラは、続けて番が回ってくることもある
// ---------------------------------------------------------------
const SLOW_FOE = 0.6; // イヌのスキルで、相手のゲージが戻る量
const HASTE_SELF = 0.8; // ネコのスキルで、自分のゲージが進む量（番を終えても 0.8 から始まるので、続けて番が回ってきやすい）
const ATB_MIN = -0.8; // ゲージが戻りすぎないようにする下限

const ORDER_WAIT = 0.25; // 順番のゲージが進み始めるまでの秒数
const ORDER_BOOST_WAIT = 0.35; // 素早さアップで一気に進んだあと、続きを進めるまでの秒数
const ORDER_RATE = 0.9; // ゲージを進める速さ（素早さ 1 のキャラが、1 秒でゲージの 0.9 だけ進む）

/** 順番のゲージを進める段階に入る（どちらかが右端に届いたら、その側の番になる） */
function startOrder(): void {
  bs.phase = "order";
  bs.phaseTime = 0;
  orderBoosted = false;
}
let orderBoosted = false; // この段階で、貯めておいたゲージの前進を済ませたか

/**
 * 両者のゲージを t（素早さ 1 で進む量）だけ進める。途中でどちらかが右端（1）に届いたら、
 * そこで止めて、その側を返す（届かなければ -1）
 */
function stepOrder(t: number): number {
  const live = bs.fighters.filter((f) => alive(f.idx));
  const need = Math.max(0, Math.min(...live.map((f) => (1 - f.atb) / f.char.spd)));
  if (need > t) {
    for (const f of live) f.atb += t * f.char.spd;
    bs.clock += t;
    return -1;
  }
  return advanceOrder();
}

/** ゲージを、だれかが右端に届くところまで一気に進めて、次の手番のキャラを決める（倒れた選手は除く） */
function advanceOrder(): number {
  const live = bs.fighters.filter((f) => alive(f.idx));
  // 先に 1 に届くまでの時間だけ、全員のゲージを進める
  const t = Math.max(0, Math.min(...live.map((f) => (1 - f.atb) / f.char.spd)));
  for (const f of live) f.atb += t * f.char.spd;
  bs.clock += t;
  const ready = live.filter((f) => f.atb >= 1 - 1e-6);
  // 同時に届いたら、ゲージの多い方。それも同じなら、前の番ではなかった方。それも同じなら番号の小さい方（最初は 1P）
  ready.sort((a, b) => {
    if (Math.abs(a.atb - b.atb) > 1e-6) return b.atb - a.atb;
    const pa = a.idx === bs.prevOwner ? 1 : 0;
    const pb = b.idx === bs.prevOwner ? 1 : 0;
    return pa - pb || a.idx - b.idx;
  });
  return ready[0].idx;
}

/**
 * ゲージを動かす（メダルやスキル）。
 * 進める分は、番を終えて左端から始めるときにまとめて一気に進める（番の途中で右端を越えてもむだにならない）。
 * 戻す分は、すぐに戻す（左端より下には、下限まで貯めておく）
 */
function addAtb(side: number, n: number): void {
  const f = bs.fighters[side];
  if (n > 0) f.boost += n;
  else f.atb = Math.max(ATB_MIN, f.atb + n);
}

/** その選手が、この番でゴールドラッシュをもらえるか（まだもらっていないゴールドラッシュターンを過ぎていれば） */
function goldDue(side: number): boolean {
  const reached = GOLD_TURNS.filter((t) => turnNumber() >= t).length;
  return bs.fighters[side].gold < reached;
}

/** 次の手番の表示を出す */
function showTurnBanner(): void {
  bs.phase = "banner";
  bs.phaseTime = 0;
  const side = bs.nextOwner;
  const gold = goldDue(side);
  const again = bs.prevOwner === side ? "（連続！）" : "";
  const who = `${turnName(side)}のターン` + again + (gold ? "　★ゴールドラッシュ★" : "");
  bs.screen.turn = turnNumber();
  // だれの番かは画面の帯（showBanner）で出すので、スクリーンには文字を出さない
  showBanner(`TURN ${turnNumber()}`, who, teamOf(side));
  playTurn();
  // 人が 2 人以上のときは、操作する人が変わる番で止めて、端末を渡してもらう（同じ人が続く番と、CPU の番では止めない）
  if (isHuman(side) && HUMANS > 1 && side !== bs.handoffFrom) showHandoff(side);
}

/** 帯に出す、番の選手の呼び方 */
function turnName(side: number): string {
  const name = bs.fighters[side].char.name;
  // 人が 1 人だけのトーナメント：これまでどおり「あなた」「CPU」、ダブルスは「バディ（○○）」「敵の○○」
  if (HUMANS === 1) {
    if (side === 0) return "あなた";
    if (!DOUBLES) return "CPU ";
    return teamOf(side) === 0 ? `バディ（${name}）` : `敵の${name}`;
  }
  // 人が 2 人以上：「1P（○○）」「CPU（○○）」
  const label = bs.matchPlayers[side] > 0 ? `${bs.matchPlayers[side]}P` : "CPU";
  return `${label}（${name}）`;
}

/** 手番を始める */
function startTurn(): void {
  bs.owner = bs.nextOwner;
  bs.phase = "turn";
  bs.phaseTime = 0;
  bs.turnLeft = TURN_TIME;
  bs.drops = 0;
  bs.maxDrops = bs.fighters[bs.owner].char.maxDrops;
  bs.combo = 0;
  bs.comboTimer = 0;
  // 前の自分のターンのガードは、相手のターンが終わったので解く
  bs.fighters[bs.owner].guard = 0;
  bs.skillUsed = false;
  bs.turnCoins = [];
  bs.screen.owner = bs.owner;
  bs.screen.message = "";
  hideBanner();
  // 攻撃の相手：1P が枠で選んでいなければ、くじで決める（敵の CPU とバディは、いつもくじ）
  bs.turnTarget = -1;
  pickTarget(bs.owner);
  // 相手のチームが前のターンにサイドへ落とした分が、スクリーンからこちらの台へ降ってくる
  // （ダブルスでは、相手の 2 人が落とした分を合わせて、こちらのどちらかの番にまとめて降る）
  const opps = membersOf(otherTeam(teamOf(bs.owner))).map((i) => bs.fighters[i]).filter((f) => f.sideLost > 0);
  if (opps.length > 0) {
    const n = opps.reduce((s, f) => s + f.sideLost, 0);
    for (const f of opps) f.sideLost = 0;
    bs.payoutLeft += n;
    bs.screen.popText(bs.owner, `🪙+${n}`, "#ffe060");
    showToast(`${opps.map((f) => f.char.name).join("・")}のサイド落ち ${n} 枚が、スクリーンから降ってくる`);
  }
  bs.turnWon = 0;
  bs.turnDamage = 0;
  bs.turnMaxCombo = 0;
  bs.rushDone = false;
  bs.spillCount = 0;
  // ゴールドラッシュ：ゴールドラッシュターンになってから最初の自分の番に、スクリーンからコインが降ってくる（1 キャラ 1 回）
  if (goldDue(bs.owner)) {
    // 2 つのゴールドラッシュターンを続けて過ぎていても、1 回分だけにする
    bs.fighters[bs.owner].gold = GOLD_TURNS.filter((t) => turnNumber() >= t).length;
    bs.payoutLeft += GOLD_TURN_COINS;
    bs.screen.showCutIn(bs.owner, "ゴールドラッシュ！", `🪙×${GOLD_TURN_COINS}`);
    playJackpot();
  }
  // 人の番なら、その人が操作する（自動対戦とデモでは、人の番も CPU が動かす）
  if (isHuman(bs.owner)) {
    bs.lastHuman = bs.owner;
    bs.handoffFrom = bs.owner;
  } else cpuBegin();
}

/** 手番を終える（コインが落ちきったとき） */
function endTurn(): void {
  if (bs.owner === -1) return;
  // 手持ちが尽きたら負け（相手のターンには増えないため）。ダブルスでは、その選手だけが戦えなくなる
  if (bs.fighters[bs.owner].hand <= 0) {
    if (DOUBLES) {
      if (knockOutByEmpty(bs.owner)) return;
    } else {
      endGame(otherTeam(teamOf(bs.owner)), `決まり手：手持ち 0 枚（${bs.fighters[bs.owner].char.name}のコインが尽きた）`);
      return;
    }
  }
  // 攻撃が当たったターンは、合計ダメージをしばらく見せてから次へ進む
  if (bs.turnDamage > 0) {
    showTurnResult(bs.owner, bs.turnDamage, bs.turnWon, bs.turnMaxCombo);
    bs.phase = "result";
    bs.phaseTime = 0;
    return;
  }
  nextHalf();
}

/** 次の手番へ（15 ターンを終えたら HP で判定する） */
function nextHalf(): void {
  hideTurnResult();
  // 番を終えたキャラのゲージは、左端（0）から始める
  if (bs.owner !== -1) bs.fighters[bs.owner].atb = 0;
  bs.prevOwner = bs.owner;
  bs.half++;
  for (let i = mods.length - 1; i >= 0; i--) if (mods[i].to < bs.half) mods.splice(i, 1);
  // 15 ターンを終えたかどうかは、次の番が決まったときに調べる（updatePhase の order）
  startOrder();
}

/** 15 ターンを終えたとき：HP の多い方の勝ち（ダブルスでは 2 人の合計）。同じなら引き分け */
export function judgeByHp(): void {
  const hpOf = (team: TeamNo) => membersOf(team).reduce((s, i) => s + (bs.fighters[i].down ? 0 : bs.fighters[i].hp), 0);
  const a = hpOf(0);
  const b = hpOf(1);
  const reason = LIVE ? `決まり手：判定（時間切れ。HP ${DOUBLES ? "の合計 " : ""}${a} 対 ${b}）` : `決まり手：判定（${MAX_TURNS} ターン終了。HP ${DOUBLES ? "の合計 " : ""}${a} 対 ${b}）`;
  if (a === b) endGame(2, reason);
  else endGame(a > b ? 0 : 1, reason);
}

/** このターンに投入したコインが、すべて止まった（または台から落ちた）か */
function turnCoinsLanded(): boolean {
  // プッシャーの前後の速さ。プッシャーに押されて一緒に動いているコインも「止まった」とみなす
  const amp = (PUSHER_FRONT_MAX - PUSHER_FRONT_MIN) / 2;
  const pusherVz = ((amp * 2 * Math.PI) / PUSHER_PERIOD) * Math.sin(2 * Math.PI * bs.pusherPhase);
  const slow = SETTLE_SPEED * SETTLE_SPEED;
  // 一度止まったコインは、あとで揺れても待たない（リストから外す）
  bs.turnCoins = bs.turnCoins.filter((c) => {
    if (!coins.includes(c) || wonCoins.has(c)) return false;
    const v = c.linvel();
    const side = v.x * v.x + v.y * v.y;
    if (side + v.z * v.z <= slow) return false;
    const dz = v.z - pusherVz;
    return side + dz * dz > slow;
  });
  return bs.turnCoins.length === 0;
}

/** 進行の段階ごとの処理（毎フレーム。一時停止中は呼ばない） */
export function updatePhase(dt: number): void {
  bs.phaseTime += dt;
  bs.comboTimer = Math.max(0, bs.comboTimer - dt);
  switch (bs.phase) {
    case "intro":
      if (bs.phaseTime > 2.2) {
        bs.screen.showVs = false; // 戦闘が始まったら、スクリーンの「VS」は消す
        if (LIVE) startLive();
        else startOrder();
      }
      break;
    case "order": {
      // 番を終えたアイコンが左端へ戻るのを少し待ってから、両者のゲージを素早さに合わせて進める
      if (bs.phaseTime < ORDER_WAIT) break;
      // 素早さアップのメダルやスキルで貯めた分を、左端から一気に進める
      if (!orderBoosted) {
        orderBoosted = true;
        let boosted = false;
        for (const f of bs.fighters) {
          if (f.boost > 0) {
            f.atb += f.boost;
            f.boost = 0;
            boosted = true;
          }
        }
        if (boosted) {
          bs.phaseTime = ORDER_WAIT - ORDER_BOOST_WAIT; // 一気に進んだのが見えるよう、少し待つ
          playReach();
          break;
        }
      }
      const next = stepOrder(dt * ORDER_RATE);
      if (next >= 0) {
        // 次の番が 16 ターン目に入っていたら、15 ターンを終えたので HP で判定する
        if (turnNumber() > MAX_TURNS) {
          judgeByHp();
          break;
        }
        bs.nextOwner = next;
        playReelStop();
        showTurnBanner();
      }
      break;
    }
    case "banner":
      // 交代の確認を出しているときは、押されるまで待つ。
      // 表示の長さは、以前の 1.6 秒では毎ターン待たされる感じがあったので、読める範囲で 1.3 秒に縮めた
      if (bs.phaseTime > 1.3 && !bs.waitingHandoff) startTurn();
      break;
    case "result":
      if (bs.phaseTime > TURN_RESULT_TIME) nextHalf();
      break;
    case "turn": {
      // ダブルスで 1 人目が倒れた演出（カメラがスクリーンへ寄っている間）は、持ち時間を減らさない
      if (bs.koHold <= 0) bs.turnLeft -= dt;
      const side = bs.owner;
      const l = bs.launchers[teamOf(side)];
      if (bs.turnLeft <= 0) {
        // 時間切れ。1 枚も投入していなければ、1 枚だけ自動で投入する
        if (bs.drops === 0 && bs.fighters[side].hand > 0) {
          bs.drops++;
          l.pending++;
        }
        finishInput("time");
      } else if (bs.drops >= 1 && bs.fighters[side].hand - l.pending <= 0) {
        // 手持ちが尽きたら、それ以上は投入できないので終える
        finishInput("empty");
      }
      break;
    }
    case "settle": {
      // 投入したコインがすべて止まり、受け皿へ何も落ちない時間がプッシャーの 1.5 往復分続いたら、
      // 落ちきったとみなして相手のターンへ（それまでに落ちたコインは、すべて自分の攻撃になる）
      const l = bs.launchers[teamOf(bs.owner)];
      if (l.busy || bs.payoutLeft > 0 || spillQueue.length > 0 || bs.rushDrop > 0 || !turnCoinsLanded()) bs.quietTime = 0;
      else bs.quietTime += dt;
      // 手持ちが 0 枚のときは負けが決まってしまうので、押し出しでコインが落ちて持ち直すのを長めに待つ
      const empty = bs.fighters[bs.owner].hand <= 0;
      const settled = bs.quietTime >= (empty ? QUIET_TIME_EMPTY : QUIET_TIME) || bs.phaseTime >= (empty ? SETTLE_MAX_EMPTY : SETTLE_MAX);
      if (settled && bs.pendingHits === 0 && !bs.screen.busy && fallQueue.length === 0) endTurn();
      break;
    }
    case "live":
      updateLive(dt);
      break;
    default:
      break;
  }
}
