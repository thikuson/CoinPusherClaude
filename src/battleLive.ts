// バトルモードの同時モード（?battle&vs=1-C&rule=live）の進行
//
// 交互モード（順番制）と違い、両チームが同時にコインを投入して戦う
// ・ダブルスでも、戦うのは 1 対 1。各チームの前に出た 1 人だけが投入・攻撃し、相手の前の 1 人だけを狙える。
//   はじめは素早さの高い方が前。「交代」で前後を入れ替えられ（入れ替わる間は相手の攻撃が MISS。そのあと 30 秒は交代できない）、
//   前の選手が倒れたら後ろの選手が出てくる。後ろの選手の投入枠は時間で回復し、SP はそのまま残る
// ・コインには持ち主のチームの色が付いている（左は金色、右は青みがかった銀色）。最初に台にあるコインは、台の左半分が左、右半分が右のもの
// ・受け皿に落ちたコインは、色のチームの攻撃になる（相手の色のコインを押し出すと、相手の攻撃になる）。メダルは受け皿の左右どちらに落ちたかで決まる
// ・投入できるコイン（投入枠）は、時間とともに 1 枚ずつ回復する（上限はキャラの 1 ターンの上限。回復の速さは素早さで決まる）
// ・残っている投入枠が多いほど、受けるダメージが減る（満タンで半分）
// ・制限時間（3 分）が過ぎたら HP で判定。HP が 0 になれば K.O.
// ・攻撃力と防御力の差は、前半は効かず、ゴールドラッシュのたびに効いてくる（速攻型と晩成型）

import { playJackpot } from "./sound";
import { DOUBLES, GOLD_TURN_COINS, LIVE_GOLD_AT, LIVE_GUARD_MAX, LIVE_HASTE, LIVE_REGEN, LIVE_SLOW, LIVE_SWAP_COOLDOWN, LIVE_SWAP_TIME, LIVE_TIME } from "./battleConfig";
import { type TeamNo, alive, bs, isHuman, liveFront, livePower, membersOf, stats, teamOf } from "./battleState";
import { MAX_PENDING } from "./battleBoard";
import { fallQueue, judgeByHp } from "./battleTurn";
import { hideBanner, showToast } from "./battleHud";
import { cpuLiveBegin } from "./battleCpu";

// 時間切れのあと、飛んでいる攻撃と、順番待ちの攻撃がすべて届くのを待つ最長の秒数。
// 以前は 4 秒で、殴り合いで攻撃がたまっていると、数十発が当たらないまま判定されていた。
// いまは時間切れのあとに落ちたコインを数えず、待ちは必ず終わるので、念のための上限だけにしている
const END_WAIT_MAX = 60;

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
  updateLastHuman();
  cpuLiveBegin();
  showToast(`前半戦：${powerText()}`);
}

/**
 * 前に出る選手を決めて、その位置に立たせる（試合の画面を作った直後。VS の演出の間から、その並びで見せる）。
 * シングルスはそのまま。ダブルスは、チームの中で素早さの高い方（同じなら 1 人目）
 */
export function placeLiveFront(): void {
  bs.swapLeft = [0, 0];
  bs.swapCd = [0, 0];
  for (const team of [0, 1] as TeamNo[]) {
    const [a, b] = membersOf(team);
    const front = b !== undefined && bs.fighters[b].char.spd > bs.fighters[a].char.spd ? b : a;
    bs.liveFront[team] = front;
    if (DOUBLES) bs.screen.setFront(team, front >= 2, true);
  }
}

/** 攻撃力と防御力の差が、いまどれだけ効くかの説明 */
function powerText(): string {
  const w = livePower();
  if (w <= 0) return "攻撃力と防御力の差はまだ効かない（落とした枚数の勝負）";
  if (w >= 1) return "攻撃力と防御力の差が、すべて効く";
  return `攻撃力と防御力の差が ${Math.round(w * 100)}% 効く`;
}

/** 人の操作（投入機・スキル・交代）を、前に出ている人の選手に向ける（前がバディなら、人の選手のまま） */
function updateLastHuman(): void {
  const t = bs.lastHuman >= 0 ? teamOf(bs.lastHuman) : 0;
  if (isHuman(liveFront(t))) bs.lastHuman = liveFront(t);
}

/** 同時モードのダブルスで、そのチームの後ろの選手（いなければ -1） */
function backOf(team: TeamNo): number {
  return membersOf(team).find((i) => i !== liveFront(team)) ?? -1;
}

/** 交代できるか（ダブルスで、試合中で、後ろの選手が戦えて、交代の待ち時間が過ぎていれば） */
export function canSwap(team: TeamNo): boolean {
  if (!DOUBLES || bs.phase !== "live" || bs.paused || bs.koHold > 0 || bs.liveTime >= LIVE_TIME) return false;
  if (bs.swapLeft[team] > 0 || bs.swapCd[team] > 0) return false;
  const back = backOf(team);
  return back >= 0 && alive(back);
}

/** 前と後ろの選手を入れ替える（「交代」。入れ替わる間は相手の攻撃が MISS になり、そのあとしばらくは交代できない） */
export function swapFront(team: TeamNo): void {
  if (!canSwap(team)) return;
  bs.swapCd[team] = LIVE_SWAP_COOLDOWN;
  stepForward(team);
  const f = bs.fighters[liveFront(team)];
  bs.screen.popText(f.idx, "交代！", team === 0 ? "#ffe060" : "#80d8ff");
  showToast(`${f.char.name}が前に出た`);
}

/** 後ろの選手を前に出す（交代したときと、前の選手が倒れたとき） */
export function stepForward(team: TeamNo): void {
  const back = backOf(team);
  if (back < 0 || !alive(back)) return;
  bs.liveFront[team] = back;
  bs.swapLeft[team] = LIVE_SWAP_TIME;
  bs.screen.setFront(team, back >= 2);
  updateLastHuman();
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
  // ダブルスでは、前に出ている選手だけが投入できる
  if (liveFront(teamOf(side)) !== side) return false;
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
  for (const t of [0, 1]) {
    bs.swapLeft[t] = Math.max(0, bs.swapLeft[t] - dt);
    bs.swapCd[t] = Math.max(0, bs.swapCd[t] - dt);
  }
  // 後ろの選手も、投入枠は時間で回復する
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
  // 時間切れ：投入をやめ、飛んでいる攻撃と順番待ちの攻撃がすべて届いてから HP で判定する
  if (bs.liveTime >= LIVE_TIME) {
    const settled = bs.pendingHits === 0 && !bs.screen.busy && fallQueue.length === 0;
    if (settled || bs.liveTime >= LIVE_TIME + END_WAIT_MAX) judgeByHp();
  }
}
