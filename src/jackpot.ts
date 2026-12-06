// JP 抽選のクルーン（台の上にある、穴の開いた回る皿）
//
// スロットで 7 がそろうと、皿のふちに玉が 1 個出てくる。玉は皿の上を回りながら転がり、
// いずれかの穴に入る。どの穴に落ちたかで払い出し枚数（または JP）が決まる。
// 玉の動きは物理演算そのもので、結果を前もって決めてはいない。
//
// 穴には浅い底があり、入った玉は穴の中に収まったまま皿と一緒に回る。
// 玉は次の抽選が始まるまでそこに残り、次の抽選で玉が出てくるときに回収される（実機と同じ考え方）。
//
// 皿の形（中心からの距離 r に対する高さ）：
//   中央は少し盛り上がり、半径 RING_R のところがいちばん低い溝、そこからふちへ向かって上がる。
//   溝の上に穴が等間隔で並んでいるので、玉は最後には必ずどれかの穴に落ちる。
// 皿は正面（カメラ側）へ少し傾けてあり、ゆっくり回っている。

import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-simd-compat";

const BOWL_R = 2.4; // 皿の半径（穴の外側に、玉が回る広い走路を取る）
const RING_R = 1.3; // 穴が並ぶ円の半径（溝の位置）
const HOLE_R = 0.3; // 穴の半径
const CUP_DEPTH = 0.26; // 穴の深さ（底に止まった玉が、半分ほど穴から見えている深さ）
const SETTLE_TIME = 0.3; // 玉が穴の中にこの秒数とどまったら、その穴に入ったと判断する
const CAP_R = 0.35; // 中央の飾り（金色の半球）の半径
const LABEL_R = 0.78; // 穴の内側に置く、枚数を書いた札の中心までの半径
const LABEL_SIZE = 0.22; // その札の半径
const FENCE_H = 0.45; // ふちの壁の高さ
const BALL_R = 0.2; // 玉の半径
// 玉にかかる重力の倍率。台全体の重力はコインをきびきび動かすため強めにしてあるので、
// 玉だけは弱めて、皿の上をゆったり回るようにする
const BALL_GRAVITY_SCALE = 0.35;
const TILT = THREE.MathUtils.degToRad(20); // 正面への傾き
const SPIN_SPEED = 0.5; // 皿が回る速さ（1 秒あたりのラジアン）
// 皿と玉の物理演算の 1 ステップの時間。台のコインより細かく刻む
// （粗いと、速い玉がふちの壁に当たったときに大きく上へはじかれ、皿の外へ飛び出してしまう）
const BOWL_STEP = 1 / 240;
const NR = 44; // 皿の網目の、半径方向の分割数
const NS = 176; // 皿の網目の、円周方向の分割数

/**
 * 穴の中身。A〜D はランク（払い出し枚数はレベルやフィーバーで変わるので、穴には書かない。
 * 枚数は main.ts が決める）、"JP" はジャックポット
 */
export type Pocket = "JP" | "A" | "B" | "C" | "D";
export const POCKETS: Pocket[] = ["JP", "D", "C", "D", "B", "D", "C", "A"];

/** 中心からの距離 r における皿の面の高さ（皿の中心を原点とした高さ） */
function surfaceY(r: number): number {
  return r < RING_R ? 0.22 * (RING_R - r) ** 2 : 1.0 * (r - RING_R) ** 2;
}

/** k 番目の穴の中心の角度（皿と一緒に回る座標で） */
function holeAngle(k: number): number {
  return (k / POCKETS.length) * Math.PI * 2;
}

/** 穴のラベルの色 */
function pocketColor(p: Pocket): string {
  return { JP: "#ff3040", A: "#b040ff", B: "#ff8a00", C: "#30c060", D: "#c0c0c0" }[p];
}

/**
 * 皿の面とふちの壁の、三角形の網目を作る（穴の部分は三角形を作らない）
 *
 * 網目は同心円状の格子なので、そのまま穴の部分を抜くと穴のふちがギザギザになる。
 * そこで、穴の内側に入った頂点を穴のふち（円周上）へ押し出してから三角形を作る。
 * こうすると、穴に接する三角形の辺がちょうど円周に乗り、ふちがなめらかな円になる。
 */
function buildBowlMesh(): { vertices: Float32Array; indices: Uint32Array; fenceStart: number } {
  const verts: number[] = [];
  const idx: number[] = [];
  const holes = POCKETS.map((_, k) => [RING_R * Math.cos(holeAngle(k)), RING_R * Math.sin(holeAngle(k))]);
  // 穴のふちへ押し出した頂点の番号
  const onRim = new Set<number>();

  const vid = (i: number, j: number) => i * NS + (j % NS);
  for (let i = 0; i <= NR; i++) {
    const r = Math.max(0.001, (BOWL_R * i) / NR);
    for (let j = 0; j < NS; j++) {
      const a = (j / NS) * Math.PI * 2;
      let x = r * Math.cos(a);
      let z = r * Math.sin(a);
      for (const [hx, hz] of holes) {
        const d = Math.hypot(x - hx, z - hz);
        if (d < HOLE_R) {
          // 穴の中心から外へ向けて、穴のふちまで押し出す
          const k = d > 1e-6 ? HOLE_R / d : 0;
          x = hx + (x - hx) * k;
          z = hz + (z - hz) * k;
          onRim.add(verts.length / 3);
          break;
        }
      }
      verts.push(x, surfaceY(Math.hypot(x, z)), z);
    }
  }
  // ふちの壁の上端の頂点
  const topBase = verts.length / 3;
  for (let j = 0; j < NS; j++) {
    const a = (j / NS) * Math.PI * 2;
    verts.push(BOWL_R * Math.cos(a), surfaceY(BOWL_R) + FENCE_H, BOWL_R * Math.sin(a));
  }

  /** 三角形を追加する。面の表が desired の向きを向くよう、頂点の順番をそろえる */
  const tri = (a: number, b: number, c: number, desired: THREE.Vector3) => {
    const p = (n: number) => new THREE.Vector3(verts[n * 3], verts[n * 3 + 1], verts[n * 3 + 2]);
    const pa = p(a);
    const n = new THREE.Vector3().crossVectors(p(b).sub(pa), p(c).sub(pa));
    if (n.dot(desired) >= 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  };

  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < NR; i++) {
    for (let j = 0; j < NS; j++) {
      const a = vid(i, j);
      const b = vid(i + 1, j);
      const c = vid(i + 1, j + 1);
      const d = vid(i, j + 1);
      // 3 つの頂点がすべて穴のふちにある三角形は、穴をふさぐだけなので作らない
      const rim = (n: number) => onRim.has(n);
      if (!(rim(a) && rim(b) && rim(c))) tri(a, b, c, up);
      if (!(rim(a) && rim(c) && rim(d))) tri(a, c, d, up);
    }
  }
  // ふちの壁（内側を向く）。見た目では透明にするので、どこから始まるかを覚えておく
  const fenceStart = idx.length;
  for (let j = 0; j < NS; j++) {
    const a = vid(NR, j);
    const b = vid(NR, j + 1);
    const c = topBase + ((j + 1) % NS);
    const d = topBase + j;
    const ang = ((j + 0.5) / NS) * Math.PI * 2;
    const inward = new THREE.Vector3(-Math.cos(ang), 0, -Math.sin(ang));
    tri(a, b, c, inward);
    tri(a, c, d, inward);
  }
  return { vertices: new Float32Array(verts), indices: new Uint32Array(idx), fenceStart };
}

/** 穴の底に貼る、中身（枚数や JP）を書いた円い板の画像 */
function makePocketLabel(p: Pocket): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const g = canvas.getContext("2d")!;
  g.fillStyle = pocketColor(p);
  g.beginPath();
  g.arc(64, 64, 64, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#fff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = `900 ${p === "JP" ? 64 : 78}px Arial Black, Arial, sans-serif`;
  g.fillText(String(p), 64, 68);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class JackpotBowl {
  /** 玉がどれかの穴に落ちたときに呼ばれる */
  onResult: (pocket: Pocket) => void = () => {};
  /** これまでの結果（開発中の確認用。穴の番号と、玉が出てから穴に入るまでの秒数） */
  readonly history: { pocket: Pocket; seconds: number }[] = [];

  private readonly body: RAPIER.RigidBody;
  private readonly group = new THREE.Group(); // 回る部分（皿・穴）
  private readonly tiltQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), TILT);
  private readonly q = new THREE.Quaternion();
  private readonly qInv = new THREE.Quaternion();
  private angle = 0;
  /**
   * 皿と玉だけの物理世界。台のコインとは触れ合わないので、台とは別に細かい刻みで計算する
   * （台はコインが多くても軽く動くよう粗い刻みにしているため）
   */
  private readonly world: RAPIER.World;
  private ball: RAPIER.RigidBody | null = null;
  private readonly ballMesh: THREE.Mesh;
  private ballTime = 0;
  private lastNudge = 0;
  private inHoleTime = 0; // 玉が穴の中にいる時間（収まったかどうかの判定に使う）
  /** 穴に収まった玉の位置（皿と一緒に回る座標で）。null なら収まった玉はない */
  private restingLocal: THREE.Vector3 | null = null;

  /** @param gravity 重力（台と同じものを渡す） */
  constructor(
    gravity: { x: number; y: number; z: number },
    scene: THREE.Scene,
    readonly center: THREE.Vector3,
  ) {
    const world = new RAPIER.World(gravity);
    this.world = world;
    const { vertices, indices, fenceStart } = buildBowlMesh();

    // 物理：回る皿（プログラムで回すキネマティックな物体）
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(center.x, center.y, center.z)
        .setRotation(this.tiltQ),
    );
    world.createCollider(
      RAPIER.ColliderDesc.trimesh(vertices, indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setFriction(0.35)
        .setRestitution(0.2),
      this.body,
    );
    // 穴の底と内側の壁（皿と一緒に回る）。玉はここで止まり、穴に収まった姿が見える。
    // 壁がないと、皿の面の裏側へ横に抜けてしまうので、細い板を円く並べて囲む
    const WALL_SEGMENTS = 12;
    const wallR = HOLE_R + 0.02; // 壁の板の中心までの半径（内側の面がちょうど穴のふちになる）
    const wallHalfLen = (Math.PI * wallR) / WALL_SEGMENTS + 0.01;
    const wallHalfH = (CUP_DEPTH - 0.01) / 2;
    POCKETS.forEach((_, k) => {
      const a = holeAngle(k);
      const hx = RING_R * Math.cos(a);
      const hz = RING_R * Math.sin(a);
      world.createCollider(
        RAPIER.ColliderDesc.cylinder(0.03, HOLE_R + 0.04)
          .setTranslation(hx, -CUP_DEPTH - 0.03, hz)
          .setFriction(0.8)
          .setRestitution(0.05),
        this.body,
      );
      for (let i = 0; i < WALL_SEGMENTS; i++) {
        const th = (i / WALL_SEGMENTS) * Math.PI * 2;
        // 板の長い辺が円の接線の向きになるように回す
        const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -(th + Math.PI / 2));
        world.createCollider(
          RAPIER.ColliderDesc.cuboid(wallHalfLen, wallHalfH, 0.02)
            .setTranslation(hx + wallR * Math.cos(th), -0.01 - wallHalfH, hz + wallR * Math.sin(th))
            .setRotation(rot)
            .setFriction(0.3)
            .setRestitution(0.1),
          this.body,
        );
      }
    });

    // 中央の盛り上がりの飾りにも当たり判定を付ける（玉が飾りをすり抜けないように）。
    // 下半分は皿の面の下に隠れるので、見た目の半球と同じ大きさの球で済ませる
    world.createCollider(
      RAPIER.ColliderDesc.ball(CAP_R)
        .setTranslation(0, surfaceY(0) - 0.05, 0)
        .setFriction(0.3)
        .setRestitution(0.4),
      this.body,
    );

    // 描画：皿
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeVertexNormals();
    // 皿の面と、ふちの壁で材質を分ける（壁はガラスにして、向こう側の玉が隠れないようにする）
    geo.addGroup(0, fenceStart, 0);
    geo.addGroup(fenceStart, indices.length - fenceStart, 1);
    const bowlMat = new THREE.MeshStandardMaterial({
      color: 0x2a4fa8,
      metalness: 0.6,
      roughness: 0.25,
      side: THREE.DoubleSide,
    });
    const fenceMat = new THREE.MeshStandardMaterial({
      color: 0xbfe0ff,
      metalness: 0.1,
      roughness: 0.05,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const bowl = new THREE.Mesh(geo, [bowlMat, fenceMat]);
    bowl.receiveShadow = true;
    this.group.add(bowl);

    // 穴：内側の暗い筒、ふちの金色の輪、底のラベル
    const tubeMat = new THREE.MeshStandardMaterial({ color: 0x0a0a14, side: THREE.BackSide });
    const ringMat = new THREE.MeshStandardMaterial({ color: 0xffd060, metalness: 0.9, roughness: 0.25 });
    const upVec = new THREE.Vector3(0, 1, 0);
    POCKETS.forEach((p, k) => {
      const labelTex = makePocketLabel(p);
      const a = holeAngle(k);
      const x = RING_R * Math.cos(a);
      const z = RING_R * Math.sin(a);
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(HOLE_R, HOLE_R, CUP_DEPTH, 24, 1, true), tubeMat);
      tube.position.set(x, -CUP_DEPTH / 2, z);
      this.group.add(tube);
      // ふちの輪は穴の中身ごとの色にして、遠くからでも見分けられるようにする
      const col = new THREE.Color(pocketColor(p));
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(HOLE_R + 0.02, 0.045, 8, 32),
        new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.6, metalness: 0.5, roughness: 0.3 }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(x, 0.0, z);
      this.group.add(ring);
      const label = new THREE.Mesh(
        new THREE.CircleGeometry(HOLE_R, 24),
        new THREE.MeshBasicMaterial({ map: labelTex, toneMapped: false }),
      );
      label.rotation.x = -Math.PI / 2;
      label.rotation.z = -a - Math.PI / 2; // 文字が皿の外側から読める向き
      label.position.set(x, -CUP_DEPTH + 0.005, z); // 穴の底に貼る
      this.group.add(label);

      // 穴のすぐ内側（中心寄り）の皿の面にも同じ札を貼る。玉が穴に入っていても読める
      const tag = new THREE.Mesh(
        new THREE.CircleGeometry(LABEL_SIZE, 32),
        new THREE.MeshBasicMaterial({ map: labelTex, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 }),
      );
      tag.rotation.set(-Math.PI / 2, 0, -a - Math.PI / 2);
      // 皿の面の傾きに合わせて寝かせる
      const slope = -0.44 * (RING_R - LABEL_R); // 面の高さの、中心からの距離に対する変化率
      const normal = new THREE.Vector3(-slope * Math.cos(a), 1, -slope * Math.sin(a)).normalize();
      tag.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(upVec, normal));
      tag.position.set(LABEL_R * Math.cos(a), surfaceY(LABEL_R) + 0.012, LABEL_R * Math.sin(a));
      this.group.add(tag);
    });

    // 中央の飾り（玉と見間違えないよう、金色にする）
    const cap = new THREE.Mesh(
      new THREE.SphereGeometry(CAP_R, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xffd060, metalness: 0.9, roughness: 0.3 }),
    );
    cap.position.y = surfaceY(0) - 0.05;
    this.group.add(cap);

    this.group.position.copy(center);
    scene.add(this.group);

    // 回らない部分：皿の外周の金色の縁と、玉が出てくる筒
    const fixed = new THREE.Group();
    fixed.position.copy(center);
    fixed.quaternion.copy(this.tiltQ);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(BOWL_R + 0.05, 0.08, 10, 64), ringMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = surfaceY(BOWL_R) + FENCE_H;
    fixed.add(rim);
    const pipe = new THREE.Mesh(
      new THREE.CylinderGeometry(BALL_R + 0.06, BALL_R + 0.06, 1.0, 16, 1, true),
      new THREE.MeshStandardMaterial({ color: 0xd0d8e8, metalness: 0.9, roughness: 0.2, side: THREE.DoubleSide }),
    );
    const sp = this.spawnLocal();
    pipe.position.set(sp.x, sp.y + 0.55, sp.z);
    fixed.add(pipe);
    // 皿を支える台座
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(BOWL_R + 0.1, BOWL_R - 0.3, 0.8, 48),
      new THREE.MeshStandardMaterial({ color: 0x5a1f2e, metalness: 0.3, roughness: 0.5 }),
    );
    // 台座の上面は穴の底より下にする（上にあると、穴の底の札が台座で隠れてしまう）
    pedestal.position.y = -CUP_DEPTH - 0.12 - 0.4;
    fixed.add(pedestal);
    scene.add(fixed);

    // 玉
    this.ballMesh = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_R, 24, 16),
      // 青い皿の上で目立つよう、あざやかなピンクにして自ら光らせる
      new THREE.MeshStandardMaterial({
        color: 0xff3a8c,
        emissive: 0xff2070,
        emissiveIntensity: 0.9,
        metalness: 0.2,
        roughness: 0.2,
      }),
    );
    this.ballMesh.castShadow = true;
    // 玉のまわりの皿を照らす小さな明かり（玉の位置がひと目でわかるようにする）
    this.ballMesh.add(new THREE.PointLight(0xff4090, 6, 2.5, 1.5));
    this.ballMesh.visible = false;
    scene.add(this.ballMesh);

    this.updateRotation();
  }

  /** 玉が出てくる位置（傾けた皿の座標で。皿の奥の左寄り） */
  private spawnLocal(): THREE.Vector3 {
    const a = THREE.MathUtils.degToRad(-120);
    const r = BOWL_R - BALL_R - 0.12;
    return new THREE.Vector3(r * Math.cos(a), surfaceY(r) + BALL_R + 0.08, r * Math.sin(a));
  }

  /**
   * 皿を正面から見下ろすカメラの位置と注視点（main.ts が JP 抽選中にカメラを寄せるときに使う）
   * @param distance 皿の中心からカメラまでの距離
   */
  cameraPose(distance: number): { position: THREE.Vector3; target: THREE.Vector3 } {
    // 皿の面に垂直な向きから少しだけ手前に倒した方向から見る
    const dir = new THREE.Vector3(0, 1, 0.55).normalize().applyQuaternion(this.tiltQ);
    return { position: this.center.clone().addScaledVector(dir, distance), target: this.center.clone() };
  }

  /** 抽選中か */
  get active(): boolean {
    return this.ball !== null;
  }

  /** 玉を出して抽選を始める */
  start(): void {
    if (this.ball) return;
    // 前回の抽選で穴に収まっていた玉は回収され、同じ玉がまた筒から出てくる
    this.restingLocal = null;
    const local = this.spawnLocal();
    const pos = local.clone().applyQuaternion(this.tiltQ).add(this.center);
    // 皿のふちに沿う向き（皿の回転と同じ向き）に転がす
    const a = Math.atan2(local.z, local.x);
    // 勢いよく転がすと、遠心力で穴の外側の走路を何周か回り、遅くなるにつれて穴の方へ下りていく
    const speed = 6.0 + Math.random() * 1.2;
    const vel = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(-speed).applyQuaternion(this.tiltQ);
    // 滑らずに転がるよう、進む向きに合わせた回転を最初から与える
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tiltQ);
    const spin = new THREE.Vector3().crossVectors(up, vel).multiplyScalar(1 / BALL_R);
    this.ball = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setLinvel(vel.x, vel.y, vel.z)
        .setAngvel(spin)
        .setGravityScale(BALL_GRAVITY_SCALE)
        .setLinearDamping(0.03)
        .setAngularDamping(0.3)
        .setCcdEnabled(true),
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.ball(BALL_R).setDensity(3).setFriction(0.4).setRestitution(0.25),
      this.ball,
    );
    this.ballTime = 0;
    this.lastNudge = 0;
    this.inHoleTime = 0;
    this.ballMesh.visible = true;
  }

  private updateRotation(): void {
    this.q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.angle).premultiply(this.tiltQ);
    this.qInv.copy(this.q).invert();
  }

  /** 台の物理の 1 ステップごとに呼ぶ。dt を細かく分けて、皿と玉の物理を計算する */
  step(dt: number): void {
    const n = Math.max(1, Math.round(dt / BOWL_STEP));
    this.world.timestep = dt / n;
    for (let i = 0; i < n; i++) this.substep(dt / n);
  }

  private substep(dt: number): void {
    // 皿は時計回りに回す（上から見て）。玉は反対向きに転がし始めるので、行き来しながら穴を探す
    this.angle -= SPIN_SPEED * dt;
    this.updateRotation();
    this.body.setNextKinematicRotation(this.q);
    this.world.step();

    const ball = this.ball;
    if (!ball) return;
    this.ballTime += dt;
    const t = ball.translation();
    const local = new THREE.Vector3(t.x, t.y, t.z).sub(this.center).applyQuaternion(this.qInv);

    // いちばん近い穴と、その中心からの距離
    const n = POCKETS.length;
    const a = Math.atan2(local.z, local.x);
    const k = (((Math.round(a / ((Math.PI * 2) / n)) % n) + n) % n);
    const ha = holeAngle(k);
    const d = Math.hypot(local.x - RING_R * Math.cos(ha), local.z - RING_R * Math.sin(ha));

    // 玉の中心が皿の面より下にあり、穴の内側にしばらくとどまったら、その穴に入ったと判断する
    // （勢いがあって、いったん落ちかけても飛び出していく場合は数えない）
    if (d < HOLE_R - 0.04 && local.y < -0.02) this.inHoleTime += dt;
    else this.inHoleTime = 0;
    if (this.inHoleTime >= SETTLE_TIME) {
      // ここからは物理演算をやめ、穴に収まった位置のまま皿と一緒に回す
      this.restingLocal = local.clone();
      this.world.removeRigidBody(ball);
      this.ball = null;
      this.history.push({ pocket: POCKETS[k], seconds: Math.round(this.ballTime * 10) / 10 });
      this.onResult(POCKETS[k]);
      return;
    }
    // 万一どこかで止まってしまったときは、少しだけ揺らす（実機の「振動」と同じ考え方）
    if (this.ballTime - this.lastNudge > 6 && this.ballTime > 15) {
      const v = ball.linvel();
      if (Math.hypot(v.x, v.y, v.z) < 0.2) {
        ball.applyImpulse({ x: (Math.random() - 0.5) * 0.3, y: 0.2, z: (Math.random() - 0.5) * 0.3 }, true);
        this.lastNudge = this.ballTime;
      }
    }
  }

  /** 描画を物理の状態に合わせる */
  syncMesh(): void {
    this.group.quaternion.copy(this.q);
    if (this.restingLocal) {
      this.ballMesh.position.copy(this.restingLocal).applyQuaternion(this.q).add(this.center);
    } else if (this.ball) {
      const t = this.ball.translation();
      const r = this.ball.rotation();
      this.ballMesh.position.set(t.x, t.y, t.z);
      this.ballMesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }
}
