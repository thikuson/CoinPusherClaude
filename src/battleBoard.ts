// バトルモードの台：描画の準備、物理世界、台・スクリーン・プッシャー・コイン・メダル・投入機

import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import { usesTouchPad } from "./touchPad";
import { SILVER_BLUE, createCoinMaterials } from "./coinTexture";
import { BONUS_STARTS, COIN_H, DOUBLES, LIVE, LIVE_START_LOWER, COIN_R, FRONT_Z, HOOD_BOTTOM, HOOD_DEPTH, MAX_COINS, PAYOUT_HALF_W, PUSHER_CENTER_Y, PUSHER_FRONT_MAX, PUSHER_FRONT_MIN, PUSHER_HALF_D, PUSHER_HALF_H, PUSHER_PERIOD, PUSHER_TOP, SCREEN_H, SCREEN_W, SCREEN_Y, SIDE_GAP_W, SIDE_GAP_Z0, SIDE_GAP_Z1, STEP, TABLE_HALF_W, WALL_TOP, WALL_Z } from "./battleConfig";
import { bs } from "./battleState";

await RAPIER.init();

// フリーモード用の枚数表示は使わないので外す
document.getElementById("hud")?.remove();
document.body.classList.add("battleMode");
// 同時モードでは、順番制の表示（順番の線・ターン終了・早送りなど）を style.css で隠す
if (LIVE) document.body.classList.add("liveMode");
// 同時モードのダブルス：下の段に「交代」のボタンを出す（style.css）
if (LIVE && DOUBLES) document.body.classList.add("liveDoubles");

// ---------------------------------------------------------------
// 描画の準備
// ---------------------------------------------------------------
export const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

export const scene = new THREE.Scene();
scene.background = new THREE.Color(0x141a2c);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

export const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
export const CAM_POS = new THREE.Vector3(0, 11.2, 15.6);
export const CAM_TARGET = new THREE.Vector3(0, 1.0, -0.4);
camera.position.copy(CAM_POS);
camera.lookAt(CAM_TARGET);
// 横に狭い画面（スマホの縦向き）でも、台の左右（投入機を含む）が切れないよう縦の画角を広げる
const CAM_MIN_HALF_TAN_X = 0.36;
const CAM_BASE_FOV = 45;
function fitCamera(): void {
  const aspect = window.innerWidth / window.innerHeight;
  const baseTan = Math.tan(THREE.MathUtils.degToRad(CAM_BASE_FOV / 2));
  const tanY = Math.max(baseTan, CAM_MIN_HALF_TAN_X / aspect);
  camera.aspect = aspect;
  camera.fov = THREE.MathUtils.radToDeg(Math.atan(tanY) * 2);
  camera.updateProjectionMatrix();
}
fitCamera();
window.addEventListener("resize", () => {
  fitCamera();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

scene.add(new THREE.HemisphereLight(0xf0f4ff, 0x302040, 0.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(3, 12, 6);
sun.castShadow = true;
// 影の細かさ（影を計算するための画像の一辺の画素数）。スマホ・タブレット（タッチ操作の端末）では 1024 に下げる。
// 2048 では GPU メモリを約 17MB 使うが、1024 なら約 4MB で済む。画面が小さいので、影の縁が少しぼやけても目立ちにくい
const SHADOW_MAP_SIZE = usesTouchPad() ? 1024 : 2048;
sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
sun.shadow.camera.left = -7;
sun.shadow.camera.right = 7;
sun.shadow.camera.top = 7;
sun.shadow.camera.bottom = -6;
sun.shadow.bias = -0.0005;
scene.add(sun);

// ---------------------------------------------------------------
// 物理世界と台
// ---------------------------------------------------------------
export const world = new RAPIER.World({ x: 0, y: -30, z: 0 });
world.timestep = STEP;
world.integrationParameters.numSolverIterations = 2;
export const eventQueue = new RAPIER.EventQueue(true);

function addStaticBox(
  half: [number, number, number],
  pos: [number, number, number],
  material: THREE.Material | null,
  friction = 0.3,
  restitution = 0.1,
): RAPIER.Collider {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(...pos));
  const collider = world.createCollider(
    RAPIER.ColliderDesc.cuboid(...half)
      .setFriction(friction)
      .setRestitution(restitution)
      .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max),
    body,
  );
  if (material) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(half[0] * 2, half[1] * 2, half[2] * 2), material);
    mesh.position.set(...pos);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    scene.add(mesh);
  }
  return collider;
}

export const tableMat = new THREE.MeshStandardMaterial({ color: 0x8a98b0, metalness: 0.6, roughness: 0.35 });
export const frameMat = new THREE.MeshStandardMaterial({ color: 0x1f3a6a, metalness: 0.3, roughness: 0.5 });
const glassMat = new THREE.MeshStandardMaterial({
  color: 0xaaccff,
  metalness: 0.1,
  roughness: 0.05,
  transparent: true,
  opacity: 0.12,
  depthWrite: false,
});
const pusherMat = new THREE.MeshStandardMaterial({ color: 0xd8dce8, metalness: 0.9, roughness: 0.2 });

// 台の床（上面が y = 0）。左右の手前寄りに、サイド落ちの落とし口を空ける
const TABLE_BACK_Z = WALL_Z - 1;
// 台の上を滑りやすくするとき（ペンギンのスキル）に摩擦を変える当たり判定（床とプッシャー）
export const slipColliders: RAPIER.Collider[] = [];
{
  const T = 0.5; // 床の厚さの半分
  // 奥の部分（左右いっぱい。落とし口より奥）
  slipColliders.push(addStaticBox([TABLE_HALF_W, T, (SIDE_GAP_Z0 - TABLE_BACK_Z) / 2], [0, -T, (SIDE_GAP_Z0 + TABLE_BACK_Z) / 2], tableMat));
  // 真ん中（左右の落とし口の間）
  const midHalfW = TABLE_HALF_W - SIDE_GAP_W;
  slipColliders.push(addStaticBox([midHalfW, T, (FRONT_Z - SIDE_GAP_Z0) / 2], [0, -T, (FRONT_Z + SIDE_GAP_Z0) / 2], tableMat));
  // 左右の落とし口より手前の部分
  for (const s of [-1, 1]) {
    slipColliders.push(
      addStaticBox(
        [SIDE_GAP_W / 2, T, (FRONT_Z - SIDE_GAP_Z1) / 2],
        [s * (TABLE_HALF_W - SIDE_GAP_W / 2), -T, (FRONT_Z + SIDE_GAP_Z1) / 2],
        tableMat,
      ),
    );
    // 落とし口の中の暗い底と、ふちの黄色い線（見た目だけ）
    const pit = new THREE.Mesh(
      new THREE.PlaneGeometry(SIDE_GAP_W, SIDE_GAP_Z1 - SIDE_GAP_Z0),
      new THREE.MeshStandardMaterial({ color: 0x0c0810 }),
    );
    pit.rotation.x = -Math.PI / 2;
    pit.position.set(s * (TABLE_HALF_W - SIDE_GAP_W / 2), -1, (SIDE_GAP_Z0 + SIDE_GAP_Z1) / 2);
    scene.add(pit);
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xffc020, emissive: 0x804000, roughness: 0.5 });
    for (const z of [SIDE_GAP_Z0 - 0.04, SIDE_GAP_Z1 + 0.04]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(SIDE_GAP_W, 0.01, 0.08), stripeMat);
      line.position.set(s * (TABLE_HALF_W - SIDE_GAP_W / 2), 0.005, z);
      scene.add(line);
    }
  }
  // 台の手前の縁（左が 1P の色、右が CPU の色。見た目だけ）
  for (const s of [-1, 1]) {
    const edge = new THREE.Mesh(
      new THREE.BoxGeometry(TABLE_HALF_W, 0.01, 0.2),
      new THREE.MeshStandardMaterial({
        color: s < 0 ? 0xffc040 : 0x40c0ff,
        emissive: s < 0 ? 0x604000 : 0x004060,
      }),
    );
    edge.position.set((s * TABLE_HALF_W) / 2, 0.005, FRONT_Z - 0.1);
    scene.add(edge);
  }
}

// 同時モードで、ペンギンのスキルの間だけ、スキルを使った側のサイドの落とし口にかけるふた。
// 滑りやすくした自分の色のコインが横へ流れてサイドに落ち、かえって損をしていたため。
// 当たり判定はふだんは切っておき、見た目（氷のような青い板）も隠しておく
const sideLids = [-1, 1].map((s) => {
  const half: [number, number, number] = [SIDE_GAP_W / 2, 0.5, (SIDE_GAP_Z1 - SIDE_GAP_Z0) / 2];
  const pos: [number, number, number] = [s * (TABLE_HALF_W - SIDE_GAP_W / 2), -0.5, (SIDE_GAP_Z0 + SIDE_GAP_Z1) / 2];
  const collider = addStaticBox(half, pos, null);
  collider.setEnabled(false);
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(SIDE_GAP_W, 0.02, SIDE_GAP_Z1 - SIDE_GAP_Z0),
    new THREE.MeshStandardMaterial({ color: 0xa0e0ff, emissive: 0x2070b0, transparent: true, opacity: 0.85, roughness: 0.1 }),
  );
  mesh.position.set(pos[0], 0.005, pos[2]);
  mesh.visible = false;
  scene.add(mesh);
  return { collider, mesh };
});

/** サイドの落とし口のふたを開け閉めする（team 0 は左、1 は右） */
export function setSideLid(team: number, on: boolean): void {
  const lid = sideLids[team];
  if (!lid) return;
  lid.collider.setEnabled(on);
  lid.mesh.visible = on;
}
// 左右の壁（透明なガラス）
for (const s of [-1, 1]) {
  addStaticBox(
    [0.2, 3, (FRONT_Z - TABLE_BACK_Z) / 2],
    [s * (TABLE_HALF_W + 0.2), 2.5, (FRONT_Z + TABLE_BACK_Z) / 2],
    glassMat,
    0.1,
  );
}
// 奥の壁（コインが当たると跳ね返って音が鳴る）
const wallBottom = PUSHER_TOP - 0.3;
const wallHalfH = (WALL_TOP - wallBottom) / 2;
export const backWallCollider = addStaticBox(
  [TABLE_HALF_W, wallHalfH, 0.2],
  [0, wallBottom + wallHalfH, WALL_Z - 0.2],
  frameMat,
  0.1,
  0.55,
);

// ---------------------------------------------------------------
// スクリーン（キャラクターを映す）と払い出し口
// ---------------------------------------------------------------
export const screenMat = new THREE.MeshBasicMaterial({ color: 0x101018, toneMapped: false });
export const screenMesh = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(new THREE.PlaneGeometry(SCREEN_W, SCREEN_H), screenMat);
export const screenBezels: THREE.Mesh[] = []; // スクリーンの縁（スマホで帯を重ねている間は隠す）
{
  screenMesh.position.set(0, SCREEN_Y, WALL_Z + 0.01);
  scene.add(screenMesh);
  const bezelMat = new THREE.MeshStandardMaterial({ color: 0xc0c8e0, metalness: 0.9, roughness: 0.3 });
  const B = 0.12;
  for (const [w, h, x, y] of [
    [SCREEN_W + B * 2, B, 0, SCREEN_Y + SCREEN_H / 2 + B / 2],
    [SCREEN_W + B * 2, B, 0, SCREEN_Y - SCREEN_H / 2 - B / 2],
    [B, SCREEN_H, -SCREEN_W / 2 - B / 2, SCREEN_Y],
    [B, SCREEN_H, SCREEN_W / 2 + B / 2, SCREEN_Y],
  ]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), bezelMat);
    m.position.set(x, y, WALL_Z + 0.02);
    scene.add(m);
    screenBezels.push(m);
  }
  const hood = new THREE.Mesh(new THREE.BoxGeometry(SCREEN_W + 0.6, 0.4, HOOD_DEPTH), bezelMat);
  hood.position.set(0, HOOD_BOTTOM + 0.2, WALL_Z + HOOD_DEPTH / 2);
  hood.castShadow = true;
  scene.add(hood);
  const mouth = new THREE.Mesh(
    new THREE.BoxGeometry(PAYOUT_HALF_W * 2 + 0.9, 0.02, HOOD_DEPTH - 0.12),
    new THREE.MeshBasicMaterial({ color: 0x080808 }),
  );
  mouth.position.set(0, HOOD_BOTTOM - 0.005, WALL_Z + HOOD_DEPTH / 2 - 0.02);
  scene.add(mouth);
}

// プッシャー
export function pusherFrontZ(phase: number): number {
  const mid = (PUSHER_FRONT_MIN + PUSHER_FRONT_MAX) / 2;
  const amp = (PUSHER_FRONT_MAX - PUSHER_FRONT_MIN) / 2;
  return mid - amp * Math.cos(2 * Math.PI * phase);
}
export const pusherBody = world.createRigidBody(
  RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, PUSHER_CENTER_Y, pusherFrontZ(0) - PUSHER_HALF_D),
);
slipColliders.push(
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(TABLE_HALF_W - 0.02, PUSHER_HALF_H, PUSHER_HALF_D).setFriction(0.5).setRestitution(0.05),
    pusherBody,
  ),
);
export const slipFrictions = slipColliders.map((c) => c.friction()); // ふだんの摩擦（元に戻すときに使う）
export const pusherMesh = new THREE.Mesh(
  new THREE.BoxGeometry((TABLE_HALF_W - 0.02) * 2, PUSHER_HALF_H * 2, PUSHER_HALF_D * 2),
  pusherMat,
);
pusherMesh.castShadow = true;
pusherMesh.receiveShadow = true;
scene.add(pusherMesh);

// ---------------------------------------------------------------
// コイン
// ---------------------------------------------------------------
const coinGeo = new THREE.CylinderGeometry(COIN_R, COIN_R, COIN_H, 40);
export const coinMesh = new THREE.InstancedMesh(coinGeo, createCoinMaterials(), MAX_COINS);
coinMesh.castShadow = true;
coinMesh.receiveShadow = true;
coinMesh.count = 0;
coinMesh.frustumCulled = false;
scene.add(coinMesh);
export const coins: RAPIER.RigidBody[] = [];
// 同時モードでは、コインに持ち主のチームの色を付ける（左のチームは金色、右のチームは青みがかった銀色）。
// 台の上で入り乱れても、色で「だれのコインか」がわかり、受け皿に落ちたら持ち主のチームの攻撃になる。
// 右のチームのコインは、材質の違う 2 つ目の InstancedMesh で描く
export const coinMesh2 = new THREE.InstancedMesh(coinGeo, createCoinMaterials(SILVER_BLUE), MAX_COINS);
coinMesh2.castShadow = true;
coinMesh2.receiveShadow = true;
coinMesh2.count = 0;
coinMesh2.frustumCulled = false;
scene.add(coinMesh2);
/** コインの持ち主のチーム（同時モードだけ使う） */
export const coinTeam = new Map<RAPIER.RigidBody, 0 | 1>();
/** そのコインの持ち主のチーム（同時モードでないとき、または持ち主のないコインは -1） */
export function teamOfCoin(c: RAPIER.RigidBody): 0 | 1 | -1 {
  return coinTeam.get(c) ?? -1;
}
/** ペンギンのスキルで、いま滑りやすくしているチーム（同時モード。-1 ならなし） */
export const slipCoin = { team: -1 };
const COIN_FRICTION = 0.55;
/** 同時モードで、そのチームのコインだけを滑りやすくする（ペンギンのスキル）か、元に戻す */
export function setCoinSlippery(team: number, on: boolean, friction: number): void {
  slipCoin.team = on ? team : -1;
  for (const c of coins) if (coinTeam.get(c) === team) applyCoinFriction(c, on, friction);
}
function applyCoinFriction(c: RAPIER.RigidBody, on: boolean, friction: number): void {
  const col = c.collider(0);
  col.setFriction(on ? friction : COIN_FRICTION);
  // 床やプッシャーの摩擦と平均せずに、低い方（コインの値）を使わせる
  col.setFrictionCombineRule(on ? RAPIER.CoefficientCombineRule.Min : RAPIER.CoefficientCombineRule.Average);
}
export const SLIP_COIN_FRICTION = 0.12;
/** コインを片付ける（物理世界から外し、持ち主の記録も消す） */
export function removeCoinBody(c: RAPIER.RigidBody): void {
  coinTeam.delete(c);
  world.removeRigidBody(c);
}
const COIN_ANGULAR_DAMPING = 2.0;
export const CCD_SPEED = 2.5;
export const CCD_CHECK_INTERVAL = 4;

export function spawnCoin(
  pos: { x: number; y: number; z: number },
  rot: THREE.Quaternion,
  linvel = { x: 0, y: 0, z: 0 },
  angvel = { x: 0, y: 0, z: 0 },
  angularDamping = COIN_ANGULAR_DAMPING,
  team: 0 | 1 | -1 = pos.x < 0 ? 0 : 1,
): RAPIER.RigidBody | null {
  if (coins.length >= MAX_COINS) return null;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w })
      .setLinvel(linvel.x, linvel.y, linvel.z)
      .setAngvel(angvel)
      .setLinearDamping(0.05)
      .setAngularDamping(angularDamping)
      .setCcdEnabled(true),
  );
  world.createCollider(
    RAPIER.ColliderDesc.cylinder(COIN_H / 2, COIN_R)
      .setFriction(COIN_FRICTION)
      .setRestitution(0.03)
      .setDensity(1)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    body,
  );
  coins.push(body);
  // 同時モードでは、持ち主のチームを覚える（指定がなければ、出した位置が台の左半分なら左のチーム、右半分なら右のチーム）
  if (LIVE && team >= 0) {
    coinTeam.set(body, team as 0 | 1);
    if (slipCoin.team === team) applyCoinFriction(body, true, SLIP_COIN_FRICTION);
  }
  return body;
}

// 最初に台に置くコイン（毎回ちがう形になるよう、ランダムな位置・向き・重なりで置く）
// 同時モードでは減らす：台のコインが多いと、どちらが入れても両方の受け皿へ雪崩のように落ち、
// 入れた枚数（素早さ・投入枠）が勝ち負けにほとんど効かなかったため。
// 下の段はさらに少なめにして始め、台が育つまでは、素早さの高いキャラが先に受け皿へ届くようにする
const START_COINS_LOWER = LIVE ? LIVE_START_LOWER : 150;
const START_COINS_UPPER = LIVE ? 30 : 50;
// 並べたあとに、プッシャーを動かして台をならす時間（ステップ数。約 3 往復分）。
// 縁からあふれる分はこの間に落とし（だれの得にもしない）、縁ぎりぎりまでコインが詰まった状態で始める
export const WARMUP_STEPS = Math.round((PUSHER_PERIOD * 3) / STEP);
/** 最初のコインを台に並べる（トーナメントで次の試合に進むときにも、並べ直すのに使う） */
export function placeStartCoins(): void {
  const placed: { x: number; y: number; z: number }[] = [];
  const minDist2 = (COIN_R * 2 + 0.03) ** 2;
  const layerH = COIN_H + 0.03;
  const findLayer = (x: number, z: number, baseY: number, maxLayers: number): number | null => {
    for (let layer = 0; layer < maxLayers; layer++) {
      const y = baseY + layer * layerH;
      const hit = placed.some((p) => Math.abs(p.y - y) < layerH * 0.5 && (p.x - x) ** 2 + (p.z - z) ** 2 < minDist2);
      if (!hit) return y;
    }
    return null;
  };
  const messy = () =>
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        (Math.random() < 0.5 ? 0 : Math.PI) + (Math.random() - 0.5) * 0.25,
        Math.random() * Math.PI * 2,
        (Math.random() - 0.5) * 0.25,
        "YXZ",
      ),
    );
  const rand = (a: number, b: number) => a + Math.random() * (b - a);
  const scatter = (count: number, pick: () => { x: number; z: number } | null, baseY: number, maxLayers: number) => {
    let done = 0;
    for (let tries = 0; done < count && tries < count * 40; tries++) {
      const p = pick();
      if (!p) continue;
      const y = findLayer(p.x, p.z, baseY, maxLayers);
      if (y === null) continue;
      placed.push({ x: p.x, y, z: p.z });
      spawnCoin({ x: p.x, y: y + 0.01, z: p.z }, messy());
      done++;
    }
  };
  // 下の段：落とし口の上と、ボーナス物を置く場所はよける
  scatter(
    START_COINS_LOWER,
    () => {
      const z = rand(PUSHER_FRONT_MIN + 0.5, FRONT_Z - 0.3);
      const x = rand(-TABLE_HALF_W + COIN_R + 0.05, TABLE_HALF_W - COIN_R - 0.05);
      if (overSideGap(x, z, COIN_R)) return null;
      if (BONUS_STARTS.some((b) => Math.abs(x - b.x) < 0.9 && Math.abs(z - b.z) < 0.9)) return null;
      return { x, z };
    },
    COIN_H / 2,
    3,
  );
  // 上の段：プッシャーの上
  scatter(
    START_COINS_UPPER,
    () => ({
      x: rand(-TABLE_HALF_W + COIN_R + 0.1, TABLE_HALF_W - COIN_R - 0.1),
      z: rand(WALL_Z + COIN_R + 0.05, PUSHER_FRONT_MIN - COIN_R),
    }),
    PUSHER_TOP + COIN_H / 2 + 0.01,
    2,
  );
}
placeStartCoins();

/** (x, z) がサイドの落とし口の上か */
function overSideGap(x: number, z: number, margin = 0): boolean {
  return Math.abs(x) > TABLE_HALF_W - SIDE_GAP_W - margin && z > SIDE_GAP_Z0 - margin && z < SIDE_GAP_Z1 + margin;
}

// ---------------------------------------------------------------
// ボーナス物：台の上に置いてあるメダル。受け皿まで落とすと、そのターンのキャラに特殊効果がある
// ---------------------------------------------------------------
export type BonusId = "heal" | "bomb" | "bag" | "shower" | "sp" | "rush" | "spdUp" | "spdDown";
export interface BonusKind {
  id: BonusId;
  name: string;
  icon: string; // メダルの表に描く文字
  color: string;
  amount: number; // 効果の量（キャラの bonusRate 倍。いまは全キャラ 1.0）
  weight: number; // 出やすさ
}
export const BONUS_KINDS: BonusKind[] = [
  { id: "heal", name: "回復メダル", icon: "♥", color: "#e83050", amount: 75, weight: 25 },
  { id: "bomb", name: "ボムメダル", icon: "✸", color: "#404048", amount: 75, weight: 25 },
  { id: "bag", name: "コイン袋メダル", icon: "＋5", color: "#d0a020", amount: 5, weight: 20 },
  { id: "shower", name: "コインシャワーメダル", icon: "×8", color: "#2a70e0", amount: 8, weight: 15 },
  { id: "sp", name: "SP メダル", icon: "SP", color: "#9040d0", amount: 4, weight: 15 },
  { id: "rush", name: "ラッシュメダル", icon: "R", color: "#e07010", amount: 8, weight: 15 },
  // 素早さ：amount は順番のゲージの百分率（50 ならゲージの半分）
  { id: "spdUp", name: "素早さアップメダル", icon: "速↑", color: "#20b070", amount: 50, weight: 14 },
  { id: "spdDown", name: "素早さダウンメダル", icon: "速↓", color: "#5060a0", amount: 50, weight: 14 },
];
export const BONUS_R = 0.5;
export const BONUS_HALF_H = 0.12;
export const BONUS_RESPAWN = 3; // 落ちてから、払い出し口から代わりが出てくるまでの秒数

/** メダルの見た目（縁は金色、表と裏に効果の印） */
const bonusMats = new Map<string, THREE.Material[]>();
/**
 * スキルで落としたメダルの、持ち主のチームの色（同時モード。左は金色のチーム＝橙、右は銀青のチーム＝水色）。
 * 台のメダルは受け皿の左右どちらに落ちたかで持ち主が決まるが、スキルのメダルはどちらに落ちても持ち主の得になるので、
 * 縁と外側の輪をチームの色にして見分けられるようにする
 */
const OWNER_COLORS = ["#ff9a1a", "#4cc0ff"];

function bonusMaterials(kind: BonusKind, owner = -1): THREE.Material[] {
  const key = owner >= 0 ? `${kind.id}_${owner}` : kind.id;
  let mats = bonusMats.get(key);
  if (mats) return mats;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const g = canvas.getContext("2d")!;
  g.fillStyle = kind.color;
  g.beginPath();
  g.arc(64, 64, 64, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = owner >= 0 ? OWNER_COLORS[owner] : "#ffe080";
  g.lineWidth = owner >= 0 ? 26 : 10;
  g.beginPath();
  g.arc(64, 64, owner >= 0 ? 51 : 56, 0, Math.PI * 2);
  g.stroke();
  if (owner >= 0) {
    // チームの色の太い輪の内側に白い線を引き、ふつうのメダルと見分けやすくする
    g.strokeStyle = "#ffffff";
    g.lineWidth = 4;
    g.beginPath();
    g.arc(64, 64, 36, 0, Math.PI * 2);
    g.stroke();
  }
  g.fillStyle = "#ffffff";
  g.font = `900 ${kind.icon.length > 1 ? 50 : 70}px Arial Black, Arial, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(kind.icon, 64, 68);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.MeshStandardMaterial({ map: tex, metalness: 0.3, roughness: 0.4 });
  const edge =
    owner >= 0
      ? new THREE.MeshStandardMaterial({ color: OWNER_COLORS[owner], emissive: OWNER_COLORS[owner], emissiveIntensity: 0.9, metalness: 0.4, roughness: 0.3 })
      : new THREE.MeshStandardMaterial({ color: 0xffd060, metalness: 0.9, roughness: 0.25 });
  mats = [edge, face, face];
  bonusMats.set(key, mats);
  return mats;
}
const bonusGeo = new THREE.CylinderGeometry(BONUS_R, BONUS_R, BONUS_HALF_H * 2, 36);

/**
 * 同時モードで台に置くメダルの種類。回復・ボムは HP を直接動かしてコインの押し合いの勝負を崩し、
 * 素早さのメダルは効き方（投入枠の回復の速さ）がわかりにくいので、台には置かない
 * （ウサギ・コアラのスキルで落ちてくるメダルは、種類を指定して出すので、これまでどおり出る）
 */
const LIVE_BONUS_IDS: BonusId[] = ["bag", "shower", "sp", "rush"];

export function pickBonusKind(): BonusKind {
  const kinds = LIVE ? BONUS_KINDS.filter((k) => LIVE_BONUS_IDS.includes(k.id)) : BONUS_KINDS;
  const total = kinds.reduce((s, k) => s + k.weight, 0);
  let r = Math.random() * total;
  for (const k of kinds) {
    r -= k.weight;
    if (r < 0) return k;
  }
  return kinds[0];
}

export class BonusItem {
  body: RAPIER.RigidBody | null = null;
  respawn = -1;
  temp = false; // スキルで落としたメダル（落ちたら代わりを出さずに消す）
  owner = -1; // スキルで落としたメダルを使ったチーム（同時モードで、効果を受けるチーム。台のメダルは -1）
  mesh: THREE.Mesh;
  constructor(
    public kind: BonusKind,
    pos: { x: number; y: number; z: number } | null,
  ) {
    this.mesh = new THREE.Mesh(bonusGeo, bonusMaterials(kind));
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    scene.add(this.mesh);
    if (pos) this.spawn(pos);
    else {
      this.mesh.visible = false;
      this.respawn = BONUS_RESPAWN;
    }
  }
  spawn(pos: { x: number; y: number; z: number }): void {
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setLinearDamping(0.1)
        .setAngularDamping(1.5)
        .setCcdEnabled(true),
    );
    world.createCollider(
      RAPIER.ColliderDesc.cylinder(BONUS_HALF_H, BONUS_R).setDensity(0.8).setFriction(0.5).setRestitution(0.05),
      this.body,
    );
    this.mesh.visible = true;
  }
  /** スキルで落としたメダルの持ち主を決める（同時モードでは、持ち主のチームの色の縁にする） */
  setOwner(team: number): void {
    this.owner = team;
    if (LIVE && team >= 0) this.mesh.material = bonusMaterials(this.kind, team);
  }
  setKind(kind: BonusKind): void {
    this.kind = kind;
    this.mesh.material = bonusMaterials(kind);
  }
  syncMesh(): void {
    if (!this.body) return;
    const t = this.body.translation();
    const r = this.body.rotation();
    this.mesh.position.set(t.x, t.y, t.z);
    this.mesh.quaternion.set(r.x, r.y, r.z, r.w);
  }
}

export const bonusItems = BONUS_STARTS.map((p) => new BonusItem(pickBonusKind(), { x: p.x, y: BONUS_HALF_H + 0.02, z: p.z }));

// スキルで落とすメダル（ウサギ・コアラ）。スクリーンの下の払い出し口から、1 枚ずつ順に落とす
export const skillMedalQueue: BonusId[] = [];
/** スキルで落とすメダルを使ったチーム（skillMedalQueue と同じ順。同時モードで、そのチームの側に落とすのに使う） */
export const skillMedalTeams: number[] = [];

// ---------------------------------------------------------------
// 投入機（左が 1P、右が CPU）。フリーモードの投入機を、台の大きさに合わせて小さくしたもの。
// 壁ぎわの根元を軸に、12 度（ほぼ真横）から 72 度（奥向き）まで向きを変えられる
// ---------------------------------------------------------------
export const LAUNCHER_PIVOT_Z = -1.6;
export const MIN_AIM = THREE.MathUtils.degToRad(12);
export const MAX_AIM = THREE.MathUtils.degToRad(72);
export const AIM_KEY_SPEED = THREE.MathUtils.degToRad(60);
export const AIM_NUDGE = THREE.MathUtils.degToRad(3);
const AIM_TURN_SPEED = THREE.MathUtils.degToRad(120);
const CHUTE_RUN = 1.6;
export const CHUTE_TOP_Y = 3.1;
const CHUTE_END_Y = 2.5;
const CHANNEL_HW = COIN_H / 2 + 0.07;
const RAIL_HALF_H = 0.55;
export const MAX_PENDING = 3;
const EXIT_MAX_SPEED = 8;
const CHUTE_BOOST = 20;
const CHUTE_START_SPEED = 4.5;
/** 投入機のレールの出口（コインが台へ出ていく所）の、水平の位置 */
export function chuteExitOf(l: Launcher, aim: number): THREE.Vector2 {
  const dx = Math.cos(aim) * CHUTE_RUN * (l.side === 0 ? 1 : -1);
  const dz = -Math.sin(aim) * CHUTE_RUN;
  return new THREE.Vector2(l.pivot.x + dx, l.pivot.z + dz);
}

const chuteDrop = CHUTE_TOP_Y - CHUTE_END_Y;
const chuteLen = Math.hypot(CHUTE_RUN, chuteDrop);
const chuteSlope = Math.atan2(chuteDrop, CHUTE_RUN);
const chuteDirL = new THREE.Vector3(Math.cos(chuteSlope), -Math.sin(chuteSlope), 0);
const chuteNormL = new THREE.Vector3(Math.sin(chuteSlope), Math.cos(chuteSlope), 0);
const chuteRotL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -chuteSlope);
const chuteTopL = new THREE.Vector3(0, CHUTE_TOP_Y, 0);
const chuteMidL = new THREE.Vector3(CHUTE_RUN / 2, (CHUTE_TOP_Y + CHUTE_END_Y) / 2, 0);
const spawnL = chuteTopL.clone().addScaledVector(chuteDirL, COIN_R + 0.08).addScaledVector(chuteNormL, COIN_R + 0.03);
const standingL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
const railMat = new THREE.MeshStandardMaterial({ color: 0xc0c8d8, metalness: 0.8, roughness: 0.25 });
const railGlassMat = new THREE.MeshStandardMaterial({
  color: 0xbfe0ff,
  metalness: 0.1,
  roughness: 0.05,
  transparent: true,
  opacity: 0.3,
});
export const Y_AXIS = new THREE.Vector3(0, 1, 0);

export class Launcher {
  readonly body: RAPIER.RigidBody;
  readonly group = new THREE.Group();
  readonly pivot: THREE.Vector3;
  pending = 0;
  aim = (MIN_AIM + MAX_AIM) / 2;
  targetAim = this.aim;
  private readonly yawQ = new THREE.Quaternion();
  private readonly rolling: RAPIER.RigidBody[] = [];

  /** @param side 0 なら左（1P）、1 なら右（CPU） */
  constructor(readonly side: 0 | 1) {
    const s = side === 0 ? -1 : 1;
    this.pivot = new THREE.Vector3(s * (TABLE_HALF_W - 0.25), 0, LAUNCHER_PIVOT_Z);
    this.updateYaw();
    const q = this.yawQ;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(this.pivot.x, 0, this.pivot.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
    );
    this.group.position.copy(this.pivot);
    scene.add(this.group);
    this.addPart([chuteLen / 2, 0.05, CHANNEL_HW + 0.1], chuteMidL.clone().addScaledVector(chuteNormL, -0.05), railMat, 0.6);
    for (const z of [-1, 1]) {
      this.addPart(
        [chuteLen / 2, RAIL_HALF_H, 0.05],
        chuteMidL.clone().addScaledVector(chuteNormL, RAIL_HALF_H).add(new THREE.Vector3(0, 0, z * (CHANNEL_HW + 0.05))),
        railGlassMat,
        0,
        RAPIER.CoefficientCombineRule.Min,
      );
    }
    this.addPart(
      [0.05, RAIL_HALF_H, CHANNEL_HW + 0.1],
      chuteTopL.clone().addScaledVector(chuteNormL, RAIL_HALF_H).addScaledVector(chuteDirL, -0.05),
      railMat,
      0.1,
    );
    // 投入機の本体（見た目だけ。1P は黄色、CPU は青）
    const housingMat = new THREE.MeshStandardMaterial({
      color: side === 0 ? 0xc08a20 : 0x2c5a9a,
      metalness: 0.4,
      roughness: 0.4,
    });
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.2, 0.9), housingMat);
    housing.position.set(-0.3, CHUTE_TOP_Y + 0.5, 0);
    housing.castShadow = true;
    this.group.add(housing);
    const slotMesh = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.6, 0.12), new THREE.MeshStandardMaterial({ color: 0x111111 }));
    slotMesh.position.set(-0.04, CHUTE_TOP_Y + 0.65, 0);
    this.group.add(slotMesh);
    // 支える柱と腕（ガラスの壁の外側に立てる）
    const standX = s * (TABLE_HALF_W + 0.75);
    const armY = CHUTE_TOP_Y + 1.2;
    const pole = new THREE.Mesh(new THREE.BoxGeometry(0.3, armY + 2.6, 0.3), housingMat);
    pole.position.set(standX, (armY - 2.6) / 2, this.pivot.z);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(this.pivot.x - standX) + 0.15, 0.2, 0.25), housingMat);
    arm.position.set((standX + this.pivot.x) / 2, armY, this.pivot.z);
    const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, armY - (CHUTE_TOP_Y + 1.1), 16), railMat);
    hinge.position.set(this.pivot.x, (armY + CHUTE_TOP_Y + 1.1) / 2, this.pivot.z);
    for (const m of [pole, arm, hinge]) {
      m.castShadow = true;
      scene.add(m);
    }
    this.syncMesh();
  }

  private addPart(
    half: [number, number, number],
    center: THREE.Vector3,
    material: THREE.Material,
    friction: number,
    frictionRule = RAPIER.CoefficientCombineRule.Average,
  ): void {
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(...half)
        .setTranslation(center.x, center.y, center.z)
        .setRotation({ x: chuteRotL.x, y: chuteRotL.y, z: chuteRotL.z, w: chuteRotL.w })
        .setFriction(friction)
        .setFrictionCombineRule(frictionRule)
        .setRestitution(0.05),
      this.body,
    );
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(half[0] * 2, half[1] * 2, half[2] * 2), material);
    mesh.position.copy(center);
    mesh.quaternion.copy(chuteRotL);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  /** 角度を水平方向の回転に直す。左は +x 向きから奥へ、右は -x 向きから奥へ回す */
  private updateYaw(): void {
    this.yawQ.setFromAxisAngle(Y_AXIS, this.side === 0 ? this.aim : Math.PI - this.aim);
  }

  setAim(aim: number): void {
    this.targetAim = THREE.MathUtils.clamp(aim, MIN_AIM, MAX_AIM);
  }

  step(): void {
    const maxTurn = AIM_TURN_SPEED * STEP;
    this.aim += THREE.MathUtils.clamp(this.targetAim - this.aim, -maxTurn, maxTurn);
    this.updateYaw();
    const q = this.yawQ;
    this.body.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
    this.releaseExited();
    this.feed();
  }

  syncMesh(): void {
    const r = this.body.rotation();
    this.group.quaternion.set(r.x, r.y, r.z, r.w);
  }

  private releaseExited(): void {
    for (let i = this.rolling.length - 1; i >= 0; i--) {
      const c = this.rolling[i];
      if (!coins.includes(c)) {
        this.rolling.splice(i, 1);
        continue;
      }
      const p = c.translation();
      const dist = Math.hypot(p.x - this.pivot.x, p.z - this.pivot.z);
      if (dist <= CHUTE_RUN + 0.1) {
        const dir = chuteDirL.clone().applyQuaternion(this.yawQ);
        const v = c.linvel();
        const a = CHUTE_BOOST * STEP;
        c.setLinvel({ x: v.x + dir.x * a, y: v.y + dir.y * a, z: v.z + dir.z * a }, true);
      } else {
        c.setAngularDamping(COIN_ANGULAR_DAMPING);
        const v = c.linvel();
        const h = Math.hypot(v.x, v.z);
        if (h > EXIT_MAX_SPEED) {
          const k = EXIT_MAX_SPEED / h;
          c.setLinvel({ x: v.x * k, y: v.y, z: v.z * k }, true);
        }
        this.rolling.splice(i, 1);
      }
    }
  }

  /** レールの中を転がっている途中のコインがあるか */
  get busy(): boolean {
    return this.pending > 0 || this.rolling.length > 0;
  }

  private feed(): void {
    if (this.pending <= 0 || coins.length >= MAX_COINS) return;
    const q = this.yawQ;
    const pos = spawnL.clone().applyQuaternion(q).add(this.pivot);
    for (const c of coins) {
      const p = c.translation();
      if ((p.x - pos.x) ** 2 + (p.y - pos.y) ** 2 + (p.z - pos.z) ** 2 < (COIN_R * 2 + 0.03) ** 2) return;
    }
    this.pending--;
    // 手持ちが減るのは、いま番のキャラ（ダブルスでは、同じ投入機を 2 人で使う）。
    // 同時モードでは、投入した時点で投入枠を減らしているので、ここでは減らさない
    if (!LIVE && bs.owner >= 0) bs.fighters[bs.owner].hand--;
    const speed = CHUTE_START_SPEED + Math.random() * 0.3;
    const dir = chuteDirL.clone().applyQuaternion(q);
    const normal = chuteNormL.clone().applyQuaternion(q);
    const spin = new THREE.Vector3().crossVectors(normal, dir).multiplyScalar(speed / COIN_R);
    const lean = (Math.random() < 0.5 ? -1 : 1) * (0.06 + Math.random() * 0.06);
    const rot = new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(1, 0, 0), lean)
      .multiply(standingL)
      .premultiply(q);
    const body = spawnCoin(pos, rot, { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed }, spin, 0.4, this.side);
    if (body) {
      this.rolling.push(body);
      bs.turnCoins.push(body);
    }
  }
}
