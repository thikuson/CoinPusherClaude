// フリーモードの保存と、タイトル画面（はじめから・つづきから）

import * as THREE from "three";
import { PAYOUTS, STOCK_MAX } from "./slot";
import { CLEAR_LEVEL, COIN_R, PUSHER_CENTER_Y, PUSHER_HALF_D } from "./freeConfig";
import { pusherBody, pusherFrontZ, slot, wallX, world } from "./freeBoard";
import { applyStage, levelOf } from "./freeStage";
import { JP_RANKS, jp, jpSeen, slotSeen } from "./freePayout";
import { ALL_KINDS, BONUS_KINDS, BonusItem, bonusGot, bonusItems, unlockedKinds } from "./freeBonus";
import { coins, spawnCoin } from "./freeLauncher";
import { GRAND_NAME, SWEEP_NAME, WAVE_NAME, allRevealed, grandActive, sweep, wave, waveTargetAfter } from "./freeSweep";
import { free } from "./freeState";

// ---------------------------------------------------------------
// 保存と、タイトル画面（はじめから・つづきから）
// ---------------------------------------------------------------
const SAVE_KEY = "coinPusherClaude.save.v1";

type Vec3Arr = [number, number, number];
type QuatArr = [number, number, number, number];
interface SaveData {
  version: 1;
  savedAt: number;
  credit: number;
  won: number;
  sideLost: number;
  sweepCount: number;
  jpPool: number;
  jpQueue: number;
  payoutLeft: number;
  checkerPoints: number;
  stock: number;
  feverLeft: number;
  specialUnlocked: boolean;
  pusherPhase: number;
  checkerLocked?: boolean; // 古い保存データにはない
  sevenCount?: number; // 古い保存データにはない
  unlocked?: string[]; // 解放済みのボーナス物（古い保存データにはない。そのときはすべて解放済みとする）
  continueUsed?: boolean; // コンティニューを使ったか（古い保存データにはない）
  slotSeen?: number[]; // そろったことのある図柄（古い保存データにはない。そのときはすべてそろったことにする）
  bonusGot?: string[]; // 受け皿に落ちたことのあるボーナス物（古い保存データにはない。そのときはすべて落ちたことにする）
  jpSeen?: string[]; // 玉が入ったことのある JP 抽選のランク（古い保存データにはない。そのときはすべて入ったことにする）
  grandDone?: boolean; // 全段一掃のイベントを済ませたか（古い保存データにはない）
  cleared?: boolean; // LEVEL 10 のクリアを済ませたか（古い保存データにはない）
  playTime?: number; // 遊んだ時間（秒。古い保存データにはない）
  inserted?: number; // 投入した枚数の合計（古い保存データにはない）
  coins: number[][]; // [x, y, z, qx, qy, qz, qw]
  items: { kind: number; pos: Vec3Arr | null; rot: QuatArr | null }[];
}

const r4 = (v: number) => Math.round(v * 10000) / 10000;

export function readSave(): SaveData | null {
  try {
    const text = localStorage.getItem(SAVE_KEY);
    if (!text) return null;
    const data = JSON.parse(text) as SaveData;
    return data.version === 1 ? data : null;
  } catch {
    return null;
  }
}

/** いまの状態を保存できるか（抽選やゴールドラッシュの途中は、結果が失われるので保存しない） */
export function saveBlockedReason(): string | null {
  if (free.clearDelay >= 0) return "クリア演出中"; // ここで保存すると、読み込んだときにクリアの画面が出なくなるため
  if (jp.active) return "JP 抽選中";
  if (grandActive) return `${GRAND_NAME}中`;
  if (sweep) return `${SWEEP_NAME}中`;
  if (wave) return `${WAVE_NAME}中`;
  return null;
}

export function saveGame(): boolean {
  if (saveBlockedReason()) return false;
  const data: SaveData = {
    version: 1,
    savedAt: Date.now(),
    credit: free.credit,
    won: free.won,
    sideLost: free.sideLost,
    sweepCount: free.sweepCount,
    jpPool: free.jpPool,
    jpQueue: free.jpQueue,
    payoutLeft: free.payoutLeft,
    checkerPoints: free.checkerPoints,
    // リールが回っている途中なら、その回の分を保留に戻して保存する（つづきからで回し直す）
    stock: Math.min(STOCK_MAX, slot.stock + (slot.spinning ? 1 : 0)),
    feverLeft: free.feverLeft,
    specialUnlocked: free.specialUnlocked,
    pusherPhase: free.pusherPhase,
    checkerLocked: free.checkerLocked,
    sevenCount: free.sevenCount,
    unlocked: [...unlockedKinds],
    continueUsed: free.continueUsed,
    slotSeen: [...slotSeen],
    bonusGot: [...bonusGot],
    jpSeen: [...jpSeen],
    grandDone: free.grandDone,
    cleared: free.cleared,
    playTime: free.playTime,
    inserted: free.insertedTotal,
    coins: coins.map((c) => {
      const t = c.translation();
      const q = c.rotation();
      return [t.x, t.y, t.z, q.x, q.y, q.z, q.w].map(r4);
    }),
    items: bonusItems.map((b) => {
      const kind = ALL_KINDS.indexOf(b.kind);
      if (!b.body) return { kind, pos: null, rot: null };
      const t = b.body.translation();
      const q = b.body.rotation();
      return { kind, pos: [t.x, t.y, t.z].map(r4) as Vec3Arr, rot: [q.x, q.y, q.z, q.w].map(r4) as QuatArr };
    }),
  };
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

/** 保存した状態を読み込み、台の上をその状態に置き換える */
/** (x, z) が、いまの台の左右の壁の内側か（コイン 1 枚分の余裕を見る） */
function insideTable(x: number, z: number): boolean {
  return Math.abs(x) < wallX(z) - COIN_R;
}

export function loadGame(data: SaveData): void {
  for (const c of coins) world.removeRigidBody(c);
  coins.length = 0;
  for (const b of bonusItems) b.dispose();
  bonusItems.length = 0;

  // 台の横幅を狭める前に保存したデータでは、いまの台の外（壁の中）にあるコインやボーナス物がある。
  // コインは失わないよう払い出しの残りに加えて、スクリーンの上から出し直す。
  // ボーナス物は払い出し口から落とし直す
  let outside = 0;
  for (const c of data.coins) {
    if (!insideTable(c[0], c[2])) {
      outside++;
      continue;
    }
    spawnCoin({ x: c[0], y: c[1], z: c[2] }, new THREE.Quaternion(c[3], c[4], c[5], c[6]));
  }
  for (const it of data.items) {
    const kind = ALL_KINDS[it.kind];
    if (!kind) continue;
    const inside = it.pos && insideTable(it.pos[0], it.pos[2]);
    const pos = it.pos && inside ? { x: it.pos[0], y: it.pos[1], z: it.pos[2] } : null;
    const rot = it.rot ? { x: it.rot[0], y: it.rot[1], z: it.rot[2], w: it.rot[3] } : undefined;
    bonusItems.push(new BonusItem(kind, pos, rot));
  }
  free.credit = data.credit;
  free.won = data.won;
  free.sideLost = data.sideLost;
  free.sweepCount = data.sweepCount;
  free.jpPool = data.jpPool;
  free.jpQueue = data.jpQueue;
  free.payoutLeft = data.payoutLeft + outside;
  free.checkerPoints = data.checkerPoints;
  slot.checkerPoints = free.checkerPoints;
  slot.stock = data.stock;
  free.feverLeft = data.feverLeft;
  free.specialUnlocked = data.specialUnlocked;
  free.checkerLocked = data.checkerLocked ?? false;
  free.sevenCount = data.sevenCount ?? 0;
  unlockedKinds.clear();
  for (const name of data.unlocked ?? BONUS_KINDS.map((k) => k.name)) unlockedKinds.add(name);
  free.continueUsed = data.continueUsed ?? false;
  // 古い保存データでは、初回 ×2 はもう使ったものとして扱う（すでに遊んでいた分に後から付けないため）
  slotSeen.clear();
  for (const i of data.slotSeen ?? PAYOUTS.map((_, i) => i)) slotSeen.add(i);
  bonusGot.clear();
  for (const name of data.bonusGot ?? ALL_KINDS.map((k) => k.name)) bonusGot.add(name);
  jpSeen.clear();
  for (const r of data.jpSeen ?? [...JP_RANKS, "JP"]) jpSeen.add(r);
  // すでにすべて解放済みの古い保存データでは、全段一掃は済んだものとする（読み込んだだけで起きないように）
  free.grandDone = data.grandDone ?? allRevealed();
  // クリアの記録がない古い保存データでは、すでに LEVEL 10 以上ならクリア済みとする
  // （読み込んだだけでクリアの画面が出ないように）
  free.cleared = data.cleared ?? levelOf(data.sweepCount) >= CLEAR_LEVEL;
  // 遊んだ時間と投入した枚数は、記録のない古い保存データでは 0 から数え直す（自己ベストには数えない）
  free.playTime = data.playTime ?? 0;
  free.insertedTotal = data.inserted ?? 0;
  free.statsComplete = data.playTime !== undefined;
  free.nextWaveAt = waveTargetAfter(free.won);
  free.pusherPhase = data.pusherPhase;
  applyStage();
  free.pusherFrontMax = free.pusherFrontMaxTarget; // 読み込んだときは、押し出す位置をすぐに合わせる
  pusherBody.setTranslation({ x: 0, y: PUSHER_CENTER_Y, z: pusherFrontZ(free.pusherPhase) - PUSHER_HALF_D }, true);
  applyStage();
}
