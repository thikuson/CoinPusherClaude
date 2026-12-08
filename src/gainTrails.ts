// コインを獲得したときの「光の軌跡」の演出
//
// 受け皿に落ちたコインの位置から光の玉が飛び出し、尾を引きながら弧を描いて
// 画面上の目的地（獲得枚数の表示や、スクリーンの CHECK の丸）まで飛んでいく。
// 目的地に着いたら小さく光が弾け、呼び出し元に知らせる（そこで数字を反映する）。
// 3D の台の上ではなく、画面全体に重ねた 2D のキャンバスに描く。

/** 画面上の位置（CSS ピクセル） */
export interface ScreenPoint {
  x: number;
  y: number;
}

interface Trail {
  from: ScreenPoint;
  /** 目的地（カメラが動いても追いかけられるよう、毎フレーム求め直す） */
  to: () => ScreenPoint;
  /** 弧のふくらみ（左右どちらへふくらむかと、その大きさ） */
  bend: number;
  color: string;
  /** 光の玉の中心の色 */
  core: string;
  size: number;
  duration: number;
  time: number;
  /** 通ってきた位置（尾を描くのに使う） */
  history: ScreenPoint[];
  onArrive: () => void;
}

interface Burst {
  x: number;
  y: number;
  color: string;
  size: number;
  time: number;
}

const TAIL_LENGTH = 14; // 尾として残す位置の数
const BURST_TIME = 0.35; // 着いたときに光が弾ける時間（秒）

export class GainTrails {
  private readonly canvas = document.createElement("canvas");
  private readonly g = this.canvas.getContext("2d")!;
  private readonly trails: Trail[] = [];
  private readonly bursts: Burst[] = [];

  constructor() {
    this.canvas.id = "gainTrails";
    document.body.appendChild(this.canvas);
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  /** 飛んでいる途中の光の数 */
  get count(): number {
    return this.trails.length;
  }

  /**
   * 光の玉を 1 つ飛ばす
   * @param from 出発点
   * @param to 目的地を返す関数
   * @param color 色（CSS の色）
   * @param duration 目的地に着くまでの秒数
   * @param size 光の玉の大きさ（半径、CSS ピクセル）
   * @param onArrive 目的地に着いたときに呼ばれる
   * @param core 光の玉の中心の色（省略すると白く光る）
   */
  spawn(
    from: ScreenPoint,
    to: () => ScreenPoint,
    color: string,
    duration: number,
    size: number,
    onArrive: () => void,
    core = "#ffffff",
  ): void {
    this.trails.push({
      from,
      to,
      bend: (Math.random() * 2 - 1) * 0.35,
      color,
      core,
      size,
      duration,
      time: 0,
      history: [],
      onArrive,
    });
  }

  /** 飛んでいる途中の光を、着いたときの処理をせずにすべて消す（試合をやり直すときなど） */
  clear(): void {
    this.trails.length = 0;
    this.bursts.length = 0;
  }

  /** 毎フレーム呼ぶ：光を進めて描く */
  update(dt: number): void {
    const g = this.g;
    g.clearRect(0, 0, window.innerWidth, window.innerHeight);
    g.globalCompositeOperation = "lighter"; // 光が重なると明るくなるようにする

    for (let i = this.trails.length - 1; i >= 0; i--) {
      const tr = this.trails[i];
      tr.time += dt;
      const t = Math.min(1, tr.time / tr.duration);
      const pos = this.pointOnPath(tr, easeInOut(t));
      tr.history.push(pos);
      if (tr.history.length > TAIL_LENGTH) tr.history.shift();
      this.drawTrail(tr);
      if (t >= 1) {
        this.trails.splice(i, 1);
        this.bursts.push({ x: pos.x, y: pos.y, color: tr.color, size: tr.size, time: 0 });
        tr.onArrive();
      }
    }

    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.time += dt;
      const k = b.time / BURST_TIME;
      if (k >= 1) {
        this.bursts.splice(i, 1);
        continue;
      }
      // 広がりながら薄くなる輪
      g.globalAlpha = 1 - k;
      g.strokeStyle = b.color;
      g.lineWidth = 3;
      g.beginPath();
      g.arc(b.x, b.y, b.size * (1 + k * 3), 0, Math.PI * 2);
      g.stroke();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  /** 出発点から目的地まで、左右どちらかへふくらんだ弧の上の点を求める（t は 0〜1） */
  private pointOnPath(tr: Trail, t: number): ScreenPoint {
    const a = tr.from;
    const b = tr.to();
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    // 2 点の中間から、進む向きに垂直な方向へずらした点を通る曲線にする
    const cx = (a.x + b.x) / 2 - (dy / (dist || 1)) * dist * tr.bend;
    const cy = (a.y + b.y) / 2 + (dx / (dist || 1)) * dist * tr.bend;
    const u = 1 - t;
    return {
      x: u * u * a.x + 2 * u * t * cx + t * t * b.x,
      y: u * u * a.y + 2 * u * t * cy + t * t * b.y,
    };
  }

  /** 尾（だんだん細く薄くなる線）と、先頭の光の玉を描く */
  private drawTrail(tr: Trail): void {
    const g = this.g;
    const h = tr.history;
    g.lineCap = "round";
    g.strokeStyle = tr.color;
    for (let i = 1; i < h.length; i++) {
      const k = i / h.length;
      g.globalAlpha = k * 0.7;
      g.lineWidth = tr.size * 1.4 * k;
      g.beginPath();
      g.moveTo(h[i - 1].x, h[i - 1].y);
      g.lineTo(h[i].x, h[i].y);
      g.stroke();
    }
    const head = h[h.length - 1];
    const glow = g.createRadialGradient(head.x, head.y, 0, head.x, head.y, tr.size * 2.5);
    glow.addColorStop(0, tr.core);
    glow.addColorStop(0.3, tr.color);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    g.globalAlpha = 1;
    g.fillStyle = glow;
    g.beginPath();
    g.arc(head.x, head.y, tr.size * 2.5, 0, Math.PI * 2);
    g.fill();
  }

  private resize(): void {
    const dpr = Math.min(window.devicePixelRatio, 2);
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
}

/** 動き始めと着く直前をなめらかにする */
function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
}
