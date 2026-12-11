// 正面の壁のスクリーンに映すスロット演出
//
// ・チェッカー（台の手前の落ち口の中央）を通ったコインでポイントがたまり、規定数たまるごとに
//   スロットの権利（保留）が 1 つたまる（最大 4 つ）。
// ・回し始めた時点で当たり外れを抽選し、その結果に合わせてリールを止める（実機と同じ考え方）。
// ・左と右が同じ図柄で止まると「リーチ」になり、中央のリールがゆっくり回る。
// ・3 つそろうと、図柄に応じた枚数のコインが払い出し口から落ちてくる（払い出しの処理は main.ts）。
// ・7 がそろうと、払い出しに加えて JP 抽選（クルーン。処理は jackpot.ts）に進む。
// ・目押し：リールが回り始めてすぐの間に、保留を 1 つ使うと「目押し」になる。
//   リールがゆっくり回り、左 → 中央 → 右の順に、自分のタイミングで止められる。
//   次に止まるリールは、枠を光らせ、上に「▼」を出して知らせる。
//   このときは抽選をせず、止まった図柄がそろえば当たりになる。
//
// 画面は Canvas に描き、それを 3D のスクリーンに貼り付ける。

import * as THREE from "three";
import { playFanfare, playMiss, playReach, playReelStart, playReelStop } from "./sound";
import { usesTouchPad } from "./touchPad";

const W = 1024; // 画面の横幅（ピクセル）
const H = 512; // 画面の高さ（ピクセル）
const BOTTOM_Y = 461; // 下の帯（保留と CHECK を表示する部分）の中央の高さ
const CHECK_DOT_R = 15; // CHECK の丸の半径
const CHECK_DOT_GAP = 40; // CHECK の丸の間隔
const CHECK_DOT_X1 = W - 30 - CHECK_DOT_R; // CHECK のいちばん右の丸の中心
const FONT = `"Yu Gothic UI", "Hiragino Sans", "Meiryo", sans-serif`;

export const STOCK_MAX = 4; // 保留の上限

// 図柄：0 = 7、1 = BAR、2 = 星、3 = ベル、4 = チェリー
export const SYMBOL_NAMES = ["7", "BAR", "スター", "ベル", "チェリー"];
export const PAYOUTS = [50, 30, 20, 15, 10]; // そろったときに払い出す枚数（格上げ前の枚数）
const HIT_WEIGHTS = [3, 3, 6, 8, 12]; // 100 回あたり、その図柄でそろう回数（合計 32 回）
const MISS_REACH_RATE = 0.35; // 外れのうち、リーチになってから外れる割合

// リールの図柄の並び（隣り合う図柄は必ず違うものにしてある）
const STRIPS = [
  [0, 4, 2, 3, 1, 4, 3, 2, 4, 3],
  [0, 3, 4, 2, 1, 3, 4, 2, 3, 4],
  [0, 2, 4, 3, 1, 2, 4, 3, 4, 2],
];

const SPIN_SPEED = 18; // 回っているときの速さ（1 秒あたりの図柄の数）
const REACH_SPEED = 4.5; // リーチ中の中央リールの速さ
const BRAKE_DIST = 2.5; // 止め始めてから止まるまでに進む図柄の数
const REACH_BRAKE_DIST = 3;
const BACK_S = 1.0; // 止まるときに少し行き過ぎて戻る量
const MANUAL_SPEED = 7; // 目押しのときのリールの速さ（1 秒あたりの図柄の数）
// 回り始めてから左のリールが止まり始めるまでの秒数。
// 目押しに切り替えられる（保留が残っている）ときは、ボタンを押す時間を取れるよう 2 倍に長くする
const FIRST_STOP_TIME = 1.2;
const MANUAL_WINDOW = FIRST_STOP_TIME * 2; // 目押しに切り替えられる秒数（この後に左のリールが止まり始める）
const MANUAL_TIMEOUT = 10; // 目押しで、この秒数押さなければ次のリールを自動で止める
const MANUAL_ORDER = [0, 1, 2]; // 目押しで止めるリールの順番（左 → 中央 → 右）

function easeOutBack(t: number): number {
  const c3 = BACK_S + 1;
  return 1 + c3 * (t - 1) ** 3 + BACK_S * (t - 1) ** 2;
}

function mod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

/** リール 1 本 */
class Reel {
  /** 図柄の位置（整数のとき、strip[pos % 長さ] がちょうど中央の線の上にある） */
  pos = Math.floor(Math.random() * 10);
  speed = 0;
  state: "stopped" | "spin" | "seek" | "brake" = "stopped";
  private target = 0; // 止める位置（pos の値）
  private brakeDist = BRAKE_DIST;
  private from = 0;
  private t = 0;
  private dur = 0;

  constructor(readonly strip: number[]) {}

  start(): void {
    this.state = "spin";
    this.speed = SPIN_SPEED;
  }

  /** いま中央の線に向かってくる図柄で、すぐに止める（目押し） */
  stopNow(): void {
    // 押した瞬間の位置からすぐに減速を始める（いったん回し続けると、近すぎる位置を通り過ぎてしまうため）
    this.target = Math.ceil(this.pos + 0.15);
    this.from = this.pos;
    this.t = 0;
    this.dur = ((BACK_S + 3) * (this.target - this.from)) / Math.max(this.speed, 1);
    this.state = "brake";
  }

  /** 図柄の並びの stripIndex 番目が中央の線に来るように止める */
  stopAt(stripIndex: number, brakeDist: number): void {
    const n = this.strip.length;
    let to = Math.ceil(this.pos + brakeDist);
    while (mod(to, n) !== stripIndex) to++;
    this.target = to;
    this.brakeDist = brakeDist;
    this.state = "seek";
  }

  update(dt: number): boolean {
    let stoppedNow = false;
    if (this.state === "spin" || this.state === "seek") {
      this.pos += this.speed * dt;
      // 止める位置の手前まで来たら、そこから減速する。
      // 減速を始めたときの速さが回っていたときの速さと同じになるよう、時間を決める
      if (this.state === "seek" && this.target - this.pos <= this.brakeDist) {
        this.state = "brake";
        this.from = this.pos;
        this.t = 0;
        this.dur = ((BACK_S + 3) * (this.target - this.from)) / this.speed;
      }
    } else if (this.state === "brake") {
      this.t += dt;
      const k = this.dur > 0 ? Math.min(1, this.t / this.dur) : 1; // 念のため、時間が 0 以下ならすぐ止める
      this.pos = this.from + (this.target - this.from) * easeOutBack(k);
      if (k >= 1) {
        this.pos = this.target;
        this.state = "stopped";
        stoppedNow = true;
      }
    }
    return stoppedNow;
  }

  /** 中央の線の上の図柄 */
  centerSymbol(): number {
    return this.strip[mod(Math.round(this.pos), this.strip.length)];
  }
}

/** ランプの光らせ方（main.ts の壁のランプが使う） */
export type LampMode = "idle" | "spin" | "reach" | "win";

export class SlotScreen {
  readonly texture: THREE.CanvasTexture;
  private readonly g: CanvasRenderingContext2D;
  private readonly reels = STRIPS.map((s) => new Reel(s));

  /** 保留（たまっているスロットの権利）の数 */
  stock = 0;
  /** 払い出しの残り枚数（main.ts が設定する） */
  payoutLeft = 0;
  /** チェッカーのポイント（main.ts が設定する） */
  checkerPoints = 0;
  /** スロットを 1 回回すのに必要なチェッカーのポイント（main.ts が設定する） */
  checkerNeeded = 5;
  /** JP の枚数（main.ts が設定する。フィーバー中は 2 倍にした枚数） */
  jpPool = 0;
  /** true の間は新しくスロットを回さない（JP 抽選中など。main.ts が設定する） */
  hold = false;
  /** JP 抽選の玉が皿の上を回っている間 true（main.ts が設定する） */
  jpChance = false;
  /** そろったときに呼ばれる（払い出す枚数と、そろった図柄の番号。0 が 7） */
  onWin: (coins: number, symbol: number) => void = () => {};
  /** 格上げ前の払い出し枚数から、いまの枚数を求める（main.ts が設定する。ゴールドラッシュで増える） */
  payoutBoost: (base: number) => number = (base) => base;
  /** その図柄が初めてそろったか（初めてのときは払い出しを 2 倍にする。main.ts が設定する） */
  isFirstWin: (symbol: number) => boolean = () => false;
  private lastFirst = false; // 最後の当たりが初めてそろった図柄か

  // 画面に大きく出すお知らせ（JP の結果、宝箱の獲得など）
  private announceTitle = "";
  private announceSub = "";
  private announceLeft = 0;
  // タイトルの帯に短く出すお知らせ（チェッカー通過など）
  private noticeText = "";
  private noticeLeft = 0;

  private phase: "idle" | "spin" | "reach" | "win" | "miss" = "idle";
  private time = 0; // 全体の経過時間（背景の動きなどに使う）
  private phaseTime = 0; // 今の段階に入ってからの時間
  private stops = [0, 0, 0]; // 抽選で決めた、各リールを止める位置
  private stopIssued = [false, false, false];
  private winSymbol = -1; // そろう図柄（外れなら -1）
  private reach = false;
  private lastWin = 0;
  private forced: number | null = null; // 開発用：次の抽選結果を固定する図柄
  private manual = false; // 目押し中か
  private firstStopAt = 0; // 左のリールを止め始めた時刻（回り始めからの秒数）
  private manualStep = 0; // 目押しで、次に止めるのが MANUAL_ORDER の何番目か
  private manualIdle = 0; // 目押しで、最後にリールを止めてからの秒数

  constructor() {
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    this.g = canvas.getContext("2d")!;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
  }

  get lampMode(): LampMode {
    // 目押し中は、お知らせが待っていても、ランプは目押しの進み具合に合わせる
    if (this.phase === "win" || (this.announceLeft > 0 && !this.manualActive) || this.jpChance) return "win";
    if (this.phase === "reach") return "reach";
    if (this.phase === "spin") return "spin";
    return "idle";
  }

  /**
   * リールが回っている途中（結果がまだ決まっていない）か。
   * 保存するときは、この回の分を保留に戻して保存する
   */
  get spinning(): boolean {
    return this.phase === "spin" || this.phase === "reach";
  }

  /** いま目押しに切り替えられるか（回り始めてすぐの間で、保留が残っているとき） */
  get canStartManual(): boolean {
    return this.phase === "spin" && !this.manual && this.phaseTime < MANUAL_WINDOW && this.stock > 0;
  }

  /** 左のリールが止まり始める時刻（回り始めからの秒数）。目押しに切り替えられるときは長めに待つ */
  private firstStopTime(): number {
    return this.stock > 0 ? MANUAL_WINDOW : FIRST_STOP_TIME;
  }

  /** 目押しの途中か（S キーでリールを止められる） */
  get manualActive(): boolean {
    return this.manual && (this.phase === "spin" || this.phase === "reach");
  }

  /**
   * S キー（目押しボタン）を押したとき。
   * 回り始めてすぐなら保留を 1 つ使って目押しに切り替え、目押し中なら次のリールを止める。
   * 何かできたら true を返す
   */
  pressStop(): boolean {
    if (this.canStartManual) {
      this.stock--;
      this.manual = true;
      this.manualStep = 0;
      this.manualIdle = 0;
      this.reach = false;
      this.winSymbol = -1;
      for (const r of this.reels) r.speed = MANUAL_SPEED;
      playReach();
      return true;
    }
    if (this.manualActive && this.manualStep < MANUAL_ORDER.length) {
      this.manualStopNext();
      return true;
    }
    return false;
  }

  /** 目押しで、次のリールを止める */
  private manualStopNext(): void {
    const i = MANUAL_ORDER[this.manualStep++];
    this.stopIssued[i] = true;
    this.reels[i].stopNow();
    this.manualIdle = 0;
  }

  /** 画面に大きくお知らせを出す */
  announce(title: string, sub: string, seconds: number): void {
    this.announceTitle = title;
    this.announceSub = sub;
    this.announceLeft = seconds;
  }

  /** タイトルの帯に短くお知らせを出す */
  notice(text: string, seconds = 1.5): void {
    this.noticeText = text;
    this.noticeLeft = seconds;
  }

  /** 保留を 1 つ増やす（上限を超えた分は無効） */
  addStock(): void {
    if (this.stock < STOCK_MAX) this.stock++;
  }

  // ---------------------------------------------------------------
  // 抽選と進行
  // ---------------------------------------------------------------

  /** 当たり外れを抽選し、各リールを止める位置を決める */
  private draw(): void {
    let r = Math.random() * 100;
    this.winSymbol = -1;
    if (this.forced !== null) {
      r = HIT_WEIGHTS.slice(0, this.forced).reduce((a, b) => a + b, 0);
      this.forced = null;
    }
    for (let i = 0; i < HIT_WEIGHTS.length; i++) {
      if (r < HIT_WEIGHTS[i]) {
        this.winSymbol = i;
        break;
      }
      r -= HIT_WEIGHTS[i];
    }

    const pick = (strip: number[], sym: number) => {
      const idx = strip.map((s, i) => (s === sym ? i : -1)).filter((i) => i >= 0);
      return idx[Math.floor(Math.random() * idx.length)];
    };
    const randSym = () => Math.floor(Math.random() * PAYOUTS.length);

    if (this.winSymbol >= 0) {
      // 当たり：3 つとも同じ図柄
      this.reach = true;
      this.stops = STRIPS.map((s) => pick(s, this.winSymbol));
    } else if (Math.random() < MISS_REACH_RATE) {
      // リーチ外れ：左右は同じ図柄で、中央はその図柄の 1 つ隣で止める（惜しく見せる）
      this.reach = true;
      const sym = randSym();
      const mid = pick(STRIPS[1], sym);
      const n = STRIPS[1].length;
      this.stops = [pick(STRIPS[0], sym), mod(mid + (Math.random() < 0.5 ? 1 : -1), n), pick(STRIPS[2], sym)];
    } else {
      // 普通の外れ：左右を違う図柄にする
      this.reach = false;
      const left = randSym();
      let right = randSym();
      while (right === left) right = randSym();
      this.stops = [pick(STRIPS[0], left), pick(STRIPS[1], randSym()), pick(STRIPS[2], right)];
    }
  }

  private startSpin(): void {
    this.stock--;
    this.manual = false;
    this.draw();
    this.reels.forEach((r) => r.start());
    this.stopIssued = [false, false, false];
    this.phase = "spin";
    this.phaseTime = 0;
    playReelStart();
  }

  update(dt: number): void {
    this.time += dt;
    this.phaseTime += dt;
    // 目押し中は大きなお知らせ（ボーナス物のゲット・ゴールドラッシュなど）を出さずに待たせ、
    // 目押しが終わってから表示する（目押しの邪魔をしないため）
    if (!this.manualActive) this.announceLeft = Math.max(0, this.announceLeft - dt);
    this.noticeLeft = Math.max(0, this.noticeLeft - dt);
    const t = this.phaseTime;

    switch (this.phase) {
      case "idle":
        if (this.stock > 0 && t > 0.4 && !this.hold) this.startSpin();
        break;

      case "spin":
      case "reach": {
        if (this.manual) {
          this.updateManual(dt);
          break;
        }
        // 左 → 右 → 中央の順に止める（目押しに切り替えられる間は、長めに待ってから止め始める）
        if (!this.stopIssued[0]) {
          if (t >= this.firstStopTime()) {
            this.issueStop(0, BRAKE_DIST);
            this.firstStopAt = t;
          }
          break;
        }
        const t0 = this.firstStopAt; // 左のリールを止め始めた時刻。右と中央はここから順に止める
        if (t >= t0 + 0.5 && !this.stopIssued[2]) this.issueStop(2, BRAKE_DIST);
        if (!this.reach) {
          if (t >= t0 + 1.0 && !this.stopIssued[1]) this.issueStop(1, BRAKE_DIST);
        } else if (this.phase === "spin") {
          // 左右が止まったらリーチ
          if (this.reels[0].state === "stopped" && this.reels[2].state === "stopped") {
            this.phase = "reach";
            this.phaseTime = 0;
            playReach();
          }
        } else {
          // リーチ中：中央のリールをだんだん遅くし、しばらく焦らしてから止める
          const mid = this.reels[1];
          if (mid.state === "spin") mid.speed = Math.max(REACH_SPEED, mid.speed - 14 * dt);
          if (t >= 1.6 && !this.stopIssued[1]) this.issueStop(1, REACH_BRAKE_DIST);
        }
        break;
      }

      case "win":
        if (t > 4.0) this.toIdle();
        break;

      case "miss":
        if (t > (this.reach ? 1.6 : 0.8)) this.toIdle();
        break;
    }

    for (const reel of this.reels) {
      if (reel.update(dt)) playReelStop();
    }
    if ((this.phase === "spin" || this.phase === "reach") && this.reels.every((r) => r.state === "stopped")) {
      this.finishSpin();
    }

    this.render();
    this.texture.needsUpdate = true;
  }

  /** 目押し中の進行：しばらく押さなければ自動で止め、左と中央がそろったらリーチにする */
  private updateManual(dt: number): void {
    this.manualIdle += dt;
    const allIssued = this.manualStep >= MANUAL_ORDER.length;
    if (!allIssued && this.manualIdle >= MANUAL_TIMEOUT) this.manualStopNext();
    if (this.phase === "spin" && this.reels[0].state === "stopped" && this.reels[1].state === "stopped") {
      if (this.reels[0].centerSymbol() === this.reels[1].centerSymbol()) {
        this.phase = "reach";
        this.phaseTime = 0;
        this.reach = true;
        playReach();
      }
    }
  }

  private issueStop(i: number, dist: number): void {
    this.stopIssued[i] = true;
    this.reels[i].stopAt(this.stops[i], dist);
  }

  private finishSpin(): void {
    this.phaseTime = 0;
    if (this.manual) {
      // 目押しは、止まった図柄がそろっていれば当たり
      const [a, b, c] = this.reels.map((r) => r.centerSymbol());
      this.winSymbol = a === b && b === c ? a : -1;
    }
    if (this.winSymbol >= 0) {
      this.phase = "win";
      // 初めてそろった図柄は、払い出しを 2 倍にする
      this.lastFirst = this.isFirstWin(this.winSymbol);
      this.lastWin = this.payoutBoost(PAYOUTS[this.winSymbol]) * (this.lastFirst ? 2 : 1);
      playFanfare();
      this.onWin(this.lastWin, this.winSymbol);
    } else {
      this.phase = "miss";
      if (this.reach) playMiss();
    }
  }

  private toIdle(): void {
    this.manual = false;
    this.phase = "idle";
    this.phaseTime = 0;
  }

  /**
   * CHECK の i 番目（0 から）の丸の位置を、スクリーンの左上を (0, 0)、右下を (1, 1) とした割合で返す
   * （コインがチェッカーを通ったときの光の軌跡の行き先に使う）
   */
  checkerDotPos(i: number): { u: number; v: number } {
    const n = this.checkerNeeded;
    const k = Math.min(Math.max(i, 0), n - 1);
    const x = CHECK_DOT_X1 - (n - 1 - k) * CHECK_DOT_GAP;
    return { u: x / W, v: BOTTOM_Y / H };
  }

  /** 開発用：次に回るスロットを、指定した図柄で必ずそろえる */
  forceNext(symbol: number): void {
    this.forced = symbol;
  }

  /** 開発用：保留を 1 つ増やす（symbol を指定すると、その図柄で必ずそろう） */
  debugSpin(symbol?: number): void {
    if (symbol !== undefined) this.forced = symbol;
    this.addStock();
  }

  // ---------------------------------------------------------------
  // 画面の描画
  // ---------------------------------------------------------------

  private render(): void {
    const g = this.g;
    const blink = Math.floor(this.time * 8) % 2 === 0;

    // 背景（状態によって色を変える）
    const bg = g.createLinearGradient(0, 0, 0, H);
    if (this.phase === "reach") {
      const p = 0.5 + 0.5 * Math.sin(this.time * 12);
      bg.addColorStop(0, `rgb(${120 + 80 * p}, 10, 30)`);
      bg.addColorStop(1, "#200008");
    } else if (this.phase === "win") {
      const hue = (this.time * 360) % 360;
      bg.addColorStop(0, `hsl(${hue}, 80%, 45%)`);
      bg.addColorStop(1, `hsl(${(hue + 120) % 360}, 80%, 25%)`);
    } else {
      bg.addColorStop(0, "#1d2a6b");
      bg.addColorStop(1, "#070a22");
    }
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);

    // 斜めに流れる光の筋
    g.save();
    g.globalAlpha = 0.07;
    g.fillStyle = "#ffffff";
    const shift = (this.time * (this.phase === "idle" ? 40 : 160)) % 120;
    for (let x = -H; x < W + H; x += 120) {
      g.beginPath();
      g.moveTo(x + shift, 0);
      g.lineTo(x + shift + 50, 0);
      g.lineTo(x + shift + 50 - H, H);
      g.lineTo(x + shift - H, H);
      g.fill();
    }
    g.restore();

    this.renderTitle(blink);
    this.renderReels();
    this.renderBottom();

    if (this.phase === "win") this.renderWin(blink);
    if (this.phase === "miss" && this.reach) this.renderBanner("ざんねん…", "#9ab", 0.75);
    if (this.jpChance && this.phase !== "win") this.renderBanner("JP チャンス！ 玉の行方に注目！", blink ? "#ff6080" : "#ffe060", 0.9);
    if (this.announceLeft > 0 && !this.manualActive) this.renderAnnounce(blink);
  }

  private renderAnnounce(blink: boolean): void {
    const g = this.g;
    g.fillStyle = "rgba(0,0,0,0.7)";
    g.fillRect(0, 130, W, 220);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `900 96px ${FONT}`;
    g.lineWidth = 10;
    g.strokeStyle = "#600";
    g.strokeText(this.announceTitle, W / 2, 205);
    g.fillStyle = blink ? "#fff27a" : "#ff8040";
    g.fillText(this.announceTitle, W / 2, 205);
    g.font = `bold 52px ${FONT}`;
    g.fillStyle = "#fff";
    g.fillText(this.announceSub, W / 2, 295);
  }

  private renderTitle(blink: boolean): void {
    const g = this.g;
    g.textAlign = "center";
    g.textBaseline = "middle";
    if (this.phase === "reach") {
      const s = 1 + 0.08 * Math.sin(this.time * 14);
      g.save();
      g.translate(W / 2, 44);
      g.scale(s, s);
      g.font = `900 60px ${FONT}`;
      g.lineWidth = 8;
      g.strokeStyle = "#400";
      g.strokeText("リーチ！", 0, 0);
      g.fillStyle = blink ? "#ffec40" : "#ff5040";
      g.fillText("リーチ！", 0, 0);
      g.restore();
    } else if (this.manualActive) {
      // 目押し中は、リールに集中できるよう文字を出さない（止めるリールは枠の光で示す）
    } else if (this.canStartManual) {
      g.font = `900 40px ${FONT}`;
      g.fillStyle = blink ? "#ffffff" : "#40e0ff";
      // スマホ・タブレットではキーを押せないので、ボタンの名前で案内する
      g.fillText(usesTouchPad() ? "目押しボタンで目押し（保留 1 つ使う）" : "S キーで目押し（保留 1 つ使う）", W / 2, 44);
    } else if (this.noticeLeft > 0) {
      g.font = `900 46px ${FONT}`;
      g.fillStyle = blink ? "#ffffff" : "#40e0ff";
      g.fillText(this.noticeText, W / 2, 44);
    } else {
      g.font = `bold 40px ${FONT}`;
      g.fillStyle = "#ffd75a";
      g.fillText("★ SLOT CHANCE ★", W / 2, 44);
    }
    // 右上に JP の枚数
    g.textAlign = "right";
    g.font = `900 30px ${FONT}`;
    g.fillStyle = "#ff6080";
    g.fillText(`JP ${this.jpPool} 枚`, W - 24, 44);
  }

  private renderReels(): void {
    const g = this.g;
    const top = 84;
    const bottom = 392;
    const cy = (top + bottom) / 2;
    const rowH = 112;
    const reelW = 220;

    this.reels.forEach((reel, i) => {
      const cx = W / 2 + (i - 1) * 250;
      const x0 = cx - reelW / 2;

      // リールの窓
      g.save();
      g.beginPath();
      g.roundRect(x0, top, reelW, bottom - top, 14);
      g.fillStyle = "#f4f1e8";
      g.fill();
      g.clip();

      // 図柄（pos が増えると下へ流れる）
      const n = reel.strip.length;
      const base = Math.floor(reel.pos);
      for (let k = -2; k <= 2; k++) {
        const idx = base + k;
        const y = cy + (reel.pos - idx) * rowH;
        if (y < top - rowH || y > bottom + rowH) continue;
        drawSymbol(g, reel.strip[mod(idx, n)], cx, y, 82);
      }

      // 上下を暗くして、円筒が回っているように見せる
      const shade = g.createLinearGradient(0, top, 0, bottom);
      shade.addColorStop(0, "rgba(0,0,0,0.55)");
      shade.addColorStop(0.3, "rgba(0,0,0,0)");
      shade.addColorStop(0.7, "rgba(0,0,0,0)");
      shade.addColorStop(1, "rgba(0,0,0,0.55)");
      g.fillStyle = shade;
      g.fillRect(x0, top, reelW, bottom - top);
      g.restore();

      // 目押し中は、次に止まるリールの枠を水色に光らせ、上に「▼」を出す
      if (this.manualActive && MANUAL_ORDER[this.manualStep] === i) {
        const on = Math.floor(this.time * 6) % 2 === 0;
        g.save();
        g.shadowColor = "#40e8ff";
        g.shadowBlur = 24;
        g.lineWidth = 12;
        g.strokeStyle = on ? "#40e8ff" : "#ffffff";
        g.beginPath();
        g.roundRect(x0 - 4, top - 4, reelW + 8, bottom - top + 8, 16);
        g.stroke();
        g.restore();
        g.fillStyle = on ? "#40e8ff" : "#ffffff";
        g.beginPath();
        g.moveTo(cx - 16, top - 20);
        g.lineTo(cx + 16, top - 20);
        g.lineTo(cx, top - 6);
        g.closePath();
        g.fill();
        return;
      }
      // 枠（リーチ中の、最後に止まるリールは赤く光らせる。目押しでは右、ふつうは中央）
      const hot = this.phase === "reach" && i === (this.manual ? 2 : 1);
      g.lineWidth = hot ? 8 : 6;
      g.strokeStyle = hot ? (Math.floor(this.time * 10) % 2 ? "#ff3030" : "#ffe040") : "#c9a030";
      g.beginPath();
      g.roundRect(x0, top, reelW, bottom - top, 14);
      g.stroke();
    });

    // 中央の当たりの線
    g.strokeStyle = this.phase === "win" ? "#ff2050" : "rgba(255,60,60,0.8)";
    g.lineWidth = this.phase === "win" ? 6 : 3;
    g.beginPath();
    g.moveTo(130, cy);
    g.lineTo(W - 130, cy);
    g.stroke();
    for (const s of [-1, 1]) {
      g.fillStyle = "#ff4040";
      g.beginPath();
      g.moveTo(W / 2 + s * 382, cy);
      g.lineTo(W / 2 + s * 405, cy - 14);
      g.lineTo(W / 2 + s * 405, cy + 14);
      g.fill();
    }
  }

  private renderBottom(): void {
    const g = this.g;
    const y = BOTTOM_Y; // 下の帯の中央
    g.fillStyle = "rgba(0,0,0,0.5)";
    g.fillRect(0, 410, W, H - 410);

    // 保留（たまっているスロットの回数）：枠で囲み、大きな丸と回数の数字で見せる
    g.beginPath();
    g.roundRect(16, 420, 470, 82, 14);
    g.fillStyle = "rgba(20,24,60,0.92)";
    g.fill();
    g.lineWidth = 3;
    g.strokeStyle = "#c9a030";
    g.stroke();

    g.textAlign = "left";
    g.textBaseline = "middle";
    g.font = `900 38px ${FONT}`;
    g.fillStyle = "#ffd75a";
    g.fillText("保留", 36, y + 2);
    for (let i = 0; i < STOCK_MAX; i++) {
      const cx = 152 + i * 58;
      const lit = i < this.stock;
      g.save();
      g.beginPath();
      g.arc(cx, y, 22, 0, Math.PI * 2);
      if (lit) {
        // たまっている分は、光る黄色の玉にする
        const grad = g.createRadialGradient(cx - 7, y - 7, 2, cx, y, 22);
        grad.addColorStop(0, "#fffbd0");
        grad.addColorStop(1, "#ffb000");
        g.fillStyle = grad;
        g.shadowColor = "#ffd040";
        g.shadowBlur = 18;
      } else {
        g.fillStyle = "#262b48";
      }
      g.fill();
      g.restore();
      g.lineWidth = 2;
      g.strokeStyle = lit ? "#fff0a0" : "#556";
      g.beginPath();
      g.arc(cx, y, 22, 0, Math.PI * 2);
      g.stroke();
    }
    g.font = `900 40px ${FONT}`;
    g.fillStyle = this.stock > 0 ? "#ffffff" : "#7a809a";
    g.fillText(`${this.stock} 回`, 382, y + 2);

    if (this.payoutLeft > 0) {
      // 払い出し中
      g.textAlign = "right";
      g.font = `bold 34px ${FONT}`;
      g.fillStyle = "#ffe060";
      g.fillText(`払い出し中　残り ${this.payoutLeft} 枚`, W - 30, y);
    } else {
      // チェッカーのポイント（たまるとスロットの保留が 1 つ増える）
      const r = CHECK_DOT_R;
      const gap = CHECK_DOT_GAP;
      const x1 = CHECK_DOT_X1; // いちばん右の丸の中心
      for (let i = 0; i < this.checkerNeeded; i++) {
        const cx = x1 - (this.checkerNeeded - 1 - i) * gap;
        g.beginPath();
        g.arc(cx, y, r, 0, Math.PI * 2);
        g.fillStyle = i < this.checkerPoints ? "#40e0ff" : "#333a55";
        g.fill();
        g.strokeStyle = "#888";
        g.lineWidth = 2;
        g.stroke();
      }
      g.textAlign = "right";
      g.font = `bold 28px ${FONT}`;
      g.fillStyle = "#ffffff";
      g.fillText("CHECK", x1 - (this.checkerNeeded - 1) * gap - r - 14, y);
    }
  }

  private renderWin(blink: boolean): void {
    const g = this.g;
    g.fillStyle = "rgba(0,0,0,0.55)";
    g.fillRect(0, 150, W, 180);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `900 92px ${FONT}`;
    g.lineWidth = 10;
    g.strokeStyle = "#7a1000";
    g.strokeText("大当たり！", W / 2, 210);
    g.fillStyle = blink ? "#fff27a" : "#ffb020";
    g.fillText("大当たり！", W / 2, 210);
    g.font = `bold ${this.lastFirst ? 42 : 48}px ${FONT}`;
    g.fillStyle = "#fff";
    const first = this.lastFirst ? "（初回 ×2）" : "";
    g.fillText(`${SYMBOL_NAMES[this.winSymbol]} そろい　+${this.lastWin} 枚${first}`, W / 2, 290);
  }

  private renderBanner(text: string, color: string, alpha: number): void {
    const g = this.g;
    g.fillStyle = `rgba(0,0,0,${alpha * 0.6})`;
    g.fillRect(0, 195, W, 90);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `bold 56px ${FONT}`;
    g.fillStyle = color;
    g.fillText(text, W / 2, 240);
  }
}

// ---------------------------------------------------------------
// 図柄の絵
// ---------------------------------------------------------------

function drawSymbol(g: CanvasRenderingContext2D, sym: number, x: number, y: number, s: number): void {
  g.save();
  g.textAlign = "center";
  g.textBaseline = "middle";
  switch (sym) {
    case 0: {
      // 7
      g.font = `italic 900 ${s * 1.35}px "Arial Black", Arial, sans-serif`;
      const grad = g.createLinearGradient(0, y - s * 0.6, 0, y + s * 0.6);
      grad.addColorStop(0, "#ff6a5a");
      grad.addColorStop(1, "#b00010");
      g.lineWidth = 10;
      g.strokeStyle = "#400";
      g.strokeText("7", x, y + 4);
      g.fillStyle = grad;
      g.fillText("7", x, y + 4);
      break;
    }
    case 1: {
      // BAR
      g.beginPath();
      g.roundRect(x - s * 0.85, y - s * 0.38, s * 1.7, s * 0.76, 10);
      g.fillStyle = "#1a1a1a";
      g.fill();
      g.lineWidth = 5;
      g.strokeStyle = "#d0d0d0";
      g.stroke();
      g.font = `900 ${s * 0.5}px "Arial Black", Arial, sans-serif`;
      g.fillStyle = "#ffffff";
      g.fillText("BAR", x, y + 2);
      break;
    }
    case 2: {
      // 星
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? s * 0.62 : s * 0.26;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        g.lineTo(x + r * Math.cos(a), y + 4 + r * Math.sin(a));
      }
      g.closePath();
      const grad = g.createRadialGradient(x, y - s * 0.2, 2, x, y, s * 0.7);
      grad.addColorStop(0, "#fffbd0");
      grad.addColorStop(1, "#f0a800");
      g.fillStyle = grad;
      g.fill();
      g.lineWidth = 5;
      g.strokeStyle = "#a05a00";
      g.stroke();
      break;
    }
    case 3: {
      // ベル
      const grad = g.createLinearGradient(x - s * 0.6, 0, x + s * 0.6, 0);
      grad.addColorStop(0, "#c98a00");
      grad.addColorStop(0.4, "#ffe680");
      grad.addColorStop(1, "#b07000");
      g.beginPath();
      g.moveTo(x - s * 0.15, y - s * 0.45);
      g.bezierCurveTo(x - s * 0.5, y - s * 0.42, x - s * 0.38, y + s * 0.1, x - s * 0.62, y + s * 0.34);
      g.lineTo(x + s * 0.62, y + s * 0.34);
      g.bezierCurveTo(x + s * 0.38, y + s * 0.1, x + s * 0.5, y - s * 0.42, x + s * 0.15, y - s * 0.45);
      g.closePath();
      g.fillStyle = grad;
      g.fill();
      g.lineWidth = 4;
      g.strokeStyle = "#7a4a00";
      g.stroke();
      g.beginPath();
      g.arc(x, y - s * 0.5, s * 0.09, 0, Math.PI * 2);
      g.arc(x, y + s * 0.44, s * 0.12, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      break;
    }
    case 4: {
      // チェリー
      g.lineWidth = 5;
      g.strokeStyle = "#2a8a2a";
      g.beginPath();
      g.moveTo(x - s * 0.28, y + s * 0.1);
      g.quadraticCurveTo(x - s * 0.15, y - s * 0.35, x + s * 0.12, y - s * 0.5);
      g.moveTo(x + s * 0.26, y + s * 0.15);
      g.quadraticCurveTo(x + s * 0.2, y - s * 0.25, x + s * 0.12, y - s * 0.5);
      g.stroke();
      g.fillStyle = "#3cb043";
      g.beginPath();
      g.ellipse(x + s * 0.3, y - s * 0.48, s * 0.2, s * 0.09, -0.4, 0, Math.PI * 2);
      g.fill();
      for (const [cx, cy] of [
        [x - s * 0.28, y + s * 0.28],
        [x + s * 0.26, y + s * 0.33],
      ]) {
        const grad = g.createRadialGradient(cx - s * 0.08, cy - s * 0.08, 2, cx, cy, s * 0.26);
        grad.addColorStop(0, "#ff8080");
        grad.addColorStop(1, "#a00010");
        g.fillStyle = grad;
        g.beginPath();
        g.arc(cx, cy, s * 0.24, 0, Math.PI * 2);
        g.fill();
      }
      break;
    }
  }
  g.restore();
}
