import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import RAPIER from "@dimforge/rapier3d-compat";
import {
  playBallRelease,
  playChecker,
  playClink,
  playFanfare,
  playJackpot,
  playThunk,
  playWin,
  unlockAudio,
} from "./sound";
import { createCoinMaterials } from "./coinTexture";
import { SlotScreen } from "./slot";
import { JackpotBowl } from "./jackpot";
import { GainTrails, type ScreenPoint } from "./gainTrails";

// 動作モード（URL の末尾で切り替える）
//   ?debug：「7」キーで、チェッカーを 5 枚通ったのと同じ扱いになり、スロットが回って 777 がそろう
//   ?demo ：投入機の向きとコインの投入を自動で行う（操作は受け付けない）
const urlParams = new URLSearchParams(location.search);
const DEBUG_MODE = urlParams.has("debug");
const DEMO_MODE = urlParams.has("demo");

// ---------------------------------------------------------------
// 台の寸法など（単位はゲーム内の長さ。コインの直径がおよそ 1）
// ---------------------------------------------------------------
const TABLE_HALF_W = 7; // 台の横幅の半分
const FRONT_Z = 4; // 台の手前の端（ここから落ちると受け皿へ）
const PUSHER_TOP = 0.8; // プッシャー上面の高さ
const PUSHER_HALF_D = 4; // プッシャーの奥行きの半分
const PUSHER_FRONT_MIN = -2.4; // プッシャー前面の位置（いちばん奥）
const PUSHER_FRONT_MAX = -0.4; // プッシャー前面の位置（いちばん手前）
const PUSHER_PERIOD = 3.2; // プッシャーが 1 往復する秒数
const WALL_Z = -6; // 奥の壁の前面（プッシャー上のコインをせき止める）
const WALL_TOP = 6.6; // 奥の壁の上端（スクリーンを付けるので高くし、コインが裏へ飛び越えないようにする）
const WALL_RESTITUTION = 0.55; // 奥の壁の跳ね返りの強さ（壁に当たった感を出す）
const COIN_R = 0.42; // コインの半径
const COIN_H = 0.08; // コインの厚さ
const MAX_COINS = 1000; // 同時に存在できるコインの上限
const STEP = 1 / 120; // 物理演算の 1 ステップの時間
const START_CREDIT = DEMO_MODE ? 150 : 100; // 最初の手持ち枚数（デモモードは長く見られるよう多めにする）

// チェッカー（台の手前の落ち口の中央。ここを通って受け皿に落ちたコインでポイントがたまる）
const CHECKER_HALF_W = 0.9; // チェッカーの横幅の半分
const CHECKER_POINTS = 5; // スロットを 1 回回すのに必要なポイント

// サイド落ち（下の段の左右の端にある落とし口。ここから落ちたコインは獲得にならない）
const SIDE_GAP_W = 0.95; // 落とし口の幅（コインの直径より少し広い）
const SIDE_GAP_Z0 = 1.0; // 落とし口の奥の端
const SIDE_GAP_Z1 = 3.2; // 落とし口の手前の端
const TABLE_INNER_HALF_W = TABLE_HALF_W - SIDE_GAP_W; // 落とし口の内側の台の横幅の半分

// ボーナス物（下の段に置いてある宝箱・ボール・フィギュア）
const CHEST_HALF: [number, number, number] = [0.6, 0.32, 0.4]; // 宝箱の大きさ（半分）
const BALL_R = 0.45; // ボールの半径
const FIGURE_R = 0.32; // フィギュアの半径（円柱として扱う）
const FIGURE_HALF_H = 0.55; // フィギュアの高さの半分
// 最初に置く位置
const BONUS_STARTS = [
  { x: -3.0, z: 0.8 }, // 宝箱
  { x: 0.3, z: 1.8 }, // ボール
  { x: 3.2, z: 0.9 }, // フィギュア
];
const BONUS_RESPAWN = 4; // 獲得してから、払い出し口から代わりが出てくるまでの秒数

// JP（ジャックポット）
const JP_BASE = 300; // JP の最初の枚数（JP が出たらこの枚数に戻る）
const JP_PER_COIN = 1 / 3; // コインを 1 枚投入するごとに JP に積み立てる枚数

/** 時刻 t におけるプッシャー前面の z 座標 */
function pusherFrontZ(t: number): number {
  const mid = (PUSHER_FRONT_MIN + PUSHER_FRONT_MAX) / 2;
  const amp = (PUSHER_FRONT_MAX - PUSHER_FRONT_MIN) / 2;
  return mid - amp * Math.cos((2 * Math.PI * t) / PUSHER_PERIOD);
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
const CAM_NORMAL = { position: new THREE.Vector3(0, 15, 21), target: new THREE.Vector3(0, 2.3, -2.3) };
camera.position.copy(CAM_NORMAL.position);
camera.lookAt(CAM_NORMAL.target);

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
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------------------------------------------------------------
// 物理世界の準備
// ---------------------------------------------------------------
// 重力は現実より強めにして、コインの動きをきびきびさせる
const world = new RAPIER.World({ x: 0, y: -30, z: 0 });
world.timestep = STEP;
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
const glassMat = new THREE.MeshStandardMaterial({
  color: 0xaaccff,
  metalness: 0.1,
  roughness: 0.05,
  transparent: true,
  opacity: 0.12,
  depthWrite: false,
});
const pusherMat = new THREE.MeshStandardMaterial({ color: 0xd8dce8, metalness: 0.9, roughness: 0.2 });

// 台（上面が y = 0。奥はプッシャーの下まで伸ばす）。
// 左右の端の手前寄りには、サイド落ちの落とし口を空けておく
const TABLE_BACK_Z = FRONT_Z - 16;
addStaticBox([TABLE_INNER_HALF_W, 0.5, 8], [0, -0.5, FRONT_Z - 8], tableMat);
{
  const pitMat = new THREE.MeshStandardMaterial({ color: 0x0c0810 });
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0xffc020, emissive: 0x804000, roughness: 0.5 });
  for (const s of [-1, 1]) {
    const x = s * (TABLE_INNER_HALF_W + SIDE_GAP_W / 2);
    // 落とし口より奥の部分と、手前の部分
    addStaticBox(
      [SIDE_GAP_W / 2, 0.5, (SIDE_GAP_Z0 - TABLE_BACK_Z) / 2],
      [x, -0.5, (SIDE_GAP_Z0 + TABLE_BACK_Z) / 2],
      tableMat,
    );
    addStaticBox([SIDE_GAP_W / 2, 0.5, (FRONT_Z - SIDE_GAP_Z1) / 2], [x, -0.5, (FRONT_Z + SIDE_GAP_Z1) / 2], tableMat);
    // 落とし口の中の暗い底（見た目だけ）
    const pit = new THREE.Mesh(new THREE.BoxGeometry(SIDE_GAP_W, 0.1, SIDE_GAP_Z1 - SIDE_GAP_Z0), pitMat);
    pit.position.set(x, -1.0, (SIDE_GAP_Z0 + SIDE_GAP_Z1) / 2);
    scene.add(pit);
    // 落とし口のふちの黄色い線（見た目だけ）
    for (const z of [SIDE_GAP_Z0 - 0.04, SIDE_GAP_Z1 + 0.04]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(SIDE_GAP_W, 0.01, 0.08), stripeMat);
      line.position.set(x, 0.005, z);
      scene.add(line);
    }
  }
}
// 左右の壁（透明なガラス）
for (const side of [-1, 1]) {
  addStaticBox([0.2, 3, 8], [side * (TABLE_HALF_W + 0.2), 2.5, FRONT_Z - 8], glassMat, 0.1);
}
// 奥の壁：プッシャー上面のすぐ上から立ち上がり、プッシャーはこの下をくぐる。
// コインが当たったときに跳ね返り、音が鳴るようにする
const wallBottom = PUSHER_TOP + 0.05;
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
const checkerSignMat = new THREE.MeshBasicMaterial({ toneMapped: false });
{
  const gold = new THREE.MeshStandardMaterial({ color: 0xffd060, metalness: 0.9, roughness: 0.25 });
  for (const s of [-1, 1]) {
    addStaticBox([0.03, 0.85, 0.3], [s * CHECKER_HALF_W, -0.95, FRONT_Z + 0.32], gold, 0.1);
  }
  // 台の手前の縁の、チェッカーの部分に色を付ける（見た目だけ）
  const edge = new THREE.Mesh(
    new THREE.BoxGeometry(CHECKER_HALF_W * 2, 0.01, 0.25),
    new THREE.MeshStandardMaterial({ color: 0x40e0ff, emissive: 0x106070, roughness: 0.4 }),
  );
  edge.position.set(0, 0.005, FRONT_Z - 0.13);
  scene.add(edge);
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
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(CHECKER_HALF_W * 2 - 0.2, 0.55), checkerSignMat);
  sign.position.set(0, -0.5, FRONT_Z + 0.005);
  scene.add(sign);
}
let checkerFlash = 0; // チェッカーの看板を光らせる残り時間

// ---------------------------------------------------------------
// 奥の壁のスクリーン・ランプ・払い出し口（見た目だけ。当たり判定は奥の壁が受け持つ）
// ---------------------------------------------------------------
const SCREEN_W = 8.0; // スクリーンの横幅
const SCREEN_H = 4.0; // スクリーンの高さ
const SCREEN_Y = 3.8; // スクリーンの中心の高さ
const HOOD_BOTTOM = 6.0; // 払い出し口（ひさし）の下面の高さ
const HOOD_DEPTH = 0.55; // 払い出し口が壁から張り出す長さ
const PAYOUT_HALF_W = SCREEN_W / 2 - 0.4; // 払い出しでコインが落ちてくる範囲（x の絶対値）

const slot = new SlotScreen();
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
function updateLamps(time: number): void {
  const mode = slot.lampMode;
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

// 受け皿（見た目だけ）
{
  const tray = new THREE.Mesh(new THREE.BoxGeometry(TABLE_HALF_W * 2 + 1, 0.2, 2.6), frameMat);
  tray.position.set(0, -2.4, FRONT_Z + 1.6);
  tray.receiveShadow = true;
  scene.add(tray);
  const lip = new THREE.Mesh(new THREE.BoxGeometry(TABLE_HALF_W * 2 + 1, 0.8, 0.2), frameMat);
  lip.position.set(0, -2.0, FRONT_Z + 2.9);
  scene.add(lip);
}

// プッシャー（プログラムで位置を決めて動かす「キネマティック」な物体）
const pusherBody = world.createRigidBody(
  RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
    0,
    PUSHER_TOP / 2,
    pusherFrontZ(0) - PUSHER_HALF_D,
  ),
);
world.createCollider(
  RAPIER.ColliderDesc.cuboid(TABLE_HALF_W - 0.02, PUSHER_TOP / 2, PUSHER_HALF_D)
    .setFriction(0.5)
    .setRestitution(0.05),
  pusherBody,
);
const pusherMesh = new THREE.Mesh(
  new THREE.BoxGeometry((TABLE_HALF_W - 0.02) * 2, PUSHER_TOP, PUSHER_HALF_D * 2),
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

/** ボーナス物の種類ごとの設定 */
interface BonusKind {
  name: string; // 獲得したときにスクリーンに出す名前
  bonus: number; // 払い出し枚数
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
];

class BonusItem {
  body: RAPIER.RigidBody | null = null;
  /** 代わりが出てくるまでの残り時間（-1 なら待っていない） */
  respawn = -1;
  readonly mesh: THREE.Group;

  constructor(
    readonly kind: BonusKind,
    pos: { x: number; y: number; z: number },
  ) {
    this.mesh = kind.mesh();
    this.mesh.traverse((o) => {
      o.castShadow = true;
      o.receiveShadow = true;
    });
    scene.add(this.mesh);
    this.spawn(pos);
  }

  spawn(pos: { x: number; y: number; z: number }): void {
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setLinearDamping(0.1)
        .setAngularDamping(this.kind.angularDamping)
        .setCcdEnabled(true),
    );
    world.createCollider(this.kind.collider().setRestitution(0.05), this.body);
    this.mesh.visible = true;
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

const bonusItems = BONUS_KINDS.map(
  (kind, i) => new BonusItem(kind, { x: BONUS_STARTS[i].x, y: kind.halfHeight + 0.02, z: BONUS_STARTS[i].z }),
);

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
const COIN_FILL_X = TABLE_HALF_W - 0.7; // 並べる範囲（x の絶対値）
{
  // 平らに置いたコインの向き。表裏と模様の向きはばらばらにする
  const flat = () =>
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(Math.random() < 0.5 ? 0 : Math.PI, Math.random() * Math.PI * 2, 0, "YXZ"),
    );
  const jitter = () => (Math.random() - 0.5) * 0.1;
  const pitch = COIN_R * 2 + 0.05; // 並べる間隔
  // 台の上（2 段。上の段は半分ずらす）
  for (let layer = 0; layer < 2; layer++) {
    const off = layer * pitch * 0.5;
    for (let x = -COIN_FILL_X + off; x <= COIN_FILL_X; x += pitch) {
      for (let z = PUSHER_FRONT_MIN + 0.6 + off; z <= FRONT_Z - 0.3; z += pitch) {
        // サイド落ちの落とし口の上と、ボーナス物の下には置かない
        const overGap =
          Math.abs(x) > TABLE_INNER_HALF_W - COIN_R && z > SIDE_GAP_Z0 - COIN_R && z < SIDE_GAP_Z1 + COIN_R;
        const underBonus = BONUS_STARTS.some((c) => Math.abs(x - c.x) < 1.0 && Math.abs(z - c.z) < 0.8);
        if (overGap || underBonus) continue;
        spawnCoin({ x: x + jitter(), y: COIN_H / 2 + 0.01 + layer * (COIN_H + 0.02), z: z + jitter() }, flat());
      }
    }
  }
  // プッシャーの上
  for (let x = -COIN_FILL_X; x <= COIN_FILL_X; x += pitch) {
    for (let z = WALL_Z + COIN_R + 0.05; z <= PUSHER_FRONT_MIN - COIN_R; z += pitch) {
      spawnCoin({ x: x + jitter(), y: PUSHER_TOP + COIN_H / 2 + 0.02, z: z + jitter() }, flat());
    }
  }
}

// ---------------------------------------------------------------
// 投入機（左の壁に 1 台）
// 左の壁に固定された、台の中央へ向かって斜めに下るレール。コインはレールの中を
// 立ったまま転がり落ち、プッシャーの上（上の段）へ転がり出る。
// レールは壁の根元を軸に、10 度から 35 度（奥向き）まで向きを変えられる。
// 正面から見ると、左下から右上へ伸びる形になる。
// どの角度でも出口がプッシャーの上に来て、奥の壁とも離れているので、
// 下の段へ直接落ちたり、壁との間で詰まったりしない。
// ---------------------------------------------------------------
const LAUNCHER_PIVOT_X = -(TABLE_HALF_W - 0.25); // 投入機の根元の x 座標（左の壁ぎわ）
const LAUNCHER_PIVOT_Z = -2.6; // 投入機の根元の z 座標
const MIN_AIM = THREE.MathUtils.degToRad(10); // 向きを変えられる最小の角度
const MAX_AIM = THREE.MathUtils.degToRad(35); // 向きを変えられる最大の角度
const AIM_KEY_SPEED = THREE.MathUtils.degToRad(60); // キーを押し続けたときに回る速さ（1 秒あたり）
const AIM_NUDGE = THREE.MathUtils.degToRad(3); // キーを 1 回押したときに回る角度
const AIM_TURN_SPEED = THREE.MathUtils.degToRad(120); // 投入機が実際に回る最大の速さ（1 秒あたり）
const CHUTE_RUN = 3.0; // レールの水平方向の長さ
const CHUTE_TOP_Y = 3.9; // レール上端（コインを入れる位置）の床面の高さ
const CHUTE_END_Y = 2.6; // レール下端（出口）の床面の高さ（プッシャー上のコインと距離を取る）
const CHANNEL_HW = COIN_H / 2 + 0.07; // レールの溝の幅の半分
const RAIL_HALF_H = 0.55; // ガイドの高さの半分
const MAX_PENDING = 3; // 投入待ちの上限
const EXIT_MAX_SPEED = 5.5; // レールの出口を出たときの水平方向の速さの上限（台に落ちたときの勢いを決める）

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
    housing.position.set(-0.4, CHUTE_TOP_Y + 0.55, 0);
    housing.castShadow = true;
    this.group.add(housing);
    const slot = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.7, 0.12),
      new THREE.MeshStandardMaterial({ color: 0x111111 }),
    );
    slot.position.set(-0.04, CHUTE_TOP_Y + 0.7, 0);
    this.group.add(slot);
    // レールを支える柱（見た目だけ）
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, CHUTE_TOP_Y, 0.3), housingMat);
    post.position.set(-0.4, CHUTE_TOP_Y / 2, 0);
    this.group.add(post);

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
      if (dist > CHUTE_RUN + 0.1) {
        c.setAngularDamping(COIN_ANGULAR_DAMPING);
        // レールは高く急にして速く転がすが、台に落ちてからの勢いは以前と同じにしたいので、
        // 出口を出たところで水平方向の速さを抑える（落ちる向きの速さはそのまま）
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
    jpPool += JP_PER_COIN; // 投入したコインの一部を JP に積み立てる

    const speed = 2.5 + Math.random() * 0.3;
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
    if (credit - this.pending <= 0 || this.pending >= MAX_PENDING) return;
    this.pending++;
  }
}

const launcher = new Launcher();
const launchers = [launcher];

function totalPending(): number {
  return launcher.pending;
}

/** 投入機を向けたい角度を設定する（10〜35 度に収める） */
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
const wonEl = document.getElementById("won")!;
const onTableEl = document.getElementById("onTable")!;
const sideEl = document.getElementById("side")!;
function updateHud(): void {
  // 光の軌跡が飛んでいる途中のコインは、着いたときに数字へ反映する
  creditEl.textContent = String(credit - gainInFlight);
  wonEl.textContent = String(won - gainInFlight);
  onTableEl.textContent = String(coins.length);
  sideEl.textContent = String(sideLost - sideInFlight);
}

// ---------------------------------------------------------------
// マウス操作
//   台の上を指すと、投入機がその点を狙う角度に向く（10〜35 度の範囲）。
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

renderer.domElement.addEventListener("pointerdown", (ev) => {
  unlockAudio();
  if (DEMO_MODE) return; // デモモードでは操作を受け付けない
  aimByPointer(ev);
  launcher.drop();
});
window.addEventListener("pointermove", (ev) => {
  if (!DEMO_MODE) aimByPointer(ev);
});

// ---------------------------------------------------------------
// キーボード操作
//   ↑：投入機が奥（画面の上）の方へ向く（最大 35 度）
//   ↓：投入機が手前の方へ戻る（最小 10 度）
//   スペース / エンター：コインを 1 枚投入する
// ---------------------------------------------------------------
const keys = new Set<string>();
const KEY_TURN: Record<string, number> = { ArrowUp: 1, ArrowDown: -1 };
const HANDLED_KEYS = new Set(["ArrowUp", "ArrowDown", "Space", "Enter", "NumpadEnter"]);

window.addEventListener("keydown", (ev) => {
  // デバッグモード：「7」で、コインがチェッカーを 5 枚通ったのと同じ扱いにする
  // （獲得と手持ちが 5 枚増え、スロットが 1 回分たまる）。次に回るスロットは必ず 777 がそろう
  if (DEBUG_MODE && (ev.code === "Digit7" || ev.code === "Numpad7")) {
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
  demoEl.textContent = "デバッグ（7 キーで 777）";
  demoEl.classList.add("debug");
  document.body.appendChild(demoEl);
}

/** デモモードの自動操作（毎フレーム） */
function updateDemo(dt: number): void {
  if (!DEMO_MODE) return;
  // 手持ちが 0 枚の間は投入を休む。コインを獲得して手持ちが増えたら、そのまま続ける
  // （右上の「デモ」の表示は変えない）
  if (credit <= 0) return;
  demoTime += dt;
  // 投入機をゆっくり左右（奥と手前）に振る
  const s = 0.5 - 0.5 * Math.cos((demoTime / DEMO_SWING_PERIOD) * Math.PI * 2);
  setLauncherAim(MIN_AIM + (MAX_AIM - MIN_AIM) * s);
  demoDropTimer -= dt;
  if (demoDropTimer <= 0) {
    demoDropTimer = DEMO_DROP_INTERVAL;
    launcher.drop();
  }
}

/** ↑ / ↓ を押し続けている間、投入機の向きを変える */
function applyKeyTurn(dt: number): void {
  const dir = (keys.has("ArrowUp") ? 1 : 0) - (keys.has("ArrowDown") ? 1 : 0);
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

const jp = new JackpotBowl(world, scene, new THREE.Vector3(0, 7.35, -7.6));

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

slot.onWin = (n, symbol) => {
  payoutLeft += n;
  // 7 がそろったら JP 抽選へ
  if (symbol === 0) {
    jpQueue++;
    jpDelay = JP_START_DELAY;
  }
};

jp.onResult = (pocket) => {
  jpCamHold = JP_CAM_HOLD;
  if (pocket === "JP") {
    const n = Math.floor(jpPool);
    payoutLeft += n;
    jpPool = JP_BASE;
    slot.announce("JACKPOT!!", `+${n} 枚`, 7);
    playJackpot();
  } else {
    payoutLeft += pocket;
    slot.announce(`${pocket} 枚 獲得！`, "JP 抽選の結果", 3);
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
function stepBonusItems(): void {
  for (const item of bonusItems) {
    if (item.body) {
      const p = item.body.translation();
      if (p.y < -1.8) {
        if (p.z > FRONT_Z - 0.5 && !warmingUp) {
          payoutLeft += item.kind.bonus;
          slot.announce(`${item.kind.name}ゲット！`, `+${item.kind.bonus} 枚`, 3);
          playFanfare();
        }
        world.removeRigidBody(item.body);
        item.body = null;
        item.mesh.visible = false;
        item.respawn = BONUS_RESPAWN;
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
// 物理の 1 ステップ
// ---------------------------------------------------------------
let simTime = 0;
let warmingUp = true; // 最初の安定化中は音を鳴らさず、得点も数えない

function stepPhysics(): void {
  simTime += STEP;
  pusherBody.setNextKinematicTranslation({
    x: 0,
    y: PUSHER_TOP / 2,
    z: pusherFrontZ(simTime) - PUSHER_HALF_D,
  });
  turnLaunchers();
  for (const l of launchers) l.step();
  stepPayout();
  stepJackpot();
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
      // 奥の壁に当たったときは「カン」という重めの音
      if (rel > 0.4) playThunk(rel / 4);
    } else if (rel > 0.6) {
      playClink(rel / 6, b1.isFixed() || b2.isFixed() ? 0.8 : 1);
    }
  });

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
          const viaChecker = Math.abs(p.x) < CHECKER_HALF_W;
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
}

// 開発中だけ、ブラウザーのコンソールから状態を調べられるようにする
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__debug = {
    world,
    coins,
    launchers,
    setLauncherAim,
    launcherAim: () => launcherAim,
    /** 指定した秒数だけ物理演算を一気に進める */
    simulate: (sec: number) => {
      for (let i = 0; i < sec / STEP; i++) stepPhysics();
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
      gainQueue.push({ x, y: -1.8, z: FRONT_Z + 0.3, viaChecker: Math.abs(x) < CHECKER_HALF_W });
    },
    /** サイド落ちの演出を試す（左右どちらかの落とし口へ落ちたことにする） */
    side: (s: number) => {
      sideLost++;
      sideQueue.push({ x: Math.sign(s || 1) * (TABLE_INNER_HALF_W + SIDE_GAP_W / 2), y: -1.8, z: 2 });
    },
    /** 指定した枚数を払い出す */
    payout: (n: number) => {
      payoutLeft += n;
    },
  };
}

// 最初に並べたコインを落ち着かせる（約 2 秒分を先に計算する）
for (let i = 0; i < 240; i++) stepPhysics();
warmingUp = false;
updateHud();
document.getElementById("loading")!.remove();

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
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  applyKeyTurn(dt);
  updateDemo(dt);

  acc += dt;
  let steps = 0;
  while (acc >= STEP && steps < 6) {
    stepPhysics();
    acc -= STEP;
    steps++;
  }
  if (steps === 6) acc = 0; // 処理が追いつかないときは遅れを捨てる

  const pp = pusherBody.translation();
  pusherMesh.position.set(pp.x, pp.y, pp.z);
  for (const b of bonusItems) b.syncMesh();
  jp.syncMesh();
  updateCamera(dt);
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
  slot.update(dt);
  // チェッカーの看板：通過したときは点滅し、ふだんは少し暗め
  checkerFlash = Math.max(0, checkerFlash - dt);
  checkerSignMat.color.setScalar(checkerFlash > 0 ? (Math.floor(checkerFlash * 10) % 2 ? 2.2 : 0.6) : 0.85);
  updateLamps(now / 1000);

  launchGainTrails();
  gainTrails.update(dt);
  updateHud();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
