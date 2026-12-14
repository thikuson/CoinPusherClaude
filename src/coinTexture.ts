// コインの表・裏・縁（ふち）の見た目（画像ファイルを使わず、Canvas で描いて作る）
//
// まず「高さの画像」（白いほど盛り上がっている）を描き、そこから
//   ・色の画像：盛り上がった所は明るい金色、くぼんだ所は暗い金色
//   ・凹凸の画像（バンプマップ）：光の当たり方で立体的に見せる
// の 2 つを作る。表は星、裏は数字の「1」の模様にして、表裏がひと目でわかるようにする。

import * as THREE from "three";

const SIZE = 256; // 表・裏の画像の大きさ（ピクセル）
const C = SIZE / 2; // 画像の中心

/** コインの色合い（くぼんだ所・盛り上がった所の色と、縁の色） */
export interface CoinPalette {
  dark: number[];
  light: number[];
  edge: number;
}
// ふだんの金色
const GOLD: CoinPalette = { dark: [120, 74, 12], light: [255, 222, 120], edge: 0xe8b84a };
/** 青みがかった銀色（バトルの同時モードで、右のチームのコインに使う） */
export const SILVER_BLUE: CoinPalette = { dark: [24, 70, 120], light: [200, 240, 255], edge: 0x7cc8f0 };

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  return [canvas, canvas.getContext("2d")!];
}

/** 5 つの角を持つ星の形をパスに加える */
function starPath(g: CanvasRenderingContext2D, x: number, y: number, outer: number, inner: number): void {
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    g.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
  }
  g.closePath();
}

/**
 * 円に沿って文字を並べる
 * @param top true なら上側に時計回り、false なら下側に反時計回りで並べる（どちらも左から右へ読める）
 */
function arcText(g: CanvasRenderingContext2D, text: string, radius: number, fontPx: number, top: boolean): void {
  g.font = `bold ${fontPx}px Arial, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const spacing = fontPx * 0.12;
  const widths = [...text].map((ch) => g.measureText(ch).width + spacing);
  const total = widths.reduce((a, b) => a + b, 0) / radius;
  let a = (top ? -Math.PI / 2 : Math.PI / 2) + (top ? -total / 2 : total / 2);
  [...text].forEach((ch, i) => {
    const half = widths[i] / 2 / radius;
    a += top ? half : -half;
    g.save();
    g.translate(C + radius * Math.cos(a), C + radius * Math.sin(a));
    g.rotate(top ? a + Math.PI / 2 : a - Math.PI / 2);
    g.fillText(ch, 0, 0);
    g.restore();
    a += top ? half : -half;
  });
}

/** 表と裏で共通の、外周のふちと地の面 */
function drawBase(g: CanvasRenderingContext2D): void {
  // 地（くぼんだ面）
  g.fillStyle = "#4a4a4a";
  g.fillRect(0, 0, SIZE, SIZE);
  // 外周のふち（いちばん盛り上がっている）
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.arc(C, C, C, 0, Math.PI * 2);
  g.arc(C, C, C * 0.86, 0, Math.PI * 2, true);
  g.fill();
  // ふちの内側の細い輪
  g.strokeStyle = "#b0b0b0";
  g.lineWidth = 3;
  g.beginPath();
  g.arc(C, C, C * 0.8, 0, Math.PI * 2);
  g.stroke();
}

/** 表：大きな星と、そのまわりの粒の輪 */
function drawHeads(g: CanvasRenderingContext2D): void {
  drawBase(g);
  // 粒の輪
  g.fillStyle = "#e0e0e0";
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    g.beginPath();
    g.arc(C + C * 0.71 * Math.cos(a), C + C * 0.71 * Math.sin(a), 4.5, 0, Math.PI * 2);
    g.fill();
  }
  // 大きな星（盛り上がり）と、その内側の段差
  g.fillStyle = "#ffffff";
  starPath(g, C, C + 4, C * 0.58, C * 0.25);
  g.fill();
  g.fillStyle = "#c8c8c8";
  starPath(g, C, C + 4, C * 0.36, C * 0.16);
  g.fill();
}

/** 裏：数字の「1」と、円に沿った文字 */
function drawTails(g: CanvasRenderingContext2D): void {
  drawBase(g);
  g.fillStyle = "#e8e8e8";
  arcText(g, "GAME MEDAL", C * 0.67, 22, true);
  arcText(g, "★ ★ ★", C * 0.67, 18, false);
  // 中央の数字
  g.fillStyle = "#ffffff";
  g.font = "900 120px Arial Black, Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("1", C, C + 6);
}

/** 高さの画像から、色の画像と凹凸の画像を作る */
function makeFaceTextures(draw: (g: CanvasRenderingContext2D) => void, pal: CoinPalette): [THREE.Texture, THREE.Texture] {
  const [height, hg] = createCanvas(SIZE, SIZE);
  draw(hg);

  // 凹凸の画像：少しぼかして、段差をなめらかにする
  const [bump, bg] = createCanvas(SIZE, SIZE);
  bg.filter = "blur(1.5px)";
  bg.drawImage(height, 0, 0);

  // 色の画像：高さに応じて暗い金色〜明るい金色にする
  const [color, cg] = createCanvas(SIZE, SIZE);
  const src = hg.getImageData(0, 0, SIZE, SIZE).data;
  const out = cg.createImageData(SIZE, SIZE);
  for (let i = 0; i < src.length; i += 4) {
    const h = src[i] / 255;
    for (let k = 0; k < 3; k++) out.data[i + k] = pal.dark[k] + (pal.light[k] - pal.dark[k]) * h;
    out.data[i + 3] = 255;
  }
  cg.putImageData(out, 0, 0);

  const colorTex = new THREE.CanvasTexture(color);
  colorTex.colorSpace = THREE.SRGBColorSpace;
  colorTex.anisotropy = 4;
  const bumpTex = new THREE.CanvasTexture(bump);
  return [colorTex, bumpTex];
}

/** 縁のギザギザ（縦の溝） */
function makeEdgeTexture(): THREE.Texture {
  const RIDGES = 120;
  const [canvas, g] = createCanvas(RIDGES * 8, 4);
  g.fillStyle = "#303030";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = "#ffffff";
  for (let i = 0; i < RIDGES; i++) g.fillRect(i * 8 + 1, 0, 4, canvas.height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/**
 * コイン用の材質を作る。CylinderGeometry の面の順番（側面・上面・下面）に合わせて
 * [縁, 表, 裏] の配列で返す
 */
export function createCoinMaterials(pal: CoinPalette = GOLD): THREE.Material[] {
  const common = { metalness: 1.0, roughness: 0.3 };
  const [headsColor, headsBump] = makeFaceTextures(drawHeads, pal);
  const [tailsColor, tailsBump] = makeFaceTextures(drawTails, pal);
  const edge = new THREE.MeshStandardMaterial({
    ...common,
    color: pal.edge,
    bumpMap: makeEdgeTexture(),
    bumpScale: 2,
  });
  const heads = new THREE.MeshStandardMaterial({ ...common, map: headsColor, bumpMap: headsBump, bumpScale: 3 });
  const tails = new THREE.MeshStandardMaterial({ ...common, map: tailsColor, bumpMap: tailsBump, bumpScale: 3 });
  return [edge, heads, tails];
}
