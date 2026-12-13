// フリーモードの物理の 1 ステップ（プッシャー・払い出し・受け皿やサイドに落ちたコインの判定）

import * as THREE from "three";
import { playChecker, playClink, playThunk, playWin } from "./sound";
import { FRONT_Z, PUSHER_CENTER_Y, PUSHER_HALF_D, PUSHER_REACH_SPEED, STEP, WALL_TOP, WALL_Z } from "./freeConfig";
import { backWallCollider, checkerHalfW, checkerOpen, eventQueue, pusherBody, pusherFrontZ, world } from "./freeBoard";
import { checkBonusUnlocks, checkSpecialUnlock, stepCovers } from "./freeStage";
import { gainQueue, sideQueue, stepBonusItems, stepJackpot, stepPayout } from "./freePayout";
import { CCD_CHECK_INTERVAL, CCD_SPEED, POP_MAX_VY, coins, launchers, turnLaunchers } from "./freeLauncher";
import { checkGrand, checkWave, stepSweep, stepWave } from "./freeSweep";
import { free } from "./freeState";

// ---------------------------------------------------------------
// 物理の 1 ステップ
// ---------------------------------------------------------------
let ccdTick = 0; // CCD の切り替えを確かめるタイミングを数える

export function stepPhysics(): void {
  free.pusherPhase = (free.pusherPhase + STEP / free.pusherPeriod) % 1;
  // プッシャーの押し出す位置を、目標の位置へ少しずつ近づける
  const reachStep = PUSHER_REACH_SPEED * STEP;
  free.pusherFrontMax += THREE.MathUtils.clamp(free.pusherFrontMaxTarget - free.pusherFrontMax, -reachStep, reachStep);
  if (free.feverLeft > 0) free.feverLeft = Math.max(0, free.feverLeft - STEP);
  stepCovers();
  pusherBody.setNextKinematicTranslation({
    x: 0,
    y: PUSHER_CENTER_Y,
    z: pusherFrontZ(free.pusherPhase) - PUSHER_HALF_D,
  });
  turnLaunchers();
  for (const l of launchers) l.step();
  stepPayout();
  stepJackpot();
  stepBonusItems();
  stepSweep();
  stepWave();
  world.step(eventQueue);

  eventQueue.drainCollisionEvents((h1, h2, started) => {
    if (!started || free.warmingUp) return;
    const b1 = world.getCollider(h1)?.parent();
    const b2 = world.getCollider(h2)?.parent();
    if (!b1 || !b2) return;
    const v1 = b1.linvel();
    const v2 = b2.linvel();
    const rel = Math.hypot(v1.x - v2.x, v1.y - v2.y, v1.z - v2.z);
    if (h1 === backWallCollider.handle || h2 === backWallCollider.handle) {
      // 奥の壁に当たったときは「カン」という重めの音
      if (rel > 0.4) playThunk(rel / 4);
    } else if (rel > 0.6) {
      playClink(rel / 6, b1.isFixed() || b2.isFixed() ? 0.8 : 1);
    }
  });

  // コインの跳ね上がりを抑え、速く動いているコインだけ CCD を有効にする
  // （台の上で押されているだけのコインには CCD を使わない）
  ccdTick = (ccdTick + 1) % CCD_CHECK_INTERVAL;
  for (const c of coins) {
    const v = c.linvel();
    if (v.y > POP_MAX_VY) c.setLinvel({ x: v.x, y: POP_MAX_VY, z: v.z }, true);
    if (ccdTick === 0) {
      const fast = v.x * v.x + v.y * v.y + v.z * v.z > CCD_SPEED * CCD_SPEED;
      if (fast !== c.isCcdEnabled()) c.enableCcd(fast);
    }
  }

  // 台から落ちたコインを片付ける
  for (let i = coins.length - 1; i >= 0; i--) {
    const p = coins[i].translation();
    // 万一、奥の壁を越えて裏側へ落ちたコインも片付ける
    const fellBehind = p.z < WALL_Z - 0.5 && p.y < WALL_TOP;
    if (p.y < -1.8 || fellBehind) {
      if (fellBehind) {
        // 何もしない
      } else if (p.z > FRONT_Z - 0.5) {
        // 台の手前の端から受け皿へ。チェッカーの仕切りの間を通ったものはポイントにもなる
        if (!free.warmingUp) {
          free.won++;
          free.credit++;
          // ツメが閉じている間は、チェッカーの部分から落ちてもふつうの獲得になる
          const viaChecker = Math.abs(p.x) < checkerHalfW && checkerOpen();
          if (viaChecker) {
            // チェッカーの看板を光らせ、専用の音を鳴らす（ポイントは光が CHECK に着いたときに加える）
            free.checkerFlash = 1.0;
            playChecker();
          } else {
            playWin();
          }
          gainQueue.push({ x: p.x, y: p.y, z: p.z, viaChecker });
        }
      } else if (!free.warmingUp) {
        // 左右の落とし口から落ちた（サイド落ち）
        free.sideLost++;
        sideQueue.push({ x: p.x, y: p.y, z: p.z });
      }
      world.removeRigidBody(coins[i]);
      coins.splice(i, 1);
    }
  }
  if (!free.warmingUp) {
    checkSpecialUnlock();
    checkBonusUnlocks();
    checkGrand();
    checkWave();
  }
}
