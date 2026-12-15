// バトルモードの物理の 1 ステップ：プッシャーを動かし、払い出しやメダルを落とし、受け皿やサイドに落ちたコインを調べる

import * as THREE from "three";
import { playClink, playThunk } from "./sound";
import { COIN_R, FRONT_Z, LIVE, HOOD_BOTTOM, MAX_COINS, PAYOUT_HALF_W, PUSHER_CENTER_Y, PUSHER_HALF_D, PUSHER_PERIOD, PUSHER_TOP, RUSH_SPEED, SIDE_GAP_W, STEP, TABLE_HALF_W, WALL_TOP, WALL_Z } from "./battleConfig";
import { bs, spillQueue, wonCoins } from "./battleState";
import { BONUS_HALF_H, BONUS_KINDS, BONUS_R, BONUS_RESPAWN, BonusItem, CCD_CHECK_INTERVAL, skillMedalTeams, teamOfCoin, CCD_SPEED, Y_AXIS, backWallCollider, bonusItems, coins, eventQueue, pickBonusKind, pusherBody, pusherFrontZ, removeCoinBody, scene, skillMedalQueue, spawnCoin, world } from "./battleBoard";
import { onBonusWon, onCoinWon, onSideLost, setSlippery } from "./battleTurn";

let skillMedalTimer = 0;
const SKILL_MEDAL_GAP = 0.5; // 次のメダルを落とすまでの秒数

function stepSkillMedals(): void {
  if (skillMedalQueue.length === 0) return;
  skillMedalTimer -= STEP;
  if (skillMedalTimer > 0) return;
  // 同時モードでは、スキルを使ったチームの側（台の左半分か右半分）に落とす（メダルは受け皿の左右どちらに落ちたかで持ち主が決まる）
  const team = skillMedalTeams[0] ?? -1;
  const x = LIVE && team >= 0 ? (team === 0 ? -1 : 1) * (0.5 + Math.random() * 1.3) : (Math.random() * 2 - 1) * 1.8;
  const pos = { x, y: HOOD_BOTTOM - BONUS_HALF_H - 0.3, z: WALL_Z + BONUS_R + 0.1 };
  // ほかのメダルと重なる位置には出さない（少し待ってから、別の位置で出し直す）
  const blocked = bonusItems.some((o) => {
    if (!o.body) return false;
    const q = o.body.translation();
    return Math.hypot(q.x - pos.x, q.y - pos.y, q.z - pos.z) < 1.4;
  });
  if (blocked) {
    skillMedalTimer = 0.1;
    return;
  }
  const kind = BONUS_KINDS.find((k) => k.id === skillMedalQueue[0])!;
  skillMedalQueue.shift();
  skillMedalTeams.shift();
  const item = new BonusItem(kind, pos);
  item.temp = true;
  item.setOwner(team);
  bonusItems.push(item);
  skillMedalTimer = SKILL_MEDAL_GAP;
}

/** スキルで落としたメダルを片付ける */
export function removeTempMedal(item: BonusItem): void {
  if (item.body) world.removeRigidBody(item.body);
  item.body = null;
  scene.remove(item.mesh);
  bonusItems.splice(bonusItems.indexOf(item), 1);
}

function stepBonusItems(): void {
  stepSkillMedals();
  for (const item of [...bonusItems]) {
    if (item.body) {
      const p = item.body.translation();
      const overEdge = p.z > FRONT_Z + 0.05 && p.y < -0.25;
      if (p.y < -1.8 || overEdge) {
        if ((overEdge || p.z > FRONT_Z - 0.5) && !bs.warmingUp) onBonusWon(item.kind, p, item.owner);
        world.removeRigidBody(item.body);
        item.body = null;
        item.mesh.visible = false;
        if (item.temp) {
          removeTempMedal(item);
          continue;
        }
        item.respawn = BONUS_RESPAWN;
        item.setKind(pickBonusKind());
      }
    } else if (item.respawn >= 0) {
      item.respawn -= STEP;
      if (item.respawn < 0) {
        const pos = { x: (Math.random() * 2 - 1) * 1.8, y: HOOD_BOTTOM - BONUS_HALF_H - 0.3, z: WALL_Z + BONUS_R + 0.1 };
        const blocked = bonusItems.some((o) => {
          if (!o.body) return false;
          const q = o.body.translation();
          return Math.hypot(q.x - pos.x, q.y - pos.y, q.z - pos.z) < 1.4;
        });
        if (blocked) item.respawn = 0.2;
        else item.spawn(pos);
      }
    }
  }
}

// ---------------------------------------------------------------
// 物理の 1 ステップ
// ---------------------------------------------------------------
let ccdTick = 0;

/** 上の段（プッシャーの上）にコインを 1 枚落とす（ラッシュメダル） */
function stepRushDrop(): void {
  // 同時モードでは、チームごとに、そのチームの側（台の半分）へ、そのチームの色のコインを降らせる
  const team = LIVE ? (bs.rushDropTeam[0] > 0 ? 0 : bs.rushDropTeam[1] > 0 ? 1 : -1) : -1;
  if (LIVE ? team < 0 : bs.rushDrop <= 0) return;
  bs.rushDropTimer -= STEP;
  if (bs.rushDropTimer > 0 || coins.length >= MAX_COINS) return;
  const front = pusherFrontZ(bs.pusherPhase);
  const halfW = TABLE_HALF_W - SIDE_GAP_W - COIN_R - 0.3;
  const pos = {
    // サイドの落とし口より内側に降らせる（ボーナスでサイド落ちの損をしないように）
    x: team >= 0 ? (team === 0 ? -1 : 1) * (0.2 + Math.random() * (halfW - 0.2)) : (Math.random() * 2 - 1) * halfW,
    // スクリーンの前の高いところから降らせて、降ってくるのが見えるようにする
    // （低いところから一瞬で出すと、上の段のコインにまぎれて、降ったことに気づきにくい）
    y: PUSHER_TOP + 2.2,
    z: WALL_Z + COIN_R + 0.1 + Math.random() * Math.max(0.1, front - WALL_Z - COIN_R * 2 - 0.3),
  };
  const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 0.4, Math.random() * Math.PI * 2, 0));
  const body = spawnCoin(pos, rot, { x: 0, y: -2, z: 0 });
  if (body) {
    bs.turnCoins.push(body);
    if (team >= 0) bs.rushDropTeam[team as 0 | 1]--;
    else bs.rushDrop--;
    bs.rushDropTimer = 0.12;
  }
}

/** 殴られたキャラから飛び散るコインを、スクリーンのそのキャラの下から 1 枚ずつ落とす */
function stepSpill(): void {
  if (spillQueue.length === 0 || coins.length >= MAX_COINS) return;
  const x = spillQueue[0] + (Math.random() - 0.5) * 0.4;
  const pos = { x, y: HOOD_BOTTOM - COIN_R + 0.15, z: WALL_Z + 0.22 };
  for (const c of coins) {
    const p = c.translation();
    if ((p.x - pos.x) ** 2 + (p.y - pos.y) ** 2 + (p.z - pos.z) ** 2 < (COIN_R * 2 + 0.05) ** 2) return;
  }
  const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2 + 0.2);
  rot.multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.random() * Math.PI * 2));
  const body = spawnCoin(pos, rot, { x: (Math.random() - 0.5) * 3, y: 1.5, z: 0.4 }, { x: 0, y: 0, z: (Math.random() - 0.5) * 20 });
  if (body) {
    bs.turnCoins.push(body);
    spillQueue.shift();
  }
}

function stepPayout(): void {
  stepSpill();
  stepRushDrop();
  // 同時モードでは、チームのための払い出し（ごほうび・ゴールドラッシュなど）を、そのチームの側へ、そのチームの色で降らせる
  const team = LIVE ? (bs.payoutTeam[0] > 0 && (bs.payoutTeam[1] <= 0 || Math.random() < 0.5) ? 0 : bs.payoutTeam[1] > 0 ? 1 : -1) : -1;
  if (team < 0 && bs.payoutLeft <= 0) return;
  bs.payoutTimer -= STEP;
  if (bs.payoutTimer > 0 || coins.length >= MAX_COINS) return;
  const x = team >= 0 ? (team === 0 ? -1 : 1) * (0.3 + Math.random() * (PAYOUT_HALF_W - 0.3)) : (Math.random() * 2 - 1) * PAYOUT_HALF_W;
  const pos = { x, y: HOOD_BOTTOM - COIN_R + 0.15, z: WALL_Z + 0.22 };
  for (const c of coins) {
    const p = c.translation();
    if ((p.x - pos.x) ** 2 + (p.y - pos.y) ** 2 + (p.z - pos.z) ** 2 < (COIN_R * 2 + 0.05) ** 2) return;
  }
  const lean = 0.12 + Math.random() * 0.15;
  const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2 + lean);
  rot.multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.random() * Math.PI * 2));
  const body = spawnCoin(pos, rot, { x: 0, y: -1.5, z: 0.1 });
  if (body) {
    bs.turnCoins.push(body);
    if (team >= 0) bs.payoutTeam[team as 0 | 1]--;
    else bs.payoutLeft--;
    // 勝ったあとのコインシャワーは、間を詰めて一気に降らせる
    bs.payoutTimer = bs.phase === "over" ? 0.045 : 0.12;
  }
}

export function stepPhysics(): void {
  // コインラッシュ・ラッシュメダルの間は、プッシャーが速く動く
  const speed = bs.rushLeft > 0 ? RUSH_SPEED : 1;
  bs.rushLeft = Math.max(0, bs.rushLeft - STEP);
  if (bs.slipLeft > 0) {
    bs.slipLeft -= STEP;
    if (bs.slipLeft <= 0) {
      bs.slipLeft = 0;
      setSlippery(false);
    }
  }
  bs.pusherPhase = (bs.pusherPhase + (STEP / PUSHER_PERIOD) * speed) % 1;
  pusherBody.setNextKinematicTranslation({ x: 0, y: PUSHER_CENTER_Y, z: pusherFrontZ(bs.pusherPhase) - PUSHER_HALF_D });
  if (bs.launchers) for (const l of bs.launchers) l.step();
  stepPayout();
  stepBonusItems();
  world.step(eventQueue);

  eventQueue.drainCollisionEvents((h1, h2, started) => {
    if (!started || bs.warmingUp) return;
    const b1 = world.getCollider(h1)?.parent();
    const b2 = world.getCollider(h2)?.parent();
    if (!b1 || !b2) return;
    const v1 = b1.linvel();
    const v2 = b2.linvel();
    const rel = Math.hypot(v1.x - v2.x, v1.y - v2.y, v1.z - v2.z);
    if (h1 === backWallCollider.handle || h2 === backWallCollider.handle) {
      if (rel > 0.4) playThunk(rel / 4);
    } else if (rel > 0.6) {
      playClink(rel / 6, b1.isFixed() || b2.isFixed() ? 0.8 : 1);
    }
  });

  ccdTick = (ccdTick + 1) % CCD_CHECK_INTERVAL;
  if (ccdTick === 0) {
    for (const c of coins) {
      const v = c.linvel();
      const fast = v.x * v.x + v.y * v.y + v.z * v.z > CCD_SPEED * CCD_SPEED;
      if (fast !== c.isCcdEnabled()) c.enableCcd(fast);
    }
  }

  // 台から落ちたコインを片付ける。手前の縁を越えて落ちた時点で獲得として数え、画面の外まで落ちたら消す
  for (let i = coins.length - 1; i >= 0; i--) {
    const c = coins[i];
    const p = c.translation();
    const fellBehind = p.z < WALL_Z - 0.5 && p.y < WALL_TOP;
    const won = wonCoins.has(c);
    if (!won && !fellBehind && p.z > FRONT_Z + 0.05 && p.y < -0.25) {
      wonCoins.add(c);
      if (!bs.warmingUp) onCoinWon({ x: p.x, y: p.y, z: p.z }, teamOfCoin(c));
      continue;
    }
    if (p.y < -1.8 || fellBehind) {
      if (!won && !fellBehind && !bs.warmingUp) {
        if (p.z > FRONT_Z - 0.5) onCoinWon({ x: p.x, y: p.y, z: p.z }, teamOfCoin(c));
        else if (Math.abs(p.x) > TABLE_HALF_W - SIDE_GAP_W - 0.3) onSideLost(p, teamOfCoin(c));
      }
      wonCoins.delete(c);
      removeCoinBody(c);
      coins.splice(i, 1);
    }
  }
}
