// フリーモードのボーナス物（宝箱・ボール・フィギュア・コインの束・王冠）

import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import { createCoinMaterials } from "./coinTexture";
import { BALL_R, BONUS_START, BUNDLE_COUNT, BUNDLE_HALF_H, CHEST_HALF, COIN_H, COIN_R, CROWN_HALF_H, CROWN_R, FIGURE_HALF_H, FIGURE_R, STAGE_MAX } from "./freeConfig";
import { scene, world } from "./freeBoard";
import { coins } from "./freeLauncher";
import { free } from "./freeState";

// ---------------------------------------------------------------
// ボーナス物：下の段に、宝箱・ボール・フィギュアを 1 つずつ置いてある。
// 受け皿まで押し出すと、それぞれの枚数の払い出しがある。
// 獲得すると、しばらくしてから払い出し口から同じ物が落ちてくる
// ---------------------------------------------------------------
const goldMat = new THREE.MeshStandardMaterial({ color: 0xffd060, metalness: 0.9, roughness: 0.25 });

/** 宝箱の見た目 */
function createChestMesh(): THREE.Group {
  const [hx, hy, hz] = CHEST_HALF;
  const group = new THREE.Group();
  // 箱の部分（下 6 割）
  const base = new THREE.Mesh(
    new THREE.BoxGeometry(hx * 2, hy * 1.2, hz * 2),
    new THREE.MeshStandardMaterial({ color: 0x8b3a1a, roughness: 0.6 }),
  );
  base.position.y = -hy * 0.4;
  // 丸いふた（上 4 割）
  const lid = new THREE.Mesh(
    new THREE.CylinderGeometry(hz, hz, hx * 2, 20, 1, false, 0, Math.PI),
    new THREE.MeshStandardMaterial({ color: 0xa8461e, roughness: 0.5 }),
  );
  lid.rotation.z = Math.PI / 2;
  lid.scale.set((hy * 0.8) / hz, 1, 1);
  lid.position.y = hy * 0.2;
  group.add(base, lid);
  for (const x of [-hx * 0.6, hx * 0.6]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.1, hy * 1.25, hz * 2 + 0.02), goldMat);
    band.position.set(x, -hy * 0.4, 0);
    group.add(band);
  }
  const lock = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.2, 0.06), goldMat);
  lock.position.set(0, hy * 0.1, hz + 0.02);
  group.add(lock);
  return group;
}

/** ボールの見た目（赤・白・青の縦じまに、金の星） */
function createBallMesh(): THREE.Group {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const g = canvas.getContext("2d")!;
  const colors = ["#e83040", "#ffffff", "#2f6fe0", "#ffffff"];
  for (let i = 0; i < 8; i++) {
    g.fillStyle = colors[i % colors.length];
    g.fillRect(i * 32, 0, 32, 128);
  }
  // 上下の極に金色の帽子
  g.fillStyle = "#ffd060";
  g.fillRect(0, 0, 256, 14);
  g.fillRect(0, 114, 256, 14);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const group = new THREE.Group();
  group.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(BALL_R, 32, 20),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.3, metalness: 0.1 }),
    ),
  );
  return group;
}

/** フィギュアの見た目（金色の台座に乗った、丸いロボットの人形） */
function createFigureMesh(): THREE.Group {
  const H = FIGURE_HALF_H;
  const R = FIGURE_R;
  const group = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x40c0a0, roughness: 0.35, metalness: 0.2 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf4f4f4, roughness: 0.3 });
  const blackMat = new THREE.MeshStandardMaterial({ color: 0x101018, roughness: 0.2 });
  // 台座
  const base = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.16, 32), goldMat);
  base.position.y = -H + 0.08;
  // 胴体
  const body = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.7, R * 0.85, 0.42, 24), bodyMat);
  body.position.y = -H + 0.16 + 0.21;
  // 胸の星（金色の円で代用）
  const badge = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.02, 16), goldMat);
  badge.rotation.x = Math.PI / 2;
  badge.position.set(0, body.position.y + 0.04, R * 0.78);
  // 頭
  const headY = body.position.y + 0.21 + 0.2;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 24, 16), whiteMat);
  head.position.y = headY;
  // 目
  for (const x of [-0.08, 0.08]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8), blackMat);
    eye.position.set(x, headY + 0.03, 0.21);
    group.add(eye);
  }
  // アンテナ
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.12, 8), goldMat);
  rod.position.y = headY + 0.28;
  const tip = new THREE.Mesh(
    new THREE.SphereGeometry(0.045, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xff4060, emissive: 0xff2040, emissiveIntensity: 0.8 }),
  );
  tip.position.y = headY + 0.36;
  group.add(base, body, badge, head, rod, tip);
  return group;
}

/** コインの束の見た目（コインを 10 枚積み、紙の帯で留めたもの） */
const bundleCoinGeo = new THREE.CylinderGeometry(COIN_R, COIN_R, COIN_H * 0.96, 32);
const bundleCoinMats = createCoinMaterials();
const bundleBandMat = new THREE.MeshStandardMaterial({ color: 0xd02838, roughness: 0.7 });
function createBundleMesh(): THREE.Group {
  const group = new THREE.Group();
  for (let i = 0; i < BUNDLE_COUNT; i++) {
    const coin = new THREE.Mesh(bundleCoinGeo, bundleCoinMats);
    // 少しずつずらし、向きもばらばらにして、積んだ感じを出す
    coin.position.set((Math.random() - 0.5) * 0.03, -BUNDLE_HALF_H + COIN_H * (i + 0.5), (Math.random() - 0.5) * 0.03);
    coin.rotation.y = Math.random() * Math.PI * 2;
    group.add(coin);
  }
  const band = new THREE.Mesh(new THREE.CylinderGeometry(COIN_R + 0.015, COIN_R + 0.015, 0.22, 32, 1, true), bundleBandMat);
  group.add(band);
  return group;
}

/** 王冠の見た目（特別なボーナス物。紫のクッションに乗った金の王冠） */
function createCrownMesh(): THREE.Group {
  const R = CROWN_R;
  const H = CROWN_HALF_H;
  const group = new THREE.Group();
  const cushion = new THREE.Mesh(
    new THREE.CylinderGeometry(R, R, 0.16, 32),
    new THREE.MeshStandardMaterial({ color: 0x6a2090, roughness: 0.8 }),
  );
  cushion.position.y = -H + 0.08;
  const bandH = 0.24;
  const band = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.85, R * 0.8, bandH, 32, 1, true), goldMat);
  band.position.y = -H + 0.16 + bandH / 2;
  group.add(cushion, band);
  // 縁のとがった飾りと、宝石
  const gemColors = [0xff2040, 0x20a0ff, 0x30e070, 0xff2040, 0x20a0ff, 0x30e070];
  const spikeH = 2 * H - 0.16 - bandH;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.1, spikeH, 12), goldMat);
    spike.position.set(Math.sin(a) * R * 0.82, -H + 0.16 + bandH + spikeH / 2, Math.cos(a) * R * 0.82);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), goldMat);
    ball.position.set(spike.position.x, H + 0.02, spike.position.z);
    const gem = new THREE.Mesh(
      new THREE.SphereGeometry(0.06, 12, 8),
      new THREE.MeshStandardMaterial({ color: gemColors[i], emissive: gemColors[i], emissiveIntensity: 0.5, roughness: 0.1 }),
    );
    gem.position.set(Math.sin(a) * R * 0.86, band.position.y, Math.cos(a) * R * 0.86);
    group.add(spike, ball, gem);
  }
  return group;
}

/** ボーナス物の種類ごとの設定 */
interface BonusKind {
  name: string; // 獲得したときにスクリーンに出す名前
  bonus: number; // 払い出し枚数（ゴールドラッシュ 0 回のとき）
  halfHeight: number; // 高さの半分（置くときの高さに使う）
  halfDepth: number; // 奥行きの半分（払い出し口から落とすときの位置に使う）
  collider: () => RAPIER.ColliderDesc;
  angularDamping: number;
  mesh: () => THREE.Group;
}

export const BONUS_KINDS: BonusKind[] = [
  {
    name: "宝箱",
    bonus: 30,
    halfHeight: CHEST_HALF[1],
    halfDepth: CHEST_HALF[2],
    collider: () => RAPIER.ColliderDesc.cuboid(...CHEST_HALF).setDensity(0.6).setFriction(0.5),
    angularDamping: 1.5,
    mesh: createChestMesh,
  },
  {
    // 転がりやすいので、回転の減衰を強めにして、押されてもゆっくり動くようにする
    name: "ボール",
    bonus: 20,
    halfHeight: BALL_R,
    halfDepth: BALL_R,
    collider: () => RAPIER.ColliderDesc.ball(BALL_R).setDensity(0.5).setFriction(0.8),
    angularDamping: 4,
    mesh: createBallMesh,
  },
  {
    // 背が高いので、押されると倒れることもある。倒れると落としにくくなるぶん枚数を多めにする
    name: "フィギュア",
    bonus: 50,
    halfHeight: FIGURE_HALF_H,
    halfDepth: FIGURE_R,
    collider: () => RAPIER.ColliderDesc.cylinder(FIGURE_HALF_H, FIGURE_R).setDensity(0.6).setFriction(0.5),
    angularDamping: 1.5,
    mesh: createFigureMesh,
  },
  {
    // 普通のコインより重いので、押されてもずっしりと動く
    name: "コインの束",
    bonus: BUNDLE_COUNT,
    halfHeight: BUNDLE_HALF_H,
    halfDepth: COIN_R,
    collider: () => RAPIER.ColliderDesc.cylinder(BUNDLE_HALF_H, COIN_R).setDensity(1).setFriction(0.5),
    angularDamping: 1.5,
    mesh: createBundleMesh,
  },
];

/**
 * ボーナス物の出やすさ（獲得した後の代わりと、ゴールドラッシュで増える物に使う。合計 100）。
 * どれも台の上を進む速さはほぼ同じなので、払い出し枚数の多い物ほど出にくくして釣り合いを取る
 */
const BONUS_WEIGHTS: Record<string, number> = {
  フィギュア: 10,
  宝箱: 15,
  ボール: 25,
  コインの束: 50,
};

/**
 * ボーナス物の解放：最初はコインの束だけが出てくる。ほかの物は条件を満たすと解放され、
 * 台の上に 1 つ増える。解放した後は、獲得した後の代わりやゴールドラッシュで増える物にも出てくる
 */
export const BONUS_UNLOCKS: { name: string; label: string; target: number; progress: () => number }[] = [
  { name: "フィギュア", label: "サイド落ち", target: 300, progress: () => free.sideLost - free.sideInFlight },
  { name: "ボール", label: "台の上", target: 600, progress: () => coins.length }, // 投入し続けても 530 枚前後で頭打ちになるので、大きな払い出しが重なったときに届く枚数にする
  { name: "宝箱", label: "獲得", target: 1000, progress: () => free.won - free.gainInFlight },
];
/** 解放済みのボーナス物の名前（王冠は別に扱う） */
export const unlockedKinds = new Set<string>(["コインの束"]);
export const bonusGot = new Set<string>(); // 一度でも受け皿に落ちたボーナス物の種類（初回だけ払い出しを 2 倍にする）

/** 出やすさに合わせて、解放済みのボーナス物の種類をくじで選ぶ（王冠は含めない） */
export function pickBonusKind(): BonusKind {
  const kinds = BONUS_KINDS.filter((k) => unlockedKinds.has(k.name));
  const total = kinds.reduce((sum, k) => sum + BONUS_WEIGHTS[k.name], 0);
  let r = Math.random() * total;
  for (const k of kinds) {
    r -= BONUS_WEIGHTS[k.name];
    if (r < 0) return k;
  }
  return kinds[kinds.length - 1];
}

/** 特別なボーナス物（サイド落ちの合計で 1 つだけ現れる。ゴールドラッシュでは増えない） */
export const SPECIAL_KIND: BonusKind = {
  name: "王冠",
  bonus: 100,
  halfHeight: CROWN_HALF_H,
  halfDepth: CROWN_R,
  collider: () => RAPIER.ColliderDesc.cylinder(CROWN_HALF_H, CROWN_R).setDensity(0.6).setFriction(0.5),
  angularDamping: 1.5,
  mesh: createCrownMesh,
};

/** 保存のときに種類を番号で表すための一覧 */
export const ALL_KINDS = [...BONUS_KINDS, SPECIAL_KIND];

/**
 * 格上げした払い出し枚数（ボーナス物・スロット・JP 抽選の A〜D で共通）。
 * レベルが 1 上がるごとに、最初の枚数の 20% 分ずつ増える（端数は切り上げ。LEVEL 10 で最初の 2.8 倍）。
 * 以前はその時点の枚数から 20% ずつ増やしていたが、増え方が速すぎて手持ちが減らなくなり、緊張感がなくなったため、
 * 足し算の増え方にした。クリア後（エンドレス）は増やさず、LEVEL 10 の枚数のままにする。
 * 小数の誤差で切り上げがずれないよう、整数のまま計算する
 */
export function boosted(base: number): number {
  const n = Math.min(free.sweepCount, STAGE_MAX);
  return Math.ceil((base * (5 + n)) / 5);
}

/** ボーナス物のいまの払い出し枚数 */
export function bonusValue(kind: BonusKind): number {
  return boosted(kind.bonus);
}

export class BonusItem {
  body: RAPIER.RigidBody | null = null;
  /** 代わりが出てくるまでの残り時間（-1 なら待っていない） */
  respawn = -1;
  /** 台の上に出てからの秒数（開発中の調整用） */
  age = 0;
  mesh: THREE.Group;

  /**
   * @param pos 最初に置く位置。null なら、少し後に払い出し口から落としてくる
   */
  constructor(
    public kind: BonusKind,
    pos: { x: number; y: number; z: number } | null,
    rot?: { x: number; y: number; z: number; w: number },
  ) {
    this.mesh = BonusItem.createMesh(kind);
    if (pos) {
      this.spawn(pos, rot);
    } else {
      this.mesh.visible = false;
      this.respawn = 0.3;
    }
  }

  spawn(pos: { x: number; y: number; z: number }, rot = { x: 0, y: 0, z: 0, w: 1 }): void {
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation(rot)
        .setLinearDamping(0.1)
        .setAngularDamping(this.kind.angularDamping)
        .setCcdEnabled(true),
    );
    world.createCollider(this.kind.collider().setRestitution(0.05), this.body);
    this.mesh.visible = true;
    this.age = 0;
  }

  private static createMesh(kind: BonusKind): THREE.Group {
    const mesh = kind.mesh();
    mesh.traverse((o) => {
      o.castShadow = true;
      o.receiveShadow = true;
    });
    mesh.visible = false;
    scene.add(mesh);
    return mesh;
  }

  /** 種類を変える（台の上にないときだけ呼ぶ。次に出てくるときはこの種類になる） */
  setKind(kind: BonusKind): void {
    if (kind === this.kind) return;
    scene.remove(this.mesh);
    this.kind = kind;
    this.mesh = BonusItem.createMesh(kind);
  }

  /** 物理と描画から取り除く（つづきからを読み込むとき） */
  dispose(): void {
    if (this.body) world.removeRigidBody(this.body);
    this.body = null;
    scene.remove(this.mesh);
  }

  /** 描画を物理の状態に合わせる */
  syncMesh(): void {
    if (!this.body) return;
    const t = this.body.translation();
    const r = this.body.rotation();
    this.mesh.position.set(t.x, t.y, t.z);
    this.mesh.quaternion.set(r.x, r.y, r.z, r.w);
  }
}

// 最初はコインの束を 1 つだけ置く
const BUNDLE_KIND = BONUS_KINDS.find((k) => k.name === "コインの束")!;
export const bonusItems = [
  new BonusItem(BUNDLE_KIND, { x: BONUS_START.x, y: BUNDLE_KIND.halfHeight + 0.02, z: BONUS_START.z }),
];
