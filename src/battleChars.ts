// バトルモードのキャラクター：能力・スキルの設定と、2 頭身のドット絵（立ち絵）
//
// キャラごとにスキルは 1 つだけ。トーナメントには 8 キャラが出る（まれに、色違いのシャドウと入れ替わる）。
// ドット絵は画像ファイルを使わず、小さな画素の板（32 × 44 ドット）に円や四角を塗って作る。
// 塗り終わったら、形の外側に 1 ドットの縁取りを付けて、ドット絵らしく見せる。
// 表示するときは、ぼかさずに拡大して使う
import { SIM, urlParams } from "./battleConfig";

export type CharId = "dog" | "cat" | "tanuki" | "fox" | "panda" | "rabbit" | "koala" | "penguin";

/** スキルの効果の種類（battleTurn.ts で効果を起こす） */
export type SkillEffect =
  | "maxDrops10" // このターン、投入できるコインが最大 10 枚になる
  | "speedMedals" // このターン、スクリーンから素早さアップと素早さダウンのメダルが落ちてくる
  | "rushBombMedals" // このターン、スクリーンからラッシュメダルとボムメダルが落ちてくる
  | "slipperyTable" // しばらくのあいだ、台の上が滑りやすくなる（コインが滑って前へ出やすい）
  | "slowFoe" // 相手の素早さのゲージを大きく下げる（相手の番が遅れる）
  | "hasteSelf" // 自分の素早さのゲージを大きく進める（次も自分の番になりやすい）
  | "pusherRush" // しばらくのあいだ、プッシャーが速く動く（押し出しが増える）
  | "upperRain6"; // 上の段（プッシャーの上）に、コインが 6 枚降ってくる（手持ちは減らない）

/** スキル（1 キャラに 1 つ。自分のターンに SP を使って発動する） */
export interface SkillDef {
  name: string;
  cost: number; // 使うのに必要な SP（効果が大きいほど多い）
  effect: SkillEffect;
  desc: string;
}

/** 同時モードでのスキルの説明（番がないので、効き方を読み替えたもの。効果の中身は battleTurn.ts の useSkill） */
const LIVE_DESC: Record<SkillEffect, string> = {
  slowFoe: "約 8 秒、相手の投入枠の回復が遅くなる",
  hasteSelf: "約 4 秒、投入枠の回復が速くなる",
  pusherRush: "約 10 秒プッシャーが速く動き（相手にも効く）、自分の側の上の段にコインが 4 枚降る",
  upperRain6: "自分の側の上の段に、自分の色のコインが 6 枚降ってくる",
  maxDrops10: "投入枠が 4 枚増える（10 枚まで。上限を超えた分を使い切るまで回復しない）",
  speedMedals: "自分の側に、素早さアップと素早さダウンのメダルが落ちてくる（受け皿に落ちると約 12 秒効く。どちらの側に落ちても自分の得）",
  rushBombMedals: "自分の側に、ラッシュメダルとボムメダルが落ちてくる（受け皿のどちらに落ちても自分の得）",
  slipperyTable: "約 10 秒、自分の色のコインだけが滑りやすくなり、自分の側のサイドの落とし口にふたがかかる",
};

/** スキルの説明（同時モードでは、同時モード用の説明） */
export function skillDesc(s: SkillDef, live: boolean): string {
  return live ? LIVE_DESC[s.effect] : s.desc;
}

export interface CharDef {
  id: CharId;
  name: string;
  feature: string; // キャラの特徴の説明（README に書くもの。いまはゲームの画面には出していない）
  maxHp: number;
  atk: number; // 攻撃力の倍率
  def: number; // 防御力の倍率（受けるダメージをこの値で割る）
  eva: number; // 相手の攻撃を 1 回ごとに回避する確率
  spRate: number; // コインを落としたときの SP のたまりやすさ（いまは全キャラ 1.0。キャラ固有の特性は一旦なし）
  bonusRate: number; // ボーナス物の効果の倍率（いまは全キャラ 1.0）
  maxDrops: number; // 1 ターンに投入できる枚数の上限（多いほど攻めやすいが、手持ちが早く減る）
  spd: number; // 素早さ（順番のゲージが進む速さ。速いほど自分の番が多く回ってくる）
  skill: SkillDef;
  variant: boolean; // 色違い（シャドウ）か
}

export const CHARS: Record<CharId, CharDef> = {
  dog: {
    id: "dog",
    name: "イヌ",
    feature: "攻撃力が高く、スタミナが一番。一度にたくさん攻められる",
    maxHp: 820,
    atk: 1.25,
    def: 1.0,
    eva: 0.07,
    spRate: 1.0,
    bonusRate: 1.0,
    maxDrops: 8,
    spd: 1.1,
    skill: { name: "ドッグハウル", cost: 7, effect: "slowFoe", desc: "相手の素早さのゲージを大きく下げ、相手の番を遅らせる" },
    variant: false,
  },
  cat: {
    id: "cat",
    name: "ネコ",
    feature: "回避が一番の身のこなし。素早く攻撃力も高いが、スタミナがない",
    maxHp: 720,
    atk: 1.2,
    def: 0.95,
    eva: 0.18,
    spRate: 1.0,
    bonusRate: 1.0,
    maxDrops: 5,
    spd: 1.3,
    skill: { name: "キャットブースト", cost: 8, effect: "hasteSelf", desc: "自分の素早さのゲージを大きく進め、続けて番が回ってきやすくなる" },
    variant: false,
  },
  tanuki: {
    id: "tanuki",
    name: "タヌキ",
    feature: "どの能力も中くらいで、体力と毛皮で粘る",
    maxHp: 950,
    atk: 1.0,
    def: 1.1,
    eva: 0.05,
    spRate: 1.0,
    bonusRate: 1.0,
    maxDrops: 6,
    spd: 1.0,
    skill: { name: "タヌキドラム", cost: 8, effect: "pusherRush", desc: "腹つづみで台を揺らし、約 10 秒プッシャーが速く動く" },
    variant: false,
  },
  fox: {
    id: "fox",
    name: "キツネ",
    feature: "素早く身軽。攻撃も回避もそこそここなす器用なハンター",
    maxHp: 680,
    atk: 1.1,
    def: 0.9,
    eva: 0.12,
    spRate: 1.0,
    bonusRate: 1.0,
    maxDrops: 7,
    spd: 1.25,
    skill: { name: "フォックスレイン", cost: 9, effect: "upperRain6", desc: "上の段にコインが 6 枚降ってくる（手持ちは減らない）" },
    variant: false,
  },
  panda: {
    id: "panda",
    name: "パンダ",
    feature: "HP と攻撃力が一番の力持ち。動きは鈍く、攻撃をよけられない",
    maxHp: 1050,
    atk: 1.4,
    def: 1.15,
    eva: 0.02,
    spRate: 1.0,
    bonusRate: 1.0,
    maxDrops: 5,
    spd: 0.85,
    skill: { name: "パンダラッシュ", cost: 8, effect: "maxDrops10", desc: "このターン、最大 10 枚投入できる" },
    variant: false,
  },
  rabbit: {
    id: "rabbit",
    name: "ウサギ",
    feature: "素早さが一番。逃げ足は抜群だが、攻撃力も打たれ強さも一番低い",
    maxHp: 620,
    atk: 0.8,
    def: 0.85,
    eva: 0.16,
    spRate: 1.0,
    bonusRate: 1.0,
    maxDrops: 5,
    spd: 1.35,
    skill: { name: "ラビットダッシュ", cost: 8, effect: "speedMedals", desc: "スクリーンから素早さアップと素早さダウンのメダルが落ちてくる" },
    variant: false,
  },
  koala: {
    id: "koala",
    name: "コアラ",
    feature: "厚い毛皮で守りは固いが、スタミナが一番少なく、動きも遅い",
    maxHp: 880,
    atk: 0.95,
    def: 1.2,
    eva: 0.03,
    spRate: 1.0,
    bonusRate: 1.0,
    maxDrops: 4,
    spd: 0.8,
    skill: { name: "コアラシャワー", cost: 9, effect: "rushBombMedals", desc: "スクリーンからラッシュメダルとボムメダルが落ちてくる" },
    variant: false,
  },
  penguin: {
    id: "penguin",
    name: "ペンギン",
    feature: "陸では一番遅いが、厚い脂肪で防御が一番。とても頑丈",
    maxHp: 900,
    atk: 0.9,
    def: 1.25,
    eva: 0.02,
    spRate: 1.0,
    bonusRate: 1.0,
    maxDrops: 6,
    spd: 0.75,
    skill: { name: "ペンギンスライド", cost: 10, effect: "slipperyTable", desc: "約 6 秒、台の上が滑りやすくなり、コインが前へ出やすくなる" },
    variant: false,
  },
};

export const CHAR_IDS: CharId[] = ["dog", "cat", "tanuki", "fox", "panda", "rabbit", "koala", "penguin"];

/** 色違いのキャラ（シャドウ。能力は元のキャラと同じ） */
/**
 * 同時モードでの能力：攻撃力・防御力・HP の、平均との差を半分にする（高い・低いの順番は変えない）。
 * 同時モードではコインが両方の受け皿に雪崩のように落ちて殴り合いになり、素早さと 1 ターンの枚数で
 * 差を埋める交互モードの釣り合いが効かず、勝ち負けがほぼ「攻撃力 × HP × 防御力」で決まってしまったため
 */
// 自動対戦では ?liveStat=1 のように変えて、縮め方ごとの勝率を比べられる（1 なら交互と同じ）
const statParam = SIM ? Number(urlParams.get("liveStat")) : 0;
export const LIVE_STAT_RATE = statParam > 0 && statParam <= 1 ? statParam : 0.5;
const LIVE_HP_MID = 830; // HP の平均（8 キャラの平均 約 828）
export function liveCharOf(c: CharDef): CharDef {
  const mid = (v: number, m: number) => m + (v - m) * LIVE_STAT_RATE;
  return { ...c, atk: mid(c.atk, 1), def: mid(c.def, 1), maxHp: Math.round(mid(c.maxHp, LIVE_HP_MID) / 10) * 10 };
}

export function variantOf(id: CharId): CharDef {
  const c = CHARS[id];
  return { ...c, name: `シャドウ${c.name}`, variant: true };
}

// ---------------------------------------------------------------
// ドット絵
// ---------------------------------------------------------------
export const SPRITE_W = 32;
export const SPRITE_H = 44;

/**
 * 立ち絵のポーズ（ふだん・体当たり・パンチ・キック・アッパー・スキル・ダメージを受けた・勝った・負けた）
 */
export type Pose = "idle" | "attack" | "punch" | "kick" | "upper" | "skill" | "hurt" | "win" | "lose";

/** 攻めているポーズか（きりっとした眉・口を開けた顔にする） */
function fierce(pose: Pose): boolean {
  return pose === "attack" || pose === "punch" || pose === "kick" || pose === "upper" || pose === "skill";
}

const OUTLINE = "#1c1424";

/** 小さな画素の板。塗った色を覚えておき、最後にキャンバスへ写す */
class Pixels {
  readonly data: (string | null)[];
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.data = new Array(w * h).fill(null);
  }

  set(x: number, y: number, c: string): void {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.data[y * this.w + x] = c;
  }

  get(x: number, y: number): string | null {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
    return this.data[y * this.w + x];
  }

  /** だ円を塗る（中心 cx, cy、半径 rx, ry） */
  ellipse(cx: number, cy: number, rx: number, ry: number, c: string): void {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x + 0.5 - cx) / rx;
        const dy = (y + 0.5 - cy) / ry;
        if (dx * dx + dy * dy <= 1) this.set(x, y, c);
      }
    }
  }

  rect(x: number, y: number, w: number, h: number, c: string): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }

  /** 形の外側に 1 ドットの縁取りを付ける */
  outline(c = OUTLINE): void {
    const add: number[] = [];
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        if (this.get(x, y)) continue;
        if (this.get(x - 1, y) || this.get(x + 1, y) || this.get(x, y - 1) || this.get(x, y + 1)) add.push(y * this.w + x);
      }
    }
    for (const i of add) this.data[i] = c;
  }

  toCanvas(): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = this.w;
    canvas.height = this.h;
    const g = canvas.getContext("2d")!;
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const c = this.data[y * this.w + x];
        if (!c) continue;
        g.fillStyle = c;
        g.fillRect(x, y, 1, 1);
      }
    }
    return canvas;
  }
}

/** 目を描く（ポーズで形を変える）。x, y は左目の位置、gap は両目の間隔 */
function drawEyes(p: Pixels, x: number, y: number, gap: number, pose: Pose, eye: string, shine = "#ffffff"): void {
  for (const ex of [x, x + gap]) {
    if (pose === "hurt" || pose === "lose") {
      // ×の形の目
      p.set(ex - 1, y - 1, eye);
      p.set(ex + 1, y - 1, eye);
      p.set(ex, y, eye);
      p.set(ex - 1, y + 1, eye);
      p.set(ex + 1, y + 1, eye);
    } else if (pose === "win") {
      // にっこり笑った目（∩の形）
      p.set(ex - 1, y, eye);
      p.set(ex, y - 1, eye);
      p.set(ex + 1, y, eye);
    } else {
      p.rect(ex - 1, y - 1, 2, 3, eye);
      p.set(ex - 1, y - 1, shine);
      if (fierce(pose)) {
        // きりっとした眉
        p.set(ex - 2, y - 3, OUTLINE);
        p.set(ex - 1, y - 3, OUTLINE);
        p.set(ex, y - 2, OUTLINE);
      }
    }
  }
}

/** 腕を描く。攻撃のときは右腕（画面の右へ向く腕）を前へ突き出す */
function drawArms(p: Pixels, y: number, pose: Pose, fur: string, rx = 3, ry = 4): void {
  if (pose === "attack") {
    p.ellipse(6, y, rx, ry, fur);
    p.ellipse(28, y - 3, ry + 1, rx, fur); // 前へ突き出した腕
  } else if (pose === "punch") {
    // 左腕を引き、右腕をまっすぐ長く突き出す
    p.ellipse(5, y + 1, rx, ry, fur);
    p.ellipse(28, y - 4, ry + 2.5, rx * 0.85, fur);
    p.ellipse(31, y - 4, rx, rx, fur); // こぶし
  } else if (pose === "kick") {
    // 体を支えるように、両腕を後ろへ広げる
    p.ellipse(4, y - 3, rx, ry, fur);
    p.ellipse(22, y - 5, rx, ry * 0.8, fur);
  } else if (pose === "upper") {
    // 右腕は頭より手前に描くので（getSprite で重ねる）、ここでは左腕だけ
    p.ellipse(6, y + 1, rx, ry, fur);
  } else if (pose === "skill") {
    // 両腕を左右へ大きく広げて、力をためる
    p.ellipse(3, y - 4, ry, rx, fur);
    p.ellipse(29, y - 4, ry, rx, fur);
  } else if (pose === "win") {
    // 両手を上げる
    p.ellipse(5, y - 8, rx, ry, fur);
    p.ellipse(27, y - 8, rx, ry, fur);
  } else if (pose === "lose") {
    p.ellipse(8, y + 3, rx, ry, fur);
    p.ellipse(24, y + 3, rx, ry, fur);
  } else {
    p.ellipse(7, y, rx, ry, fur);
    p.ellipse(25, y, rx, ry, fur);
  }
}

/** 足を描く。キックのときは右足（画面の右へ向く足）を前へ蹴り出す */
function drawFeet(p: Pixels, pose: Pose, c: string, rx = 4, ry = 2.4, y = 41): void {
  p.ellipse(11, y, rx, ry, c);
  if (pose === "kick") {
    p.ellipse(25, y - 6, rx + 1.5, ry, c);
    p.ellipse(30, y - 7, ry + 0.4, ry + 0.4, c);
  } else {
    p.ellipse(21, y, rx, ry, c);
  }
}

function drawPanda(pose: Pose): Pixels {
  const p = new Pixels(SPRITE_W, SPRITE_H);
  const white = "#f4f2f0";
  const black = "#2a2630";
  const shade = "#d8d4dc";
  const dy = pose === "lose" ? 3 : 0; // 負けたときは少しうつむく
  // 足・体・腕（体の上に頭を重ねる）
  drawFeet(p, pose, black, 4, 2.6);
  p.ellipse(16, 33, 9.5, 8, black);
  p.ellipse(16, 34.5, 5.5, 5, white);
  drawArms(p, 31, pose, black, 3.2, 4.2);
  // 耳と頭
  p.ellipse(7, 8 + dy, 4.2, 4.2, black);
  p.ellipse(25, 8 + dy, 4.2, 4.2, black);
  p.ellipse(16, 17 + dy, 12.5, 10.5, white);
  p.ellipse(16, 23.5 + dy, 9, 3, shade); // あごの下の影
  p.ellipse(16, 21 + dy, 8, 4.5, white);
  p.outline();
  // 目のまわりの黒い模様
  p.ellipse(10.5, 17 + dy, 3.4, 4, black);
  p.ellipse(21.5, 17 + dy, 3.4, 4, black);
  drawEyes(p, 11, 17 + dy, 10, pose, "#ffffff", "#ffffff");
  if (pose === "idle" || fierce(pose)) {
    // 白目の中の黒目
    p.set(11, 17 + dy, black);
    p.set(21, 17 + dy, black);
  }
  // 鼻と口・ほっぺ
  p.rect(15, 21 + dy, 3, 2, black);
  p.set(16, 23 + dy, black);
  if (fierce(pose) || pose === "win") p.rect(15, 24 + dy, 3, 1, "#d04050");
  p.rect(6, 21 + dy, 2, 1, "#ff9cb0");
  p.rect(25, 21 + dy, 2, 1, "#ff9cb0");
  return p;
}

function drawRabbit(pose: Pose): Pixels {
  const p = new Pixels(SPRITE_W, SPRITE_H);
  const fur = "#f6f2fa";
  const shade = "#ddd2e8";
  const pink = "#ff9cc0";
  const dy = pose === "lose" ? 3 : 0;
  // 足・体・腕
  drawFeet(p, pose, fur);
  p.ellipse(16, 34, 8.5, 7.5, fur);
  p.ellipse(16, 35.5, 5, 4.5, "#fde8f0");
  drawArms(p, 32, pose, fur, 2.8, 3.8);
  // 長い耳（負けたときは垂れる）
  if (pose === "lose") {
    p.ellipse(5, 12 + dy, 6, 2.6, fur);
    p.ellipse(27, 12 + dy, 6, 2.6, fur);
  } else {
    p.ellipse(11, 7, 3.2, 7.5, fur);
    p.ellipse(21, 7, 3.2, 7.5, fur);
  }
  p.ellipse(16, 19 + dy, 11.5, 9.5, fur);
  p.ellipse(16, 25 + dy, 8, 2.5, shade);
  p.ellipse(16, 22.5 + dy, 7.5, 4, fur);
  p.outline();
  // 耳の内側
  if (pose === "lose") {
    p.ellipse(5, 12 + dy, 4, 1, pink);
    p.ellipse(27, 12 + dy, 4, 1, pink);
  } else {
    p.ellipse(11, 7, 1.3, 5.5, pink);
    p.ellipse(21, 7, 1.3, 5.5, pink);
  }
  drawEyes(p, 11, 19 + dy, 10, pose, "#d01850");
  // 鼻と口・ほっぺ
  p.rect(15, 22 + dy, 2, 1, "#ff6090");
  p.set(14, 24 + dy, OUTLINE);
  p.set(17, 24 + dy, OUTLINE);
  p.rect(15, 23 + dy, 2, 1, OUTLINE);
  p.rect(6, 22 + dy, 2, 1, pink);
  p.rect(24, 22 + dy, 2, 1, pink);
  // 前髪の毛先
  p.set(15, 10 + dy, shade);
  p.set(16, 11 + dy, shade);
  return p;
}

function drawKoala(pose: Pose): Pixels {
  const p = new Pixels(SPRITE_W, SPRITE_H);
  const fur = "#9aa2b4";
  const light = "#eae6f0";
  const dark = "#6c7488";
  const dy = pose === "lose" ? 3 : 0;
  // 足・体・腕
  drawFeet(p, pose, dark);
  p.ellipse(16, 33.5, 9.5, 8, fur);
  p.ellipse(16, 35, 5.5, 4.5, light);
  drawArms(p, 31, pose, fur, 3.2, 4.2);
  // 大きな丸い耳と頭
  p.ellipse(5.5, 11 + dy, 5.8, 5.8, fur);
  p.ellipse(26.5, 11 + dy, 5.8, 5.8, fur);
  p.ellipse(16, 18 + dy, 12, 10, fur);
  p.ellipse(16, 24.5 + dy, 8.5, 2.5, dark);
  p.ellipse(16, 22 + dy, 8, 4.5, fur);
  p.outline();
  // 耳の内側のふわふわ
  p.ellipse(5.5, 11.5 + dy, 3.2, 3.2, light);
  p.ellipse(26.5, 11.5 + dy, 3.2, 3.2, light);
  drawEyes(p, 10, 17 + dy, 12, pose, OUTLINE);
  // 大きな鼻
  p.ellipse(16, 21 + dy, 3, 3.8, "#2c2c3a");
  p.set(15, 19 + dy, "#606078");
  if (fierce(pose) || pose === "win") p.rect(15, 25 + dy, 3, 1, "#c04050");
  // 手に持ったユーカリの葉（ふだんのときだけ）
  if (pose === "idle") {
    p.ellipse(25, 26, 1.6, 3, "#50b060");
    p.set(25, 29, "#306838");
  }
  return p;
}

/** ペンギン（仮のデザイン）：黒い頭と背中、白いお腹と顔、だいだい色のくちばしと足 */
function drawPenguin(pose: Pose): Pixels {
  const p = new Pixels(SPRITE_W, SPRITE_H);
  const black = "#28304a";
  const white = "#f4f6fa";
  const orange = "#ff9a20";
  const dy = pose === "lose" ? 3 : 0;
  drawFeet(p, pose, orange, 4, 2, 41.5);
  p.ellipse(16, 32, 10, 9.5, black);
  p.ellipse(16, 33.5, 6.5, 7, white);
  drawArms(p, 31, pose, black, 2.4, 5);
  p.ellipse(16, 15 + dy, 11.5, 10.5, black);
  p.ellipse(16, 18 + dy, 8.5, 7, white);
  p.outline();
  drawEyes(p, 12, 16 + dy, 8, pose, OUTLINE);
  p.rect(14, 20 + dy, 4, 2, orange);
  p.rect(15, 22 + dy, 2, 1, "#d06a10");
  p.rect(9, 20 + dy, 2, 1, "#ff9cb0");
  p.rect(21, 20 + dy, 2, 1, "#ff9cb0");
  return p;
}

/** イヌ：明るい茶色の体、垂れた焦げ茶の耳、白い口もと、黒い鼻 */
function drawDog(pose: Pose): Pixels {
  const p = new Pixels(SPRITE_W, SPRITE_H);
  const fur = "#d89a5a";
  const dark = "#8a5428";
  const white = "#fbf1e2";
  const dy = pose === "lose" ? 3 : 0;
  drawFeet(p, pose, white);
  p.ellipse(16, 33.5, 9, 8, fur);
  p.ellipse(16, 35, 5, 4.5, white);
  drawArms(p, 31, pose, fur, 3, 4);
  // しっぽ（左の後ろで上を向く。負けたときは垂れる）
  if (pose === "lose") p.ellipse(4, 38, 3, 1.5, fur);
  else p.ellipse(4, 29, 1.6, 3.5, fur);
  p.ellipse(16, 18 + dy, 11.5, 10, fur);
  p.ellipse(16, 22.5 + dy, 6.5, 4.5, white); // 口もと
  // 垂れた耳（勝ったときは少し持ち上がる）
  const ey = pose === "win" ? -2 : 0;
  p.ellipse(5.5, 16 + dy + ey, 3.2, 6.5, dark);
  p.ellipse(26.5, 16 + dy + ey, 3.2, 6.5, dark);
  p.outline();
  // おでこの白いすじ
  p.rect(15, 9 + dy, 2, 5, white);
  drawEyes(p, 11, 16 + dy, 10, pose, OUTLINE);
  // 鼻と口
  p.ellipse(16, 20.2 + dy, 2, 1.4, "#2a2026");
  p.set(16, 22 + dy, OUTLINE);
  p.set(15, 23 + dy, OUTLINE);
  p.set(17, 23 + dy, OUTLINE);
  // 攻めるときと勝ったときは、舌を出す
  if (fierce(pose) || pose === "win") p.rect(15, 24 + dy, 3, 2, "#ff6080");
  p.rect(7, 21 + dy, 2, 1, "#ff9cb0");
  p.rect(23, 21 + dy, 2, 1, "#ff9cb0");
  return p;
}

/** ネコ：だいだい色のしま模様、とがった耳、白い口もととお腹、ひげ */
function drawCat(pose: Pose): Pixels {
  const p = new Pixels(SPRITE_W, SPRITE_H);
  const fur = "#f2a040";
  const stripe = "#c06a18";
  const white = "#fff6ea";
  const pink = "#ff9cb0";
  const dy = pose === "lose" ? 3 : 0;
  drawFeet(p, pose, white, 3.6, 2.2);
  p.ellipse(16, 34, 8.5, 7.5, fur);
  p.ellipse(16, 35.5, 4.8, 4.5, white);
  drawArms(p, 32, pose, fur, 2.8, 3.8);
  // 長いしっぽ（左の後ろで、くるりと上へ曲がる）
  p.ellipse(4, 34, 1.5, 4, fur);
  p.ellipse(3, 29, 1.5, 2, stripe);
  // とがった耳（三角形）。負けたときは伏せる
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 7; k++) {
      const w = pose === "lose" ? 4 - k * 0.5 : 3.5 - k * 0.5;
      const cx = 16 + sx * (pose === "lose" ? 10 + k * 0.8 : 8 + k * 0.3);
      const cy = (pose === "lose" ? 12 : 11) + dy - k;
      if (w > 0) p.rect(cx - w, cy, w * 2, 1, fur);
    }
  }
  p.ellipse(16, 19 + dy, 11.5, 9.5, fur);
  p.ellipse(16, 23 + dy, 6, 3.5, white);
  p.outline();
  // 耳の内側
  if (pose !== "lose") {
    p.rect(7, 8 + dy, 2, 2, pink);
    p.rect(23, 8 + dy, 2, 2, pink);
  }
  // おでこのしま模様
  p.rect(13, 11 + dy, 1, 3, stripe);
  p.rect(16, 10 + dy, 1, 4, stripe);
  p.rect(19, 11 + dy, 1, 3, stripe);
  // 体のしま模様
  p.rect(9, 30, 2, 1, stripe);
  p.rect(21, 30, 2, 1, stripe);
  p.rect(9, 33, 2, 1, stripe);
  p.rect(21, 33, 2, 1, stripe);
  drawEyes(p, 11, 18 + dy, 10, pose, "#3a8a30");
  // 鼻と口（ω の形）
  p.rect(15, 21 + dy, 2, 1, "#ff7090");
  p.set(14, 23 + dy, OUTLINE);
  p.set(15, 22 + dy, OUTLINE);
  p.set(16, 22 + dy, OUTLINE);
  p.set(17, 23 + dy, OUTLINE);
  if (fierce(pose) || pose === "win") p.rect(15, 24 + dy, 2, 1, "#d04050");
  // ひげ
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 3; k++) {
      p.set(16 + sx * (8 + k), 21 + dy, OUTLINE);
      p.set(16 + sx * (8 + k), 23 + dy + (k === 2 ? 1 : 0), OUTLINE);
    }
  }
  return p;
}

/** タヌキ：茶色の体、目のまわりの黒い模様、丸い耳、クリーム色の口もととお腹、太いしましっぽ */
function drawTanuki(pose: Pose): Pixels {
  const p = new Pixels(SPRITE_W, SPRITE_H);
  const fur = "#a87850";
  const dark = "#4a3a30";
  const cream = "#f4e4c8";
  const dy = pose === "lose" ? 3 : 0;
  drawFeet(p, pose, dark);
  // 太いしっぽ（左の後ろ）。先が黒い
  p.ellipse(4, 34, 3, 4.5, fur);
  p.ellipse(3.5, 30.5, 2.4, 1.8, dark);
  // ぽっこりしたお腹
  p.ellipse(16, 33.5, 10, 8.5, fur);
  p.ellipse(16, 35, 6.5, 5.5, cream);
  drawArms(p, 31, pose, dark, 3, 4);
  // 丸い耳と頭
  p.ellipse(7.5, 9 + dy, 3.6, 3.6, dark);
  p.ellipse(24.5, 9 + dy, 3.6, 3.6, dark);
  p.ellipse(16, 18 + dy, 12, 10, fur);
  p.ellipse(16, 22.5 + dy, 7, 4.5, cream); // 口もと
  p.outline();
  // 目のまわりの黒い模様（たれ目のように、外側を下げる）
  p.ellipse(10.5, 17.5 + dy, 3.4, 2.8, dark);
  p.ellipse(21.5, 17.5 + dy, 3.4, 2.8, dark);
  p.rect(7, 19 + dy, 2, 1, dark);
  p.rect(23, 19 + dy, 2, 1, dark);
  drawEyes(p, 11, 17 + dy, 10, pose, "#ffffff", "#ffffff");
  if (pose === "idle" || fierce(pose)) {
    p.set(11, 17 + dy, OUTLINE);
    p.set(21, 17 + dy, OUTLINE);
  }
  // 鼻と口
  p.ellipse(16, 21 + dy, 1.8, 1.3, "#2a2026");
  p.set(15, 23 + dy, OUTLINE);
  p.set(17, 23 + dy, OUTLINE);
  p.set(16, 22 + dy, OUTLINE);
  if (fierce(pose) || pose === "win") p.rect(15, 24 + dy, 3, 1, "#d04050");
  // お腹の模様（腹つづみの跡）
  p.set(16, 34, "#e0c8a0");
  return p;
}

/** キツネ：だいだい色の体、大きな三角の耳、白い口もととお腹、先の白いふさふさのしっぽ */
function drawFox(pose: Pose): Pixels {
  const p = new Pixels(SPRITE_W, SPRITE_H);
  const fur = "#f08a30";
  const dark = "#5a3018";
  const white = "#fff6ec";
  const dy = pose === "lose" ? 3 : 0;
  drawFeet(p, pose, dark, 3.6, 2.2);
  // ふさふさのしっぽ（左の後ろで上を向く）。先は白い
  p.ellipse(4.5, 31, 3.2, 6, fur);
  p.ellipse(4, 26, 2.2, 2.2, white);
  p.ellipse(16, 34, 8.5, 7.5, fur);
  p.ellipse(16, 35.5, 4.8, 4.5, white);
  drawArms(p, 32, pose, fur, 2.8, 3.8);
  // 大きな三角の耳。負けたときは伏せる
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 9; k++) {
      const w = (pose === "lose" ? 4.2 : 4) - k * 0.45;
      const cx = 16 + sx * (pose === "lose" ? 10 + k * 0.8 : 7.5 + k * 0.25);
      const cy = (pose === "lose" ? 12 : 11) + dy - k;
      if (w > 0) p.rect(cx - w, cy, w * 2, 1, fur);
    }
  }
  p.ellipse(16, 19 + dy, 11.5, 9, fur);
  // 口もとと、ほおの下の白い毛
  p.ellipse(16, 24 + dy, 5.5, 3, white);
  p.ellipse(8.5, 23.5 + dy, 3, 2.2, white);
  p.ellipse(23.5, 23.5 + dy, 3, 2.2, white);
  p.outline();
  // 耳の内側と、耳の先の黒
  if (pose !== "lose") {
    p.rect(8, 6 + dy, 2, 3, dark);
    p.rect(22, 6 + dy, 2, 3, dark);
    p.set(8, 4 + dy, dark);
    p.set(23, 4 + dy, dark);
  }
  drawEyes(p, 11, 18 + dy, 10, pose, OUTLINE);
  // 目じりを少しつり上げる
  if (pose !== "hurt" && pose !== "lose" && pose !== "win") {
    p.set(9, 17 + dy, OUTLINE);
    p.set(22, 17 + dy, OUTLINE);
  }
  // 鼻と口
  p.rect(15, 22 + dy, 2, 1, "#2a2026");
  p.set(14, 24 + dy, OUTLINE);
  p.set(17, 24 + dy, OUTLINE);
  p.rect(15, 23 + dy, 2, 1, OUTLINE);
  if (fierce(pose) || pose === "win") p.rect(15, 25 + dy, 2, 1, "#d04050");
  return p;
}

/** 色を [h, s, l]（0〜1）に直す */
function toHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h /= 6;
  return [h, s, l];
}

/** 色違いの色：灰色・白・黒は紫がかった色に、色のついた部分は色相を半周回す。縁取りはそのまま */
function variantColor(c: string): string {
  if (c === OUTLINE) return c;
  const [h, s, l] = toHsl(c);
  // 白・黒・灰色は暗い紫に寄せ、色のある部分は色相を反対側に回す
  const gray = s < 0.2;
  const nh = gray ? 0.76 : (h + 0.5) % 1;
  const ns = gray ? 0.45 : s;
  const nl = gray ? 0.2 + l * 0.5 : l * 0.85;
  return `hsl(${Math.round(nh * 360)}, ${Math.round(ns * 100)}%, ${Math.round(nl * 100)}%)`;
}

const cache = new Map<string, HTMLCanvasElement>();

/** 腕の色（アッパーで突き上げる腕を、頭の手前に重ねて描くときに使う） */
const ARM_COLORS: Record<CharId, string> = {
  dog: "#d89a5a",
  cat: "#f2a040",
  tanuki: "#4a3a30",
  fox: "#f08a30",
  penguin: "#28304a",
  panda: "#2a2630",
  rabbit: "#f6f2fa",
  koala: "#9aa2b4",
};

/** アッパー：右腕を頭の横から真上へ突き上げた形を、縁取りつきで重ねる */
function overlayUpperArm(p: Pixels, c: string): void {
  const q = new Pixels(SPRITE_W, SPRITE_H);
  q.ellipse(28, 18, 2.6, 9, c);
  q.ellipse(28, 7, 3.4, 3.4, c); // こぶし
  q.outline();
  for (let i = 0; i < q.data.length; i++) if (q.data[i]) p.data[i] = q.data[i];
}

/** キャラとポーズのドット絵（32 × 44 のキャンバス。拡大はぼかさずに行うこと） */
export function getSprite(id: CharId, pose: Pose, variant = false): HTMLCanvasElement {
  const key = `${id}:${pose}:${variant}`;
  let c = cache.get(key);
  if (!c) {
    const draw = { dog: drawDog, cat: drawCat, tanuki: drawTanuki, fox: drawFox, penguin: drawPenguin, panda: drawPanda, rabbit: drawRabbit, koala: drawKoala }[id];
    const p = draw(pose);
    if (pose === "upper") overlayUpperArm(p, ARM_COLORS[id]);
    if (variant) for (let i = 0; i < p.data.length; i++) if (p.data[i]) p.data[i] = variantColor(p.data[i]!);
    c = p.toCanvas();
    cache.set(key, c);
  }
  return c;
}

/** ドット絵を拡大したキャンバスを作る（キャラ選択の画面などで使う） */
export function makePortrait(id: CharId, scale: number, pose: Pose = "idle", flip = false, variant = false): HTMLCanvasElement {
  const src = getSprite(id, pose, variant);
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_W * scale;
  canvas.height = SPRITE_H * scale;
  const g = canvas.getContext("2d")!;
  g.imageSmoothingEnabled = false;
  if (flip) {
    g.translate(canvas.width, 0);
    g.scale(-1, 1);
  }
  g.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas;
}
