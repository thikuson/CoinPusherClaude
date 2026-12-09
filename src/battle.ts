// バトルモード：プレイヤー（1P）と CPU が、1 つのプッシャー台に交互にコインを投入して戦う
//
// ・台はフリーモードの 2/3 ほどの大きさ。左の投入機が 1P、右の投入機が CPU
// ・自分のターンに受け皿までコインが落ちると、スクリーンの自分のキャラが相手を攻撃する
// ・1 ターンに投入できるのは 1 枚からキャラごとの上限（6〜8 枚）まで。30 秒たつか、ターン終了ボタンを押すか、上限まで投入すると投入を終え、
//   投入したコインが落ちきってから相手のターンになる
// ・相手の HP を 0 にすれば勝ち。手持ちのコインが尽きたら負け。30 ターンたったら HP の多い方の勝ち（同じなら引き分け）
// ・8 名のトーナメントを 3 回勝ち抜けば優勝
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import {
  playClink,
  playDefeat,
  playDodge,
  playFanfare,
  playHeal,
  playHit,
  playJackpot,
  playKo,
  playMiss,
  playReach,
  playReelStart,
  playReelStop,
  playSkill,
  playThunk,
  playTurn,
  playVictory,
  playWin,
  setAudioPaused,
  setSoundSettings,
  unlockAudio,
} from "./sound";
import { createCoinMaterials } from "./coinTexture";
import { GainTrails, type ScreenPoint } from "./gainTrails";
import { BattleScreen } from "./battleScreen";
import { CHARS, CHAR_IDS, type CharDef, type CharId, getSprite, makePortrait, variantOf } from "./battleChars";

const urlParams = new URLSearchParams(location.search);

// ---------------------------------------------------------------
// 台の寸法（フリーモードの台の 2/3 ほど。コインの大きさは同じ）
// ---------------------------------------------------------------
const TABLE_HALF_W = 4.1; // 台の横幅の半分
const FRONT_Z = 3.4; // 台の手前の端（ここから落ちると受け皿へ）
const PUSHER_TOP = 0.8; // プッシャー上面の高さ
const PUSHER_BOTTOM = -0.3; // プッシャーの下面（台に食い込ませて、すき間を作らない）
const PUSHER_CENTER_Y = (PUSHER_TOP + PUSHER_BOTTOM) / 2;
const PUSHER_HALF_H = (PUSHER_TOP - PUSHER_BOTTOM) / 2;
const PUSHER_HALF_D = 2.8; // プッシャーの奥行きの半分
const PUSHER_FRONT_MIN = -1.9; // プッシャー前面の位置（いちばん奥）
const PUSHER_FRONT_MAX = 0.2; // プッシャー前面の位置（いちばん手前）。手前まで押し出して、縁までのすき間を短くする
const PUSHER_PERIOD = 3.0; // プッシャーが 1 往復する秒数
const WALL_Z = -4.0; // 奥の壁の前面
const WALL_TOP = 5.4; // 奥の壁の上端
const COIN_R = 0.42;
const COIN_H = 0.08;
const MAX_COINS = 500;
const STEP = 1 / 60;
const MAX_STEPS_PER_FRAME = 3;

// サイド落ち（下の段の左右の手前寄りにある落とし口。ここから落ちたコインはだれの得にもならない）
const SIDE_GAP_W = 0.9;
const SIDE_GAP_Z0 = 1.0;
const SIDE_GAP_Z1 = 2.6;
// ボーナス物（メダル）を最初に置く位置（最初のコインはここをよけて置く）
const BONUS_STARTS = [
  { x: -1.6, z: 1.9 },
  { x: 1.6, z: 1.9 },
  { x: 0, z: 1.2 },
];

// スクリーン（スロットの代わりにキャラクターを映す）
const SCREEN_W = 5.6;
const SCREEN_H = 2.8;
const SCREEN_Y = 3.15;
const HOOD_BOTTOM = 4.85; // 払い出し口（ひさし）の下面の高さ
const HOOD_DEPTH = 0.5;
const PAYOUT_HALF_W = SCREEN_W / 2 - 0.4;

// ---------------------------------------------------------------
// バトルのルール（数字は遊びながら調整する）
// ---------------------------------------------------------------
const START_HAND = 40; // 最初の手持ち
const MAX_TURNS = 30; // このターン数を終えたら、HP で勝ち負けを決める
const TURN_TIME = 30; // 1 ターンの持ち時間（秒）
// 投入を終えてから相手のターンになるまでの待ち方：投入したコインがすべて止まり、
// 受け皿へ何も落ちない時間がこの秒数（プッシャーの 1.5 往復分）続いたら、落ちきったとみなす
// （自分が投入したコインが、相手のターンに落ちて相手の攻撃になってしまわないようにする）
const QUIET_TIME = PUSHER_PERIOD * 1.5;
const SETTLE_MAX = 15; // 待つ時間の上限（コインが揺れ続けて止まらないときのため）
const QUIET_TIME_EMPTY = PUSHER_PERIOD * 4; // 手持ちが 0 枚のときに、何も落ちないまま待つ時間（プッシャー 4 往復分）
const SETTLE_MAX_EMPTY = 30; // 手持ちが 0 枚のときの、待つ時間の上限
const SETTLE_SPEED = 0.35; // これより遅ければ、コインが止まったとみなす速さ
const BASE_DAMAGE = 3; // コイン 1 枚が受け皿に落ちたときのダメージのもと
const RETURN_RATE = 0.3; // 受け皿に落ちたコインのうち、手持ちに戻る割合（残りは攻撃に使われる）
const GUARD_PER_SLOT = 0.1; // 投入しなかった枠 1 つあたりの、相手の次のターンに受けるダメージの減り方
const COMBO_WINDOW = 1.5; // 前のコインが落ちてから、この秒数の間に次が落ちればコンボが続く
const COMBO_BONUS_EVERY = 5; // このコンボごとに、スクリーンからコインのごほうびが降ってくる
const COMBO_BONUS_COINS = 2; // コンボのごほうびのコインの枚数
const SPILL_COMBO = 5; // このコンボ以上の攻撃が当たると、殴られたキャラからコインが 1 枚はじけ飛び、台へ降る
const SPILL_MAX_PER_TURN = 4; // 1 ターンに飛び散るコインの上限（降ったコインでさらに落ちて、止まらなくなるのを防ぐ）
const BOMB_SPILL = 2; // ボムメダルが当たったときに飛び散るコインの枚数
const RUSH_COMBO = 10; // このコンボに達すると「コインラッシュ」が起きる（1 ターンに 1 回まで）
const RUSH_COINS = 10; // コインラッシュでスクリーンから降るコインの枚数
const RUSH_TIME = 6; // コインラッシュ・ラッシュメダルで、プッシャーが速くなる秒数
const RUSH_SPEED = 1.6; // そのときのプッシャーの速さ（ふだんの何倍か）
const GOLD_TURNS = [10, 20]; // ゴールドラッシュターン（両者とも、ターンの始めにコインが降ってくる）
const GOLD_TURN_COINS = 8; // ゴールドラッシュターンに降ってくる枚数
const BIG_HIT_FROM = 8; // 1 ターンにこの枚数が落ちたら「○ HIT!」の演出をする
const BIG_HIT_EVERY = 4; // そのあとは、この枚数ごとに演出する
const SP_PER_COIN = 0.5; // 受け皿にコインが 1 枚落ちるごとにたまる SP（ウサギは 1.4 倍）
const SP_MAX = 20; // SP の上限
const START_SP = 2; // 最初の SP

/**
 * 投入した枚数によるダメージの倍率（1 枚で 1.1 倍、6 枚で 2.0 倍）。
 * 7 枚目からは（上限の多いキャラやスキルのとき）、1 枚ごとに 0.1 倍ずつ増える
 */
function dropMultiplier(n: number): number {
  const table = [1.0, 1.1, 1.2, 1.35, 1.5, 1.7, 2.0];
  if (n <= 6) return table[Math.max(0, n)];
  return 2.0 + (n - 6) * 0.1;
}

/**
 * コンボ（続けて受け皿へ落ちた枚数）によるダメージの倍率。2 枚目から 1 枚ごとに 0.05 倍ずつ増え、1.5 倍で止まる
 * （台が崩れて一度に大量に落ちたときに、1 ターンで勝負がつかないよう上限を設ける）
 */
function comboMultiplier(combo: number): number {
  return Math.min(1.5, 1 + 0.05 * Math.max(0, combo - 1));
}

await RAPIER.init();

// フリーモード用の枚数表示は使わないので外す
document.getElementById("hud")?.remove();
document.body.classList.add("battleMode");

// ---------------------------------------------------------------
// 描画の準備
// ---------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x141a2c);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
const CAM_POS = new THREE.Vector3(0, 11.2, 15.6);
const CAM_TARGET = new THREE.Vector3(0, 1.0, -0.4);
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
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -7;
sun.shadow.camera.right = 7;
sun.shadow.camera.top = 7;
sun.shadow.camera.bottom = -6;
sun.shadow.bias = -0.0005;
scene.add(sun);

// ---------------------------------------------------------------
// 物理世界と台
// ---------------------------------------------------------------
const world = new RAPIER.World({ x: 0, y: -30, z: 0 });
world.timestep = STEP;
world.integrationParameters.numSolverIterations = 2;
const eventQueue = new RAPIER.EventQueue(true);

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

const tableMat = new THREE.MeshStandardMaterial({ color: 0x8a98b0, metalness: 0.6, roughness: 0.35 });
const frameMat = new THREE.MeshStandardMaterial({ color: 0x1f3a6a, metalness: 0.3, roughness: 0.5 });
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
{
  const T = 0.5; // 床の厚さの半分
  // 奥の部分（左右いっぱい。落とし口より奥）
  addStaticBox([TABLE_HALF_W, T, (SIDE_GAP_Z0 - TABLE_BACK_Z) / 2], [0, -T, (SIDE_GAP_Z0 + TABLE_BACK_Z) / 2], tableMat);
  // 真ん中（左右の落とし口の間）
  const midHalfW = TABLE_HALF_W - SIDE_GAP_W;
  addStaticBox([midHalfW, T, (FRONT_Z - SIDE_GAP_Z0) / 2], [0, -T, (FRONT_Z + SIDE_GAP_Z0) / 2], tableMat);
  // 左右の落とし口より手前の部分
  for (const s of [-1, 1]) {
    addStaticBox(
      [SIDE_GAP_W / 2, T, (FRONT_Z - SIDE_GAP_Z1) / 2],
      [s * (TABLE_HALF_W - SIDE_GAP_W / 2), -T, (FRONT_Z + SIDE_GAP_Z1) / 2],
      tableMat,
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
const backWallCollider = addStaticBox(
  [TABLE_HALF_W, wallHalfH, 0.2],
  [0, wallBottom + wallHalfH, WALL_Z - 0.2],
  frameMat,
  0.1,
  0.55,
);

// ---------------------------------------------------------------
// スクリーン（キャラクターを映す）と払い出し口
// ---------------------------------------------------------------
let screen: BattleScreen; // キャラを選んでから作る
const screenMat = new THREE.MeshBasicMaterial({ color: 0x101018, toneMapped: false });
{
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN_W, SCREEN_H), screenMat);
  mesh.position.set(0, SCREEN_Y, WALL_Z + 0.01);
  scene.add(mesh);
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
function pusherFrontZ(phase: number): number {
  const mid = (PUSHER_FRONT_MIN + PUSHER_FRONT_MAX) / 2;
  const amp = (PUSHER_FRONT_MAX - PUSHER_FRONT_MIN) / 2;
  return mid - amp * Math.cos(2 * Math.PI * phase);
}
let pusherPhase = 0;
const pusherBody = world.createRigidBody(
  RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, PUSHER_CENTER_Y, pusherFrontZ(0) - PUSHER_HALF_D),
);
world.createCollider(
  RAPIER.ColliderDesc.cuboid(TABLE_HALF_W - 0.02, PUSHER_HALF_H, PUSHER_HALF_D).setFriction(0.5).setRestitution(0.05),
  pusherBody,
);
const pusherMesh = new THREE.Mesh(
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
const coinMesh = new THREE.InstancedMesh(coinGeo, createCoinMaterials(), MAX_COINS);
coinMesh.castShadow = true;
coinMesh.receiveShadow = true;
coinMesh.count = 0;
coinMesh.frustumCulled = false;
scene.add(coinMesh);
const coins: RAPIER.RigidBody[] = [];
const COIN_ANGULAR_DAMPING = 2.0;
const CCD_SPEED = 2.5;
const CCD_CHECK_INTERVAL = 4;

function spawnCoin(
  pos: { x: number; y: number; z: number },
  rot: THREE.Quaternion,
  linvel = { x: 0, y: 0, z: 0 },
  angvel = { x: 0, y: 0, z: 0 },
  angularDamping = COIN_ANGULAR_DAMPING,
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
      .setFriction(0.55)
      .setRestitution(0.03)
      .setDensity(1)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    body,
  );
  coins.push(body);
  return body;
}

// 最初に台に置くコイン（毎回ちがう形になるよう、ランダムな位置・向き・重なりで置く）
const START_COINS_LOWER = 150;
const START_COINS_UPPER = 50;
// 並べたあとに、プッシャーを動かして台をならす時間（ステップ数。約 3 往復分）。
// 縁からあふれる分はこの間に落とし（だれの得にもしない）、縁ぎりぎりまでコインが詰まった状態で始める
const WARMUP_STEPS = Math.round((PUSHER_PERIOD * 3) / STEP);
/** 最初のコインを台に並べる（トーナメントで次の試合に進むときにも、並べ直すのに使う） */
function placeStartCoins(): void {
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
type BonusId = "heal" | "bomb" | "bag" | "shower" | "sp" | "rush" | "spdUp" | "spdDown";
interface BonusKind {
  id: BonusId;
  name: string;
  icon: string; // メダルの表に描く文字
  color: string;
  amount: number; // 効果の量（コアラは 1.5 倍）
  weight: number; // 出やすさ
}
const BONUS_KINDS: BonusKind[] = [
  { id: "heal", name: "回復メダル", icon: "♥", color: "#e83050", amount: 75, weight: 25 },
  { id: "bomb", name: "ボムメダル", icon: "✸", color: "#404048", amount: 75, weight: 25 },
  { id: "bag", name: "コイン袋", icon: "＋5", color: "#d0a020", amount: 5, weight: 20 },
  { id: "shower", name: "コインシャワー", icon: "×8", color: "#2a70e0", amount: 8, weight: 15 },
  { id: "sp", name: "SP メダル", icon: "SP", color: "#9040d0", amount: 4, weight: 15 },
  { id: "rush", name: "ラッシュメダル", icon: "R", color: "#e07010", amount: 8, weight: 15 },
  // 素早さ：amount は順番のゲージの百分率（50 ならゲージの半分）
  { id: "spdUp", name: "素早さアップ", icon: "速↑", color: "#20b070", amount: 50, weight: 14 },
  { id: "spdDown", name: "素早さダウン", icon: "速↓", color: "#5060a0", amount: 50, weight: 14 },
];
const BONUS_R = 0.5;
const BONUS_HALF_H = 0.12;
const BONUS_RESPAWN = 3; // 落ちてから、払い出し口から代わりが出てくるまでの秒数

/** メダルの見た目（縁は金色、表と裏に効果の印） */
const bonusMats = new Map<BonusId, THREE.Material[]>();
function bonusMaterials(kind: BonusKind): THREE.Material[] {
  let mats = bonusMats.get(kind.id);
  if (mats) return mats;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const g = canvas.getContext("2d")!;
  g.fillStyle = kind.color;
  g.beginPath();
  g.arc(64, 64, 64, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = "#ffe080";
  g.lineWidth = 10;
  g.beginPath();
  g.arc(64, 64, 56, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = "#ffffff";
  g.font = `900 ${kind.icon.length > 1 ? 50 : 70}px Arial Black, Arial, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(kind.icon, 64, 68);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.MeshStandardMaterial({ map: tex, metalness: 0.3, roughness: 0.4 });
  const edge = new THREE.MeshStandardMaterial({ color: 0xffd060, metalness: 0.9, roughness: 0.25 });
  mats = [edge, face, face];
  bonusMats.set(kind.id, mats);
  return mats;
}
const bonusGeo = new THREE.CylinderGeometry(BONUS_R, BONUS_R, BONUS_HALF_H * 2, 36);

function pickBonusKind(): BonusKind {
  const total = BONUS_KINDS.reduce((s, k) => s + k.weight, 0);
  let r = Math.random() * total;
  for (const k of BONUS_KINDS) {
    r -= k.weight;
    if (r < 0) return k;
  }
  return BONUS_KINDS[0];
}

class BonusItem {
  body: RAPIER.RigidBody | null = null;
  respawn = -1;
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

const bonusItems = BONUS_STARTS.map((p) => new BonusItem(pickBonusKind(), { x: p.x, y: BONUS_HALF_H + 0.02, z: p.z }));

function stepBonusItems(): void {
  for (const item of bonusItems) {
    if (item.body) {
      const p = item.body.translation();
      const overEdge = p.z > FRONT_Z + 0.05 && p.y < -0.25;
      if (p.y < -1.8 || overEdge) {
        if ((overEdge || p.z > FRONT_Z - 0.5) && !warmingUp) onBonusWon(item.kind, p);
        world.removeRigidBody(item.body);
        item.body = null;
        item.mesh.visible = false;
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
// 投入機（左が 1P、右が CPU）。フリーモードの投入機を、台の大きさに合わせて小さくしたもの。
// 壁ぎわの根元を軸に、12 度（ほぼ真横）から 72 度（奥向き）まで向きを変えられる
// ---------------------------------------------------------------
const LAUNCHER_PIVOT_Z = -1.6;
const MIN_AIM = THREE.MathUtils.degToRad(12);
const MAX_AIM = THREE.MathUtils.degToRad(72);
const AIM_KEY_SPEED = THREE.MathUtils.degToRad(60);
const AIM_NUDGE = THREE.MathUtils.degToRad(3);
const AIM_TURN_SPEED = THREE.MathUtils.degToRad(120);
const CHUTE_RUN = 1.6;
const CHUTE_TOP_Y = 3.1;
const CHUTE_END_Y = 2.5;
const CHANNEL_HW = COIN_H / 2 + 0.07;
const RAIL_HALF_H = 0.55;
const MAX_PENDING = 3;
const EXIT_MAX_SPEED = 8;
const CHUTE_BOOST = 20;
const CHUTE_START_SPEED = 4.5;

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
const Y_AXIS = new THREE.Vector3(0, 1, 0);

class Launcher {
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
    fighters[this.side].hand--;
    const speed = CHUTE_START_SPEED + Math.random() * 0.3;
    const dir = chuteDirL.clone().applyQuaternion(q);
    const normal = chuteNormL.clone().applyQuaternion(q);
    const spin = new THREE.Vector3().crossVectors(normal, dir).multiplyScalar(speed / COIN_R);
    const lean = (Math.random() < 0.5 ? -1 : 1) * (0.06 + Math.random() * 0.06);
    const rot = new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(1, 0, 0), lean)
      .multiply(standingL)
      .premultiply(q);
    const body = spawnCoin(pos, rot, { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed }, spin, 0.4);
    if (body) {
      this.rolling.push(body);
      turnCoins.push(body);
    }
  }
}

// ---------------------------------------------------------------
// 対戦の状態
// ---------------------------------------------------------------
interface Fighter {
  side: 0 | 1;
  char: CharDef;
  hp: number;
  hand: number;
  sp: number;
  returnAcc: number; // 手持ちに戻るコインの端数（0.5 枚ずつたまり、1 枚になったら戻す）
  guard: number; // 相手の次のターンに受けるダメージの減る割合（0〜0.5）
  sideLost: number; // サイドに落としたコインの枚数（相手の次のターンの始めに、スクリーンから相手の台へ降る）
  atb: number; // 順番のゲージ（素早さの速さで 0 から 1 へ進み、1 に届いた方の番になる）
  boost: number; // 自分の番の間に得たゲージの前進（番を終えて左端から始めるときに、一気に進む）
}

/** 攻撃力の増減。手番の番号 from〜to の間だけ効く（いまは使うスキルがないが、仕組みは残しておく） */
interface Mod {
  side: 0 | 1;
  mul: number;
  from: number;
  to: number;
}

let fighters: [Fighter, Fighter];
let launchers: [Launcher, Launcher];
const mods: Mod[] = [];

// 進行の段階
//   select：キャラ選択 / bracket：トーナメント表 / intro：試合開始の演出 / order：順番のゲージが進む
//   banner：ターンの切り替わりの表示
//   turn：コインを投入できる / settle：投入を終えて、コインが落ちきるのを待つ / over：勝負がついた
type Phase = "select" | "bracket" | "intro" | "order" | "banner" | "turn" | "settle" | "result" | "over";
let phase: Phase = "select";
let half = 0; // いまが何番目の手番か（0 から。2 手番で 1 ターンと数える）
let nextOwner: 0 | 1 = 0; // 次の手番のキャラ（順番のゲージで決める）
let prevOwner: -1 | 0 | 1 = -1; // 前の手番のキャラ（続けて番が回ってきたかを調べる）
let owner: -1 | 0 | 1 = -1; // 受け皿に落ちたコインで攻撃するキャラ（ターンの切り替わりの表示中は、前のターンのキャラのまま）
let phaseTime = 0; // いまの段階に入ってからの秒数
let turnLeft = TURN_TIME; // ターンの残り秒数
let drops = 0; // このターンに投入した枚数
let maxDrops = 6; // このターンに投入できる上限（キャラの上限。スキルで増える）
/** 調整用の集計（入れた枚数・受け皿に落ちた枚数・最大コンボ） */
const stats = { put: [0, 0], won: [0, 0], maxCombo: [0, 0], side: [0, 0], skill: [0, 0] };
let combo = 0; // いまのコンボ数（前のコインから COMBO_WINDOW 秒以内に落ち続けた枚数）
let comboTimer = 0; // コンボが途切れるまでの残り秒数
let skillUsed = false; // このターンにスキルを使ったか
let pendingHits = 0; // 光が飛んでいる途中の攻撃の数
let quietTime = 0; // 投入したコインが止まり、受け皿へ何も落ちていない時間
let turnCoins: RAPIER.RigidBody[] = []; // このターンに投入したコイン（落ちきるのを待つのに使う）
let payoutLeft = 0; // 払い出し口から落とすコインの残り
let payoutTimer = 0;
const spillQueue: number[] = []; // 殴られたキャラから飛び散るコイン（スクリーンの下から降らせる x の位置）
let rushDrop = 0; // ラッシュメダルで、上の段（プッシャーの上）に降らせるコインの残り
let rushDropTimer = 0;
let rushLeft = 0; // プッシャーが速く動く残り秒数
let turnWon = 0; // このターンに受け皿へ落ちた枚数（「○ HIT!」の演出に使う）
let turnDamage = 0; // このターンに相手へ与えたダメージの合計（ターンの終わりに表示する）
let turnMaxCombo = 0; // このターンの最大コンボ
let rushDone = false; // このターンにコインラッシュが起きたか
let spillCount = 0; // このターンに飛び散ったコインの枚数
const wonCoins = new Set<RAPIER.RigidBody>(); // 手前の縁から落ちて、獲得として数え終わったコイン（画面の外へ落ちきるまで残す）
let paused = false;
let warmingUp = true;

function turnNumber(): number {
  return Math.floor(half / 2) + 1;
}

function other(side: 0 | 1): 0 | 1 {
  return side === 0 ? 1 : 0;
}

/** いまの手番で効いている攻撃力の倍率 */
function atkMul(side: 0 | 1, at = half): number {
  let m = 1;
  for (const x of mods) if (x.side === side && x.from <= at && at <= x.to) m *= x.mul;
  return m;
}

/** 受け皿にコインが落ちたときのダメージと、回避されたか */
function rollDamage(att: 0 | 1, comboNow: number): { dmg: number; miss: boolean } {
  const A = fighters[att];
  const D = fighters[other(att)];
  const atk = A.char.atk * atkMul(att);
  const miss = Math.random() < D.char.eva;
  const guard = 1 - D.guard;
  const dmg = Math.max(1, Math.round((BASE_DAMAGE * atk * dropMultiplier(drops) * comboMultiplier(comboNow) * guard) / D.char.def));
  return { dmg, miss };
}

function addSp(side: 0 | 1, n: number): void {
  const f = fighters[side];
  f.sp = Math.min(SP_MAX, f.sp + n);
}

function heal(side: 0 | 1, n: number): void {
  const f = fighters[side];
  const before = f.hp;
  f.hp = Math.min(f.char.maxHp, f.hp + n);
  screen.setHp(side, f.hp);
  screen.popText(side, `HP +${f.hp - before}`, "#80ff90");
  playHeal();
}

/** ダメージを与える（HP が 0 になったら、KO の演出をしてから勝負がつく） */
function applyDamage(side: 0 | 1, n: number): void {
  if (phase === "over") return;
  const f = fighters[side];
  if (side !== owner) turnDamage += Math.min(n, f.hp);
  f.hp = Math.max(0, f.hp - n);
  screen.setHp(side, f.hp);
  if (f.hp <= 0) {
    // JP 抽選のように、カメラをスクリーンへ寄せ、キャラの動きをスローモーションで見せる
    screen.ko(side);
    koHold = KO_CAM_TIME;
    playKo();
    endGame(other(side), `決まり手：K.O.（${f.char.name}の HP が 0）`, KO_CAM_TIME + KO_AFTERGLOW);
  }
}

// ---------------------------------------------------------------
// コインやボーナス物が受け皿に落ちたとき
// ---------------------------------------------------------------
const gainTrails = new GainTrails();
const MAX_TRAILS = 40;
const fallQueue: { x: number; y: number; z: number }[] = []; // 物理の計算中に受け皿へ落ちたコイン（描画のときに光を出す）

/** 3D の位置を、画面上の位置（CSS ピクセル）に変換する */
function toScreen(x: number, y: number, z: number): ScreenPoint {
  const v = new THREE.Vector3(x, y, z).project(camera);
  return { x: ((v.x + 1) / 2) * window.innerWidth, y: ((1 - v.y) / 2) * window.innerHeight };
}

/** スクリーンに映ったキャラの位置（画面上） */
function charScreenPos(side: 0 | 1): ScreenPoint {
  const { u, v } = screen.charUV(side);
  return toScreen((u - 0.5) * SCREEN_W, SCREEN_Y + (0.5 - v) * SCREEN_H, WALL_Z + 0.02);
}

/** 受け皿にコインが落ちた（物理の 1 ステップの中で呼ぶ）。手持ちと SP が増え、攻撃の光を出す */
function onCoinWon(p: { x: number; y: number; z: number }): void {
  if (owner === -1 || phase === "over" || phase === "intro") return;
  // 落ちたコインは攻撃に使われ、手持ちには一部（RETURN_RATE の割合）だけ戻る
  const f = fighters[owner];
  stats.won[owner]++;
  f.returnAcc += RETURN_RATE;
  if (f.returnAcc >= 1) {
    f.returnAcc -= 1;
    f.hand++;
  }
  // スキルを使ったターンは、コインが落ちても SP はたまらない（毎ターン続けてスキルを使えないようにする）
  if (!skillUsed) addSp(owner, SP_PER_COIN * f.char.spRate);
  turnWon++;
  if (turnWon >= BIG_HIT_FROM && (turnWon - BIG_HIT_FROM) % BIG_HIT_EVERY === 0) showBigHit(turnWon);
  quietTime = 0; // まだ落ちてくるので、待ち続ける
  playWin();
  fallQueue.push(p);
}

/**
 * サイドの落とし口に落ちたコイン：攻撃にも手持ちにもならない。
 * さらに、落とした枚数だけ、相手の次のターンの始めにスクリーンから相手の台へ降ってくる（相手の得になる）
 */
let sideNoticeAt = -1;
function onSideLost(p: { x: number; z: number }): void {
  if (owner === -1 || phase === "over" || phase === "intro") return;
  stats.side[owner]++;
  fighters[owner].sideLost++;
  // 続けて落ちたときに文字が重ならないよう、少し間をあける
  if (performance.now() - sideNoticeAt < 400) return;
  sideNoticeAt = performance.now();
  // 落ちた穴の上に「サイド落ち」と出す
  const hx = Math.sign(p.x) * (TABLE_HALF_W - SIDE_GAP_W / 2);
  showSideNotice(toScreen(hx, 0.15, p.z));
  playMiss();
}

/** 台の上の、サイドの穴の上に浮かべる文字 */
function showSideNotice(at: ScreenPoint): void {
  const el = document.createElement("div");
  el.className = "sideNotice gameUi";
  el.innerHTML = `サイド落ち<small>相手に +1</small>`;
  el.style.left = `${at.x}px`;
  el.style.top = `${at.y}px`;
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), 1300);
}

/** 殴られたキャラから、コインを n 枚はじき飛ばす（スクリーンのそのキャラの下から台へ降る） */
function spillFrom(side: 0 | 1, n: number): void {
  if (phase === "over") return;
  n = Math.min(n, SPILL_MAX_PER_TURN - spillCount);
  if (n <= 0) return;
  spillCount += n;
  const { u } = screen.charUV(side);
  const x = THREE.MathUtils.clamp((u - 0.5) * SCREEN_W, -PAYOUT_HALF_W, PAYOUT_HALF_W);
  for (let i = 0; i < n; i++) spillQueue.push(x);
  // 殴られた側の手持ちから、コインがこぼれ落ちる（手持ちが減り、こぼれたコインは相手の台へ落ちる）
  const f = fighters[side];
  f.hand = Math.max(0, f.hand - n);
  screen.spill(side, n);
}

/** 落ちたコインから光を飛ばし、スクリーンのキャラに届いたら攻撃させる（毎フレーム） */
function launchFallTrails(): void {
  for (const p of fallQueue) {
    if (owner === -1) break;
    const att = owner;
    // 前のコインから COMBO_WINDOW 秒以内ならコンボが続き、途切れていれば 1 から数え直す
    combo = comboTimer > 0 ? combo + 1 : 1;
    comboTimer = COMBO_WINDOW;
    const c = combo;
    stats.maxCombo[att] = Math.max(stats.maxCombo[att], c);
    turnMaxCombo = Math.max(turnMaxCombo, c);
    if (c === RUSH_COMBO && !rushDone) {
      rushDone = true;
      // 10 コンボごと：コインラッシュ。スクリーンからコインがどっと降り、しばらくプッシャーが速くなる
      payoutLeft += RUSH_COINS;
      rushLeft = Math.max(rushLeft, RUSH_TIME);
      screen.showCutIn(att, "コインラッシュ！", `${c} COMBO　🪙×${RUSH_COINS}`);
      screen.flash(att);
      playJackpot();
    } else if (c % COMBO_BONUS_EVERY === 0 && c < RUSH_COMBO) {
      // コンボの節目：スクリーンからコインのごほうびが降ってくる（このターンの投入分として待つ）
      payoutLeft += COMBO_BONUS_COINS;
      screen.popText(att, `🪙×${COMBO_BONUS_COINS}`, "#ffe060");
      screen.flash(att);
      playReach();
    }
    const { dmg, miss } = rollDamage(att, c);
    popPanel(att, "gain");
    const hit = () => {
      pendingHits--;
      screen.attack(att, String(dmg), miss, c, () => {
        if (miss) playDodge();
        else {
          playHit(c);
          applyDamage(other(att), dmg);
          // 大きなコンボの攻撃は、殴られたキャラからコインをはじき飛ばす
          if (c >= SPILL_COMBO) spillFrom(other(att), 1);
        }
      });
    };
    pendingHits++;
    if (gainTrails.count >= MAX_TRAILS) hit();
    else gainTrails.spawn(toScreen(p.x, p.y, p.z), () => charScreenPos(att), att === 0 ? "#ffd040" : "#40c8ff", 0.6, 6, hit);
  }
  fallQueue.length = 0;
}

/** ボーナス物が受け皿に落ちた：そのターンのキャラに特殊効果 */
function onBonusWon(kind: BonusKind, p: { x: number; y: number; z: number }): void {
  if (owner === -1 || phase === "over" || phase === "intro") return;
  const side = owner;
  const f = fighters[side];
  const n = Math.round(kind.amount * f.char.bonusRate);
  quietTime = 0;
  playFanfare();
  switch (kind.id) {
    case "heal":
      heal(side, n);
      showBonusToast(side, kind.name, `HP ＋${n}`);
      break;
    case "bomb": {
      pendingHits++;
      gainTrails.spawn(toScreen(p.x, p.y, p.z), () => charScreenPos(side), "#ff6020", 0.6, 10, () => {
        pendingHits--;
        screen.attack(side, `BOMB ${n}`, false, 0, () => {
          playHit(6);
          applyDamage(other(side), n);
          spillFrom(other(side), BOMB_SPILL);
        });
      });
      showBonusToast(side, kind.name, `相手に ${n} ダメージ`);
      break;
    }
    case "bag":
      f.hand += n;
      screen.popText(side, `コイン +${n}`, "#ffe060");
      popPanel(side, "gain");
      showBonusToast(side, kind.name, `コイン ＋${n}`);
      break;
    case "shower":
      payoutLeft += n;
      screen.popText(side, `台にコイン +${n}`, "#80d0ff");
      showBonusToast(side, kind.name, `台にコイン ＋${n}`);
      break;
    case "rush":
      rushDrop += n;
      rushLeft = Math.max(rushLeft, RUSH_TIME);
      screen.showCutIn(side, "ラッシュ！", `🪙×${n}`);
      showBonusToast(side, kind.name, `上の段にコイン ＋${n}`);
      break;
    case "sp":
      addSp(side, n);
      screen.popText(side, `SP +${n}`, "#d090ff");
      screen.flash(side);
      showBonusToast(side, kind.name, `SP ＋${n}`);
      break;
    case "spdUp":
      addAtb(side, n / 100);
      screen.popText(side, "素早さ↑", "#60f0a0");
      screen.flash(side);
      showBonusToast(side, kind.name, "素早さ↑");
      break;
    case "spdDown":
      addAtb(other(side), -n / 100);
      screen.popText(other(side), "素早さ↓", "#90a0ff");
      showBonusToast(side, kind.name, "相手の素早さ↓");
      break;
  }
}

// ---------------------------------------------------------------
// スキル（1 キャラに 1 つ。自分のターンの投入中に、SP を使って発動する。1 ターンに 1 回まで）
// ---------------------------------------------------------------
const SKILL_RUSH_TIME = 8; // タヌキのスキルで、プッシャーが速く動く秒数

function canUseSkill(side: 0 | 1): boolean {
  if (phase !== "turn" || owner !== side || paused || skillUsed) return false;
  return fighters[side].sp >= fighters[side].char.skill.cost;
}

function useSkill(side: 0 | 1): void {
  if (!canUseSkill(side)) return;
  const f = fighters[side];
  const sk = f.char.skill;
  f.sp -= sk.cost;
  skillUsed = true;
  stats.skill[side]++;
  screen.showCutIn(side, sk.name, "");
  screen.skillPose(side);
  screen.flash(side);
  playSkill();
  switch (sk.effect) {
    case "maxDrops12":
      maxDrops = Math.max(maxDrops, 12);
      break;
    case "maxDrops10":
      maxDrops = Math.max(maxDrops, 10);
      break;
    case "freeCoins4":
      payoutLeft += 4;
      break;
    case "freeCoins3":
      payoutLeft += 3;
      break;
    case "slowFoe":
      addAtb(other(side), -SLOW_FOE);
      screen.popText(other(side), "⚡↓", "#90a0ff");
      break;
    case "hasteSelf":
      addAtb(side, HASTE_SELF);
      screen.popText(side, "⚡↑", "#60f0a0");
      break;
    case "pusherRush":
      rushLeft = Math.max(rushLeft, SKILL_RUSH_TIME);
      break;
    case "upperRain6":
      rushDrop += 6;
      break;
  }
}

// ---------------------------------------------------------------
// ターンの進め方
// ---------------------------------------------------------------
/** コインを 1 枚投入する（そのキャラのターンで、上限に達していないときだけ） */
function requestDrop(side: 0 | 1): void {
  if (phase !== "turn" || owner !== side || paused) return;
  const l = launchers[side];
  if (drops >= maxDrops || fighters[side].hand - l.pending <= 0 || l.pending >= MAX_PENDING) return;
  stats.put[side]++;
  drops++;
  l.pending++;
  // 上限まで投入したら、コインが落ちきるのを待つ段階へ
  if (drops >= maxDrops) finishInput();
}

/**
 * 投入を終えて、コインが落ちきるのを待つ段階へ
 * @param why 終えた理由（full：上限まで投入した／end：ターン終了の操作／time：時間切れ／empty：手持ちが尽きた）
 */
function finishInput(why: EndReason = "full"): void {
  if (phase !== "turn") return;
  // 投入しなかった枠（キャラの上限に足りない分）が、相手の次のターンのガードになる
  const side = owner as 0 | 1;
  const guard = guardFor(side, drops);
  fighters[side].guard = guard;
  // 上限まで使わずに終えたときは、なぜ終わったのかを画面の真ん中に出す
  if (why !== "full" && drops < maxDrops) showEndNotice(side, why, guard);
  if (guard > 0) {
    screen.popText(side, `🛡${Math.round(guard * 100)}%`, "#90e0ff");
    playHeal();
  }
  phase = "settle";
  phaseTime = 0;
  quietTime = 0;
}

/** 投入した枚数から決まるガードの割合（キャラの上限に足りない枠 1 つにつき 10%） */
function guardFor(side: 0 | 1, n: number): number {
  return Math.max(0, fighters[side].char.maxDrops - n) * GUARD_PER_SLOT;
}

/**
 * 投了できるか：1P の番で、手持ちのコインが 0 枚のときだけ（何もできずに待つしかないため）。
 * 押し間違えないよう、手持ちがあるときはボタン自体を出さない
 */
function canResign(): boolean {
  return owner === 0 && (phase === "turn" || phase === "settle") && !paused && fighters[0].hand - launchers[0].pending <= 0;
}

function resign(): void {
  if (!canResign()) return;
  endGame(1, `決まり手：投了（${fighters[0].char.name}の手持ちが 0 枚で、投了）`, 1);
}

/** ターン終了ボタン（1 枚以上投入した後だけ押せる） */
function canEndTurn(): boolean {
  return phase === "turn" && owner === 0 && drops >= 1 && !paused;
}

// ---------------------------------------------------------------
// 順番（素早さ）：両者のゲージが素早さの速さで進み、先に右端（1）に届いた方の番になる。
// 番を終えると、そのキャラのゲージは左端へ戻る。素早いキャラは、続けて番が回ってくることもある
// ---------------------------------------------------------------
const SLOW_FOE = 0.6; // イヌのスキルで、相手のゲージが戻る量
const HASTE_SELF = 0.8; // ネコのスキルで、自分のゲージが進む量（番を終えても 0.8 から始まるので、続けて番が回ってきやすい）
const ATB_MIN = -0.8; // ゲージが戻りすぎないようにする下限

const ORDER_WAIT = 0.25; // 順番のゲージが進み始めるまでの秒数
const ORDER_BOOST_WAIT = 0.35; // 素早さアップで一気に進んだあと、続きを進めるまでの秒数
const ORDER_RATE = 0.9; // ゲージを進める速さ（素早さ 1 のキャラが、1 秒でゲージの 0.9 だけ進む）

/** 順番のゲージを進める段階に入る（どちらかが右端に届いたら、その側の番になる） */
function startOrder(): void {
  phase = "order";
  phaseTime = 0;
  orderBoosted = false;
}
let orderBoosted = false; // この段階で、貯めておいたゲージの前進を済ませたか

/**
 * 両者のゲージを t（素早さ 1 で進む量）だけ進める。途中でどちらかが右端（1）に届いたら、
 * そこで止めて、その側を返す（届かなければ -1）
 */
function stepOrder(t: number): -1 | 0 | 1 {
  const [a, b] = fighters;
  const need = Math.max(0, Math.min((1 - a.atb) / a.char.spd, (1 - b.atb) / b.char.spd));
  if (need > t) {
    a.atb += t * a.char.spd;
    b.atb += t * b.char.spd;
    return -1;
  }
  return advanceOrder();
}

/** ゲージを、どちらかが右端に届くところまで一気に進めて、次の手番のキャラを決める */
function advanceOrder(): 0 | 1 {
  const [a, b] = fighters;
  // 先に 1 に届くまでの時間だけ、両者のゲージを進める
  const t = Math.max(0, Math.min((1 - a.atb) / a.char.spd, (1 - b.atb) / b.char.spd));
  a.atb += t * a.char.spd;
  b.atb += t * b.char.spd;
  const ra = a.atb >= 1 - 1e-6;
  const rb = b.atb >= 1 - 1e-6;
  if (ra && rb) {
    // 同時に届いたら、ゲージの多い方。それも同じなら、前の番ではなかった方（最初は 1P）
    if (Math.abs(a.atb - b.atb) > 1e-6) return a.atb > b.atb ? 0 : 1;
    return prevOwner === 0 ? 1 : 0;
  }
  return ra ? 0 : 1;
}

/**
 * ゲージを動かす（メダルやスキル）。
 * 進める分は、番を終えて左端から始めるときにまとめて一気に進める（番の途中で右端を越えてもむだにならない）。
 * 戻す分は、すぐに戻す（左端より下には、下限まで貯めておく）
 */
function addAtb(side: 0 | 1, n: number): void {
  const f = fighters[side];
  if (n > 0) f.boost += n;
  else f.atb = Math.max(ATB_MIN, f.atb + n);
}

/** 画面下の順番の線（キャラの顔のアイコンが、左から右へ進む） */
const orderEl = document.createElement("div");
orderEl.id = "bOrder";
orderEl.className = "gameUi";
document.body.appendChild(orderEl);
const orderShown = [0, 0]; // アイコンの表示上の位置（0〜1。ゲージを追いかける）

function buildOrderBar(): void {
  orderEl.innerHTML =
    `<div class="track"><div class="line"></div><div class="goal">TURN</div>` +
    `<div class="icon p0"></div><div class="icon p1"></div></div>`;
  for (const side of [0, 1] as const) {
    const c = fighters[side].char;
    const face = makeFace(c, side === 1);
    orderEl.querySelector(`.icon.p${side}`)!.appendChild(face);
    orderShown[side] = 0;
  }
}

/** ドット絵の頭だけを切り出したアイコン */
function makeFace(c: CharDef, flip: boolean): HTMLCanvasElement {
  const src = getSprite(c.id, "idle", c.variant);
  const canvas = document.createElement("canvas");
  const scale = 2;
  canvas.width = 32 * scale;
  canvas.height = 28 * scale;
  const g = canvas.getContext("2d")!;
  g.imageSmoothingEnabled = false;
  if (flip) {
    g.translate(canvas.width, 0);
    g.scale(-1, 1);
  }
  g.drawImage(src, 0, 0, 32, 28, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** アイコンの位置を更新する（毎フレーム） */
function updateOrderBar(dt: number): void {
  if (!fighters) return;
  for (const side of [0, 1] as const) {
    const target = Math.max(0, Math.min(1, fighters[side].atb));
    // 番を終えて左端へ戻るときは、動かさずにすぐ左端へ置く。進むときはゲージにぴったりついていく
    if (target < orderShown[side]) orderShown[side] = target;
    else orderShown[side] += (target - orderShown[side]) * Math.min(1, dt * 25);
    const el = orderEl.querySelector<HTMLElement>(`.icon.p${side}`);
    if (el) {
      el.style.left = `${orderShown[side] * 100}%`;
      el.classList.toggle("now", (phase === "turn" || phase === "settle") && owner === side);
    }
  }
}

/** 次の手番の表示を出す */
function showTurnBanner(): void {
  phase = "banner";
  phaseTime = 0;
  const side = nextOwner;
  const gold = GOLD_TURNS.includes(turnNumber());
  const again = prevOwner === side ? "（連続！）" : "";
  const who = (side === 0 ? "あなたのターン" : "CPU のターン") + again + (gold ? "　★ゴールドラッシュ★" : "");
  screen.turn = turnNumber();
  screen.message = `TURN ${turnNumber()}　${who}`;
  showBanner(`TURN ${turnNumber()}`, who, side);
  playTurn();
}

/** 手番を始める */
function startTurn(): void {
  owner = nextOwner;
  phase = "turn";
  phaseTime = 0;
  turnLeft = TURN_TIME;
  drops = 0;
  maxDrops = fighters[owner].char.maxDrops;
  combo = 0;
  comboTimer = 0;
  // 前の自分のターンのガードは、相手のターンが終わったので解く
  fighters[owner].guard = 0;
  skillUsed = false;
  turnCoins = [];
  screen.owner = owner;
  screen.message = "";
  hideBanner();
  // 相手が前のターンにサイドへ落とした分が、スクリーンからこちらの台へ降ってくる
  const opp = fighters[other(owner)];
  if (opp.sideLost > 0) {
    const n = opp.sideLost;
    opp.sideLost = 0;
    payoutLeft += n;
    screen.popText(owner, `サイド落ち分 +${n}`, "#ffe060");
    showToast(`${opp.char.name}のサイド落ち ${n} 枚が、スクリーンから降ってくる`);
  }
  turnWon = 0;
  turnDamage = 0;
  turnMaxCombo = 0;
  rushDone = false;
  spillCount = 0;
  // ゴールドラッシュターン：両者とも、ターンの始めにスクリーンからコインが降ってくる
  if (GOLD_TURNS.includes(turnNumber())) {
    payoutLeft += GOLD_TURN_COINS;
    screen.showCutIn(owner, "ゴールドラッシュ！", `🪙×${GOLD_TURN_COINS}`);
    playJackpot();
  }
  if (owner === 1) cpuBegin();
}

/** 手番を終える（コインが落ちきったとき） */
function endTurn(): void {
  if (owner === -1) return;
  // 手持ちが尽きたら負け（相手のターンには増えないため）
  if (fighters[owner].hand <= 0) {
    endGame(other(owner), `決まり手：手持ち 0 枚（${fighters[owner].char.name}のコインが尽きた）`);
    return;
  }
  // 攻撃が当たったターンは、合計ダメージをしばらく見せてから次へ進む
  if (turnDamage > 0) {
    showTurnResult(owner, turnDamage, turnWon, turnMaxCombo);
    phase = "result";
    phaseTime = 0;
    return;
  }
  nextHalf();
}

/** 次の手番へ（30 ターンを終えたら HP で判定する） */
function nextHalf(): void {
  hideTurnResult();
  // 番を終えたキャラのゲージは、左端（0）から始める
  if (owner !== -1) fighters[owner].atb = 0;
  prevOwner = owner;
  half++;
  for (let i = mods.length - 1; i >= 0; i--) if (mods[i].to < half) mods.splice(i, 1);
  if (half >= MAX_TURNS * 2) {
    judgeByHp();
    return;
  }
  startOrder();
}

/** 30 ターンを終えたとき：HP の多い方の勝ち。同じなら引き分け */
function judgeByHp(): void {
  const [a, b] = fighters;
  const reason = `決まり手：判定（${MAX_TURNS} ターン終了。HP ${a.hp} 対 ${b.hp}）`;
  if (a.hp === b.hp) endGame(2, reason);
  else endGame(a.hp > b.hp ? 0 : 1, reason);
}

/** このターンに投入したコインが、すべて止まった（または台から落ちた）か */
function turnCoinsLanded(): boolean {
  // プッシャーの前後の速さ。プッシャーに押されて一緒に動いているコインも「止まった」とみなす
  const amp = (PUSHER_FRONT_MAX - PUSHER_FRONT_MIN) / 2;
  const pusherVz = ((amp * 2 * Math.PI) / PUSHER_PERIOD) * Math.sin(2 * Math.PI * pusherPhase);
  const slow = SETTLE_SPEED * SETTLE_SPEED;
  // 一度止まったコインは、あとで揺れても待たない（リストから外す）
  turnCoins = turnCoins.filter((c) => {
    if (!coins.includes(c) || wonCoins.has(c)) return false;
    const v = c.linvel();
    const side = v.x * v.x + v.y * v.y;
    if (side + v.z * v.z <= slow) return false;
    const dz = v.z - pusherVz;
    return side + dz * dz > slow;
  });
  return turnCoins.length === 0;
}

/** 進行の段階ごとの処理（毎フレーム。一時停止中は呼ばない） */
function updatePhase(dt: number): void {
  phaseTime += dt;
  comboTimer = Math.max(0, comboTimer - dt);
  switch (phase) {
    case "intro":
      if (phaseTime > 2.2) {
        screen.showVs = false; // 戦闘が始まったら、スクリーンの「VS」は消す
        startOrder();
      }
      break;
    case "order": {
      // 番を終えたアイコンが左端へ戻るのを少し待ってから、両者のゲージを素早さに合わせて進める
      if (phaseTime < ORDER_WAIT) break;
      // 素早さアップのメダルやスキルで貯めた分を、左端から一気に進める
      if (!orderBoosted) {
        orderBoosted = true;
        let boosted = false;
        for (const f of fighters) {
          if (f.boost > 0) {
            f.atb += f.boost;
            f.boost = 0;
            boosted = true;
          }
        }
        if (boosted) {
          phaseTime = ORDER_WAIT - ORDER_BOOST_WAIT; // 一気に進んだのが見えるよう、少し待つ
          playReach();
          break;
        }
      }
      const next = stepOrder(dt * ORDER_RATE);
      if (next >= 0) {
        nextOwner = next as 0 | 1;
        playReelStop();
        showTurnBanner();
      }
      break;
    }
    case "banner":
      if (phaseTime > 1.6) startTurn();
      break;
    case "result":
      if (phaseTime > TURN_RESULT_TIME) nextHalf();
      break;
    case "turn": {
      turnLeft -= dt;
      const side = owner as 0 | 1;
      const l = launchers[side];
      if (turnLeft <= 0) {
        // 時間切れ。1 枚も投入していなければ、1 枚だけ自動で投入する
        if (drops === 0 && fighters[side].hand > 0) {
          drops++;
          l.pending++;
        }
        finishInput("time");
      } else if (drops >= 1 && fighters[side].hand - l.pending <= 0) {
        // 手持ちが尽きたら、それ以上は投入できないので終える
        finishInput("empty");
      }
      break;
    }
    case "settle": {
      // 投入したコインがすべて止まり、受け皿へ何も落ちない時間がプッシャーの 1.5 往復分続いたら、
      // 落ちきったとみなして相手のターンへ（それまでに落ちたコインは、すべて自分の攻撃になる）
      const l = launchers[owner as 0 | 1];
      if (l.busy || payoutLeft > 0 || spillQueue.length > 0 || rushDrop > 0 || !turnCoinsLanded()) quietTime = 0;
      else quietTime += dt;
      // 手持ちが 0 枚のときは負けが決まってしまうので、押し出しでコインが落ちて持ち直すのを長めに待つ
      const empty = fighters[owner as 0 | 1].hand <= 0;
      const settled = quietTime >= (empty ? QUIET_TIME_EMPTY : QUIET_TIME) || phaseTime >= (empty ? SETTLE_MAX_EMPTY : SETTLE_MAX);
      if (settled && pendingHits === 0 && !screen.busy && fallQueue.length === 0) endTurn();
      break;
    }
    default:
      break;
  }
}

// ---------------------------------------------------------------
// CPU の動き
// ---------------------------------------------------------------
let cpuTimer = 0;
let cpuSkillDone = false;
let cpuTarget = 0; // このターンに CPU が投入する枚数（スキルを使うかを決めてから決める）

function cpuBegin(): void {
  cpuTimer = 1.0;
  cpuSkillDone = false;
}

/** CPU が今回投入する枚数（手持ちが少ないときは控えめにする） */
function cpuTargetDrops(): number {
  const me = fighters[1];
  const hand = me.hand;
  // スキルで枠を増やしたターンは、全力で投入する
  const base = me.char.maxDrops;
  if (maxDrops > base) return Math.min(maxDrops, hand);
  let n: number;
  if (hand >= 24) n = base;
  else if (hand >= 14) n = base - 2 + Math.floor(Math.random() * 3); // 上限より 2 枚少ない〜上限
  else if (hand >= 6) n = 2 + Math.floor(Math.random() * 3); // 2〜4 枚（ガードを厚くして粘る）
  else n = Math.min(2, hand);
  // HP が少ないときは、少し控えめにしてガードを厚くする
  if (me.hp < me.char.maxHp * 0.3 && n > 3 && Math.random() < 0.5) n--;
  return Math.max(1, Math.min(maxDrops, hand, n));
}

/** CPU のスキルの使い方：投入枚数が増えるスキルは手持ちに余裕があるときだけ、ほかは使えるときにだいたい使う */
function cpuUseSkill(): boolean {
  if (!canUseSkill(1)) return false;
  const e = fighters[1].char.skill.effect;
  if ((e === "maxDrops12" || e === "maxDrops10") && fighters[1].hand < 16) return false;
  if (Math.random() < 0.75) {
    useSkill(1);
    return true;
  }
  return false;
}

function updateCpu(dt: number): void {
  if (phase !== "turn" || owner !== 1) return;
  cpuTimer -= dt;
  if (cpuTimer > 0) return;
  if (!cpuSkillDone) {
    cpuSkillDone = true;
    cpuTimer = cpuUseSkill() ? 1.6 : 0.3;
    cpuTarget = cpuTargetDrops();
    return;
  }
  const l = launchers[1];
  if (drops < cpuTarget && fighters[1].hand - l.pending > 0) {
    requestDrop(1);
    // 次の 1 枚へ向けて、投入機の向きを変える
    l.setAim(THREE.MathUtils.degToRad(18 + Math.random() * 50));
    cpuTimer = 0.55 + Math.random() * 0.45;
  } else if (!l.busy) {
    finishInput(fighters[1].hand - l.pending <= 0 ? "empty" : "end");
  }
}

// ---------------------------------------------------------------
// 操作（1P）
//   マウス・タッチ：台の上を指すと投入機がその方向を向き、押すと 1 枚投入
//   キーボード：↑← / ↓→ で向きを変え、スペース・エンターで投入。E でターン終了、S でスキル
// ---------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -PUSHER_TOP);
const pointer = new THREE.Vector2();
const hitPoint = new THREE.Vector3();

function aimByPointer(ev: PointerEvent): void {
  if (!launchers || koBlend > 0.05) return;
  pointer.set((ev.clientX / window.innerWidth) * 2 - 1, -(ev.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  if (!raycaster.ray.intersectPlane(aimPlane, hitPoint)) return;
  const l = launchers[0];
  const dx = hitPoint.x - l.pivot.x;
  const dz = hitPoint.z - l.pivot.z;
  l.setAim(Math.atan2(-dz, Math.max(dx, 0.01)));
}

function inputEnabled(): boolean {
  return phase !== "select" && phase !== "bracket" && phase !== "over" && !paused;
}

renderer.domElement.addEventListener("pointerdown", (ev) => {
  unlockAudio();
  if (!inputEnabled()) return;
  aimByPointer(ev);
  requestDrop(0);
});
window.addEventListener("pointermove", (ev) => {
  if (inputEnabled()) aimByPointer(ev);
});

const keys = new Set<string>();
const KEY_TURN: Record<string, number> = { ArrowUp: 1, ArrowLeft: 1, ArrowDown: -1, ArrowRight: -1 };
const HANDLED_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "Enter", "NumpadEnter"]);
window.addEventListener("keydown", (ev) => {
  if (phase === "select" || phase === "bracket" || phase === "over") return;
  if (ev.code === "KeyP") {
    if (!ev.repeat) setPaused(!paused);
    return;
  }
  if (ev.code === "KeyM") {
    unlockAudio();
    if (!ev.repeat) toggleSound();
    return;
  }
  if (paused) {
    if (HANDLED_KEYS.has(ev.code)) ev.preventDefault();
    return;
  }
  unlockAudio();
  if (ev.code === "KeyE") {
    if (!ev.repeat && canEndTurn()) finishInput("end");
    return;
  }
  if (ev.code === "KeyS") {
    if (!ev.repeat) useSkill(0);
    return;
  }
  if (!HANDLED_KEYS.has(ev.code)) return;
  ev.preventDefault();
  if (ev.repeat) return;
  keys.add(ev.code);
  const turn = KEY_TURN[ev.code];
  if (turn) launchers[0].setAim(launchers[0].targetAim + turn * AIM_NUDGE);
  if (ev.code === "Space" || ev.code === "Enter" || ev.code === "NumpadEnter") requestDrop(0);
});
window.addEventListener("keyup", (ev) => keys.delete(ev.code));
window.addEventListener("blur", () => keys.clear());
// 画面のボタンにフォーカスを残さない（スペースキーで投入したときに、ボタンまで押されないように）
document.addEventListener("pointerdown", (ev) => {
  if ((ev.target as Element | null)?.closest?.("button")) ev.preventDefault();
});

function applyKeyTurn(dt: number): void {
  const up = keys.has("ArrowUp") || keys.has("ArrowLeft");
  const down = keys.has("ArrowDown") || keys.has("ArrowRight");
  const dir = (up ? 1 : 0) - (down ? 1 : 0);
  if (dir !== 0) launchers[0].setAim(launchers[0].targetAim + dir * AIM_KEY_SPEED * dt);
}

// ---------------------------------------------------------------
// カメラ：HP が 0 になった瞬間は、JP 抽選のようにスクリーンへ寄せる
// ---------------------------------------------------------------
const KO_CAM_TIME = 4.0; // スクリーンへ寄せておく秒数（倒れたキャラと勝ったキャラの姿を見せる）
const KO_AFTERGLOW = 2.0; // カメラが戻り始めてから、勝ち負けの表示を出すまでの秒数（余韻）
let koHold = 0; // スクリーンへ寄せておく残り秒数
let koBlend = 0; // 0 ならふだんの位置、1 ならスクリーンへ寄った位置
const camTarget = new THREE.Vector3();
const koCamPos = new THREE.Vector3();
const koCamTarget = new THREE.Vector3(0, SCREEN_Y, WALL_Z);

function updateCamera(dt: number): void {
  koHold = Math.max(0, koHold - dt);
  const want = koHold > 0 ? 1 : 0;
  // 寄るときは素早く、戻るときはゆっくり
  koBlend += (want - koBlend) * Math.min(1, dt * (want > koBlend ? 5 : 3));
  // スクリーンがちょうど画面いっぱいに入る距離（画面の縦横比で変わる）
  const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const tanX = tanY * camera.aspect;
  const dist = Math.max((SCREEN_H / 2) * 1.25 / tanY, (SCREEN_W / 2) * 1.08 / tanX);
  koCamPos.set(0, SCREEN_Y + 0.2, WALL_Z + dist);
  const k = koBlend * koBlend * (3 - 2 * koBlend);
  camera.position.lerpVectors(CAM_POS, koCamPos, k);
  camTarget.lerpVectors(CAM_TARGET, koCamTarget, k);
  camera.lookAt(camTarget);
}

// ---------------------------------------------------------------
// 画面の表示（DOM）
// ---------------------------------------------------------------
const topEl = document.createElement("div");
topEl.id = "bTop";
topEl.className = "gameUi";
document.body.appendChild(topEl);
// 時計の下の「投了」ボタン（中身は毎回書き換えるので、外側の枠で押されたことを受け取る）
topEl.addEventListener("click", (ev) => {
  if ((ev.target as HTMLElement).closest(".resign")) {
    unlockAudio();
    resign();
  }
});
const bottomEl = document.createElement("div");
bottomEl.id = "bBottom";
bottomEl.className = "gameUi";
document.body.appendChild(bottomEl);
const bannerEl = document.createElement("div");
bannerEl.id = "bBanner";
document.body.appendChild(bannerEl);
const dialogEl = document.createElement("div");
dialogEl.id = "dialog";
document.body.appendChild(dialogEl);
const toastEl = document.createElement("div");
toastEl.id = "toast";
document.body.appendChild(toastEl);
let toastTimer = 0;
/** ボーナス物の効果を、画面の真ん中より少し下に大きく出す（どちらのキャラの効果かを色で分ける） */
const bonusToastEl = document.createElement("div");
bonusToastEl.id = "bonusToast";
document.body.appendChild(bonusToastEl);
function showBonusToast(side: 0 | 1, medal: string, text: string): void {
  // 1 行目に取ったメダル、2 行目に効果
  bonusToastEl.innerHTML = `<div class="medal">${medal}</div><div class="effect">${text}</div>`;
  bonusToastEl.className = "";
  void bonusToastEl.offsetWidth;
  bonusToastEl.className = `on side${side}`;
}

function showToast(text: string): void {
  toastEl.textContent = text;
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("on"), 2200);
}

function showBanner(title: string, sub: string, side: 0 | 1): void {
  bannerEl.innerHTML = `<div class="title">${title}</div><div class="sub">${sub}</div>`;
  bannerEl.className = `on side${side}`;
}
function hideBanner(): void {
  bannerEl.className = "";
}

/** 1 ターンに大量に落ちたときの「○ HIT!」の演出 */
const bigHitEl = document.createElement("div");
bigHitEl.id = "bigHit";
document.body.appendChild(bigHitEl);
const hitFlashEl = document.createElement("div");
hitFlashEl.id = "hitFlash";
document.body.appendChild(hitFlashEl);
function showBigHit(n: number): void {
  if (owner === -1) return;
  bigHitEl.innerHTML = `<b>${n}</b> HIT!`;
  bigHitEl.className = "";
  void bigHitEl.offsetWidth;
  bigHitEl.className = `on side${owner}`;
  // 目線がずれないよう、カメラは動かさず、画面のふちを光らせて強調する
  hitFlashEl.className = "";
  void hitFlashEl.offsetWidth;
  hitFlashEl.className = `on side${owner}`;
  playFanfare();
}

/** 投入を終えた理由 */
type EndReason = "full" | "end" | "time" | "empty";

/** 上限まで使わずに投入を終えたときの「ターン終了」の表示 */
const endNoticeEl = document.createElement("div");
endNoticeEl.id = "endNotice";
document.body.appendChild(endNoticeEl);
function showEndNotice(side: 0 | 1, why: EndReason, guard: number): void {
  // 見出しとガードだけを出す（温存した枚数は、時計の下のコインの印で見える）
  const title = why === "time" ? "時間切れ" : why === "empty" ? "手持ちなし" : "ターン終了";
  const guardText = guard > 0 ? `<div class="guard">🛡 <b>${Math.round(guard * 100)}%</b></div>` : "";
  endNoticeEl.innerHTML = `<div class="title">${title}</div>` + guardText;
  endNoticeEl.className = "";
  void endNoticeEl.offsetWidth;
  endNoticeEl.className = `on side${side}`;
  playTurn();
}

/** ターンの終わりの「合計ダメージ」の表示 */
const TURN_RESULT_TIME = 1.0; // 表示しておく秒数（長いとテンポが悪くなる）
const turnResultEl = document.createElement("div");
turnResultEl.id = "turnResult";
document.body.appendChild(turnResultEl);
function showTurnResult(side: 0 | 1, dmg: number, hits: number, maxCombo: number): void {
  // 数字を主役にし、文字は短い英語の記号だけにする
  const detail = [`${hits} HIT`, maxCombo >= 2 ? `${maxCombo} COMBO` : ""].filter(Boolean).join("　");
  turnResultEl.innerHTML = `<div class="total"><b>${dmg}</b> DMG</div>` + `<div class="detail">${detail}</div>`;
  turnResultEl.className = "";
  void turnResultEl.offsetWidth;
  turnResultEl.className = `on side${side}`;
  playFanfare();
}
function hideTurnResult(): void {
  turnResultEl.className = "";
}

/** 手持ちが増えたときに、キャラの枠の枚数を弾ませる */
function popPanel(side: 0 | 1, cls: "gain"): void {
  const el = topEl.querySelector<HTMLElement>(`.p${side}`);
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

// 残り時間のアナログ時計（30 秒で 1 周。10・20・30 の目盛りに数字を書き、残りの時間を扇形で塗る）
const CLOCK_PX = 192; // 時計の絵の大きさ（表示は CSS で縮める）
const clockCanvas = document.createElement("canvas");
clockCanvas.width = CLOCK_PX;
clockCanvas.height = CLOCK_PX;
clockCanvas.className = "clock";
let clockState = "";

function drawClock(): void {
  const active = phase === "turn";
  const left = active ? Math.max(0, turnLeft) : phase === "settle" ? 0 : TURN_TIME;
  const side = owner === 1 ? 1 : 0;
  const state = `${active}|${phase}|${side}|${left.toFixed(1)}`;
  if (state === clockState) return;
  clockState = state;
  const g = clockCanvas.getContext("2d")!;
  const c = CLOCK_PX / 2;
  const r = c - 8;
  g.clearRect(0, 0, CLOCK_PX, CLOCK_PX);
  // 文字盤
  g.fillStyle = "#f8f4ec";
  g.strokeStyle = side === 0 ? "#ffd75a" : "#7fdcff";
  g.lineWidth = 10;
  g.beginPath();
  g.arc(c, c, r, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  // 秒数 n の位置の角度。キッチンタイマーのように、針は 30（真上）→ 20 → 10 と時計回りに進む
  const angleOf = (n: number) => -Math.PI / 2 + (1 - n / TURN_TIME) * Math.PI * 2;
  // 残りの時間を扇形で塗る（針の位置から真上まで、時計回りに）
  const hurry = active && left <= 5;
  if (left > 0) {
    g.fillStyle = hurry ? "rgba(255, 60, 60, 0.75)" : side === 0 ? "rgba(255, 190, 40, 0.65)" : "rgba(60, 170, 255, 0.6)";
    g.beginPath();
    g.moveTo(c, c);
    g.arc(c, c, r - 6, angleOf(left), Math.PI * 1.5);
    g.closePath();
    g.fill();
  }
  // 目盛り（1 秒ごとに小さく、5 秒ごとに大きく）
  g.strokeStyle = "#302030";
  for (let i = 0; i < 30; i++) {
    const a = (i / 30) * Math.PI * 2 - Math.PI / 2;
    const big = i % 5 === 0;
    g.lineWidth = big ? 5 : 2;
    g.beginPath();
    g.moveTo(c + Math.cos(a) * (r - (big ? 22 : 12)), c + Math.sin(a) * (r - (big ? 22 : 12)));
    g.lineTo(c + Math.cos(a) * (r - 4), c + Math.sin(a) * (r - 4));
    g.stroke();
  }
  // 10・20・30 の数字（30 は真上）
  g.fillStyle = "#302030";
  g.font = "bold 30px sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const n of [10, 20, 30]) {
    const a = angleOf(n);
    g.fillText(String(n), c + Math.cos(a) * (r - 44), c + Math.sin(a) * (r - 44));
  }
  // 針（残りの秒数を指す）
  const a = angleOf(left);
  g.strokeStyle = hurry ? "#d01020" : "#202030";
  g.lineWidth = 7;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(c, c);
  g.lineTo(c + Math.cos(a) * (r - 26), c + Math.sin(a) * (r - 26));
  g.stroke();
  g.fillStyle = "#202030";
  g.beginPath();
  g.arc(c, c, 9, 0, Math.PI * 2);
  g.fill();
  // 投入を終えて待っている間は「待機」と出す
  if (!active) {
    g.fillStyle = "rgba(40, 30, 50, 0.55)";
    g.beginPath();
    g.arc(c, c, r, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#ffffff";
    g.font = "bold 40px sans-serif";
    g.fillText(phase === "settle" ? "待機" : "－", c, c);
  }
}

// 一時停止・音・メニューへのボタン（1P の枠の下に並べる）
const controlsEl = document.createElement("div");
controlsEl.id = "bControls";
const pauseBtn = document.createElement("button");
controlsEl.appendChild(pauseBtn);
const soundBtn = document.createElement("button");
controlsEl.appendChild(soundBtn);
const menuBtn = document.createElement("button");
menuBtn.textContent = "メニューへ";
controlsEl.appendChild(menuBtn);
menuBtn.addEventListener("click", () => {
  location.href = location.pathname;
});

/** 上の段：左右のキャラの枠（HP・手持ち・SP）と、真ん中のターン数・時計 */
function buildTop(): void {
  const panel = (side: 0 | 1) => {
    const c = fighters[side].char;
    return (
      `<div class="bPanel p${side}">` +
      `<div class="turnTag">${side === 0 ? "▶" : "◀"}</div>` +
      `<div class="portrait"></div>` +
      `<div class="info">` +
      `<div class="name"><span class="who">${side === 0 ? "1P" : "CPU"}</span>${c.name}</div>` +
      `<div class="hpbar"><div class="fill"></div><span class="num"></span></div>` +
      `<div class="row"><span class="hand" title="手持ち">🪙 <b></b></span><span class="sp">SP</span></div>` +
      // SP のバー。スキルに必要な SP の位置に目印の線を引く
      `<div class="spbar" title="SP"><div class="fill"></div><i class="mark" style="${side === 0 ? "left" : "right"}:${(c.skill.cost / SP_MAX) * 100}%"></i></div>` +
      `<div class="effects"></div>` +
      `</div></div>`
    );
  };
  topEl.innerHTML =
    `<div class="bCol left">${panel(0)}</div>` +
    `<div class="bCenter"><div class="turnNo"></div><div class="clockBox"></div><div class="dropsLeft"></div></div>` +
    `<div class="bCol right">${panel(1)}</div>`;
  for (const side of [0, 1] as const) {
    const c = fighters[side].char;
    topEl.querySelector(`.p${side} .portrait`)!.appendChild(makePortrait(c.id, 2, "idle", side === 1, c.variant));
  }
  topEl.querySelector(".bCol.left")!.appendChild(controlsEl);
  topEl.querySelector(".clockBox")!.appendChild(clockCanvas);
  clockState = "";
  topState = "";
}

/** 下の段：ターンの情報・スキルのボタン・ターン終了ボタン */
function buildBottom(): void {
  const s = fighters[0].char.skill;
  bottomEl.innerHTML =
    `<div class="turnBar">` +
    `<div class="info"><span class="mul" title="ダメージの倍率"></span><span class="guardNow" title="いま終えたときのガード"></span></div>` +
    `<button id="skillBtn" title="スキル（S キー）">` +
    `<span class="top"><span class="name">${s.name}</span><span class="cost">SP ${s.cost}</span></span>` +
    `<span class="desc">${s.desc}</span>` +
    `</button>` +
    `<button id="endTurn" title="ターン終了（E キー）">ターン終了<span class="key">E</span></button>` +
    `</div>`;
  bottomEl.querySelector("#endTurn")!.addEventListener("click", () => {
    unlockAudio();
    if (canEndTurn()) finishInput("end");
  });
  bottomEl.querySelector("#skillBtn")!.addEventListener("click", () => {
    unlockAudio();
    useSkill(0);
  });
  bottomState = "";
}

/** 効いている効果の一覧（キャラの枠に小さく出す） */
function effectChips(side: 0 | 1): string {
  const chips: string[] = [];
  if (skillUsed && owner === side && (phase === "turn" || phase === "settle")) {
    chips.push(`<span class="chip up" title="${fighters[side].char.skill.name}">★</span>`);
  }
  const m = atkMul(side);
  if (m !== 1) chips.push(`<span class="chip up" title="攻撃">⚔×${m}</span>`);
  const lost = fighters[side].sideLost;
  if (lost > 0) chips.push(`<span class="chip down">サイド落ち ${lost}（相手へ）</span>`);
  const g = fighters[side].guard;
  if (g > 0) chips.push(`<span class="chip guard" title="ガード">🛡${Math.round(g * 100)}%</span>`);
  return chips.join("");
}

let topState = "";
let bottomState = "";
function updateUi(): void {
  drawClock();
  // 上の段
  const parts: string[] = [];
  for (const side of [0, 1] as const) {
    const f = fighters[side];
    parts.push(`${f.hp}|${f.hand - launchers[side].pending}|${Math.floor(f.sp)}|${effectChips(side)}`);
  }
  // 操作できない待ち時間には、何を待っているのかを時計の下に出す（操作できるときは出さない）
  let waitText = "";
  const empty0 = fighters[0].hand - launchers[0].pending <= 0;
  if (phase === "order") waitText = "順番待ち中…";
  else if ((phase === "turn" || phase === "settle") && owner === 1) waitText = "CPU のターン中…";
  else if (phase === "turn" && owner === 0 && empty0 && drops === 0) waitText = "手持ちなし…待機中";
  else if (phase === "settle" && owner === 0) waitText = empty0 ? "手持ち 0 枚…待機中" : "落ちきるまで待機中…";
  else if (phase === "result") waitText = "待機中…";
  const resignable = canResign();
  const state = `${parts.join("/")}|${turnNumber()}|${owner}|${phase}|${drops}|${maxDrops}|${waitText}|${resignable}`;
  if (state !== topState) {
    topState = state;
    for (const side of [0, 1] as const) {
      const f = fighters[side];
      const p = topEl.querySelector(`.p${side}`)!;
      const ratio = f.hp / f.char.maxHp;
      const fill = p.querySelector<HTMLElement>(".hpbar .fill")!;
      fill.style.width = `${ratio * 100}%`;
      fill.className = `fill ${ratio > 0.5 ? "high" : ratio > 0.25 ? "mid" : "low"}`;
      p.querySelector(".hpbar .num")!.textContent = `HP ${f.hp} / ${f.char.maxHp}`;
      const hand = f.hand - launchers[side].pending;
      p.querySelector(".hand b")!.textContent = String(hand);
      p.querySelector(".hand")!.classList.toggle("few", hand <= 10);
      // 1 ターンで使い切ってしまう枚数（キャラの上限以下）になったら、点滅して知らせる
      p.querySelector(".hand")!.classList.toggle("danger", hand <= f.char.maxDrops);
      p.querySelector(".sp")!.classList.toggle("ready", f.sp >= f.char.skill.cost);
      p.querySelector<HTMLElement>(".spbar .fill")!.style.width = `${(f.sp / SP_MAX) * 100}%`;
      p.querySelector(".effects")!.innerHTML = effectChips(side);
      // 手番のキャラの枠を目立たせ、相手の枠は暗くする
      const playing = phase === "turn" || phase === "settle" || phase === "result" || phase === "banner";
      p.classList.toggle("active", owner === side && playing);
      p.classList.toggle("waiting", owner !== side && owner !== -1 && playing);
    }
    topEl.querySelector(".turnNo")!.innerHTML = `TURN <b>${Math.min(turnNumber(), MAX_TURNS)}</b> / ${MAX_TURNS}`;
    // 時計の下：このターンにあと何枚投入できるか（コインの印で、残りを明るく、使った分を暗く）と、待ちの文字
    const left = topEl.querySelector<HTMLElement>(".dropsLeft")!;
    let html = waitText ? `<div class="wait">${waitText}</div>` : "";
    // 手持ちが 0 枚で待つしかないときは、待ちの文字の横に「投了」ボタンを出す
    if (resignable) html += `<button class="resign" title="この試合を負けにして終える">投了</button>`;
    if (phase === "turn" && owner !== -1) {
      const rest = Math.max(0, maxDrops - drops);
      const pips = Array.from({ length: maxDrops }, (_, i) => `<i class="${i < rest ? "on" : ""}"></i>`).join("");
      html += `<div class="pips">${pips}</div>`;
    }
    left.innerHTML = html;
    left.className = html ? `dropsLeft show side${owner === 1 ? 1 : 0}` : "dropsLeft";
  }

  // 下の段
  const mine = owner === 0 && (phase === "turn" || phase === "settle");
  // 倍率とガードは記号つきで出す
  const inTurn = phase === "turn" || phase === "settle";
  const mul = inTurn && owner === 0 ? `×${dropMultiplier(Math.max(1, drops)).toFixed(2)}` : "";
  const guardNow = phase === "turn" && owner === 0 && drops >= 1 ? guardFor(0, drops) : 0;
  const guardText = guardNow > 0 ? `🛡${Math.round(guardNow * 100)}%` : "";
  const skillState = canUseSkill(0) ? "on" : skillUsed && owner === 0 ? "used" : "off";
  const bState = `${mul}|${guardText}|${canEndTurn()}|${skillState}|${mine}|${owner}|${phase}`;
  if (bState !== bottomState) {
    bottomState = bState;
    bottomEl.querySelector(".mul")!.textContent = mul;
    bottomEl.querySelector(".guardNow")!.textContent = guardText;
    bottomEl.querySelector<HTMLButtonElement>("#endTurn")!.disabled = !canEndTurn();
    const sb = bottomEl.querySelector<HTMLButtonElement>("#skillBtn")!;
    sb.disabled = skillState !== "on";
    sb.classList.toggle("used", skillState === "used");
    bottomEl.classList.toggle("mine", mine);
    bottomEl.classList.toggle("cpu", owner === 1 && (phase === "turn" || phase === "settle"));
  }
}

// ---------------------------------------------------------------
// 一時停止と音
// ---------------------------------------------------------------
const SOUND_KEY = "coinPusherClaude.sound.v1";
let soundOn = true;
let soundLevel = 5;
try {
  const saved = JSON.parse(localStorage.getItem(SOUND_KEY) ?? "null") as { on: boolean; level: number } | null;
  if (saved) {
    soundOn = !!saved.on;
    soundLevel = Math.max(0, Math.min(10, Math.round(saved.level)));
  }
} catch {
  // 読めないときは最初の設定のまま
}
function applySound(): void {
  setSoundSettings(soundOn, soundLevel);
  soundBtn.textContent = soundOn ? "🔊 音 ON" : "🔇 音 OFF";
  try {
    localStorage.setItem(SOUND_KEY, JSON.stringify({ on: soundOn, level: soundLevel }));
  } catch {
    // 保存できなくても、この場の設定としては使える
  }
}
function toggleSound(): void {
  soundOn = !soundOn;
  applySound();
}
applySound();
soundBtn.addEventListener("click", () => {
  unlockAudio();
  toggleSound();
});
const pauseOverlay = document.createElement("div");
pauseOverlay.id = "pauseOverlay";
pauseOverlay.innerHTML = `<div class="label">PAUSE</div><div class="hint">「再開」ボタンか P キーで続きから遊べます</div>`;
document.body.appendChild(pauseOverlay);
function setPaused(p: boolean): void {
  paused = p;
  pauseBtn.textContent = paused ? "▶ 再開" : "❚❚ 一時停止";
  pauseBtn.classList.toggle("active", paused);
  pauseOverlay.classList.toggle("on", paused);
  setAudioPaused(paused);
  document.body.classList.toggle("paused", paused);
  keys.clear();
}
setPaused(false);
pauseBtn.addEventListener("click", () => {
  unlockAudio();
  if (phase === "select" || phase === "bracket" || phase === "over") return;
  setPaused(!paused);
});

// ---------------------------------------------------------------
// トーナメント：8 キャラが出る（1P 以外の 7 名は、まれに色違いのシャドウと入れ替わる）。3 回勝ち抜けば優勝。
// 左から 2 名ずつ A・B・C・D ブロック。並び（1P の位置も）は、最初の試合開始のときの抽選で決まる。
// 試合は表の左から順に行う（1P の試合より左の試合は、1P の試合の前に結果を見せる）
// ---------------------------------------------------------------
const ROUND_NAMES = ["1 回戦", "準決勝", "決勝"];
interface Tournament {
  entrants: CharDef[]; // 表の左からの並び
  player: number; // 1P の番号（entrants の何番目か）
  drawn: boolean; // 組み合わせの抽選を済ませたか
  round: number; // いま戦う回戦（0〜2）。3 なら優勝
  winners: number[][]; // 回戦ごとの勝者（entrants の番号。まだ決まっていない試合は -1）
  out: boolean; // 1P が負けたか
  lostRound: number; // 1P が負けた回戦
  shown: Set<string>; // トーナメント表で、結果の演出を済ませた試合（「回戦:何試合目」）
}
let tour: Tournament;
// シャドウの出る確率（元のキャラが出る確率 0.85 の、およそ 1/5 以下）
const SHADOW_RATE = 0.15;

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createTournament(playerId: CharId): void {
  // 並びはここでくじで決めておき、抽選の演出で見せる
  // 1P のキャラと残りの 7 キャラの、合わせて 8 名が出る。
  // 1P 以外は、1 名ずつ SHADOW_RATE の確率でシャドウ（色違い）と入れ替わる
  const others = CHAR_IDS.filter((id) => id !== playerId).map((id) => (Math.random() < SHADOW_RATE ? variantOf(id) : CHARS[id]));
  const entrants = shuffle([CHARS[playerId], ...others]);
  const player = entrants.indexOf(CHARS[playerId]);
  tour = { entrants, player, drawn: false, round: 0, winners: [], out: false, lostRound: 0, shown: new Set() };
}

/** その回戦で、番号 i の選手と戦う相手の番号（まだ決まっていなければ -1） */
function opponentOf(i: number, round: number): number {
  const size = 2 ** round; // 相手のいる組の大きさ
  const start = (Math.floor(i / size) ^ 1) * size; // 隣の組の先頭
  if (round === 0) return start;
  const w = tour.winners[round - 1];
  return w?.find((x) => x >= start && x < start + size) ?? -1;
}

/** その回戦の出場者（左からの並び） */
function aliveIn(round: number): number[] {
  return round === 0 ? tour.entrants.map((_, i) => i) : tour.winners[round - 1];
}

/** その回戦で 1P が出る試合が、左から何試合目か（1P が残っていなければ -1） */
function playerMatchIndex(round: number): number {
  const k = aliveIn(round).indexOf(tour.player);
  return k < 0 ? -1 : Math.floor(k / 2);
}

/**
 * CPU 同士の試合の結果を、くじで決める。
 * onlyBefore が true なら、1P の試合より左の試合だけ（1P の試合の前に行われる試合）を決める。
 * false なら、残りすべてを決める（1P の試合の結果は playerWon で決める）
 */
function resolveOtherMatches(round: number, playerWon: boolean, onlyBefore = false): void {
  const alive = aliveIn(round);
  const pk = playerMatchIndex(round);
  const w = tour.winners[round] ?? alive.filter((_, k) => k % 2 === 0).map(() => -1);
  for (let k = 0; k < w.length; k++) {
    if (w[k] >= 0) continue;
    if (onlyBefore && (pk < 0 || k >= pk)) continue;
    const [a, b] = [alive[2 * k], alive[2 * k + 1]];
    if (k === pk) w[k] = playerWon ? tour.player : a === tour.player ? b : a;
    else w[k] = Math.random() < 0.5 ? a : b;
  }
  tour.winners[round] = w;
}

const bracketEl = document.createElement("div");
bracketEl.id = "bracket";
const BR_W = 960;
const BR_H = 540;
const BR_BASE_Y = 330; // 選手の頭の上の線の高さ
const BR_LEVEL_Y = [BR_BASE_Y, 250, 170, 95]; // 回戦ごとの横線の高さ
const BR_COL_W = BR_W / 8;
const brX = (i: number) => BR_COL_W * (i + 0.5);
const MATCH_STEP = 0.35; // 1 回戦の線を 1 試合ずつ伸ばす間隔（秒）
const LINE_TIME = 0.5; // 勝者の線が上まで伸びる時間（秒）
const BLOCK_NAMES = ["A", "B", "C", "D"];
const BLOCK_COLORS = ["#ffd75a", "#ff9a5a", "#c090ff", "#7fdcff"];
const LOTTERY_LOCK = 1.0; // 抽選で、いちばん左の枠が決まるまでの秒数
const LOTTERY_STEP = 0.22; // 抽選で、枠が 1 つずつ決まっていく間隔（秒）

/** トーナメント表の 1 試合（線を引く位置と、両者・勝者の番号） */
interface BrMatch {
  r: number;
  xa: number;
  xb: number;
  xm: number;
  a: number;
  b: number;
  winner: number; // まだなら -1
}

/** 回戦ごとの試合の一覧（線の位置は、前の回戦の組の真ん中） */
function bracketMatches(): BrMatch[][] {
  const res: BrMatch[][] = [];
  let pos = tour.entrants.map((_, i) => brX(i));
  let alive = tour.entrants.map((_, i) => i);
  for (let r = 0; r < 3; r++) {
    const list: BrMatch[] = [];
    for (let k = 0; k < pos.length; k += 2) {
      const winner = tour.winners[r]?.[k / 2] ?? -1;
      list.push({ r, xa: pos[k], xb: pos[k + 1], xm: (pos[k] + pos[k + 1]) / 2, a: alive[k], b: alive[k + 1], winner });
    }
    res.push(list);
    pos = list.map((m) => m.xm);
    alive = list.map((m) => m.winner);
  }
  return res;
}

/** 演出の 1 場面 */
type BrStep =
  | { kind: "lottery"; dur: number } // 組み合わせの抽選（各枠のキャラが入れ替わり、左から順に決まる）
  | { kind: "vs"; dur: number } // 1P の試合の 2 人を光らせてから、試合を始める
  | { kind: "round"; r: number; ks: number[]; dur: number } // その回戦の ks の試合の勝者の線が、左から順に伸びる
  | { kind: "msg"; text: string; x: number; color: string; block: number; dur: number } // ブロックの勝者の帯（block が -1 なら、ブロックと関係のない帯）
  | { kind: "champ"; dur: number }; // 優勝者の発表

/** 紙吹雪の 1 枚 */
interface Confetti {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  color: string;
}

/** トーナメント表の演出の状態 */
const brView = {
  steps: [] as BrStep[],
  step: 0, // いまの場面の番号（steps.length なら演出は終わり）
  t: 0, // いまの場面に入ってからの秒数
  time: 0, // 表を出してからの秒数（点滅などに使う）
  done: new Set<string>(), // 線を描き終えた試合（「回戦:何試合目」）
  champ: false, // 優勝者を発表したか
  blocks: [false, false, false, false], // A〜D ブロックの勝者を発表したか
  confetti: [] as Confetti[],
  canvas: null as HTMLCanvasElement | null,
  raf: 0,
  last: 0,
  onDone: null as (() => void) | null, // 演出が終わったときにすること
};

/** その回戦の k 番目の試合の線が、どこまで伸びたか（0〜1） */
function matchProgress(r: number, k: number): number {
  if (brView.done.has(`${r}:${k}`)) return 1;
  const s = brView.steps[brView.step];
  if (s && s.kind === "round" && s.r === r && s.ks.includes(k)) {
    return Math.max(0, Math.min(1, (brView.t - s.ks.indexOf(k) * MATCH_STEP) / LINE_TIME));
  }
  return 0;
}

/** 折れ線（縦に上がって、横へ曲がる）を、長さの割合 p まで描く */
function strokePartial(g: CanvasRenderingContext2D, x: number, y0: number, y1: number, xm: number, p: number): void {
  const l1 = y0 - y1;
  const l2 = Math.abs(xm - x);
  let len = (l1 + l2) * p;
  g.beginPath();
  g.moveTo(x, y0);
  const d1 = Math.min(len, l1);
  g.lineTo(x, y0 - d1);
  len -= d1;
  if (len > 0) g.lineTo(x + Math.sign(xm - x) * len, y1);
  g.stroke();
}

/** 帯の文字を、ふくらませながら出す */
function drawBanner(g: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, t: number, size: number): void {
  const pop = t < 0.25 ? 0.4 + (t / 0.25) * 0.8 : t < 0.4 ? 1.2 - ((t - 0.25) / 0.15) * 0.2 : 1;
  g.save();
  g.font = `900 ${size}px sans-serif`;
  const w = g.measureText(text).width + 40;
  // 表の外へはみ出さないよう、中心をずらす
  x = Math.max(w / 2 + 8, Math.min(BR_W - w / 2 - 8, x));
  g.translate(x, y);
  g.scale(pop, pop);
  g.fillStyle = "rgba(10, 5, 30, 0.85)";
  g.strokeStyle = color;
  g.lineWidth = 4;
  g.beginPath();
  g.roundRect(-w / 2, -size * 0.85, w, size * 1.7, 14);
  g.fill();
  g.stroke();
  g.fillStyle = color;
  g.shadowColor = color;
  g.shadowBlur = 16;
  g.fillText(text, 0, 2);
  g.restore();
}

/** トーナメント表を描く。勝ち上がった線は金色、負けた選手は暗くする。演出の途中の状態も描く */
function drawBracket(canvas: HTMLCanvasElement): void {
  const g = canvas.getContext("2d")!;
  g.clearRect(0, 0, BR_W, BR_H);
  g.textAlign = "center";
  g.textBaseline = "middle";
  const matches = bracketMatches();
  const step = brView.steps[brView.step];
  const finished = brView.step >= brView.steps.length;
  // A〜D ブロックの名前（1 回戦が終わっていれば、ブロックの勝者も）
  BLOCK_NAMES.forEach((n, k) => {
    const x = (BR_W / 4) * (k + 0.5);
    g.font = "bold 22px sans-serif";
    g.fillStyle = BLOCK_COLORS[k];
    g.fillText(`${n} ブロック`, x, BR_H - 34);
    // ブロックの範囲を示す下線
    g.fillRect(x - 100, BR_H - 50, 200, 3);
    if (brView.blocks[k]) {
      g.font = "bold 16px sans-serif";
      g.fillStyle = "#ffffff";
      g.fillText(`勝者：${tour.entrants[matches[0][k].winner].name}`, x, BR_H - 10);
    }
  });
  // 次の 1P の試合（演出が終わってから、光らせて「ここが戦う」と示す）
  const P = tour.player;
  const showNext = finished || step?.kind === "vs";
  const next = tour.drawn && !tour.out && tour.round < 3 && showNext ? matches[tour.round].find((m) => m.a === P || m.b === P) : undefined;
  const blink = 0.5 + 0.5 * Math.sin(brView.time * 6);
  // 線：灰色の線の上に、勝者の金色の線を伸びた分だけ重ねる
  g.lineCap = "round";
  g.lineJoin = "round";
  for (const list of matches) {
    list.forEach((m, k) => {
      const y0 = BR_LEVEL_Y[m.r];
      const y1 = BR_LEVEL_Y[m.r + 1];
      for (const [x, who] of [
        [m.xa, m.a],
        [m.xb, m.b],
      ] as const) {
        g.strokeStyle = "rgba(255, 255, 255, 0.4)";
        g.lineWidth = 3;
        strokePartial(g, x, y0, y1, m.xm, 1);
        if (m === next) {
          // これから戦う 2 人の線を、水色に点滅させる
          g.strokeStyle = `rgba(90, 220, 255, ${0.5 + 0.5 * blink})`;
          g.lineWidth = 6;
          strokePartial(g, x, y0, y1, m.xm, 1);
        }
        if (who >= 0 && who === m.winner) {
          const p = matchProgress(m.r, k);
          if (p > 0) {
            g.strokeStyle = "#ffd040";
            g.lineWidth = 7;
            strokePartial(g, x, y0, y1, m.xm, p);
          }
        }
      }
    });
  }
  // 「VS」の印（これから戦う 2 人の線が出会う所）
  if (next) {
    const y = BR_LEVEL_Y[next.r + 1];
    const s = 1 + 0.12 * blink;
    g.save();
    g.translate(next.xm, y);
    g.scale(s, s);
    g.fillStyle = "#e0402a";
    g.strokeStyle = "#ffd75a";
    g.lineWidth = 3;
    g.beginPath();
    g.arc(0, 0, 24, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.font = "900 22px sans-serif";
    g.fillStyle = "#ffffff";
    g.fillText("VS", 0, 1);
    g.restore();
  }
  // 頂上（優勝）
  const champ = brView.champ ? matches[2][0].winner : -1;
  g.strokeStyle = champ >= 0 ? "#ffd040" : "rgba(255, 255, 255, 0.4)";
  g.lineWidth = champ >= 0 ? 7 : 3;
  g.beginPath();
  g.moveTo(BR_W / 2, BR_LEVEL_Y[3]);
  g.lineTo(BR_W / 2, 50);
  g.stroke();
  g.font = "900 30px sans-serif";
  g.fillStyle = "#ffd75a";
  g.fillText(champ >= 0 ? `優勝 ${tour.entrants[champ].name}` : "優勝", BR_W / 2, 26);
  // 回戦の名前
  g.font = "bold 16px sans-serif";
  g.fillStyle = "rgba(255, 255, 255, 0.7)";
  g.textAlign = "left";
  ROUND_NAMES.forEach((n, r) => g.fillText(n, 6, (BR_LEVEL_Y[r] + BR_LEVEL_Y[r + 1]) / 2));
  g.textAlign = "center";
  // 選手（ドット絵と名前）。負けが決まった選手は暗く、やられた姿にする
  const lostAt = (i: number) =>
    matches.some((list, r) => list.some((m, k) => (m.a === i || m.b === i) && m.winner >= 0 && m.winner !== i && matchProgress(r, k) >= 1));
  tour.entrants.forEach((c, i) => {
    const x = brX(i);
    const top = BR_BASE_Y + 8;
    // 抽選の前は「？」の枠だけを出す
    let shown = c;
    let locked = true;
    if (!tour.drawn || step?.kind === "lottery") {
      const lockAt = LOTTERY_LOCK + i * LOTTERY_STEP;
      locked = tour.drawn && brView.t >= lockAt;
      if (!locked) {
        g.strokeStyle = "rgba(255, 255, 255, 0.35)";
        g.lineWidth = 3;
        g.beginPath();
        g.roundRect(x - 40, top - 4, 80, 100, 10);
        g.stroke();
        if (!tour.drawn) {
          g.font = "900 44px sans-serif";
          g.fillStyle = "rgba(255, 255, 255, 0.5)";
          g.fillText("？", x, top + 46);
          return;
        }
        // 抽選中：枠の中のキャラが次々に入れ替わる
        shown = tour.entrants[(Math.floor(brView.time * 14) + i * 3) % tour.entrants.length];
      } else if (brView.t < lockAt + 0.25) {
        // 決まった瞬間に、枠を光らせる
        g.fillStyle = `rgba(255, 230, 120, ${0.6 * (1 - (brView.t - lockAt) / 0.25)})`;
        g.beginPath();
        g.roundRect(x - 44, top - 8, 88, 108, 12);
        g.fill();
      }
    }
    const lost = lostAt(i);
    g.globalAlpha = lost ? 0.3 : 1;
    // これから戦う 2 人は、点滅する枠で囲む
    if (next && (i === next.a || i === next.b)) {
      g.strokeStyle = `rgba(90, 220, 255, ${0.4 + 0.6 * blink})`;
      g.lineWidth = 4;
      g.beginPath();
      g.roundRect(x - 50, top - 6, 100, 150, 12);
      g.stroke();
    }
    // 優勝者は、跳ねながら光る
    let hop = 0;
    if (champ === i) {
      hop = Math.abs(Math.sin(brView.time * 5)) * 14;
      g.save();
      g.globalCompositeOperation = "lighter";
      const glow = g.createRadialGradient(x, top + 44, 10, x, top + 44, 70);
      glow.addColorStop(0, "rgba(255, 210, 80, 0.7)");
      glow.addColorStop(1, "rgba(255, 210, 80, 0)");
      g.fillStyle = glow;
      g.fillRect(x - 70, top - 26, 140, 140);
      g.restore();
    }
    g.imageSmoothingEnabled = false;
    g.drawImage(getSprite(shown.id, lost ? "lose" : champ === i ? "win" : "idle", shown.variant), x - 32, top - hop, 64, 88);
    if (!locked) {
      // 抽選中は名前を出さない
      g.globalAlpha = 1;
      return;
    }
    g.fillStyle = i === P ? "#ffd75a" : "#ffffff";
    if (c.variant) {
      // 「シャドウ○○」は長いので 2 行に分ける
      g.font = "bold 13px sans-serif";
      g.fillStyle = "#c090ff";
      g.fillText("シャドウ", x, top + 98);
      g.font = "bold 17px sans-serif";
      g.fillStyle = "#ffffff";
      g.fillText(c.name.replace("シャドウ", ""), x, top + 117);
    } else {
      g.font = "bold 17px sans-serif";
      g.fillText(c.name, x, top + 104);
    }
    if (i === P) {
      g.font = "bold 15px sans-serif";
      g.fillStyle = "#ffd75a";
      g.fillText("1P（あなた）", x, top + 126);
    }
    g.globalAlpha = 1;
  });
  // 帯の文字
  if (step?.kind === "msg") {
    const fade = Math.min(1, (step.dur - brView.t) / 0.3);
    g.globalAlpha = Math.max(0, fade);
    drawBanner(g, step.text, step.x, step.block >= 0 ? 290 : 210, step.color, brView.t, step.block >= 0 ? 26 : 34);
    g.globalAlpha = 1;
  }
  if (brView.champ && champ >= 0) {
    const t = step?.kind === "champ" ? brView.t : 1;
    drawBanner(g, `優勝は${tour.entrants[champ].name}！`, BR_W / 2, 200, "#ffd75a", t, 48);
  }
  // 紙吹雪
  for (const p of brView.confetti) {
    g.save();
    g.translate(p.x, p.y);
    g.rotate(p.rot);
    g.fillStyle = p.color;
    g.fillRect(-6, -3, 12, 6);
    g.restore();
  }
}

/** 場面が始まったときの処理（音や紙吹雪） */
function enterBracketStep(): void {
  const s = brView.steps[brView.step];
  if (!s) {
    // 演出が終わったら、ボタンを出す（抽選のあとは、そのまま試合を始める）
    bracketEl.classList.add("ready");
    updateBracketHead();
    const done = brView.onDone;
    brView.onDone = null;
    done?.();
    return;
  }
  if (s.kind === "lottery") playReelStart();
  if (s.kind === "vs") playReach();
  updateBracketHead();
  if (s.kind === "round") playTurn();
  if (s.kind === "msg") {
    if (s.block >= 0) brView.blocks[s.block] = true;
    playReelStop();
  }
  if (s.kind === "champ") {
    brView.champ = true;
    if (tour.winners[2]?.[0] === tour.player) playFanfare();
    else playReelStop();
    const colors = ["#ffd75a", "#ff6070", "#7fdcff", "#80ff90", "#d090ff"];
    for (let i = 0; i < 140; i++)
      brView.confetti.push({
        x: BR_W / 2 + (Math.random() - 0.5) * 200,
        y: 120 + Math.random() * 40,
        vx: (Math.random() - 0.5) * 700,
        vy: -200 - Math.random() * 450,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 12,
        color: colors[i % colors.length],
      });
  }
}

/** 演出を dt 秒進める */
function advanceBracket(dt: number): void {
  brView.time += dt;
  brView.t += dt;
  // 場面の時間が過ぎたら次の場面へ（dt が大きいときは、まとめて進める）
  const cur = brView.steps[brView.step];
  if (cur?.kind === "lottery") {
    for (let i = 0; i < 8; i++) {
      const at = LOTTERY_LOCK + i * LOTTERY_STEP;
      if (brView.t - dt < at && brView.t >= at) playReelStop();
    }
  }
  for (;;) {
    const s = brView.steps[brView.step];
    if (!s || brView.t < s.dur) break;
    brView.t -= s.dur;
    if (s.kind === "round")
      for (const k of s.ks) {
        brView.done.add(`${s.r}:${k}`);
        // 1 回戦の線が伸びきったら、ブロックの名前の下に勝者を出す
        if (s.r === 0) brView.blocks[k] = true;
      }
    brView.step++;
    enterBracketStep();
  }
  for (const p of brView.confetti) {
    p.vy += 600 * dt;
    p.vx *= 1 - 1.5 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.rot += p.vr * dt;
  }
  // 画面の外へ出た紙吹雪は消す
  brView.confetti = brView.confetti.filter((p) => p.y < BR_H + 20);
  if (brView.canvas) drawBracket(brView.canvas);
}

/** 演出を最後まで飛ばす */
function skipBracket(): void {
  while (brView.step < brView.steps.length) advanceBracket(brView.steps[brView.step].dur - brView.t + 0.001);
}

function bracketLoop(now: number): void {
  if (!bracketEl.isConnected) return;
  const dt = Math.max(0, Math.min(0.1, (now - brView.last) / 1000));
  brView.last = now;
  advanceBracket(dt);
  brView.raf = requestAnimationFrame(bracketLoop);
}

/** 演出の場面を最初から流す */
function playBracketSteps(steps: BrStep[], onDone: (() => void) | null): void {
  brView.steps = steps;
  brView.step = 0;
  brView.t = 0;
  brView.onDone = onDone;
  bracketEl.classList.remove("ready");
  enterBracketStep();
  if (brView.canvas) drawBracket(brView.canvas);
}

/** 表の上の見出し（回戦の名前と対戦相手、または優勝・敗退） */
function updateBracketHead(): void {
  const head = bracketEl.querySelector(".head");
  if (!head) return;
  if (tour.round >= 3) {
    head.innerHTML = `<h1 class="champ">優勝！</h1>`;
  } else if (tour.out) {
    head.innerHTML = `<h1 class="out">敗退</h1>`;
  } else {
    // 説明の文は出さず、回戦名だけにする（組み合わせや相手は、表と VS の画面でわかる）
    head.innerHTML = `<h1>${ROUND_NAMES[tour.round]}</h1>`;
  }
}

/**
 * 結果が決まっていて、まだ演出していない試合の場面を、回戦の順・左からの順に組み立てる
 * （組み立てた試合は、演出を済ませたものとして記録する）
 */
function resultSteps(): BrStep[] {
  const steps: BrStep[] = [];
  for (let r = 0; r < 3; r++) {
    const w = tour.winners[r];
    if (!w) break;
    const ks = w.map((x, k) => (x >= 0 && !tour.shown.has(`${r}:${k}`) ? k : -1)).filter((k) => k >= 0);
    if (ks.length === 0) continue;
    for (const k of ks) tour.shown.add(`${r}:${k}`);
    steps.push({ kind: "round", r, ks, dur: (ks.length - 1) * MATCH_STEP + LINE_TIME + 0.4 });
    const name = (i: number) => tour.entrants[i].name;
    // 1 回戦・準決勝の勝ち上がりは、線が上へ伸びることで示す（帯は決勝の組み合わせと優勝だけ）
    if (r === 1) {
      if (w.every((x) => x >= 0)) steps.push({ kind: "msg", text: `決勝は ${name(w[0])} VS ${name(w[1])}！`, x: BR_W / 2, color: "#ff8090", block: -1, dur: 1.8 });
    } else if (r === 2) {
      steps.push({ kind: "champ", dur: 1.2 });
    }
  }
  return steps;
}

/** トーナメント表を出す（次の試合の前・優勝・敗退のとき）。前に出したときから進んだ結果を、順に演出する */
/** 試合の前に出す VS の画面（左に 1P、右に相手。クリックで飛ばせる） */
const VS_TIME = 2600; // 出しておくミリ秒
function showVsIntro(me: CharDef, opp: CharDef, done: () => void): void {
  const el = document.createElement("div");
  el.id = "vsIntro";
  const side = (c: CharDef, who: string, k: 0 | 1) =>
    `<div class="vsSide s${k}"><div class="vsFace"></div><div class="vsWho">${who}</div><div class="vsName">${c.name}</div></div>`;
  el.innerHTML =
    `<div class="vsRound">${ROUND_NAMES[tour.round]}</div>` +
    `<div class="vsRow">${side(me, "1P", 0)}<div class="vsMark">VS</div>${side(opp, "CPU", 1)}</div>` +
    `<div class="vsHint">クリックで始める</div>`;
  el.querySelector(".s0 .vsFace")!.appendChild(makePortrait(me.id, 4, "idle", false, me.variant));
  el.querySelector(".s1 .vsFace")!.appendChild(makePortrait(opp.id, 4, "idle", true, opp.variant));
  document.body.appendChild(el);
  playReach();
  const slam = window.setTimeout(() => playHit(3), 450);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(slam);
    window.clearTimeout(timer);
    el.remove();
    done();
  };
  const timer = window.setTimeout(finish, VS_TIME);
  el.addEventListener("click", finish);
}

function showBracket(): void {
  phase = "bracket";
  document.body.classList.add("titleMode");
  const canvas = document.createElement("canvas");
  canvas.width = BR_W;
  canvas.height = BR_H;
  // 前に出したときに演出を済ませた試合は、最初から描いておく
  brView.done = new Set(tour.shown);
  brView.champ = false;
  brView.blocks = [0, 1, 2, 3].map((k) => tour.shown.has(`0:${k}`));
  brView.confetti = [];
  brView.canvas = canvas;
  const steps = resultSteps();
  let buttons = "";
  const me = tour.entrants[tour.player].id;
  if (tour.round >= 3 || tour.out) {
    buttons =
      `<button id="again">同じキャラでもう一度</button>` +
      `<button id="reselect">キャラを選び直す</button>` +
      `<button id="toMenu">メニューへ</button>`;
  } else {
    buttons = `<button id="startMatch">試合開始</button>`;
  }
  bracketEl.innerHTML = `<div class="head"></div><div class="board"></div><div class="buttons">${buttons}</div>`;
  bracketEl.querySelector(".board")!.appendChild(canvas);
  document.body.appendChild(bracketEl);
  // 表をクリックすると、演出を最後まで飛ばす
  canvas.addEventListener("click", skipBracket);
  const begin = () => {
    const opp = tour.entrants[opponentOf(tour.player, tour.round)];
    // 「この 2 人が戦う」とわかるよう、VS の画面を挟んでから試合を始める
    showVsIntro(tour.entrants[tour.player], opp, () => {
      bracketEl.remove();
      startMatch(opp);
    });
  };
  bracketEl.querySelector("#startMatch")?.addEventListener("click", () => {
    unlockAudio();
    if (tour.drawn) {
      begin();
      return;
    }
    // 最初の試合開始：組み合わせを抽選し、1P の試合より左のブロックの試合結果を見せてから、
    // 1P の試合の 2 人を光らせて始める
    tour.drawn = true;
    resolveOtherMatches(0, false, true);
    playBracketSteps([{ kind: "lottery", dur: LOTTERY_LOCK + 8 * LOTTERY_STEP + 0.5 }, ...resultSteps(), { kind: "vs", dur: 1.8 }], begin);
    updateBracketHead();
  });
  // やり直すときは、読み込み直して台を最初の状態に戻す
  bracketEl.querySelector("#again")?.addEventListener("click", () => (location.href = `${location.pathname}?battle&char=${me}`));
  bracketEl.querySelector("#reselect")?.addEventListener("click", () => (location.href = `${location.pathname}?battle`));
  bracketEl.querySelector("#toMenu")?.addEventListener("click", () => (location.href = location.pathname));
  playBracketSteps(steps, null);
  updateBracketHead();
  cancelAnimationFrame(brView.raf);
  brView.last = performance.now();
  brView.raf = requestAnimationFrame(bracketLoop);
}

// ---------------------------------------------------------------
// 勝負の終わり
// ---------------------------------------------------------------
/**
 * 勝負をつける（winner：0 が 1P、1 が CPU、2 が引き分け）
 * @param delay 結果を出すまでの秒数（KO のときは、スクリーンへ寄せたカメラが戻ってから出す）
 */
function endGame(winner: 0 | 1 | 2, reason: string, delay = 2.2): void {
  if (phase === "over") return;
  phase = "over";
  phaseTime = 0;
  screen.result = winner;
  screen.message = "";
  screen.owner = -1;
  hideBanner();
  hideTurnResult();
  const [label, cls] = winner === 2 ? ["DRAW", "draw"] : winner === 0 ? ["YOU WIN!", "win"] : ["YOU LOSE…", "over"];
  window.setTimeout(() => {
    if (winner === 0) playVictory();
    else playDefeat();
  }, delay * 500);
  window.setTimeout(() => {
    let button = "";
    if (winner === 0) button = tour.round >= 2 ? `<button id="next">優勝の表彰へ</button>` : `<button id="next">トーナメント表へ</button>`;
    else if (winner === 2) button = `<button id="retry">再試合</button>`;
    else button = `<button id="next">トーナメント表へ</button>`;
    dialogEl.innerHTML =
      `<div class="label ${cls}">${label}</div>` +
      `<div class="text">${reason}</div>` +
      `<div class="buttons">${button}</div>`;
    dialogEl.classList.add("on");
    screen.celebrate = true; // 結果が出てから、勝ったキャラが喜ぶ
    const opp = fighters[1].char;
    dialogEl.querySelector("#next")?.addEventListener("click", () => {
      dialogEl.classList.remove("on");
      resolveOtherMatches(tour.round, winner === 0);
      if (winner === 0) {
        tour.round++;
        // 次の回戦で、1P の試合より左の試合は先に行われる
        if (tour.round < 3) resolveOtherMatches(tour.round, false, true);
      } else {
        // 負けたら、残りの試合もくじで決めて、優勝者まで見せる
        tour.out = true;
        tour.lostRound = tour.round;
        for (let r = tour.round + 1; r < 3; r++) resolveOtherMatches(r, false);
      }
      showBracket();
    });
    dialogEl.querySelector("#retry")?.addEventListener("click", () => {
      dialogEl.classList.remove("on");
      startMatch(opp);
    });
  }, delay * 1000);
}

// ---------------------------------------------------------------
// 試合の準備
// ---------------------------------------------------------------
/** 台を最初の状態に戻す（2 試合目からの前に呼ぶ） */
function resetTable(): void {
  for (const c of coins) world.removeRigidBody(c);
  coins.length = 0;
  bonusItems.forEach((b, i) => {
    if (b.body) world.removeRigidBody(b.body);
    b.body = null;
    b.respawn = -1;
    b.setKind(pickBonusKind());
    b.spawn({ x: BONUS_STARTS[i].x, y: BONUS_HALF_H + 0.02, z: BONUS_STARTS[i].z });
  });
  for (const l of launchers) l.pending = 0;
  payoutLeft = 0;
  wonCoins.clear();
  spillQueue.length = 0;
  rushDrop = 0;
  rushLeft = 0;
  placeStartCoins();
  warmingUp = true;
  for (let i = 0; i < WARMUP_STEPS; i++) stepPhysics();
  warmingUp = false;
}

let matchCount = 0;

/** 試合を始める（相手は CPU） */
function startMatch(cpu: CharDef): void {
  const me = tour.entrants[tour.player];
  if (matchCount > 0) resetTable();
  matchCount++;
  fighters = [
    { side: 0, char: me, hp: me.maxHp, hand: START_HAND, sp: START_SP, returnAcc: 0, guard: 0, sideLost: 0, atb: 0, boost: 0 },
    { side: 1, char: cpu, hp: cpu.maxHp, hand: START_HAND, sp: START_SP, returnAcc: 0, guard: 0, sideLost: 0, atb: 0, boost: 0 },
  ];
  half = 0;
  owner = -1;
  mods.length = 0;
  hideTurnResult();
  turnDamage = 0;
  pendingHits = 0;
  gainTrails.clear(); // 前の試合の光が残っていると、着いたときに pendingHits がずれる
  fallQueue.length = 0;
  fallQueue.length = 0;
  // KO で寄ったカメラは、すぐにふだんの位置へ戻す
  koHold = 0;
  koBlend = 0;
  updateCamera(0);
  screen?.texture.dispose();
  screen = new BattleScreen([fighters[0].char, fighters[1].char]);
  screen.maxTurn = MAX_TURNS;
  screenMat.map = screen.texture;
  screenMat.color.set(0xffffff);
  screenMat.needsUpdate = true;
  buildTop();
  buildBottom();
  prevOwner = -1;
  buildOrderBar();
  document.body.classList.remove("titleMode");
  phase = "intro";
  phaseTime = 0;
  screen.message = "BATTLE START!";
  showBanner(ROUND_NAMES[tour.round], `${me.name} VS ${cpu.name}`, 0);
  playFanfare();
  last = performance.now();
}

// ---------------------------------------------------------------
// キャラクター選択
// ---------------------------------------------------------------
function showCharSelect(): void {
  phase = "select";
  document.body.classList.add("titleMode");
  const el = document.createElement("div");
  el.id = "charSelect";
  const cards = CHAR_IDS.map((id) => {
    const c = CHARS[id];
    // 能力は文字の代わりに記号で示す（マウスを乗せると名前が出る）
    const stat = (label: string, v: number, max: number) =>
      `<div class="stat"><span class="icon">${label}</span><span class="bar"><span style="width:${Math.min(100, (v / max) * 100)}%"></span></span></div>`;
    return (
      `<button class="card" data-id="${id}">` +
      `<div class="pic"></div>` +
      `<div class="cname">${c.name}</div>` +
      // 1 ターンに投入できる枚数は、ほかの能力と同じ並びに、コインの印と数字で示す
      `<div class="stat dropsRow" title="1 ターンに投入できる枚数"><span><i class="pip"></i></span><b>${c.maxDrops}</b></div>` +
      `<div title="HP">${stat("♥", c.maxHp, 900)}</div>` +
      `<div title="攻撃">${stat("⚔", c.atk, 1.3)}</div>` +
      `<div title="防御">${stat("🛡", c.def, 1.2)}</div>` +
      `<div title="回避">${stat("💨", c.eva, 0.13)}</div>` +
      `<div title="素早さ">${stat("⚡", c.spd, 1.3)}</div>` +
      `<div class="skillBox"><div class="sname">${c.skill.name}<span>SP ${c.skill.cost}</span></div><div class="sdesc">${c.skill.desc}</div></div>` +
      `</button>`
    );
  }).join("");
  el.innerHTML =
    `<h1>キャラクター選択</h1>` +
    // 記号の凡例（初めて遊ぶときに迷わないように）
    `<div class="legend"><span><i class="pip"></i>1 ターンに投入できる枚数</span><span>♥ HP</span><span>⚔ 攻撃</span><span>🛡 防御</span><span>💨 回避</span><span>⚡ 素早さ</span></div>` +
    `<div class="cards">${cards}</div>` +
    `<div class="buttons"><button id="backMenu">メニューへ戻る</button></div>`;
  document.body.appendChild(el);
  el.querySelectorAll<HTMLButtonElement>(".card").forEach((card) => {
    card.querySelector(".pic")!.appendChild(makePortrait(card.dataset.id as CharId, 4));
    card.addEventListener("click", () => {
      unlockAudio();
      el.remove();
      createTournament(card.dataset.id as CharId);
      showBracket();
    });
  });
  el.querySelector("#backMenu")!.addEventListener("click", () => (location.href = location.pathname));
}

// ---------------------------------------------------------------
// 物理の 1 ステップ
// ---------------------------------------------------------------
let ccdTick = 0;

/** 上の段（プッシャーの上）にコインを 1 枚落とす（ラッシュメダル） */
function stepRushDrop(): void {
  if (rushDrop <= 0) return;
  rushDropTimer -= STEP;
  if (rushDropTimer > 0 || coins.length >= MAX_COINS) return;
  const front = pusherFrontZ(pusherPhase);
  const pos = {
    // サイドの落とし口より内側に降らせる（ボーナスでサイド落ちの損をしないように）
    x: (Math.random() * 2 - 1) * (TABLE_HALF_W - SIDE_GAP_W - COIN_R - 0.3),
    y: PUSHER_TOP + 1.2,
    z: WALL_Z + COIN_R + 0.1 + Math.random() * Math.max(0.1, front - WALL_Z - COIN_R * 2 - 0.3),
  };
  const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 0.4, Math.random() * Math.PI * 2, 0));
  const body = spawnCoin(pos, rot, { x: 0, y: -2, z: 0 });
  if (body) {
    turnCoins.push(body);
    rushDrop--;
    rushDropTimer = 0.05;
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
    turnCoins.push(body);
    spillQueue.shift();
  }
}

function stepPayout(): void {
  stepSpill();
  stepRushDrop();
  if (payoutLeft <= 0) return;
  payoutTimer -= STEP;
  if (payoutTimer > 0 || coins.length >= MAX_COINS) return;
  const x = (Math.random() * 2 - 1) * PAYOUT_HALF_W;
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
    turnCoins.push(body);
    payoutLeft--;
    payoutTimer = 0.12;
  }
}

function stepPhysics(): void {
  // コインラッシュ・ラッシュメダルの間は、プッシャーが速く動く
  const speed = rushLeft > 0 ? RUSH_SPEED : 1;
  rushLeft = Math.max(0, rushLeft - STEP);
  pusherPhase = (pusherPhase + (STEP / PUSHER_PERIOD) * speed) % 1;
  pusherBody.setNextKinematicTranslation({ x: 0, y: PUSHER_CENTER_Y, z: pusherFrontZ(pusherPhase) - PUSHER_HALF_D });
  if (launchers) for (const l of launchers) l.step();
  stepPayout();
  stepBonusItems();
  world.step(eventQueue);

  eventQueue.drainCollisionEvents((h1, h2, started) => {
    if (!started || warmingUp) return;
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
      if (!warmingUp) onCoinWon({ x: p.x, y: p.y, z: p.z });
      continue;
    }
    if (p.y < -1.8 || fellBehind) {
      if (!won && !fellBehind && !warmingUp) {
        if (p.z > FRONT_Z - 0.5) onCoinWon({ x: p.x, y: p.y, z: p.z });
        else if (Math.abs(p.x) > TABLE_HALF_W - SIDE_GAP_W - 0.3) onSideLost(p);
      }
      wonCoins.delete(c);
      world.removeRigidBody(c);
      coins.splice(i, 1);
    }
  }
}

// 最初に並べたコインを、プッシャーを動かして落ち着かせる（先に計算しておく）
for (let i = 0; i < WARMUP_STEPS; i++) stepPhysics();
warmingUp = false;
launchers = [new Launcher(0), new Launcher(1)];
document.getElementById("loading")?.remove();

// 開発中だけ、ブラウザーのコンソールから状態を調べられるようにする
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__battle = {
    // トーナメント表の演出を sec 秒進める（画面の更新が止まりがちな環境で確かめるため）
    bracket: (sec: number) => {
      for (let t = 0; t < sec; t += 0.05) advanceBracket(0.05);
    },
    skipBracket,
    stats,
    // 演出を直接起こす（確かめるため）
    fx: {
      spill: (side: 0 | 1, n: number) => spillFrom(side, n),
      rushMedal: () => onBonusWon(BONUS_KINDS.find((k) => k.id === "rush")!, { x: 0, y: -1, z: FRONT_Z + 0.5 }),
      bonus: (id: string) => onBonusWon(BONUS_KINDS.find((k) => k.id === id)!, { x: 0, y: -1, z: FRONT_Z + 0.5 }),
      coinRush: () => {
        payoutLeft += RUSH_COINS;
        rushLeft = RUSH_TIME;
      },
      bigHit: (n: number) => showBigHit(n),
      turnResult: (side: 0 | 1, dmg: number) => showTurnResult(side, dmg, 9, 4),
      sideLost: (x: number, z: number) => onSideLost({ x, z }),
    },
    // 調整用：結果の画面を出さずに、同じ相手ともう 1 試合する
    rematch: () => {
      dialogEl.classList.remove("on");
      stats.put = [0, 0];
      stats.won = [0, 0];
      stats.maxCombo = [0, 0];
      stats.side = [0, 0];
      stats.skill = [0, 0];
      startMatch(fighters[1].char);
    },
    aim: (deg: number) => launchers[0].setAim(THREE.MathUtils.degToRad(deg)),
    world,
    coins,
    get fighters() {
      return fighters;
    },
    get tour() {
      return tour;
    },
    state: () => ({ phase, half, turn: turnNumber(), owner, drops, maxDrops, combo, turnLeft, phaseTime, quietTime, coins: coins.length, payoutLeft, pendingHits, turnCoins: turnCoins.length, rushLeft, rushDrop }),
    /** 指定した秒数だけ、ゲームの進行（物理・CPU・ターン）を一気に進める */
    run: (sec: number) => {
      for (let t = 0; t < sec; t += STEP) {
        if (phase === "over" || phase === "bracket" || phase === "select") break;
        updateCpu(STEP);
        updatePhase(STEP);
        stepPhysics();
        launchFallTrails();
        gainTrails.update(STEP);
        screen.update(STEP);
        updateCamera(STEP);
      }
    },
    drop: () => requestDrop(0),
    endInput: () => finishInput("end"),
    skill: () => useSkill(0),
    setSp: (side: 0 | 1, n: number) => (fighters[side].sp = n),
    setHp: (side: 0 | 1, n: number) => {
      fighters[side].hp = n;
      screen.setHp(side, n);
    },
    damage: (side: 0 | 1, n: number) => applyDamage(side, n),
    setHand: (side: 0 | 1, n: number) => (fighters[side].hand = n),
    renderNow: () => frame(last + 1000 / 60),
    // スクリーンに映している絵（確かめるため）
    screenCanvas: () => screen.texture.image as HTMLCanvasElement,
  };
}

// ---------------------------------------------------------------
// 毎フレームの処理
// ---------------------------------------------------------------
const tmpMat = new THREE.Matrix4();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const one = new THREE.Vector3(1, 1, 1);
let acc = 0;
let last = performance.now();

function frame(now: number): void {
  // 時刻が戻ったとき（確認用の renderNow のあとなど）に、経過時間が負にならないようにする
  const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
  last = now;
  // キャラ選択とトーナメント表の間は、物理を止める
  const running = phase !== "select" && phase !== "bracket" && !paused;
  if (running) {
    applyKeyTurn(dt);
    updateCpu(dt);
    updatePhase(dt);
    acc += dt;
  }
  const animDt = running ? dt : 0;
  let steps = 0;
  while (acc >= STEP * 0.8 && steps < MAX_STEPS_PER_FRAME) {
    stepPhysics();
    acc -= STEP;
    steps++;
  }
  if (steps === MAX_STEPS_PER_FRAME) acc = 0;

  const pp = pusherBody.translation();
  pusherMesh.position.set(pp.x, pp.y, pp.z);
  for (const b of bonusItems) b.syncMesh();
  for (const l of launchers) l.syncMesh();
  for (let i = 0; i < coins.length; i++) {
    const t = coins[i].translation();
    const r = coins[i].rotation();
    tmpPos.set(t.x, t.y, t.z);
    tmpQuat.set(r.x, r.y, r.z, r.w);
    tmpMat.compose(tmpPos, tmpQuat, one);
    coinMesh.setMatrixAt(i, tmpMat);
  }
  coinMesh.count = coins.length;
  coinMesh.instanceMatrix.needsUpdate = true;

  updateCamera(animDt);
  if (screen) {
    launchFallTrails();
    screen.update(animDt);
    updateUi();
    updateOrderBar(dt);
  }
  gainTrails.update(animDt);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ?battle&char=panda のようにキャラが決まっていれば（「同じキャラでもう一度」のとき）、選択を飛ばしてトーナメント表から始める
const presetChar = urlParams.get("char") as CharId | null;
if (presetChar && CHAR_IDS.includes(presetChar)) {
  createTournament(presetChar);
  showBracket();
} else showCharSelect();
requestAnimationFrame(frame);
