// バトルモードの CPU の動き（投入する枚数・スキルを使うか・投入機の向き）

import * as THREE from "three";
import { bs, isHuman, teamOf } from "./battleState";
import { canUseSkill, finishInput, requestDrop, useSkill } from "./battleTurn";

// ---------------------------------------------------------------
// CPU の動き
// ---------------------------------------------------------------
let cpuTimer = 0;
let cpuSkillDone = false;
let cpuTarget = 0; // このターンに CPU が投入する枚数（スキルを使うかを決めてから決める）

export function cpuBegin(): void {
  cpuTimer = 1.0;
  cpuSkillDone = false;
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
  return Math.max(1, Math.min(bs.maxDrops, hand, n));
}

/** CPU のスキルの使い方：投入枚数が増えるスキルは手持ちに余裕があるときだけ、ほかは使えるときにだいたい使う */
function cpuUseSkill(): boolean {
  const me = bs.owner;
  if (!canUseSkill(me)) return false;
  const e = bs.fighters[me].char.skill.effect;
  if (e === "maxDrops10" && bs.fighters[me].hand < 16) return false;
  if (Math.random() < 0.75) {
    useSkill(me);
    return true;
  }
  return false;
}

export function updateCpu(dt: number): void {
  // 人の番でなければ、CPU が動かす（自動対戦とデモでは、人の番も CPU が動かす）
  if (bs.phase !== "turn" || bs.owner < 0 || isHuman(bs.owner)) return;
  // ダブルスで 1 人目が倒れた演出の間は、手を止めて待つ
  if (bs.koHold > 0) return;
  cpuTimer -= dt;
  if (cpuTimer > 0) return;
  const me = bs.owner;
  if (!cpuSkillDone) {
    cpuSkillDone = true;
    cpuTimer = cpuUseSkill() ? 1.6 : 0.3;
    cpuTarget = cpuTargetDrops();
    return;
  }
  const l = bs.launchers[teamOf(me)];
  if (bs.drops < cpuTarget && bs.fighters[me].hand - l.pending > 0) {
    requestDrop(me);
    // 次の 1 枚へ向けて、投入機の向きを変える
    l.setAim(THREE.MathUtils.degToRad(18 + Math.random() * 50));
    cpuTimer = 0.55 + Math.random() * 0.45;
  } else if (!l.busy) {
    finishInput(bs.fighters[me].hand - l.pending <= 0 ? "empty" : "end");
  }
}
