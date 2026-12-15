// バトルモードの奥の壁のスクリーン
//
// スロットの代わりに、左に 1P（プレイヤー）のキャラ、右に CPU のキャラを映す。
// ダブルスでは、左に 1P とバディ、右に敵の 2 人を映す（2 人目は、重ならないよう斜め後ろに立たせる）。
// 受け皿にコインが落ちると、そのターンのキャラが狙った相手へ飛びかかって攻撃し、
// ダメージの数字が飛び出して HP のバーが減る。スキルを使ったときは技名を大きく出す。
// キャンバスに描いて、3D のスクリーンに貼るテクスチャとして使う
//
// キャラの番号は battleState.ts の選手の番号と同じ（0：1P、1：敵の 1 人目、2：バディ、3：敵の 2 人目）。
// 偶数が左のチーム、奇数が右のチーム
import * as THREE from "three";
import { type CharDef, type CharId, type Pose, getSprite, SPRITE_W, SPRITE_H } from "./battleChars";

const W = 1024;
const H = 512;
const BASE_SCALE = 6.5; // 動きの幅や光の大きさの基準の拡大率（キャラの実際の大きさは、立ち位置の scale で決める）
const STOP_DIST = 294; // 攻撃で飛び出したときに、相手の手前で止まる距離（拡大率 BASE_SCALE のとき）
const KO_SLOW_TIME = 2.4; // KO のスローモーションの長さ（実際の秒数）
const KO_SLOW_RATE = 0.2; // スローモーションの速さ（ふだんの何倍か）
const KO_TEXT_FADE = [0.6, 0.9];
const FINISHER_HOLD = 0.5; // とどめの攻撃で、カメラがスクリーンへ寄りきるまで待つ秒数（実際の秒数）
const FINISHER_RATE = 0.45; // とどめの攻撃の、当たるまでの動きの速さ（ふだんの何倍か。当たったあとは KO のスローモーション）
const SWAP_DELAY = 1.1; // 手前のキャラが倒れてから、前後を入れ替え始めるまでの時間（KO からの時間）
const SWAP_TIME = 0.7; // 前後を入れ替える動きの長さ
const LIVE_SWAP_ANIM = 1.0; // 同時モードの「交代」で、前後を入れ替える動きの長さ（入れ替わっている 1.5 秒のうちに終える）
const FINISHER_DURATION = 0.6; // とどめの攻撃の長さ（ほかの攻撃が控えていても縮めない） // ダブルスで 1 人目が倒れたときの「K.O.」を消し始める時間と、消し終える時間（KO からの時間）

/** キャラの立ち位置（x：体の中心、feet：足もとの y、scale：ドット絵の拡大率） */
interface Spot {
  x: number;
  feet: number;
  scale: number;
}
// スクリーンの上には文字を出さなくなったので、空いた上の方まで使って、キャラを以前の約 1.25 倍に描く
// シングルス：左右に 1 人ずつ
const SINGLE_SPOTS: Spot[] = [
  { x: 250, feet: 482, scale: 8.2 },
  { x: 774, feet: 482, scale: 8.2 },
];
// ダブルス：1 人目を手前の内側、2 人目を斜め後ろ（外側・少し奥）に立たせる。奥の 2 人は少し小さく描く
const DOUBLE_SPOTS: Spot[] = [
  { x: 350, feet: 490, scale: 6.5 },
  { x: 674, feet: 490, scale: 6.5 },
  { x: 140, feet: 418, scale: 5.7 },
  { x: 884, feet: 418, scale: 5.7 },
];

/** 攻撃の動き（体当たり・パンチ・キック） */
type Motion = "attack" | "punch" | "kick";

/** 攻撃の中身（相手・文字・回避・当たったときの処理）。攻撃の動きを始めるときに決める */
export interface AttackPlan {
  target: number;
  text: string; // ダメージの数字など
  miss: boolean;
  lethal?: boolean; // この攻撃で相手の HP が 0 になるか（とどめの演出を、攻撃の出だしから見せる）
  onImpact: () => void;
}

interface Attack {
  attacker: number;
  motion: Motion;
  finisher: boolean; // この攻撃で KO した（当たったあとはアッパーで突き上げる）
  combo: number;
  prepare: () => AttackPlan | null;
  plan: AttackPlan | null; // 決めた中身（決める前は null）
  hold: number; // とどめの攻撃で、カメラが寄りきるまで動き出さずに待つ残り時間（実際の秒数）
  time: number;
  duration: number;
  hit: boolean; // 当たった瞬間の処理を済ませたか
}

interface FloatText {
  kind?: "spill"; // こぼれたコインの枚数をまとめて数える文字
  lane: string; // 表示する列（同じ列の文字は重ならないよう、古いものを上へ押し上げる）
  x: number;
  y: number;
  text: string;
  count: number; // 同じ文字が続けて出た回数（「×2」のようにまとめて出す）
  color: string;
  size: number;
  pill: boolean; // 文字の後ろに暗い帯を敷くか
  off: number; // 押し上げた量（表示）
  offTarget: number; // 押し上げた量（目標）
  time: number;
  life: number;
}

// 浮かぶ文字の列。キャラの頭の上（お知らせ）と体の上（ダメージ）に分けて、重ならないようにする
const INFO_SIZE = 44; // スクリーンは画面の上で小さく映るので、大きめにする
const INFO_MAX = 2; // お知らせの列に同時に出す数
const DMG_SIZE = 92;
const DMG_MAX = 2; // ダメージの列に同時に出す数（古い方は小さく上へずれて消える）
// 最後にコインが落ちてから、コンボの数を出しておく秒数（コンボが途切れるまでの秒数 COMBO_WINDOW と同じにして、
// 数が出ている間はコンボが続いている、とわかるようにする）
const COMBO_SHOW_TIME = 1.5;

/** こぼれ落ちるコイン（攻撃を受けたキャラから飛び出し、床の下へ落ちていく） */
interface SpillCoin {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  time: number;
}

/** 攻撃が当たった瞬間の光 */
interface Impact {
  x: number;
  y: number;
  big: boolean;
  time: number;
}

/** 勝ったあとの花火の火花 */
interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  time: number;
  life: number;
}

const WIN_MOVE_TIME = 0.8; // 勝ったキャラが、スクリーンの真ん中へ出てくるまでの秒数
const FIREWORK_INTERVAL = 0.55; // 花火を打ち上げる間隔（秒）

interface CutIn {
  side: 0 | 1; // チーム（帯の色と、滑り込む向き）
  title: string;
  sub: string;
  time: number;
}

const landCache = new Map<string, number>();

/**
 * 倒れたキャラ（体の中心を軸に 90° 回したドット絵）を床に着けるために、足もとの位置から下げる量。
 * 回すと、ドット絵の左の端が下になる（左のチームは左に回し、右のチームは左右を反転してから右に回すため）。
 */
function landOffset(id: CharId, variant: boolean, scale: number): number {
  // 下げる量は拡大率に比例するので、拡大率 1 のときの量を覚えておいて掛ける
  // （ダブルスで前後を入れ替えるときは、拡大率が少しずつ変わるため）
  return landOffset1(id, variant) * scale;
}

function landOffset1(id: CharId, variant: boolean): number {
  const key = `${id}:${variant}`;
  const scale = 1;
  let v = landCache.get(key);
  if (v === undefined) {
    const sp = getSprite(id, "lose", variant);
    const data = sp.getContext("2d")!.getImageData(0, 0, sp.width, sp.height).data;
    // 色のある画素のうち、いちばん左の列
    let minX = sp.width;
    for (let y = 0; y < sp.height; y++)
      for (let x = 0; x < minX; x++) if (data[(y * sp.width + x) * 4 + 3] > 0) minX = x;
    const w = SPRITE_W * scale;
    const h = SPRITE_H * scale;
    v = h / 2 - (w / 2 - minX * scale);
    landCache.set(key, v);
  }
  return v;
}

/** キャラの番号からチームを求める（偶数が左、奇数が右） */
function teamOf(i: number): 0 | 1 {
  return (i % 2) as 0 | 1;
}

export class BattleScreen {
  readonly texture: THREE.CanvasTexture;
  /** 描いているキャンバス（スマホでは、画面の帯にも同じ映像を写す） */
  readonly canvas = document.createElement("canvas");
  private readonly g: CanvasRenderingContext2D;
  private readonly n: number; // キャラの人数（2 か 4）
  private readonly doubles: boolean;
  private readonly spots: Spot[];
  private readonly floorY: number; // 床の上端の y
  private readonly infoSize: number;
  private readonly dmgSize: number;
  private readonly hp: number[]; // 表示している HP（なめらかに減らす）
  private readonly hpLag: number[]; // 少し遅れて減る白いバー（減った量がわかるように）
  private readonly hpTarget: number[];
  private readonly maxHp: number[];
  /**
   * 攻撃の順番待ちの列。交互モードは 1 列（1 発ずつ順に演出する）。
   * 同時モード（comboSplit）はチームごとに 2 列にして、両チームの攻撃を同時に演出する
   * （1 列だと、片方のチームの攻撃がまとめて並んだ間は一方的に殴っているように見え、順番待ちも長くなったため）
   */
  private readonly lanes: Attack[][] = [[], []];
  private readonly floats: FloatText[] = [];
  private readonly spillCoins: SpillCoin[] = [];
  private readonly impacts: Impact[] = [];
  private readonly skillTime: number[]; // スキルを使って力をためている残り時間
  private readonly motionBag: Motion[][]; // これから出す攻撃の動き（キャラごと）
  private readonly lastMotion: (Motion | null)[]; // 直前に出した攻撃の動き
  private cutIn: CutIn | null = null;
  private combo: { side: 0 | 1; n: number; time: number } | null = null; // 真ん中に出すコンボの数
  /**
   * コンボの数を、チームごとに、そのチームのキャラの頭の上に小さく出すか（同時モード。両チームのコンボが同時に続くため）。
   * false なら、これまでどおり真ん中に 1 つだけ大きく出す
   */
  comboSplit = false;
  private readonly splitCombos: ({ side: 0 | 1; n: number; time: number } | null)[] = [null, null];
  private readonly hurt: number[]; // ダメージを受けて揺れている残り時間
  private readonly dodge: number[]; // 回避して跳ねている残り時間
  private readonly glow: number[]; // 回復などで光っている残り時間
  private time = 0;
  turn = 1;
  maxTurn = 30;
  owner = -1; // いまのターンのキャラ（-1 ならだれでもない）
  result: -1 | 0 | 1 | 2 = -1; // 勝負の結果（0：左のチームの勝ち、1：右のチームの勝ち、2：引き分け、-1：勝負中）
  celebrate = false; // 勝ったキャラが喜び、負けたキャラがうなだれるか（「YOU WIN」などが出てから）
  message = ""; // 画面の中央に出す短い文字（「あなたのターン」など）
  showVs = true; // 真ん中に「VS」を出すか（試合の始めだけ出す）
  targetMark = -1; // 1P が狙っている相手（頭の上に印を出す。-1 なら出さない）
  private readonly koTime: number[]; // KO してからの時間（スローモーションの中の時間。-1 なら倒れていない）
  private lastKo = -1; // 最後に倒れたキャラ（「K.O.」の文字を出す）
  private finalKo = false; // 勝負が決まる KO があったか（そのあとの攻撃は演出しない）
  private slowLeft = 0; // スローモーションの残り時間（実際の秒数）
  // ダブルスで手前のキャラが倒れ、後ろのキャラが残っているときに、前後の立ち位置を入れ替える進み具合（チームごとに 0〜1）
  private readonly swap = [0, 0];
  /**
   * 前後の立ち位置を、ゲームの側から決めるか（同時モードのダブルス。交代で何度も入れ替わる）。
   * そのときは swapGoal（0：1 人目が前、1：2 人目が前）へ向けて動かし、倒れたら入れ替える仕組みは使わない
   */
  private manualFront = false;
  private readonly swapGoal = [0, 0];
  /** とどめの攻撃が動き出す前に呼ぶ（battleMatch.ts で、カメラをスクリーンへ寄せ始める） */
  onFinisher: ((target: number) => void) | null = null;
  /** 勝ったあとの花火が開いたときに呼ぶ（battleMatch.ts で音を鳴らす） */
  onFirework: (() => void) | null = null;
  private winBlend = 0; // 勝ったキャラが真ん中へ出てくる進み具合（0〜1。「YOU WIN」などが出てから進める）
  private fireworkTimer = 0;
  private readonly sparks: Spark[] = [];

  constructor(private readonly chars: CharDef[]) {
    this.canvas.width = W;
    this.canvas.height = H;
    this.g = this.canvas.getContext("2d")!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.n = chars.length;
    this.doubles = this.n > 2;
    this.spots = this.doubles ? DOUBLE_SPOTS : SINGLE_SPOTS;
    this.floorY = this.doubles ? 392 : 458;
    this.infoSize = this.doubles ? 34 : INFO_SIZE;
    this.dmgSize = this.doubles ? 76 : DMG_SIZE;
    const fill = (v: number) => chars.map(() => v);
    this.maxHp = chars.map((c) => c.maxHp);
    this.hp = chars.map((c) => c.maxHp);
    this.hpLag = chars.map((c) => c.maxHp);
    this.hpTarget = chars.map((c) => c.maxHp);
    this.skillTime = fill(0);
    this.hurt = fill(0);
    this.dodge = fill(0);
    this.glow = fill(0);
    this.koTime = fill(-1);
    this.motionBag = chars.map(() => []);
    this.lastMotion = chars.map(() => null);
  }

  /** HP のバーより下の、キャラを映す部分の上端の y（スマホの帯には、ここから下を写す） */
  get viewTop(): number {
    return this.doubles ? 68 : 54;
  }

  /**
   * 同時モードのダブルスで、そのチームの前に出る選手を決める（second：2 人目を前にするか。instant：動かさずにすぐ置く）。
   * 前の選手が倒れたばかりなら、倒れる演出を見せてから入れ替える
   */
  setFront(team: 0 | 1, second: boolean, instant = false): void {
    this.manualFront = true;
    this.swapGoal[team] = second ? 1 : 0;
    if (instant) this.swap[team] = this.swapGoal[team];
  }

  /** 前後を入れ替える動きの進み具合（0〜1。ゆっくり動き出して、ゆっくり止まる） */
  private swapEase(i: number): number {
    const p = this.doubles ? this.swap[teamOf(i)] : 0;
    return p * p * (3 - 2 * p);
  }

  /**
   * キャラのいまの立ち位置。ダブルスで前後を入れ替えている間は、自分の位置から相手の位置へ少しずつ移す
   * （奥へ下がるほど小さく描く）
   */
  private spot(i: number): Spot {
    let s = this.spots[i];
    const p = this.swapEase(i);
    if (p > 0) {
      const other = this.spots[i < 2 ? i + 2 : i - 2];
      s = {
        x: s.x + (other.x - s.x) * p,
        feet: s.feet + (other.feet - s.feet) * p,
        scale: s.scale + (other.scale - s.scale) * p,
      };
    }
    // 勝負がついて「YOU WIN」などが出たら、勝ったチームの立っているキャラを、スクリーンの真ん中へ大きく出す
    const w = this.winSpot(i);
    if (w) {
      const k = this.winBlend * this.winBlend * (3 - 2 * this.winBlend);
      s = { x: s.x + (w.x - s.x) * k, feet: s.feet + (w.feet - s.feet) * k, scale: s.scale + (w.scale - s.scale) * k };
    }
    return s;
  }

  /** 勝ったキャラが真ん中で立つ位置（勝ったチームの、立っているキャラだけ。ほかは null） */
  private winSpot(i: number): Spot | null {
    if (this.winBlend <= 0 || this.result < 0 || this.result === 2 || teamOf(i) !== this.result || this.koTime[i] >= 0) return null;
    const team = this.chars.map((_, j) => j).filter((j) => teamOf(j) === this.result && this.koTime[j] < 0);
    if (team.length === 1) return { x: W / 2, feet: 486, scale: this.doubles ? 8.0 : 9.6 };
    const k = team.indexOf(i);
    // 2 人なら、1 人目（手前の位置の選手）を左、2 人目を右に並べる
    return { x: W / 2 + (k === 0 ? -130 : 130), feet: 488, scale: 7.2 };
  }

  /** いま奥に立っているか（入れ替えが半分を過ぎたら、立ち位置が逆になったとみなす） */
  private isBack(i: number): boolean {
    return this.doubles && (i >= 2) !== this.swapEase(i) >= 0.5;
  }

  /** キャラの絵の高さ */
  private heightOf(i: number): number {
    return SPRITE_H * this.spot(i).scale;
  }

  /** お知らせの文字の y（頭の上。奥のキャラは、手前のキャラの文字と重ならないよう、さらに上） */
  private infoY(i: number): number {
    const s = this.spot(i);
    return s.feet - this.heightOf(i) - (this.isBack(i) ? 62 : 32);
  }

  /** ダメージの数字の y（体の真ん中あたり） */
  private dmgY(i: number): number {
    return this.spot(i).feet - this.heightOf(i) * 0.55;
  }

  /** HP を設定する（表示はなめらかに追いかける） */
  setHp(side: number, hp: number): void {
    if (hp > this.hpTarget[side]) this.glow[side] = 0.6;
    this.hpTarget[side] = hp;
  }

  /** 演出の途中か（攻撃の順番待ちが残っているか） */
  get busy(): boolean {
    return this.lanes.some((l) => l.length > 0);
  }

  /** 攻撃を並べる列（同時モードはチームごと） */
  private laneOf(attacker: number): Attack[] {
    return this.lanes[this.comboSplit ? teamOf(attacker) : 0];
  }

  /** いま動いている攻撃（各列の先頭のうち、中身が決まったもの） */
  private activeAttacks(): Attack[] {
    return this.lanes.map((l) => l[0]).filter((a): a is Attack => !!a && !!a.plan);
  }

  /** その選手がいま出している攻撃（なければ undefined） */
  private attackBy(i: number): Attack | undefined {
    return this.activeAttacks().find((a) => a.attacker === i);
  }

  /**
   * 真ん中にコンボの数を出す（コインが受け皿に落ちて数えた瞬間に呼ぶ）。
   * 攻撃の演出は順番待ちで遅れて再生されるので、当たった瞬間ではなく、数えた瞬間に出して、台の上の動きと数を合わせる。
   * 2 未満（コンボが途切れて数え直した）ときは、前の数をすぐに消す
   */
  showCombo(side: 0 | 1, n: number): void {
    if (this.comboSplit) {
      this.splitCombos[side] = n >= 2 ? { side, n, time: 0 } : null;
      return;
    }
    this.combo = n >= 2 ? { side, n, time: 0 } : null;
  }

  /**
   * 攻撃の演出を順番待ちに加える。
   * 動きを始めるときに prepare を呼んで、相手とダメージを決める（null を返したら、その攻撃は取りやめる）。
   * 当たった瞬間に、決めた中身の onImpact が呼ばれる（そこで HP を減らす）
   */
  attack(attacker: number, combo: number, prepare: () => AttackPlan | null, motion?: Motion): void {
    // 勝負がついたあとに届いた攻撃は、演出しない（勝ったキャラが喜ぶ場面を邪魔しない）
    if (this.finalKo || this.result >= 0) return;
    // 動きを指定しなければ、体当たり・パンチ・キックを順に織り交ぜる
    const m = motion ?? this.nextMotion(attacker);
    this.laneOf(attacker).push({ attacker, motion: m, finisher: false, combo, prepare, plan: null, hold: 0, time: 0, duration: 0, hit: false });
  }

  /**
   * 次の攻撃の動き。体当たり・パンチ・キックの 3 つを袋に入れて混ぜ、順に取り出す
   * （3 回ごとに 3 つとも必ず出る。袋を入れ替えるときも、直前と同じ動きが続かないようにする）
   */
  private nextMotion(side: number): Motion {
    const bag = this.motionBag[side];
    if (bag.length === 0) {
      const all: Motion[] = ["attack", "punch", "kick"];
      for (let i = all.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [all[i], all[j]] = [all[j], all[i]];
      }
      if (all[0] === this.lastMotion[side]) [all[0], all[1]] = [all[1], all[0]];
      bag.push(...all);
    }
    const m = bag.shift()!;
    this.lastMotion[side] = m;
    return m;
  }

  /** スキルを使ったときの、力をためる動き */
  skillPose(side: number): void {
    this.skillTime[side] = 1.4;
  }

  /** 攻撃を受けたキャラから、コインがこぼれ落ちる（「コイン −○」と出し、コインが床の下へ落ちていく） */
  spill(side: number, n: number): void {
    const s = this.spot(side);
    const x0 = s.x;
    const y0 = s.feet - this.heightOf(side) / 2;
    const away = teamOf(side) === 0 ? -1 : 1; // 攻撃してきた相手と反対の方へ飛ぶ
    for (let i = 0; i < n * 3; i++) {
      this.spillCoins.push({
        x: x0 + (Math.random() - 0.5) * 60,
        y: y0 + (Math.random() - 0.5) * 60,
        vx: away * (60 + Math.random() * 160) + (Math.random() - 0.5) * 80,
        vy: -260 - Math.random() * 200,
        spin: Math.random() * Math.PI,
        time: 0,
      });
    }
    // 「コイン −○」は、続けてこぼれた分をまとめて数える
    const live = this.floats.find((f) => f.kind === "spill" && f.lane === `info${side}` && f.time < f.life * 0.8);
    if (live) {
      live.count += n;
      live.time = Math.min(live.time, 0.12);
    } else {
      this.pushFloat(`info${side}`, s.x, this.infoY(side), "コイン", "#ff8060", this.infoSize, true, 1.5, INFO_MAX);
      const f = this.floats[this.floats.length - 1];
      f.kind = "spill";
      f.count = n;
    }
  }

  /** キャラの上に文字を浮かべる（回復の数字など） */
  popText(side: number, text: string, color: string, size = INFO_SIZE): void {
    const sz = Math.max(this.infoSize - 6, Math.min(size, this.infoSize));
    this.pushFloat(`info${side}`, this.spot(side).x, this.infoY(side), text, color, sz, true, 1.5, INFO_MAX);
  }

  /**
   * 列に文字を加える。同じ列の古い文字は上へ押し上げ、多すぎるものは早めに消す。
   * 直前と同じ文字なら、新しく出さずに「×2」のように数をまとめる
   */
  private pushFloat(lane: string, x: number, y: number, text: string, color: string, size: number, pill: boolean, life: number, max: number): void {
    const live = this.floats.filter((f) => f.lane === lane && f.time < f.life * 0.8);
    const last = live[live.length - 1];
    if (pill && last && last.text === text) {
      last.count++;
      last.time = Math.min(last.time, 0.12);
      return;
    }
    const gap = size * (pill ? 1.3 : 0.6);
    for (const f of live) f.offTarget += gap;
    // 多すぎる分は、古いものから早めに消す
    for (let i = 0; i < live.length - (max - 1); i++) live[i].time = Math.max(live[i].time, live[i].life * 0.8);
    this.floats.push({ lane, x, y, text, count: 1, color, size, pill, off: 0, offTarget: 0, time: 0, life });
  }

  /** 光らせる（回復やバフのとき） */
  flash(side: number): void {
    this.glow[side] = 0.8;
  }

  /** スキルの技名を大きく出す（帯の色は、使ったキャラのチームの色） */
  showCutIn(side: number, title: string, sub: string): void {
    this.cutIn = { side: teamOf(side), title, sub, time: 0 };
  }

  /** キャラの体の中心の、スクリーン上の位置（0〜1。光の軌跡の目的地に使う） */
  charUV(side: number): { u: number; v: number } {
    const s = this.spot(side);
    return { u: s.x / W, v: (s.feet - this.heightOf(side) / 2) / H };
  }

  /**
   * HP が 0 になった瞬間の演出を始める。しばらくスローモーションになり、
   * 倒れたキャラが吹き飛び、「K.O.」の文字が出る
   * @param final 勝負が決まる KO か（ダブルスで 1 人目が倒れたときは false。試合は続く）
   */
  ko(side: number, final: boolean): void {
    this.koTime[side] = 0;
    this.lastKo = side;
    this.slowLeft = KO_SLOW_TIME;
    // 勝負がついたので、今の 1 発のあとに控えている攻撃は取りやめる
    // （試合が続くときは残す。控えている攻撃は、動き始めるときにまだ戦える相手を狙い直す）
    if (final) {
      this.finalKo = true;
      for (const l of this.lanes) l.splice(1);
    }
    // とどめの 1 発は、当たったあとアッパーで突き上げる
    const a = this.activeAttacks().find((x) => x.plan!.target === side);
    if (a) {
      a.finisher = true;
      this.impacts.push({ x: this.spot(side).x, y: this.spot(side).feet - 200 * (this.spot(side).scale / BASE_SCALE), big: true, time: 0 });
    }
  }

  /** KO の演出の途中か（スローモーションの間） */
  get slowMotion(): boolean {
    return this.slowLeft > 0;
  }

  /**
   * 演出を進めて描き直す（毎フレーム）
   * @param draw 描くか（調整用の自動対戦では、描かずに進めるだけにして速くする）
   */
  update(realDt: number, draw = true): void {
    // KO の直後はスローモーションにする
    const dt = this.slowLeft > 0 ? realDt * KO_SLOW_RATE : realDt;
    this.slowLeft = Math.max(0, this.slowLeft - realDt);
    for (let i = 0; i < this.n; i++) if (this.koTime[i] >= 0) this.koTime[i] += dt;
    this.updateCelebration(dt);
    // ダブルスで手前のキャラが倒れ、後ろのキャラが残っていたら、倒れ終わったあとで前後を入れ替える
    // （後ろのキャラが前へ出て、倒れたキャラは奥へ下がる。いったん始めたら最後まで動かす）
    if (this.doubles && this.manualFront) {
      for (const t of [0, 1]) {
        const goal = this.swapGoal[t];
        if (this.swap[t] === goal) continue;
        // いま前にいる選手が倒れたばかりなら、倒れる演出が終わるまで待つ
        const front = this.swap[t] < 0.5 ? t : t + 2;
        if (this.koTime[front] >= 0 && this.koTime[front] < SWAP_DELAY) continue;
        const step = dt / LIVE_SWAP_ANIM;
        this.swap[t] = goal > this.swap[t] ? Math.min(goal, this.swap[t] + step) : Math.max(goal, this.swap[t] - step);
      }
    } else if (this.doubles) {
      for (const t of [0, 1]) {
        const start = this.koTime[t] >= SWAP_DELAY && this.koTime[t + 2] < 0;
        if (this.swap[t] > 0 || start) this.swap[t] = Math.min(1, this.swap[t] + dt / SWAP_TIME);
      }
    }
    this.time += dt;
    for (let i = 0; i < this.n; i++) {
      // 表示する HP を目標へ近づける。白いバーは少し遅れて追いかける
      const d = this.hpTarget[i] - this.hp[i];
      this.hp[i] += d * Math.min(1, dt * 10);
      if (Math.abs(this.hpTarget[i] - this.hp[i]) < 0.3) this.hp[i] = this.hpTarget[i];
      if (this.hpLag[i] < this.hp[i]) this.hpLag[i] = this.hp[i];
      else this.hpLag[i] = Math.max(this.hp[i], this.hpLag[i] - dt * this.maxHp[i] * 0.25);
      this.hurt[i] = Math.max(0, this.hurt[i] - dt);
      this.skillTime[i] = Math.max(0, this.skillTime[i] - dt);
      this.dodge[i] = Math.max(0, this.dodge[i] - dt);
      this.glow[i] = Math.max(0, this.glow[i] - dt);
    }
    // 先頭の攻撃の中身（相手とダメージ）を決める。相手がいなければ取りやめて、次の攻撃へ
    for (const lane of this.lanes) {
      while (lane.length > 0 && !lane[0].plan) {
        const head = lane[0];
        const plan = head.prepare();
        if (!plan) {
          lane.shift();
          continue;
        }
        head.plan = plan;
        if (plan.lethal && !plan.miss) {
          // とどめの攻撃：カメラがスクリーンへ寄りきるまで構えて待ち、ゆっくり飛び込んでからアッパーで突き上げる
          // （当たる前からとどめとわかっているので、アッパーの出だしをカメラが寄った状態で見せられる）
          head.finisher = true;
          head.motion = "punch";
          head.hold = FINISHER_HOLD;
          head.duration = FINISHER_DURATION;
          this.onFinisher?.(plan.target);
        }
      }
    }
    // 各列の先頭の攻撃を進める。順番待ちが多いときは速く進めて、ため込みすぎないようにする。
    // とどめの攻撃が動いている間は、ほかの列の攻撃は止めて待つ（とどめの演出を邪魔しない）
    const finishing = this.activeAttacks().some((x) => x.finisher && !x.hit);
    for (const lane of this.lanes) {
      const a = lane[0];
      if (!a || !a.plan) continue;
      if (finishing && !(a.finisher && !a.hit)) continue;
      const p = a.plan;
      if (a.duration === 0) a.duration = Math.max(0.2, 0.55 / (1 + 0.3 * (lane.length - 1)));
      if (a.hold > 0) a.hold = Math.max(0, a.hold - realDt);
      // とどめの攻撃は、当たるまで少しゆっくり動かす（当たったあとは KO のスローモーション）
      else a.time += a.finisher && !a.hit && this.slowLeft <= 0 ? realDt * FINISHER_RATE : dt;
      if (!a.hit && a.time >= a.duration * 0.5) {
        a.hit = true;
        const def = p.target;
        const ds = this.spot(def);
        const k = ds.scale / BASE_SCALE;
        if (p.miss) {
          this.dodge[def] = 0.45;
          this.pushFloat(`dmg${def}`, ds.x, this.dmgY(def), "MISS!", "#70e8ff", this.dmgSize * 0.8, false, 1.0, DMG_MAX);
        } else {
          this.hurt[def] = 0.35;
          const dir = teamOf(def) === 0 ? 1 : -1;
          this.impacts.push({ x: ds.x + dir * 40 * k, y: ds.feet - (a.motion === "kick" ? 150 : 190) * k, big: false, time: 0 });
          this.pushFloat(`dmg${def}`, ds.x, this.dmgY(def), p.text, "#ffe040", this.dmgSize, false, 1.1, DMG_MAX);
        }
        p.onImpact();
      }
      if (a.time >= a.duration) lane.shift();
    }
    for (let i = this.floats.length - 1; i >= 0; i--) {
      const f = this.floats[i];
      f.time += dt;
      f.off += (f.offTarget - f.off) * Math.min(1, dt * 14);
      if (f.time >= f.life) this.floats.splice(i, 1);
    }
    for (let i = this.spillCoins.length - 1; i >= 0; i--) {
      const c = this.spillCoins[i];
      c.time += dt;
      c.vy += 900 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.spin += dt * 14;
      if (c.y > H + 30) this.spillCoins.splice(i, 1);
    }
    for (let i = this.impacts.length - 1; i >= 0; i--) {
      this.impacts[i].time += dt;
      if (this.impacts[i].time > (this.impacts[i].big ? 0.5 : 0.25)) this.impacts.splice(i, 1);
    }
    if (this.combo) {
      this.combo.time += dt;
      if (this.combo.time > COMBO_SHOW_TIME) this.combo = null;
    }
    for (let k = 0; k < 2; k++) {
      const c = this.splitCombos[k];
      if (!c) continue;
      c.time += dt;
      if (c.time > COMBO_SHOW_TIME) this.splitCombos[k] = null;
    }
    if (this.cutIn) {
      this.cutIn.time += dt;
      if (this.cutIn.time > 1.8) this.cutIn = null;
    }
    if (!draw) return;
    this.draw();
    this.texture.needsUpdate = true;
  }

  /** 勝ったあとの演出（真ん中へ出る動きと、花火）を進める */
  private updateCelebration(dt: number): void {
    const winning = this.celebrate && (this.result === 0 || this.result === 1);
    if (!winning) return;
    this.winBlend = Math.min(1, this.winBlend + dt / WIN_MOVE_TIME);
    this.fireworkTimer -= dt;
    if (this.fireworkTimer <= 0) {
      this.fireworkTimer = FIREWORK_INTERVAL * (0.7 + Math.random() * 0.6);
      this.launchFirework();
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i];
      p.time += dt;
      p.vy += 160 * dt;
      p.vx *= 1 - 1.2 * dt;
      p.vy *= 1 - 1.2 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.time >= p.life) this.sparks.splice(i, 1);
    }
  }

  /** 花火を 1 つ開く（スクリーンの上の方のどこかで、丸く火花が散る） */
  private launchFirework(): void {
    const palettes = this.result === 0 ? ["#ffd75a", "#ff8040", "#fff0a0", "#ff5070"] : ["#7fdcff", "#a070ff", "#e0f8ff", "#40a0ff"];
    const color = palettes[Math.floor(Math.random() * palettes.length)];
    const x = 120 + Math.random() * (W - 240);
    const y = 110 + Math.random() * 140;
    const n = 36;
    const speed = 180 + Math.random() * 80;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.1;
      const v = speed * (0.85 + Math.random() * 0.3);
      this.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, color, time: 0, life: 0.9 + Math.random() * 0.4 });
    }
    this.onFirework?.();
  }

  /** 勝ったキャラの後ろから広がる光の筋（ゆっくり回る） */
  private drawWinRays(): void {
    if (this.winBlend <= 0) return;
    const g = this.g;
    const cx = W / 2;
    const cy = 300;
    const color = this.result === 0 ? "255, 215, 90" : "120, 210, 255";
    g.save();
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = 0.5 * this.winBlend;
    const n = 14;
    const rot = this.time * 0.35;
    for (let k = 0; k < n; k++) {
      const a = rot + (k / n) * Math.PI * 2;
      const grad = g.createRadialGradient(cx, cy, 20, cx, cy, 620);
      grad.addColorStop(0, `rgba(${color}, 0.55)`);
      grad.addColorStop(1, `rgba(${color}, 0)`);
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(cx, cy);
      g.arc(cx, cy, 640, a - 0.09, a + 0.09);
      g.closePath();
      g.fill();
    }
    g.restore();
  }

  /** 花火の火花 */
  private drawSparks(): void {
    if (this.sparks.length === 0) return;
    const g = this.g;
    g.save();
    g.globalCompositeOperation = "lighter";
    for (const p of this.sparks) {
      const k = p.time / p.life;
      g.globalAlpha = 1 - k;
      g.fillStyle = p.color;
      g.beginPath();
      g.arc(p.x, p.y, 5 * (1 - k * 0.6), 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  /** 「K.O.」の文字の濃さ（0 なら出さない）。勝負が決まった KO は出したまま、ダブルスの 1 人目はしばらくして消す */
  private koTextAlpha(): number {
    if (this.lastKo < 0) return 0;
    const t = this.koTime[this.lastKo];
    if (t < 0.15) return 0;
    const k = Math.min(1, (t - 0.15) / 0.15);
    // 勝負が決まった KO の文字は出したままにし、勝ったキャラが真ん中へ出てくるのに合わせて消す
    if (this.finalKo) return k * (1 - this.winBlend);
    const [a, b] = KO_TEXT_FADE;
    return k * Math.max(0, Math.min(1, (b - t) / (b - a)));
  }

  private draw(): void {
    const g = this.g;
    // 背景：夜空の闘技場
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#141040");
    sky.addColorStop(0.7, "#3a2068");
    sky.addColorStop(1, "#5a2858");
    g.fillStyle = sky;
    g.fillRect(0, 0, W, H);
    // 星
    g.fillStyle = "rgba(255, 255, 255, 0.7)";
    for (let i = 0; i < 40; i++) {
      const x = (i * 211) % W;
      const y = 90 + ((i * 97) % (this.floorY - 140));
      const tw = 0.5 + 0.5 * Math.sin(this.time * 2 + i);
      g.globalAlpha = 0.3 + 0.6 * tw;
      g.fillRect(x, y, 3, 3);
    }
    g.globalAlpha = 1;
    // 床
    const floor = g.createLinearGradient(0, this.floorY - 10, 0, H);
    floor.addColorStop(0, "#6a3a2a");
    floor.addColorStop(1, "#2a1410");
    g.fillStyle = floor;
    g.fillRect(0, this.floorY, W, H - this.floorY);
    g.fillStyle = "rgba(255, 220, 160, 0.25)";
    g.fillRect(0, this.floorY, W, 4);

    // ターンのキャラの足もとを光らせる
    if (this.owner >= 0 && this.result < 0) {
      const s = this.spot(this.owner);
      const k = s.scale / BASE_SCALE;
      const r = g.createRadialGradient(s.x, s.feet, 10, s.x, s.feet, 170 * k);
      const a = 0.45 + 0.2 * Math.sin(this.time * 6);
      r.addColorStop(0, `rgba(255, 220, 80, ${a})`);
      r.addColorStop(1, "rgba(255, 220, 80, 0)");
      g.fillStyle = r;
      g.fillRect(s.x - 180 * k, s.feet - 80 * k, 360 * k, 120 * k);
    }

    // キャラ：奥のキャラから描く。攻撃しているキャラは、飛び出す動きに合わせて奥行きも相手の方へ移す。
    // ダブルスで後ろのキャラが攻撃するときは、手前のキャラの後ろを通り、当たる瞬間は相手より手前に描く
    const attackers = this.activeAttacks().map((x) => x.attacker);
    const order = this.chars.map((_, i) => i).sort((a, b) => {
      const d = this.drawDepth(a) - this.drawDepth(b);
      if (d !== 0) return d;
      if (attackers.includes(a)) return 1;
      if (attackers.includes(b)) return -1;
      return 0;
    });
    this.drawWinRays();
    for (const i of order) {
      // 勝ったあとは、負けたチームのキャラを暗くして、勝ったキャラを目立たせる
      const dim = this.winBlend > 0 && teamOf(i) !== this.result;
      g.globalAlpha = dim ? 1 - 0.55 * this.winBlend : 1;
      this.drawChar(i);
      g.globalAlpha = 1;
    }
    this.drawSparks();
    this.drawTargetMark();
    this.drawImpacts();
    this.drawSpillCoins();

    // HP のバーと名前
    for (let i = 0; i < this.n; i++) this.drawHpBar(i);

    // 真ん中：VS（ターン数は画面上の時計の横に出すので、スクリーンには出さない）
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = "900 80px Arial Black, Arial, sans-serif";
    g.fillStyle = "rgba(255, 210, 80, 0.9)";
    g.strokeStyle = "#3a1000";
    g.lineWidth = 6;
    if (this.koTextAlpha() <= 0) {
      if (this.comboSplit) {
        for (const c of this.splitCombos) if (c) this.drawCombo(c, true);
      }
      if (this.combo) this.drawCombo(this.combo);
      else if (this.showVs) {
        g.strokeText("VS", W / 2, 250);
        g.fillText("VS", W / 2, 250);
      }
    }

    // 浮かぶ文字（ダメージの数字を先に描き、お知らせを上に重ねる）
    for (const f of this.floats) if (!f.pill) this.drawFloat(f);
    for (const f of this.floats) if (f.pill) this.drawFloat(f);
    g.globalAlpha = 1;

    // 画面中央の文字（「あなたのターン」など）
    if (this.message) {
      g.fillStyle = "rgba(0, 0, 0, 0.55)";
      g.fillRect(0, 300, W, 90);
      g.font = `900 ${this.doubles ? 46 : 54}px sans-serif`;
      g.fillStyle = "#ffffff";
      g.fillText(this.message, W / 2, 346);
    }

    // スキルの技名
    if (this.cutIn) this.drawCutIn(this.cutIn);

    // KO の瞬間：画面を白く光らせ、「K.O.」の文字を大きく出す
    if (this.lastKo >= 0) {
      const t = this.koTime[this.lastKo];
      if (t < 0.12) {
        g.fillStyle = `rgba(255, 255, 255, ${0.8 * (1 - t / 0.12)})`;
        g.fillRect(0, 0, W, H);
      }
      const alpha = this.koTextAlpha();
      if (alpha > 0) {
        const k = Math.min(1, (t - 0.15) / 0.15);
        const size = Math.round(150 * (1.8 - 0.8 * k));
        g.save();
        g.globalAlpha = alpha;
        g.font = `900 ${size}px Arial Black, Arial, sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.lineWidth = 14;
        g.strokeStyle = "#400000";
        g.strokeText("K.O.", W / 2, 250);
        const grad = g.createLinearGradient(0, 180, 0, 320);
        grad.addColorStop(0, "#fff080");
        grad.addColorStop(1, "#ff3020");
        g.fillStyle = grad;
        g.fillText("K.O.", W / 2, 250);
        g.restore();
      }
    }
  }

  /** 1P が狙っている相手の頭の上に、赤い印（▼）を出す */
  private drawTargetMark(): void {
    const i = this.targetMark;
    if (i < 0 || i >= this.n || this.koTime[i] >= 0 || this.result >= 0) return;
    const g = this.g;
    const s = this.spot(i);
    const y = s.feet - this.heightOf(i) - 10 + Math.sin(this.time * 6) * 5;
    g.save();
    g.fillStyle = "#ff3040";
    g.strokeStyle = "#ffffff";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(s.x - 16, y - 22);
    g.lineTo(s.x + 16, y - 22);
    g.lineTo(s.x, y);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
  }

  /** 浮かぶ文字を 1 つ描く */
  private drawFloat(f: FloatText): void {
    const g = this.g;
    const k = f.time / f.life;
    const pop = k < 0.1 ? 0.6 + (k / 0.1) * 0.55 : 1.15 - Math.min(0.15, (k - 0.1) * 0.6);
    const alpha = k > 0.75 ? 1 - (k - 0.75) / 0.25 : 1;
    // 押し上げられた古いダメージの数字は、小さくして新しい数字を目立たせる
    const shrink = !f.pill && f.offTarget > 0 ? 0.65 : 1;
    const size = Math.round(f.size * pop * shrink);
    const y = f.y - f.off - k * 16;
    const text = f.kind === "spill" ? `${f.text} −${f.count}` : f.count > 1 ? `${f.text} ×${f.count}` : f.text;
    g.save();
    g.globalAlpha = alpha;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = f.pill ? `900 ${size}px sans-serif` : `900 ${size}px Arial Black, Arial, sans-serif`;
    // 画面の外にはみ出さないよう、横の位置を内側へ寄せる
    const tw = g.measureText(text).width;
    const x = Math.min(W - 12 - tw / 2, Math.max(12 + tw / 2, f.x));
    if (f.pill) {
      // お知らせは、暗い帯の上に出して、背景やキャラに埋もれないようにする
      const ph = size * 1.3;
      g.fillStyle = "rgba(10, 4, 24, 0.78)";
      g.beginPath();
      g.roundRect(x - tw / 2 - 16, y - ph / 2, tw + 32, ph, ph / 2);
      g.fill();
      g.strokeStyle = f.color;
      g.lineWidth = 3;
      g.stroke();
      g.fillStyle = f.color;
      g.fillText(text, x, y + 1);
    } else {
      g.lineJoin = "round";
      g.lineWidth = 12;
      g.strokeStyle = "#200810";
      g.strokeText(text, x, y);
      g.fillStyle = f.color;
      g.fillText(text, x, y);
    }
    g.restore();
  }

  /** 真ん中（VS の位置）にコンボの数を大きく出す。コインが落ちて数が増えるたびに弾む */
  private drawCombo(c: { side: 0 | 1; n: number; time: number }, split = false): void {
    const g = this.g;
    const k = c.time;
    const pop = k < 0.12 ? 1.35 - (k / 0.12) * 0.35 : 1;
    const alpha = k > COMBO_SHOW_TIME - 0.4 ? (COMBO_SHOW_TIME - k) / 0.4 : 1;
    const big = c.n >= 10;
    g.save();
    g.globalAlpha = Math.max(0, alpha);
    // チームごとに出すときは、そのチームのキャラの頭の上に、真ん中に出すときの 6 割ほどの大きさで出す
    if (split) g.translate(this.spots[c.side].x, 132);
    else g.translate(W / 2, 236);
    g.scale(pop * (split ? 0.6 : 1), pop * (split ? 0.6 : 1));
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineJoin = "round";
    g.font = `900 ${big ? 104 : 92}px Arial Black, Arial, sans-serif`;
    g.lineWidth = 12;
    g.strokeStyle = "#2a0800";
    g.strokeText(String(c.n), 0, 0);
    const grad = g.createLinearGradient(0, -50, 0, 50);
    if (c.side === 0) {
      grad.addColorStop(0, "#fff6a0");
      grad.addColorStop(1, big ? "#ff4020" : "#ff9a20");
    } else {
      grad.addColorStop(0, "#e0f8ff");
      grad.addColorStop(1, big ? "#a040ff" : "#30a0ff");
    }
    g.fillStyle = grad;
    g.fillText(String(c.n), 0, 0);
    g.font = "900 36px Arial Black, Arial, sans-serif";
    g.lineWidth = 8;
    g.strokeText("COMBO!", 0, 64);
    g.fillStyle = "#ffffff";
    g.fillText("COMBO!", 0, 64);
    g.restore();
  }

  /** 重ねて描く順番を決める奥行き（大きいほど手前）。攻撃中のキャラは、相手の奥行きへ近づいていく */
  private drawDepth(i: number): number {
    const spot = this.spot(i);
    const a = this.attackBy(i);
    if (!a || !a.plan || a.attacker !== i || a.duration <= 0 || this.koTime[i] >= 0) return spot.feet;
    const ts = this.spot(a.plan.target);
    const s = Math.sin(Math.PI * Math.min(1, a.time / a.duration));
    return spot.feet + (ts.feet - spot.feet) * s;
  }

  private drawChar(i: number): void {
    const g = this.g;
    const c = this.chars[i];
    const spot = this.spot(i);
    const team = teamOf(i);
    const dir = team === 0 ? 1 : -1; // 相手のいる向き
    const k = spot.scale / BASE_SCALE; // シングルスの大きさに対する比（動きの幅もこれに合わせる）
    let x = spot.x;
    let y = spot.feet;
    let pose: Pose = "idle";
    // 攻撃中なら相手の方へ飛び出す
    const a = this.attackBy(i);
    let spin = 0; // 吹き飛ぶときの回転
    const ko = this.koTime[i];
    if (ko >= 0) {
      // 吹き飛んで回転しながら落ち、床に横たわる。
      // 横に倒すと体の中心が床から浮くので、ドット絵の下になる側の端が床に着く高さまで下げる
      const t = Math.min(1, ko / 0.55);
      const lie = landOffset(c.id, c.variant, spot.scale);
      // ダブルスで前後を入れ替えるときは、吹き飛んだ分を少しずつ戻して、奥の立ち位置にきちんと横たわらせる
      x -= dir * 170 * k * t * (1 - this.swapEase(i));
      y += lie * t - 160 * k * Math.sin(Math.PI * t);
      // 1 回転と 1/4 回って、横向きで止まる
      spin = -dir * t * Math.PI * 2.5;
      pose = "hurt";
      if (t >= 1) {
        pose = "lose";
        // 床に着いたときに小さく跳ねる
        const b = (ko - 0.55) / 0.3;
        if (b < 1) y -= 22 * k * Math.sin(Math.PI * b);
      }
    } else if (a && a.plan && a.attacker === i && a.duration > 0) {
      // 狙った相手の手前まで、相手の方（ダブルスでは斜めにも）へ飛び出す
      const ts = this.spot(a.plan.target);
      const dx = ts.x - spot.x;
      const stop = STOP_DIST * ((spot.scale + ts.scale) / 2 / BASE_SCALE);
      let reach = Math.abs(dx) > stop ? (Math.abs(dx) - stop) / Math.abs(dx) : 0;
      // 相手も同時にこちらへ飛び出しているときは（同時モードの殴り合い）、半分だけ出て、真ん中でぶつかり合う
      if (this.attackBy(a.plan.target)?.plan?.target === i) reach *= 0.5;
      const lx = dx * reach;
      const ly = (ts.feet - spot.feet) * reach;
      const p = Math.min(1, a.time / a.duration);
      const s = Math.sin(Math.PI * p);
      y += ly * s;
      if (a.finisher && a.hit) {
        // とどめ：アッパーで突き上げながら跳び上がり、元の位置へ戻る
        x += lx * s;
        y -= 90 * k * s; // キャラを大きく描くので、跳び上がっても頭がスクリーンの上にはみ出ない高さにする
        pose = "upper";
      } else if (a.motion === "punch") {
        x += lx * 0.95 * s;
        y -= 12 * k * s;
        pose = "punch";
      } else if (a.motion === "kick") {
        // 跳び蹴り
        x += lx * 0.85 * s;
        y -= 80 * k * s;
        pose = "kick";
      } else {
        x += lx * s;
        y -= 40 * k * s;
        pose = "attack";
      }
    } else if (this.skillTime[i] > 0) {
      // スキル：両腕を広げて力をため、小さく震える
      pose = "skill";
      x += Math.sin(this.time * 70) * 3;
    } else if (this.hurt[i] > 0) {
      pose = "hurt";
      x += Math.sin(this.hurt[i] * 80) * 10 - dir * 20 * k * (this.hurt[i] / 0.35);
    } else if (this.dodge[i] > 0) {
      // 後ろへ跳んでかわす
      const t = 1 - this.dodge[i] / 0.45;
      x -= dir * 90 * k * Math.sin(Math.PI * t);
      y -= 70 * k * Math.sin(Math.PI * t);
    } else {
      // ふだんは小さく上下に揺れる
      y += Math.round(Math.sin(this.time * 3 + i * 1.7) * 3);
    }
    // 前後を入れ替えて前へ出るキャラは、小さく跳ねながら移る
    const sw = this.doubles ? this.swap[team] : 0;
    if (ko < 0 && sw > 0 && sw < 1) y -= Math.sin(Math.PI * sw) * 30 * k;
    // 勝負がついても、攻撃の途中は動きを続ける。喜ぶ・うなだれるのは「YOU WIN」などが出てから
    const attacking = a && a.attacker === i;
    if (this.result >= 0 && ko < 0 && !attacking) {
      if (this.result === 2 || !this.celebrate) pose = "idle";
      else pose = this.result === team ? "win" : "lose";
      if (pose === "win") y -= Math.abs(Math.sin(this.time * 6 + i)) * 30 * k;
    }
    const w = SPRITE_W * spot.scale;
    const h = SPRITE_H * spot.scale;
    // 影
    g.fillStyle = "rgba(0, 0, 0, 0.35)";
    g.beginPath();
    g.ellipse(x, spot.feet + 4, w * 0.35, 14 * k, 0, 0, Math.PI * 2);
    g.fill();
    if (pose === "skill") {
      // 力をためているときのオーラ
      g.save();
      g.globalCompositeOperation = "lighter";
      const pulse = 0.6 + 0.4 * Math.sin(this.time * 18);
      const r = g.createRadialGradient(x, y - h / 2, 20, x, y - h / 2, w * 0.95);
      r.addColorStop(0, `rgba(255, 220, 90, ${0.55 * pulse})`);
      r.addColorStop(1, "rgba(255, 120, 30, 0)");
      g.fillStyle = r;
      g.fillRect(x - w, y - h - 60, w * 2, h + 100);
      g.restore();
    }
    g.save();
    g.imageSmoothingEnabled = false;
    g.translate(Math.round(x), Math.round(y - h));
    // 右のチームは左を向くよう、左右を反転する（キャラの中心を軸に反転するので、位置は変わらない）
    if (spin !== 0) {
      // 体の中心を軸に回す
      g.translate(0, h / 2);
      g.rotate(spin);
      g.translate(0, -h / 2);
    }
    if (team === 1) g.scale(-1, 1);
    g.drawImage(getSprite(c.id, pose, c.variant), -w / 2, 0, w, h);
    g.restore();
    // ダメージを受けたときは赤く、回復などのときは白く光らせる
    if (this.hurt[i] > 0 || this.glow[i] > 0) {
      g.save();
      g.globalCompositeOperation = "lighter";
      g.globalAlpha = this.hurt[i] > 0 ? 0.5 : Math.min(0.6, this.glow[i]);
      const r = g.createRadialGradient(x, y - h / 2, 20, x, y - h / 2, w * 0.7);
      r.addColorStop(0, this.hurt[i] > 0 ? "#ff3020" : "#a0ffb0");
      r.addColorStop(1, "rgba(0, 0, 0, 0)");
      g.fillStyle = r;
      g.fillRect(x - w, y - h - 40, w * 2, h + 80);
      g.restore();
    }
  }

  /** 攻撃が当たった瞬間の光（とげとげの星形） */
  private drawImpacts(): void {
    const g = this.g;
    const k = this.doubles ? 0.8 : 1;
    for (const im of this.impacts) {
      const life = im.big ? 0.5 : 0.25;
      const t = im.time / life;
      const r = (im.big ? 150 : 70) * k * (0.5 + t);
      g.save();
      g.globalAlpha = 1 - t;
      g.translate(im.x, im.y);
      g.rotate(im.time * 3);
      g.beginPath();
      const n = im.big ? 12 : 8;
      for (let j = 0; j < n * 2; j++) {
        const rr = j % 2 === 0 ? r : r * 0.4;
        const ang = (j / (n * 2)) * Math.PI * 2;
        g.lineTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
      }
      g.closePath();
      g.fillStyle = im.big ? "#fff070" : "#ffffff";
      g.fill();
      g.restore();
    }
  }

  /** こぼれ落ちるコイン（くるくる回りながら、床の下へ落ちていく） */
  private drawSpillCoins(): void {
    const g = this.g;
    for (const c of this.spillCoins) {
      const sx = Math.max(0.15, Math.abs(Math.cos(c.spin)));
      g.save();
      g.translate(c.x, c.y);
      g.scale(sx, 1);
      g.beginPath();
      g.arc(0, 0, 16, 0, Math.PI * 2);
      g.fillStyle = "#ffd040";
      g.fill();
      g.lineWidth = 4;
      g.strokeStyle = "#8a5a00";
      g.stroke();
      g.beginPath();
      g.arc(0, 0, 9, 0, Math.PI * 2);
      g.strokeStyle = "#e0a020";
      g.lineWidth = 3;
      g.stroke();
      g.restore();
    }
  }

  private drawHpBar(i: number): void {
    const g = this.g;
    const team = teamOf(i);
    // シングルスは 1 本ずつ。ダブルスは、チームごとに 2 本を上下に並べる（上が 1 人目、下が 2 人目）。
    // 名前と HP の数値は画面上のキャラの枠に出ているので、スクリーンにはバーだけを出す（文字を減らして見やすくする）
    const row = i >> 1;
    const barW = this.doubles ? 310 : 380;
    const barH = this.doubles ? 16 : 24;
    const y0 = this.doubles ? 16 + row * 28 : 20;
    const x0 = team === 0 ? (this.doubles ? 20 : 30) : W - (this.doubles ? 20 : 30) - barW;
    const down = this.koTime[i] >= 0;
    g.save();
    if (down) g.globalAlpha = 0.5;
    // 枠（左は 1P とバディで金色、右は CPU で水色の縁取り）
    g.fillStyle = team === 0 ? "#ffd75a" : "#7fdcff";
    g.fillRect(x0 - 6, y0 - 6, barW + 12, barH + 12);
    g.fillStyle = "#200818";
    g.fillRect(x0 - 4, y0 - 4, barW + 8, barH + 8);
    g.fillStyle = "#401828";
    g.fillRect(x0, y0, barW, barH);
    const max = this.maxHp[i];
    const lagW = (barW * Math.max(0, this.hpLag[i])) / max;
    const hpW = (barW * Math.max(0, this.hp[i])) / max;
    // 左のチームは右へ、右のチームは左へ減っていく（どちらも画面の外側に寄せる）
    const fill = (w: number, color: string | CanvasGradient) => {
      g.fillStyle = color;
      if (team === 0) g.fillRect(x0, y0, w, barH);
      else g.fillRect(x0 + barW - w, y0, w, barH);
    };
    fill(lagW, "#ffffff");
    const ratio = this.hp[i] / max;
    const grad = g.createLinearGradient(0, y0, 0, y0 + barH);
    const color = ratio > 0.5 ? ["#80ff80", "#20a040"] : ratio > 0.25 ? ["#ffe060", "#c09000"] : ["#ff7060", "#b01810"];
    grad.addColorStop(0, color[0]);
    grad.addColorStop(1, color[1]);
    fill(hpW, grad);
    g.restore();
  }

  private drawCutIn(c: CutIn): void {
    const g = this.g;
    const k = c.time / 1.8;
    // 横から滑り込み、しばらく止まってから消える
    const slide = k < 0.15 ? 1 - k / 0.15 : 0;
    const alpha = k > 0.8 ? 1 - (k - 0.8) / 0.2 : 1;
    const dir = c.side === 0 ? -1 : 1;
    g.save();
    g.globalAlpha = alpha;
    g.translate(dir * slide * W, 0);
    const bandY = 190;
    const band = g.createLinearGradient(0, bandY, 0, bandY + 130);
    band.addColorStop(0, c.side === 0 ? "rgba(255, 140, 30, 0.92)" : "rgba(40, 140, 255, 0.92)");
    band.addColorStop(1, c.side === 0 ? "rgba(150, 40, 10, 0.92)" : "rgba(10, 40, 140, 0.92)");
    g.fillStyle = band;
    g.fillRect(0, bandY, W, 130);
    g.fillStyle = "rgba(255, 255, 255, 0.9)";
    g.fillRect(0, bandY, W, 4);
    g.fillRect(0, bandY + 126, W, 4);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = "900 64px sans-serif";
    g.lineWidth = 8;
    g.strokeStyle = "#200808";
    g.strokeText(c.title, W / 2, bandY + 55);
    g.fillStyle = "#ffffff";
    g.fillText(c.title, W / 2, bandY + 55);
    g.font = "bold 28px sans-serif";
    g.fillStyle = "#fff0c0";
    g.fillText(c.sub, W / 2, bandY + 104);
    g.restore();
  }
}
