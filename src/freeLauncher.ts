// フリーモードのコインと投入機

import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import { createCoinMaterials } from "./coinTexture";
import { BONUS_START, COIN_H, COIN_R, FRONT_Z, JP_PER_COIN, MAX_COINS, PUSHER_FRONT_MIN, PUSHER_TOP, STEP, TABLE_HALF_W, WALL_Z } from "./freeConfig";
import { overSideGap, scene, wallX, world } from "./freeBoard";
import { usableCredit } from "./freeScore";
import { free } from "./freeState";

// ---------------------------------------------------------------
// コイン
// ---------------------------------------------------------------
const coinGeo = new THREE.CylinderGeometry(COIN_R, COIN_R, COIN_H, 40);
// 縁・表（星）・裏（数字の 1）で別の材質を使い、表裏がわかるようにする
export const coinMesh = new THREE.InstancedMesh(coinGeo, createCoinMaterials(), MAX_COINS);
coinMesh.castShadow = true;
coinMesh.receiveShadow = true;
coinMesh.count = 0;
coinMesh.frustumCulled = false;
scene.add(coinMesh);

export const coins: RAPIER.RigidBody[] = [];

// コインどうしが滑りにくく跳ねにくいようにして、実機のように上へ積み重なるようにする
const COIN_FRICTION = 0.55; // 摩擦
const COIN_RESTITUTION = 0.03; // 跳ね返り
const COIN_ANGULAR_DAMPING = 2.0; // 回転の減衰（着地した後に転がり続けにくくする）
// すり抜け防止の精密な判定（CCD）は重いので、この速さを超えて動いているコインだけに使う
export const CCD_SPEED = 2.5;
export const CCD_CHECK_INTERVAL = 4; // 何ステップごとに、コインの速さを見て CCD の有無を切り替えるか
// コインが上へ跳ね上がる速さの上限。プッシャーが押し込んだときに、挟まれたコインが重なりを解こうとして
// 上へはじき出されることがある（物理の刻みが粗いほど強く出る）ので、上向きの速さだけを抑える。
// この速さだと、跳ねても高さはコインの厚さほど（約 0.07）にしかならない
export const POP_MAX_VY = 2.0;

/**
 * コインを 1 枚追加する
 * @param angularDamping 回転の減衰。レールの中では速く転がるよう小さい値を渡す
 */
export function spawnCoin(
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
export const MIN_AIM = THREE.MathUtils.degToRad(12); // 向きを変えられる最小の角度（時計の 13 分の向き）
export const MAX_AIM = THREE.MathUtils.degToRad(72); // 向きを変えられる最大の角度（時計の 3 分の向き）
export const AIM_KEY_SPEED = THREE.MathUtils.degToRad(60); // キーを押し続けたときに回る速さ（1 秒あたり）
export const AIM_NUDGE = THREE.MathUtils.degToRad(3); // キーを 1 回押したときに回る角度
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

export const Y_AXIS = new THREE.Vector3(0, 1, 0);

// 投入機の角度（ラジアン。0 なら真横、大きいほど奥向き）
export let launcherAim = (MIN_AIM + MAX_AIM) / 2;
export let launcherTargetAim = launcherAim;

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
    if (!free.warmingUp) this.feed();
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
    free.credit--;
    free.insertedTotal++;
    free.jpPool += JP_PER_COIN; // 投入したコインの一部を JP に積み立てる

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

export const launcher = new Launcher();
export const launchers = [launcher];

export function totalPending(): number {
  return launcher.pending;
}

/** 投入機を向けたい角度を設定する（12〜72 度に収める） */
export function setLauncherAim(aim: number): void {
  launcherTargetAim = THREE.MathUtils.clamp(aim, MIN_AIM, MAX_AIM);
}

/** 物理の 1 ステップごとに、投入機の角度を目標へ近づける */
export function turnLaunchers(): void {
  const maxTurn = AIM_TURN_SPEED * STEP;
  launcherAim += THREE.MathUtils.clamp(launcherTargetAim - launcherAim, -maxTurn, maxTurn);
}
