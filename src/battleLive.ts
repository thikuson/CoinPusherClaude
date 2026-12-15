// バトルモードの同時モード（?battle&vs=1-C&rule=live）の進行
//
// 交互モード（順番制）と違い、両チームが同時にコインを投入して戦う。いまはシングルス（1 対 1）だけ
// ・コインには持ち主のチームの色が付いている（左は金色、右は青みがかった銀色）。最初に台にあるコインは、台の左半分が左、右半分が右のもの
// ・受け皿に落ちたコインは、色のチームの攻撃になる（相手の色のコインを押し出すと、相手の攻撃になる）。メダルは受け皿の左右どちらに落ちたかで決まる
// ・投入できるコイン（投入枠）は、時間とともに 1 枚ずつ回復する（上限はキャラの 1 ターンの上限。回復の速さは素早さで決まる）
// ・残っている投入枠が多いほど、受けるダメージが減る（満タンで半分）
// ・制限時間（3 分）が過ぎたら HP で判定。HP が 0 になれば K.O.
// ・攻撃力と防御力の差は、前半は効かず、ゴールドラッシュのたびに効いてくる（速攻型と晩成型）

import { playJackpot } from "./sound";
import { GOLD_TURN_COINS, LIVE_GOLD_AT, LIVE_GUARD_MAX, LIVE_HASTE, LIVE_REGEN, LIVE_SLOW, LIVE_TIME } from "./battleConfig";
import { alive, bs, isHuman, livePower, stats, teamOf } from "./battleState";
import { MAX_PENDING } from "./battleBoard";
import { fallQueue, judgeByHp } from "./battleTurn";
import { hideBanner, showToast } from "./battleHud";
import { cpuLiveBegin } from "./battleCpu";

const END_WAIT_MAX = 4; // 時間切れのあと、飛んでいる攻撃が届くのを待つ最長の秒数

/** 同時モードの試合を始める（試合開始の演出が終わったとき） */
export function startLive(): void {
  bs.phase = "live";
  bs.phaseTime = 0;
  bs.owner = -1;
  bs.screen.owner = -1;
  bs.screen.message = "";
  hideBanner();
  const firstHuman = bs.fighters.findIndex((f) => isHuman(f.idx));
  bs.lastHuman = firstHuman;
  cpuLiveBegin();
  showToast(`前半戦：${powerText()}`);
}

/** 攻撃力と防御力の差が、いまどれだけ効くかの説明 */
function powerText(): string {
  const w = livePower();
  if (w <= 0) return "攻撃力と防御力の差はまだ効かない（落とした枚数の勝負）";
  if (w >= 1) return "攻撃力と防御力の差が、すべて効く";
  return `攻撃力と防御力の差が ${Math.round(w * 100)}% 効く`;
}

/** 投入枠が 1 枚回復するまでの秒数 */
export function regenTime(side: number): number {
  const f = bs.fighters[side];
  let rate = f.char.spd / LIVE_REGEN;
  if (f.hasteLeft > 0) rate *= LIVE_HASTE;
  if (f.slowLeft > 0) rate *= LIVE_SLOW;
  return 1 / rate;
}

/** 試合の残り秒数 */
export function liveLeft(): number {
  return Math.max(0, LIVE_TIME - bs.liveTime);
}

/**
 * 投入できるか（試合中で、時間切れ前で、投入枠が残っていれば）。
 * 連打したときは、交互モードと同じく投入機にためて（3 枚まで）、順に転がす
 */
export function canLiveDrop(side: number): boolean {
  if (bs.phase !== "live" || bs.paused || bs.koHold > 0 || bs.liveTime >= LIVE_TIME || !alive(side)) return false;
  const f = bs.fighters[side];
  return f.hand > 0 && bs.launchers[teamOf(side)].pending < MAX_PENDING;
}

/** 同時モードで、コインを 1 枚投入する（投入枠を 1 つ使う） */
export function liveDrop(side: number): void {
  if (!canLiveDrop(side)) return;
  const f = bs.fighters[side];
  f.hand--;
  stats.put[side]++;
  bs.launchers[teamOf(side)].pending++;
}

/** 同時モードの毎フレームの処理（一時停止中は呼ばない） */
export function updateLive(dt: number): void {
  // K.O. の演出（カメラがスクリーンへ寄っている間）は、時間を止める
  if (bs.koHold > 0) return;
  bs.liveTime += dt;
  // ゴールドラッシュ：決まった時刻に、両チームの側へ、それぞれの色のコインが降ってくる
  if (bs.liveGold < LIVE_GOLD_AT.length && bs.liveTime >= LIVE_GOLD_AT[bs.liveGold]) {
    bs.liveGold++;
    for (const f of bs.fighters) {
      if (!alive(f.idx)) continue;
      bs.payoutTeam[f.team] += GOLD_TURN_COINS;
      bs.screen.showCutIn(f.idx, "ゴールドラッシュ！", `🪙×${GOLD_TURN_COINS}`);
    }
    showToast(`★ゴールドラッシュ★　両方の台にコインが降ってくる　${powerText()}`);
    playJackpot();
  }
  for (const f of bs.fighters) {
    f.hasteLeft = Math.max(0, f.hasteLeft - dt);
    f.slowLeft = Math.max(0, f.slowLeft - dt);
    f.skillCd = Math.max(0, f.skillCd - dt);
    f.comboTimer = Math.max(0, f.comboTimer - dt);
    // 投入枠の回復（上限以上のとき＝スキルやメダルで上限を超えたときは、使って減るまで回復しない）
    const cap = f.char.maxDrops;
    if (f.hand < cap && bs.liveTime < LIVE_TIME) {
      f.regen += dt / regenTime(f.idx);
      while (f.regen >= 1 && f.hand < cap) {
        f.regen -= 1;
        f.hand++;
      }
      if (f.hand >= cap) f.regen = 0;
    } else f.regen = 0;
    // ガード：残っている投入枠の割合に比例する（投入を控えるほど守りが固く、そのぶん攻める機会は減る）
    f.guard = LIVE_GUARD_MAX * Math.min(1, f.hand / cap);
  }
  // 時間切れ：投入をやめ、飛んでいる攻撃が届いてから HP で判定する
  if (bs.liveTime >= LIVE_TIME) {
    const settled = bs.pendingHits === 0 && !bs.screen.busy && fallQueue.length === 0;
    if (settled || bs.liveTime >= LIVE_TIME + END_WAIT_MAX) judgeByHp();
  }
}
