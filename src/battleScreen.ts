// バトルモードの奥の壁のスクリーン
//
// スロットの代わりに、左に 1P（プレイヤー）のキャラ、右に CPU のキャラを映す。
// 受け皿にコインが落ちると、そのターンのキャラが相手へ飛びかかって攻撃し、
// ダメージの数字が飛び出して HP のバーが減る。スキルを使ったときは技名を大きく出す。
// キャンバスに描いて、3D のスクリーンに貼るテクスチャとして使う
import * as THREE from "three";
import { type CharDef, type CharId, type Pose, getSprite, SPRITE_W, SPRITE_H } from "./battleChars";

const W = 1024;
const H = 512;
const SPRITE_SCALE = 6.5;
const CHAR_X = [250, 774]; // キャラの中心の x（左が 1P、右が CPU）
const FEET_Y = 478; // キャラの足もとの y
const LUNGE = 230; // 攻撃のときに相手の方へ飛び出す距離
const KO_SLOW_TIME = 2.4; // KO のスローモーションの長さ（実際の秒数）
const KO_SLOW_RATE = 0.2; // スローモーションの速さ（ふだんの何倍か）

/** 攻撃の動き（体当たり・パンチ・キック） */
type Motion = "attack" | "punch" | "kick";

interface Attack {
  attacker: 0 | 1;
  motion: Motion;
  finisher: boolean; // この攻撃で KO した（当たったあとはアッパーで突き上げる）
  text: string; // ダメージの数字など
  miss: boolean;
  combo: number;
  onImpact: () => void;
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
const INFO_Y = 160; // お知らせ（コイン・回復・ガードなど）の文字の中心の y（頭のすぐ上）
const INFO_SIZE = 44; // スクリーンは画面の上で小さく映るので、大きめにする
const INFO_MAX = 2; // お知らせの列に同時に出す数
const DMG_Y = 320; // ダメージの数字の中心の y（体の真ん中あたり）
const DMG_SIZE = 92;
const DMG_MAX = 2; // ダメージの列に同時に出す数（古い方は小さく上へずれて消える）
const COMBO_SHOW_TIME = 1.6; // 最後に当たってから、コンボの数を出しておく秒数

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

interface CutIn {
  side: 0 | 1;
  title: string;
  sub: string;
  time: number;
}

const landCache = new Map<string, number>();

/**
 * 倒れたキャラ（体の中心を軸に 90° 回したドット絵）を床に着けるために、足もとの位置から下げる量。
 * 回すと、ドット絵の左の端が下になる（1P は左に回し、CPU は左右を反転してから右に回すため）。
 */
function landOffset(id: CharId, variant: boolean): number {
  const key = `${id}:${variant}`;
  let v = landCache.get(key);
  if (v === undefined) {
    const sp = getSprite(id, "lose", variant);
    const data = sp.getContext("2d")!.getImageData(0, 0, sp.width, sp.height).data;
    // 色のある画素のうち、いちばん左の列
    let minX = sp.width;
    for (let y = 0; y < sp.height; y++)
      for (let x = 0; x < minX; x++) if (data[(y * sp.width + x) * 4 + 3] > 0) minX = x;
    const w = SPRITE_W * SPRITE_SCALE;
    const h = SPRITE_H * SPRITE_SCALE;
    v = h / 2 - (w / 2 - minX * SPRITE_SCALE);
    landCache.set(key, v);
  }
  return v;
}

export class BattleScreen {
  readonly texture: THREE.CanvasTexture;
  private readonly canvas = document.createElement("canvas");
  private readonly g: CanvasRenderingContext2D;
  private readonly hp = [0, 0]; // 表示している HP（なめらかに減らす）
  private readonly hpLag = [0, 0]; // 少し遅れて減る白いバー（減った量がわかるように）
  private readonly hpTarget = [0, 0];
  private readonly maxHp: number[];
  private readonly attacks: Attack[] = [];
  private readonly floats: FloatText[] = [];
  private readonly spillCoins: SpillCoin[] = [];
  private readonly impacts: Impact[] = [];
  private readonly skillTime = [0, 0]; // スキルを使って力をためている残り時間
  private readonly motionBag: Motion[][] = [[], []]; // これから出す攻撃の動き（キャラごと）
  private readonly lastMotion: (Motion | null)[] = [null, null]; // 直前に出した攻撃の動き
  private cutIn: CutIn | null = null;
  private combo: { side: 0 | 1; n: number; time: number } | null = null; // 真ん中に出すコンボの数
  private readonly hurt = [0, 0]; // ダメージを受けて揺れている残り時間
  private readonly dodge = [0, 0]; // 回避して跳ねている残り時間
  private readonly glow = [0, 0]; // 回復などで光っている残り時間
  private time = 0;
  turn = 1;
  maxTurn = 30;
  owner: -1 | 0 | 1 = -1; // いまのターンのキャラ（-1 ならどちらでもない）
  result: -1 | 0 | 1 | 2 = -1; // 勝負の結果（0：1P の勝ち、1：CPU の勝ち、2：引き分け、-1：勝負中）
  celebrate = false; // 勝ったキャラが喜び、負けたキャラがうなだれるか（「YOU WIN」などが出てから）
  message = ""; // 画面の中央に出す短い文字（「あなたのターン」など）
  showVs = true; // 真ん中に「VS」を出すか（試合の始めだけ出す）
  private koSide: -1 | 0 | 1 = -1; // HP が 0 になったキャラ
  private koTime = 0; // KO してからの時間（スローモーションの中の時間）
  private slowLeft = 0; // スローモーションの残り時間（実際の秒数）

  constructor(private readonly chars: [CharDef, CharDef]) {
    this.canvas.width = W;
    this.canvas.height = H;
    this.g = this.canvas.getContext("2d")!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.maxHp = chars.map((c) => c.maxHp);
    for (const i of [0, 1]) {
      this.hp[i] = this.hpLag[i] = this.hpTarget[i] = chars[i].maxHp;
    }
  }

  /** HP を設定する（表示はなめらかに追いかける） */
  setHp(side: 0 | 1, hp: number): void {
    if (hp > this.hpTarget[side]) this.glow[side] = 0.6;
    this.hpTarget[side] = hp;
  }

  /** 演出の途中か（攻撃の順番待ちが残っているか） */
  get busy(): boolean {
    return this.attacks.length > 0;
  }

  /**
   * 攻撃の演出を順番待ちに加える。当たった瞬間に onImpact が呼ばれる（そこで HP を減らす）
   * @param text 相手の上に出す文字（ダメージの数字）
   */
  attack(attacker: 0 | 1, text: string, miss: boolean, combo: number, onImpact: () => void, motion?: Motion): void {
    // 勝負がついたあとに届いた攻撃は、演出しない（勝ったキャラが喜ぶ場面を邪魔しない）
    if (this.koSide >= 0 || this.result >= 0) return;
    // 動きを指定しなければ、体当たり・パンチ・キックを順に織り交ぜる
    const m = motion ?? this.nextMotion(attacker);
    this.attacks.push({ attacker, motion: m, finisher: false, text, miss, combo, onImpact, time: 0, duration: 0, hit: false });
  }

  /**
   * 次の攻撃の動き。体当たり・パンチ・キックの 3 つを袋に入れて混ぜ、順に取り出す
   * （3 回ごとに 3 つとも必ず出る。袋を入れ替えるときも、直前と同じ動きが続かないようにする）
   */
  private nextMotion(side: 0 | 1): Motion {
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
  skillPose(side: 0 | 1): void {
    this.skillTime[side] = 1.4;
  }

  /** 攻撃を受けたキャラから、コインがこぼれ落ちる（「コイン −○」と出し、コインが床の下へ落ちていく） */
  spill(side: 0 | 1, n: number): void {
    const x0 = CHAR_X[side];
    const y0 = FEET_Y - (SPRITE_H * SPRITE_SCALE) / 2;
    const away = side === 0 ? -1 : 1; // 攻撃してきた相手と反対の方へ飛ぶ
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
      this.pushFloat(`info${side}`, CHAR_X[side], INFO_Y, "コイン", "#ff8060", INFO_SIZE, true, 1.5, INFO_MAX);
      const f = this.floats[this.floats.length - 1];
      f.kind = "spill";
      f.count = n;
    }
  }

  /** キャラの上に文字を浮かべる（回復の数字など） */
  popText(side: 0 | 1, text: string, color: string, size = INFO_SIZE): void {
    this.pushFloat(`info${side}`, CHAR_X[side], INFO_Y, text, color, Math.max(INFO_SIZE - 6, Math.min(size, INFO_SIZE)), true, 1.5, INFO_MAX);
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
  flash(side: 0 | 1): void {
    this.glow[side] = 0.8;
  }

  /** スキルの技名を大きく出す */
  showCutIn(side: 0 | 1, title: string, sub: string): void {
    this.cutIn = { side, title, sub, time: 0 };
  }

  /** キャラの体の中心の、スクリーン上の位置（0〜1。光の軌跡の目的地に使う） */
  charUV(side: 0 | 1): { u: number; v: number } {
    return { u: CHAR_X[side] / W, v: (FEET_Y - (SPRITE_H * SPRITE_SCALE) / 2) / H };
  }

  /**
   * HP が 0 になった瞬間の演出を始める。しばらくスローモーションになり、
   * 倒れたキャラが吹き飛び、「K.O.」の文字が出る
   */
  ko(side: 0 | 1): void {
    this.koSide = side;
    this.koTime = 0;
    this.slowLeft = KO_SLOW_TIME;
    // 勝負がついたので、今の 1 発のあとに控えている攻撃は取りやめる
    this.attacks.splice(1);
    // とどめの 1 発は、当たったあとアッパーで突き上げる
    const a = this.attacks[0];
    if (a && a.attacker !== side) {
      a.finisher = true;
      this.impacts.push({ x: CHAR_X[side], y: FEET_Y - 200, big: true, time: 0 });
    }
  }

  /** KO の演出の途中か（スローモーションの間） */
  get slowMotion(): boolean {
    return this.slowLeft > 0;
  }

  /** 演出を進めて描き直す（毎フレーム） */
  update(realDt: number): void {
    // KO の直後はスローモーションにする
    const dt = this.slowLeft > 0 ? realDt * KO_SLOW_RATE : realDt;
    this.slowLeft = Math.max(0, this.slowLeft - realDt);
    if (this.koSide >= 0) this.koTime += dt;
    this.time += dt;
    for (const i of [0, 1]) {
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
    // 先頭の攻撃を進める。順番待ちが多いときは速く進めて、ため込みすぎないようにする
    const a = this.attacks[0];
    if (a) {
      if (a.duration === 0) a.duration = Math.max(0.2, 0.55 / (1 + 0.3 * (this.attacks.length - 1)));
      a.time += dt;
      if (!a.hit && a.time >= a.duration * 0.5) {
        a.hit = true;
        const def = (1 - a.attacker) as 0 | 1;
        if (a.miss) {
          this.dodge[def] = 0.45;
          this.pushFloat(`dmg${def}`, CHAR_X[def], DMG_Y, "MISS!", "#70e8ff", DMG_SIZE * 0.8, false, 1.0, DMG_MAX);
        } else {
          this.hurt[def] = 0.35;
          this.impacts.push({ x: CHAR_X[def] - (def === 0 ? -1 : 1) * 40, y: FEET_Y - (a.motion === "kick" ? 150 : 190), big: false, time: 0 });
          this.pushFloat(`dmg${def}`, CHAR_X[def], DMG_Y, a.text, "#ffe040", DMG_SIZE, false, 1.1, DMG_MAX);
        }
        // コンボの数は、浮かぶ文字にせず、真ん中に 1 つだけ出して数を更新する
        if (a.combo >= 2) this.combo = { side: a.attacker, n: a.combo, time: 0 };
        a.onImpact();
      }
      if (a.time >= a.duration) this.attacks.shift();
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
    if (this.cutIn) {
      this.cutIn.time += dt;
      if (this.cutIn.time > 1.8) this.cutIn = null;
    }
    this.draw();
    this.texture.needsUpdate = true;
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
      const y = 90 + ((i * 97) % 220);
      const tw = 0.5 + 0.5 * Math.sin(this.time * 2 + i);
      g.globalAlpha = 0.3 + 0.6 * tw;
      g.fillRect(x, y, 3, 3);
    }
    g.globalAlpha = 1;
    // 床
    const floor = g.createLinearGradient(0, FEET_Y - 30, 0, H);
    floor.addColorStop(0, "#6a3a2a");
    floor.addColorStop(1, "#2a1410");
    g.fillStyle = floor;
    g.fillRect(0, FEET_Y - 20, W, H - FEET_Y + 20);
    g.fillStyle = "rgba(255, 220, 160, 0.25)";
    g.fillRect(0, FEET_Y - 20, W, 4);

    // ターンのキャラの足もとを光らせる
    if (this.owner >= 0 && this.result < 0) {
      const x = CHAR_X[this.owner];
      const r = g.createRadialGradient(x, FEET_Y, 10, x, FEET_Y, 170);
      const a = 0.45 + 0.2 * Math.sin(this.time * 6);
      r.addColorStop(0, `rgba(255, 220, 80, ${a})`);
      r.addColorStop(1, "rgba(255, 220, 80, 0)");
      g.fillStyle = r;
      g.fillRect(x - 180, FEET_Y - 80, 360, 120);
    }

    // キャラ
    for (const i of [0, 1] as const) this.drawChar(i);
    this.drawImpacts();
    this.drawSpillCoins();

    // HP のバーと名前
    for (const i of [0, 1] as const) this.drawHpBar(i);

    // 真ん中：ターン数と VS
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = "900 34px Arial Black, Arial, sans-serif";
    g.fillStyle = "#ffffff";
    g.fillText(`TURN ${Math.min(this.turn, this.maxTurn)} / ${this.maxTurn}`, W / 2, 46);
    g.font = "900 80px Arial Black, Arial, sans-serif";
    g.fillStyle = "rgba(255, 210, 80, 0.9)";
    g.strokeStyle = "#3a1000";
    g.lineWidth = 6;
    if (this.koSide < 0) {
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
      g.font = "900 54px sans-serif";
      g.fillStyle = "#ffffff";
      g.fillText(this.message, W / 2, 346);
    }

    // スキルの技名
    if (this.cutIn) this.drawCutIn(this.cutIn);

    // KO の瞬間：画面を白く光らせ、「K.O.」の文字を大きく出す
    if (this.koSide >= 0) {
      const t = this.koTime;
      if (t < 0.12) {
        g.fillStyle = `rgba(255, 255, 255, ${0.8 * (1 - t / 0.12)})`;
        g.fillRect(0, 0, W, H);
      }
      if (t > 0.15) {
        const k = Math.min(1, (t - 0.15) / 0.15);
        const size = Math.round(150 * (1.8 - 0.8 * k));
        g.save();
        g.globalAlpha = k;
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

  /** 真ん中（VS の位置）にコンボの数を大きく出す。当たるたびに弾む */
  private drawCombo(c: { side: 0 | 1; n: number; time: number }): void {
    const g = this.g;
    const k = c.time;
    const pop = k < 0.12 ? 1.35 - (k / 0.12) * 0.35 : 1;
    const alpha = k > COMBO_SHOW_TIME - 0.4 ? (COMBO_SHOW_TIME - k) / 0.4 : 1;
    const big = c.n >= 10;
    g.save();
    g.globalAlpha = Math.max(0, alpha);
    g.translate(W / 2, 236);
    g.scale(pop, pop);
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

  private drawChar(i: 0 | 1): void {
    const g = this.g;
    const c = this.chars[i];
    const dir = i === 0 ? 1 : -1; // 相手のいる向き
    let x = CHAR_X[i];
    let y = FEET_Y;
    let pose: Pose = "idle";
    // 攻撃中なら相手の方へ飛び出す
    const a = this.attacks[0];
    let spin = 0; // 吹き飛ぶときの回転
    if (this.koSide === i) {
      // 吹き飛んで回転しながら落ち、床に横たわる。
      // 横に倒すと体の中心が床から浮くので、ドット絵の下になる側の端が床に着く高さまで下げる
      const k = Math.min(1, this.koTime / 0.55);
      const lie = landOffset(c.id, c.variant);
      x -= dir * 170 * k;
      y += lie * k - 160 * Math.sin(Math.PI * k);
      // 1 回転と 1/4 回って、横向きで止まる
      spin = -dir * k * Math.PI * 2.5;
      pose = "hurt";
      if (k >= 1) {
        pose = "lose";
        // 床に着いたときに小さく跳ねる
        const b = (this.koTime - 0.55) / 0.3;
        if (b < 1) y -= 22 * Math.sin(Math.PI * b);
      }
    } else if (a && a.attacker === i && a.duration > 0) {
      const k = Math.min(1, a.time / a.duration);
      const s = Math.sin(Math.PI * k);
      if (a.finisher && a.hit) {
        // とどめ：アッパーで突き上げながら跳び上がり、元の位置へ戻る
        x += dir * LUNGE * s;
        y -= 110 * s;
        pose = "upper";
      } else if (a.motion === "punch") {
        x += dir * LUNGE * 0.95 * s;
        y -= 12 * s;
        pose = "punch";
      } else if (a.motion === "kick") {
        // 跳び蹴り
        x += dir * LUNGE * 0.85 * s;
        y -= 80 * s;
        pose = "kick";
      } else {
        x += dir * LUNGE * s;
        y -= 40 * s;
        pose = "attack";
      }
    } else if (this.skillTime[i] > 0) {
      // スキル：両腕を広げて力をため、小さく震える
      pose = "skill";
      x += Math.sin(this.time * 70) * 3;
    } else if (this.hurt[i] > 0) {
      pose = "hurt";
      x += Math.sin(this.hurt[i] * 80) * 10 - dir * 20 * (this.hurt[i] / 0.35);
    } else if (this.dodge[i] > 0) {
      // 後ろへ跳んでかわす
      const k = 1 - this.dodge[i] / 0.45;
      x -= dir * 90 * Math.sin(Math.PI * k);
      y -= 70 * Math.sin(Math.PI * k);
    } else {
      // ふだんは小さく上下に揺れる
      y += Math.round(Math.sin(this.time * 3 + i * 1.7) * 3);
    }
    // 勝負がついても、攻撃の途中は動きを続ける。喜ぶ・うなだれるのは「YOU WIN」などが出てから
    const attacking = a && a.attacker === i;
    if (this.result >= 0 && this.koSide !== i && !attacking) {
      if (this.result === 2 || !this.celebrate) pose = "idle";
      else pose = this.result === i ? "win" : "lose";
      if (pose === "win") y -= Math.abs(Math.sin(this.time * 6)) * 30;
    }
    const w = SPRITE_W * SPRITE_SCALE;
    const h = SPRITE_H * SPRITE_SCALE;
    // 影
    g.fillStyle = "rgba(0, 0, 0, 0.35)";
    g.beginPath();
    g.ellipse(x, FEET_Y + 4, w * 0.35, 14, 0, 0, Math.PI * 2);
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
    // CPU は左を向くよう、左右を反転する（キャラの中心を軸に反転するので、位置は変わらない）
    if (spin !== 0) {
      // 体の中心を軸に回す
      g.translate(0, h / 2);
      g.rotate(spin);
      g.translate(0, -h / 2);
    }
    if (i === 1) g.scale(-1, 1);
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
    for (const im of this.impacts) {
      const life = im.big ? 0.5 : 0.25;
      const k = im.time / life;
      const r = (im.big ? 150 : 70) * (0.5 + k);
      g.save();
      g.globalAlpha = 1 - k;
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

  private drawHpBar(i: 0 | 1): void {
    const g = this.g;
    const c = this.chars[i];
    const barW = 380;
    const barH = 30;
    const x0 = i === 0 ? 30 : W - 30 - barW;
    const y0 = 70;
    // 名前（左は 1P、右は CPU）
    g.textBaseline = "middle";
    g.font = "bold 30px sans-serif";
    g.textAlign = i === 0 ? "left" : "right";
    g.fillStyle = i === 0 ? "#ffd75a" : "#7fdcff";
    const label = `${i === 0 ? "1P" : "CPU"}  ${c.name}`;
    g.fillText(label, i === 0 ? x0 : x0 + barW, 40);
    // 枠
    g.fillStyle = "#200818";
    g.fillRect(x0 - 4, y0 - 4, barW + 8, barH + 8);
    g.fillStyle = "#401828";
    g.fillRect(x0, y0, barW, barH);
    const max = this.maxHp[i];
    const lagW = (barW * Math.max(0, this.hpLag[i])) / max;
    const hpW = (barW * Math.max(0, this.hp[i])) / max;
    // 左の 1P は右へ、右の CPU は左へ減っていく（どちらも画面の外側に寄せる）
    const fill = (w: number, color: string | CanvasGradient) => {
      g.fillStyle = color;
      if (i === 0) g.fillRect(x0, y0, w, barH);
      else g.fillRect(x0 + barW - w, y0, w, barH);
    };
    fill(lagW, "#ffffff");
    const ratio = this.hp[i] / max;
    const grad = g.createLinearGradient(0, y0, 0, y0 + barH);
    const color = ratio > 0.5 ? ["#80ff80", "#20a040"] : ratio > 0.25 ? ["#ffe060", "#c09000"] : ["#ff7060", "#b01810"];
    grad.addColorStop(0, color[0]);
    grad.addColorStop(1, color[1]);
    fill(hpW, grad);
    // 数字
    g.font = "bold 24px sans-serif";
    g.textAlign = i === 0 ? "right" : "left";
    g.fillStyle = "#ffffff";
    g.strokeStyle = "#000000";
    g.lineWidth = 4;
    const t = `${Math.max(0, Math.round(this.hpTarget[i]))} / ${max}`;
    const tx = i === 0 ? x0 + barW - 8 : x0 + 8;
    g.strokeText(t, tx, y0 + barH / 2 + 1);
    g.fillText(t, tx, y0 + barH / 2 + 1);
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
