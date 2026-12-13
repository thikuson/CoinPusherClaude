import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import {
  playBallRelease,
  playChecker,
  playClink,
  playFanfare,
  playJackpot,
  playSweep,
  setAudioPaused,
  setSoundSettings,
  playThunk,
  playWin,
  unlockAudio,
} from "./sound";
import { createCoinMaterials } from "./coinTexture";
import { PAYOUTS, STOCK_MAX, SYMBOL_NAMES, SlotScreen } from "./slot";
import { JackpotBowl, type Pocket } from "./jackpot";
import { GainTrails, type ScreenPoint } from "./gainTrails";
import { createFullscreenButton } from "./fullscreen";
import { acceptsBoardPointer, createTouchPad, usesTouchPad } from "./touchPad";

// 動作モード（URL の末尾で切り替える）
//   ?debug：数字キーで効果をすぐに起こす（1：777、2：ゴールドラッシュ、3：ビッグウェーブ、4：ゴッド・ストーム）
//   ?demo ：投入機の向きとコインの投入を自動で行う（操作は受け付けない）
const urlParams = new URLSearchParams(location.search);
const DEBUG_MODE = urlParams.has("debug");
const DEMO_MODE = urlParams.has("demo");

// ---------------------------------------------------------------
// 台の寸法など（単位はゲーム内の長さ。コインの直径がおよそ 1）
// ---------------------------------------------------------------
// 台の横幅の半分。以前の 7 から、左右それぞれコイン 1 枚分（直径 0.84）狭めてある
// （台が広いと押し出すのに多くのコインが要り、はじめから遊ぶとコンティニューが必要になりやすかったため）
const TABLE_HALF_W = 7 - 0.84;
const FRONT_Z = 5.2; // 台の手前の端（ここから落ちると受け皿へ）。下の段にコインを多く蓄えられるよう、縦に長めにしてある
const PUSHER_TOP = 0.8; // プッシャー上面の高さ
// プッシャーの下面の高さ。台の上面（y = 0）より下まで伸ばして、プッシャーと台の間にすき間を作らない
// （プログラムで動かす物体は台とはぶつからないので、台に食い込ませておける）。
// こうすると、プッシャーの前に押し付けられたコインが、プッシャーの下へ入り込まない
const PUSHER_BOTTOM = -0.3;
const PUSHER_CENTER_Y = (PUSHER_TOP + PUSHER_BOTTOM) / 2;
const PUSHER_HALF_H = (PUSHER_TOP - PUSHER_BOTTOM) / 2;
const PUSHER_HALF_D = 4; // プッシャーの奥行きの半分
const PUSHER_FRONT_MIN = -2.4; // プッシャー前面の位置（いちばん奥）
const PUSHER_FRONT_MAX = -0.4; // プッシャー前面の位置（いちばん手前）
// クリア後のエンドレスで、台がいちばん厳しくなったときのプッシャー前面のいちばん手前の位置
// （押し出す距離が 2.0 から 1.4 に縮み、押し出せるコインが減る）
const PUSHER_FRONT_MAX_HARD = -1.0;
const PUSHER_PERIOD_START = 3.2; // プッシャーが 1 往復する秒数（ステージ 1）
const PUSHER_PERIOD_END = 2.6; // プッシャーが 1 往復する秒数（最終ステージ。少しずつ速くなる）
const WALL_Z = -6; // 奥の壁の前面（プッシャー上のコインをせき止める）
const WALL_TOP = 6.6; // 奥の壁の上端（スクリーンを付けるので高くし、コインが裏へ飛び越えないようにする）
const WALL_RESTITUTION = 0.55; // 奥の壁の跳ね返りの強さ（壁に当たった感を出す）
const COIN_R = 0.42; // コインの半径
const COIN_H = 0.08; // コインの厚さ
const MAX_COINS = 1000; // 同時に存在できるコインの上限
// 物理演算の 1 ステップの時間。コインが 1000 枚あっても軽く動くよう、描画 1 回につき 1 ステップにする
// （以前は 1/120 で 2 ステップずつ計算していたが、枚数が多いと処理が追いつかなかった）
const STEP = 1 / 60;
const MAX_STEPS_PER_FRAME = 3; // 1 回の描画で追いつきのために計算するステップの上限
const START_CREDIT = DEMO_MODE ? 300 : 100; // 最初の手持ち枚数（デモモードは長く見られるよう多めにする。下の段を長くした分、台が埋まるまでに多くのコインが要るので 300 枚にする）

// チェッカー（台の手前の落ち口の中央。ここを通って受け皿に落ちたコインでポイントがたまる）
const CHECKER_HALF_W_START = 0.9; // チェッカーの横幅の半分（ステージ 1）
const CHECKER_HALF_W_END = 1.4; // チェッカーの横幅の半分（最終ステージ。少しずつ広がる）
const CHECKER_POINTS = 5; // スロットを 1 回回すのに必要なポイント

// サイド落ち（下の段の左右の端にある落とし口。ここから落ちたコインは獲得にならない）
// 落とし口は長方形で、斜めになった左右の壁に沿うように傾けて置く
const SIDE_GAP_W = 1.0; // 落とし口の幅（壁から内側へ。コインの直径の 1.2 倍ほど。台の横幅を狭めた分、サイド落ちが増えすぎないよう狭くする）
const SIDE_GAP_Z0 = 1.4; // 落とし口の奥の端のおおよその位置（壁の上での z。短くした分、真ん中の位置が変わらないよう少し手前にずらす）
const SIDE_GAP_LEN = 2.4; // 落とし口の長さ（壁に沿った向き。台の横幅を狭めた分、サイド落ちが増えすぎないよう短くする）

// ボーナス物（下の段に置いてある宝箱・ボール・フィギュア・コインの束）
const CHEST_HALF: [number, number, number] = [0.6, 0.32, 0.4]; // 宝箱の大きさ（半分）
const BALL_R = 0.45; // ボールの半径
const FIGURE_R = 0.32; // フィギュアの半径（円柱として扱う）
const FIGURE_HALF_H = 0.55; // フィギュアの高さの半分
const BUNDLE_COUNT = 10; // コインの束の枚数（獲得するとこの枚数が払い出される）
const BUNDLE_HALF_H = (BUNDLE_COUNT * COIN_H) / 2; // コインの束の高さの半分
// 最初に置くボーナス物（コインの束 1 つだけ）の位置
const BONUS_START = { x: -0.8, z: 1.2 };
const BONUS_RESPAWN = 4; // 獲得してから、払い出し口から代わりが出てくるまでの秒数
const MAX_BONUS_ITEMS = 16; // ゴールドラッシュで増えるボーナス物の上限（物理演算が重くならないようにする）

// ゴールドラッシュ（一掃。手持ちのコインを使って、上の段のコインを下の段へ押し出す）
const SWEEP_BASE_COST = 500; // ゴールドラッシュに必要な枚数（n 回目は n 倍になる）
const SWEEP_SPEED = 2.2; // ゴールドラッシュのバーが進む速さ（1 秒あたり）
const SWEEP_FADE = 0.4; // バーが現れる・消えるのにかかる秒数
const SWEEP_HALF: [number, number, number] = [TABLE_HALF_W - 0.05, 0.3, 0.12]; // バーの大きさ（半分）
const SWEEP_START_Z = WALL_Z + SWEEP_HALF[2] + 0.02; // バーが現れる位置（奥の壁の前）
const SWEEP_END_Z = PUSHER_FRONT_MAX + 0.3; // バーが止まる位置（プッシャーがいちばん手前に来たときの前面より先）

// JP（ジャックポット）
const JP_BASE = 150; // JP の最初の枚数（JP が出たらこの枚数に戻る。ステージが上がると増える）
const JP_BASE_PER_STAGE = 30; // ステージが 1 つ上がるごとに増える JP の最初の枚数（LEVEL 10 で 420 枚。払い出しと同じく最初の 2.8 倍）

// ステージ：ゴールドラッシュ（一掃）でレベルが上がるたびに、台が少しずつ変化する。
// LEVEL 10 でクリア。そこで台は最終ステージ（金色）になる
const CLEAR_LEVEL = 10;
const STAGE_MAX = CLEAR_LEVEL - 1; // 最終ステージの段数（LEVEL 1 = 0 … LEVEL 10 = 9）
// クリア後（エンドレス）は、レベルが上がるたびに台が厳しくなる。この段数（LEVEL 20）でいちばん厳しくなる
const HARD_MAX = 10;

// フィーバー：777 がそろったときと JP が出たときに始まる特別な時間
const FEVER_TIME = 30; // 1 回のフィーバーの秒数（続けて起きたら延長する）
const FEVER_MAX = 60; // フィーバーの残り時間の上限
const FEVER_MULTIPLIER = 2; // フィーバー中の払い出しの倍率

// 特別なボーナス物（王冠）：777 がこの回数そろうと、1 つだけ現れる
const SPECIAL_UNLOCK_SEVENS = 3;
const CROWN_R = 0.48; // 王冠の半径（円柱として扱う）
const CROWN_HALF_H = 0.32; // 王冠の高さの半分
const JP_PER_COIN = 1 / 3; // コインを 1 枚投入するごとに JP に積み立てる枚数

// いまのプッシャー前面のいちばん手前の位置。エンドレスで台が厳しくなると奥へ下がる
// （急に変えるとプッシャーが飛んでコインがはじかれるので、目標の位置へ少しずつ近づける）
let pusherFrontMax = PUSHER_FRONT_MAX;
let pusherFrontMaxTarget = PUSHER_FRONT_MAX;
const PUSHER_REACH_SPEED = 0.1; // 押し出す位置を動かす速さ（1 秒あたり）

/**
 * プッシャー前面の z 座標
 * @param phase 往復の進み具合（0〜1 で 1 往復）。ステージで速さが変わっても動きが飛ばないよう、時刻ではなく進み具合で表す
 */
function pusherFrontZ(phase: number): number {
  const mid = (PUSHER_FRONT_MIN + pusherFrontMax) / 2;
  const amp = (pusherFrontMax - PUSHER_FRONT_MIN) / 2;
  return mid - amp * Math.cos(2 * Math.PI * phase);
}

await RAPIER.init();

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
scene.background = new THREE.Color(0x1a1420);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

// 正面の斜め上から見下ろすカメラ
const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
// ふだんのカメラの位置と注視点（JP 抽選中は皿の方へ寄せる。updateCamera を参照）
// （台の横幅を狭めた分、少し近づけて台を大きく見せる）
const CAM_NORMAL = { position: new THREE.Vector3(0, 15.2, 22), target: new THREE.Vector3(0, 1.85, -1.5) };
camera.position.copy(CAM_NORMAL.position);
camera.lookAt(CAM_NORMAL.target);

// 横に狭い画面（スマホの縦向きなど）でも台の左右（投入機を含む）が切れないよう、
// 横方向の見える範囲がこれより狭くならないように、縦の画角を広げる（値は画角の半分の tan）
const CAM_MIN_HALF_TAN_X = 0.34;
const CAM_BASE_FOV = 45;
/** 画面の縦横比に合わせて、カメラの画角を決める */
function fitCamera(): void {
  const aspect = window.innerWidth / window.innerHeight;
  const baseTan = Math.tan(THREE.MathUtils.degToRad(CAM_BASE_FOV / 2));
  const tanY = Math.max(baseTan, CAM_MIN_HALF_TAN_X / aspect);
  camera.aspect = aspect;
  camera.fov = THREE.MathUtils.radToDeg(Math.atan(tanY) * 2);
  camera.updateProjectionMatrix();
}
fitCamera();

scene.add(new THREE.HemisphereLight(0xfff4e0, 0x302040, 0.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(3, 12, 6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -10;
sun.shadow.camera.right = 10;
sun.shadow.camera.top = 10;
sun.shadow.camera.bottom = -8;
sun.shadow.bias = -0.0005;
scene.add(sun);

window.addEventListener("resize", () => {
  fitCamera();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------------------------------------------------------------
// 物理世界の準備
// ---------------------------------------------------------------
// 重力は現実より強めにして、コインの動きをきびきびさせる
const world = new RAPIER.World({ x: 0, y: -30, z: 0 });
world.timestep = STEP;
// 衝突の計算の繰り返し回数（標準は 4）。2 にしても積み重なりの見た目はほぼ変わらず、処理が約 25% 軽くなる
world.integrationParameters.numSolverIterations = 2;
const eventQueue = new RAPIER.EventQueue(true);

/** 動かない箱（台・壁）を物理と描画の両方に追加する */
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
      // コイン側の値と平均せず、大きい方の跳ね返りを使う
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

const tableMat = new THREE.MeshStandardMaterial({ color: 0x8a90a8, metalness: 0.6, roughness: 0.35 });
const frameMat = new THREE.MeshStandardMaterial({ color: 0x5a1f2e, metalness: 0.3, roughness: 0.5 });
const frameMatDouble = frameMat.clone();
frameMatDouble.side = THREE.DoubleSide;
const glassMat = new THREE.MeshStandardMaterial({
  color: 0xaaccff,
  metalness: 0.1,
  roughness: 0.05,
  transparent: true,
  opacity: 0.12,
  depthWrite: false,
});
const pusherMat = new THREE.MeshStandardMaterial({ color: 0xd8dce8, metalness: 0.9, roughness: 0.2 });

// ---------------------------------------------------------------
// 下の段の形：上から見て、プッシャーの前（TAPER_Z0）から手前の端へ向かって、
// 左右の壁が外側から内側へ少しずつ寄る（＼ ／ の形。払い出し口へ向かって絞る）。
// サイドの落とし口は長方形のまま、壁の傾きに合わせて回して置く
// ---------------------------------------------------------------
const TAPER_Z0 = PUSHER_FRONT_MAX; // 壁が内側へ寄り始める位置（プッシャーが届くいちばん手前）
const TAPER_IN = 1.5; // 手前の端で、壁が内側へ寄る量（片側。角度はおよそ 15 度）
const TAPER_RUN = FRONT_Z - TAPER_Z0; // 斜めの壁の奥行き
const TAPER_LEN = Math.hypot(TAPER_IN, TAPER_RUN); // 斜めの壁の長さ
const TAPER_ANGLE = Math.atan2(TAPER_IN, TAPER_RUN); // 斜めの壁の傾き（z 軸からの角度）
// 右側の壁に沿った向き（手前へ進む向き）と、壁から台の内側へ向かう向き（x, z）。左側は x の符号を反対にする
const WALL_DIR = { x: -TAPER_IN / TAPER_LEN, z: TAPER_RUN / TAPER_LEN };
const WALL_IN = { x: -TAPER_RUN / TAPER_LEN, z: -TAPER_IN / TAPER_LEN };
// 落とし口の位置（斜めの壁の始まりから、壁に沿って測った距離）
const GAP_U0 = (SIDE_GAP_Z0 - TAPER_Z0) / Math.cos(TAPER_ANGLE);
const GAP_U1 = GAP_U0 + SIDE_GAP_LEN;

/** 奥行き z の位置での、下の段の壁の x 座標（右側。左側は符号を反対にする） */
function wallX(z: number): number {
  const t = THREE.MathUtils.clamp((z - TAPER_Z0) / TAPER_RUN, 0, 1);
  return TABLE_HALF_W - TAPER_IN * t;
}

/** 落とし口の内側の縁（壁と平行な線）の、奥行き z での x 座標（右側）。台の範囲の外まで直線をのばして使う */
function gapInnerX(z: number): number {
  return TABLE_HALF_W - (TAPER_IN * (z - TAPER_Z0)) / TAPER_RUN - SIDE_GAP_W / Math.cos(TAPER_ANGLE);
}

/** 壁に沿った距離 u、壁から内側への距離 w の点の (x, z)。s = 1 で右側、-1 で左側 */
function wallPoint(s: number, u: number, w: number): [number, number] {
  const x = TABLE_HALF_W + WALL_DIR.x * u + WALL_IN.x * w;
  const z = TAPER_Z0 + WALL_DIR.z * u + WALL_IN.z * w;
  return [s * x, z];
}

/** (x, z) を、右側の壁に沿った座標（u = 壁に沿った距離、w = 壁から内側への距離）に直す */
function toWallFrame(x: number, z: number): { u: number; w: number } {
  const dx = Math.abs(x) - TABLE_HALF_W;
  const dz = z - TAPER_Z0;
  return { u: dx * WALL_DIR.x + dz * WALL_DIR.z, w: dx * WALL_IN.x + dz * WALL_IN.z };
}

/** (x, z) がサイドの落とし口の上か（margin だけ広げて判断する） */
function overSideGap(x: number, z: number, margin = 0): boolean {
  const { u, w } = toWallFrame(x, z);
  return u > GAP_U0 - margin && u < GAP_U1 + margin && w < SIDE_GAP_W + margin;
}

/** 平らな多角形（x, z の点の並び）を、厚さ 1 の台の部品として物理に追加する（上面が y = 0） */
function addTableSlab(points: [number, number][]): void {
  const verts: number[] = [];
  for (const [x, z] of points) verts.push(x, 0, z, x, -1, z);
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(verts))!;
  world.createCollider(
    desc.setFriction(0.3).setRestitution(0.1).setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max),
    body,
  );
}

/** 平らな多角形（x, z の点の並び）の、y の高さに置く板の形を作る */
function flatShapeGeometry(outline: [number, number][], holes: [number, number][][] = [], depth = 0): THREE.BufferGeometry {
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, z)));
  for (const h of holes) shape.holes.push(new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, z))));
  // 形は (x, z) の平面で作り、x 軸まわりに回して、上面を y = 0 にそろえる
  const geo = depth > 0 ? new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }) : new THREE.ShapeGeometry(shape);
  geo.rotateX(Math.PI / 2);
  return geo;
}

/** 右側の落とし口の四すみ（奥の外・奥の内・手前の内・手前の外）。s = -1 で左側 */
function sideGapCorners(s: number): [number, number][] {
  return [
    wallPoint(s, GAP_U0, 0),
    wallPoint(s, GAP_U0, SIDE_GAP_W),
    wallPoint(s, GAP_U1, SIDE_GAP_W),
    wallPoint(s, GAP_U1, 0),
  ];
}

/** 落とし口の真ん中の (x, z) */
function sideGapCenter(s: number): [number, number] {
  return wallPoint(s, (GAP_U0 + GAP_U1) / 2, SIDE_GAP_W / 2);
}

/** 傾いた落とし口に合わせて、y 軸まわりに回す角度（右側は手前ほど内側へ向く） */
function sideGapYaw(s: number): number {
  return -s * TAPER_ANGLE;
}

// フィーバー中に落とし口をふさぐふた。
// 台の外側（ガラスの壁の下）にしまってあり、フィーバーが始まると外側から内側へ滑り出て落とし口を閉じ、
// 終わると内側から外側へ滑って開く（壁に直角な向きに動く）。
// 当たり判定は落とし口と同じ大きさの傾いた箱で、見た目は落とし口と同じ形の板を、壁より外側を切り取って見せる
const COVER_MOVE_TIME = 0.6; // ふたが開け閉めにかかる秒数
const COVER_OPEN_SHIFT = SIDE_GAP_W + 0.05; // 開いたときに、壁の外側へずらす量
const sideCovers: { body: RAPIER.RigidBody; mesh: THREE.Mesh; side: number }[] = [];
let coverClose = 0; // ふたの閉まり具合（0 = 開いている、1 = 閉じている）
const feverCoverColor = new THREE.Color(0xff60c0);

/** 閉まり具合 k（0〜1）のときの、ふたの中心の (x, z)（s は左右の向き） */
function coverPos(s: number, k: number): { x: number; z: number } {
  const [cx, cz] = sideGapCenter(s);
  const out = COVER_OPEN_SHIFT * (1 - k); // 壁の外側へのずれ
  return { x: cx - s * WALL_IN.x * out, z: cz - WALL_IN.z * out };
}

/** ふたを開け閉めする（物理の 1 ステップごと）。フィーバー中は閉じ、終わったら開く */
function stepCovers(): void {
  // フィーバー中と、ビッグウェーブ・全段一掃の間は閉じる
  const target = feverLeft > 0 || wave || grandActive ? 1 : 0;
  if (coverClose === target) return;
  const d = STEP / COVER_MOVE_TIME;
  coverClose = target > coverClose ? Math.min(1, coverClose + d) : Math.max(0, coverClose - d);
  const k = coverClose * coverClose * (3 - 2 * coverClose); // 動き始めと終わりをなめらかにする
  for (const c of sideCovers) {
    const p = coverPos(c.side, k);
    c.body.setNextKinematicTranslation({ x: p.x, y: c.body.translation().y, z: p.z });
  }
}

/** ふたの見た目を物理に合わせる（毎フレーム）。壁より外側の部分は切り取られて見えない */
function syncCovers(): void {
  for (const c of sideCovers) {
    const t = c.body.translation();
    const closed = coverPos(c.side, 1);
    const dx = t.x - closed.x;
    const dz = t.z - closed.z;
    c.mesh.visible = Math.hypot(dx, dz) < SIDE_GAP_W;
    c.mesh.position.x = dx;
    c.mesh.position.z = dz;
  }
}

// 台（上面が y = 0。奥はプッシャーの下まで伸ばす）。
// プッシャーより奥は左右いっぱいの幅で、手前は壁に合わせて少しずつ狭くなる。
// 左右の端の手前寄りには、サイド落ちの落とし口を空けておく
const TABLE_BACK_Z = FRONT_Z - 16;
renderer.localClippingEnabled = true; // ふたの見た目を壁で切り取るため
addStaticBox([TABLE_HALF_W, 0.5, (TAPER_Z0 - TABLE_BACK_Z) / 2], [0, -0.5, (TAPER_Z0 + TABLE_BACK_Z) / 2], tableMat);
{
  // 物理：落とし口をよけて、凸な部品に分けて作る（部品どうしは重なってもよい）。
  // ・真ん中：左右の落とし口の内側の縁にはさまれた台形
  // ・左右それぞれ：壁と落とし口の内側の縁の間のうち、落とし口より奥の部分と、手前の部分
  addTableSlab([
    [-gapInnerX(TAPER_Z0), TAPER_Z0],
    [gapInnerX(TAPER_Z0), TAPER_Z0],
    [gapInnerX(FRONT_Z), FRONT_Z],
    [-gapInnerX(FRONT_Z), FRONT_Z],
  ]);
  for (const s of [-1, 1]) {
    addTableSlab([
      [s * wallX(TAPER_Z0), TAPER_Z0],
      [s * gapInnerX(TAPER_Z0), TAPER_Z0],
      wallPoint(s, GAP_U0, SIDE_GAP_W),
      wallPoint(s, GAP_U0, 0),
    ]);
    addTableSlab([
      wallPoint(s, GAP_U1, 0),
      wallPoint(s, GAP_U1, SIDE_GAP_W),
      [s * gapInnerX(FRONT_Z), FRONT_Z],
      [s * wallX(FRONT_Z), FRONT_Z],
    ]);
  }
  // 見た目：台形の板の左右の縁を、落とし口の形に切り欠いたもの
  // （落とし口は台の縁に接しているので、穴としてではなく外周の形に含めて作る）
  const [r0, r1, r2, r3] = sideGapCorners(1); // 奥の外・奥の内・手前の内・手前の外
  const [l0, l1, l2, l3] = sideGapCorners(-1);
  const outline: [number, number][] = [
    [-wallX(TAPER_Z0), TAPER_Z0],
    [wallX(TAPER_Z0), TAPER_Z0],
    r0, r1, r2, r3,
    [wallX(FRONT_Z), FRONT_Z],
    [-wallX(FRONT_Z), FRONT_Z],
    l3, l2, l1, l0,
  ];
  const top = new THREE.Mesh(flatShapeGeometry(outline, [], 1), tableMat);
  top.receiveShadow = true;
  scene.add(top);
  // 斜めの壁より外側の三角形の部分は、台とは別の色（台の枠の色）でふさいで、絞った形がわかるようにする
  for (const s of [-1, 1]) {
    const fill = new THREE.Mesh(
      flatShapeGeometry(
        [
          [s * TABLE_HALF_W, TAPER_Z0],
          [s * (TABLE_HALF_W + 0.4), TAPER_Z0],
          [s * (TABLE_HALF_W + 0.4), FRONT_Z],
          [s * wallX(FRONT_Z), FRONT_Z],
        ],
        [],
        1,
      ),
      frameMatDouble, // 左右で点の並びの向きが逆になるので、両面を描く材質にする
    );
    fill.position.y = 0.02;
    scene.add(fill);
  }

  const pitMat = new THREE.MeshStandardMaterial({ color: 0x0c0810, side: THREE.DoubleSide });
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0xffc020, emissive: 0x804000, roughness: 0.5 });
  for (const s of [-1, 1]) {
    // 落とし口の中の暗い底（見た目だけ）
    const pit = new THREE.Mesh(flatShapeGeometry(sideGapCorners(s)), pitMat);
    pit.position.y = -1.0;
    scene.add(pit);
    // フィーバー中だけ落とし口をふさぐふた（プログラムで動かす板）。
    // 落ちている途中のコインに重ならないよう、台の上面のすぐ下に薄く置く
    const yaw = sideGapYaw(s);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const open = coverPos(s, 0);
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(open.x, -0.05, open.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(SIDE_GAP_W / 2, 0.05, SIDE_GAP_LEN / 2).setFriction(0.3),
      body,
    );
    // 見た目は落とし口と同じ形の板。壁より外へ出た部分は切り取る（壁の線を境に、内側だけを描く）
    const p0 = new THREE.Vector3(s * wallX(TAPER_Z0), 0, TAPER_Z0);
    const normal = new THREE.Vector3(s * WALL_IN.x, 0, WALL_IN.z);
    const coverMat = new THREE.MeshBasicMaterial({
      color: feverCoverColor,
      transparent: true,
      opacity: 0.8,
      toneMapped: false,
      side: THREE.DoubleSide,
      clippingPlanes: [new THREE.Plane().setFromNormalAndCoplanarPoint(normal, p0)],
    });
    const coverMesh = new THREE.Mesh(flatShapeGeometry(sideGapCorners(s)), coverMat);
    coverMesh.position.y = 0.005;
    coverMesh.visible = false;
    scene.add(coverMesh);
    sideCovers.push({ body, mesh: coverMesh, side: s });
    // 落とし口の奥と手前のふちの黄色い線（見た目だけ。落とし口と同じ向きに傾ける）
    for (const u of [GAP_U0 - 0.04, GAP_U1 + 0.04]) {
      const [x, z] = wallPoint(s, u, SIDE_GAP_W / 2);
      const line = new THREE.Mesh(new THREE.BoxGeometry(SIDE_GAP_W, 0.01, 0.08), stripeMat);
      line.position.set(x, 0.005, z);
      line.rotation.y = yaw;
      scene.add(line);
    }
  }
}
// 左右の壁（透明なガラス）。プッシャーより奥はまっすぐで、手前は内側へ斜めに寄る
for (const side of [-1, 1]) {
  addStaticBox(
    [0.2, 3, (TAPER_Z0 - TABLE_BACK_Z) / 2],
    [side * (TABLE_HALF_W + 0.2), 2.5, (TAPER_Z0 + TABLE_BACK_Z) / 2],
    glassMat,
    0.1,
  );
  // y 軸まわりに回して、手前ほど内側へ寄る向きにする（右側は右回り、左側は左回り）
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), sideGapYaw(side));
  // 壁の厚みの分だけ、台の外側へずらす
  const outward = new THREE.Vector3(-side * WALL_IN.x, 0, -WALL_IN.z).multiplyScalar(0.2);
  const center = new THREE.Vector3(side * (wallX(TAPER_Z0) + wallX(FRONT_Z)) / 2, 2.5, (TAPER_Z0 + FRONT_Z) / 2).add(outward);
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.fixed().setTranslation(center.x, center.y, center.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
  );
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.2, 3, TAPER_LEN / 2).setFriction(0.1), body);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 6, TAPER_LEN), glassMat);
  mesh.position.copy(center);
  mesh.quaternion.copy(q);
  scene.add(mesh);
}
// 奥の壁：プッシャーはこの壁を突き抜けて前後に動く（プログラムで動かす物体は、動かない物体とは
// ぶつからないので、壁の下の端をプッシャーの中まで下げておける）。
// 壁とプッシャーの上面の間にすき間を作らないことで、勢いよく当たったコインが壁の下へ
// 吸い込まれず、必ず壁の手前に残るようにする。
// コインが当たったときに跳ね返り、音が鳴るようにする
const wallBottom = PUSHER_TOP - 0.3;
const wallHalfH = (WALL_TOP - wallBottom) / 2;
const backWallCollider = addStaticBox(
  [TABLE_HALF_W, wallHalfH, 0.2],
  [0, wallBottom + wallHalfH, WALL_Z - 0.2],
  frameMat,
  0.1,
  WALL_RESTITUTION,
);

// チェッカー：台の手前の落ち口の中央部分。左右を金色の仕切りで区切ってあり、
// この間を通って受け皿に落ちたコインはポイントになる（獲得枚数にも普通に数える）。
// 仕切りは受け皿へ落ちる途中のコインを左右に分ける、実体のある板にしてある
// ステージが上がると幅が広がるので、仕切りと看板は後から動かせるよう覚えておく
const checkerSignMat = new THREE.MeshBasicMaterial({ toneMapped: false });
let checkerHalfW = CHECKER_HALF_W_START;
const checkerDividers: { collider: RAPIER.Collider; mesh: THREE.Mesh; side: number }[] = [];
let checkerEdge: THREE.Mesh;
// 台の手前の縁の色（開いているときは水色、ツメが閉じているときは暗い赤）
const checkerEdgeMat = new THREE.MeshStandardMaterial({ color: 0x40e0ff, emissive: 0x106070, roughness: 0.4 });
const EDGE_OPEN_COLOR = new THREE.Color(0x40e0ff);
const EDGE_OPEN_EMISSIVE = new THREE.Color(0x106070);
const EDGE_CLOSED_COLOR = new THREE.Color(0x602030);
const EDGE_CLOSED_EMISSIVE = new THREE.Color(0x200008);
let checkerSign: THREE.Mesh;
{
  const gold = new THREE.MeshStandardMaterial({ color: 0xffd060, metalness: 0.9, roughness: 0.25 });
  for (const s of [-1, 1]) {
    const collider = addStaticBox([0.03, 0.85, 0.3], [s * checkerHalfW, -0.95, FRONT_Z + 0.32], null, 0.1);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.7, 0.6), gold);
    mesh.position.set(s * checkerHalfW, -0.95, FRONT_Z + 0.32);
    mesh.castShadow = true;
    scene.add(mesh);
    checkerDividers.push({ collider, mesh, side: s });
  }
  // 台の手前の縁の、チェッカーの部分に色を付ける（見た目だけ）
  const edge = new THREE.Mesh(
    new THREE.BoxGeometry(CHECKER_HALF_W_START * 2, 0.01, 0.25),
    checkerEdgeMat,
  );
  edge.position.set(0, 0.005, FRONT_Z - 0.13);
  scene.add(edge);
  checkerEdge = edge;
  // 台の前面に「CHECK」の看板（通過すると点滅する）
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#101040";
  g.fillRect(0, 0, 256, 64);
  g.strokeStyle = "#ffd060";
  g.lineWidth = 4;
  g.strokeRect(2, 2, 252, 60);
  g.fillStyle = "#40e0ff";
  g.font = "900 40px Arial Black, Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("▼CHECK▼", 128, 34);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  checkerSignMat.map = tex;
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(CHECKER_HALF_W_START * 2 - 0.2, 0.55), checkerSignMat);
  sign.position.set(0, -0.5, FRONT_Z + 0.005);
  scene.add(sign);
  checkerSign = sign;
}

/** チェッカーの幅を変える（仕切りの位置・縁の色・看板の大きさを合わせる） */
function setCheckerWidth(halfW: number): void {
  checkerHalfW = halfW;
  for (const d of checkerDividers) {
    d.collider.parent()!.setTranslation({ x: d.side * halfW, y: -0.95, z: FRONT_Z + 0.32 }, true);
    d.mesh.position.x = d.side * halfW;
  }
  checkerEdge.scale.x = halfW / CHECKER_HALF_W_START;
  checkerSign.scale.x = (halfW * 2 - 0.2) / (CHECKER_HALF_W_START * 2 - 0.2);
}
let checkerFlash = 0; // チェッカーの看板を光らせる残り時間

// ---------------------------------------------------------------
// チェッカーの落ち口の内側とツメ
//   落ち口のうち、チェッカーの部分の奥だけを光る水色にして特別感を出す。
//   スロットの保留が満杯（4）の間は、左右からツメ（扉）が閉じてチェッカーを閉める。
//   閉じている間に落ちたコインは、ふつうの獲得として数える（ポイントにならない）
// ---------------------------------------------------------------
const CHECK_PIT_TOP = -1.0; // 落ち口の内側の上の端（台の前面の下の端）
const CHECK_PIT_BOTTOM = -2.3; // 落ち口の内側の下の端（受け皿の少し上）
const CHECK_GATE_TIME = 0.4; // ツメが開け閉めにかかる秒数
let checkerGate = 0; // ツメの閉まり具合（0 = 開いている、1 = 閉じている）
const checkerPitMat = new THREE.MeshBasicMaterial({ toneMapped: false });
const checkerPit = new THREE.Mesh(new THREE.PlaneGeometry(1, CHECK_PIT_TOP - CHECK_PIT_BOTTOM), checkerPitMat);
const checkSignOpenTex = checkerSignMat.map!;
let checkSignClosedTex: THREE.Texture;
// 光る板の絵。ツメ（扉）は別の板にせず、この絵に描き込む
// （板を前後に重ねると、コインを入れているときなどに前後の判定がちらついて水色が見えることがあるため）
const PIT_TEX_W = 128;
const PIT_TEX_H = 128;
const checkerPitCanvas = document.createElement("canvas");
checkerPitCanvas.width = PIT_TEX_W;
checkerPitCanvas.height = PIT_TEX_H;
const checkerPitTex = new THREE.CanvasTexture(checkerPitCanvas);
checkerPitTex.colorSpace = THREE.SRGBColorSpace;
let checkerPitDrawnK = -1; // 最後に描いたときの扉の閉まり具合

/** 光る板の絵を描く。k は扉の閉まり具合（0 = 開いている、1 = 閉じている） */
function drawCheckerPit(k: number): void {
  const g = checkerPitCanvas.getContext("2d")!;
  const W = PIT_TEX_W;
  const H = PIT_TEX_H;
  // 内側（上が明るく、下へ向かって濃い青になり、横じまが入る）
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, "#80f4ff");
  grad.addColorStop(0.5, "#20a8e0");
  grad.addColorStop(1, "#0a2a70");
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(255, 255, 255, 0.25)";
  for (let y = 6; y < H; y += 16) g.fillRect(0, y, W, 3);
  if (k <= 0) return;
  // 左右の扉（金色の板に縦の溝）。閉じきったときは中央まで隙間なく塗る
  const half = W / 2;
  const w = k >= 1 ? half : Math.round(half * k);
  const door = g.createLinearGradient(0, 0, 0, H);
  door.addColorStop(0, "#d8c080");
  door.addColorStop(1, "#6a5428");
  for (const left of [true, false]) {
    const x0 = left ? 0 : W - w;
    g.fillStyle = door;
    g.fillRect(x0, 0, w, H);
    g.fillStyle = "rgba(60, 40, 10, 0.45)";
    for (let i = 12; i < w; i += 16) g.fillRect(left ? x0 + w - i : x0 + i - 2, 0, 2, H);
    // 扉の先端の縁
    g.fillStyle = "#3a2a10";
    g.fillRect(left ? x0 + w - 2 : x0, 0, 2, H);
  }
}
{
  // 内側の光る板
  drawCheckerPit(0);
  checkerPitDrawnK = 0;
  checkerPitMat.map = checkerPitTex;
  checkerPit.position.set(0, (CHECK_PIT_TOP + CHECK_PIT_BOTTOM) / 2, FRONT_Z - 0.02);
  scene.add(checkerPit);

  // ツメが閉じている間の看板（赤い「CLOSE」）
  const c2 = document.createElement("canvas");
  c2.width = 256;
  c2.height = 64;
  const g2 = c2.getContext("2d")!;
  g2.fillStyle = "#300810";
  g2.fillRect(0, 0, 256, 64);
  g2.strokeStyle = "#a08040";
  g2.lineWidth = 4;
  g2.strokeRect(2, 2, 252, 60);
  g2.fillStyle = "#ff4060";
  g2.font = "900 40px Arial Black, Arial, sans-serif";
  g2.textAlign = "center";
  g2.textBaseline = "middle";
  g2.fillText("CLOSE", 128, 34);
  checkSignClosedTex = new THREE.CanvasTexture(c2);
  checkSignClosedTex.colorSpace = THREE.SRGBColorSpace;
}

/**
 * ツメが閉じているか。保留が満杯（4）になったときと、777 がそろったときに閉じ、
 * 一度閉じたら、保留が 0 になる（JP 抽選も終わる）まで開かない
 */
let checkerLocked = false;

/** チェッカーが開いているか */
function checkerOpen(): boolean {
  return !checkerLocked;
}

/** ツメを閉じる・開くの判断（毎フレーム） */
function updateCheckerLock(): void {
  if (slot.stock >= STOCK_MAX) checkerLocked = true;
  else if (checkerLocked && slot.stock === 0 && !jp.active && jpQueue === 0) checkerLocked = false;
}

/** ツメの動きと、落ち口の内側・看板の見た目を更新する（毎フレーム） */
function updateCheckerGate(dt: number): void {
  updateCheckerLock();
  const target = checkerOpen() ? 0 : 1;
  const d = dt / CHECK_GATE_TIME;
  // 目標と同じときは動かさない（以前は閉じきった状態で毎フレーム少し開いてしまい、すき間がちらついていた）
  if (target > checkerGate) checkerGate = Math.min(1, checkerGate + d);
  else if (target < checkerGate) checkerGate = Math.max(0, checkerGate - d);
  const k = checkerGate * checkerGate * (3 - 2 * checkerGate);
  const hw = checkerHalfW;
  checkerPit.scale.x = hw * 2;
  // 扉は光る板の絵に描き込む（閉まり具合が変わったときだけ描き直す）
  const drawK = Math.round(k * 64) / 64;
  if (drawK !== checkerPitDrawnK) {
    drawCheckerPit(drawK);
    checkerPitDrawnK = drawK;
    checkerPitTex.needsUpdate = true;
  }
  // 台の手前の縁の水色も、閉じている間は暗い赤にする（コインのすき間から水色の線に見えないように）
  checkerEdgeMat.color.lerpColors(EDGE_OPEN_COLOR, EDGE_CLOSED_COLOR, k);
  checkerEdgeMat.emissive.lerpColors(EDGE_OPEN_EMISSIVE, EDGE_CLOSED_EMISSIVE, k);
  const closed = checkerGate > 0.5;
  const tex = closed ? checkSignClosedTex : checkSignOpenTex;
  if (checkerSignMat.map !== tex) {
    checkerSignMat.map = tex;
    checkerSignMat.needsUpdate = true;
  }
  // 通過したときは看板と内側を点滅させ、ふだんは少し暗め
  const flash = checkerFlash > 0 ? (Math.floor(checkerFlash * 10) % 2 ? 2.2 : 0.6) : 0.85;
  checkerSignMat.color.setScalar(closed ? 0.85 : flash);
  checkerPitMat.color.setScalar(!closed && checkerFlash > 0 ? (Math.floor(checkerFlash * 10) % 2 ? 1.6 : 0.9) : 1);
}

// ---------------------------------------------------------------
// 奥の壁のスクリーン・ランプ・払い出し口（見た目だけ。当たり判定は奥の壁が受け持つ）
// ---------------------------------------------------------------
// スクリーンの上の端が払い出し口（ひさし）に隠れて文字が読みにくくならないよう、
// 上の端をひさしから少し離す（横と縦の比は 2:1 のまま）
const SCREEN_W = 7.4; // スクリーンの横幅
const SCREEN_H = 3.7; // スクリーンの高さ
const SCREEN_Y = 3.65; // スクリーンの中心の高さ
const HOOD_BOTTOM = 6.0; // 払い出し口（ひさし）の下面の高さ
const HOOD_DEPTH = 0.55; // 払い出し口が壁から張り出す長さ
const PAYOUT_HALF_W = SCREEN_W / 2 - 0.4; // 払い出しでコインが落ちてくる範囲（x の絶対値）

const slot = new SlotScreen();
slot.checkerNeeded = CHECKER_POINTS;
// スロットの払い出しも、ボーナス物と同じようにゴールドラッシュで増える
slot.payoutBoost = (base) => boosted(base);
{
  // スクリーン本体（光って見えるよう、照明の影響を受けない材質にする）
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(SCREEN_W, SCREEN_H),
    new THREE.MeshBasicMaterial({ map: slot.texture, toneMapped: false }),
  );
  screen.position.set(0, SCREEN_Y, WALL_Z + 0.01);
  scene.add(screen);
  // スクリーンの金色の枠
  const bezelMat = new THREE.MeshStandardMaterial({ color: 0xd4a840, metalness: 0.9, roughness: 0.3 });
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
  // 払い出し口：壁の上部から張り出したひさし。コインはこの下の口から壁沿いに落ちてくる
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

// スクリーンの左右に並ぶランプ（スロットの状態に合わせて光り方を変える）
const LAMP_ROWS = 8;
const lamps: THREE.MeshStandardMaterial[] = [];
{
  const geo = new THREE.SphereGeometry(0.14, 16, 12);
  for (const side of [-1, 1]) {
    for (let i = 0; i < LAMP_ROWS; i++) {
      const mat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffffff, roughness: 0.4 });
      const m = new THREE.Mesh(geo, mat);
      const y = SCREEN_Y - SCREEN_H / 2 + 0.2 + (i * (SCREEN_H - 0.4)) / (LAMP_ROWS - 1);
      m.position.set(side * (SCREEN_W / 2 + 0.6), y, WALL_Z + 0.06);
      scene.add(m);
      lamps.push(mat);
    }
  }
}

/** ランプの光り方を更新する */
function updateLamps(time: number): void {
  const mode = feverLeft > 0 ? "win" : slot.lampMode;
  lamps.forEach((mat, idx) => {
    const i = idx % LAMP_ROWS; // 下から何番目か
    let on: boolean;
    let color: number;
    switch (mode) {
      case "idle": // ゆっくり下から上へ流れる
        on = Math.floor(time * 4 - i) % LAMP_ROWS === 0 || Math.floor(time * 4 - i) % LAMP_ROWS === 1;
        color = 0x40a0ff;
        break;
      case "spin": // 速く流れる
        on = Math.floor(time * 18 - i) % 3 === 0;
        color = 0xffd040;
        break;
      case "reach": // 全部が赤く点滅する
        on = Math.floor(time * 10) % 2 === 0;
        color = 0xff2020;
        break;
      case "win": // 虹色で交互に点滅する
        on = (Math.floor(time * 12) + i) % 2 === 0;
        color = new THREE.Color().setHSL((time * 1.5 + i / LAMP_ROWS) % 1, 1, 0.55).getHex();
        break;
    }
    mat.emissive.setHex(color);
    mat.emissiveIntensity = on ? 2.2 : 0.08;
  });
}

// プッシャー（プログラムで位置を決めて動かす「キネマティック」な物体）
const pusherBody = world.createRigidBody(
  RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, PUSHER_CENTER_Y, pusherFrontZ(0) - PUSHER_HALF_D),
);
world.createCollider(
  RAPIER.ColliderDesc.cuboid(TABLE_HALF_W - 0.02, PUSHER_HALF_H, PUSHER_HALF_D)
    .setFriction(0.5)
    .setRestitution(0.05),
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

const BONUS_KINDS: BonusKind[] = [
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
const BONUS_UNLOCKS: { name: string; label: string; target: number; progress: () => number }[] = [
  { name: "フィギュア", label: "サイド落ち", target: 300, progress: () => sideLost - sideInFlight },
  { name: "ボール", label: "台の上", target: 600, progress: () => coins.length }, // 投入し続けても 530 枚前後で頭打ちになるので、大きな払い出しが重なったときに届く枚数にする
  { name: "宝箱", label: "獲得", target: 1000, progress: () => won - gainInFlight },
];
/** 解放済みのボーナス物の名前（王冠は別に扱う） */
const unlockedKinds = new Set<string>(["コインの束"]);
let sevenCount = 0; // 777 がそろった回数（王冠の出現に使う）
const bonusGot = new Set<string>(); // 一度でも受け皿に落ちたボーナス物の種類（初回だけ払い出しを 2 倍にする）

/** 出やすさに合わせて、解放済みのボーナス物の種類をくじで選ぶ（王冠は含めない） */
function pickBonusKind(): BonusKind {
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
const SPECIAL_KIND: BonusKind = {
  name: "王冠",
  bonus: 100,
  halfHeight: CROWN_HALF_H,
  halfDepth: CROWN_R,
  collider: () => RAPIER.ColliderDesc.cylinder(CROWN_HALF_H, CROWN_R).setDensity(0.6).setFriction(0.5),
  angularDamping: 1.5,
  mesh: createCrownMesh,
};

/** 保存のときに種類を番号で表すための一覧 */
const ALL_KINDS = [...BONUS_KINDS, SPECIAL_KIND];

/**
 * 格上げした払い出し枚数（ボーナス物・スロット・JP 抽選の A〜D で共通）。
 * レベルが 1 上がるごとに、最初の枚数の 20% 分ずつ増える（端数は切り上げ。LEVEL 10 で最初の 2.8 倍）。
 * 以前はその時点の枚数から 20% ずつ増やしていたが、増え方が速すぎて手持ちが減らなくなり、緊張感がなくなったため、
 * 足し算の増え方にした。クリア後（エンドレス）は増やさず、LEVEL 10 の枚数のままにする。
 * 小数の誤差で切り上げがずれないよう、整数のまま計算する
 */
function boosted(base: number): number {
  const n = Math.min(sweepCount, STAGE_MAX);
  return Math.ceil((base * (5 + n)) / 5);
}

/** ボーナス物のいまの払い出し枚数 */
function bonusValue(kind: BonusKind): number {
  return boosted(kind.bonus);
}

class BonusItem {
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
const bonusItems = [
  new BonusItem(BUNDLE_KIND, { x: BONUS_START.x, y: BUNDLE_KIND.halfHeight + 0.02, z: BONUS_START.z }),
];

// ---------------------------------------------------------------
// コイン
// ---------------------------------------------------------------
const coinGeo = new THREE.CylinderGeometry(COIN_R, COIN_R, COIN_H, 40);
// 縁・表（星）・裏（数字の 1）で別の材質を使い、表裏がわかるようにする
const coinMesh = new THREE.InstancedMesh(coinGeo, createCoinMaterials(), MAX_COINS);
coinMesh.castShadow = true;
coinMesh.receiveShadow = true;
coinMesh.count = 0;
coinMesh.frustumCulled = false;
scene.add(coinMesh);

const coins: RAPIER.RigidBody[] = [];

// コインどうしが滑りにくく跳ねにくいようにして、実機のように上へ積み重なるようにする
const COIN_FRICTION = 0.55; // 摩擦
const COIN_RESTITUTION = 0.03; // 跳ね返り
const COIN_ANGULAR_DAMPING = 2.0; // 回転の減衰（着地した後に転がり続けにくくする）
// すり抜け防止の精密な判定（CCD）は重いので、この速さを超えて動いているコインだけに使う
const CCD_SPEED = 2.5;
const CCD_CHECK_INTERVAL = 4; // 何ステップごとに、コインの速さを見て CCD の有無を切り替えるか
// コインが上へ跳ね上がる速さの上限。プッシャーが押し込んだときに、挟まれたコインが重なりを解こうとして
// 上へはじき出されることがある（物理の刻みが粗いほど強く出る）ので、上向きの速さだけを抑える。
// この速さだと、跳ねても高さはコインの厚さほど（約 0.07）にしかならない
const POP_MAX_VY = 2.0;

/**
 * コインを 1 枚追加する
 * @param angularDamping 回転の減衰。レールの中では速く転がるよう小さい値を渡す
 */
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
      .setFriction(COIN_FRICTION)
      .setRestitution(COIN_RESTITUTION)
      .setDensity(1)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    body,
  );
  coins.push(body);
  return body;
}

// 最初から台の上に並べておくコイン
// 最初に台に置くコイン。毎回ちがう形になるよう、決まった枚数を無造作に（ランダムな位置・向き・重なりで）置く
const START_COINS_LOWER = 205; // 下の段（プッシャーの前）に置く枚数（落ち着かせる間に 10 枚ほど落ちるので、残りが以前のきれいに並べた置き方より 35 枚ほど多くなるようにする）
const START_COINS_UPPER = 67; // 上の段（プッシャーの上）に置く枚数（以前より 15 枚多い）
const START_MAX_LAYERS = 3; // 重ねて置くときの最大の段数
{
  const placed: { x: number; y: number; z: number }[] = [];
  const minDist2 = (COIN_R * 2 + 0.03) ** 2; // 同じ高さのコインどうしが重ならない距離（の 2 乗）
  const layerH = COIN_H + 0.03; // 1 段ごとの高さ

  /**
   * (x, z) にコインを置ける高さを探す。下の段から順に、重なるコインがない段を選ぶ。
   * maxLayers 段まで埋まっていたら null を返す
   */
  const findLayer = (x: number, z: number, baseY: number, maxLayers: number): number | null => {
    for (let layer = 0; layer < maxLayers; layer++) {
      const y = baseY + layer * layerH;
      const hit = placed.some((p) => Math.abs(p.y - y) < layerH * 0.5 && (p.x - x) ** 2 + (p.z - z) ** 2 < minDist2);
      if (!hit) return y;
    }
    return null;
  };

  /** 少し傾けた、表裏と模様の向きがばらばらの向き（無造作に置いた感じを出す） */
  const messy = () =>
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        (Math.random() < 0.5 ? 0 : Math.PI) + (Math.random() - 0.5) * 0.25,
        Math.random() * Math.PI * 2,
        (Math.random() - 0.5) * 0.25,
        "YXZ",
      ),
    );

  /** 範囲内のランダムな位置に count 枚置く（置けない位置は選び直す） */
  const scatter = (
    count: number,
    pick: () => { x: number; z: number } | null,
    baseY: number,
    maxLayers: number,
  ) => {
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
  const rand = (a: number, b: number) => a + Math.random() * (b - a);

  // 下の段：プッシャーの前から手前の端まで。落とし口の上・斜めの壁の外・ボーナス物の下には置かない
  scatter(
    START_COINS_LOWER,
    () => {
      const z = rand(PUSHER_FRONT_MIN + 0.5, FRONT_Z - 0.3);
      const x = rand(-wallX(z) + COIN_R + 0.05, wallX(z) - COIN_R - 0.05);
      if (overSideGap(x, z, COIN_R)) return null;
      if (Math.abs(x - BONUS_START.x) < 1.0 && Math.abs(z - BONUS_START.z) < 0.8) return null;
      return { x, z };
    },
    COIN_H / 2,
    START_MAX_LAYERS,
  );
  // 上の段：プッシャーの上（奥の壁からプッシャーのいちばん奥の位置まで）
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

// ---------------------------------------------------------------
// 投入機（左の壁に 1 台）
// 左の壁に固定された、台の中央へ向かって斜めに下るレール。コインはレールの中を
// 立ったまま転がり落ち、プッシャーの上（上の段）へ転がり出る。
// レールは壁の根元を軸に、12 度から 72 度（奥向き）まで向きを変えられる
// （時計の長い針でいうと、13 分（ほぼ真横）から 3 分（ほぼ真上）までの向き）。
// 正面から見ると、左下から右上へ伸びる形になる。
// どの角度でも出口がプッシャーの上に来て、奥の壁とも離れているので、
// 下の段へ直接落ちたり、壁との間で詰まったりしない。
// ---------------------------------------------------------------
const LAUNCHER_PIVOT_X = -(TABLE_HALF_W - 0.25); // 投入機の根元の x 座標（左の壁ぎわ）
// 投入機の根元の z 座標（いちばん奥へ向けたときも、出口が奥の壁から離れるよう少し手前に置く）
const LAUNCHER_PIVOT_Z = -2.2;
const MIN_AIM = THREE.MathUtils.degToRad(12); // 向きを変えられる最小の角度（時計の 13 分の向き）
const MAX_AIM = THREE.MathUtils.degToRad(72); // 向きを変えられる最大の角度（時計の 3 分の向き）
const AIM_KEY_SPEED = THREE.MathUtils.degToRad(60); // キーを押し続けたときに回る速さ（1 秒あたり）
const AIM_NUDGE = THREE.MathUtils.degToRad(3); // キーを 1 回押したときに回る角度
const AIM_TURN_SPEED = THREE.MathUtils.degToRad(120); // 投入機が実際に回る最大の速さ（1 秒あたり）
// レールの水平方向の長さ（いちばん奥へ向けたときに、出てすぐ奥の壁に当たらないよう短めにする）
const CHUTE_RUN = 2.0;
const CHUTE_TOP_Y = 3.9; // レール上端（コインを入れる位置）の床面の高さ
// レール下端（出口）の床面の高さ。レールを短くしても下りが急になりすぎないよう、出口を高めにして、
// コインが勢いよく遠く（台の右側）まで飛ぶようにする
const CHUTE_END_Y = 3.2;
const CHANNEL_HW = COIN_H / 2 + 0.07; // レールの溝の幅の半分
const RAIL_HALF_H = 0.55; // ガイドの高さの半分
const MAX_PENDING = 3; // 投入待ちの上限
const EXIT_MAX_SPEED = 11; // レールの出口を出たときの水平方向の速さの上限（台に落ちたときの勢いを決める）
const CHUTE_BOOST = 24; // レールの中で、重力に加えてコインを加速する強さ（臨場感を出すため、転がる速さを約 2 倍にする）
const CHUTE_START_SPEED = 5; // レールの上端でコインを出すときの速さ

// レールの形は「根元から +x 方向へ下っていく」向きで作り、全体を回転させて使う
const chuteDrop = CHUTE_TOP_Y - CHUTE_END_Y;
const chuteLen = Math.hypot(CHUTE_RUN, chuteDrop);
const chuteSlope = Math.atan2(chuteDrop, CHUTE_RUN);
const chuteDirL = new THREE.Vector3(Math.cos(chuteSlope), -Math.sin(chuteSlope), 0); // 下る向き
const chuteNormL = new THREE.Vector3(Math.sin(chuteSlope), Math.cos(chuteSlope), 0); // レール面に垂直な向き
const chuteRotL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -chuteSlope);
const chuteTopL = new THREE.Vector3(0, CHUTE_TOP_Y, 0);
const chuteMidL = new THREE.Vector3(CHUTE_RUN / 2, (CHUTE_TOP_Y + CHUTE_END_Y) / 2, 0);
// コインを出す位置（レール上端の少し下、レール面から半径ぶん浮かせた位置）
const spawnL = chuteTopL
  .clone()
  .addScaledVector(chuteDirL, COIN_R + 0.08)
  .addScaledVector(chuteNormL, COIN_R + 0.03);
// レールの中で立てたコインの向き（コインの軸がレールの横方向 = z を向く）
const standingL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

const railMat = new THREE.MeshStandardMaterial({ color: 0xc0c8d8, metalness: 0.8, roughness: 0.25 });
const railGlassMat = new THREE.MeshStandardMaterial({
  color: 0xbfe0ff,
  metalness: 0.1,
  roughness: 0.05,
  transparent: true,
  opacity: 0.3,
});
const housingMat = new THREE.MeshStandardMaterial({ color: 0x2c5a8a, metalness: 0.4, roughness: 0.4 });

const Y_AXIS = new THREE.Vector3(0, 1, 0);

// 投入機の角度（ラジアン。0 なら真横、大きいほど奥向き）
let launcherAim = (MIN_AIM + MAX_AIM) / 2;
let launcherTargetAim = launcherAim;

class Launcher {
  readonly body: RAPIER.RigidBody;
  readonly group = new THREE.Group();
  readonly pivot = new THREE.Vector3(LAUNCHER_PIVOT_X, 0, LAUNCHER_PIVOT_Z);
  pending = 0;
  private readonly yawQ = new THREE.Quaternion();
  /** レールの中を転がっているコイン（出口を出たら、転がりにくい設定に切り替える） */
  private readonly rolling: RAPIER.RigidBody[] = [];

  constructor() {
    this.updateYaw();
    const q = this.yawQ;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(this.pivot.x, 0, this.pivot.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
    );
    this.group.position.copy(this.pivot);
    scene.add(this.group);

    // レールの床（転がりやすいよう摩擦はやや大きめ）
    this.addPart(
      [chuteLen / 2, 0.05, CHANNEL_HW + 0.1],
      chuteMidL.clone().addScaledVector(chuteNormL, -0.05),
      railMat,
      0.6,
    );
    // 左右のガイド（コインが倒れないように支える）。
    // コインがこすれて止まらないよう摩擦は 0 にし、コイン側の摩擦と平均されないよう
    // 「小さい方を使う」規則にする
    for (const s of [-1, 1]) {
      this.addPart(
        [chuteLen / 2, RAIL_HALF_H, 0.05],
        chuteMidL
          .clone()
          .addScaledVector(chuteNormL, RAIL_HALF_H)
          .add(new THREE.Vector3(0, 0, s * (CHANNEL_HW + 0.05))),
        railGlassMat,
        0,
        RAPIER.CoefficientCombineRule.Min,
      );
    }
    // 上端の止め板
    this.addPart(
      [0.05, RAIL_HALF_H, CHANNEL_HW + 0.1],
      chuteTopL.clone().addScaledVector(chuteNormL, RAIL_HALF_H).addScaledVector(chuteDirL, -0.05),
      railMat,
      0.1,
    );
    // 投入機の本体（見た目だけ）：コインの投入口がある箱
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.3, 0.9), housingMat);
    housing.position.set(-0.3, CHUTE_TOP_Y + 0.55, 0); // 上の回転軸が本体の上に乗るよう、根元に寄せる
    housing.castShadow = true;
    this.group.add(housing);
    const slot = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.7, 0.12),
      new THREE.MeshStandardMaterial({ color: 0x111111 }),
    );
    slot.position.set(-0.04, CHUTE_TOP_Y + 0.7, 0);
    this.group.add(slot);
    // 投入機を支える台（見た目だけ）。台の上を通るとプッシャーやコインに重なって見えるので、
    // 左の壁（ガラス）の外側に柱を立て、上から腕を伸ばして投入機をつり下げる形にする
    const STAND_X = -(TABLE_HALF_W + 0.75); // 柱の x 座標（ガラスの壁の外側）
    const armY = CHUTE_TOP_Y + 1.3; // 腕の高さ（投入機の本体の上）
    const pole = new THREE.Mesh(new THREE.BoxGeometry(0.3, armY + 2.6, 0.3), housingMat);
    pole.position.set(STAND_X, (armY - 2.6) / 2, this.pivot.z);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(this.pivot.x - STAND_X + 0.15, 0.2, 0.25), housingMat);
    arm.position.set((STAND_X + this.pivot.x) / 2, armY, this.pivot.z);
    // 腕と投入機をつなぐ回転軸
    const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, armY - (CHUTE_TOP_Y + 1.2), 16), railMat);
    hinge.position.set(this.pivot.x, (armY + CHUTE_TOP_Y + 1.2) / 2, this.pivot.z);
    for (const m of [pole, arm, hinge]) {
      m.castShadow = true;
      scene.add(m);
    }

    this.syncMesh();
  }

  /** レール面に沿って傾いた箱を、物理と描画の両方に追加する */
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

  /** 角度を、水平方向の回転（y 軸まわり）に変換する。+x 向き（右）が 0 度で、そこから奥へ回す */
  private updateYaw(): void {
    this.yawQ.setFromAxisAngle(Y_AXIS, launcherAim);
  }

  /** 物理の 1 ステップごとに呼ぶ：角度を反映し、投入待ちのコインを出す */
  step(): void {
    this.updateYaw();
    const q = this.yawQ;
    this.body.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
    this.releaseExited();
    if (!warmingUp) this.feed();
  }

  /** 描画の向きを物理の状態に合わせる */
  syncMesh(): void {
    const r = this.body.rotation();
    this.group.quaternion.set(r.x, r.y, r.z, r.w);
  }

  /**
   * レールの出口を出たコインを、転がりにくい（着地したらその場に留まりやすい）設定に戻す。
   * レールの中だけは、速く転がるよう回転の減衰を弱くしている
   */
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
        // レールの中：下る向きに加速する（重力だけでは遅いので、速さを約 2 倍にする）
        const dir = chuteDirL.clone().applyQuaternion(this.yawQ);
        const v = c.linvel();
        const a = CHUTE_BOOST * STEP;
        c.setLinvel({ x: v.x + dir.x * a, y: v.y + dir.y * a, z: v.z + dir.z * a }, true);
      } else {
        c.setAngularDamping(COIN_ANGULAR_DAMPING);
        // 台に落ちてからの勢いが強すぎないよう、出口を出たところで水平方向の速さを抑える
        // （落ちる向きの速さはそのまま）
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

  /** 投入待ちのコインがあり、レール上端が空いていれば 1 枚出す */
  private feed(): void {
    if (this.pending <= 0 || coins.length >= MAX_COINS) return;
    const q = this.yawQ;
    const pos = spawnL.clone().applyQuaternion(q).add(this.pivot);
    for (const c of coins) {
      const p = c.translation();
      if ((p.x - pos.x) ** 2 + (p.y - pos.y) ** 2 + (p.z - pos.z) ** 2 < (COIN_R * 2 + 0.03) ** 2) return;
    }
    this.pending--;
    credit--;
    insertedTotal++;
    jpPool += JP_PER_COIN; // 投入したコインの一部を JP に積み立てる

    const speed = CHUTE_START_SPEED + Math.random() * 0.3;
    const dir = chuteDirL.clone().applyQuaternion(q);
    const normal = chuteNormL.clone().applyQuaternion(q);
    // 転がる向きに合わせた回転（コインの軸 = 面の法線 × 進む向き）
    const spin = new THREE.Vector3().crossVectors(normal, dir).multiplyScalar(speed / COIN_R);
    // 進む向きを軸に、わずかに傾けておく。レールの中ではガイドに支えられて立ったまま転がり、
    // レールを出て勢いが落ちると、この傾きでパタンと倒れる
    const lean = (Math.random() < 0.5 ? -1 : 1) * (0.06 + Math.random() * 0.06);
    const rot = new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(1, 0, 0), lean)
      .multiply(standingL)
      .premultiply(q);
    const body = spawnCoin(pos, rot, { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed }, spin, 0.4);
    if (body) this.rolling.push(body);
  }

  /** コインを 1 枚投入する（実際にレールへ出すのは step の中） */
  drop(): void {
    if (usableCredit() - this.pending <= 0 || this.pending >= MAX_PENDING) return;
    this.pending++;
  }
}

const launcher = new Launcher();
const launchers = [launcher];

function totalPending(): number {
  return launcher.pending;
}

/** 投入機を向けたい角度を設定する（12〜72 度に収める） */
function setLauncherAim(aim: number): void {
  launcherTargetAim = THREE.MathUtils.clamp(aim, MIN_AIM, MAX_AIM);
}

/** 物理の 1 ステップごとに、投入機の角度を目標へ近づける */
function turnLaunchers(): void {
  const maxTurn = AIM_TURN_SPEED * STEP;
  launcherAim += THREE.MathUtils.clamp(launcherTargetAim - launcherAim, -maxTurn, maxTurn);
}

// ---------------------------------------------------------------
// 得点表示
// ---------------------------------------------------------------
let credit = START_CREDIT;
let won = 0;
let sideLost = 0; // サイド落ちした枚数
let gainInFlight = 0; // 獲得したが、光の軌跡がまだ表示に届いていない枚数
let sideInFlight = 0; // サイド落ちしたが、光の軌跡がまだ表示に届いていない枚数
const creditEl = document.getElementById("credit")!;

/**
 * いま使える手持ちの枚数（画面に出している枚数）。
 * 獲得したコインは光の軌跡が表示に届いてから手持ちに数えるので、飛んでいる途中の分はまだ使えない。
 * これを引かずに使えるようにすると、飛んでいる分を先に使ってしまい、表示がマイナスになることがある
 */
function usableCredit(): number {
  return credit - gainInFlight;
}
const wonEl = document.getElementById("won")!;
const onTableEl = document.getElementById("onTable")!;
const onTableItemEl = document.getElementById("onTableItem")!;
const sideEl = document.getElementById("side")!;
function updateHud(): void {
  // 光の軌跡が飛んでいる途中のコインは、着いたときに数字へ反映する
  creditEl.textContent = String(usableCredit());
  wonEl.textContent = String(won - gainInFlight);
  // 上限（MAX_COINS）に達している間は「MAX」と出す（投入と払い出しが止まっていることがわかるように）。
  // 1 枚でも減ったら、すぐに枚数の表示に戻す
  const full = coins.length >= MAX_COINS;
  onTableEl.textContent = full ? "MAX" : String(coins.length);
  onTableItemEl.classList.toggle("max", full);
  sideEl.textContent = String(sideLost - sideInFlight);
}

// ---------------------------------------------------------------
// マウス操作
//   台の上を指すと、投入機がその点を狙う角度に向く（12〜72 度の範囲）。
//   1 回クリックするごとに、コインを 1 枚投入する。
// ---------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -PUSHER_TOP);
const pointer = new THREE.Vector2();
const hitPoint = new THREE.Vector3();

function aimByPointer(ev: PointerEvent): void {
  // カメラが JP の皿へ寄っている間は、指した点が台の上と対応しないので狙いを変えない
  if (jpCamBlend > 0.05) return;
  pointer.set((ev.clientX / window.innerWidth) * 2 - 1, -(ev.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  if (!raycaster.ray.intersectPlane(aimPlane, hitPoint)) return;
  const dx = hitPoint.x - launcher.pivot.x;
  const dz = hitPoint.z - launcher.pivot.z;
  setLauncherAim(Math.atan2(-dz, Math.max(dx, 0.01)));
}

/** いま投入機を操作できるか（デモモード・タイトル画面・一時停止中・コンティニューの確認中とゲームオーバーの後はできない） */
function canOperate(): boolean {
  return !DEMO_MODE && gameStarted && !paused && !halted;
}

// スマホ・タブレットでは、台のタップ・なぞりでは操作せず、画面の「↑」「↓」「投入」ボタンで操作する（touchPad.ts）
renderer.domElement.addEventListener("pointerdown", (ev) => {
  unlockAudio();
  if (!canOperate() || !acceptsBoardPointer(ev)) return;
  aimByPointer(ev);
  launcher.drop();
});
window.addEventListener("pointermove", (ev) => {
  if (canOperate() && acceptsBoardPointer(ev)) aimByPointer(ev);
});

// ---------------------------------------------------------------
// キーボード操作
//   ↑ / ←：投入機が奥（画面の上）の方へ向く（最大 72 度）
//   ↓ / →：投入機が手前の方へ戻る（最小 12 度）
//   スペース / エンター：コインを 1 枚投入する
// ---------------------------------------------------------------
const keys = new Set<string>();
const KEY_TURN: Record<string, number> = { ArrowUp: 1, ArrowLeft: 1, ArrowDown: -1, ArrowRight: -1 };
const HANDLED_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "Enter", "NumpadEnter"]);

window.addEventListener("keydown", (ev) => {
  if (!gameStarted) return; // タイトル画面の間は受け付けない
  if (halted) return; // コンティニューの確認中とゲームオーバーの後は受け付けない
  // P：一時停止と再開、M：音の ON/OFF（どちらもデモモードや一時停止中でも使える）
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
  // デバッグモード：確かめるまでに時間のかかる効果を、数字キーですぐに起こす
  //   1：777、2：ゴールドラッシュ、3：ビッグウェーブ、4：ゴッド・ストーム
  if (DEBUG_MODE && /^(Digit|Numpad)[234]$/.test(ev.code)) {
    unlockAudio();
    if (ev.repeat || halted) return;
    const n = ev.code.slice(-1);
    if (n === "2") startDebugSweep();
    else if (n === "3") startDebugWave();
    else startDebugGrand();
    return;
  }
  // 1：コインがチェッカーを 5 枚通ったのと同じ扱いにする
  // （獲得と手持ちが 5 枚増え、スロットが 1 回分たまる）。次に回るスロットは必ず 777 がそろう
  if (DEBUG_MODE && (ev.code === "Digit1" || ev.code === "Numpad1")) {
    unlockAudio();
    if (ev.repeat) return;
    slot.forceNext(0);
    checkerFlash = 1.0;
    playChecker();
    for (let i = 0; i < CHECKER_POINTS; i++) {
      won++;
      credit++;
      onChecker();
    }
    return;
  }
  if (DEMO_MODE) {
    // デモモードでは操作を受け付けない（矢印キーなどでページが動かないようにだけしておく）
    if (HANDLED_KEYS.has(ev.code)) ev.preventDefault();
    unlockAudio();
    return;
  }
  // S：スロットの目押し（回り始めに保留を 1 つ使って切り替え、目押し中はリールを止める）
  if (ev.code === "KeyS") {
    unlockAudio();
    if (!ev.repeat) slot.pressStop();
    return;
  }
  // G：ゴールドラッシュする
  if (ev.code === "KeyG") {
    unlockAudio();
    if (!ev.repeat) startSweep();
    return;
  }
  if (!HANDLED_KEYS.has(ev.code)) return;
  ev.preventDefault();
  unlockAudio();
  if (ev.repeat) return; // 押しっぱなしの自動連打は無視する
  keys.add(ev.code);
  const turn = KEY_TURN[ev.code];
  // 1 回押すごとに少し回す（押し続けた分は applyKeyTurn で回す）
  if (turn) setLauncherAim(launcherTargetAim + turn * AIM_NUDGE);
  if (ev.code === "Space" || ev.code === "Enter" || ev.code === "NumpadEnter") launcher.drop();
});
window.addEventListener("keyup", (ev) => keys.delete(ev.code));

// 画面のボタンを押しても、ボタンにフォーカスを残さない。
// 残ると、あとでスペース・エンターキーでコインを投入したときに、そのボタンも押されてしまう
document.addEventListener("pointerdown", (ev) => {
  if ((ev.target as Element | null)?.closest?.("button.gameUi, .gameUi button")) ev.preventDefault();
});
window.addEventListener("blur", () => keys.clear());

// ---------------------------------------------------------------
// デモモード（URL の末尾に ?demo）
//   投入機の向きとコインの投入を自動で行う。手持ちが 0 枚の間は投入を休み、獲得で増えたら続ける。
// ---------------------------------------------------------------
const DEMO_DROP_INTERVAL = 0.45; // コインを投入する間隔（秒）
const DEMO_SWING_PERIOD = 9; // 投入機が端から端へ行って戻ってくるまでの秒数
let demoTime = 0;
let demoDropTimer = 0;
const demoEl = document.createElement("div");
demoEl.id = "modeBadge";

if (DEMO_MODE) {
  demoEl.textContent = "デモ";
  document.body.appendChild(demoEl);
} else if (DEBUG_MODE) {
  demoEl.innerHTML = "デバッグ<small>1：777　2：ゴールドラッシュ　3：ビッグウェーブ　4：ゴッド・ストーム</small>";
  demoEl.classList.add("debug");
  document.body.appendChild(demoEl);
}

/** デモモードの自動操作（毎フレーム） */
function updateDemo(dt: number): void {
  if (!DEMO_MODE) return;
  // 手持ちが 0 枚の間は投入を休む。コインを獲得して手持ちが増えたら、そのまま続ける
  // （右上の「デモ」の表示は変えない）
  if (usableCredit() <= 0) return;
  demoTime += dt;
  // 手持ちに余裕ができたら、ゴールドラッシュも使ってみせる
  if (usableCredit() - launcher.pending >= sweepCost() + 100) startSweep();
  // 投入機をゆっくり左右（奥と手前）に振る
  const s = 0.5 - 0.5 * Math.cos((demoTime / DEMO_SWING_PERIOD) * Math.PI * 2);
  setLauncherAim(MIN_AIM + (MAX_AIM - MIN_AIM) * s);
  demoDropTimer -= dt;
  if (demoDropTimer <= 0) {
    demoDropTimer = DEMO_DROP_INTERVAL;
    launcher.drop();
  }
}

/** ↑← / ↓→ を押し続けている間、投入機の向きを変える */
function applyKeyTurn(dt: number): void {
  const up = keys.has("ArrowUp") || keys.has("ArrowLeft");
  const down = keys.has("ArrowDown") || keys.has("ArrowRight");
  const dir = (up ? 1 : 0) - (down ? 1 : 0);
  if (dir !== 0) setLauncherAim(launcherTargetAim + dir * AIM_KEY_SPEED * dt);
}

// ---------------------------------------------------------------
// スロットとの連携・払い出し
// ---------------------------------------------------------------
const PAYOUT_INTERVAL = 0.07; // 払い出しでコインを 1 枚出す間隔（秒）
const JP_START_DELAY = 2.5; // 7 がそろってから JP 抽選の玉が出てくるまでの秒数
let payoutLeft = 0; // 払い出しの残り枚数（スクリーンに表示する）
let payoutTimer = 0;
let jpPool = JP_BASE; // JP の枚数（端数は積み立て途中）
let jpQueue = 0; // JP 抽選の待ち回数
let jpDelay = 0;

const jp = new JackpotBowl(world.gravity, scene, new THREE.Vector3(0, 7.35, -7.6));

// JP 抽選中は、カメラを皿の正面へ寄せて、玉の動きがよく見えるようにする
const JP_CAM = jp.cameraPose(7);
// 玉が穴に入ってから、カメラを戻し始めるまでの秒数。
// 結果が決まったら、スクリーンの表示とコインの払い出しが見えるよう、すぐに元の視点へ戻す
const JP_CAM_HOLD = 0;
let jpCamBlend = 0; // 0 ならふだんの位置、1 なら皿へ寄った位置
let jpCamHold = 0;
const camTarget = new THREE.Vector3();

/** カメラの位置を更新する（毎フレーム） */
function updateCamera(dt: number): void {
  jpCamHold = Math.max(0, jpCamHold - dt);
  const want = jp.active || jpCamHold > 0 ? 1 : 0;
  // 寄るときはゆっくり、戻るときは素早く動かす
  const rate = want > jpCamBlend ? 2.5 : 6;
  jpCamBlend += (want - jpCamBlend) * Math.min(1, dt * rate);
  const k = jpCamBlend * jpCamBlend * (3 - 2 * jpCamBlend); // 動き始めと終わりをなめらかにする
  camera.position.lerpVectors(CAM_NORMAL.position, JP_CAM.position, k);
  camTarget.lerpVectors(CAM_NORMAL.target, JP_CAM.target, k);
  camera.lookAt(camTarget);
}

// 初めてそろった図柄（スロットの払い出し表で「？？？」を外し、初回だけ払い出しを 2 倍にする）
const slotSeen = new Set<number>();
slot.isFirstWin = (symbol) => !slotSeen.has(symbol);

slot.onWin = (n, symbol) => {
  slotSeen.add(symbol);
  payoutLeft += n * feverMultiplier();
  // 7 がそろったら JP 抽選へ。フィーバーも始まる
  if (symbol === 0) {
    sevenCount++;
    jpQueue++;
    jpDelay = JP_START_DELAY;
    startFever();
    checkerLocked = true; // 777 がそろったらツメを閉じる
  }
};

const JP_RANKS = ["A", "B", "C", "D"] as const;
// 玉が入ったことのある JP 抽選のランク（払い出し表で「？？？」を外し、初回だけ払い出しを 2 倍にする）。
// JP の穴も、玉が入ったら "JP" を加えて表の「？？？」を外す（JP は枚数が多いので、初回 ×2 にはしない）
const jpSeen = new Set<string>();

/** JP 抽選の穴のランクごとの払い出し枚数（ゴールドラッシュ 0 回のとき） */
const POCKET_VALUES: Record<Exclude<Pocket, "JP">, number> = { A: 80, B: 40, C: 20, D: 10 };

/** JP 抽選の穴のいまの払い出し枚数（ボーナス物・スロットと同じく、ゴールドラッシュで 20% ずつ増える） */
function pocketValue(p: Exclude<Pocket, "JP">): number {
  return boosted(POCKET_VALUES[p]);
}

// JP 抽選の払い出しは、フィーバー中でも 2 倍にしない
// （JP 抽選は 777 がそろってフィーバーが始まった直後に行うので、2 倍にすると払い出しが多くなりすぎるため）
jp.onResult = (pocket) => {
  jpCamHold = JP_CAM_HOLD;
  if (pocket === "JP") {
    const n = Math.floor(jpPool);
    payoutLeft += n;
    jpSeen.add("JP");
    jpPool = jpBase();
    slot.announce("JACKPOT!!", `+${n} 枚`, 7);
    playJackpot();
    startFever();
  } else {
    // 初めて玉が入ったランクは、払い出しを 2 倍にする
    const first = !jpSeen.has(pocket);
    jpSeen.add(pocket);
    const n = pocketValue(pocket) * (first ? 2 : 1);
    payoutLeft += n;
    slot.announce(`${n} 枚 獲得！`, `JP 抽選 ${pocket} ランク${first ? "（初回 ×2）" : ""}`, 3);
    playFanfare();
  }
};

/** JP 抽選の進行（物理の 1 ステップごと） */
function stepJackpot(): void {
  jp.step(STEP);
  if (jpQueue > 0 && !jp.active) {
    jpDelay -= STEP;
    if (jpDelay <= 0) {
      jpQueue--;
      jpDelay = JP_START_DELAY;
      jp.start();
      playBallRelease();
    }
  }
}

let checkerPoints = 0;
let checkerCount = 0; // チェッカーを通った枚数（開発中の確認用）
// ---------------------------------------------------------------
// 獲得の演出：受け皿に落ちたコインから光が飛び、表示に届いたら数字に反映する
//   ふつうの獲得      ：金色の光が、画面左上の「獲得」の表示へ飛ぶ
//   チェッカーを通過  ：水色の大きな光が、スクリーンの CHECK の丸へ飛ぶ。
//                       着くと CHECK の丸が 1 つ点き、そこから金色の光が「獲得」へ飛ぶ
//   サイド落ち        ：暗い紫の光が、画面上の「サイド落ち」の表示へ飛ぶ
// ---------------------------------------------------------------
const GAIN_COLOR = "#ffd040";
const CHECK_COLOR = "#40e8ff";
const SIDE_COLOR = "#5a4880"; // サイド落ち（損をした感じが出るよう、暗い色にする）
const SIDE_CORE_COLOR = "#8a78b0"; // サイド落ちの光の玉の中心の色（白く光らせない）
const MAX_TRAILS = 80; // 同時に飛ばす光の上限（これを超えた分は光を出さず、すぐに数字へ反映する）
const gainTrails = new GainTrails();
/** 物理の計算中に受け皿へ落ちたコイン（描画のときに光を出す） */
const gainQueue: { x: number; y: number; z: number; viaChecker: boolean }[] = [];
/** 物理の計算中にサイドの落とし口へ落ちたコイン */
const sideQueue: { x: number; y: number; z: number }[] = [];
const wonItemEl = wonEl.parentElement!;
const sideItemEl = sideEl.parentElement!;

/** 3D の位置を、画面上の位置（CSS ピクセル）に変換する */
function toScreen(x: number, y: number, z: number): ScreenPoint {
  const v = new THREE.Vector3(x, y, z).project(camera);
  return { x: ((v.x + 1) / 2) * window.innerWidth, y: ((1 - v.y) / 2) * window.innerHeight };
}

/** 「獲得」の表示の位置 */
function wonDisplayPos(): ScreenPoint {
  const r = wonEl.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** スクリーンの CHECK の i 番目の丸の位置 */
function checkerDotScreenPos(i: number): ScreenPoint {
  const { u, v } = slot.checkerDotPos(i);
  return toScreen((u - 0.5) * SCREEN_W, SCREEN_Y + (0.5 - v) * SCREEN_H, WALL_Z + 0.02);
}

/** 表示を少し弾ませる（className でアニメーションの種類を選ぶ） */
function popDisplay(el: HTMLElement, className: string): void {
  el.classList.remove(className);
  void el.offsetWidth; // アニメーションを最初からやり直すため
  el.classList.add(className);
}

function popWonDisplay(): void {
  popDisplay(wonItemEl, "pop");
}

/** 「サイド落ち」の表示の位置 */
function sideDisplayPos(): ScreenPoint {
  const r = sideEl.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** 金色の光を「獲得」の表示へ飛ばす（光を出せないときは、すぐに反映する） */
function flyToWon(from: ScreenPoint): void {
  if (gainTrails.count >= MAX_TRAILS) {
    gainInFlight--;
    popWonDisplay();
    return;
  }
  gainTrails.spawn(from, wonDisplayPos, GAIN_COLOR, 0.75, 5, () => {
    gainInFlight--;
    popWonDisplay();
  });
}

/** 受け皿に落ちたコインの光を出す（毎フレーム） */
function launchGainTrails(): void {
  for (const c of gainQueue) {
    gainInFlight++;
    const from = toScreen(c.x, c.y, c.z);
    if (!c.viaChecker) {
      flyToWon(from);
      continue;
    }
    if (gainTrails.count >= MAX_TRAILS) {
      onChecker();
      flyToWon(from);
      continue;
    }
    // 次に点く丸をめがけて飛ばす
    const dot = (checkerPoints + pendingCheckTrails) % CHECKER_POINTS;
    pendingCheckTrails++;
    gainTrails.spawn(from, () => checkerDotScreenPos(dot), CHECK_COLOR, 0.9, 8, () => {
      pendingCheckTrails--;
      onChecker();
      flyToWon(checkerDotScreenPos(dot));
    });
  }
  gainQueue.length = 0;

  for (const c of sideQueue) {
    sideInFlight++;
    const done = () => {
      sideInFlight--;
      popDisplay(sideItemEl, "popDark");
    };
    if (gainTrails.count >= MAX_TRAILS) done();
    else gainTrails.spawn(toScreen(c.x, c.y, c.z), sideDisplayPos, SIDE_COLOR, 1.0, 4, done, SIDE_CORE_COLOR);
  }
  sideQueue.length = 0;
}
let pendingCheckTrails = 0; // CHECK へ飛んでいる途中の光の数

/** チェッカーを通ってコインが受け皿に落ちたとき：ポイントがたまり、規定数でスロットの保留を得る */
function onChecker(): void {
  checkerCount++;
  checkerPoints++;
  if (checkerPoints >= CHECKER_POINTS) {
    checkerPoints = 0;
    slot.addStock();
    slot.notice("スロット GET！");
  } else {
    slot.notice(`チェッカー通過！ ${checkerPoints} / ${CHECKER_POINTS}`);
  }
  slot.checkerPoints = checkerPoints;
}

/** ボーナス物の処理（物理の 1 ステップごと）：受け皿に落ちたら払い出し、代わりを出す */
/** ボーナス物の種類ごとの記録（開発中の調整用） */
const bonusLog: Record<string, { won: number; side: number; time: number }> = {};

function stepBonusItems(): void {
  for (const item of bonusItems) {
    if (item.body) {
      item.age += STEP;
      const p = item.body.translation();
      if (p.y < -1.8) {
        if (!warmingUp) {
          // 開発中の調整用に、種類ごとの獲得・サイド落ちの回数と、出てから落ちるまでの時間を記録する
          const log = (bonusLog[item.kind.name] ??= { won: 0, side: 0, time: 0 });
          if (p.z > FRONT_Z - 0.5) log.won++;
          else log.side++;
          log.time += item.age;
        }
        if (p.z > FRONT_Z - 0.5 && !warmingUp) {
          // 初めて受け皿に落ちた種類は、払い出しを 2 倍にする（フィーバー中ならさらに 2 倍）
          const first = !bonusGot.has(item.kind.name);
          bonusGot.add(item.kind.name);
          const n = bonusValue(item.kind) * feverMultiplier() * (first ? 2 : 1);
          payoutLeft += n;
          const notes = `${first ? "（初回 ×2）" : ""}${feverLeft > 0 ? "（フィーバー ×2）" : ""}`;
          slot.announce(`${item.kind.name}ゲット！`, `+${n} 枚${notes}`, 3);
          playFanfare();
        }
        world.removeRigidBody(item.body);
        item.body = null;
        item.mesh.visible = false;
        item.respawn = BONUS_RESPAWN;
        // 代わりに出てくる物は、出やすさに合わせてくじで決める（王冠は必ず王冠のまま）
        if (item.kind !== SPECIAL_KIND) item.setKind(pickBonusKind());
      }
    } else if (item.respawn >= 0) {
      item.respawn -= STEP;
      if (item.respawn < 0) {
        // 払い出し口から、代わりを落とす。
        // 出口のすぐ下に別のボーナス物があるときは、重ならないよう少し待つ
        const pos = {
          x: (Math.random() * 2 - 1) * 2.5,
          y: HOOD_BOTTOM - item.kind.halfHeight - 0.15,
          z: WALL_Z + item.kind.halfDepth + 0.1,
        };
        const blocked = bonusItems.some((o) => {
          if (!o.body) return false;
          const q = o.body.translation();
          return Math.hypot(q.x - pos.x, q.y - pos.y, q.z - pos.z) < 1.6;
        });
        if (blocked) item.respawn = 0.2;
        else item.spawn(pos);
      }
    }
  }
}

/**
 * 払い出し：ひさしの下の口から、コインを 1 枚ずつ壁沿いに落とす。
 * コインは立った姿勢で（表か裏を手前に向けて）落ち、少し手前に傾けておくので、
 * 着地するとプッシャーの上へ倒れる。出口がふさがっているときは空くまで待つ。
 */
function stepPayout(): void {
  if (payoutLeft <= 0) return;
  payoutTimer -= STEP;
  if (payoutTimer > 0 || coins.length >= MAX_COINS) return;

  const x = (Math.random() * 2 - 1) * PAYOUT_HALF_W;
  const pos = { x, y: HOOD_BOTTOM - COIN_R + 0.15, z: WALL_Z + 0.22 };
  for (const c of coins) {
    const p = c.translation();
    if ((p.x - pos.x) ** 2 + (p.y - pos.y) ** 2 + (p.z - pos.z) ** 2 < (COIN_R * 2 + 0.05) ** 2) return;
  }

  const lean = 0.12 + Math.random() * 0.15; // 手前への傾き
  const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2 + lean);
  // 裏を手前に向けるときは、コインの面の向きを反対にする
  if (Math.random() < 0.5) rot.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI));
  rot.multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.random() * Math.PI * 2));
  if (spawnCoin(pos, rot, { x: 0, y: -1.5, z: 0.1 })) {
    payoutLeft--;
    payoutTimer = PAYOUT_INTERVAL;
  }
}

// ---------------------------------------------------------------
// ゴールドラッシュ：手持ちのコインを使い、光るバーで上の段（プッシャーの上）のコインを
// 下の段へまとめて押し出す。必要な枚数は 1 回ごとに 500 枚ずつ増える。
// 終わるたびに、ボーナス物がランダムに 1 つ増え、払い出し枚数が 20% 上がり、ステージが上がる
// ---------------------------------------------------------------
const SWEEP_NAME = "ゴールドラッシュ"; // 画面に出す名前（ここを変えれば呼び名をまとめて変えられる）
let sweepCount = 0; // ゴールドラッシュをした回数
/** ゴールドラッシュの進み具合（null なら動いていない） */
// grand が true のときは、全段一掃（ゴッド・ストーム）の前半（上の段を押し出す部分）として動かす
// debug が true のときは、デバッグ用（2 キー）として動かす（手持ちを使わず、レベルも上がらない）
let sweep: { body: RAPIER.RigidBody; time: number; grand: boolean; debug?: boolean } | null = null;
// 光って見えるよう、照明の影響を受けない材質にする
const sweepMat = new THREE.MeshBasicMaterial({ color: 0xff8a20, transparent: true, opacity: 0, toneMapped: false });
const sweepMesh = new THREE.Mesh(new THREE.BoxGeometry(...SWEEP_HALF.map((v) => v * 2) as [number, number, number]), sweepMat);
sweepMesh.visible = false;
scene.add(sweepMesh);
const SWEEP_Y = PUSHER_TOP + 0.02 + SWEEP_HALF[1]; // バーの中心の高さ（下面がプッシャーの上面すれすれ）
const SWEEP_MOVE_TIME = (SWEEP_END_Z - SWEEP_START_Z) / SWEEP_SPEED;

/** 次のゴールドラッシュに必要な枚数 */
function sweepCost(): number {
  return SWEEP_BASE_COST * (sweepCount + 1);
}

/** いまゴールドラッシュできるか（投入待ちのコインの分は、もう使ったものとして数える） */
function canSweep(): boolean {
  return gameStarted && !paused && !halted && !sweep && !wave && !grandActive && usableCredit() - launcher.pending >= sweepCost();
}

/** ゴールドラッシュを始める */
function startSweep(): void {
  if (!canSweep()) return;
  credit -= sweepCost();
  sweepCount++;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, SWEEP_Y, SWEEP_START_Z),
  );
  // コインがバーに乗り上げにくいよう、摩擦は小さくする
  world.createCollider(RAPIER.ColliderDesc.cuboid(...SWEEP_HALF).setFriction(0.05), body);
  sweep = { body, time: 0, grand: false };
  sweepMesh.visible = true;
  slot.announce(`${SWEEP_NAME}！`, `${sweepCount} 回目`, 2.5);
  playSweep();
  updateSweepButton();
}

/** デバッグ用（2 キー）のゴールドラッシュ。手持ちを使わず、レベルも上げずに、上の段を押し出すだけ */
function startDebugSweep(): void {
  if (debugEventBusy()) return;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, SWEEP_Y, SWEEP_START_Z),
  );
  world.createCollider(RAPIER.ColliderDesc.cuboid(...SWEEP_HALF).setFriction(0.05), body);
  sweep = { body, time: 0, grand: false, debug: true };
  sweepMesh.visible = true;
  slot.announce(`${SWEEP_NAME}！`, "デバッグ（レベルは上がりません）", 2.5);
  playSweep();
  updateSweepButton();
}

/** デバッグ用のキーで一掃を始められない状態か（ほかの一掃の途中など） */
function debugEventBusy(): boolean {
  return !gameStarted || halted || !!sweep || !!wave || grandActive;
}

/** ゴールドラッシュのバーを動かす（物理の 1 ステップごと） */
function stepSweep(): void {
  if (!sweep) return;
  sweep.time += STEP;
  // 現れてから少し待ち、なめらかに加速・減速しながら手前へ進む
  const u = THREE.MathUtils.clamp((sweep.time - SWEEP_FADE) / SWEEP_MOVE_TIME, 0, 1);
  const k = u * u * (3 - 2 * u);
  sweep.body.setNextKinematicTranslation({ x: 0, y: SWEEP_Y, z: SWEEP_START_Z + (SWEEP_END_Z - SWEEP_START_Z) * k });
  if (sweep.time >= SWEEP_FADE * 2 + SWEEP_MOVE_TIME) {
    world.removeRigidBody(sweep.body);
    const grand = sweep.grand;
    const debug = sweep.debug ?? false;
    sweep = null;
    sweepMesh.visible = false;
    if (grand) {
      // 全段一掃の後半：続けて下の段のバーを出す（レベルは上がらない）
      startWave(0, true);
      return;
    }
    if (debug) {
      updateSweepButton();
      return;
    }
    const added = addBonusItem();
    const hardBefore = appliedHard;
    applyStage();
    const level = levelOf(sweepCount);
    // レベルが上がったこと・ボーナス物が増えたこと・台が変わったことをまとめて知らせる
    const items = added ? `・${added}が増えた` : "";
    if (level === CLEAR_LEVEL && !cleared) {
      // クリア：お知らせの後、少し待ってからクリアの画面を出す
      slot.announce(`LEVEL ${level}　CLEAR!`, `台が金色になった${items}`, 3.5);
      cleared = true;
      clearDelay = CLEAR_DIALOG_DELAY;
      playJackpot();
    } else {
      const sub =
        level <= CLEAR_LEVEL
          ? `払い出しアップ・台が変化${items}`
          : `${appliedHard !== hardBefore ? "台が厳しくなった" : "払い出しはそのまま"}${items}`;
      slot.announce(`LEVEL ${level}`, sub, 3.5);
      playFanfare();
    }
    updateSweepButton();
  }
}

/** バーの見た目を物理に合わせる（毎フレーム） */
function syncSweepMesh(): void {
  if (!sweep) return;
  const t = sweep.body.translation();
  sweepMesh.position.set(t.x, t.y, t.z);
  // 最初と最後の SWEEP_FADE 秒で、現れたり消えたりする
  const total = SWEEP_FADE * 2 + SWEEP_MOVE_TIME;
  const a = Math.min(1, sweep.time / SWEEP_FADE, (total - sweep.time) / SWEEP_FADE);
  sweepMat.opacity = 0.85 * Math.max(0, a);
  // 明るさを細かく脈打たせる
  if (sweep.grand) setGrandColor(sweepMat, sweep.time);
  else sweepMat.color.setHex(0xff8a20).multiplyScalar(1.3 + 0.5 * Math.sin(sweep.time * 20));
}

// ---------------------------------------------------------------
// ビッグウェーブ：獲得が 5,000 枚に達するごとに 1 回起きるイベント。
// 光る青いバーが下の段をプッシャーの前から手前の端まで進み、下の段のコインをまとめて受け皿へ押し出す
// （ゴールドラッシュは上の段から下の段へ押し出すが、こちらは下の段から受け皿へ押し出す）。
// 押し出されたコインは、ふつうに獲得（チェッカーを通ればポイント）になる。
// 途中でサイドの落とし口に落ちないよう、バーが動いている間は落とし口にふたをする
// ---------------------------------------------------------------
const WAVE_NAME = "ビッグウェーブ"; // 画面に出す名前
const WAVE_EVERY = 5000; // 獲得がこの枚数に達するごとに起きる
const WAVE_SPEED = 2.0; // バーが進む速さ（1 秒あたり）
const WAVE_FADE = 0.6; // バーが現れる・消えるのにかかる秒数（現れる間にふたを閉める）
const WAVE_TAIL = 1.5; // バーが消えてから、押し出したコインが落ち切るのを待つ秒数（その後に枚数を知らせる）
const WAVE_HALF_H = 0.3; // バーの高さの半分
const WAVE_HALF_D = 0.12; // バーの奥行きの半分
const WAVE_Y = 0.02 + WAVE_HALF_H; // バーの中心の高さ（下面が台の上面すれすれ）
const WAVE_END_Z = FRONT_Z + 0.4; // バーが止まる位置（台の手前の端より先まで押し切る）

/** 獲得が won 枚のときの、次にビッグウェーブが起きる獲得枚数 */
function waveTargetAfter(won: number): number {
  return (Math.floor(won / WAVE_EVERY) + 1) * WAVE_EVERY;
}
let nextWaveAt = WAVE_EVERY;
/** ビッグウェーブの進み具合（null なら起きていない） */
let wave: {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  time: number;
  wonAtStart: number;
  startZ: number; // バーが現れた位置
  moveTime: number; // バーが手前の端まで進むのにかかる秒数
  grand: boolean; // 全段一掃（ゴッド・ストーム）の後半として動かしているか
} | null = null;
const waveMat = new THREE.MeshBasicMaterial({ color: 0x40d0ff, transparent: true, opacity: 0, toneMapped: false });
// 大きさ 1 の箱を、バーの幅に合わせて伸び縮みさせて使う
const waveMesh = new THREE.Mesh(new THREE.BoxGeometry(1, WAVE_HALF_H * 2, WAVE_HALF_D * 2), waveMat);
waveMesh.visible = false;
scene.add(waveMesh);

/** 奥行き z の位置でのバーの横幅の半分（斜めの壁に合わせて、手前ほど短くする） */
function waveHalfW(z: number): number {
  return wallX(z + WAVE_HALF_D) - 0.05;
}

/** 獲得が次の区切りに達したら、ビッグウェーブを始める（物理の 1 ステップごと） */
function checkWave(): void {
  if (wave || sweep || grandActive || won - gainInFlight < nextWaveAt) return;
  const reached = nextWaveAt;
  nextWaveAt = waveTargetAfter(won - gainInFlight);
  startWave(reached);
}

/** ビッグウェーブを始める（reached は達した獲得枚数） */
function startWave(reached: number, grand = false, debug = false): void {
  // バーはプッシャーの中（前面のすぐ奥）に出す。コインと重なった位置に出すと、
  // 重なりを解こうとしてコインが大きくはじき飛ばされるため
  const startZ = pusherFrontZ(pusherPhase) - WAVE_HALF_D - 0.03;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, WAVE_Y, startZ),
  );
  // コインがバーに乗り上げにくいよう、摩擦は小さくする
  const collider = world.createCollider(
    RAPIER.ColliderDesc.cuboid(waveHalfW(startZ), WAVE_HALF_H, WAVE_HALF_D).setFriction(0.05),
    body,
  );
  const moveTime = (WAVE_END_Z - startZ) / WAVE_SPEED;
  // 全段一掃の後半では、獲得枚数を前半の始まりから数える
  wave = { body, collider, time: 0, wonAtStart: grand ? grandWonAtStart : won, startZ, moveTime, grand };
  waveMesh.visible = true;
  if (debug) slot.announce(`${WAVE_NAME}！`, "デバッグ", 3);
  else if (!grand) slot.announce(`${WAVE_NAME}！`, `獲得 ${reached.toLocaleString()} 枚達成`, 3);
  playSweep();
  updateSweepButton();
}

/** デバッグ用（3 キー）のビッグウェーブ。獲得枚数に関係なく起こす（次に起きる獲得枚数は変えない） */
function startDebugWave(): void {
  if (debugEventBusy()) return;
  startWave(0, false, true);
}

/** ビッグウェーブのバーを動かす（物理の 1 ステップごと） */
function stepWave(): void {
  if (!wave) return;
  wave.time += STEP;
  // 現れてから少し待ち（その間にふたが閉まる）、なめらかに加速・減速しながら手前へ進む
  const u = THREE.MathUtils.clamp((wave.time - WAVE_FADE) / wave.moveTime, 0, 1);
  const k = u * u * (3 - 2 * u);
  const z = wave.startZ + (WAVE_END_Z - wave.startZ) * k;
  wave.body.setNextKinematicTranslation({ x: 0, y: WAVE_Y, z });
  wave.collider.setHalfExtents({ x: waveHalfW(z), y: WAVE_HALF_H, z: WAVE_HALF_D });
  const moveEnd = WAVE_FADE * 2 + wave.moveTime;
  if (wave.body.isEnabled() && wave.time >= moveEnd) {
    // バーを消し、押し出したコインが落ち切るのを待つ
    wave.body.setEnabled(false);
    waveMesh.visible = false;
  }
  if (wave.time >= moveEnd + WAVE_TAIL) {
    const n = won - wave.wonAtStart;
    world.removeRigidBody(wave.body);
    const grand = wave.grand;
    wave = null;
    if (grand) {
      grandActive = false;
      slot.announce(`${GRAND_NAME} 終了`, `台の上から ${n} 枚獲得！`, 4);
    } else {
      slot.announce(`${WAVE_NAME}終了`, `下の段から ${n} 枚獲得！`, 3);
    }
    playFanfare();
    updateSweepButton();
  }
}

/** バーの見た目を物理に合わせる（毎フレーム） */
function syncWaveMesh(): void {
  if (!wave || !waveMesh.visible) return;
  const t = wave.body.translation();
  waveMesh.position.set(t.x, t.y, t.z);
  waveMesh.scale.x = waveHalfW(t.z) * 2;
  // 最初と最後の WAVE_FADE 秒で、現れたり消えたりする
  const total = WAVE_FADE * 2 + wave.moveTime;
  const a = Math.min(1, wave.time / WAVE_FADE, (total - wave.time) / WAVE_FADE);
  waveMat.opacity = 0.85 * Math.max(0, a);
  // 明るさを細かく脈打たせる
  if (wave.grand) setGrandColor(waveMat, wave.time);
  else waveMat.color.setHex(0x40d0ff).multiplyScalar(1.3 + 0.5 * Math.sin(wave.time * 20));
}

// ---------------------------------------------------------------
// ゴッド・ストーム（全段一掃）：ボーナス物・スロット・JP 抽選の「？？？」がすべて解放されたときに、
// 1 回だけ起きるイベント。ゴールドラッシュのバーで上の段のコインを下の段へ押し出し、
// 続けてビッグウェーブのバーで下の段のコインを受け皿へ押し出す（台の上のコインをすべて押し出す）。
// バーは虹色に光り、間はサイドの落とし口にふたをする。レベルは上がらない
// ---------------------------------------------------------------
const GRAND_NAME = "ゴッド・ストーム"; // 画面に出す名前
let grandDone = false; // 全段一掃を済ませたか（1 回だけ起きる）
let grandActive = false; // 全段一掃の途中か
let grandWonAtStart = 0; // 全段一掃を始めたときの獲得枚数（終わったときに獲得した枚数を知らせる）

/** ボーナス物・スロット・JP 抽選の「？？？」がすべて解放されたか */
function allRevealed(): boolean {
  return (
    BONUS_UNLOCKS.every((u) => unlockedKinds.has(u.name)) &&
    specialUnlocked &&
    PAYOUTS.every((_, i) => slotSeen.has(i)) &&
    JP_RANKS.every((r) => jpSeen.has(r)) &&
    jpSeen.has("JP")
  );
}

/** すべて解放されたら、全段一掃を始める（物理の 1 ステップごと）。ほかの一掃の途中なら終わるまで待つ */
function checkGrand(): void {
  if (grandDone || sweep || wave || !allRevealed()) return;
  grandDone = true;
  startGrand();
}

/**
 * 全段一掃を始める（まず上の段のバーを出す）
 * @param debug デバッグ用（4 キー）か。「？？？」が残っていても起こし、解放もしない（本来の 1 回は残る）
 */
function startGrand(debug = false): void {
  if (sweep || wave) return;
  grandActive = true;
  grandWonAtStart = won;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, SWEEP_Y, SWEEP_START_Z),
  );
  world.createCollider(RAPIER.ColliderDesc.cuboid(...SWEEP_HALF).setFriction(0.05), body);
  sweep = { body, time: 0, grand: true };
  sweepMesh.visible = true;
  slot.announce(`${GRAND_NAME}！！`, debug ? "デバッグ" : "すべての ？？？ を解放！ 台の上を一掃", 5);
  playJackpot();
  updateSweepButton();
}

/** デバッグ用（4 キー）のゴッド・ストーム */
function startDebugGrand(): void {
  if (debugEventBusy()) return;
  startGrand(true);
}

/** 全段一掃のバーの色：虹色に回しながら、細かく脈打たせる */
function setGrandColor(mat: THREE.MeshBasicMaterial, time: number): void {
  mat.color.setHSL((time * 0.8) % 1, 1, 0.6).multiplyScalar(1.2 + 0.5 * Math.sin(time * 20));
}

/** ボーナス物をランダムに 1 つ増やす（払い出し口から落としてくる）。増えた物の名前を返す */
function addBonusItem(): string | null {
  // 特別なボーナス物は上限の数に含めない
  if (bonusItems.filter((b) => b.kind !== SPECIAL_KIND).length >= MAX_BONUS_ITEMS) return null;
  const kind = pickBonusKind();
  bonusItems.push(new BonusItem(kind, null));
  return kind.name;
}

// ゴールドラッシュのボタン（画面の右下）
const sweepBtn = document.createElement("button");
sweepBtn.id = "sweepBtn";
sweepBtn.className = "gameUi";
document.body.appendChild(sweepBtn);
sweepBtn.addEventListener("click", () => {
  unlockAudio();
  if (!DEMO_MODE) startSweep();
});
let sweepBtnState = "";
/** ボタンの表示を更新する（内容が変わったときだけ書き換える） */
function updateSweepButton(): void {
  const enabled = canSweep() && !DEMO_MODE;
  const state = `${sweepCost()}|${enabled}|${!!sweep}|${grandActive}`;
  if (state === sweepBtnState) return;
  sweepBtnState = state;
  sweepBtn.disabled = !enabled;
  sweepBtn.innerHTML =
    `<span class="title">${grandActive ? GRAND_NAME : sweep ? `${SWEEP_NAME}中…` : SWEEP_NAME}</span>` +
    `<span class="cost">${sweepCost()} 枚</span>` +
    `<span class="count key">G キー</span>`;
}

// スマホ・タブレット用の「↑」「↓」「投入」ボタン（タッチ操作の端末だけに出す。PC では style.css で隠す）
if (!DEMO_MODE) {
  createTouchPad({
    keys,
    enabled: canOperate,
    nudge: (dir) => setLauncherAim(launcherTargetAim + dir * AIM_NUDGE),
    drop: () => launcher.drop(),
    onPress: unlockAudio,
  });
}

// 左上の「手持ち」の枠：いまコインを投入できる（手持ちが 1 枚以上ある）ときは黄色、0 枚のときは灰色にする
const creditItem = creditEl.closest(".item")!;
let creditItemState = "";
/** 「手持ち」の枠の色を更新する（状態が変わったときだけ書き換える） */
function updateCreditItem(): void {
  const state = usableCredit() - launcher.pending > 0 ? "ready" : "empty";
  if (state === creditItemState) return;
  creditItemState = state;
  creditItem.classList.toggle("ready", state === "ready");
  creditItem.classList.toggle("empty", state === "empty");
}

// 目押しのボタン（ゴールドラッシュのボタンの上。S キーと同じ働き）
const manualBtn = document.createElement("button");
manualBtn.id = "manualBtn";
manualBtn.className = "gameUi";
if (!DEMO_MODE) document.body.appendChild(manualBtn);
manualBtn.addEventListener("click", () => {
  unlockAudio();
  if (!paused && !halted) slot.pressStop();
});
let manualBtnState = "";
/** 目押しのボタンの表示を更新する（内容が変わったときだけ書き換える） */
function updateManualButton(): void {
  const mode = paused || halted ? "off" : slot.manualActive ? "stop" : slot.canStartManual ? "start" : "off";
  if (mode === manualBtnState) return;
  manualBtnState = mode;
  manualBtn.disabled = mode === "off";
  manualBtn.classList.toggle("stop", mode === "stop");
  const [title, sub] =
    mode === "stop" ? ["ストップ", "リールを止める"] : mode === "start" ? ["目押し", "保留を 1 つ使う"] : ["目押し", "回り始めに押せます"];
  manualBtn.innerHTML =
    `<span class="title">${title}</span><span class="sub">${sub}</span><span class="count key">S キー</span>`;
}

// ---------------------------------------------------------------
// ステージ：レベルが上がるたびに 1 つ上がる（LEVEL 10 で最終ステージ。そこでクリア）。
// 1 段ごとに、少しずつ次のように変わる
//   ・プッシャーが速くなる（1 往復 3.2 秒 → 2.6 秒）
//   ・チェッカーが広がる（幅 1.8 → 2.8）
//   ・JP の最初の枚数が増える（150 枚 → 420 枚）
//   ・台の枠と背景の色が変わる（赤 → 紫 → 青 → 緑 → 金）
// クリア後（エンドレス）は、レベルが上がるたびに台が厳しくなる（LEVEL 20 でいちばん厳しくなる）
//   ・チェッカーが狭くなる（幅 2.8 → 1.8）
//   ・プッシャーの押し出す距離が短くなる（2.0 → 1.4）
//   ・台の枠と背景の色が、金から暗い赤へ変わる
//   ・払い出しと JP の最初の枚数は、LEVEL 10 のまま増えない（ゴールドラッシュの必要枚数は増え続ける）
// ---------------------------------------------------------------
const BG_COLOR = scene.background as THREE.Color;

/**
 * 画面に出すレベル（ゴールドラッシュの回数 + 1。上限なく増え続ける）。
 * 台の見た目などの変化（ステージ）は LEVEL 24 で止まるが、
 * 払い出しはその後も増えるので、レベルは止めずに数え続ける
 */
function levelOf(count: number): number {
  return count + 1;
}

/**
 * いまのステージ（台の変化の段階）。レベルが上がるたびに 1 つ上がる
 * （LEVEL 1 = 0、LEVEL 2 = 1 … LEVEL 10 = 9）。STAGE_MAX で止まる
 */
function stageLevel(): number {
  return Math.min(sweepCount, STAGE_MAX);
}

/** クリア後に台が厳しくなった段階（LEVEL 10 まで = 0、LEVEL 11 = 1 … LEVEL 20 = 10）。HARD_MAX で止まる */
function hardLevel(): number {
  return THREE.MathUtils.clamp(sweepCount - STAGE_MAX, 0, HARD_MAX);
}
let appliedStage = 0; // 最後に台へ反映したステージ（変わったかどうかの判断に使う）
let appliedHard = 0; // 最後に台へ反映した、クリア後の厳しさの段階

/** JP が出た後に戻る枚数（ステージで増える） */
function jpBase(): number {
  return JP_BASE + JP_BASE_PER_STAGE * stageLevel();
}

/** いまのステージに合わせて台を変える */
function applyStage(): void {
  appliedStage = stageLevel();
  appliedHard = hardLevel();
  const t = appliedStage / STAGE_MAX;
  const h = appliedHard / HARD_MAX;
  pusherPeriod = THREE.MathUtils.lerp(PUSHER_PERIOD_START, PUSHER_PERIOD_END, t);
  // チェッカーはクリアまでは広がり、クリア後は狭くなっていく
  const checkerW = THREE.MathUtils.lerp(CHECKER_HALF_W_START, CHECKER_HALF_W_END, t);
  setCheckerWidth(THREE.MathUtils.lerp(checkerW, CHECKER_HALF_W_START, h));
  pusherFrontMaxTarget = THREE.MathUtils.lerp(PUSHER_FRONT_MAX, PUSHER_FRONT_MAX_HARD, h);
  // 色相を赤（0.96）から、紫・青・緑を通って金（0.13 + 1）へ少しずつ回す。
  // クリア後は、金（0.13）からだいだいを通って暗い赤（-0.02）へ戻していく
  const hue = (0.96 - t * 0.83 - h * 0.15 + 2) % 1;
  // HSL は画面に見える色（sRGB）として指定する
  frameMat.color.setHSL(hue, 0.5 + h * 0.2, 0.24 + t * 0.06 - h * 0.1, THREE.SRGBColorSpace);
  BG_COLOR.setHSL(hue, 0.25 + h * 0.15, 0.1 + t * 0.02 - h * 0.05, THREE.SRGBColorSpace);
  if (jpPool < jpBase()) jpPool = jpBase();
}

// ---------------------------------------------------------------
// フィーバー：777 がそろったときと JP が出たときに始まる 30 秒間。
// サイドの落とし口にふたがされ、払い出し（スロット・ボーナス物）が 2 倍になる（JP 抽選は 2 倍にしない）
// ---------------------------------------------------------------
let feverLeft = 0; // フィーバーの残り秒数
const feverEl = document.createElement("div");
feverEl.id = "fever";
document.body.appendChild(feverEl);

function feverMultiplier(): number {
  return feverLeft > 0 ? FEVER_MULTIPLIER : 1;
}

/** フィーバーを始める（フィーバー中なら延長する） */
function startFever(): void {
  feverLeft = Math.min(FEVER_MAX, feverLeft + FEVER_TIME);
}

/** フィーバーの表示とふたを更新する（毎フレーム） */
function updateFever(time: number): void {
  const on = feverLeft > 0;
  syncCovers();
  feverCoverColor.setHSL((time * 0.8) % 1, 1, 0.6);
  for (const c of sideCovers) (c.mesh.material as THREE.MeshBasicMaterial).color.copy(feverCoverColor);
  if (on) {
    feverEl.textContent = `FEVER！ 払い出し ×${FEVER_MULTIPLIER}・サイド封鎖 残り ${Math.ceil(feverLeft)} 秒`;
  }
  feverEl.classList.toggle("on", on);
}

// ---------------------------------------------------------------
// 特別なボーナス物（王冠）：777 が 3 回そろうと、1 つだけ現れる
// ---------------------------------------------------------------
let specialUnlocked = false;

/** ボーナス物の解放の条件を調べ、満たしたものを台の上に 1 つ出す */
function checkBonusUnlocks(): void {
  for (const u of BONUS_UNLOCKS) {
    if (unlockedKinds.has(u.name) || u.progress() < u.target) continue;
    unlockedKinds.add(u.name);
    const kind = BONUS_KINDS.find((k) => k.name === u.name)!;
    bonusItems.push(new BonusItem(kind, null));
    slot.announce(`${u.name}が出現！`, `${u.label} ${u.target.toLocaleString()} ${u.label === "777" ? "回" : "枚"}達成`, 4);
    playJackpot();
  }
}

function checkSpecialUnlock(): void {
  if (specialUnlocked || sevenCount < SPECIAL_UNLOCK_SEVENS) return;
  specialUnlocked = true;
  bonusItems.push(new BonusItem(SPECIAL_KIND, null));
  slot.announce(`${SPECIAL_KIND.name}が出現！`, `777 ${SPECIAL_UNLOCK_SEVENS} 回達成`, 4);
  playJackpot();
}

// ---------------------------------------------------------------
// 画面左の情報（ステージ・ボーナス物の払い出し枚数）
// ---------------------------------------------------------------
const infoEl = document.createElement("div");
infoEl.id = "info";
infoEl.className = "gameUi";
// 狭い画面では、ふだんは「LEVEL」の行だけを出し、押すと一覧を開く（CSS の .open を参照）。
// 広い画面では一覧を常に出していて、押しても見た目は変わらない
infoEl.addEventListener("click", () => infoEl.classList.toggle("open"));
document.body.appendChild(infoEl);
let infoState = "";
function updateInfo(): void {
  // ボーナス物とスロットを 1 つの表にまとめ、数字と「枚」の位置が上下でそろうようにする
  const row = (name: string, n: number, cls = "") =>
    `<tr class="${cls}"><td>${name}</td><td class="num">${n}</td><td class="unit">枚</td></tr>`;
  const head = (text: string) => `<tr class="head"><td colspan="3">${text}</td></tr>`;
  // ボーナス物は払い出し枚数の多い順に並べる。王冠は出現する前から同じ位置（一番上）に置き、
  // 出現するまでは名前と枚数の代わりに「？？？」と 777 の回数を出す
  const kinds = [...BONUS_KINDS, SPECIAL_KIND].sort((a, b) => bonusValue(b) - bonusValue(a));
  const rows = [
    // 見出しには、台に出てくるボーナス物の合計の数（最初の 1 個＋解放・レベルアップで増えた数）を出す
    head(`ボーナス物（合計 ${bonusItems.length} 個）`),
    ...kinds.map((k) => {
      const u = BONUS_UNLOCKS.find((x) => x.name === k.name);
      if (u && !unlockedKinds.has(k.name)) {
        // まだ解放していない物は、名前と枚数を隠して、解放の条件の進み具合を出す
        const n = Math.max(0, Math.min(u.progress(), u.target));
        return `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span>${u.label} ${n.toLocaleString()} / ${u.target.toLocaleString()}</span></div></td></tr>`;
      }
      // まだ一度も受け皿に落ちていない物には「初回 ×2」の印を付ける
      const name = bonusGot.has(k.name) ? k.name : `${k.name}<span class="first">初回×2</span>`;
      if (k !== SPECIAL_KIND) return row(name, bonusValue(k));
      if (specialUnlocked) return row(name, bonusValue(k), "special");
      const sevens = Math.min(sevenCount, SPECIAL_UNLOCK_SEVENS);
      return `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span>777 ${sevens} / ${SPECIAL_UNLOCK_SEVENS}</span></div></td></tr>`;
    }),
  ];
  // スロットの払い出し枚数（図柄ごと）。まだそろったことのない図柄は「？？？」にして隠す
  rows.push(
    head("スロット"),
    ...PAYOUTS.map((p, i) =>
      slotSeen.has(i)
        ? row(`${SYMBOL_NAMES[i]} そろい`, boosted(p))
        : `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span>初回 ×2</span></div></td></tr>`,
    ),
  );
  // JP 抽選の穴（ランク）ごとの払い出し枚数。まだ玉が入ったことのないランクは「？？？」にして隠す。
  // JP の行は、いまたまっている JP の枚数を出す（JP は初回 ×2 にしないので、隠している間も印は出さない）
  rows.push(
    head("JP 抽選"),
    jpSeen.has("JP")
      ? row("JP", Math.floor(jpPool), "special")
      : `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span></span></div></td></tr>`,
    ...JP_RANKS.map((r) =>
      jpSeen.has(r)
        ? row(`${r} ランク`, pocketValue(r))
        : `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span>初回 ×2</span></div></td></tr>`,
    ),
  );
  // クリアまでは「LEVEL 3 / 10」のように残りを、クリアしたら「CLEAR」、その先は「エンドレス」と出す
  const level = levelOf(sweepCount);
  const stage = `LEVEL ${level}${level < CLEAR_LEVEL ? ` / ${CLEAR_LEVEL}` : level === CLEAR_LEVEL ? "　CLEAR" : "（エンドレス）"}`;
  const cols = `<colgroup><col class="name"><col class="num"><col class="unit"></colgroup>`;
  const html = `<div class="stage">${stage}</div><table>${cols}${rows.join("")}</table>`;
  if (html === infoState) return;
  infoState = html;
  infoEl.innerHTML = html;
}

// ---------------------------------------------------------------
// 保存と、タイトル画面（はじめから・つづきから）
// ---------------------------------------------------------------
const SAVE_KEY = "coinPusherClaude.save.v1";
let gameStarted = DEMO_MODE; // タイトル画面の間は false（物理を止め、操作を受け付けない）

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

function readSave(): SaveData | null {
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
function saveBlockedReason(): string | null {
  if (clearDelay >= 0) return "クリア演出中"; // ここで保存すると、読み込んだときにクリアの画面が出なくなるため
  if (jp.active) return "JP 抽選中";
  if (grandActive) return `${GRAND_NAME}中`;
  if (sweep) return `${SWEEP_NAME}中`;
  if (wave) return `${WAVE_NAME}中`;
  return null;
}

function saveGame(): boolean {
  if (saveBlockedReason()) return false;
  const data: SaveData = {
    version: 1,
    savedAt: Date.now(),
    credit,
    won,
    sideLost,
    sweepCount,
    jpPool,
    jpQueue,
    payoutLeft,
    checkerPoints,
    // リールが回っている途中なら、その回の分を保留に戻して保存する（つづきからで回し直す）
    stock: Math.min(STOCK_MAX, slot.stock + (slot.spinning ? 1 : 0)),
    feverLeft,
    specialUnlocked,
    pusherPhase,
    checkerLocked,
    sevenCount,
    unlocked: [...unlockedKinds],
    continueUsed,
    slotSeen: [...slotSeen],
    bonusGot: [...bonusGot],
    jpSeen: [...jpSeen],
    grandDone,
    cleared,
    playTime,
    inserted: insertedTotal,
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

function loadGame(data: SaveData): void {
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
  credit = data.credit;
  won = data.won;
  sideLost = data.sideLost;
  sweepCount = data.sweepCount;
  jpPool = data.jpPool;
  jpQueue = data.jpQueue;
  payoutLeft = data.payoutLeft + outside;
  checkerPoints = data.checkerPoints;
  slot.checkerPoints = checkerPoints;
  slot.stock = data.stock;
  feverLeft = data.feverLeft;
  specialUnlocked = data.specialUnlocked;
  checkerLocked = data.checkerLocked ?? false;
  sevenCount = data.sevenCount ?? 0;
  unlockedKinds.clear();
  for (const name of data.unlocked ?? BONUS_KINDS.map((k) => k.name)) unlockedKinds.add(name);
  continueUsed = data.continueUsed ?? false;
  // 古い保存データでは、初回 ×2 はもう使ったものとして扱う（すでに遊んでいた分に後から付けないため）
  slotSeen.clear();
  for (const i of data.slotSeen ?? PAYOUTS.map((_, i) => i)) slotSeen.add(i);
  bonusGot.clear();
  for (const name of data.bonusGot ?? ALL_KINDS.map((k) => k.name)) bonusGot.add(name);
  jpSeen.clear();
  for (const r of data.jpSeen ?? [...JP_RANKS, "JP"]) jpSeen.add(r);
  // すでにすべて解放済みの古い保存データでは、全段一掃は済んだものとする（読み込んだだけで起きないように）
  grandDone = data.grandDone ?? allRevealed();
  // クリアの記録がない古い保存データでは、すでに LEVEL 10 以上ならクリア済みとする
  // （読み込んだだけでクリアの画面が出ないように）
  cleared = data.cleared ?? levelOf(data.sweepCount) >= CLEAR_LEVEL;
  // 遊んだ時間と投入した枚数は、記録のない古い保存データでは 0 から数え直す（自己ベストには数えない）
  playTime = data.playTime ?? 0;
  insertedTotal = data.inserted ?? 0;
  statsComplete = data.playTime !== undefined;
  nextWaveAt = waveTargetAfter(won);
  pusherPhase = data.pusherPhase;
  applyStage();
  pusherFrontMax = pusherFrontMaxTarget; // 読み込んだときは、押し出す位置をすぐに合わせる
  pusherBody.setTranslation({ x: 0, y: PUSHER_CENTER_Y, z: pusherFrontZ(pusherPhase) - PUSHER_HALF_D }, true);
  applyStage();
}

// ---------------------------------------------------------------
// 画面左下の操作ボタン（保存・一時停止・音の設定）
// ---------------------------------------------------------------
const controlsEl = document.createElement("div");
controlsEl.id = "controls";
controlsEl.className = "gameUi";
document.body.appendChild(controlsEl);

// 保存ボタン（デモモードにはない）
const saveBtn = document.createElement("button");
saveBtn.id = "saveBtn";
saveBtn.textContent = "保存";
if (!DEMO_MODE) controlsEl.appendChild(saveBtn);

// 一時停止（すべてのモードで使える。P キーでも切り替えられる）
let paused = false;
let halted = false; // コンティニューの確認中とゲームオーバーの後は、ゲームを止める
const pauseBtn = document.createElement("button");
pauseBtn.id = "pauseBtn";
controlsEl.appendChild(pauseBtn);
const pauseOverlay = document.createElement("div");
pauseOverlay.id = "pauseOverlay";
pauseOverlay.innerHTML = `<div class="label">PAUSE</div><div class="hint">${usesTouchPad() ? "「再開」ボタンで続きから遊べます" : "「再開」ボタンか P キーで続きから遊べます"}</div>`;
document.body.appendChild(pauseOverlay);

function setPaused(p: boolean): void {
  paused = p;
  // 名前の部分（.lbl）は、スマホの縦向きでは止めていないときだけ隠して、記号だけにする（style.css）
  pauseBtn.innerHTML = paused ? `▶<span class="lbl"> 再開</span>` : `❚❚<span class="lbl"> 一時停止</span>`;
  pauseBtn.classList.toggle("active", paused);
  pauseOverlay.classList.toggle("on", paused);
  // 一時停止中は、音も画面の文字の点滅などの動きもすべて止める
  setAudioPaused(paused);
  document.body.classList.toggle("paused", paused);
  keys.clear(); // 押しっぱなしの矢印キーが再開後に残らないようにする
  updateSweepButton();
}
setPaused(false);
pauseBtn.addEventListener("click", () => {
  unlockAudio();
  if (halted) return;
  setPaused(!paused);
});

// 音の設定（ON/OFF と音量 0〜10）。この端末のブラウザーに覚えておく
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
const soundGroup = document.createElement("div");
soundGroup.id = "soundGroup";
soundGroup.innerHTML =
  `<button id="soundToggle"></button>` +
  `<button id="volDown" title="音量を下げる">−</button>` +
  `<span id="volLevel"></span>` +
  `<button id="volUp" title="音量を上げる">＋</button>`;
// スマホの縦向きでは、音の設定をまとめた小さなボタン（「🔊 5」）だけを並べ、押すと音の設定の小窓を開く
// （画面の上の「LEVEL」と同じ行に収めるため。小窓の位置と表示は style.css で決める）
const soundMini = document.createElement("button");
soundMini.id = "soundMini";
soundMini.title = "音の設定";
controlsEl.appendChild(soundMini);
controlsEl.appendChild(soundGroup);
soundMini.addEventListener("click", () => {
  unlockAudio();
  controlsEl.classList.toggle("soundOpen");
});
// 小窓の外を押したら閉じる
document.addEventListener("pointerdown", (ev) => {
  const t = ev.target as Node | null;
  if (controlsEl.classList.contains("soundOpen") && t && !soundGroup.contains(t) && !soundMini.contains(t))
    controlsEl.classList.remove("soundOpen");
});
const soundToggle = soundGroup.querySelector<HTMLButtonElement>("#soundToggle")!;
const volDown = soundGroup.querySelector<HTMLButtonElement>("#volDown")!;
const volUp = soundGroup.querySelector<HTMLButtonElement>("#volUp")!;
const volLevelEl = soundGroup.querySelector<HTMLSpanElement>("#volLevel")!;

function applySound(): void {
  setSoundSettings(soundOn, soundLevel);
  soundToggle.textContent = soundOn ? "🔊 音 ON" : "🔇 音 OFF";
  soundToggle.title = "M キーでも切り替えられます";
  soundToggle.classList.toggle("off", !soundOn);
  volLevelEl.textContent = `音量 ${soundLevel}`;
  volDown.disabled = soundLevel <= 0;
  volUp.disabled = soundLevel >= 10;
  soundGroup.classList.toggle("muted", !soundOn);
  soundMini.textContent = soundOn ? `🔊 ${soundLevel}` : "🔇";
  soundMini.classList.toggle("off", !soundOn);
  try {
    localStorage.setItem(SOUND_KEY, JSON.stringify({ on: soundOn, level: soundLevel }));
  } catch {
    // 保存できなくても、この場の設定としては使える
  }
}
applySound();
function toggleSound(): void {
  soundOn = !soundOn;
  applySound();
}
soundToggle.addEventListener("click", () => {
  unlockAudio();
  toggleSound();
});
volDown.addEventListener("click", () => {
  unlockAudio();
  soundLevel--;
  applySound();
});
volUp.addEventListener("click", () => {
  unlockAudio();
  soundLevel++;
  // 音量を上げたときは、音が出ている状態にする
  soundOn = true;
  applySound();
});
// メニューへ戻るボタン（バトルモードと同じく、操作ボタンの並びの右端に置く）。
// スマホでは並びに入りきらないので、一時停止の画面の「メニューへ」から戻る（style.css）
const menuBtn = document.createElement("button");
menuBtn.id = "menuBtn";
menuBtn.textContent = "メニューへ";
controlsEl.appendChild(menuBtn);
menuBtn.addEventListener("click", () => {
  unlockAudio();
  confirmToMenu();
});
const pauseMenuBtn = document.createElement("button");
pauseMenuBtn.className = "toMenu";
pauseMenuBtn.textContent = "メニューへ";
pauseOverlay.appendChild(pauseMenuBtn);
// スマホ・タブレットでは、一時停止の画面に全画面の切り替えボタンも置く
const pauseFsBtn = createFullscreenButton();
if (pauseFsBtn) pauseOverlay.appendChild(pauseFsBtn);
pauseMenuBtn.addEventListener("click", () => {
  unlockAudio();
  confirmToMenu();
});

/** メニューの画面へ戻る（ページを読み込み直して、メニューを出す） */
function goToMenu(): void {
  location.href = location.pathname;
}

/**
 * メニューへ戻ってよいかを聞く。保存していない分が失われるので、保存してから戻るか、保存せずに戻るかを選んでもらう
 * （JP 抽選中などで保存できないときは、「保存して戻る」を押せなくし、理由を出す）
 */
function confirmToMenu(): void {
  // デモモードは保存しないので、聞かずに戻る
  if (DEMO_MODE) {
    goToMenu();
    return;
  }
  if (halted) return; // コンティニューの確認中とゲームオーバーの後は、その画面のボタンで戻る
  const wasPaused = paused;
  if (paused) setPaused(false);
  halted = true; // 聞いている間は、ゲームを止める
  setAudioPaused(true);
  const blocked = saveBlockedReason();
  dialogEl.innerHTML =
    `<div class="label menuAsk">メニューへ戻りますか？</div>` +
    `<div class="text">保存していない分は失われます。` +
    (blocked ? `<br>いまは${blocked}のため、保存できません。` : "") +
    `</div>` +
    `<div class="buttons">` +
    `<button id="menuSave"${blocked ? " disabled" : ""}>保存して戻る</button>` +
    `<button id="menuNoSave">保存せずに戻る</button>` +
    `<button id="menuCancel">やめる</button>` +
    `</div>`;
  dialogEl.classList.add("on");
  dialogEl.querySelector("#menuSave")!.addEventListener("click", () => {
    if (saveGame()) goToMenu();
    else showToast("保存に失敗しました");
  });
  dialogEl.querySelector("#menuNoSave")!.addEventListener("click", goToMenu);
  dialogEl.querySelector("#menuCancel")!.addEventListener("click", () => {
    dialogEl.classList.remove("on");
    halted = false;
    setAudioPaused(false);
    if (wasPaused) setPaused(true);
  });
}

const toastEl = document.createElement("div");
toastEl.id = "toast";
document.body.appendChild(toastEl);
let toastTimer = 0;
function showToast(text: string): void {
  toastEl.textContent = text;
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("on"), 1800);
}
saveBtn.addEventListener("click", () => {
  unlockAudio();
  const blocked = saveBlockedReason();
  if (blocked) showToast(`${blocked}は保存できません`);
  else if (saveGame()) showToast("保存しました");
  else showToast("保存に失敗しました");
});
let saveBtnState = "";
function updateSaveButton(): void {
  const blocked = saveBlockedReason();
  const state = blocked ?? "";
  if (state === saveBtnState) return;
  saveBtnState = state;
  // 保存できない理由（.why）は、スマホの縦向きでは隠して、ボタンを暗くするだけにする（style.css）
  saveBtn.innerHTML = blocked ? `保存<span class="why">（${blocked}は不可）</span>` : "保存";
  saveBtn.classList.toggle("blocked", !!blocked);
}

// ---------------------------------------------------------------
// コンティニューとゲームオーバー
//   手持ちが 0 枚のまま 10 秒たつと、コンティニューするかを聞く（1 回だけ）。
//   コンティニューすると、いまの状態のまま手持ちが 100 枚になる。
//   2 回目に手持ちが 0 枚のまま 10 秒たったときは、ゲームオーバーにする。
//   払い出しやスロット・JP 抽選の途中など、まだコインが増える見込みがある間は数えない
//   デモモードでは、コンティニューを聞かずにすぐゲームオーバーにし、10 秒後に最初からやり直す
//   （画面を操作できないので、手持ちが 0 枚のまま止まらず、遊び続ける様子を見せ続けるため）
// ---------------------------------------------------------------
const ZERO_WAIT = 10; // 手持ちが 0 枚のまま待つ秒数
const DEMO_RESTART_WAIT = 10; // デモモードで、ゲームオーバーから最初に戻るまでの秒数
let demoRestartLeft: number | null = null; // デモモードで最初に戻るまでの残り秒数（ゲームオーバー中だけ数える）
const CONTINUE_CREDIT = 100; // コンティニューしたときの手持ち
let zeroTime = 0; // 手持ちが 0 枚になってからの秒数
let continueUsed = false; // コンティニューを使ったか
const zeroEl = document.createElement("div");
zeroEl.id = "zeroWarn";
document.body.appendChild(zeroEl);
const dialogEl = document.createElement("div");
dialogEl.id = "dialog";
document.body.appendChild(dialogEl);

/** まだコインが増える見込みがあるか（払い出し・スロット・JP 抽選・光が飛んでいる途中） */
function coinsMayCome(): boolean {
  return payoutLeft > 0 || gainInFlight > 0 || slot.stock > 0 || slot.spinning || jp.active || jpQueue > 0;
}

/** 手持ちが 0 枚の時間を数え、10 秒たったらコンティニューかゲームオーバーにする（毎フレーム） */
function updateZeroCredit(dt: number): void {
  const zero = usableCredit() <= 0 && launcher.pending === 0 && !coinsMayCome();
  zeroTime = zero ? zeroTime + dt : 0;
  zeroEl.classList.toggle("on", zeroTime > 1);
  if (zeroTime > 1) {
    zeroEl.textContent = `手持ちが 0 枚です　あと ${Math.max(1, Math.ceil(ZERO_WAIT - zeroTime))} 秒`;
  }
  if (zeroTime < ZERO_WAIT) return;
  zeroTime = 0;
  zeroEl.classList.remove("on");
  if (DEMO_MODE) showDemoGameOver();
  else if (continueUsed) showGameOver();
  else showContinue();
}

/** デモモードのゲームオーバー。ボタンは置かず、数秒後に最初からやり直す */
function showDemoGameOver(): void {
  halted = true;
  demoRestartLeft = DEMO_RESTART_WAIT;
  dialogEl.innerHTML =
    `<div class="label over">GAME OVER</div>` +
    `<div class="text">獲得 ${won.toLocaleString()} 枚・LEVEL ${levelOf(sweepCount)}<br>` +
    `<span id="demoRestart"></span></div>`;
  dialogEl.classList.add("on");
  updateDemoRestart(0);
}

/** デモモードのゲームオーバー中に、最初に戻るまでの秒数を数える（毎フレーム。一時停止中は数えない） */
function updateDemoRestart(dt: number): void {
  if (demoRestartLeft === null) return;
  demoRestartLeft -= dt;
  if (demoRestartLeft <= 0) {
    demoRestartLeft = null;
    // ページを読み込み直して、最初の状態から始める（URL の ?demo はそのまま残る）
    location.reload();
    return;
  }
  const el = dialogEl.querySelector("#demoRestart");
  if (el) el.textContent = `${Math.ceil(demoRestartLeft)} 秒後に最初からやり直します`;
}

/** コンティニューするかを聞く */
function showContinue(): void {
  halted = true;
  dialogEl.innerHTML =
    `<div class="label">CONTINUE?</div>` +
    `<div class="text">コンティニューしますか？<br>いまの状態のまま、手持ち ${CONTINUE_CREDIT} 枚で続けられます（1 回だけ）</div>` +
    `<div class="buttons"><button id="continueYes">はい</button><button id="continueNo">いいえ</button></div>`;
  dialogEl.classList.add("on");
  dialogEl.querySelector("#continueYes")!.addEventListener("click", () => {
    unlockAudio();
    continueUsed = true;
    credit += CONTINUE_CREDIT;
    dialogEl.classList.remove("on");
    halted = false;
    slot.notice(`コンティニュー！ 手持ち ${CONTINUE_CREDIT} 枚`, 3);
  });
  dialogEl.querySelector("#continueNo")!.addEventListener("click", () => {
    unlockAudio();
    showGameOver();
  });
}

/** ゲームオーバーの画面を出す（タイトルへ戻るボタンだけを置く） */
function showGameOver(): void {
  halted = true;
  dialogEl.innerHTML =
    `<div class="label over">GAME OVER</div>` +
    `<div class="text">獲得 ${won.toLocaleString()} 枚・LEVEL ${levelOf(sweepCount)}</div>` +
    `<div class="buttons"><button id="toTitle">タイトルへ戻る</button></div>`;
  dialogEl.classList.add("on");
  dialogEl.querySelector("#toTitle")!.addEventListener("click", () => location.reload());
}

// ---------------------------------------------------------------
// クリア：LEVEL 10 になったらクリア。成績（遊んだ時間・投入した枚数・獲得枚数）を出し、
// エンドレスで続けるか、タイトルへ戻るかを選ぶ。いちばん短い時間でクリアした記録を残す。
// デモモードでは画面を出さず、そのまま続ける（デバッグモードでは自己ベストを記録しない）
// ---------------------------------------------------------------
const RECORD_KEY = "coinPusherClaude.record.v1";
const CLEAR_DIALOG_DELAY = 3; // クリアのお知らせから、クリアの画面を出すまでの秒数
let cleared = false; // LEVEL 10 のクリアを済ませたか
let clearDelay = -1; // クリアの画面を出すまでの残り秒数（-1 なら待っていない）
let playTime = 0; // 遊んだ時間（秒。一時停止中・コンティニューの確認中などは数えない）
let insertedTotal = 0; // 投入した枚数の合計
// 遊んだ時間を最初から数えているか（記録のない古い保存データから続けたときは false。自己ベストには数えない）
let statsComplete = true;

interface RecordData {
  bestClearTime?: number; // いちばん短いクリアの時間（秒）
}

function readRecord(): RecordData {
  try {
    return JSON.parse(localStorage.getItem(RECORD_KEY) ?? "{}") as RecordData;
  } catch {
    return {};
  }
}

/** 秒を「1 時間 02 分 03 秒」の形にする */
function formatTime(sec: number): string {
  const t = Math.floor(sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = t % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h} 時間 ${pad(m)} 分 ${pad(ss)} 秒` : `${m} 分 ${pad(ss)} 秒`;
}

/** クリアの画面を出すまでの時間を数える（毎フレーム。止まっている間は数えない） */
function updateClear(dt: number): void {
  if (clearDelay < 0) return;
  clearDelay -= dt;
  if (clearDelay < 0) showClear();
}

/** クリアの画面を出す */
function showClear(): void {
  if (DEMO_MODE) return; // デモモードは画面を出さずに、そのまま続ける
  // 自己ベスト（いちばん短いクリアの時間）を調べて、更新していれば記録する
  const record = readRecord();
  let bestText = "";
  if (!statsComplete) {
    bestText = "（保存データの記録がない分の時間は含まないため、自己ベストには数えません）";
  } else if (DEBUG_MODE) {
    bestText = "（デバッグモードでは自己ベストを記録しません）";
  } else if (record.bestClearTime === undefined || playTime < record.bestClearTime) {
    bestText = `<span style="color:#ffd75a;font-weight:bold">自己ベスト更新！</span>`;
    try {
      localStorage.setItem(RECORD_KEY, JSON.stringify({ ...record, bestClearTime: playTime }));
    } catch {
      // 記録できなくても、ゲームはそのまま続ける
    }
  } else {
    bestText = `自己ベスト ${formatTime(record.bestClearTime)}`;
  }
  halted = true;
  dialogEl.innerHTML =
    `<div class="label">CLEAR!</div>` +
    `<div class="text">LEVEL ${CLEAR_LEVEL} 達成！<br>` +
    `遊んだ時間 ${formatTime(playTime)}・投入 ${insertedTotal.toLocaleString()} 枚・獲得 ${won.toLocaleString()} 枚<br>` +
    `${bestText}<br>` +
    `<small>エンドレスで続けると、レベルが上がるたびに台が厳しくなります（払い出しは増えません）。<br>` +
    `タイトルへ戻ると、保存していない分は失われます。</small></div>` +
    `<div class="buttons"><button id="clearContinue">エンドレスで続ける</button><button id="clearToTitle">タイトルへ戻る</button></div>`;
  dialogEl.classList.add("on");
  dialogEl.querySelector("#clearContinue")!.addEventListener("click", () => {
    unlockAudio();
    dialogEl.classList.remove("on");
    halted = false;
    slot.notice("エンドレス スタート！", 3);
  });
  dialogEl.querySelector("#clearToTitle")!.addEventListener("click", () => location.reload());
}

/** タイトル画面を出す（止まったゲーム画面の上に重ねる） */
function showTitle(): void {
  document.body.classList.add("titleMode");
  const title = document.createElement("div");
  title.id = "title";
  const data = readSave();
  let info = "保存したデータはありません";
  if (data) {
    const d = new Date(data.savedAt);
    info =
      `保存日時 ${d.toLocaleString("ja-JP")}<br>` +
      `手持ち ${data.credit} 枚・獲得 ${data.won} 枚・LEVEL ${levelOf(data.sweepCount)}`;
  }
  // バトルモードの組み合わせのボタン。1 回押すだけで始められるよう、全部の組み合わせを表に並べる
  // （行が人数、列がシングルスとダブルス。シングルスは 3 人以上の組み合わせがないので空ける）。
  // シングルスとダブルスは、文字で見分けなくてよいよう、ボタンと列の見出しの色を分ける。
  // ボタンの中に、2 つのチームの札（人は「1P」〜「4P」をチームの色で、CPU は灰色）を VS で分けて並べ、
  // だれがどちらのチームで、CPU が何人いるかを、ひと目でわかるようにする。
  // どの組み合わせも 8 組のトーナメントで、人のいるチームがそれぞれ 1 組として出場する（人どうしは、表で当たれば戦う）
  const chip = (ch: string, team: 0 | 1) => (ch === "C" ? `<i class="chip cpu">CPU</i>` : `<i class="chip t${team}">${ch}P</i>`);
  const lineup = (vs: string) => {
    const [l, r] = vs.split("-");
    const kind = l.length > 1 ? "doubles" : "singles";
    return (
      `<button class="lineup ${kind}" data-vs="${vs}">` +
      `<span class="side">${[...l].map((c) => chip(c, 0)).join("")}</span><span class="vs">VS</span>` +
      `<span class="side">${[...r].map((c) => chip(c, 1)).join("")}</span></button>`
    );
  };
  // 1 行：人数・シングルスの欄・ダブルスの欄（ダブルスは 1 つの欄に 2 つまで縦に積む）
  const row = (n: number, singles: string[], doubles: string[]) =>
    `<span class="people r${n}">${n} 人</span>` +
    `<div class="cell singles r${n}">${singles.map(lineup).join("")}</div>` +
    `<div class="cell doubles r${n}">${doubles.map(lineup).join("")}</div>`;
  // メニュー：フリーモード（はじめから・つづきから）と、バトルモード（1〜4 人で出るトーナメント）
  title.innerHTML =
    `<h1>コイン落とし</h1>` +
    `<div class="modes">` +
    `<section class="mode free">` +
    `<h2>フリーモード</h2>` +
    `<p class="desc">自由にコインを落として、獲得枚数を増やそう</p>` +
    `<div class="buttons">` +
    `<button id="newGame">はじめから</button>` +
    `<button id="continueGame" ${data ? "" : "disabled"}>つづきから</button>` +
    `</div>` +
    `<div class="saveInfo">${info}</div>` +
    `</section>` +
    `<section class="mode battle">` +
    `<h2>バトルモード</h2>` +
    `<p class="desc">素早さで決まる順番にコインを落として戦おう。1 台を交代で使えば 4 人まで遊べる</p>` +
    `<div class="lineupGrid">` +
    `<span></span><span class="colHead singles">シングルス</span><span class="colHead doubles">ダブルス</span>` +
    row(1, ["1-C"], ["1C-CC"]) +
    row(2, ["1-2"], ["12-CC", "1C-2C"]) +
    row(3, [], ["12-3C", "1C-23"]) +
    row(4, [], ["12-34"]) +
    `</div>` +
    `</section>` +
    `</div>`;
  document.body.appendChild(title);
  // バトルモードは台の作りが違うので、URL に ?battle と組み合わせ（&vs=左-右）を付けて読み込み直す（entry.ts で振り分ける）
  title.querySelectorAll<HTMLButtonElement>(".lineup").forEach((btn) => {
    btn.addEventListener("click", () => {
      location.href = `${location.pathname}?battle&vs=${btn.dataset.vs}`;
    });
  });
  const start = (load: boolean) => {
    unlockAudio();
    if (load && data) loadGame(data);
    title.remove();
    document.body.classList.remove("titleMode");
    gameStarted = true;
    last = performance.now();
  };
  title.querySelector("#newGame")!.addEventListener("click", () => start(false));
  title.querySelector("#continueGame")!.addEventListener("click", () => start(true));
}

// ---------------------------------------------------------------
// 物理の 1 ステップ
// ---------------------------------------------------------------
let pusherPhase = 0; // プッシャーの往復の進み具合（0〜1）
let pusherPeriod = PUSHER_PERIOD_START; // プッシャーが 1 往復する秒数（ステージで変わる）
let warmingUp = true; // 最初の安定化中は音を鳴らさず、得点も数えない
let ccdTick = 0; // CCD の切り替えを確かめるタイミングを数える

function stepPhysics(): void {
  pusherPhase = (pusherPhase + STEP / pusherPeriod) % 1;
  // プッシャーの押し出す位置を、目標の位置へ少しずつ近づける
  const reachStep = PUSHER_REACH_SPEED * STEP;
  pusherFrontMax += THREE.MathUtils.clamp(pusherFrontMaxTarget - pusherFrontMax, -reachStep, reachStep);
  if (feverLeft > 0) feverLeft = Math.max(0, feverLeft - STEP);
  stepCovers();
  pusherBody.setNextKinematicTranslation({
    x: 0,
    y: PUSHER_CENTER_Y,
    z: pusherFrontZ(pusherPhase) - PUSHER_HALF_D,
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
    if (!started || warmingUp) return;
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
        if (!warmingUp) {
          won++;
          credit++;
          // ツメが閉じている間は、チェッカーの部分から落ちてもふつうの獲得になる
          const viaChecker = Math.abs(p.x) < checkerHalfW && checkerOpen();
          if (viaChecker) {
            // チェッカーの看板を光らせ、専用の音を鳴らす（ポイントは光が CHECK に着いたときに加える）
            checkerFlash = 1.0;
            playChecker();
          } else {
            playWin();
          }
          gainQueue.push({ x: p.x, y: p.y, z: p.z, viaChecker });
        }
      } else if (!warmingUp) {
        // 左右の落とし口から落ちた（サイド落ち）
        sideLost++;
        sideQueue.push({ x: p.x, y: p.y, z: p.z });
      }
      world.removeRigidBody(coins[i]);
      coins.splice(i, 1);
    }
  }
  if (!warmingUp) {
    checkSpecialUnlock();
    checkBonusUnlocks();
    checkGrand();
    checkWave();
  }
}

// 開発中だけ、ブラウザーのコンソールから状態を調べられるようにする
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__debug = {
    world,
    scene,
    coins,
    /** ふだんのカメラの位置と注視点（書き換えると、見る向きを変えて確かめられる） */
    camNormal: CAM_NORMAL,
    launchers,
    setLauncherAim,
    launcherAim: () => launcherAim,
    /** 指定した秒数だけ物理演算を一気に進める */
    simulate: (sec: number) => {
      for (let i = 0; i < sec / STEP; i++) stepPhysics();
    },
    /** 処理の重さを確かめるため、下の段の上空からコインを n 枚まとめて落とす */
    drop: (n: number) => {
      const q = new THREE.Quaternion();
      for (let i = 0; i < n; i++) {
        const z = PUSHER_FRONT_MAX + 0.6 + Math.random() * (FRONT_Z - 1.4 - PUSHER_FRONT_MAX);
        const w = wallX(z) - COIN_R - 0.1;
        q.setFromEuler(new THREE.Euler((Math.random() - 0.5) * 0.4, Math.random() * 6.3, (Math.random() - 0.5) * 0.4));
        spawnCoin({ x: (Math.random() * 2 - 1) * w, y: 2 + Math.random() * 1.5, z }, q);
      }
    },
    stats: () => ({
      credit,
      won,
      sideLost,
      coins: coins.length,
      pending: totalPending(),
      payoutLeft,
      jpPool,
      stock: slot.stock,
      jpActive: jp.active,
      checkerCount,
      checkerPoints,
      sweepCount,
      stage: stageLevel(),
      hard: hardLevel(),
      cleared,
      playTime,
      inserted: insertedTotal,
      pusherFrontMax,
      checkerHalfW,
      checkerLocked,
      checkerGate,
      feverLeft,
      bonusItems: bonusItems.map((b) => (b.body ? { name: b.kind.name, ...b.body.translation() } : null)),
    }),
    /** JP 抽選の玉をすぐに出す */
    jp: () => jp.start(),
    jpBowl: jp,
    slot,
    /** スロットの保留を 1 つ増やす（図柄の番号を渡すと、その図柄で必ずそろう） */
    spin: (symbol?: number) => slot.debugSpin(symbol),
    /** 獲得の演出を試す（x の位置から受け皿へ落ちたことにする） */
    gain: (x: number) => {
      won++;
      credit++;
      gainQueue.push({ x, y: -1.8, z: FRONT_Z + 0.3, viaChecker: Math.abs(x) < checkerHalfW });
    },
    /** サイド落ちの演出を試す（左右どちらかの落とし口へ落ちたことにする） */
    side: (s: number) => {
      sideLost++;
      const [x, z] = sideGapCenter(Math.sign(s || 1));
      sideQueue.push({ x, y: -1.8, z });
    },
    /** 手持ちを増やす（ゴールドラッシュを試すときに使う） */
    addCredit: (n: number) => {
      credit += n;
    },
    /** ゴールドラッシュする（手持ちが足りなければ何もしない） */
    sweep: () => startSweep(),
    /** ビッグウェーブを起こす */
    wave: () => startWave(nextWaveAt),
    /** 全段一掃（ゴッド・ストーム）を起こす */
    grand: () => startGrand(),
    /** 「？？？」をすべて解放した状態にする（ボーナス物は台に出さない。全段一掃が起きるのを試すときに使う） */
    revealAll: () => {
      for (const u of BONUS_UNLOCKS) unlockedKinds.add(u.name);
      specialUnlocked = true;
      PAYOUTS.forEach((_, i) => slotSeen.add(i));
      JP_RANKS.forEach((r) => jpSeen.add(r));
      jpSeen.add("JP");
    },
    /** フィーバーを始める */
    fever: () => startFever(),
    /** サイド落ちの枚数を増やす（フィギュアの出現を試すときに使う） */
    addSide: (n: number) => {
      sideLost += n;
    },
    save: () => saveGame(),
    bonusLog,
    /** ボーナス物の種類をくじで選ぶ（出やすさの確認用） */
    pickBonus: () => pickBonusKind().name,
    bonusItems,
    /** 手持ちが 0 枚の時間を、指定した秒数だけ進める（コンティニューの確認用） */
    zeroTick: (sec: number) => {
      for (let t = 0; t < sec; t += 0.1) if (!halted) updateZeroCredit(0.1);
      return { zeroTime, continueUsed, halted };
    },
    /** 1 フレーム分の描画をすぐに行う（ブラウザーの画面更新が止まっているときの確認用） */
    renderNow: () => frame(last + 1000 / 60),
    /** 指定した枚数を払い出す */
    payout: (n: number) => {
      payoutLeft += n;
    },
  };
}

// 最初に並べたコインを落ち着かせる（約 2 秒分を先に計算する）
for (let i = 0; i < 240; i++) stepPhysics();
warmingUp = false;
applyStage();
updateHud();
document.getElementById("loading")!.remove();
if (!gameStarted) showTitle();

// ---------------------------------------------------------------
// 毎フレームの処理
// ---------------------------------------------------------------
const tmpMat = new THREE.Matrix4();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const one = new THREE.Vector3(1, 1, 1);
let acc = 0;
let last = performance.now();
let animTime = 0; // ランプの点滅などに使う時刻（一時停止の間は進めない）

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  // タイトル画面と一時停止の間は、物理を止めて描画だけ行う
  if (gameStarted && !paused) updateDemoRestart(dt);
  if (gameStarted && !paused && !halted) {
    playTime += dt;
    updateClear(dt);
    updateZeroCredit(dt);
    applyKeyTurn(dt);
    updateDemo(dt);
    acc += dt;
  }
  // 一時停止の間は、スロットや光の軌跡などの動きも止める
  const animDt = paused || halted ? 0 : dt;
  animTime += animDt;
  let steps = 0;
  // 描画の間隔は 1/60 秒ちょうどにはならず少し揺れるので、少し足りないときも 1 ステップ進める
  // （そうしないと、ステップが 0 回と 2 回のフレームが交互に出て、動きがカクつく）
  while (acc >= STEP * 0.8 && steps < MAX_STEPS_PER_FRAME) {
    stepPhysics();
    acc -= STEP;
    steps++;
  }
  // 処理が追いつかないときは遅れを捨てる（追いつこうとして余計に重くなり、さらに遅れるのを防ぐ）
  if (steps === MAX_STEPS_PER_FRAME) acc = 0;

  const pp = pusherBody.translation();
  pusherMesh.position.set(pp.x, pp.y, pp.z);
  for (const b of bonusItems) b.syncMesh();
  syncSweepMesh();
  syncWaveMesh();
  jp.syncMesh();
  updateCamera(animDt);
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

  slot.payoutLeft = payoutLeft;
  slot.jpPool = Math.floor(jpPool);
  slot.hold = jp.active || jpQueue > 0;
  slot.jpChance = jp.active;
  slot.update(animDt);
  checkerFlash = Math.max(0, checkerFlash - animDt);
  updateCheckerGate(animDt);
  updateLamps(animTime);
  updateFever(animTime);
  updateInfo();
  updateSaveButton();

  launchGainTrails();
  gainTrails.update(animDt);
  updateHud();
  updateSweepButton();
  updateManualButton();
  updateCreditItem();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
