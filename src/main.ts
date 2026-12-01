import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import RAPIER from "@dimforge/rapier3d-compat";
import { playClink, playThunk, playWin, unlockAudio } from "./sound";

// ---------------------------------------------------------------
// 台の寸法など（単位はゲーム内の長さ。コインの直径がおよそ 1）
// ---------------------------------------------------------------
const TABLE_HALF_W = 6; // 台の横幅の半分
const FRONT_Z = 4; // 台の手前の端（ここから落ちると受け皿へ）
const PUSHER_TOP = 0.8; // プッシャー上面の高さ
const PUSHER_HALF_D = 4; // プッシャーの奥行きの半分
const PUSHER_FRONT_MIN = -2.4; // プッシャー前面の位置（いちばん奥）
const PUSHER_FRONT_MAX = -0.4; // プッシャー前面の位置（いちばん手前）
const PUSHER_PERIOD = 3.2; // プッシャーが 1 往復する秒数
const WALL_Z = -6; // 奥の壁の前面（プッシャー上のコインをせき止める）
const WALL_TOP = 2.6; // 奥の壁の上端
const WALL_RESTITUTION = 0.55; // 奥の壁の跳ね返りの強さ（壁に当たった感を出す）
const COIN_R = 0.42; // コインの半径
const COIN_H = 0.11; // コインの厚さ
const MAX_COINS = 800; // 同時に存在できるコインの上限
const STEP = 1 / 120; // 物理演算の 1 ステップの時間
const START_CREDIT = 100; // 最初の手持ち枚数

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
camera.position.set(0, 13, 15.5);
camera.lookAt(0, -0.8, -1.2);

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

// 台（上面が y = 0。奥はプッシャーの下まで伸ばす）
addStaticBox([TABLE_HALF_W, 0.5, 8], [0, -0.5, FRONT_Z - 8], tableMat);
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
// 背景の板（見た目だけ）
{
  const back = new THREE.Mesh(new THREE.BoxGeometry(TABLE_HALF_W * 2 + 0.8, 7, 0.2), frameMat);
  back.position.set(0, 2.5, -9.2);
  back.receiveShadow = true;
  scene.add(back);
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
// コイン
// ---------------------------------------------------------------
const coinGeo = new THREE.CylinderGeometry(COIN_R, COIN_R, COIN_H, 40);
const coinMat = new THREE.MeshStandardMaterial({ color: 0xffc845, metalness: 1.0, roughness: 0.28 });
const coinMesh = new THREE.InstancedMesh(coinGeo, coinMat, MAX_COINS);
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
  const flat = new THREE.Quaternion();
  const jitter = () => (Math.random() - 0.5) * 0.1;
  const pitch = COIN_R * 2 + 0.05; // 並べる間隔
  // 台の上（2 段。上の段は半分ずらす）
  for (let layer = 0; layer < 2; layer++) {
    const off = layer * pitch * 0.5;
    for (let x = -COIN_FILL_X + off; x <= COIN_FILL_X; x += pitch) {
      for (let z = PUSHER_FRONT_MIN + 0.6 + off; z <= FRONT_Z - 0.3; z += pitch) {
        spawnCoin({ x: x + jitter(), y: COIN_H / 2 + 0.01 + layer * (COIN_H + 0.02), z: z + jitter() }, flat);
      }
    }
  }
  // プッシャーの上
  for (let x = -COIN_FILL_X; x <= COIN_FILL_X; x += pitch) {
    for (let z = WALL_Z + COIN_R + 0.05; z <= PUSHER_FRONT_MIN - COIN_R; z += pitch) {
      spawnCoin({ x: x + jitter(), y: PUSHER_TOP + COIN_H / 2 + 0.02, z: z + jitter() }, flat);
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
const CHUTE_TOP_Y = 2.85; // レール上端（コインを入れる位置）の床面の高さ
const CHUTE_END_Y = 1.8; // レール下端（出口）の床面の高さ（プッシャー上のコインと距離を取る）
const CHANNEL_HW = COIN_H / 2 + 0.07; // レールの溝の幅の半分
const RAIL_HALF_H = 0.55; // ガイドの高さの半分
const MAX_PENDING = 3; // 投入待ちの上限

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

    const speed = 1.5 + Math.random() * 0.3;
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
const creditEl = document.getElementById("credit")!;
const wonEl = document.getElementById("won")!;
const onTableEl = document.getElementById("onTable")!;
function updateHud(): void {
  creditEl.textContent = String(credit);
  wonEl.textContent = String(won);
  onTableEl.textContent = String(coins.length);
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
  pointer.set((ev.clientX / window.innerWidth) * 2 - 1, -(ev.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  if (!raycaster.ray.intersectPlane(aimPlane, hitPoint)) return;
  const dx = hitPoint.x - launcher.pivot.x;
  const dz = hitPoint.z - launcher.pivot.z;
  setLauncherAim(Math.atan2(-dz, Math.max(dx, 0.01)));
}

renderer.domElement.addEventListener("pointerdown", (ev) => {
  unlockAudio();
  aimByPointer(ev);
  launcher.drop();
});
window.addEventListener("pointermove", aimByPointer);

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

/** ↑ / ↓ を押し続けている間、投入機の向きを変える */
function applyKeyTurn(dt: number): void {
  const dir = (keys.has("ArrowUp") ? 1 : 0) - (keys.has("ArrowDown") ? 1 : 0);
  if (dir !== 0) setLauncherAim(launcherTargetAim + dir * AIM_KEY_SPEED * dt);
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
    // 奥の壁を越えて裏側へ落ちたコインも片付ける
    const fellBehind = p.z < WALL_Z - 0.5 && p.y < WALL_TOP;
    if (p.y < -1.8 || fellBehind) {
      if (!warmingUp && !fellBehind && p.z > FRONT_Z - 0.5) {
        won++;
        credit++;
        playWin();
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
    stats: () => ({ credit, won, coins: coins.length, pending: totalPending() }),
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

  updateHud();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
