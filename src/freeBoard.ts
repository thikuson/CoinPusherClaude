// フリーモードの台：描画の準備、物理世界、台・壁・チェッカー・スクリーン・ランプ・プッシャー

import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import { usesTouchPad } from "./touchPad";
import { SlotScreen } from "./slot";
import { CHECKER_HALF_W_START, CHECKER_POINTS, FRONT_Z, PUSHER_CENTER_Y, PUSHER_FRONT_MAX, PUSHER_FRONT_MIN, PUSHER_HALF_D, PUSHER_HALF_H, PUSHER_TOP, SIDE_GAP_LEN, SIDE_GAP_W, SIDE_GAP_Z0, STEP, TABLE_HALF_W, WALL_RESTITUTION, WALL_TOP, WALL_Z } from "./freeConfig";
import { free } from "./freeState";

// 物理エンジンの準備（WebAssembly の読み込み）を待つ
await RAPIER.init();

/**
 * プッシャー前面の z 座標
 * @param phase 往復の進み具合（0〜1 で 1 往復）。ステージで速さが変わっても動きが飛ばないよう、時刻ではなく進み具合で表す
 */
export function pusherFrontZ(phase: number): number {
  const mid = (PUSHER_FRONT_MIN + free.pusherFrontMax) / 2;
  const amp = (free.pusherFrontMax - PUSHER_FRONT_MIN) / 2;
  return mid - amp * Math.cos(2 * Math.PI * phase);
}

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
scene.background = new THREE.Color(0x1a1420);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

// 正面の斜め上から見下ろすカメラ
export const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
// ふだんのカメラの位置と注視点（JP 抽選中は皿の方へ寄せる。updateCamera を参照）
// （台の横幅を狭めた分、少し近づけて台を大きく見せる）
export const CAM_NORMAL = { position: new THREE.Vector3(0, 15.2, 22), target: new THREE.Vector3(0, 1.85, -1.5) };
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
// 影の細かさ（影を計算するための画像の一辺の画素数）。スマホ・タブレット（タッチ操作の端末）では 1024 に下げる。
// 2048 では GPU メモリを約 17MB 使うが、1024 なら約 4MB で済む。画面が小さいので、影の縁が少しぼやけても目立ちにくい
const SHADOW_MAP_SIZE = usesTouchPad() ? 1024 : 2048;
sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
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
export const world = new RAPIER.World({ x: 0, y: -30, z: 0 });
world.timestep = STEP;
// 衝突の計算の繰り返し回数（標準は 4）。2 にしても積み重なりの見た目はほぼ変わらず、処理が約 25% 軽くなる
world.integrationParameters.numSolverIterations = 2;
export const eventQueue = new RAPIER.EventQueue(true);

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
export const frameMat = new THREE.MeshStandardMaterial({ color: 0x5a1f2e, metalness: 0.3, roughness: 0.5 });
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
export function wallX(z: number): number {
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
export function overSideGap(x: number, z: number, margin = 0): boolean {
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
export function sideGapCenter(s: number): [number, number] {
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
export const COVER_MOVE_TIME = 0.6; // ふたが開け閉めにかかる秒数
const COVER_OPEN_SHIFT = SIDE_GAP_W + 0.05; // 開いたときに、壁の外側へずらす量
export const sideCovers: { body: RAPIER.RigidBody; mesh: THREE.Mesh; side: number }[] = [];
export const feverCoverColor = new THREE.Color(0xff60c0);

/** 閉まり具合 k（0〜1）のときの、ふたの中心の (x, z)（s は左右の向き） */
export function coverPos(s: number, k: number): { x: number; z: number } {
  const [cx, cz] = sideGapCenter(s);
  const out = COVER_OPEN_SHIFT * (1 - k); // 壁の外側へのずれ
  return { x: cx - s * WALL_IN.x * out, z: cz - WALL_IN.z * out };
}

/** ふたの見た目を物理に合わせる（毎フレーム）。壁より外側の部分は切り取られて見えない */
export function syncCovers(): void {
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
export const backWallCollider = addStaticBox(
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
export const checkerSignMat = new THREE.MeshBasicMaterial({ toneMapped: false });
export let checkerHalfW = CHECKER_HALF_W_START;
const checkerDividers: { collider: RAPIER.Collider; mesh: THREE.Mesh; side: number }[] = [];
let checkerEdge: THREE.Mesh;
// 台の手前の縁の色（開いているときは水色、ツメが閉じているときは暗い赤）
export const checkerEdgeMat = new THREE.MeshStandardMaterial({ color: 0x40e0ff, emissive: 0x106070, roughness: 0.4 });
export const EDGE_OPEN_COLOR = new THREE.Color(0x40e0ff);
export const EDGE_OPEN_EMISSIVE = new THREE.Color(0x106070);
export const EDGE_CLOSED_COLOR = new THREE.Color(0x602030);
export const EDGE_CLOSED_EMISSIVE = new THREE.Color(0x200008);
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
export function setCheckerWidth(halfW: number): void {
  checkerHalfW = halfW;
  for (const d of checkerDividers) {
    d.collider.parent()!.setTranslation({ x: d.side * halfW, y: -0.95, z: FRONT_Z + 0.32 }, true);
    d.mesh.position.x = d.side * halfW;
  }
  checkerEdge.scale.x = halfW / CHECKER_HALF_W_START;
  checkerSign.scale.x = (halfW * 2 - 0.2) / (CHECKER_HALF_W_START * 2 - 0.2);
}

// ---------------------------------------------------------------
// チェッカーの落ち口の内側とツメ
//   落ち口のうち、チェッカーの部分の奥だけを光る水色にして特別感を出す。
//   スロットの保留が満杯（4）の間は、左右からツメ（扉）が閉じてチェッカーを閉める。
//   閉じている間に落ちたコインは、ふつうの獲得として数える（ポイントにならない）
// ---------------------------------------------------------------
const CHECK_PIT_TOP = -1.0; // 落ち口の内側の上の端（台の前面の下の端）
const CHECK_PIT_BOTTOM = -2.3; // 落ち口の内側の下の端（受け皿の少し上）
export const CHECK_GATE_TIME = 0.4; // ツメが開け閉めにかかる秒数
export const checkerPitMat = new THREE.MeshBasicMaterial({ toneMapped: false });
export const checkerPit = new THREE.Mesh(new THREE.PlaneGeometry(1, CHECK_PIT_TOP - CHECK_PIT_BOTTOM), checkerPitMat);
export const checkSignOpenTex = checkerSignMat.map!;
export let checkSignClosedTex: THREE.Texture;
// 光る板の絵。ツメ（扉）は別の板にせず、この絵に描き込む
// （板を前後に重ねると、コインを入れているときなどに前後の判定がちらついて水色が見えることがあるため）
const PIT_TEX_W = 128;
const PIT_TEX_H = 128;
const checkerPitCanvas = document.createElement("canvas");
checkerPitCanvas.width = PIT_TEX_W;
checkerPitCanvas.height = PIT_TEX_H;
export const checkerPitTex = new THREE.CanvasTexture(checkerPitCanvas);
checkerPitTex.colorSpace = THREE.SRGBColorSpace;

/** 光る板の絵を描く。k は扉の閉まり具合（0 = 開いている、1 = 閉じている） */
export function drawCheckerPit(k: number): void {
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
  free.checkerPitDrawnK = 0;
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

/** チェッカーが開いているか */
export function checkerOpen(): boolean {
  return !free.checkerLocked;
}

// ---------------------------------------------------------------
// 奥の壁のスクリーン・ランプ・払い出し口（見た目だけ。当たり判定は奥の壁が受け持つ）
// ---------------------------------------------------------------
// スクリーンの上の端が払い出し口（ひさし）に隠れて文字が読みにくくならないよう、
// 上の端をひさしから少し離す（横と縦の比は 2:1 のまま）
export const SCREEN_W = 7.4; // スクリーンの横幅
export const SCREEN_H = 3.7; // スクリーンの高さ
export const SCREEN_Y = 3.65; // スクリーンの中心の高さ
export const HOOD_BOTTOM = 6.0; // 払い出し口（ひさし）の下面の高さ
const HOOD_DEPTH = 0.55; // 払い出し口が壁から張り出す長さ
export const PAYOUT_HALF_W = SCREEN_W / 2 - 0.4; // 払い出しでコインが落ちてくる範囲（x の絶対値）

export const slot = new SlotScreen();
slot.checkerNeeded = CHECKER_POINTS;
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
export function updateLamps(time: number): void {
  const mode = free.feverLeft > 0 ? "win" : slot.lampMode;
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
export const pusherBody = world.createRigidBody(
  RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, PUSHER_CENTER_Y, pusherFrontZ(0) - PUSHER_HALF_D),
);
world.createCollider(
  RAPIER.ColliderDesc.cuboid(TABLE_HALF_W - 0.02, PUSHER_HALF_H, PUSHER_HALF_D)
    .setFriction(0.5)
    .setRestitution(0.05),
  pusherBody,
);
export const pusherMesh = new THREE.Mesh(
  new THREE.BoxGeometry((TABLE_HALF_W - 0.02) * 2, PUSHER_HALF_H * 2, PUSHER_HALF_D * 2),
  pusherMat,
);
pusherMesh.castShadow = true;
pusherMesh.receiveShadow = true;
scene.add(pusherMesh);
