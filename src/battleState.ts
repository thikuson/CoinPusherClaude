// バトルモードの試合の状態（bs）と、選手やダメージの計算など、状態を読むだけの関数
// （試合の状態は、いくつものファイルから書き換えるので、1 つのオブジェクトにまとめている）

import RAPIER from "@dimforge/rapier3d-simd-compat";
import { playHeal } from "./sound";
import type { BattleScreen } from "./battleScreen";
import type { CharDef } from "./battleChars";
import { AUTO_1P, BASE_DAMAGE, HUMANS, LIVE, LIVE_DAMAGE_MUL, LIVE_GOLD_AT, LIVE_POWER_STEPS, PLAYERS, SP_MAX, TURN_TIME, comboMultiplier, dropMultiplier } from "./battleConfig";
import type { Launcher } from "./battleBoard";

/** その選手を人が動かすか（false なら CPU が動かす。自動対戦とデモでは、いつも CPU） */
export function isHuman(i: number): boolean {
  return !AUTO_1P && i >= 0 && (bs.matchPlayers[i] ?? 0) > 0;
}

/**
 * 同時モードで、いま前に出て戦っている選手（チームごと）。シングルスでは、チームの番号と同じ。
 * ダブルスでは、後ろの選手は攻撃も投入もせず、攻撃も受けない（投入枠だけは時間で回復する）
 */
export function liveFront(team: TeamNo): number {
  return bs.liveFront[team];
}

/** 同時モードのダブルスで、いまそのチームが交代して入れ替わっている途中か（この間は、相手の攻撃がすべて MISS になる） */
export function swapping(team: TeamNo): boolean {
  return bs.swapLeft[team] > 0;
}

/** 札の決まり：人は「1P」〜「4P」、人が 1 人だけのときの味方の CPU は「バディ」、ほかは「CPU」 */
function labelOf(p: number, team: number): string {
  if (p > 0) return `${p}P`;
  if (team === 0 && HUMANS === 1) return "バディ";
  return "CPU";
}

/** いまの試合の、選手の札（デモでも、割り当てのとおりに出す） */
export function whoLabel(i: number): string {
  return labelOf(bs.matchPlayers[i] ?? 0, i % 2);
}

/** URL の割り当ての、選手の札（キャラ選択で使う） */
export function lineupLabel(i: number): string {
  return labelOf(PLAYERS[i] ?? 0, i % 2);
}

/** そのチームの選手の番号（試合の前でも使えるよう、割り当てから求める） */
export function slotsOf(team: 0 | 1): number[] {
  return PLAYERS.map((_, i) => i).filter((i) => i % 2 === team);
}

/** VS の画面に出す、いまの試合のチームの札（例：「1P」「1P ＆ バディ」「2P ＆ CPU」。人がいないチームは「CPU」） */
export function entryWho(team: 0 | 1): string {
  const ids = slotsOf(team);
  if (ids.every((i) => bs.matchPlayers[i] === 0)) return "CPU";
  return ids.map(whoLabel).join(" ＆ ");
}

/** 人の番号の並びから、組の呼び方を作る（例：「1P」「1P・2P」「2P チーム」（CPU と組んでいるとき）。人がいなければ「CPU」） */
export function playersLabel(ps: number[]): string {
  const hs = ps.filter((p) => p > 0).map((p) => `${p}P`);
  if (hs.length === 0) return "CPU";
  return hs.join("・") + (hs.length < ps.length ? " チーム" : "");
}

/** 勝ち負けの表示に使う、いまの試合のチームの呼び方 */
export function teamLabel(team: 0 | 1): string {
  return playersLabel(slotsOf(team).map((i) => bs.matchPlayers[i]));
}

/** チーム（0：1P の側、1：敵の側） */
export type TeamNo = 0 | 1;
/**
 * 選手の番号からチームを求める。
 * 番号は 0：1P、1：敵の 1 人目、2：バディ（ダブルスのみ）、3：敵の 2 人目（ダブルスのみ）。
 * シングルスの番号（0：1P、1：CPU）とそのまま同じになるよう、偶数を味方・奇数を敵にしている
 */
export function teamOf(i: number): TeamNo {
  return (i % 2) as TeamNo;
}

// ---------------------------------------------------------------
// 対戦の状態
// ---------------------------------------------------------------
interface Fighter {
  idx: number; // 選手の番号（fighters の何番目か）
  team: TeamNo;
  char: CharDef;
  down: boolean; // 戦えなくなったか（HP が 0 になった、またはダブルスで手持ちが尽きた）
  hp: number;
  hand: number;
  sp: number;
  returnAcc: number; // 手持ちに戻るコインの端数（RETURN_RATE ずつたまり、1 枚になったら戻す）
  guard: number; // 相手の次のターンに受けるダメージの減る割合（0〜0.5）
  sideLost: number; // サイドに落としたコインの枚数（相手の次のターンの始めに、スクリーンから相手の台へ降る）
  atb: number; // 順番のゲージ（素早さの速さで 0 から 1 へ進み、1 に届いた方の番になる）
  boost: number; // 自分の番の間に得たゲージの前進（番を終えて左端から始めるときに、一気に進む）
  gold: number; // もらったゴールドラッシュの回数（GOLD_TURNS の何番目までもらったか）
  // ここから下は同時モードだけで使う（hand は「いま投入できる枚数（投入枠）」として使う）
  regen: number; // 投入枠の回復の進み具合（0〜1。1 に届いたら 1 枚回復する）
  hasteLeft: number; // 投入枠の回復が速くなる残り秒数
  slowLeft: number; // 投入枠の回復が遅くなる残り秒数
  skillCd: number; // スキルを次に使えるまでの残り秒数
  combo: number; // いまのコンボ数（チームごと）
  comboTimer: number; // コンボが途切れるまでの残り秒数
  dmgDealt: number; // 与えたダメージの合計（飛び散るコインの区切りを数える）
}

/** 攻撃力の増減。手番の番号 from〜to の間だけ効く（いまは使うスキルがないが、仕組みは残しておく） */
interface Mod {
  side: number; // 選手の番号
  mul: number;
  from: number;
  to: number;
}
export const mods: Mod[] = [];

// 進行の段階
//   select：キャラ選択 / bracket：トーナメント表 / intro：試合開始の演出 / order：順番のゲージが進む
//   banner：ターンの切り替わりの表示
//   turn：コインを投入できる / settle：投入を終えて、コインが落ちきるのを待つ / over：勝負がついた
//   live：同時モードの試合中（両チームが同時に投入する）
type Phase = "select" | "bracket" | "intro" | "order" | "banner" | "turn" | "settle" | "result" | "live" | "over";
// 人が枠をクリックして選んだ攻撃の相手（選手の番号ごと。-1 なら選んでいない＝ランダム）
export const chosenTarget = [-1, -1, -1, -1];
/**
 * 試合の集計（選手ごと。入れた枚数・受け皿に落ちた枚数・最大コンボ・サイド落ち・スキルの回数・与えたダメージ）。
 * 結果の画面の成績と、調整用の自動対戦の集計に使う。試合を始めるときに 0 に戻す
 */
export const stats = { put: [0, 0, 0, 0], won: [0, 0, 0, 0], maxCombo: [0, 0, 0, 0], side: [0, 0, 0, 0], skill: [0, 0, 0, 0], dmg: [0, 0, 0, 0], dmgEarly: [0, 0, 0, 0] };
/** 大会を通した成績（1 つの組の分） */
interface TourStat {
  dmg: number;
  maxCombo: number;
  put: number;
  won: number;
  side: number;
  skill: number;
  ko: number;
}
/** 大会を通した人の組ごとの成績（entrants の番号ごと。優勝の表彰の画面に出す。大会を作るときに空にする） */
export const tourStats = new Map<number, TourStat>();
export function newTourStat(): TourStat {
  return { dmg: 0, maxCombo: 0, put: 0, won: 0, side: 0, skill: 0, ko: 0 };
}
export const spillQueue: number[] = []; // 殴られたキャラから飛び散るコイン（スクリーンの下から降らせる x の位置）
export const wonCoins = new Set<RAPIER.RigidBody>(); // 手前の縁から落ちて、獲得として数え終わったコイン（画面の外へ落ちきるまで残す）

/**
 * いまのターン数。素早さ 1.0 のキャラは、ちょうど 1 ターンに 1 回番が回ってくる
 * （時間 1.0 ちょうどに届いた番は TURN 1 に数えるよう、切り上げて数える）
 */
export function turnNumber(): number {
  return Math.max(1, Math.ceil(bs.clock - 1e-6));
}

/** 相手のチーム */
export function otherTeam(team: TeamNo): TeamNo {
  return team === 0 ? 1 : 0;
}

/** まだ戦えるか */
export function alive(i: number): boolean {
  const f = bs.fighters[i];
  return !!f && !f.down && f.hp > 0;
}

/** そのチームの、まだ戦える選手の番号 */
export function aliveOf(team: TeamNo): number[] {
  return bs.fighters.filter((f) => f.team === team && alive(f.idx)).map((f) => f.idx);
}

/** そのチームの選手の番号（戦えなくなった選手も含む） */
export function membersOf(team: TeamNo): number[] {
  return bs.fighters.filter((f) => f.team === team).map((f) => f.idx);
}

/**
 * いま操作している人の選手（番の人。CPU の番の間は、いちばん最近に番が回ってきた人。
 * まだだれにも番が回っていなければ 1P。人がいなければ -1）。
 * 投入機の向き・攻撃の相手の選択・スキルのボタンの表示は、この人のものになる
 */
export function controller(): number {
  const h = turnHolder();
  if (isHuman(h)) return h;
  if (bs.lastHuman >= 0) return bs.lastHuman;
  return bs.fighters ? bs.fighters.findIndex((f) => isHuman(f.idx)) : -1;
}

/** いま操作している人が選んでいる攻撃の相手（-1 なら選んでいない） */
export function selectedTarget(): number {
  const c = controller();
  return c >= 0 ? chosenTarget[c] : -1;
}

/** 倒れた選手を、攻撃の相手に選んでいた人の選択から外す */
export function forgetTarget(i: number): void {
  for (let k = 0; k < chosenTarget.length; k++) if (chosenTarget[k] === i) chosenTarget[k] = -1;
}

/** そのチームの、人の選手の番号 */
export function humansOf(team: TeamNo): number[] {
  return membersOf(team).filter(isHuman);
}

/**
 * 攻撃の相手を決める。人は枠で選んだ相手（倒れていればもう 1 人）、CPU は手番の始めにくじで決めた相手。
 * その相手が倒れていたら、まだ戦える敵から選び直す（いなければ -1）
 */
export function pickTarget(att: number): number {
  // 同時モードでは、相手のチームの前に出ている選手しか狙えない
  if (LIVE) {
    const t = liveFront(otherTeam(teamOf(att)));
    return alive(t) ? t : -1;
  }
  const foes = aliveOf(otherTeam(teamOf(att)));
  if (foes.length === 0) return -1;
  if (isHuman(att) && foes.includes(chosenTarget[att])) return chosenTarget[att];
  if (!foes.includes(bs.turnTarget)) bs.turnTarget = foes[Math.floor(Math.random() * foes.length)];
  return bs.turnTarget;
}

// ピンチ：HP が赤（最大 HP の PINCH_RATIO 以下）のあいだは、最後の力を振り絞って攻撃力が上がる
// （HP の差がついても、負けている側に逆転の目を残す。上げすぎると一発で逆転してしまうので 1.25 倍にとどめる）
const PINCH_RATIO = 0.25; // HP バーが赤になる割合と同じ
export const PINCH_ATK = 1.25;

/** ピンチ（HP が赤）か */
export function inPinch(side: number): boolean {
  const f = bs.fighters[side];
  return f.hp > 0 && f.hp <= f.char.maxHp * PINCH_RATIO;
}

/** いまの手番で効いている攻撃力の倍率 */
export function atkMul(side: number, at = bs.half): number {
  let m = 1;
  for (const x of mods) if (x.side === side && x.from <= at && at <= x.to) m *= x.mul;
  if (inPinch(side)) m *= PINCH_ATK;
  return m;
}

/** 同時モードで、いまの攻撃力と防御力の差の効き方（0〜1。ゴールドラッシュのたびに上がる） */
export function livePower(): number {
  const stage = LIVE_GOLD_AT.filter((t) => bs.liveTime >= t).length;
  return LIVE_POWER_STEPS[stage];
}

/** 受け皿にコインが落ちたときのダメージと、回避されたか */
/** @param mul そのほかの倍率（同時モードで、受け皿の相手側に落ちたコインは LIVE_AWAY_RATE） */
export function rollDamage(att: number, target: number, comboNow: number, mul = 1): { dmg: number; miss: boolean } {
  const A = bs.fighters[att];
  const D = bs.fighters[target];
  // 同時モードでは、攻撃力と防御力の差を、試合の段階に応じて効かせる（1.0 との差に効き方をかける）
  const w = LIVE ? livePower() : 1;
  const atk = (1 + (A.char.atk - 1) * w) * atkMul(att);
  const def = 1 + (D.char.def - 1) * w;
  const miss = Math.random() < D.char.eva;
  const guard = 1 - D.guard;
  // 同時モードには 1 ターンの投入枚数がないので、決まった倍率を使う
  const dropMul = LIVE ? LIVE_DAMAGE_MUL : dropMultiplier(bs.drops);
  const dmg = Math.max(1, Math.round((BASE_DAMAGE * atk * dropMul * mul * comboMultiplier(comboNow) * guard) / def));
  return { dmg, miss };
}

export function addSp(side: number, n: number): void {
  const f = bs.fighters[side];
  f.sp = Math.min(SP_MAX, f.sp + n);
}

export function heal(side: number, n: number): void {
  const f = bs.fighters[side];
  const before = f.hp;
  f.hp = Math.min(f.char.maxHp, f.hp + n);
  bs.screen.setHp(side, f.hp);
  bs.screen.popText(side, `HP +${f.hp - before}`, "#80ff90");
  playHeal();
}

/** いま番のキャラ（「○○のターン」の表示の間も含む。だれの番でもなければ -1） */
export function turnHolder(): number {
  if (bs.phase === "banner") return bs.nextOwner;
  if (bs.phase === "turn" || bs.phase === "settle") return bs.owner;
  return -1;
}

// ---------------------------------------------------------------
// 試合の状態（いくつものファイルから読み書きするもの）。
// ほかのファイルからは書き換えられないよう、ファイルごとの let にはせず、ここにまとめる
// ---------------------------------------------------------------
interface BattleState {
  matchPlayers: number[];
  screen: BattleScreen;
  pusherPhase: number;
  fighters: Fighter[];
  launchers: [Launcher, Launcher];
  phase: Phase;
  half: number;
  clock: number;
  nextOwner: number;
  prevOwner: number;
  owner: number;
  lastHuman: number;
  handoffFrom: number;
  waitingHandoff: boolean;
  turnTarget: number;
  phaseTime: number;
  turnLeft: number;
  drops: number;
  maxDrops: number;
  combo: number;
  comboTimer: number;
  skillUsed: boolean;
  pendingHits: number;
  quietTime: number;
  turnCoins: RAPIER.RigidBody[];
  payoutLeft: number;
  payoutTimer: number;
  rushDrop: number;
  rushDropTeam: [number, number];
  payoutTeam: [number, number];
  liveTime: number;
  liveGold: number;
  liveFront: [number, number];
  swapLeft: [number, number];
  swapCd: [number, number];
  rushDropTimer: number;
  rushLeft: number;
  slipLeft: number;
  turnWon: number;
  turnDamage: number;
  turnMaxCombo: number;
  rushDone: boolean;
  spillCount: number;
  paused: boolean;
  warmingUp: boolean;
  screenDark: boolean;
  koHold: number;
  koBlend: number;
  lastFrame: number;
}
export const bs: BattleState = {
  // いまの試合の、選手の番号ごとの操作する人の番号（1〜4 が 1P〜4P、0 が CPU）。
  // トーナメントでは、試合ごとに戦う 2 組が変わるので、試合を始めるときに決め直す（setMatchPlayers）
  matchPlayers: [0, 0, 0, 0],
  screen: null!, // 奥のスクリーン（キャラを選んでから作る）
  pusherPhase: 0, // プッシャーの往復の進み具合（0〜1）
  fighters: null!, // 選手（番号の決まりは teamOf を参照）
  launchers: null!, // チームごとの投入機（0：左、1：右）
  phase: "select",
  half: 0, // いまが何番目の手番か（0 から）
  // 順番のゲージが進んだ時間（素早さ 1.0 のキャラのゲージが、左端から右端まで進む時間を 1 とする）。
  // ターン数はこれで数える：0〜1 が TURN 1、1〜2 が TURN 2 …（人数や倒れたキャラに関係なく、同じ速さで進む）。
  // 番の間（コインを投入している間）は、ゲージと一緒に止まる
  clock: 0,
  nextOwner: 0, // 次の手番のキャラ（順番のゲージで決める）
  prevOwner: -1, // 前の手番のキャラ（続けて番が回ってきたかを調べる）
  owner: -1, // 受け皿に落ちたコインで攻撃するキャラ（ターンの切り替わりの表示中は、前のターンのキャラのまま）
  lastHuman: -1, // いちばん最近に番が回ってきた人の選手（CPU の番の間も、この人が向きや攻撃の相手を変えられる）
  handoffFrom: -1, // 最後に番を終えた人の選手（交代の確認を出すかを決める。-1 なら試合の始め）
  waitingHandoff: false, // 交代の確認（「2P の番です　タップで開始」）を出して、押されるのを待っているか
  turnTarget: -1, // この手番の攻撃の相手（選んでいないときに、手番の始めにくじで決める）
  phaseTime: 0, // いまの段階に入ってからの秒数
  turnLeft: TURN_TIME, // ターンの残り秒数
  drops: 0, // このターンに投入した枚数
  maxDrops: 6, // このターンに投入できる上限（キャラの上限。スキルで増える）
  combo: 0, // いまのコンボ数（前のコインから COMBO_WINDOW 秒以内に落ち続けた枚数）
  comboTimer: 0, // コンボが途切れるまでの残り秒数
  skillUsed: false, // このターンにスキルを使ったか
  pendingHits: 0, // 光が飛んでいる途中の攻撃の数
  quietTime: 0, // 投入したコインが止まり、受け皿へ何も落ちていない時間
  turnCoins: [], // このターンに投入したコイン（落ちきるのを待つのに使う）
  payoutLeft: 0, // 払い出し口から落とすコインの残り
  payoutTimer: 0,
  rushDrop: 0, // ラッシュメダルで、上の段（プッシャーの上）に降らせるコインの残り
  rushDropTeam: [0, 0], // 同時モード：チームごとの、上の段に降らせるコインの残り（そのチームの側に、そのチームの色で降る）
  payoutTeam: [0, 0], // 同時モード：チームごとの、払い出し口から降らせるコインの残り（同上）
  liveTime: 0, // 同時モード：試合が始まってからの秒数
  liveGold: 0, // 同時モード：起きたゴールドラッシュの回数
  liveFront: [0, 1], // 同時モード：チームごとの、前に出て戦っている選手（liveFront を参照）
  swapLeft: [0, 0], // 同時モードのダブルス：チームごとの、交代で入れ替わっている残り秒数
  swapCd: [0, 0], // 同時モードのダブルス：チームごとの、次に交代できるまでの残り秒数
  rushDropTimer: 0,
  rushLeft: 0, // プッシャーが速く動く残り秒数
  slipLeft: 0, // 台の上が滑りやすい残り秒数（ペンギンのスキル）
  turnWon: 0, // このターンに受け皿へ落ちた枚数（「○ HIT!」の演出に使う）
  turnDamage: 0, // このターンに相手へ与えたダメージの合計（ターンの終わりに表示する）
  turnMaxCombo: 0, // このターンの最大コンボ
  rushDone: false, // このターンにコインラッシュが起きたか
  spillCount: 0, // このターンに飛び散ったコインの枚数
  paused: false, // 一時停止中か
  warmingUp: true, // 最初に並べたコインを、プッシャーでならしている途中か（この間に落ちたコインは、だれの得にもしない）
  screenDark: false, // 奥のスクリーンの映像を消しているか（帯を重ねている間）
  koHold: 0, // スクリーンへ寄せておく残り秒数
  koBlend: 0, // 0 ならふだんの位置、1 ならスクリーンへ寄った位置
  lastFrame: performance.now(), // 前のフレームの時刻（毎フレームの処理で、経過時間を求める）
};

