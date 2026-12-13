// バトルモードの CPU の動き（投入する枚数・スキルを使うか・投入機の向き・攻撃の相手）
//
// CPU の強さは 3 段階（0〜2）。トーナメントでは、人の組と戦う CPU が、回戦が進むごとに強くなる
// （1 回戦：0、準決勝：1、決勝：2）。人の味方の CPU（バディ）と、人どうしの対戦の CPU は、いつも 0。
// シャドウかどうかでは変えない（強さは回戦だけで決まる）
//   0：投入する枚数を手持ちで決め、投入機の向きはでたらめ。スキルは使えるときにだいたい使う
//   1：0 に加えて、相手のガードが厚い番は控えめにし、とどめを刺せそうなら全力で入れる。
//      投入機は、サイドの落とし口をよけて台の真ん中寄りを狙う。スキルは使えるときに必ず使う。ダブルスでは HP の少ない相手を狙う
//   2：1 に加えて、台の手前の縁にコインやメダルが多く集まっている所を狙う。
//      押し出しを増やすスキルは、相手のガードが薄い番に使う。終盤は、勝っていれば守り、負けていれば攻める

import * as THREE from "three";
import { FRONT_Z, MAX_TURNS, SIDE_GAP_W, SIM, SIM_CPU_LEVELS, TABLE_HALF_W } from "./battleConfig";
import { aliveOf, bs, isHuman, membersOf, otherTeam, teamOf, turnNumber } from "./battleState";
import { bonusItems, coins } from "./battleBoard";
import { canUseSkill, finishInput, requestDrop, useSkill } from "./battleTurn";
import { tour } from "./battleTournament";

// ---------------------------------------------------------------
// CPU の動き
// ---------------------------------------------------------------
let cpuTimer = 0;
let cpuSkillDone = false;
let cpuTarget = 0; // このターンに CPU が投入する枚数（スキルを使うかを決めてから決める）
let cpuLevel = 0; // いまの番の CPU の強さ（番の始めに決める）

/** その選手を CPU が動かすときの強さ（0〜2） */
function cpuLevelOf(i: number): number {
  if (SIM) return SIM_CPU_LEVELS[teamOf(i)];
  const team = teamOf(i);
  const hasHuman = (t: 0 | 1) => membersOf(t).some((k) => bs.matchPlayers[k] > 0);
  // 人の味方（バディ）と、人のいない試合の CPU は強くしない。人の組と戦う CPU だけ、回戦で強くする
  if (hasHuman(team) || !hasHuman(otherTeam(team))) return 0;
  return Math.max(0, Math.min(2, tour?.round ?? 0));
}

export function cpuBegin(): void {
  cpuTimer = 1.0;
  cpuSkillDone = false;
  cpuLevel = cpuLevelOf(bs.owner);
  // 強い CPU は、ダブルスで HP の少ない相手を狙って、先に倒しにいく
  if (cpuLevel >= 1) {
    const foes = aliveOf(otherTeam(teamOf(bs.owner)));
    if (foes.length > 1) bs.turnTarget = foes.reduce((a, b) => (bs.fighters[b].hp < bs.fighters[a].hp ? b : a));
  }
}

/** いまの攻撃の相手（倒れていれば、もう 1 人） */
function foeOf(me: number): number {
  const foes = aliveOf(otherTeam(teamOf(me)));
  return foes.includes(bs.turnTarget) ? bs.turnTarget : (foes[0] ?? -1);
}

/** チームの HP の合計の、最大 HP の合計に対する割合 */
function hpRatio(team: 0 | 1): number {
  const fs = membersOf(team).map((i) => bs.fighters[i]);
  return fs.reduce((s, f) => s + f.hp, 0) / fs.reduce((s, f) => s + f.char.maxHp, 0);
}

/** CPU（敵とバディ）が今回投入する枚数（手持ちが少ないときは控えめにする） */
function cpuTargetDrops(): number {
  const me = bs.fighters[bs.owner];
  const hand = me.hand;
  // スキルで枠を増やしたターンは、全力で投入する
  const base = me.char.maxDrops;
  if (bs.maxDrops > base) return Math.min(bs.maxDrops, hand);
  let n: number;
  if (hand >= 24) n = base;
  else if (hand >= 14) n = base - 2 + Math.floor(Math.random() * 3); // 上限より 2 枚少ない〜上限
  else if (hand >= 6) n = 2 + Math.floor(Math.random() * 3); // 2〜4 枚（ガードを厚くして粘る）
  else n = Math.min(2, hand);
  // HP が少ないときは、少し控えめにしてガードを厚くする
  if (me.hp < me.char.maxHp * 0.3 && n > 3 && Math.random() < 0.5) n--;
  if (cpuLevel >= 1) {
    const foe = foeOf(me.idx);
    const f = foe >= 0 ? bs.fighters[foe] : null;
    if (f && f.hp <= 80 && hand >= 4) {
      // とどめを刺せそうなら、ガードを捨てて全力で入れる
      n = base;
    } else if (f && f.guard >= 0.3) {
      // 相手のガードが厚い番は、攻めても効きにくいので、コインを温存して自分のガードを厚くする
      n = Math.min(n, 3);
    } else if (cpuLevel >= 2 && turnNumber() >= MAX_TURNS - 2) {
      // 終盤：HP の割合で勝っていれば守り、負けていれば攻める
      const lead = hpRatio(me.team) - hpRatio(otherTeam(me.team));
      if (lead > 0.1) n = Math.min(n, 2);
      else if (lead < 0) n = base;
    }
  }
  return Math.max(1, Math.min(bs.maxDrops, hand, n));
}

/** CPU のスキルの使い方：投入枚数が増えるスキルは手持ちに余裕があるときだけ、ほかは使えるときにだいたい使う */
function cpuUseSkill(): boolean {
  const me = bs.owner;
  if (!canUseSkill(me)) return false;
  const e = bs.fighters[me].char.skill.effect;
  if (e === "maxDrops10" && bs.fighters[me].hand < 16) return false;
  if (cpuLevel >= 2) {
    // 押し出しを増やすスキルは、このターンの攻撃を強める。相手のガードが厚い番は、効きが悪いので取っておく
    const foe = foeOf(me);
    const pushes = e === "maxDrops10" || e === "pusherRush" || e === "slipperyTable" || e === "upperRain6";
    if (pushes && foe >= 0 && bs.fighters[foe].guard >= 0.3) return false;
  }
  if (cpuLevel >= 1 || Math.random() < 0.75) {
    useSkill(me);
    return true;
  }
  return false;
}

// 投入機の向きと、コインが上の段で止まる左右の位置（x）の関係（左の投入機で測った値。右の投入機は左右が逆）。
// 12 度でおよそ x = 3.7（右の端）、66 度でおよそ x = -3.1（左の端）で、その間はほぼまっすぐに変わる
const AIM_X_AT_MIN = 3.7;
const AIM_X_PER_DEG = -0.125;
/** 狙いを付ける左右の範囲（サイドの落とし口の手前で止める） */
const SAFE_X = TABLE_HALF_W - SIDE_GAP_W - 0.9;

/** コインを左右の位置 x へ転がす投入機の向き（ラジアン） */
function aimForX(side: number, x: number): number {
  const lx = side === 0 ? x : -x; // 右の投入機は、左右を裏返して数える
  const deg = 12 + (lx - AIM_X_AT_MIN) / AIM_X_PER_DEG;
  return THREE.MathUtils.degToRad(THREE.MathUtils.clamp(deg, 14, 66));
}

/**
 * 下の段の手前の縁に、コインやメダルが多く集まっている左右の位置を探す（強さ 2 の狙い）。
 * 縁に近いものほど重く数える（押せばすぐ落ちる）。メダルは効果があるので、コインより重く数える
 */
function bestPushX(): number {
  const z0 = 0.4; // ここより手前（下の段の、プッシャーの前）だけを数える
  const weight = (y: number, z: number) => (y < 0.6 && z > z0 && z < FRONT_Z ? ((z - z0) / (FRONT_Z - z0)) ** 2 : 0);
  const pts: { x: number; w: number }[] = [];
  for (const c of coins) {
    const p = c.translation();
    const w = weight(p.y, p.z);
    if (w > 0) pts.push({ x: p.x, w });
  }
  for (const b of bonusItems) {
    if (!b.body) continue;
    const p = b.body.translation();
    const w = weight(p.y, p.z);
    if (w > 0) pts.push({ x: p.x, w: w * 4 });
  }
  let best = 0;
  let bestScore = -1;
  for (let x = -SAFE_X; x <= SAFE_X + 1e-6; x += 0.4) {
    const score = pts.reduce((s, p) => s + (Math.abs(p.x - x) < 0.9 ? p.w : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = x;
    }
  }
  return best;
}

/** 次の 1 枚へ向けた投入機の向き（ラジアン） */
function cpuAim(side: number): number {
  if (cpuLevel === 0) return THREE.MathUtils.degToRad(18 + Math.random() * 50);
  // 1：台の真ん中寄りのどこか。2：縁にコインやメダルが集まっている所（少しばらつかせる）
  const x = cpuLevel === 1 ? (Math.random() * 2 - 1) * SAFE_X : bestPushX() + (Math.random() - 0.5) * 0.8;
  return aimForX(side, THREE.MathUtils.clamp(x, -SAFE_X, SAFE_X));
}

export function updateCpu(dt: number): void {
  // 人の番でなければ、CPU が動かす（自動対戦とデモでは、人の番も CPU が動かす）
  if (bs.phase !== "turn" || bs.owner < 0 || isHuman(bs.owner)) return;
  // ダブルスで 1 人目が倒れた演出の間は、手を止めて待つ
  if (bs.koHold > 0) return;
  cpuTimer -= dt;
  if (cpuTimer > 0) return;
  const me = bs.owner;
  const l = bs.launchers[teamOf(me)];
  if (!cpuSkillDone) {
    cpuSkillDone = true;
    // 狙う CPU は、投入機を回しきる時間をとる（1 秒で 120 度ほど回る）
    cpuTimer = cpuUseSkill() ? 1.6 : cpuLevel > 0 ? 0.6 : 0.3;
    cpuTarget = cpuTargetDrops();
    // 1 枚目の前に、狙う向きへ投入機を回しておく
    if (cpuLevel > 0) l.setAim(cpuAim(teamOf(me)));
    return;
  }
  if (bs.drops < cpuTarget && bs.fighters[me].hand - l.pending > 0) {
    requestDrop(me);
    // 次の 1 枚へ向けて、投入機の向きを変える
    l.setAim(cpuAim(teamOf(me)));
    cpuTimer = 0.55 + Math.random() * 0.45;
  } else if (!l.busy) {
    finishInput(bs.fighters[me].hand - l.pending <= 0 ? "empty" : "end");
  }
}
