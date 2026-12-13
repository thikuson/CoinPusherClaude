// バトルモード：プレイヤー（1P）と CPU が、1 つのプッシャー台に交互にコインを投入して戦う
//
// ・台はフリーモードの 2/3 ほどの大きさ。左の投入機が 1P、右の投入機が CPU
// ・自分のターンに受け皿までコインが落ちると、スクリーンの自分のキャラが相手を攻撃する
// ・1 ターンに投入できるのは 1 枚からキャラごとの上限（6〜8 枚）まで。30 秒たつか、ターン終了ボタンを押すか、上限まで投入すると投入を終え、
//   投入したコインが落ちきってから相手のターンになる
// ・相手の HP を 0 にすれば勝ち。手持ちのコインが尽きたら負け。15 ターンたったら HP の多い方の勝ち（同じなら引き分け）
// ・8 名のトーナメントを 3 回勝ち抜けば優勝
// ・ダブルス（?battle&mode=doubles）では、1P とバディ（CPU）の 2 人組で、敵の 2 人組と戦う。
//   左の投入機を 1P とバディが、右の投入機を敵の 2 人が使い、4 人が素早さの順に番を回す。
//   HP・手持ち・SP は 1 人ずつ別に持ち、2 人とも倒れた（または手持ちが尽きた）チームの負け
// ・デモ（?battle&demo、ダブルスは ?battle&mode=doubles&demo）では、キャラをくじで選び、1P の番も CPU が動かして、
//   トーナメントを自動で進める。終わったら、キャラを選び直して最初からやり直す
// ・デバッグ（?battle&debug、ダブルスは ?battle&mode=doubles&debug）では、試合中に数字キーで状態をすぐに変えられる
//   （1：全員の HP を 20 にする、2：全員の SP を最大にする）。それ以外は通常どおり遊べる
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import {
  playChampion,
  playClink,
  playDefeat,
  playDodge,
  playFanfare,
  playFirework,
  playHeal,
  playHit,
  playJackpot,
  playKo,
  playMiss,
  playReach,
  playReelStart,
  playReelStop,
  playSkill,
  playTally,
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
import { createFullscreenButton } from "./fullscreen";
import { acceptsBoardPointer, createTouchPad, usesTouchPad } from "./touchPad";

const urlParams = new URLSearchParams(location.search);
/**
 * 人と CPU の割り当て（?battle&vs=1C-2C のように「左チーム-右チーム」で書く。数字は人（1P〜4P）、C は CPU）。
 * 並びは、左右それぞれのチームの 1 人目・2 人目。1 台の端末を交代で使い、最大 4 人で遊べる
 */
const LINEUPS = ["1-C", "1-2", "1C-CC", "12-CC", "1C-2C", "12-3C", "1C-23", "12-34"];
const vsParam = urlParams.get("vs");
/** いまの割り当て（vs がなければ、これまでの URL（?battle、?battle&mode=doubles）と同じ「1P 対 CPU」「1P・バディ対 CPU・CPU」） */
const LINEUP = vsParam && LINEUPS.includes(vsParam) ? vsParam : urlParams.get("mode") === "doubles" ? "1C-CC" : "1-C";
/** ダブルス（2 対 2）で遊ぶか。false ならシングルス（1 対 1） */
const DOUBLES = LINEUP.length > 3;
/**
 * 選手の番号ごとの、操作する人の番号（1〜4 が 1P〜4P、0 が CPU）。選手の番号の決まりは teamOf を参照。
 * デモと自動対戦では、ここに人の番号があっても CPU が動かす（isHuman を参照）
 */
const PLAYERS: number[] = (() => {
  const [l, r] = LINEUP.split("-");
  const no = (ch: string) => (ch === "C" ? 0 : Number(ch));
  const list: number[] = [];
  for (let k = 0; k < l.length; k++) list.push(no(l[k]), no(r[k]));
  return list;
})();
/** 遊ぶ人の数 */
const HUMANS = Math.max(...PLAYERS);
/**
 * 調整用の自動対戦（?battle&sim=回数）。CPU 同士の総当たりを、1 組につき「回数 × 左右入れ替えの 2 試合」行い、勝率などを集計する。
 * 演出（描画・光・音）を省き、物理と進行だけを早回しで進める。&shard=k/m を付けると、m 個に分けた k 番目（0 から）だけを行う
 * （ブラウザのタブを複数開いて、手分けして回すため）
 */
const SIM_ROUNDS = DOUBLES ? 0 : Math.max(0, Math.floor(Number(urlParams.get("sim") ?? 0) || 0));
const SIM = SIM_ROUNDS > 0;
/** デモ（?battle&demo）。操作は受け付けず（一時停止と音の設定だけは使える）、トーナメントを自動で進める */
const DEMO = !SIM && urlParams.has("demo");
/** デバッグ（?battle&debug）。試合中に数字キーで HP・SP をすぐに変えられる（フリーモードの ?debug と同じ条件で有効にする） */
const DEBUG = !SIM && !DEMO && urlParams.has("debug");
/** 人の番も CPU が動かすか（自動対戦とデモ） */
const AUTO_1P = SIM || DEMO;
/**
 * いまの試合の、選手の番号ごとの操作する人の番号（1〜4 が 1P〜4P、0 が CPU）。
 * トーナメントでは、試合ごとに戦う 2 組が変わるので、試合を始めるときに決め直す（setMatchPlayers）
 */
let matchPlayers: number[] = [0, 0, 0, 0];

/** その選手を人が動かすか（false なら CPU が動かす。自動対戦とデモでは、いつも CPU） */
function isHuman(i: number): boolean {
  return !AUTO_1P && i >= 0 && (matchPlayers[i] ?? 0) > 0;
}

/** 札の決まり：人は「1P」〜「4P」、人が 1 人だけのときの味方の CPU は「バディ」、ほかは「CPU」 */
function labelOf(p: number, team: number): string {
  if (p > 0) return `${p}P`;
  if (team === 0 && HUMANS === 1) return "バディ";
  return "CPU";
}

/** いまの試合の、選手の札（デモでも、割り当てのとおりに出す） */
function whoLabel(i: number): string {
  return labelOf(matchPlayers[i] ?? 0, i % 2);
}

/** URL の割り当ての、選手の札（キャラ選択で使う） */
function lineupLabel(i: number): string {
  return labelOf(PLAYERS[i] ?? 0, i % 2);
}

/** そのチームの選手の番号（試合の前でも使えるよう、割り当てから求める） */
function slotsOf(team: 0 | 1): number[] {
  return PLAYERS.map((_, i) => i).filter((i) => i % 2 === team);
}

/** VS の画面に出す、いまの試合のチームの札（例：「1P」「1P ＆ バディ」「2P ＆ CPU」。人がいないチームは「CPU」） */
function entryWho(team: 0 | 1): string {
  const ids = slotsOf(team);
  if (ids.every((i) => matchPlayers[i] === 0)) return "CPU";
  return ids.map(whoLabel).join(" ＆ ");
}

/** 人の番号の並びから、組の呼び方を作る（例：「1P」「1P・2P」「2P チーム」（CPU と組んでいるとき）。人がいなければ「CPU」） */
function playersLabel(ps: number[]): string {
  const hs = ps.filter((p) => p > 0).map((p) => `${p}P`);
  if (hs.length === 0) return "CPU";
  return hs.join("・") + (hs.length < ps.length ? " チーム" : "");
}

/** 勝ち負けの表示に使う、いまの試合のチームの呼び方 */
function teamLabel(team: 0 | 1): string {
  return playersLabel(slotsOf(team).map((i) => matchPlayers[i]));
}

/** チーム（0：1P の側、1：敵の側） */
type TeamNo = 0 | 1;
/**
 * 選手の番号からチームを求める。
 * 番号は 0：1P、1：敵の 1 人目、2：バディ（ダブルスのみ）、3：敵の 2 人目（ダブルスのみ）。
 * シングルスの番号（0：1P、1：CPU）とそのまま同じになるよう、偶数を味方・奇数を敵にしている
 */
function teamOf(i: number): TeamNo {
  return (i % 2) as TeamNo;
}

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
const MAX_TURNS = 15; // このターン数を終えたら、HP で勝ち負けを決める（ターンの数え方は clock を参照）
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
// 受け皿に落ちたコインのうち、手持ちに戻る割合（残りは攻撃に使われる）。
// 0.3 では勝負の 6 割が手持ち切れで決まり、番が多く回る（＝多く投入する）素早いキャラほど不利だったため、0.45 に上げた
const RETURN_RATE = 0.45;
const GUARD_PER_SLOT = 0.1; // 投入しなかった枠 1 つあたりの、相手の次のターンに受けるダメージの減り方
// ガードを数える基準の枚数（全キャラ共通）。キャラの上限を基準にすると、上限の多いキャラが
// 同じ枚数を入れてもガードが多く付き、上限が多いことに欠点がなくなるため、共通の 6 枚にする
const GUARD_BASE_DROPS = 6;
const COMBO_WINDOW = 1.5; // 前のコインが落ちてから、この秒数の間に次が落ちればコンボが続く
const COMBO_BONUS_EVERY = 5; // このコンボごとに、スクリーンからコインのごほうびが降ってくる
const COMBO_BONUS_COINS = 2; // コンボのごほうびのコインの枚数
// 1 ターンに相手へ与えたダメージがこの値に達するごとに、殴られたキャラからコインが 1 枚はじけ飛び、台へ降る
// （以前はコンボ 5 以上の攻撃 1 回ごとに 1 枚だったが、攻撃力の低いキャラでも手数だけで毎ターン 4 枚奪えたので、ダメージの大きさで決める）
const SPILL_DAMAGE = 30;
const SPILL_MAX_PER_TURN = 4; // 1 ターンに飛び散るコインの上限（降ったコインでさらに落ちて、止まらなくなるのを防ぐ）
const RUSH_COMBO = 10; // このコンボに達すると「コインラッシュ」が起きる（1 ターンに 1 回まで）
const RUSH_COINS = 10; // コインラッシュでスクリーンから降るコインの枚数
const RUSH_TIME = 6; // コインラッシュ・ラッシュメダルで、プッシャーが速くなる秒数
const RUSH_SPEED = 1.6; // そのときのプッシャーの速さ（ふだんの何倍か）
// ゴールドラッシュターン。このターンになったら、どのキャラも次に自分の番を始めるときに 1 回だけコインが降ってくる
// （素早いキャラが同じターンに 2 回もらったり、遅いキャラがそのターンに番がなくてもらい損ねたりしないように、1 キャラ 1 回ずつ）
const GOLD_TURNS = [5, 10]; // 最大 15 ターンに合わせて、試合の 1/3 と 2/3 のところ
const GOLD_TURN_COINS = 8; // ゴールドラッシュターンに降ってくる枚数
const BIG_HIT_FROM = 8; // 1 ターンにこの枚数が落ちたら「○ HIT!」の演出をする
const BIG_HIT_EVERY = 4; // そのあとは、この枚数ごとに演出する
const SP_PER_COIN = 0.5; // 受け皿にコインが 1 枚落ちるごとにたまる SP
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
// 台の上を滑りやすくするとき（ペンギンのスキル）に摩擦を変える当たり判定（床とプッシャー）
const slipColliders: RAPIER.Collider[] = [];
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
const screenMesh = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(new THREE.PlaneGeometry(SCREEN_W, SCREEN_H), screenMat);
const screenBezels: THREE.Mesh[] = []; // スクリーンの縁（スマホで帯を重ねている間は隠す）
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
function pusherFrontZ(phase: number): number {
  const mid = (PUSHER_FRONT_MIN + PUSHER_FRONT_MAX) / 2;
  const amp = (PUSHER_FRONT_MAX - PUSHER_FRONT_MIN) / 2;
  return mid - amp * Math.cos(2 * Math.PI * phase);
}
let pusherPhase = 0;
const pusherBody = world.createRigidBody(
  RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, PUSHER_CENTER_Y, pusherFrontZ(0) - PUSHER_HALF_D),
);
slipColliders.push(
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(TABLE_HALF_W - 0.02, PUSHER_HALF_H, PUSHER_HALF_D).setFriction(0.5).setRestitution(0.05),
    pusherBody,
  ),
);
const slipFrictions = slipColliders.map((c) => c.friction()); // ふだんの摩擦（元に戻すときに使う）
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
  amount: number; // 効果の量（キャラの bonusRate 倍。いまは全キャラ 1.0）
  weight: number; // 出やすさ
}
const BONUS_KINDS: BonusKind[] = [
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
  temp = false; // スキルで落としたメダル（落ちたら代わりを出さずに消す）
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

// スキルで落とすメダル（ウサギ・コアラ）。スクリーンの下の払い出し口から、1 枚ずつ順に落とす
const skillMedalQueue: BonusId[] = [];
let skillMedalTimer = 0;
const SKILL_MEDAL_GAP = 0.5; // 次のメダルを落とすまでの秒数

function stepSkillMedals(): void {
  if (skillMedalQueue.length === 0) return;
  skillMedalTimer -= STEP;
  if (skillMedalTimer > 0) return;
  const pos = { x: (Math.random() * 2 - 1) * 1.8, y: HOOD_BOTTOM - BONUS_HALF_H - 0.3, z: WALL_Z + BONUS_R + 0.1 };
  // ほかのメダルと重なる位置には出さない（少し待ってから、別の位置で出し直す）
  const blocked = bonusItems.some((o) => {
    if (!o.body) return false;
    const q = o.body.translation();
    return Math.hypot(q.x - pos.x, q.y - pos.y, q.z - pos.z) < 1.4;
  });
  if (blocked) {
    skillMedalTimer = 0.1;
    return;
  }
  const kind = BONUS_KINDS.find((k) => k.id === skillMedalQueue[0])!;
  skillMedalQueue.shift();
  const item = new BonusItem(kind, pos);
  item.temp = true;
  bonusItems.push(item);
  skillMedalTimer = SKILL_MEDAL_GAP;
}

/** スキルで落としたメダルを片付ける */
function removeTempMedal(item: BonusItem): void {
  if (item.body) world.removeRigidBody(item.body);
  item.body = null;
  scene.remove(item.mesh);
  bonusItems.splice(bonusItems.indexOf(item), 1);
}

function stepBonusItems(): void {
  stepSkillMedals();
  for (const item of [...bonusItems]) {
    if (item.body) {
      const p = item.body.translation();
      const overEdge = p.z > FRONT_Z + 0.05 && p.y < -0.25;
      if (p.y < -1.8 || overEdge) {
        if ((overEdge || p.z > FRONT_Z - 0.5) && !warmingUp) onBonusWon(item.kind, p);
        world.removeRigidBody(item.body);
        item.body = null;
        item.mesh.visible = false;
        if (item.temp) {
          removeTempMedal(item);
          continue;
        }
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
    // 手持ちが減るのは、いま番のキャラ（ダブルスでは、同じ投入機を 2 人で使う）
    if (owner >= 0) fighters[owner].hand--;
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
  idx: number; // 選手の番号（fighters の何番目か）
  team: TeamNo;
  char: CharDef;
  down: boolean; // 戦えなくなったか（HP が 0 になった、またはダブルスで手持ちが尽きた）
  hp: number;
  hand: number;
  sp: number;
  returnAcc: number; // 手持ちに戻るコインの端数（RETURN_RATE ずつたまり、1 枚になったら戻す）
  guard: number; // 相手の次のターンに受けるダメージの減る割合（0〜0.5）
  sideLost: number; // サイドに落としたコインの枚数（相手の次のターンの始めに、スクリーンから相手の台へ降る）
  atb: number; // 順番のゲージ（素早さの速さで 0 から 1 へ進み、1 に届いた方の番になる）
  boost: number; // 自分の番の間に得たゲージの前進（番を終えて左端から始めるときに、一気に進む）
  gold: number; // もらったゴールドラッシュの回数（GOLD_TURNS の何番目までもらったか）
}

/** 攻撃力の増減。手番の番号 from〜to の間だけ効く（いまは使うスキルがないが、仕組みは残しておく） */
interface Mod {
  side: number; // 選手の番号
  mul: number;
  from: number;
  to: number;
}

let fighters: Fighter[];
let launchers: [Launcher, Launcher]; // チームごとの投入機（0：左、1：右）
const mods: Mod[] = [];

// 進行の段階
//   select：キャラ選択 / bracket：トーナメント表 / intro：試合開始の演出 / order：順番のゲージが進む
//   banner：ターンの切り替わりの表示
//   turn：コインを投入できる / settle：投入を終えて、コインが落ちきるのを待つ / over：勝負がついた
type Phase = "select" | "bracket" | "intro" | "order" | "banner" | "turn" | "settle" | "result" | "over";
let phase: Phase = "select";
let half = 0; // いまが何番目の手番か（0 から）
// 順番のゲージが進んだ時間（素早さ 1.0 のキャラのゲージが、左端から右端まで進む時間を 1 とする）。
// ターン数はこれで数える：0〜1 が TURN 1、1〜2 が TURN 2 …（人数や倒れたキャラに関係なく、同じ速さで進む）。
// 番の間（コインを投入している間）は、ゲージと一緒に止まる
let clock = 0;
let nextOwner = 0; // 次の手番のキャラ（順番のゲージで決める）
let prevOwner = -1; // 前の手番のキャラ（続けて番が回ってきたかを調べる）
let owner = -1; // 受け皿に落ちたコインで攻撃するキャラ（ターンの切り替わりの表示中は、前のターンのキャラのまま）
// 人が枠をクリックして選んだ攻撃の相手（選手の番号ごと。-1 なら選んでいない＝ランダム）
const chosenTarget = [-1, -1, -1, -1];
let lastHuman = -1; // いちばん最近に番が回ってきた人の選手（CPU の番の間も、この人が向きや攻撃の相手を変えられる）
let handoffFrom = -1; // 最後に番を終えた人の選手（交代の確認を出すかを決める。-1 なら試合の始め）
let waitingHandoff = false; // 交代の確認（「2P の番です　タップで開始」）を出して、押されるのを待っているか
let turnTarget = -1; // この手番の攻撃の相手（選んでいないときに、手番の始めにくじで決める）
let phaseTime = 0; // いまの段階に入ってからの秒数
let turnLeft = TURN_TIME; // ターンの残り秒数
let drops = 0; // このターンに投入した枚数
let maxDrops = 6; // このターンに投入できる上限（キャラの上限。スキルで増える）
/**
 * 試合の集計（選手ごと。入れた枚数・受け皿に落ちた枚数・最大コンボ・サイド落ち・スキルの回数・与えたダメージ）。
 * 結果の画面の成績と、調整用の自動対戦の集計に使う。試合を始めるときに 0 に戻す
 */
const stats = { put: [0, 0, 0, 0], won: [0, 0, 0, 0], maxCombo: [0, 0, 0, 0], side: [0, 0, 0, 0], skill: [0, 0, 0, 0], dmg: [0, 0, 0, 0] };
/** 大会を通した成績（1 つの組の分） */
interface TourStat {
  dmg: number;
  maxCombo: number;
  put: number;
  won: number;
  side: number;
  skill: number;
  ko: number;
}
/** 大会を通した人の組ごとの成績（entrants の番号ごと。優勝の表彰の画面に出す。大会を作るときに空にする） */
const tourStats = new Map<number, TourStat>();
function newTourStat(): TourStat {
  return { dmg: 0, maxCombo: 0, put: 0, won: 0, side: 0, skill: 0, ko: 0 };
}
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
let slipLeft = 0; // 台の上が滑りやすい残り秒数（ペンギンのスキル）
let turnWon = 0; // このターンに受け皿へ落ちた枚数（「○ HIT!」の演出に使う）
let turnDamage = 0; // このターンに相手へ与えたダメージの合計（ターンの終わりに表示する）
let turnMaxCombo = 0; // このターンの最大コンボ
let rushDone = false; // このターンにコインラッシュが起きたか
let spillCount = 0; // このターンに飛び散ったコインの枚数
const wonCoins = new Set<RAPIER.RigidBody>(); // 手前の縁から落ちて、獲得として数え終わったコイン（画面の外へ落ちきるまで残す）
let paused = false;
let warmingUp = true;

/**
 * いまのターン数。素早さ 1.0 のキャラは、ちょうど 1 ターンに 1 回番が回ってくる
 * （時間 1.0 ちょうどに届いた番は TURN 1 に数えるよう、切り上げて数える）
 */
function turnNumber(): number {
  return Math.max(1, Math.ceil(clock - 1e-6));
}

/** 相手のチーム */
function otherTeam(team: TeamNo): TeamNo {
  return team === 0 ? 1 : 0;
}

/** まだ戦えるか */
function alive(i: number): boolean {
  const f = fighters[i];
  return !!f && !f.down && f.hp > 0;
}

/** そのチームの、まだ戦える選手の番号 */
function aliveOf(team: TeamNo): number[] {
  return fighters.filter((f) => f.team === team && alive(f.idx)).map((f) => f.idx);
}

/** そのチームの選手の番号（戦えなくなった選手も含む） */
function membersOf(team: TeamNo): number[] {
  return fighters.filter((f) => f.team === team).map((f) => f.idx);
}

/**
 * いま操作している人の選手（番の人。CPU の番の間は、いちばん最近に番が回ってきた人。
 * まだだれにも番が回っていなければ 1P。人がいなければ -1）。
 * 投入機の向き・攻撃の相手の選択・スキルのボタンの表示は、この人のものになる
 */
function controller(): number {
  const h = turnHolder();
  if (isHuman(h)) return h;
  if (lastHuman >= 0) return lastHuman;
  return fighters ? fighters.findIndex((f) => isHuman(f.idx)) : -1;
}

/** いま操作している人が選んでいる攻撃の相手（-1 なら選んでいない） */
function selectedTarget(): number {
  const c = controller();
  return c >= 0 ? chosenTarget[c] : -1;
}

/** 倒れた選手を、攻撃の相手に選んでいた人の選択から外す */
function forgetTarget(i: number): void {
  for (let k = 0; k < chosenTarget.length; k++) if (chosenTarget[k] === i) chosenTarget[k] = -1;
}

/** そのチームの、人の選手の番号 */
function humansOf(team: TeamNo): number[] {
  return membersOf(team).filter(isHuman);
}

/**
 * 攻撃の相手を決める。人は枠で選んだ相手（倒れていればもう 1 人）、CPU は手番の始めにくじで決めた相手。
 * その相手が倒れていたら、まだ戦える敵から選び直す（いなければ -1）
 */
function pickTarget(att: number): number {
  const foes = aliveOf(otherTeam(teamOf(att)));
  if (foes.length === 0) return -1;
  if (isHuman(att) && foes.includes(chosenTarget[att])) return chosenTarget[att];
  if (!foes.includes(turnTarget)) turnTarget = foes[Math.floor(Math.random() * foes.length)];
  return turnTarget;
}

// ピンチ：HP が赤（最大 HP の PINCH_RATIO 以下）のあいだは、最後の力を振り絞って攻撃力が上がる
// （HP の差がついても、負けている側に逆転の目を残す。上げすぎると一発で逆転してしまうので 1.25 倍にとどめる）
const PINCH_RATIO = 0.25; // HP バーが赤になる割合と同じ
const PINCH_ATK = 1.25;

/** ピンチ（HP が赤）か */
function inPinch(side: number): boolean {
  const f = fighters[side];
  return f.hp > 0 && f.hp <= f.char.maxHp * PINCH_RATIO;
}

/** いまの手番で効いている攻撃力の倍率 */
function atkMul(side: number, at = half): number {
  let m = 1;
  for (const x of mods) if (x.side === side && x.from <= at && at <= x.to) m *= x.mul;
  if (inPinch(side)) m *= PINCH_ATK;
  return m;
}

/** 受け皿にコインが落ちたときのダメージと、回避されたか */
function rollDamage(att: number, target: number, comboNow: number): { dmg: number; miss: boolean } {
  const A = fighters[att];
  const D = fighters[target];
  const atk = A.char.atk * atkMul(att);
  const miss = Math.random() < D.char.eva;
  const guard = 1 - D.guard;
  const dmg = Math.max(1, Math.round((BASE_DAMAGE * atk * dropMultiplier(drops) * comboMultiplier(comboNow) * guard) / D.char.def));
  return { dmg, miss };
}

function addSp(side: number, n: number): void {
  const f = fighters[side];
  f.sp = Math.min(SP_MAX, f.sp + n);
}

function heal(side: number, n: number): void {
  const f = fighters[side];
  const before = f.hp;
  f.hp = Math.min(f.char.maxHp, f.hp + n);
  screen.setHp(side, f.hp);
  screen.popText(side, `HP +${f.hp - before}`, "#80ff90");
  playHeal();
}

/** ダメージを与える（HP が 0 になったら、KO の演出をしてから勝負がつく） */
function applyDamage(side: number, n: number): void {
  if (phase === "over" || !alive(side)) return;
  const f = fighters[side];
  if (owner >= 0 && f.team !== teamOf(owner)) {
    const before = Math.floor(turnDamage / SPILL_DAMAGE);
    turnDamage += Math.min(n, f.hp);
    stats.dmg[owner] += Math.min(n, f.hp);
    // このターンのダメージの合計が SPILL_DAMAGE の区切りを越えるごとに、殴られたキャラからコインが飛び散る（ボムメダルの分も数える）
    const spill = Math.floor(turnDamage / SPILL_DAMAGE) - before;
    if (spill > 0) spillFrom(side, spill);
  }
  const wasPinch = inPinch(side);
  f.hp = Math.max(0, f.hp - n);
  screen.setHp(side, f.hp);
  // ピンチになった瞬間に知らせる
  if (!wasPinch && inPinch(side)) {
    screen.popText(side, `ピンチ！ ⚔×${PINCH_ATK}`, "#ff8060");
    screen.flash(side);
  }
  if (f.hp <= 0) {
    // JP 抽選のように、カメラをスクリーンへ寄せ、キャラの動きをスローモーションで見せる
    f.down = true;
    playKo();
    if (aliveOf(f.team).length > 0) {
      // ダブルスで、まだ仲間が残っている：KO の演出だけをして、試合は続ける
      screen.ko(side, false);
      koHold = KO_CAM_TIME_SUB;
      showToast(`${f.char.name}が K.O.！`);
      forgetTarget(side);
      return;
    }
    screen.ko(side, true);
    koHold = KO_CAM_TIME;
    const names = membersOf(f.team).map((i) => fighters[i].char.name).join("・");
    endGame(otherTeam(f.team), `決まり手：K.O.（${names}${DOUBLES ? "が全員ダウン" : "の HP が 0"}）`, KO_CAM_TIME + KO_AFTERGLOW);
  }
}

/** ダブルスで手持ちが尽きた選手を、戦えなくする（チームの全員が戦えなくなったら負け） */
function knockOutByEmpty(i: number): boolean {
  const f = fighters[i];
  f.down = true;
  screen.ko(i, false);
  playKo();
  showToast(`${f.char.name}は手持ちが尽きて、ダウン`);
  forgetTarget(i);
  if (aliveOf(f.team).length > 0) return false;
  const names = membersOf(f.team).map((k) => fighters[k].char.name).join("・");
  endGame(otherTeam(f.team), `決まり手：手持ち 0 枚（${names}が全員ダウン）`);
  return true;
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

/** スクリーンに映ったキャラの位置（画面上）。スマホで帯を出しているときは、帯に映ったキャラの位置 */
function charScreenPos(side: number): ScreenPoint {
  const { u, v } = screen.charUV(side);
  if (screenDark) {
    const k = (v * 512 - screen.viewTop) / (BAND_SRC_BOTTOM - screen.viewTop);
    return { x: bandRect.left + u * bandRect.width, y: bandRect.top + k * bandRect.height };
  }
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
function spillFrom(side: number, n: number): void {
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

/** 光を飛ばし、届いたら onArrive を呼ぶ（自動対戦では光を飛ばさず、すぐに呼ぶ） */
function spawnTrail(from: ScreenPoint, to: () => ScreenPoint, color: string, duration: number, size: number, onArrive: () => void): void {
  if (SIM) onArrive();
  else gainTrails.spawn(from, to, color, duration, size, onArrive);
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
    popPanel(att, "gain");
    const hit = () => {
      pendingHits--;
      // 相手とダメージは、攻撃の動きを始めるときに決める（それまでに相手が倒れていたら、もう 1 人を狙う）
      screen.attack(att, c, () => {
        const target = pickTarget(att);
        if (target < 0) return null;
        const { dmg, miss } = rollDamage(att, target, c);
        return {
          target,
          text: String(dmg),
          miss,
          lethal: !miss && dmg >= fighters[target].hp,
          onImpact: () => {
            if (miss) playDodge();
            else {
              playHit(c);
              applyDamage(target, dmg);
            }
          },
        };
      });
    };
    pendingHits++;
    if (gainTrails.count >= MAX_TRAILS) hit();
    else spawnTrail(toScreen(p.x, p.y, p.z), () => charScreenPos(att), teamOf(att) === 0 ? "#ffd040" : "#40c8ff", 0.6, 6, hit);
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
      // 敵への効果は、狙っている相手 1 人だけに効く
      const foe = pickTarget(side);
      pendingHits++;
      spawnTrail(toScreen(p.x, p.y, p.z), () => charScreenPos(side), "#ff6020", 0.6, 10, () => {
        pendingHits--;
        screen.attack(side, 0, () => {
          // 光が届くまでに相手が倒れていたら、もう 1 人を狙う
          const target = alive(foe) ? foe : pickTarget(side);
          if (target < 0) return null;
          return {
            target,
            text: `BOMB ${n}`,
            miss: false,
            lethal: n >= fighters[target].hp,
            onImpact: () => {
              playHit(6);
              applyDamage(target, n);
            },
          };
        });
      });
      showBonusToast(side, kind.name, DOUBLES && foe >= 0 ? `${fighters[foe].char.name}に ${n} ダメージ` : `相手に ${n} ダメージ`);
      break;
    }
    case "bag":
      f.hand += n;
      screen.popText(side, `🪙+${n}`, "#ffe060");
      popPanel(side, "gain");
      showBonusToast(side, kind.name, `コイン ＋${n}`);
      break;
    case "shower":
      payoutLeft += n;
      screen.popText(side, `台🪙+${n}`, "#80d0ff");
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
    case "spdDown": {
      const foe = pickTarget(side);
      if (foe < 0) break;
      addAtb(foe, -n / 100);
      screen.popText(foe, "素早さ↓", "#90a0ff");
      showBonusToast(side, kind.name, DOUBLES ? `${fighters[foe].char.name}の素早さ↓` : "相手の素早さ↓");
      break;
    }
  }
}

// ---------------------------------------------------------------
// スキル（1 キャラに 1 つ。自分のターンの投入中に、SP を使って発動する。1 ターンに 1 回まで）
// ---------------------------------------------------------------
const SKILL_RUSH_TIME = 10; // タヌキのスキルで、プッシャーが速く動く秒数
const SKILL_SLIP_TIME = 6; // ペンギンのスキルで、台の上が滑りやすい秒数（10 秒では、はまったときに強すぎた）
// 滑りやすいときの床とプッシャーの摩擦（ふだんは 0.3〜0.5）。
// ふだんはコインの摩擦 0.55 との平均（床 0.43・プッシャー 0.53）がかかるが、滑りやすいときはこの値がそのままかかる。
// 0.03 や 0.15 では滑りすぎて、ペンギンが強くなりすぎたので 0.2 にした（床はふだんの約半分）
const SLIP_FRICTION = 0.2;

/** 台の上の滑りやすさを切り替える（床とプッシャーの摩擦を下げ、床を氷のような青に光らせる） */
function setSlippery(on: boolean): void {
  slipColliders.forEach((c, i) => {
    c.setFriction(on ? SLIP_FRICTION : slipFrictions[i]);
    // コインの摩擦と平均せずに、低い方（床の値）を使わせる
    c.setFrictionCombineRule(on ? RAPIER.CoefficientCombineRule.Min : RAPIER.CoefficientCombineRule.Average);
  });
  tableMat.emissive.setHex(on ? 0x2060a0 : 0x000000);
  tableMat.roughness = on ? 0.05 : 0.35;
}

function canUseSkill(side: number): boolean {
  if (phase !== "turn" || owner !== side || paused || skillUsed) return false;
  return fighters[side].sp >= fighters[side].char.skill.cost;
}

function useSkill(side: number): void {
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
    case "maxDrops10":
      maxDrops = Math.max(maxDrops, 10);
      break;
    case "speedMedals":
      // メダルの効果は、ふだんのメダルと同じく、受け皿に落ちたときの番のキャラに出る
      skillMedalQueue.push("spdUp", "spdDown");
      break;
    case "rushBombMedals":
      skillMedalQueue.push("rush", "bomb");
      break;
    case "slipperyTable":
      slipLeft = SKILL_SLIP_TIME;
      setSlippery(true);
      screen.popText(side, "つるつる！", "#a0e0ff");
      break;
    case "slowFoe": {
      // 狙っている相手 1 人だけに効く
      const foe = pickTarget(side);
      if (foe < 0) break;
      addAtb(foe, -SLOW_FOE);
      screen.popText(foe, "⚡↓", "#90a0ff");
      break;
    }
    case "hasteSelf":
      addAtb(side, HASTE_SELF);
      screen.popText(side, "⚡↑", "#60f0a0");
      break;
    case "pusherRush":
      rushLeft = Math.max(rushLeft, SKILL_RUSH_TIME);
      break;
    case "upperRain6":
      rushDrop += 6;
      screen.popText(side, "🪙+6", "#ffd75a");
      break;
  }
}

// ---------------------------------------------------------------
// ターンの進め方
// ---------------------------------------------------------------
/** コインを 1 枚投入する（そのキャラのターンで、上限に達していないときだけ） */
function requestDrop(side: number): void {
  if (phase !== "turn" || owner !== side || paused) return;
  const l = launchers[teamOf(side)];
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
  // 投入しなかった枠（基準の 6 枚に足りない分）が、相手の次のターンのガードになる
  const side = owner;
  const guard = guardFor(drops);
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

/** 投入した枚数から決まるガードの割合（基準の 6 枚に足りない枠 1 つにつき 10%。キャラの上限には関係しない） */
function guardFor(n: number): number {
  return Math.max(0, GUARD_BASE_DROPS - n) * GUARD_PER_SLOT;
}

/** 投了するチーム（いま操作している人のチーム。人がいなければ -1） */
function resignTeam(): TeamNo | -1 {
  const c = controller();
  return c >= 0 ? teamOf(c) : -1;
}

/**
 * 投了できるか：いま操作している人のチームの人が、全員「ダウン」か「手持ちが 0 枚」のときだけ
 * （何もできずに待つしかないため）。手持ちが 0 枚の人がいるときは、その人の番のときだけ。
 * 同じチームに人が 2 人いるときは、もう 1 人がまだ戦えるなら投了できない（1 人の判断でチームの負けにしない）。
 * 押し間違えないよう、投了できないときはボタン自体を出さない
 */
function canResign(): boolean {
  if (DEMO) return false; // デモでは投了しない（CPU が最後まで戦う）
  if (paused || (phase !== "turn" && phase !== "settle")) return false;
  const team = resignTeam();
  if (team === -1) return false;
  const hs = humansOf(team);
  // ダブルスで人が全員先に倒れたときは、バディの戦いを見守るか、投了して終えるかを選べる
  if (hs.every((i) => fighters[i].down)) return true;
  const empty = (i: number) => fighters[i].down || fighters[i].hand - (owner === i ? launchers[teamOf(i)].pending : 0) <= 0;
  return hs.includes(owner) && hs.every(empty);
}

function resign(): void {
  if (!canResign()) return;
  // ダブルスでも、投了するとチームの負けになる
  const team = resignTeam() as TeamNo;
  const hs = humansOf(team);
  const names = hs.map((i) => fighters[i].char.name).join("・");
  const why = hs.every((i) => fighters[i].down) ? "がダウンし" : "の手持ちが 0 枚で";
  endGame(otherTeam(team), `決まり手：投了（${names}${why}、投了）`, 1);
}

/** ターン終了ボタン（人の番で、1 枚以上投入した後だけ押せる） */
function canEndTurn(): boolean {
  return !DEMO && phase === "turn" && isHuman(owner) && drops >= 1 && !paused;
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
function stepOrder(t: number): number {
  const live = fighters.filter((f) => alive(f.idx));
  const need = Math.max(0, Math.min(...live.map((f) => (1 - f.atb) / f.char.spd)));
  if (need > t) {
    for (const f of live) f.atb += t * f.char.spd;
    clock += t;
    return -1;
  }
  return advanceOrder();
}

/** ゲージを、だれかが右端に届くところまで一気に進めて、次の手番のキャラを決める（倒れた選手は除く） */
function advanceOrder(): number {
  const live = fighters.filter((f) => alive(f.idx));
  // 先に 1 に届くまでの時間だけ、全員のゲージを進める
  const t = Math.max(0, Math.min(...live.map((f) => (1 - f.atb) / f.char.spd)));
  for (const f of live) f.atb += t * f.char.spd;
  clock += t;
  const ready = live.filter((f) => f.atb >= 1 - 1e-6);
  // 同時に届いたら、ゲージの多い方。それも同じなら、前の番ではなかった方。それも同じなら番号の小さい方（最初は 1P）
  ready.sort((a, b) => {
    if (Math.abs(a.atb - b.atb) > 1e-6) return b.atb - a.atb;
    const pa = a.idx === prevOwner ? 1 : 0;
    const pb = b.idx === prevOwner ? 1 : 0;
    return pa - pb || a.idx - b.idx;
  });
  return ready[0].idx;
}

/**
 * ゲージを動かす（メダルやスキル）。
 * 進める分は、番を終えて左端から始めるときにまとめて一気に進める（番の途中で右端を越えてもむだにならない）。
 * 戻す分は、すぐに戻す（左端より下には、下限まで貯めておく）
 */
function addAtb(side: number, n: number): void {
  const f = fighters[side];
  if (n > 0) f.boost += n;
  else f.atb = Math.max(ATB_MIN, f.atb + n);
}

/** 画面下の順番の線（キャラの顔のアイコンが、左から右へ進む） */
const orderEl = document.createElement("div");
orderEl.id = "bOrder";
orderEl.className = "gameUi";
document.body.appendChild(orderEl);
const orderShown = [0, 0, 0, 0]; // アイコンの表示上の位置（0〜1。ゲージを追いかける）

// ---------------------------------------------------------------
// スマホの縦向き：奥のスクリーンは小さく映るので、同じ映像を、上の枠から台の奥の壁にかけて、帯として大きく写す。
// 帯は奥のスクリーンの上に重ねる（重なった奥のスクリーンは、映像を消して暗くしておく）。
// 帯の下に左右の投入機が見えるよう、台の映像（カメラの写す範囲）を少し下へずらす。台の操作は変わらない
// ---------------------------------------------------------------
const BAND_MIN_H = 64; // これより低い帯しか置けない画面では、帯を出さない
const BAND_GAP = 4; // 帯と、上の枠・台とのすき間
const BAND_BORDER = 3; // 帯の縁取りの太さ（style.css の #bScreenBand と合わせる）
const BAND_SRC_BOTTOM = 500; // スクリーンの絵のうち、帯に写す部分の下端（足もとの少し下まで）
const bandEl = document.createElement("canvas");
bandEl.id = "bScreenBand";
bandEl.className = "gameUi";
document.body.appendChild(bandEl);
const bandCtx = bandEl.getContext("2d")!;
let bandOn = false; // 帯を出せる画面の形か（スマホの縦向きで、置く場所が足りるとき）
let viewShift = 0; // 台の映像を下へずらす量（px）
const bandRect = { left: 0, top: 0, width: 0, height: 0 }; // 帯の映像の部分の、画面上の位置と大きさ（縁取りの内側）
let screenDark = false; // 奥のスクリーンの映像を消しているか（帯を重ねている間）
const bandProbe = new THREE.Vector3();

/** ずらしていないカメラで、台の上の点が画面のどの高さ（px）に映るか */
function projectY(x: number, y: number, z: number): number {
  bandProbe.set(x, y, z).project(camera);
  return ((1 - bandProbe.y) / 2) * window.innerHeight;
}

/** 帯の位置と大きさ、台をずらす量を決める（画面の大きさが変わったときと、試合を始めるとき） */
function layoutBand(): void {
  bandOn = false;
  viewShift = 0;
  if (!screen || SIM || !usesTouchPad() || window.innerHeight <= window.innerWidth) return;
  // ずらす前の台の映り方を測る（寄ったカメラやずらした分は外して測る）
  camera.clearViewOffset();
  camera.position.copy(CAM_POS);
  camera.lookAt(CAM_TARGET);
  camera.updateMatrixWorld();
  // 帯の下端は、左右の投入機（腕の上端と、コインを入れる箱の上端）より上に収める
  const launcherTop = Math.min(
    projectY(TABLE_HALF_W + 0.75, CHUTE_TOP_Y + 1.3, LAUNCHER_PIVOT_Z),
    projectY(TABLE_HALF_W - 0.55, CHUTE_TOP_Y + 1.1, LAUNCHER_PIVOT_Z),
  );
  const boardBottom = projectY(0, -0.6, FRONT_Z); // 台の手前の縁の下
  const top = topEl.getBoundingClientRect().bottom + BAND_GAP;
  const orderTop = orderEl.getBoundingClientRect().top;
  const limit = (orderTop > 0 ? orderTop : window.innerHeight) - BAND_GAP; // 台の下端を、順番の線より上に収める
  // 投入機より上と台の下の空きを合わせた分だけ、帯を高くできる（横幅いっぱいに写せる高さが上限）
  const w = window.innerWidth - 16 - BAND_BORDER * 2;
  const srcH = BAND_SRC_BOTTOM - screen.viewTop;
  const h = Math.floor(Math.min((w * srcH) / 1024, launcherTop - top + (limit - boardBottom) - BAND_GAP - BAND_BORDER * 2));
  if (h < BAND_MIN_H) return;
  bandOn = true;
  viewShift = Math.max(0, top + h + BAND_BORDER * 2 + BAND_GAP - launcherTop);
  const bw = Math.round((h * 1024) / srcH);
  bandRect.left = (window.innerWidth - bw) / 2;
  bandRect.top = top + BAND_BORDER;
  bandRect.width = bw;
  bandRect.height = h;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  bandEl.width = Math.round(bw * dpr);
  bandEl.height = Math.round(h * dpr);
  bandEl.style.top = `${top}px`;
  bandEl.style.width = `${bw}px`;
  bandEl.style.height = `${h}px`;
}
window.addEventListener("resize", () => layoutBand());

/** 帯にスクリーンの映像を写す（毎フレーム）。スクリーンへ寄っている間と、試合の外では隠す */
function updateBand(): void {
  const show = bandOn && !!screen && koBlend < 0.05 && phase !== "select" && phase !== "bracket" && phase !== "over";
  bandEl.classList.toggle("on", show);
  // 帯を重ねている間は、奥のスクリーンを壁と同じ見た目にして（縁も隠す）、壁になじませる
  // （帯の下からはみ出た部分に、同じ映像が二重に見えたり、黒い面が目立ったりしないように）。
  // KO でスクリーンへ寄るときは、帯を隠して奥のスクリーンを大きく映す
  if (screen && show !== screenDark) {
    screenDark = show;
    screenMesh.material = show ? frameMat : screenMat;
    for (const m of screenBezels) m.visible = !show;
  }
  if (!show) return;
  const top = screen.viewTop;
  bandCtx.imageSmoothingEnabled = true;
  bandCtx.drawImage(screen.canvas, 0, top, 1024, BAND_SRC_BOTTOM - top, 0, 0, bandEl.width, bandEl.height);
}

function buildOrderBar(): void {
  // 線の上に味方、下に敵のアイコンを置く。ダブルスでも 1 段ずつにし、同じ側の 2 人は同じ段に並べる
  // （素早さが違うので、たいていは少しずれて見分けられる。重なったときは 1P・番のキャラが手前）
  const icons = fighters.map((f) => `<div class="icon p${f.team} slot${f.idx >> 1} f${f.idx}"></div>`).join("");
  orderEl.innerHTML = `<div class="track"><div class="line"></div><div class="goal">TURN</div>${icons}</div>`;
  orderEl.classList.toggle("doubles", DOUBLES);
  for (const f of fighters) {
    const face = makeFace(f.char, f.team === 1);
    orderEl.querySelector(`.icon.f${f.idx}`)!.appendChild(face);
    orderShown[f.idx] = 0;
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

/** いま番のキャラ（「○○のターン」の表示の間も含む。だれの番でもなければ -1） */
function turnHolder(): number {
  if (phase === "banner") return nextOwner;
  if (phase === "turn" || phase === "settle") return owner;
  return -1;
}

/** アイコンの位置を更新する（毎フレーム） */
function updateOrderBar(dt: number): void {
  if (!fighters) return;
  // 番のキャラの側の色で、右端の「TURN」の札も光らせる
  const holder = turnHolder();
  orderEl.classList.toggle("turnP0", holder >= 0 && teamOf(holder) === 0);
  orderEl.classList.toggle("turnP1", holder >= 0 && teamOf(holder) === 1);
  for (const f of fighters) {
    const side = f.idx;
    const target = Math.max(0, Math.min(1, f.atb));
    // 番を終えて左端へ戻るときは、動かさずにすぐ左端へ置く。進むときはゲージにぴったりついていく
    if (target < orderShown[side]) orderShown[side] = target;
    else orderShown[side] += (target - orderShown[side]) * Math.min(1, dt * 25);
    const el = orderEl.querySelector<HTMLElement>(`.icon.f${side}`);
    if (el) {
      el.style.left = `${orderShown[side] * 100}%`;
      // 番のキャラのアイコンは、大きくして光らせる（「○○のターン」の表示が出たときから、番の終わりまで）
      el.classList.toggle("now", turnHolder() === side);
      // 倒れた選手は、もう番が回ってこないので暗くする
      el.classList.toggle("down", !alive(side));
    }
  }
}

/** その選手が、この番でゴールドラッシュをもらえるか（まだもらっていないゴールドラッシュターンを過ぎていれば） */
function goldDue(side: number): boolean {
  const reached = GOLD_TURNS.filter((t) => turnNumber() >= t).length;
  return fighters[side].gold < reached;
}

/** 次の手番の表示を出す */
function showTurnBanner(): void {
  phase = "banner";
  phaseTime = 0;
  const side = nextOwner;
  const gold = goldDue(side);
  const again = prevOwner === side ? "（連続！）" : "";
  const who = `${turnName(side)}のターン` + again + (gold ? "　★ゴールドラッシュ★" : "");
  screen.turn = turnNumber();
  // だれの番かは画面の帯（showBanner）で出すので、スクリーンには文字を出さない
  showBanner(`TURN ${turnNumber()}`, who, teamOf(side));
  playTurn();
  // 人が 2 人以上のときは、操作する人が変わる番で止めて、端末を渡してもらう（同じ人が続く番と、CPU の番では止めない）
  if (isHuman(side) && HUMANS > 1 && side !== handoffFrom) showHandoff(side);
}

/** 帯に出す、番の選手の呼び方 */
function turnName(side: number): string {
  const name = fighters[side].char.name;
  // 人が 1 人だけのトーナメント：これまでどおり「あなた」「CPU」、ダブルスは「バディ（○○）」「敵の○○」
  if (HUMANS === 1) {
    if (side === 0) return "あなた";
    if (!DOUBLES) return "CPU ";
    return teamOf(side) === 0 ? `バディ（${name}）` : `敵の${name}`;
  }
  // 人が 2 人以上：「1P（○○）」「CPU（○○）」
  const label = matchPlayers[side] > 0 ? `${matchPlayers[side]}P` : "CPU";
  return `${label}（${name}）`;
}

// 交代の確認（人が 2 人以上のとき）。「2P の番です」と出し、押されてから持ち時間を数え始める
const handoffEl = document.createElement("div");
handoffEl.id = "handoff";
document.body.appendChild(handoffEl);

function showHandoff(side: number): void {
  waitingHandoff = true;
  // 帯（「TURN n／○○のターン」）と重ならないよう、帯は消して、ターン数もこちらに出す
  hideBanner();
  const hint = usesTouchPad() ? "タップして開始" : "クリック（またはスペースキー）で開始";
  handoffEl.innerHTML =
    `<div class="box"><div class="turn">TURN ${turnNumber()}</div><div class="who">${matchPlayers[side]}P の番です</div>` +
    `<div class="name">${fighters[side].char.name}</div>` +
    `<div class="hint">${hint}</div></div>`;
  handoffEl.className = `on side${teamOf(side)}`;
}

function hideHandoff(): void {
  waitingHandoff = false;
  handoffEl.className = "";
}

// 押されたら開始する（押した指で、そのままコインを投入しないよう、pointerdown を止める）
handoffEl.addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  unlockAudio();
  if (!paused) hideHandoff();
});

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
  // 攻撃の相手：1P が枠で選んでいなければ、くじで決める（敵の CPU とバディは、いつもくじ）
  turnTarget = -1;
  pickTarget(owner);
  // 相手のチームが前のターンにサイドへ落とした分が、スクリーンからこちらの台へ降ってくる
  // （ダブルスでは、相手の 2 人が落とした分を合わせて、こちらのどちらかの番にまとめて降る）
  const opps = membersOf(otherTeam(teamOf(owner))).map((i) => fighters[i]).filter((f) => f.sideLost > 0);
  if (opps.length > 0) {
    const n = opps.reduce((s, f) => s + f.sideLost, 0);
    for (const f of opps) f.sideLost = 0;
    payoutLeft += n;
    screen.popText(owner, `🪙+${n}`, "#ffe060");
    showToast(`${opps.map((f) => f.char.name).join("・")}のサイド落ち ${n} 枚が、スクリーンから降ってくる`);
  }
  turnWon = 0;
  turnDamage = 0;
  turnMaxCombo = 0;
  rushDone = false;
  spillCount = 0;
  // ゴールドラッシュ：ゴールドラッシュターンになってから最初の自分の番に、スクリーンからコインが降ってくる（1 キャラ 1 回）
  if (goldDue(owner)) {
    // 2 つのゴールドラッシュターンを続けて過ぎていても、1 回分だけにする
    fighters[owner].gold = GOLD_TURNS.filter((t) => turnNumber() >= t).length;
    payoutLeft += GOLD_TURN_COINS;
    screen.showCutIn(owner, "ゴールドラッシュ！", `🪙×${GOLD_TURN_COINS}`);
    playJackpot();
  }
  // 人の番なら、その人が操作する（自動対戦とデモでは、人の番も CPU が動かす）
  if (isHuman(owner)) {
    lastHuman = owner;
    handoffFrom = owner;
  } else cpuBegin();
}

/** 手番を終える（コインが落ちきったとき） */
function endTurn(): void {
  if (owner === -1) return;
  // 手持ちが尽きたら負け（相手のターンには増えないため）。ダブルスでは、その選手だけが戦えなくなる
  if (fighters[owner].hand <= 0) {
    if (DOUBLES) {
      if (knockOutByEmpty(owner)) return;
    } else {
      endGame(otherTeam(teamOf(owner)), `決まり手：手持ち 0 枚（${fighters[owner].char.name}のコインが尽きた）`);
      return;
    }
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

/** 次の手番へ（15 ターンを終えたら HP で判定する） */
function nextHalf(): void {
  hideTurnResult();
  // 番を終えたキャラのゲージは、左端（0）から始める
  if (owner !== -1) fighters[owner].atb = 0;
  prevOwner = owner;
  half++;
  for (let i = mods.length - 1; i >= 0; i--) if (mods[i].to < half) mods.splice(i, 1);
  // 15 ターンを終えたかどうかは、次の番が決まったときに調べる（updatePhase の order）
  startOrder();
}

/** 15 ターンを終えたとき：HP の多い方の勝ち（ダブルスでは 2 人の合計）。同じなら引き分け */
function judgeByHp(): void {
  const hpOf = (team: TeamNo) => membersOf(team).reduce((s, i) => s + (fighters[i].down ? 0 : fighters[i].hp), 0);
  const a = hpOf(0);
  const b = hpOf(1);
  const reason = `決まり手：判定（${MAX_TURNS} ターン終了。HP ${DOUBLES ? "の合計 " : ""}${a} 対 ${b}）`;
  if (a === b) endGame(2, reason);
  else endGame(a > b ? 0 : 1, reason);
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
        // 次の番が 16 ターン目に入っていたら、15 ターンを終えたので HP で判定する
        if (turnNumber() > MAX_TURNS) {
          judgeByHp();
          break;
        }
        nextOwner = next;
        playReelStop();
        showTurnBanner();
      }
      break;
    }
    case "banner":
      // 交代の確認を出しているときは、押されるまで待つ
      if (phaseTime > 1.6 && !waitingHandoff) startTurn();
      break;
    case "result":
      if (phaseTime > TURN_RESULT_TIME) nextHalf();
      break;
    case "turn": {
      // ダブルスで 1 人目が倒れた演出（カメラがスクリーンへ寄っている間）は、持ち時間を減らさない
      if (koHold <= 0) turnLeft -= dt;
      const side = owner;
      const l = launchers[teamOf(side)];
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
      const l = launchers[teamOf(owner)];
      if (l.busy || payoutLeft > 0 || spillQueue.length > 0 || rushDrop > 0 || !turnCoinsLanded()) quietTime = 0;
      else quietTime += dt;
      // 手持ちが 0 枚のときは負けが決まってしまうので、押し出しでコインが落ちて持ち直すのを長めに待つ
      const empty = fighters[owner].hand <= 0;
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

/** CPU（敵とバディ）が今回投入する枚数（手持ちが少ないときは控えめにする） */
function cpuTargetDrops(): number {
  const me = fighters[owner];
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
  const me = owner;
  if (!canUseSkill(me)) return false;
  const e = fighters[me].char.skill.effect;
  if (e === "maxDrops10" && fighters[me].hand < 16) return false;
  if (Math.random() < 0.75) {
    useSkill(me);
    return true;
  }
  return false;
}

function updateCpu(dt: number): void {
  // 人の番でなければ、CPU が動かす（自動対戦とデモでは、人の番も CPU が動かす）
  if (phase !== "turn" || owner < 0 || isHuman(owner)) return;
  // ダブルスで 1 人目が倒れた演出の間は、手を止めて待つ
  if (koHold > 0) return;
  cpuTimer -= dt;
  if (cpuTimer > 0) return;
  const me = owner;
  if (!cpuSkillDone) {
    cpuSkillDone = true;
    cpuTimer = cpuUseSkill() ? 1.6 : 0.3;
    cpuTarget = cpuTargetDrops();
    return;
  }
  const l = launchers[teamOf(me)];
  if (drops < cpuTarget && fighters[me].hand - l.pending > 0) {
    requestDrop(me);
    // 次の 1 枚へ向けて、投入機の向きを変える
    l.setAim(THREE.MathUtils.degToRad(18 + Math.random() * 50));
    cpuTimer = 0.55 + Math.random() * 0.45;
  } else if (!l.busy) {
    finishInput(fighters[me].hand - l.pending <= 0 ? "empty" : "end");
  }
}

// ---------------------------------------------------------------
// 操作（人。1 台の端末を交代で使うので、どの人も同じ操作で、番の人の投入機を動かす）
//   マウス・タッチ：台の上を指すと投入機がその方向を向き、押すと 1 枚投入
//   キーボード：↑← / ↓→ で向きを変え、スペース・エンターで投入。E でターン終了、S でスキル
// ---------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -PUSHER_TOP);
const pointer = new THREE.Vector2();
const hitPoint = new THREE.Vector3();

/**
 * いま操作している人が向きを変えられる投入機（その人のチームの投入機。なければ null）。
 * 同じチームの CPU（バディ）が使っている最中は、向きを変えられない
 */
function aimLauncher(): Launcher | null {
  if (!launchers) return null;
  const c = controller();
  if (c < 0) return null;
  const team = teamOf(c);
  if (owner >= 0 && owner !== c && teamOf(owner) === team && (phase === "turn" || phase === "settle")) return null;
  return launchers[team];
}

/** 人の番なら、その人の投入機からコインを 1 枚投入する */
function humanDrop(): void {
  if (isHuman(owner)) requestDrop(owner);
}

/** 人の番なら、その人のスキルを使う */
function humanSkill(): void {
  if (isHuman(owner)) useSkill(owner);
}

function aimByPointer(ev: PointerEvent): void {
  const l = aimLauncher();
  if (!l || koBlend > 0.05) return;
  pointer.set((ev.clientX / window.innerWidth) * 2 - 1, -(ev.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  if (!raycaster.ray.intersectPlane(aimPlane, hitPoint)) return;
  // 右の投入機は、左の投入機を左右に裏返した向きで数える（setAim を参照）
  const dx = (hitPoint.x - l.pivot.x) * (l.side === 0 ? 1 : -1);
  const dz = hitPoint.z - l.pivot.z;
  l.setAim(Math.atan2(-dz, Math.max(dx, 0.01)));
}

function inputEnabled(): boolean {
  if (DEMO) return false; // デモでは、マウス・タッチの操作を受け付けない
  return phase !== "select" && phase !== "bracket" && phase !== "over" && !paused;
}

// スマホ・タブレットでは、台のタップ・なぞりでは操作せず、画面の「↑」「↓」「投入」ボタンで操作する（touchPad.ts）
renderer.domElement.addEventListener("pointerdown", (ev) => {
  unlockAudio();
  if (!inputEnabled() || !acceptsBoardPointer(ev)) return;
  aimByPointer(ev);
  humanDrop();
});
window.addEventListener("pointermove", (ev) => {
  if (inputEnabled() && acceptsBoardPointer(ev)) aimByPointer(ev);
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
  // デモでは、一時停止と音のキーだけを受け付ける（矢印キーなどでページが動かないようにだけしておく）
  if (paused || DEMO) {
    if (HANDLED_KEYS.has(ev.code)) ev.preventDefault();
    unlockAudio();
    return;
  }
  unlockAudio();
  // 交代の確認：スペース・エンターで開始する（そのキーでは、コインを投入しない）
  if (waitingHandoff && (ev.code === "Space" || ev.code === "Enter" || ev.code === "NumpadEnter")) {
    ev.preventDefault();
    if (!ev.repeat) hideHandoff();
    return;
  }
  // デバッグ：確かめるまでに時間のかかる状態を、数字キーですぐに作る（1：全員の HP を 20、2：全員の SP を最大）
  if (DEBUG && /^(Digit|Numpad)[12]$/.test(ev.code)) {
    if (!ev.repeat) debugKey(ev.code.slice(-1) === "1" ? "hp" : "sp");
    return;
  }
  if (ev.code === "KeyE") {
    if (!ev.repeat && canEndTurn()) finishInput("end");
    return;
  }
  if (ev.code === "KeyS") {
    if (!ev.repeat) humanSkill();
    return;
  }
  if (!HANDLED_KEYS.has(ev.code)) return;
  ev.preventDefault();
  if (ev.repeat) return;
  keys.add(ev.code);
  const turn = KEY_TURN[ev.code];
  const l = aimLauncher();
  if (turn && l) l.setAim(l.targetAim + turn * AIM_NUDGE);
  if (ev.code === "Space" || ev.code === "Enter" || ev.code === "NumpadEnter") humanDrop();
});
window.addEventListener("keyup", (ev) => keys.delete(ev.code));
window.addEventListener("blur", () => keys.clear());

const DEBUG_HP = 20; // デバッグの 1 キーで、全員の HP をこの値にする
/** デバッグ用の数字キーの処理。戦える選手の全員（ダブルスでは 4 人）を対象にする */
function debugKey(kind: "hp" | "sp"): void {
  // 勝負がついたあと（KO の演出の途中も含む）は変えない。キーの受け付けでも止めているが、念のためここでも確かめる
  if (phase === "over" || !fighters) return;
  for (const f of fighters) {
    if (!alive(f.idx)) continue;
    if (kind === "hp") {
      // 早く決着をつけるためなので、HP が 20 より少ないときは増やさない
      f.hp = Math.min(f.hp, DEBUG_HP);
      screen.setHp(f.idx, f.hp);
    } else {
      f.sp = SP_MAX;
    }
  }
  // 上と下の段の表示（HP・SP のバー、「SP」の光、スキルのボタン）は、updateUi が次のフレームで変化を見つけて描き直す
  showToast(kind === "hp" ? `デバッグ：全員の HP を ${DEBUG_HP} にしました` : "デバッグ：全員の SP を最大にしました");
}

// スマホ・タブレット用の「↑」「↓」「投入」ボタン（タッチ操作の端末だけに出す。PC では style.css で隠す）。
// 試合の間だけ出す（キャラ選択・トーナメント表の間は隠す。updateTouchPad を参照）
const touchPadEl = DEMO
  ? null
  : createTouchPad({
      keys,
      enabled: inputEnabled,
      nudge: (dir) => {
        const l = aimLauncher();
        if (l) l.setAim(l.targetAim + dir * AIM_NUDGE);
      },
      drop: humanDrop,
      onPress: unlockAudio,
    });
/** 操作ボタンの表示を、いまの段階に合わせる（毎フレーム） */
function updateTouchPad(): void {
  if (!touchPadEl) return;
  touchPadEl.classList.toggle("hidden", phase === "select" || phase === "bracket" || phase === "over");
  // 人の番でないときは、押せないことがわかるよう暗くする
  touchPadEl.classList.toggle("idle", !(phase === "turn" && isHuman(owner) && !paused));
  // 人が 2 人以上のときは、いま操作している人の番号を「投入」に添え、そのチームの色にする
  if (HUMANS > 1) {
    const c = controller();
    const label = c >= 0 ? `${whoLabel(c)} 投入` : "投入";
    const drop = touchPadEl.querySelector<HTMLElement>(".drop")!;
    if (drop.textContent !== label) drop.textContent = label;
    touchPadEl.classList.toggle("team1", c >= 0 && teamOf(c) === 1);
  }
}
// 画面のボタンにフォーカスを残さない（スペースキーで投入したときに、ボタンまで押されないように）
document.addEventListener("pointerdown", (ev) => {
  if ((ev.target as Element | null)?.closest?.("button")) ev.preventDefault();
});

function applyKeyTurn(dt: number): void {
  const up = keys.has("ArrowUp") || keys.has("ArrowLeft");
  const down = keys.has("ArrowDown") || keys.has("ArrowRight");
  const dir = (up ? 1 : 0) - (down ? 1 : 0);
  const l = dir !== 0 ? aimLauncher() : null;
  if (l) l.setAim(l.targetAim + dir * AIM_KEY_SPEED * dt);
}

// ---------------------------------------------------------------
// カメラ：HP が 0 になった瞬間は、JP 抽選のようにスクリーンへ寄せる
// ---------------------------------------------------------------
const KO_CAM_TIME = 4.0; // スクリーンへ寄せておく秒数（倒れたキャラと勝ったキャラの姿を見せる）
const KO_AFTERGLOW = 2.0; // カメラが戻り始めてから、勝ち負けの表示を出すまでの秒数（余韻）
const KO_CAM_TIME_SUB = 3.0; // ダブルスで 1 人目が倒れたときに、スクリーンへ寄せておく秒数（試合は続く）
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
  // スマホの縦向きでは、帯を置く分だけ台を下へずらす（スクリーンへ寄るときは、ずらすのをやめて真ん中に映す）
  const shift = viewShift * (1 - k);
  if (shift > 0.5) camera.setViewOffset(window.innerWidth, window.innerHeight, 0, -shift, window.innerWidth, window.innerHeight);
  else if (camera.view?.enabled) camera.clearViewOffset();
}

// ---------------------------------------------------------------
// 画面の表示（DOM）
// ---------------------------------------------------------------
const topEl = document.createElement("div");
topEl.id = "bTop";
topEl.className = "gameUi";
document.body.appendChild(topEl);
// 上の枠の高さが変わったら、スマホの帯の位置も直す
new ResizeObserver(() => layoutBand()).observe(topEl);
// 時計の下の「投了」ボタン（中身は毎回書き換えるので、外側の枠で押されたことを受け取る）
topEl.addEventListener("click", (ev) => {
  if (DEMO) return; // デモでは、投了や攻撃の相手の選択を受け付けない
  const el = ev.target as HTMLElement;
  if (el.closest(".resign")) {
    unlockAudio();
    resign();
    return;
  }
  // ダブルス：いま操作している人の敵の枠をクリックすると、攻撃の相手に選ぶ
  // （もう一度クリックすると、選ぶのをやめてランダムに戻す）
  const panel = el.closest<HTMLElement>(".bPanel.selectable");
  const c = controller();
  if (panel && c >= 0) {
    unlockAudio();
    const i = Number(panel.dataset.idx);
    if (!alive(i) || teamOf(i) === teamOf(c)) return;
    chosenTarget[c] = chosenTarget[c] === i ? -1 : i;
    playReelStop();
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
function showBonusToast(side: number, medal: string, text: string): void {
  // 1 行目に取ったメダル、2 行目に効果（ダブルスでは、だれが取ったかも出す）
  const who = DOUBLES ? `<small>${fighters[side].char.name}</small>` : "";
  bonusToastEl.innerHTML = `<div class="medal">${who}${medal}</div><div class="effect">${text}</div>`;
  bonusToastEl.className = "";
  void bonusToastEl.offsetWidth;
  bonusToastEl.className = `on side${teamOf(side)}`;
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
  bigHitEl.className = `on side${teamOf(owner)}`;
  // 目線がずれないよう、カメラは動かさず、画面のふちを光らせて強調する
  hitFlashEl.className = "";
  void hitFlashEl.offsetWidth;
  hitFlashEl.className = `on side${teamOf(owner)}`;
  playFanfare();
}

/** 投入を終えた理由 */
type EndReason = "full" | "end" | "time" | "empty";

/** 上限まで使わずに投入を終えたときの「ターン終了」の表示 */
const endNoticeEl = document.createElement("div");
endNoticeEl.id = "endNotice";
document.body.appendChild(endNoticeEl);
function showEndNotice(side: number, why: EndReason, guard: number): void {
  // 見出しとガードだけを出す（温存した枚数は、時計の下のコインの印で見える）
  const title = why === "time" ? "時間切れ" : why === "empty" ? "手持ちなし" : "ターン終了";
  const guardText = guard > 0 ? `<div class="guard">🛡 <b>${Math.round(guard * 100)}%</b></div>` : "";
  endNoticeEl.innerHTML = `<div class="title">${title}</div>` + guardText;
  endNoticeEl.className = "";
  void endNoticeEl.offsetWidth;
  endNoticeEl.className = `on side${teamOf(side)}`;
  playTurn();
}

/** ターンの終わりの「合計ダメージ」の表示 */
const TURN_RESULT_TIME = 1.0; // 表示しておく秒数（長いとテンポが悪くなる）
const turnResultEl = document.createElement("div");
turnResultEl.id = "turnResult";
document.body.appendChild(turnResultEl);
function showTurnResult(side: number, dmg: number, hits: number, maxCombo: number): void {
  // 数字を主役にし、文字は短い英語の記号だけにする
  const detail = [`${hits} HIT`, maxCombo >= 2 ? `${maxCombo} COMBO` : ""].filter(Boolean).join("　");
  turnResultEl.innerHTML = `<div class="total"><b>${dmg}</b> DMG</div>` + `<div class="detail">${detail}</div>`;
  turnResultEl.className = "";
  void turnResultEl.offsetWidth;
  turnResultEl.className = `on side${teamOf(side)}`;
  playFanfare();
}
function hideTurnResult(): void {
  turnResultEl.className = "";
}

/** 手持ちが増えたときに、キャラの枠の枚数を弾ませる */
function popPanel(side: number, cls: "gain"): void {
  if (SIM) return; // 自動対戦では、画面の演出を省く
  const el = topEl.querySelector<HTMLElement>(`.bPanel.f${side}`);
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
  const side = owner >= 0 ? teamOf(owner) : 0;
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

// 一時停止・音・メニューへのボタン（画面のいちばん下に並べる。いつも使うものではないので、上の段には置かない）。
// 一時停止の幕（#pauseOverlay）より手前に出し、一時停止中でも「再開」を押せるようにする
const controlsEl = document.createElement("div");
controlsEl.id = "bControls";
controlsEl.className = "gameUi";
document.body.appendChild(controlsEl);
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
// スマホ・タブレットでは、全画面の切り替えボタンも並べる
const fsBtn = createFullscreenButton();
if (fsBtn) controlsEl.appendChild(fsBtn);

/** 上の段：左右のキャラの枠（HP・手持ち・SP）と、真ん中のターン数・時計 */
function buildTop(): void {
  // 枠の色や左右の向きは、チームで決める（p0：味方、p1：敵）。f○ は選手の番号
  const panel = (side: number) => {
    const c = fighters[side].char;
    const team = teamOf(side);
    // 札：人は「1P」〜「4P」、CPU は「CPU」（人が 1 人のときの味方は「バディ」）。CPU の札は灰色にする
    const who = whoLabel(side);
    const cpu = matchPlayers[side] > 0 ? "" : " cpu";
    // ダブルスでは、いま操作している人の敵の枠を、クリックで攻撃の相手に選べる（selectable は updateUi で付け外しする）
    return (
      `<div class="bPanel p${team} f${side}" data-idx="${side}">` +
      `<div class="portrait"></div>` +
      `<div class="info">` +
      `<div class="name"><span class="who${cpu}">${who}</span>${c.name}</div>` +
      `<div class="hpbar"><div class="fill"></div></div>` +
      `<div class="row"><span class="hand" title="手持ち">🪙 <b></b></span><span class="sp">SP</span></div>` +
      // SP のバー。スキルに必要な SP の位置に目印の線を引く
      `<div class="spbar" title="SP"><div class="fill"></div><i class="mark" style="${team === 0 ? "left" : "right"}:${(c.skill.cost / SP_MAX) * 100}%"></i></div>` +
      `<div class="effects"></div>` +
      `</div></div>`
    );
  };
  // 左の列に左のチーム（1 人目、その下に 2 人目）、右の列に右のチーム（1 人目、その下に 2 人目）
  const col = (team: TeamNo) => membersOf(team).map(panel).join("");
  topEl.innerHTML =
    `<div class="bCol left">${col(0)}</div>` +
    `<div class="bCenter"><div class="turnNo"></div><div class="clockBox"></div><div class="dropsLeft"></div></div>` +
    `<div class="bCol right">${col(1)}</div>`;
  topEl.classList.toggle("doubles", DOUBLES);
  for (const f of fighters) {
    const c = f.char;
    topEl.querySelector(`.f${f.idx} .portrait`)!.appendChild(makePortrait(c.id, 2, "idle", f.team === 1, c.variant));
  }
  topEl.querySelector(".clockBox")!.appendChild(clockCanvas);
  clockState = "";
  topState = "";
}

/** 下の段のスキルのボタンを、どの選手のスキルで作ったか */
let bottomFor = -1;

/** 下の段のスキルのボタンに出す選手（いま操作している人。人がいなければ最初の選手） */
function bottomFighter(): number {
  return Math.max(0, controller());
}

/** 下の段：ターンの情報・スキルのボタン・ターン終了ボタン（人が交代したら、その人のスキルで作り直す） */
function buildBottom(): void {
  bottomFor = bottomFighter();
  const s = fighters[bottomFor].char.skill;
  // 人が 2 人以上のときは、だれのスキルかを札で示す
  const who = HUMANS > 1 && isHuman(bottomFor) ? `<span class="who">${whoLabel(bottomFor)}</span>` : "";
  bottomEl.innerHTML =
    `<div class="turnBar">` +
    `<div class="info"><span class="mul" title="ダメージの倍率"></span><span class="guardNow" title="いま終えたときのガード"></span></div>` +
    `<button id="skillBtn" title="スキル（S キー）">` +
    `<span class="top">${who}<span class="name">${s.name}</span><span class="cost">SP ${s.cost}</span></span>` +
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
    if (!DEMO) humanSkill(); // デモでは、スキルは CPU が使う
  });
  bottomEl.classList.toggle("team1", teamOf(bottomFor) === 1);
  bottomState = "";
}

/** 効いている効果の一覧（キャラの枠に小さく出す） */
function effectChips(side: number): string {
  const chips: string[] = [];
  if (skillUsed && owner === side && (phase === "turn" || phase === "settle")) {
    chips.push(`<span class="chip up" title="${fighters[side].char.skill.name}">★</span>`);
  }
  const m = atkMul(side);
  if (m !== 1) chips.push(`<span class="chip up" title="攻撃">⚔×${m}</span>`);
  const lost = fighters[side].sideLost;
  if (lost > 0) chips.push(`<span class="chip down" title="サイドに落ちて相手のものになった枚数">サイド落ち ${lost}</span>`);
  const g = fighters[side].guard;
  if (g > 0) chips.push(`<span class="chip guard" title="ガード">🛡${Math.round(g * 100)}%</span>`);
  return chips.join("");
}

let topState = "";
let bottomState = "";
function updateUi(): void {
  drawClock();
  // 上の段
  // 投入機に入れて、まだ出ていない分は、いま番の選手の手持ちから引いて見せる
  const shownHand = (i: number) => fighters[i].hand - (owner === i ? launchers[teamOf(i)].pending : 0);
  const parts: string[] = [];
  for (const f of fighters) {
    parts.push(`${f.hp}|${shownHand(f.idx)}|${Math.floor(f.sp)}|${effectChips(f.idx)}|${alive(f.idx)}`);
  }
  // 操作できない待ち時間には、何を待っているのかを時計の下に出す（操作できるときは出さない）
  let waitText = "";
  const inTurn = phase === "turn" || phase === "settle";
  const human = isHuman(owner);
  const emptyNow = owner >= 0 && shownHand(owner) <= 0;
  if (phase === "order") waitText = "順番待ち中…";
  else if (phase === "banner" && waitingHandoff) waitText = "交代待ち…";
  else if (inTurn && owner >= 0 && !human) waitText = whoLabel(owner) === "バディ" ? "バディのターン中…" : "CPU のターン中…";
  else if (phase === "turn" && human && emptyNow && drops === 0) waitText = "手持ちなし…待機中";
  else if (phase === "settle" && human) waitText = emptyNow ? "手持ち 0 枚…待機中" : "落ちきるまで待機中…";
  else if (phase === "result") waitText = "待機中…";
  const resignable = canResign();
  const ctrl = controller();
  const target = selectedTarget();
  const state = `${parts.join("/")}|${turnNumber()}|${owner}|${phase}|${drops}|${maxDrops}|${waitText}|${resignable}|${target}|${ctrl}`;
  if (state !== topState) {
    topState = state;
    for (const f of fighters) {
      const side = f.idx;
      const p = topEl.querySelector(`.bPanel.f${side}`)!;
      const ratio = f.hp / f.char.maxHp;
      const fill = p.querySelector<HTMLElement>(".hpbar .fill")!;
      fill.style.width = `${ratio * 100}%`;
      fill.className = `fill ${ratio > 0.5 ? "high" : ratio > 0.25 ? "mid" : "low"}`;
      // HP はバーの長さと色で見せる（数値は、PC でバーにマウスを乗せたときだけ出す）
      p.querySelector<HTMLElement>(".hpbar")!.title = `HP ${f.hp} / ${f.char.maxHp}`;
      const hand = shownHand(side);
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
      // 倒れた選手の枠は、暗くして「DOWN」と出す。攻撃の相手に選んでいる敵の枠には、印をつける
      p.classList.toggle("down", !alive(side));
      p.classList.toggle("target", target === side);
      // ダブルスでは、いま操作している人の敵の枠を、クリックで攻撃の相手に選べる
      const selectable = DOUBLES && !DEMO && ctrl >= 0 && f.team !== teamOf(ctrl);
      p.classList.toggle("selectable", selectable);
      if (selectable) p.setAttribute("title", `${usesTouchPad() ? "タップ" : "クリック"}で攻撃の相手に選ぶ`);
      else p.removeAttribute("title");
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
    left.className = html ? `dropsLeft show side${owner >= 0 ? teamOf(owner) : 0}` : "dropsLeft";
  }
  // スクリーンにも、狙っている相手の頭の上に印を出す
  screen.targetMark = target;

  // 下の段（人が交代したら、その人のスキルで作り直す）
  if (bottomFighter() !== bottomFor) buildBottom();
  const mine = human && inTurn;
  // 倍率とガードは記号つきで出す
  const mul = inTurn && human ? `×${dropMultiplier(Math.max(1, drops)).toFixed(2)}` : "";
  const guardNow = phase === "turn" && human && drops >= 1 ? guardFor(drops) : 0;
  const guardText = guardNow > 0 ? `🛡${Math.round(guardNow * 100)}%` : "";
  const skillState = canUseSkill(bottomFor) && human ? "on" : skillUsed && owner === bottomFor && human ? "used" : "off";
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
    bottomEl.classList.toggle("cpu", owner >= 0 && !human && inTurn);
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
pauseOverlay.innerHTML = `<div class="label">PAUSE</div><div class="hint">${usesTouchPad() ? "「再開」ボタンで続きから遊べます" : "「再開」ボタンか P キーで続きから遊べます"}</div>`;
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
// トーナメント：8 組が出る。3 回勝ち抜けば優勝。
// 人を含む組（URL の割り当ての左右のチームのうち、人がいる方。最大 2 組）と、CPU の組で 8 組にする。
// シングルスは 8 名で、人の選んだキャラ以外が CPU として出る（CPU は、まれに色違いのシャドウと入れ替わる）。
// ダブルスは 8 組 16 名で、元の色 8 名とシャドウ 8 名が 1 名ずつ出る。どちらも、大会全体で同じキャラは出ない
// （人の組どうしで同じキャラを選んだときは、後から選んだ方をシャドウにする）。
// 左から 2 名ずつ A・B・C・D ブロック。並び（人の組の位置も）は、最初の試合開始のときの抽選で決まる。
// 試合は表の左から順に行う。人の組が出る試合（人対 CPU、人対人）は実際に戦い、CPU 同士の試合はくじで決める
// （人の試合より左の試合は、その試合の前に結果を見せる）。人の組が全部負けたら、残りもくじで決めて優勝者を見せる
// ---------------------------------------------------------------
const ROUND_NAMES = ["1 回戦", "準決勝", "決勝"];
/** 試合の名前（回戦の名前） */
function roundName(): string {
  return ROUND_NAMES[tour.round];
}
/** トーナメントの 1 組（シングルスは 1 人、ダブルスは 2 人組） */
type Entry = CharDef[];
/** 組の呼び名（ダブルスは「ネコ＆イヌ」） */
function entryName(e: Entry): string {
  return e.map((c) => c.name).join("＆");
}
interface Tournament {
  entrants: Entry[]; // 表の左からの並び
  players: number[][]; // 組ごとの、1 人目・2 人目を操作する人の番号（0 は CPU）
  humans: number[]; // 人を含む組（entrants の番号）
  drawn: boolean; // 組み合わせの抽選を済ませたか
  round: number; // いま戦う回戦（0〜2）。3 なら人の組が優勝
  match: number; // 次に戦う人の試合が、その回戦の左から何試合目か
  winners: number[][]; // 回戦ごとの勝者（entrants の番号。まだ決まっていない試合は -1）
  out: boolean; // 人の組が全部負けたか
  shown: Set<string>; // トーナメント表で、結果の演出を済ませた試合（「回戦:何試合目」）
}
let tour: Tournament;
/** 大会で選んだキャラ（キャラを選ぶ順。「同じキャラでもう一度」に使う） */
let tourPicks: CharId[] = [];
// シャドウの出る確率（元のキャラが出る確率 0.85 の、およそ 1/5 以下）
const SHADOW_RATE = 0.15;

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** CPU のキャラ（SHADOW_RATE の確率で、シャドウ（色違い）と入れ替わる） */
function cpuChar(id: CharId): CharDef {
  return Math.random() < SHADOW_RATE ? variantOf(id) : CHARS[id];
}

/** キャラの見分け（元の色とシャドウは別のキャラとして数える） */
function charKey(c: CharDef): string {
  return c.variant ? `${c.id}*` : c.id;
}

/** その組に人がいるか */
function isHumanEntry(i: number): boolean {
  return !!tour.players[i]?.some((p) => p > 0);
}

/**
 * 表に出す、人の組の呼び方（人が 1 人のシングルスは「1P（あなた）」、ダブルスは「1P チーム」。
 * 人が 2 人以上のときは「1P」「1P・2P」「2P チーム」（CPU と組んでいるとき））
 */
function entryLabel(i: number): string {
  if (HUMANS === 1) return DOUBLES ? "1P チーム" : "1P（あなた）";
  return playersLabel(tour.players[i]);
}

/**
 * トーナメントを作る。並びはここでくじで決めておき、抽選の演出で見せる
 * @param picks 選んだキャラ（PICK_ORDER の順。人のキャラと、人が 1 人のダブルスではバディ）
 */
function createTournament(picks: CharId[]): void {
  tourPicks = picks;
  const used = new Set<string>();
  // 選んだキャラ：選んだ順に置き、もう出ているキャラ（相手のチームの人が先に選んだ）ならシャドウにする
  const chars: (CharDef | null)[] = PLAYERS.map(() => null);
  PICK_ORDER.forEach((i, k) => {
    const c = used.has(picks[k]) ? variantOf(picks[k]) : CHARS[picks[k]];
    chars[i] = c;
    used.add(charKey(c));
  });
  // ダブルスのキャラは 16 名（元の色 8 名とシャドウ 8 名）。まだ出ていないキャラの山を作る
  const pool = shuffle([...CHAR_IDS.map((id) => CHARS[id]), ...CHAR_IDS.map(variantOf)]);
  const takeFromPool = (): CharDef => {
    const k = pool.findIndex((c) => !used.has(charKey(c)));
    const c = pool.splice(k, 1)[0];
    used.add(charKey(c));
    return c;
  };
  // 人を含むチームを、1 つの組にする（人と組む CPU のキャラは、くじで決める）
  const list: { e: Entry; p: number[] }[] = [];
  for (const team of [0, 1] as const) {
    const slots = slotsOf(team);
    if (!slots.some((i) => PLAYERS[i] > 0)) continue;
    const e = slots.map((i) => chars[i] ?? takeFromPool());
    list.push({ e, p: slots.map((i) => PLAYERS[i]) });
  }
  // 残りは CPU の組
  const count = 8 - list.length;
  if (!DOUBLES) {
    // シングルス：まだ出ていないキャラから選ぶ（元の色もシャドウも出ていないキャラだけ）
    const free = shuffle(CHAR_IDS.filter((id) => !used.has(id) && !used.has(`${id}*`))).slice(0, count);
    for (const id of free) list.push({ e: [cpuChar(id)], p: [0] });
  } else {
    // ダブルス：残りの 16 名から人の組の分を除いた全員が出て、組み合わせだけをくじで決める
    for (let k = 0; k < count; k++) list.push({ e: [takeFromPool(), takeFromPool()], p: [0, 0] });
  }
  shuffle(list);
  // 人の組が 2 つあるときは、表の左半分（A・B ブロック）と右半分（C・D ブロック）に分ける。
  // 人の組どうしは、どちらも勝ち進んだときに決勝で当たる（1 回戦でいきなり当たらないようにするため）
  const humanAt = list.map((x, i) => (x.p.some((n) => n > 0) ? i : -1)).filter((i) => i >= 0);
  if (humanAt.length === 2 && Math.floor(humanAt[0] / 4) === Math.floor(humanAt[1] / 4)) {
    // 2 つ目の人の組を、反対の半分のどこか（CPU の組）と入れ替える
    const other = humanAt[0] < 4 ? 4 : 0;
    const j = other + Math.floor(Math.random() * 4);
    [list[humanAt[1]], list[j]] = [list[j], list[humanAt[1]]];
  }
  const entrants = list.map((x) => x.e);
  const players = list.map((x) => x.p);
  const humans = players.map((p, i) => (p.some((x) => x > 0) ? i : -1)).filter((i) => i >= 0);
  tour = { entrants, players, humans, drawn: false, round: 0, match: -1, winners: [], out: false, shown: new Set() };
  tourStats.clear();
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

/** その回戦の勝者の欄を用意する（まだ決まっていない試合は -1） */
function roundWinners(round: number): number[] {
  if (!tour.winners[round]) tour.winners[round] = aliveIn(round).filter((_, k) => k % 2 === 0).map(() => -1);
  return tour.winners[round];
}

/** その回戦の k 試合目の 2 組 */
function matchEntries(round: number, k: number): [number, number] {
  const alive = aliveIn(round);
  return [alive[2 * k], alive[2 * k + 1]];
}

/** CPU 同士の試合の結果を、くじで決める（until より左の試合だけ。省略すると全部） */
function resolveCpuMatches(round: number, until = Infinity): void {
  const w = roundWinners(round);
  for (let k = 0; k < w.length && k < until; k++) {
    if (w[k] >= 0) continue;
    const [a, b] = matchEntries(round, k);
    if (isHumanEntry(a) || isHumanEntry(b)) continue;
    w[k] = Math.random() < 0.5 ? a : b;
  }
}

/**
 * 次に戦う人の試合へ進める。その試合より左の CPU 同士の試合は、先にくじで決める。
 * 回戦の人の試合が終わっていれば、残りの CPU 同士の試合を決めて次の回戦へ。
 * 人の組が全部負けていたら、残りをすべてくじで決める（out）。人の組が決勝に勝ったら round を 3 にする
 */
function advanceTournament(): void {
  while (tour.round < 3) {
    const alive = aliveIn(tour.round);
    if (!alive.some(isHumanEntry)) {
      // 人の組が全部負けた：残りの試合もくじで決めて、優勝者まで見せる
      tour.out = true;
      for (let r = tour.round; r < 3; r++) resolveCpuMatches(r);
      tour.match = -1;
      return;
    }
    const w = roundWinners(tour.round);
    const k = w.findIndex((x, kk) => x < 0 && matchEntries(tour.round, kk).some(isHumanEntry));
    if (k >= 0) {
      resolveCpuMatches(tour.round, k);
      tour.match = k;
      return;
    }
    // この回戦の人の試合は終わった：残りを決めて次の回戦へ
    resolveCpuMatches(tour.round);
    tour.round++;
  }
  tour.match = -1;
}

/** 優勝した組（決まっていなければ -1） */
function championOf(): number {
  return tour.winners[2]?.[0] ?? -1;
}

/**
 * 次の試合の 2 組を、左のチーム・右のチームに分ける。
 * 人の組を左にする（人どうしなら、番号の小さい人（1P）の組を左）
 */
function matchSides(): [number, number] {
  const [a, b] = matchEntries(tour.round, tour.match);
  const rank = (i: number) => {
    const hs = tour.players[i].filter((p) => p > 0);
    return hs.length > 0 ? Math.min(...hs) : 99;
  };
  return rank(b) < rank(a) ? [b, a] : [a, b];
}

/** いまの試合の、左のチーム・右のチームの組（entrants の番号。トーナメントの試合でなければ -1） */
let matchEntrants: [number, number] = [-1, -1];

/** 試合の左右の組から、選手の番号ごとの操作する人を決める（番号の決まりは teamOf を参照） */
function setMatchPlayers(left: number, right: number): void {
  matchEntrants = [left, right];
  const l = tour.players[left];
  const r = tour.players[right];
  matchPlayers = [];
  for (let k = 0; k < l.length; k++) matchPlayers.push(l[k], r[k]);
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
      // ダブルスの組の名前は長いので、シャドウを「S・」と縮め、字も小さくする
      const e = tour.entrants[matches[0][k].winner];
      const name = DOUBLES ? e.map((c) => (c.variant ? `S・${c.name.replace("シャドウ", "")}` : c.name)).join("＆") : entryName(e);
      g.font = `bold ${DOUBLES ? 14 : 16}px sans-serif`;
      g.fillStyle = "#ffffff";
      g.fillText(`勝者：${name}`, x, BR_H - 10);
    }
  });
  // 次の人の試合（演出が終わってから、光らせて「ここが戦う」と示す）
  const showNext = finished || step?.kind === "vs";
  const next = tour.drawn && !tour.out && tour.round < 3 && tour.match >= 0 && showNext ? matches[tour.round][tour.match] : undefined;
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
  g.fillText(champ >= 0 ? `優勝 ${entryName(tour.entrants[champ])}` : "優勝", BR_W / 2, 26);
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
    const pose = lost ? "lose" : champ === i ? "win" : "idle";
    if (shown.length === 1) {
      g.drawImage(getSprite(shown[0].id, pose, shown[0].variant), x - 32, top - hop, 64, 88);
    } else {
      // ダブルス：2 人を少し重ねて並べる（2 人目を後ろ・少し上に）
      g.drawImage(getSprite(shown[1].id, pose, shown[1].variant), x - 6, top - 6 - hop, 50, 69);
      g.drawImage(getSprite(shown[0].id, pose, shown[0].variant), x - 46, top + 10 - hop, 50, 69);
    }
    if (!locked) {
      // 抽選中は名前を出さない
      g.globalAlpha = 1;
      return;
    }
    // 人の組は、名前を金色にして、下に「1P」などの札を出す
    const human = isHumanEntry(i);
    g.fillStyle = human ? "#ffd75a" : "#ffffff";
    if (c.length > 1) {
      // ダブルス：1 人 1 行で名前を出す（シャドウは紫の字で「S・」をつけて短くする）
      c.forEach((m, k) => {
        g.font = "bold 14px sans-serif";
        g.fillStyle = m.variant ? "#c090ff" : human ? "#ffd75a" : "#ffffff";
        g.fillText(m.variant ? `S・${m.name.replace("シャドウ", "")}` : m.name, x, top + 96 + k * 17);
      });
    } else if (c[0].variant) {
      // 「シャドウ○○」は長いので 2 行に分ける
      g.font = "bold 13px sans-serif";
      g.fillStyle = "#c090ff";
      g.fillText("シャドウ", x, top + 98);
      g.font = "bold 17px sans-serif";
      g.fillStyle = "#ffffff";
      g.fillText(c[0].name.replace("シャドウ", ""), x, top + 117);
    } else {
      g.font = "bold 17px sans-serif";
      g.fillText(c[0].name, x, top + 104);
    }
    if (human) {
      g.font = "bold 15px sans-serif";
      g.fillStyle = "#ffd75a";
      // ダブルスとシャドウ（名前が 2 行）は、名前の下に重ならないよう 1 段下げる
      g.fillText(entryLabel(i), x, top + (c.length > 1 || c[0].variant ? 136 : 126));
    }
    g.globalAlpha = 1;
  });
  // 帯の文字
  if (step?.kind === "msg") {
    const fade = Math.min(1, (step.dur - brView.t) / 0.3);
    g.globalAlpha = Math.max(0, fade);
    drawBanner(g, step.text, step.x, step.block >= 0 ? 290 : 210, step.color, brView.t, step.block >= 0 || DOUBLES ? 26 : 34);
    g.globalAlpha = 1;
  }
  if (brView.champ && champ >= 0) {
    const t = step?.kind === "champ" ? brView.t : 1;
    drawBanner(g, `優勝は${entryName(tour.entrants[champ])}！`, BR_W / 2, 200, "#ffd75a", t, DOUBLES ? 40 : 48);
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
    // 1P が優勝したときは、このあと表彰の画面で長いファンファーレを鳴らすので、ここは短い音だけにする
    playReelStop();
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
    // 人が 2 人以上のときは、優勝した人の番号を出す（例：「2P 優勝！」）
    const champ = championOf();
    head.innerHTML = `<h1 class="champ">${HUMANS > 1 ? `${playersLabel(tour.players[champ])} ` : ""}優勝！</h1>`;
  } else if (tour.out) {
    head.innerHTML = `<h1 class="out">${HUMANS > 1 && tour.humans.length > 1 ? "全員敗退" : "敗退"}</h1>`;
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
    const name = (i: number) => entryName(tour.entrants[i]);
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
/** 試合の前に出す VS の画面（左に左のチーム、右に右のチーム。クリックで飛ばせる） */
const VS_TIME = 2600; // 出しておくミリ秒
function showVsIntro(me: Entry, opp: Entry, done: () => void): void {
  const el = document.createElement("div");
  el.id = "vsIntro";
  if (DOUBLES) el.classList.add("doubles");
  const side = (e: Entry, who: string, k: 0 | 1) =>
    `<div class="vsSide s${k}"><div class="vsFace"></div><div class="vsWho">${who}</div><div class="vsName">${entryName(e)}</div></div>`;
  el.innerHTML =
    `<div class="vsRound">${roundName()}</div>` +
    `<div class="vsRow">${side(me, entryWho(0), 0)}<div class="vsMark">VS</div>${side(opp, entryWho(1), 1)}</div>` +
    `<div class="vsHint">${usesTouchPad() ? "タップ" : "クリック"}で始める</div>`;
  // ダブルスは 2 人を並べる（少し小さく）
  const scale = DOUBLES ? 3 : 4;
  for (const c of me) el.querySelector(".s0 .vsFace")!.appendChild(makePortrait(c.id, scale, "idle", false, c.variant));
  for (const c of opp) el.querySelector(".s1 .vsFace")!.appendChild(makePortrait(c.id, scale, "idle", true, c.variant));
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
  const finished = tour.round >= 3 || tour.out;
  if (DEMO) {
    // デモはボタンを置かず、残り秒数だけを出して自動で進める
    buttons = `<div class="demoNote"></div>`;
  } else if (finished) {
    buttons =
      `<button id="again">${DOUBLES && HUMANS === 1 ? "同じ 2 人でもう一度" : "同じキャラでもう一度"}</button>` +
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
    if (!bracketEl.isConnected) return;
    // 人の組を左、相手を右にして（人どうしなら、番号の小さい人の組を左）、操作する人を決める
    const [left, right] = matchSides();
    setMatchPlayers(left, right);
    // 「この 2 組が戦う」とわかるよう、VS の画面を挟んでから試合を始める
    showVsIntro(tour.entrants[left], tour.entrants[right], () => {
      bracketEl.remove();
      startMatch(tour.entrants[right], tour.entrants[left]);
    });
  };
  const startClicked = () => {
    if (tour.drawn) {
      begin();
      return;
    }
    // 最初の試合開始：組み合わせを抽選し、最初の人の試合より左のブロックの試合結果を見せてから、
    // その試合の 2 組を光らせて始める
    tour.drawn = true;
    advanceTournament();
    playBracketSteps([{ kind: "lottery", dur: LOTTERY_LOCK + 8 * LOTTERY_STEP + 0.5 }, ...resultSteps(), { kind: "vs", dur: 1.8 }], begin);
    updateBracketHead();
  };
  bracketEl.querySelector("#startMatch")?.addEventListener("click", () => {
    unlockAudio();
    startClicked();
  });
  // やり直すときは、読み込み直して台を最初の状態に戻す
  bracketEl.querySelector("#again")?.addEventListener("click", () => (location.href = battleUrl(tourPicks)));
  bracketEl.querySelector("#reselect")?.addEventListener("click", () => (location.href = battleUrl([])));
  bracketEl.querySelector("#toMenu")?.addEventListener("click", () => (location.href = location.pathname));
  // デモでは、結果の演出が終わってから数秒待ち、次の試合を始める（終わっていれば、最初からやり直す）
  const demoNext = () => {
    const note = bracketEl.querySelector(".demoNote");
    if (finished) {
      demoCountdown(note, DEMO_RESTART_WAIT, (s) => `${s} 秒後に最初からやり直します`, () => (location.href = battleUrl([])));
    } else {
      demoCountdown(note, DEMO_BRACKET_WAIT, (s) => `${s} 秒後に試合を始めます`, () => {
        if (note) note.textContent = "";
        startClicked();
      });
    }
  };
  // 人の組が優勝したときは、表の「優勝は○○！」を見せてから、表彰の画面を開く
  const champion = tour.round >= 3 && !tour.out && isHumanEntry(championOf());
  const afterSteps = champion
    ? () => window.setTimeout(() => showChampionCeremony(DEMO ? demoNext : null), 900)
    : DEMO
      ? demoNext
      : null;
  playBracketSteps(steps, afterSteps);
  updateBracketHead();
  cancelAnimationFrame(brView.raf);
  brView.last = performance.now();
  brView.raf = requestAnimationFrame(bracketLoop);
}

// ---------------------------------------------------------------
// 優勝の表彰の画面
// ---------------------------------------------------------------
interface CeremonyFx {
  spark: { x: number; y: number; vx: number; vy: number; color: string; time: number; life: number }[];
  confetti: { x: number; y: number; vx: number; vy: number; rot: number; vr: number; color: string }[];
  time: number;
  nextFirework: number;
}

/**
 * 1P が優勝したときの表彰の画面。スポットライトの当たる台にキャラを大きく出し、トロフィー・花火・紙吹雪で祝う。
 * 下に、倒した 3 人（3 組）の顔と、大会を通した成績を出す。長いファンファーレを鳴らす
 * @param onShown デモのとき、出し終えてから呼ぶ（残り秒数を数えて、最初からやり直す）
 */
function showChampionCeremony(onShown: (() => void) | null): void {
  if (!bracketEl.isConnected) return;
  const el = document.createElement("div");
  el.id = "ceremony";
  if (DOUBLES) el.classList.add("doubles");
  const champ = championOf();
  const me = tour.entrants[champ];
  const beaten = [0, 1, 2].map((r) => opponentOf(champ, r)).filter((i) => i >= 0);
  const st = tourStats.get(champ) ?? newTourStat();
  const stat = (name: string, v: number, unit: string) =>
    `<div class="row"><span class="name">${name}</span><b data-v="${v}">0</b><span class="unit">${unit}</span></div>`;
  const buttons = DEMO
    ? `<div class="demoNote"></div>`
    : `<button id="cAgain">${DOUBLES && HUMANS === 1 ? "同じ 2 人でもう一度" : "同じキャラでもう一度"}</button>` +
      `<button id="cReselect">キャラを選び直す</button>` +
      `<button id="cMenu">メニューへ</button>`;
  el.innerHTML =
    `<canvas class="fx"></canvas>` +
    `<div class="inner">` +
    `<div class="title">CHAMPION</div>` +
    `<div class="stage"><div class="trophy"></div><div class="heroes"></div></div>` +
    // 人が 2 人以上のときは、優勝した人の番号を出す（例：「2P 優勝！」）
    (HUMANS > 1 ? `<div class="champWho">${playersLabel(tour.players[champ])} 優勝！</div>` : "") +
    `<div class="name">${entryName(me)}</div>` +
    `<div class="beaten"><span class="cap">倒した相手</span>${beaten.map((_, k) => `<div class="foe"><div class="face"></div><div class="rnd">${ROUND_NAMES[k]}</div></div>`).join("")}</div>` +
    `<div class="stats">` +
    stat("与えたダメージ", st.dmg, "") +
    stat("最大コンボ", st.maxCombo, "") +
    stat("K.O.", st.ko, "回") +
    stat("投入", st.put, "枚") +
    stat("受け皿へ", st.won, "枚") +
    stat("スキル", st.skill, "回") +
    `</div>` +
    `<div class="buttons">${buttons}</div>` +
    `</div>`;
  // キャラは勝ちポーズで大きく、トロフィーは絵で描く
  const heroScale = DOUBLES ? 5 : 7;
  me.forEach((c, k) => el.querySelector(".heroes")!.appendChild(makePortrait(c.id, heroScale, "win", k === 1, c.variant)));
  el.querySelector(".trophy")!.appendChild(drawTrophy());
  beaten.forEach((idx, k) => {
    const face = el.querySelectorAll(".foe .face")[k];
    for (const c of tour.entrants[idx]) face.appendChild(makePortrait(c.id, 2, "lose", true, c.variant));
  });
  document.body.appendChild(el);
  playChampion();
  countUpStats(el);
  el.querySelector("#cAgain")?.addEventListener("click", () => (location.href = battleUrl(tourPicks)));
  el.querySelector("#cReselect")?.addEventListener("click", () => (location.href = battleUrl([])));
  el.querySelector("#cMenu")?.addEventListener("click", () => (location.href = location.pathname));
  // 背景の演出（スポットライト・花火・紙吹雪）
  const canvas = el.querySelector<HTMLCanvasElement>("canvas.fx")!;
  const fx: CeremonyFx = { spark: [], confetti: [], time: 0, nextFirework: 0.3 };
  const colors = ["#ffd75a", "#ff6070", "#7fdcff", "#80ff90", "#d090ff", "#ffffff"];
  const resize = () => {
    canvas.width = Math.round(innerWidth * Math.min(2, devicePixelRatio));
    canvas.height = Math.round(innerHeight * Math.min(2, devicePixelRatio));
  };
  resize();
  addEventListener("resize", resize);
  const burstConfetti = (n: number) => {
    for (let i = 0; i < n; i++)
      fx.confetti.push({
        x: Math.random(),
        y: -0.05 - Math.random() * 0.3,
        vx: (Math.random() - 0.5) * 0.08,
        vy: 0.12 + Math.random() * 0.15,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 8,
        color: colors[i % colors.length],
      });
  };
  burstConfetti(160);
  let last = performance.now();
  const loop = (now: number) => {
    if (!el.isConnected) {
      removeEventListener("resize", resize);
      return;
    }
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    stepCeremony(fx, dt, colors);
    if (fx.time < 8 && Math.random() < dt * 6) burstConfetti(3);
    drawCeremony(canvas, fx);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  if (onShown) {
    // デモは、表彰の画面の下に残り秒数を出し、時間がたったら最初からやり直す
    demoCountdown(el.querySelector(".demoNote"), DEMO_RESTART_WAIT, (s) => `${s} 秒後に最初からやり直します`, () => (location.href = battleUrl([])));
  }
}

/** 表彰の画面の花火と紙吹雪を dt 秒進める（位置は画面の幅・高さに対する割合） */
function stepCeremony(fx: CeremonyFx, dt: number, colors: string[]): void {
  fx.time += dt;
  fx.nextFirework -= dt;
  if (fx.nextFirework <= 0) {
    fx.nextFirework = 0.35 + Math.random() * 0.5;
    const x = 0.12 + Math.random() * 0.76;
    const y = 0.1 + Math.random() * 0.3;
    const color = colors[Math.floor(Math.random() * (colors.length - 1))];
    const n = 44;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const v = 0.22 + Math.random() * 0.06;
      fx.spark.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, color, time: 0, life: 1 + Math.random() * 0.5 });
    }
    playFirework();
  }
  for (let i = fx.spark.length - 1; i >= 0; i--) {
    const p = fx.spark[i];
    p.time += dt;
    p.vy += 0.18 * dt;
    p.vx *= 1 - 1.3 * dt;
    p.vy *= 1 - 1.3 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.time >= p.life) fx.spark.splice(i, 1);
  }
  for (const p of fx.confetti) {
    p.x += (p.vx + Math.sin(fx.time * 2 + p.rot) * 0.03) * dt;
    p.y += p.vy * dt;
    p.rot += p.vr * dt;
  }
  fx.confetti = fx.confetti.filter((p) => p.y < 1.05);
}

/** 表彰の画面の背景（左右から振れるスポットライト・花火・紙吹雪） */
function drawCeremony(canvas: HTMLCanvasElement, fx: CeremonyFx): void {
  const g = canvas.getContext("2d")!;
  const w = canvas.width;
  const h = canvas.height;
  g.clearRect(0, 0, w, h);
  g.save();
  g.globalCompositeOperation = "lighter";
  // スポットライト：左右の上から、キャラの立つ台を照らして、ゆっくり振れる
  for (const side of [-1, 1]) {
    const sx = w / 2 + side * w * 0.55;
    const sy = -h * 0.05;
    const tx = w / 2 + Math.sin(fx.time * 0.9 + (side > 0 ? 1.5 : 0)) * w * 0.12;
    const ty = h * 0.48;
    const ang = Math.atan2(ty - sy, tx - sx);
    const len = Math.hypot(tx - sx, ty - sy) * 1.25;
    const grad = g.createLinearGradient(sx, sy, sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
    grad.addColorStop(0, "rgba(255, 245, 200, 0.35)");
    grad.addColorStop(1, "rgba(255, 245, 200, 0)");
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(sx, sy);
    g.arc(sx, sy, len, ang - 0.13, ang + 0.13);
    g.closePath();
    g.fill();
  }
  // 花火
  for (const p of fx.spark) {
    const k = p.time / p.life;
    g.globalAlpha = 1 - k;
    g.fillStyle = p.color;
    g.beginPath();
    g.arc(p.x * w, p.y * h, Math.max(1.5, h * 0.004) * (1 - k * 0.6), 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
  // 紙吹雪
  const size = Math.max(5, h * 0.009);
  for (const p of fx.confetti) {
    g.save();
    g.translate(p.x * w, p.y * h);
    g.rotate(p.rot);
    g.scale(1, Math.cos(p.rot * 1.7));
    g.fillStyle = p.color;
    g.fillRect(-size, -size / 2, size * 2, size);
    g.restore();
  }
}

/** 金色のトロフィーの絵 */
function drawTrophy(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 120;
  c.height = 140;
  const g = c.getContext("2d")!;
  const gold = g.createLinearGradient(20, 0, 100, 0);
  gold.addColorStop(0, "#a8761c");
  gold.addColorStop(0.35, "#ffe58a");
  gold.addColorStop(0.6, "#ffc93a");
  gold.addColorStop(1, "#9a6a12");
  g.fillStyle = gold;
  g.strokeStyle = "#6a4608";
  g.lineWidth = 3;
  // 取っ手
  g.lineWidth = 9;
  g.strokeStyle = "#e0a830";
  for (const side of [-1, 1]) {
    g.beginPath();
    g.arc(60 + side * 38, 36, 16, side < 0 ? Math.PI * 0.5 : -Math.PI * 0.5, side < 0 ? Math.PI * 1.5 : Math.PI * 0.5, side > 0);
    g.stroke();
  }
  g.lineWidth = 3;
  g.strokeStyle = "#6a4608";
  // 杯
  g.beginPath();
  g.moveTo(22, 12);
  g.lineTo(98, 12);
  g.quadraticCurveTo(98, 76, 60, 84);
  g.quadraticCurveTo(22, 76, 22, 12);
  g.closePath();
  g.fill();
  g.stroke();
  // 柄と台
  g.fillRect(52, 84, 16, 22);
  g.strokeRect(52, 84, 16, 22);
  g.beginPath();
  g.moveTo(34, 106);
  g.lineTo(86, 106);
  g.lineTo(92, 124);
  g.lineTo(28, 124);
  g.closePath();
  g.fill();
  g.stroke();
  g.fillStyle = "#3a2a10";
  g.fillRect(24, 124, 72, 12);
  // 星
  g.fillStyle = "#fff6c8";
  g.beginPath();
  for (let k = 0; k < 10; k++) {
    const r = k % 2 === 0 ? 14 : 6;
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    g.lineTo(60 + Math.cos(a) * r, 42 + Math.sin(a) * r);
  }
  g.closePath();
  g.fill();
  return c;
}

// ---------------------------------------------------------------
// デモ（?battle&demo）：ボタンの代わりに残り秒数を出し、時間がたったら自動で進める
// ---------------------------------------------------------------
const DEMO_BRACKET_WAIT = 3; // トーナメント表の演出が終わってから、試合を始めるまでの秒数
const DEMO_RESULT_WAIT = 5; // 勝ち負けの表示を出してから、トーナメント表へ進むまでの秒数
const DEMO_RESTART_WAIT = 10; // 優勝・敗退のトーナメント表を出してから、最初からやり直すまでの秒数

if (DEMO) {
  const badge = document.createElement("div");
  badge.id = "modeBadge";
  badge.className = "battle";
  badge.textContent = "デモ";
  // 一時停止・音・メニューへのボタンの並びの右端に出す
  controlsEl.appendChild(badge);
}

// デバッグ：デモと同じ場所（一時停止などのボタンの並びの右端）に、青いしま模様で「デバッグ」とキーの説明を出す
if (DEBUG) {
  const badge = document.createElement("div");
  badge.id = "modeBadge";
  badge.className = "battle debug";
  badge.innerHTML = "デバッグ<small>1：HP 20　2：SP 最大</small>";
  controlsEl.appendChild(badge);
}

/**
 * 残り秒数を el に出しながら数え、0 になったら done を呼ぶ（一時停止中は数えない）
 * @param text 残り秒数から、出す文を作る
 */
function demoCountdown(el: Element | null, sec: number, text: (s: number) => string, done: () => void): void {
  let left = sec;
  const show = () => {
    if (el) el.textContent = text(Math.ceil(left));
  };
  show();
  const id = window.setInterval(() => {
    if (paused) return;
    left -= 0.25;
    if (left > 0) {
      show();
      return;
    }
    window.clearInterval(id);
    done();
  }, 250);
}

// ---------------------------------------------------------------
// 勝負の終わり
// ---------------------------------------------------------------
const VICTORY_COINS = 45; // 勝ったときに、払い出し口から台へ降らせるコインの枚数（祝いの演出。手持ちには入らない）

interface MatchResult {
  dmg: number;
  maxCombo: number;
  put: number;
  won: number;
  side: number;
  skill: number;
}

/** 選手の番号の集まりについて、この試合の成績をまとめる */
function matchResultOf(ids: number[]): MatchResult {
  const sum = (arr: number[]) => ids.reduce((a, i) => a + arr[i], 0);
  return {
    dmg: sum(stats.dmg),
    maxCombo: Math.max(...ids.map((i) => stats.maxCombo[i])),
    put: sum(stats.put),
    won: sum(stats.won),
    side: sum(stats.side),
    skill: sum(stats.skill),
  };
}

/** 人どうしの試合の結果の画面に出す、両チームの成績の表（左のチーム｜項目｜右のチーム） */
function versusStatsHtml(a: MatchResult, b: MatchResult): string {
  const rows: [string, keyof MatchResult][] = [
    ["与えたダメージ", "dmg"],
    ["最大コンボ", "maxCombo"],
    ["投入", "put"],
    ["受け皿へ", "won"],
    ["サイド落ち", "side"],
    ["スキル", "skill"],
  ];
  return (
    `<div class="stats versus">` +
    `<div class="row head show"><span class="l">${teamLabel(0)}</span><span class="name"></span><span class="r">${teamLabel(1)}</span></div>` +
    rows.map(([name, k]) => `<div class="row"><b class="l" data-v="${a[k]}">0</b><span class="name">${name}</span><b class="r" data-v="${b[k]}">0</b></div>`).join("") +
    `</div>`
  );
}

/** 結果の画面に出す、人のチームの成績の表（数字は countUpStats で 0 から数えあげる） */
function resultStatsHtml(r: MatchResult): string {
  const rows: [string, number, string][] = [
    ["与えたダメージ", r.dmg, ""],
    ["最大コンボ", r.maxCombo, ""],
    ["投入", r.put, "枚"],
    ["受け皿へ", r.won, "枚"],
    ["サイド落ち", r.side, "枚"],
    ["スキル", r.skill, "回"],
  ];
  return (
    `<div class="stats">` +
    rows.map(([name, v, unit]) => `<div class="row"><span class="name">${name}</span><b data-v="${v}">0</b><span class="unit">${unit}</span></div>`).join("") +
    `</div>`
  );
}

/** 成績の行を 1 行ずつ出し、数字を 0 から数えあげる（数え終えるたびに「ピッ」と鳴らす） */
function countUpStats(root: HTMLElement): void {
  const rows = [...root.querySelectorAll<HTMLElement>(".stats .row:not(.head)")];
  rows.forEach((row, k) => {
    window.setTimeout(() => {
      if (!row.isConnected) return;
      row.classList.add("show");
      // 人どうしの試合では、1 行に左右のチームの 2 つの数字がある（音は 1 行に 1 回だけ鳴らす）
      row.querySelectorAll<HTMLElement>("b").forEach((b, j) => {
        const v = Number(b.dataset.v);
        const t0 = performance.now();
        const dur = v > 0 ? 450 : 0;
        const tick = (now: number) => {
          if (!b.isConnected) return;
          const k2 = dur > 0 ? Math.min(1, (now - t0) / dur) : 1;
          b.textContent = String(Math.round(v * (1 - (1 - k2) ** 3)));
          if (k2 < 1) requestAnimationFrame(tick);
          else if (j === 0) playTally();
        };
        requestAnimationFrame(tick);
      });
    }, 500 + k * 280);
  });
}
/**
 * 勝負をつける（winner：0 が左のチーム、1 が右のチーム、2 が引き分け）
 * @param delay 結果を出すまでの秒数（KO のときは、スクリーンへ寄せたカメラが戻ってから出す）
 */
function endGame(winner: 0 | 1 | 2, reason: string, delay = 2.2): void {
  if (phase === "over") return;
  phase = "over";
  phaseTime = 0;
  if (SIM) {
    simRecord(winner, reason);
    return;
  }
  screen.result = winner;
  screen.message = "";
  screen.owner = -1;
  hideBanner();
  hideTurnResult();
  // 試合の結果の見出し。人が 1 人のときは、これまでどおり「YOU WIN!」「YOU LOSE…」。
  // 人が 2 人以上のときは「1P の勝ち！」のように、勝ったチームの人の番号を出す（人のチームが CPU に負けたら「2P の負け…」）
  const hasPlayer = (team: 0 | 1) => slotsOf(team).some((i) => matchPlayers[i] > 0);
  let label = "DRAW";
  let cls = "draw";
  if (winner !== 2) {
    const loser = otherTeam(winner);
    if (HUMANS === 1) [label, cls] = hasPlayer(winner) ? ["YOU WIN!", "win"] : ["YOU LOSE…", "over"];
    else if (hasPlayer(winner)) [label, cls] = [`${teamLabel(winner)} の勝ち！`, "win"];
    else [label, cls] = [`${teamLabel(loser)} の負け…`, "over"];
  }
  // 勝ったチームに人がいれば、勝ったときの音とお祝いにする
  const happy = winner !== 2 && hasPlayer(winner);
  // 大会を通した人の組ごとの成績に、この試合の分を足す（優勝の表彰の画面に出す）
  const results = ([0, 1] as const).map((team) => matchResultOf(membersOf(team)));
  for (const team of [0, 1] as const) {
    const entry = matchEntrants[team];
    if (!hasPlayer(team) || entry < 0) continue;
    const r = results[team];
    const st = tourStats.get(entry) ?? newTourStat();
    st.dmg += r.dmg;
    st.maxCombo = Math.max(st.maxCombo, r.maxCombo);
    st.put += r.put;
    st.won += r.won;
    st.side += r.side;
    st.skill += r.skill;
    st.ko += membersOf(otherTeam(team)).filter((i) => fighters[i].hp <= 0).length;
    tourStats.set(entry, st);
  }
  window.setTimeout(() => {
    if (happy) playVictory();
    else playDefeat();
  }, delay * 500);
  window.setTimeout(() => {
    // 勝った組が人の組で、決勝なら優勝の表彰へ。引き分けは同じ 2 組で再試合
    const final = tour.round >= 2 && winner !== 2 && hasPlayer(winner);
    let button = "";
    if (DEMO) button = `<div class="demoNote"></div>`; // デモはボタンを置かず、数秒後に自動で進める
    else if (winner === 2) button = `<button id="retry">再試合</button>`;
    else button = final ? `<button id="next">優勝の表彰へ</button>` : `<button id="next">トーナメント表へ</button>`;
    // 成績：両方のチームに人がいるときは左右に並べ、片方だけなら人のチームの分を出す
    const stats = hasPlayer(0) && hasPlayer(1) ? versusStatsHtml(results[0], results[1]) : resultStatsHtml(results[hasPlayer(1) ? 1 : 0]);
    dialogEl.innerHTML =
      `<div class="label ${cls}">${label}</div>` +
      `<div class="text">${reason}</div>` +
      stats +
      `<div class="buttons">${button}</div>`;
    // バトルの結果は、画面の下寄せにして背景を薄くし、上のスクリーンの勝ちポーズと台のコインシャワーが見えるようにする
    dialogEl.classList.add("on", "battleResult");
    countUpStats(dialogEl);
    screen.celebrate = true; // 結果が出てから、勝ったキャラが喜ぶ（スクリーンの真ん中に出て、花火が上がる）
    // 勝ったときは、払い出し口から台へコインを降らせて祝う（試合はもう終わっているので、手持ちには入らない）
    if (happy) payoutLeft += VICTORY_COINS;
    const mine = membersOf(0).map((i) => fighters[i].char);
    const opp = membersOf(1).map((i) => fighters[i].char);
    const goNext = () => {
      dialogEl.classList.remove("on", "battleResult");
      // この試合の勝者を表に書き、次の人の試合へ進める（その前の CPU 同士の試合は、くじで決める）
      roundWinners(tour.round)[tour.match] = matchEntrants[winner as 0 | 1];
      advanceTournament();
      showBracket();
    };
    const retry = () => {
      dialogEl.classList.remove("on", "battleResult");
      startMatch(opp, mine);
    };
    dialogEl.querySelector("#next")?.addEventListener("click", goNext);
    dialogEl.querySelector("#retry")?.addEventListener("click", retry);
    if (DEMO) {
      const note = dialogEl.querySelector(".demoNote");
      const text = winner === 2 ? "再試合" : "トーナメント表へ進みます";
      demoCountdown(note, DEMO_RESULT_WAIT, (s) => `${s} 秒後に${text}`, winner === 2 ? retry : goNext);
    }
  }, delay * 1000);
}

// ---------------------------------------------------------------
// 試合の準備
// ---------------------------------------------------------------
/** 台を最初の状態に戻す（2 試合目からの前に呼ぶ） */
function resetTable(): void {
  for (const c of coins) world.removeRigidBody(c);
  coins.length = 0;
  // スキルで落としたメダルは片付ける（残りの予約も消す）
  for (const b of bonusItems.filter((o) => o.temp)) removeTempMedal(b);
  skillMedalQueue.length = 0;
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
  if (slipLeft > 0) setSlippery(false);
  slipLeft = 0;
  placeStartCoins();
  warmingUp = true;
  for (let i = 0; i < WARMUP_STEPS; i++) stepPhysics();
  warmingUp = false;
}

let matchCount = 0;

/**
 * 試合を始める（だれが人かは、先に setMatchPlayers で決めておく）
 * @param cpu 右のチームの組
 * @param me 左のチームの組
 */
function startMatch(cpu: Entry, me: Entry): void {
  if (matchCount > 0) resetTable();
  matchCount++;
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k].fill(0);
  // 選手の番号は、0：1P、1：敵の 1 人目、2：バディ、3：敵の 2 人目（偶数が味方、奇数が敵）
  const chars: CharDef[] = [];
  for (let k = 0; k < me.length; k++) chars.push(me[k], cpu[k]);
  fighters = chars.map((c, idx) => ({
    idx,
    team: teamOf(idx),
    char: c,
    down: false,
    hp: c.maxHp,
    hand: START_HAND,
    sp: START_SP,
    returnAcc: 0,
    guard: 0,
    sideLost: 0,
    atb: 0,
    boost: 0,
    gold: 0,
  }));
  clock = 0;
  half = 0;
  owner = -1;
  chosenTarget.fill(-1);
  lastHuman = -1;
  handoffFrom = -1;
  hideHandoff();
  turnTarget = -1;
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
  screen = new BattleScreen(fighters.map((f) => f.char));
  screen.maxTurn = MAX_TURNS;
  // とどめの攻撃が動き出す瞬間に、カメラをスクリーンへ寄せ始める（アッパーの出だしから寄った状態で見せる）
  screen.onFirework = () => playFirework();
  screen.onFinisher = (target) => {
    koHold = Math.max(koHold, aliveOf(fighters[target].team).length > 1 ? KO_CAM_TIME_SUB : KO_CAM_TIME);
  };
  screenMat.map = screen.texture;
  screenMat.color.set(0xffffff);
  screenMat.needsUpdate = true;
  screenDark = false;
  screenMesh.material = screenMat;
  for (const m of screenBezels) m.visible = true;
  // 帯を出すかどうかは、次のフレームの updateBand で決め直す
  buildTop();
  buildBottom();
  prevOwner = -1;
  buildOrderBar();
  document.body.classList.remove("titleMode");
  layoutBand();
  phase = "intro";
  phaseTime = 0;
  // 試合の始まりは、スクリーンでは「VS」だけを見せる（文字を減らす）
  screen.message = "";
  showBanner(roundName(), `${entryName(me)} VS ${entryName(cpu)}`, 0);
  playFanfare();
  last = performance.now();
}

// ---------------------------------------------------------------
// キャラクター選択
// ---------------------------------------------------------------
/** バトルモードの URL（picks は選んだキャラ（PICK_ORDER の順）。空ならキャラ選択から） */
function battleUrl(picks: CharId[]): string {
  let url = `${location.pathname}?battle&vs=${LINEUP}`;
  if (DEMO) url += "&demo";
  if (picks.length > 0) url += `&chars=${picks.join(",")}`;
  return url;
}

/**
 * キャラを選ぶ順（選手の番号）。人の番号の順（1P → 2P → …）に選ぶ。
 * 人が 1 人のダブルスでは、そのあとにバディ（CPU が動かす味方）を選ぶ。ほかの CPU のキャラはくじで決める
 */
const PICK_ORDER: number[] = (() => {
  const order = PLAYERS.map((_, i) => i)
    .filter((i) => PLAYERS[i] > 0)
    .sort((a, b) => PLAYERS[a] - PLAYERS[b]);
  if (DOUBLES && HUMANS === 1) order.push(2);
  return order;
})();

/** キャラ選択の上に出す、割り当ての列（左のチーム VS 右のチーム。選び終えたキャラと、いま選んでいる人を示す） */
function lineupBarHtml(picks: CharId[]): string {
  const step = picks.length;
  const chip = (i: number) => {
    const k = PICK_ORDER.indexOf(i);
    const picked = k >= 0 && k < step ? CHARS[picks[k]].name : "";
    // CPU のキャラ：人と組む CPU はくじ（おまかせ）。人のいないチームは、大会の相手（CPU の組）
    const withHuman = slotsOf((i % 2) as 0 | 1).some((j) => PLAYERS[j] > 0);
    const rest = k >= 0 ? "？" : withHuman ? "おまかせ" : "大会の相手";
    const now = k === step ? " now" : "";
    const cpu = PLAYERS[i] > 0 ? "" : " cpu";
    return `<span class="slot t${i % 2}${now}${cpu}"><b>${lineupLabel(i)}</b>${picked || rest}</span>`;
  };
  const side = (team: 0 | 1) => `<span class="team">${slotsOf(team).map(chip).join("")}</span>`;
  return `<div class="lineupBar">${side(0)}<span class="vs">VS</span>${side(1)}</div>`;
}

/**
 * キャラクター選択。選ぶ人ごとに 1 回ずつ出す（PICK_ORDER の順）
 * @param picks 選び終えたキャラ（PICK_ORDER の順）
 */
function showCharSelect(picks: CharId[] = []): void {
  phase = "select";
  document.body.classList.add("titleMode");
  const step = picks.length;
  const me = PICK_ORDER[step];
  const team = me % 2;
  // 同じチームの人がもう選んだキャラは選べない（相手のチームと同じキャラは選べる。後から選んだ方を色違いにする）
  const taken = PICK_ORDER.slice(0, step)
    .map((f, k) => (f % 2 === team ? picks[k] : null))
    .filter((id): id is CharId => !!id);
  const el = document.createElement("div");
  el.id = "charSelect";
  const ids = CHAR_IDS.filter((id) => !taken.includes(id));
  const cards = ids.map((id) => {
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
      `<div title="HP">${stat("♥", c.maxHp, 1050)}</div>` +
      `<div title="攻撃">${stat("⚔", c.atk, 1.4)}</div>` +
      `<div title="防御">${stat("🛡", c.def, 1.25)}</div>` +
      `<div title="回避">${stat("💨", c.eva, 0.18)}</div>` +
      `<div title="素早さ">${stat("⚡", c.spd, 1.35)}</div>` +
      `<div class="skillBox"><div class="sname">${c.skill.name}<span>SP ${c.skill.cost}</span></div><div class="sdesc">${c.skill.desc}</div></div>` +
      `</button>`
    );
  }).join("");
  // 見出し：人が 1 人のシングルスは「キャラクター選択」。人が 1 人のダブルスは 2 段階（自分 → バディ）。
  // 人が 2 人以上のときは「2P のキャラを選択」のように、選ぶ人の番号をチームの色で出し、割り当ての列を添える
  let title = "キャラクター選択";
  let sub = "";
  if (HUMANS === 1 && DOUBLES) {
    const mine = picks[0];
    title = mine ? "バディを選択" : "あなたのキャラを選択";
    sub = mine
      ? `<div class="step"><span class="mine">あなた：${CHARS[mine].name}</span> ＋ いっしょに戦うバディ（CPU が動かします）を選んでください</div>`
      : `<div class="step">ダブルス（2 対 2）：まず、あなたが動かすキャラを選んでください</div>`;
  } else if (HUMANS > 1) {
    title = `<span class="who t${team}">${lineupLabel(me)}</span> のキャラを選択`;
    sub = lineupBarHtml(picks);
  }
  el.innerHTML =
    `<h1>${title}</h1>` +
    sub +
    // 記号の凡例（初めて遊ぶときに迷わないように）
    `<div class="legend"><span><i class="pip"></i>1 ターンに投入できる枚数</span><span>♥ HP</span><span>⚔ 攻撃</span><span>🛡 防御</span><span>💨 回避</span><span>⚡ 素早さ</span></div>` +
    `<div class="cards">${cards}</div>` +
    `<div class="buttons">${step > 0 ? `<button id="backChar">ひとつ前に戻る</button>` : ""}<button id="backMenu">メニューへ戻る</button></div>`;
  document.body.appendChild(el);
  el.querySelectorAll<HTMLButtonElement>(".card").forEach((card) => {
    card.querySelector(".pic")!.appendChild(makePortrait(card.dataset.id as CharId, 4));
    card.addEventListener("click", () => {
      unlockAudio();
      el.remove();
      const next = [...picks, card.dataset.id as CharId];
      if (next.length < PICK_ORDER.length) {
        // 続けて、次の人（またはバディ）が選ぶ
        playReelStop();
        showCharSelect(next);
        return;
      }
      startFromPicks(next);
    });
  });
  el.querySelector("#backChar")?.addEventListener("click", () => {
    el.remove();
    showCharSelect(picks.slice(0, -1));
  });
  el.querySelector("#backMenu")!.addEventListener("click", () => (location.href = location.pathname));
}

/** 全員がキャラを選び終えたら、トーナメントを作って表を出す */
function startFromPicks(picks: CharId[]): void {
  createTournament(picks);
  showBracket();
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
    // スクリーンの前の高いところから降らせて、降ってくるのが見えるようにする
    // （低いところから一瞬で出すと、上の段のコインにまぎれて、降ったことに気づきにくい）
    y: PUSHER_TOP + 2.2,
    z: WALL_Z + COIN_R + 0.1 + Math.random() * Math.max(0.1, front - WALL_Z - COIN_R * 2 - 0.3),
  };
  const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 0.4, Math.random() * Math.PI * 2, 0));
  const body = spawnCoin(pos, rot, { x: 0, y: -2, z: 0 });
  if (body) {
    turnCoins.push(body);
    rushDrop--;
    rushDropTimer = 0.12;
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
    // 勝ったあとのコインシャワーは、間を詰めて一気に降らせる
    payoutTimer = phase === "over" ? 0.045 : 0.12;
  }
}

function stepPhysics(): void {
  // コインラッシュ・ラッシュメダルの間は、プッシャーが速く動く
  const speed = rushLeft > 0 ? RUSH_SPEED : 1;
  rushLeft = Math.max(0, rushLeft - STEP);
  if (slipLeft > 0) {
    slipLeft -= STEP;
    if (slipLeft <= 0) {
      slipLeft = 0;
      setSlippery(false);
    }
  }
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
      // スキルで落とすメダルと、台の滑りやすさ
      medals: (...ids: BonusId[]) => skillMedalQueue.push(...ids),
      slip: (sec = SKILL_SLIP_TIME) => {
        slipLeft = sec;
        setSlippery(true);
      },
      slipState: () => ({ slipLeft, frictions: slipColliders.map((c) => c.friction()), temps: bonusItems.filter((b) => b.temp).length }),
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
      dialogEl.classList.remove("on", "battleResult");
      startMatch(
        membersOf(1).map((i) => fighters[i].char),
        membersOf(0).map((i) => fighters[i].char),
      );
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
    get screen() {
      return screen;
    },
    target: (i: number) => (chosenTarget[Math.max(0, controller())] = i),
    state: () => ({ phase, koBlend, koHold, half, clock, turn: turnNumber(), owner, selectedTarget: selectedTarget(), controller: controller(), turnTarget, drops, maxDrops, combo, turnLeft, phaseTime, quietTime, coins: coins.length, payoutLeft, pendingHits, turnCoins: turnCoins.length, rushLeft, rushDrop }),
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
    drop: () => requestDrop(owner),
    endInput: () => finishInput("end"),
    skill: () => useSkill(owner),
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
// 調整用の自動対戦（?battle&sim=回数）：CPU 同士の総当たりで、キャラの強さを測る
// ---------------------------------------------------------------
/** 1 試合の結果 */
interface SimResult {
  a: CharId; // 左（1P の側）のキャラ
  b: CharId; // 右（CPU の側）のキャラ
  winner: "a" | "b" | "draw";
  how: "ko" | "empty" | "judge" | "timeout"; // 決まり手（K.O.・手持ち 0 枚・15 ターンの判定・時間の打ち切り）
  turns: number; // 終わったときのターン数
  hp: number[]; // 終わったときの HP（[左, 右]）
  hand: number[]; // 終わったときの手持ち
  put: number[]; // 投入した枚数
  won: number[]; // 受け皿に落ちた枚数
  skill: number[]; // スキルを使った回数
  side: number[]; // サイドに落ちた枚数
  maxCombo: number[];
  gameSec: number; // かかったゲーム内の秒数
}

const SIM_MAX_SEC = 3600; // 1 試合がこのゲーム内の秒数を超えたら、打ち切って引き分けにする（止まらないときの保険）
const SIM_SLICE_MS = 60; // 1 回にまとめて進める時間（実時間）。終えたら、ブラウザに処理を返す
const simShard = (() => {
  const m = /^(\d+)\/(\d+)$/.exec(urlParams.get("shard") ?? "");
  return m ? { k: Number(m[1]), m: Math.max(1, Number(m[2])) } : { k: 0, m: 1 };
})();
const simQueue: [CharId, CharId][] = []; // これから行う試合（[左, 右]）
const simResults: SimResult[] = [];
let simTotal = 0;
let simTicks = 0; // いまの試合で進めた物理のステップ数
let simNext = false; // 勝負がついたので、次の試合へ進む
let simStartedAt = 0;
let simPanel: HTMLDivElement;
let simLastDraw = 0;

/** 総当たりの組み合わせを作り、最初の試合を始める */
function startSim(): void {
  const all: [CharId, CharId][] = [];
  for (let r = 0; r < SIM_ROUNDS; r++) {
    for (let i = 0; i < CHAR_IDS.length; i++) {
      for (let j = i + 1; j < CHAR_IDS.length; j++) {
        // 左右（投入機・先手の決め方）の差が出ないよう、入れ替えて 2 試合ずつ行う
        all.push([CHAR_IDS[i], CHAR_IDS[j]], [CHAR_IDS[j], CHAR_IDS[i]]);
      }
    }
  }
  all.forEach((pair, n) => {
    if (n % simShard.m === simShard.k) simQueue.push(pair);
  });
  simTotal = simQueue.length;
  // startMatch の表示（回戦の名前など）に使うので、トーナメントの形だけ作っておく
  createTournament([CHAR_IDS[0]]);
  simPanel = document.createElement("div");
  simPanel.id = "simPanel";
  simPanel.style.cssText =
    "position:fixed;left:8px;top:8px;z-index:50;max-height:calc(100vh - 16px);overflow:auto;padding:10px 12px;" +
    "background:rgba(10,12,24,0.88);color:#e8ecff;font:13px/1.5 monospace;border-radius:8px;white-space:pre";
  document.body.appendChild(simPanel);
  document.body.classList.remove("titleMode");
  simStartedAt = performance.now();
  (window as unknown as { simResults: SimResult[] }).simResults = simResults;
  // 開発中にファイルを保存するとページが読み込み直されるので、保存済みの結果があれば、その続きから行う
  // （試合の順番は毎回同じ。新しく集計し直すときは、localStorage の simResults_k_m を消してから開く）
  try {
    const saved = JSON.parse(localStorage.getItem(`simResults_${simShard.k}_${simShard.m}`) ?? "[]") as SimResult[];
    const n = Math.min(saved.length, simQueue.length);
    simResults.push(...saved.slice(0, n));
    simQueue.splice(0, n);
  } catch {
    // 読めなければ、最初から行う
  }
  simNextMatch();
  simSlice();
}

/** 次の試合を始める（残りがなければ終える） */
function simNextMatch(): void {
  const pair = simQueue.shift();
  if (!pair) {
    phase = "select"; // 物理を止める
    simDraw(true);
    console.log("[sim] 終了", JSON.stringify(simResults));
    return;
  }
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k].fill(0);
  simTicks = 0;
  startMatch([CHARS[pair[1]]], [CHARS[pair[0]]]);
}

/** 勝負がついたときに結果を記録する（endGame から呼ぶ） */
function simRecord(winner: 0 | 1 | 2, reason: string, how?: SimResult["how"]): void {
  const two = (arr: number[]) => [arr[0], arr[1]];
  simResults.push({
    a: fighters[0].char.id,
    b: fighters[1].char.id,
    winner: winner === 0 ? "a" : winner === 1 ? "b" : "draw",
    how: how ?? (reason.includes("K.O.") ? "ko" : reason.includes("手持ち") ? "empty" : "judge"),
    turns: turnNumber(),
    hp: fighters.map((f) => f.hp),
    hand: fighters.map((f) => f.hand),
    put: two(stats.put),
    won: two(stats.won),
    skill: two(stats.skill),
    side: two(stats.side),
    maxCombo: two(stats.maxCombo),
    gameSec: Math.round(simTicks * STEP),
  });
  try {
    localStorage.setItem(`simResults_${simShard.k}_${simShard.m}`, JSON.stringify(simResults));
  } catch {
    // 保存できなくても、集計は画面と window.simResults に残る
  }
  simNext = true;
}

/** 物理と進行を 1 ステップ進める（演出は描かずに進める） */
function simTick(): void {
  updateCpu(STEP);
  updatePhase(STEP);
  stepPhysics();
  launchFallTrails();
  screen.update(STEP, false);
  koHold = Math.max(0, koHold - STEP);
  simTicks++;
  if (phase !== "over" && simTicks * STEP > SIM_MAX_SEC) {
    phase = "over";
    simRecord(2, "", "timeout");
  }
}

/** 実時間で SIM_SLICE_MS だけ進めてから、ブラウザに処理を返す（タブが裏にあっても止まらないよう、MessageChannel でつなぐ） */
const simChannel = new MessageChannel();
simChannel.port1.onmessage = () => simSlice();
function simSlice(): void {
  const until = performance.now() + SIM_SLICE_MS;
  while (performance.now() < until) {
    if (simNext) {
      simNext = false;
      simNextMatch();
    }
    if (phase === "select") break; // すべて終わった
    simTick();
  }
  if (performance.now() - simLastDraw > 1000) simDraw(false);
  if (phase !== "select") simChannel.port2.postMessage(0);
}

/** 進み具合と、キャラごとの集計を表示する（1 秒に 1 回。台の様子も描く） */
function simDraw(done: boolean): void {
  simLastDraw = performance.now();
  if (!done && screen) {
    syncMeshes();
    renderer.render(scene, camera);
  }
  const rows = CHAR_IDS.map((id) => {
    let n = 0, w = 0, d = 0, ko = 0, empty = 0, judge = 0, koLoss = 0, emptyLoss = 0, sk = 0, turns = 0;
    for (const r of simResults) {
      const me = r.a === id ? 0 : r.b === id ? 1 : -1;
      if (me < 0) continue;
      n++;
      turns += r.turns;
      sk += r.skill[me];
      const win = r.winner === (me === 0 ? "a" : "b");
      if (r.winner === "draw") d++;
      else if (win) {
        w++;
        if (r.how === "ko") ko++;
        else if (r.how === "empty") empty++;
        else judge++;
      } else if (r.how === "ko") koLoss++;
      else if (r.how === "empty") emptyLoss++;
    }
    const pct = n ? ((w + d / 2) / n) * 100 : 0;
    return { name: CHARS[id].name, n, w, d, pct, ko, empty, judge, koLoss, emptyLoss, sk: n ? sk / n : 0, turns: n ? turns / n : 0 };
  }).sort((x, y) => y.pct - x.pct);
  const pad = (v: string | number, w: number) => String(v).padStart(w);
  const min = (performance.now() - simStartedAt) / 60000;
  let text = `自動対戦 ${simResults.length} / ${simTotal} 試合（${min.toFixed(1)} 分）${done ? "　完了" : ""}\n`;
  if (!done && fighters) text += `いま：${fighters[0].char.name} 対 ${fighters[1].char.name}　TURN ${turnNumber()}　HP ${fighters[0].hp} / ${fighters[1].hp}　手持ち ${fighters[0].hand} / ${fighters[1].hand}\n`;
  text += `\nキャラ       試合 勝率   勝(KO/手/判) 負(KO/手) 引分 スキル/試合\n`;
  for (const r of rows) {
    text += `${r.name.padEnd(5, "　")} ${pad(r.n, 4)} ${pad(r.pct.toFixed(0), 4)}%  ${pad(r.w, 3)}(${r.ko}/${r.empty}/${r.judge})  ${pad(r.n - r.w - r.d, 3)}(${r.koLoss}/${r.emptyLoss})  ${pad(r.d, 3)}  ${r.sk.toFixed(1)}\n`;
  }
  simPanel.textContent = text;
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

  syncMeshes();
  updateCamera(animDt);
  if (screen) {
    launchFallTrails();
    screen.update(animDt);
    updateUi();
    updateOrderBar(dt);
  }
  updateTouchPad();
  updateBand();
  gainTrails.update(animDt);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

/** 物理の計算結果を、3D の表示（プッシャー・メダル・投入機・コイン）に写す */
function syncMeshes(): void {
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
}

// ?battle&vs=1-2&chars=panda,cat のようにキャラが決まっていれば（「同じキャラでもう一度」のとき）、
// 選択を飛ばしてトーナメント表から始める（キャラはキャラを選ぶ順（PICK_ORDER）に並べる）。
// これまでの ?battle&char=panda、?battle&mode=doubles&char=panda&buddy=cat も読む
const presetPicks = (urlParams.get("chars")?.split(",") ?? [urlParams.get("char"), urlParams.get("buddy")].filter((x) => !!x)) as CharId[];
/** 決まっているキャラが使えるか（人数分そろっていて、同じチームで同じキャラを選んでいない） */
const presetOk =
  presetPicks.length === PICK_ORDER.length &&
  presetPicks.every((id) => CHAR_IDS.includes(id)) &&
  presetPicks.every((id, k) => !presetPicks.some((id2, k2) => k2 !== k && id2 === id && PICK_ORDER[k2] % 2 === PICK_ORDER[k] % 2));
if (SIM) startSim();
else if (DEMO) {
  // デモ：キャラを選ぶ人（とバディ）のキャラを、くじで選ぶ（デモでは、人の番も CPU が動かす）
  createTournament(shuffle([...CHAR_IDS]).slice(0, PICK_ORDER.length));
  showBracket();
} else if (presetOk) {
  createTournament(presetPicks);
  showBracket();
} else showCharSelect();
if (!SIM) requestAnimationFrame(frame);
