// バトルモードの狙いのガイド：人の番の間、投入機のレールの出口から、投入機の向きにまっすぐ点の列を描き、
// コインが最初に届く所（奥の壁に当たる所。横向きのときは届く距離の目安まで）に輪を出す（PC・スマホとも）。
// コインはレールの向きのとおりにまっすぐ進み、奥の壁に当たる位置はこの線とほぼ一致する（実際に測って確かめた）。
// 壁に当たったあとは、勢いが残っていれば壁ぞいに転がり、どこで止まるかは台の上のコインしだいなので描かない。
// 好みが分かれるので、画面の下の「ガイド」ボタン（G キー）で出すかどうかを選べる。初めは出さない

import * as THREE from "three";
import { COIN_R, LIVE, PUSHER_TOP, WALL_Z } from "./battleConfig";
import { bs, controller, isHuman, liveTwoNow } from "./battleState";
import { chuteExitOf, scene } from "./battleBoard";
import { aimLauncher } from "./battleInput";
import { guideEnabled } from "./battleHud";

const GUIDE_Y = PUSHER_TOP + 0.25; // 点の列を描く高さ（上の段のコインの上あたり）
const DOT_GAP = 0.4; // 点の間隔
const DOT_SPEED = 0.9; // 点が行き先へ流れていく速さ（1 秒に進む距離）
const MAX_DOTS = 40;
const HIT_Z = WALL_Z + COIN_R * 0.5; // コインが奥の壁に当たったときの、コインの中心の奥行き（測った値でおよそ -3.8）
const MAX_REACH = 4.8; // 横向きに近く、奥の壁に届かないときに線を伸ばす長さ（測った値で、コインが止まるまでに進むおよその距離）
const FADE_SPEED = 6; // 出し入れのときに、1 秒で変える濃さ
const OPACITY = 0.65; // 台の上の物を邪魔しすぎないよう、少しすけさせる
const EDGE_OPACITY = 0.25;
const COLORS = [0xffa08a, 0x9ad4ff]; // 左のチーム（薄い朱色。金色のコインにまぎれないよう、黄色にはしない）・右のチーム（薄い水色）

// コインやほかの物に隠れないよう、奥行きを比べずに、いちばん最後に描く。
// 寝かせた円は、向きによって裏から見ることになるので、両面を描く。色は、明るさの調整（トーンマッピング）でくすませない
const dotMat = new THREE.MeshBasicMaterial({
  transparent: true,
  depthTest: false,
  depthWrite: false,
  side: THREE.DoubleSide,
  toneMapped: false,
});
const ringMat = dotMat.clone();
// 白い台やコインの上でも見えるよう、点と輪の下に、ひと回り大きい黒い縁を敷く
const edgeMat = dotMat.clone();
edgeMat.color.setHex(0x101020);
const dotGeo = new THREE.CircleGeometry(0.13, 16).rotateX(-Math.PI / 2);
const dotEdgeGeo = new THREE.CircleGeometry(0.19, 16).rotateX(-Math.PI / 2);
const ringGeo = new THREE.RingGeometry(0.36, 0.52, 40).rotateX(-Math.PI / 2);
const ringEdgeGeo = new THREE.RingGeometry(0.31, 0.57, 40).rotateX(-Math.PI / 2);

const group = new THREE.Group();
group.renderOrder = 20;
const dots: THREE.Object3D[] = [];
for (let i = 0; i < MAX_DOTS; i++) {
  const d = new THREE.Object3D();
  const edge = new THREE.Mesh(dotEdgeGeo, edgeMat);
  edge.renderOrder = 20;
  const dot = new THREE.Mesh(dotGeo, dotMat);
  dot.renderOrder = 21;
  d.add(edge, dot);
  dots.push(d);
  group.add(d);
}
const ring = new THREE.Object3D();
const ringEdge = new THREE.Mesh(ringEdgeGeo, edgeMat);
ringEdge.renderOrder = 20;
const ringFace = new THREE.Mesh(ringGeo, ringMat);
ringFace.renderOrder = 21;
ring.add(ringEdge, ringFace);
group.add(ring);
group.visible = false;
scene.add(group);

let shown = 0; // 出している濃さ（0〜1）
let flow = 0; // 点を流す量

/** ガイドを出す場面か（ガイドを出す設定にしていて、人の番で、コインを入れている間。KO の演出中は出さない） */
function guideWanted(): boolean {
  // 同時モードでは、試合中はいつも出す。ガイドは 1 組しかなく、人が 2 人の試合では片方の人の分しか出せないので、出さない
  const playing = LIVE ? bs.phase === "live" && isHuman(controller()) && !liveTwoNow() : bs.phase === "turn" && isHuman(bs.owner);
  return guideEnabled() && playing && !bs.paused && bs.koBlend <= 0.05;
}

/** 毎フレーム、ガイドの位置と濃さを、いまの投入機の向きに合わせる */
export function updateAimGuide(dt: number): void {
  const l = guideWanted() ? aimLauncher() : null;
  shown = THREE.MathUtils.clamp(shown + (l ? 1 : -1) * FADE_SPEED * dt, 0, 1);
  group.visible = shown > 0 && !!l;
  if (!l || !group.visible) return;
  flow = (flow + DOT_SPEED * dt) % DOT_GAP;

  // 実際の向き（targetAim ではなく、回っている途中の aim）に合わせ、レールと一緒に動いて見えるようにする
  const from = chuteExitOf(l, l.aim);
  // 向き（台を上から見た向き）。左の投入機は右奥へ、右の投入機は左奥へ進む
  const dir = new THREE.Vector2(Math.cos(l.aim) * (l.side === 0 ? 1 : -1), -Math.sin(l.aim));
  const len = Math.min(MAX_REACH, (from.y - HIT_Z) / -dir.y);
  const to = from.clone().addScaledVector(dir, len);
  const color = COLORS[l.side];
  dotMat.color.setHex(color);
  ringMat.color.setHex(color);
  dotMat.opacity = OPACITY * shown;
  ringMat.opacity = OPACITY * shown;
  edgeMat.opacity = EDGE_OPACITY * shown;
  for (let i = 0; i < MAX_DOTS; i++) {
    const t = (i * DOT_GAP + flow) / Math.max(len, 0.01);
    const d = dots[i];
    // 輪の内側には点を置かない
    d.visible = t < 1 && (1 - t) * len > 0.45;
    if (!d.visible) continue;
    d.position.set(from.x + (to.x - from.x) * t, GUIDE_Y, from.y + (to.y - from.y) * t);
    d.scale.setScalar(0.7 + 0.5 * t); // 行き先に近いほど大きくして、向きがわかるようにする
  }
  const pulse = 1 + 0.08 * Math.sin(performance.now() / 160);
  ring.position.set(to.x, GUIDE_Y, to.y);
  ring.scale.setScalar(pulse);
}
