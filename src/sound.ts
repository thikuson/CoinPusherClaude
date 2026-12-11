// 効果音（音声ファイルを使わず、Web Audio で金属音を合成する）

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

// 1 秒あたりの発音数の上限（大量の衝突で音が割れないようにする）
const MAX_PER_SEC = 40;
let budget = MAX_PER_SEC;
let lastRefill = 0;

// 音の設定（main.ts が設定する）。音量は 0〜10 の 11 段階で、5 のときに元の大きさ（0.5）になる
let volumeLevel = 5;
let soundOn = true;
let audioPaused = false; // 一時停止中か（鳴っている途中の音も含めて止める）

function masterGain(): number {
  return soundOn ? volumeLevel / 10 : 0;
}

/** 音の ON/OFF と音量（0〜10）を設定する */
export function setSoundSettings(on: boolean, level: number): void {
  soundOn = on;
  volumeLevel = Math.max(0, Math.min(10, level));
  if (ctx && master) master.gain.setTargetAtTime(masterGain(), ctx.currentTime, 0.02);
}

/** ブラウザの制限により、ユーザー操作の後に呼んで音声を有効にする */
export function unlockAudio(): void {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = masterGain();
    master.connect(ctx.destination);
  }
  if (ctx.state === "suspended" && !audioPaused) void ctx.resume();
}

/** 一時停止のときに、鳴っている途中の音も含めてすべての音を止める（再開すると続きから鳴る） */
export function setAudioPaused(p: boolean): void {
  audioPaused = p;
  if (!ctx) return;
  if (p) void ctx.suspend();
  else void ctx.resume();
}

function takeBudget(): boolean {
  if (!ctx) return false;
  const now = ctx.currentTime;
  budget = Math.min(MAX_PER_SEC, budget + (now - lastRefill) * MAX_PER_SEC);
  lastRefill = now;
  if (budget < 1) return false;
  budget -= 1;
  return true;
}

/**
 * コイン同士・台とぶつかったときの「チャリン」という音
 * @param strength 0〜1 の強さ
 * @param pitch 音の高さの倍率
 */
export function playClink(strength: number, pitch = 1): void {
  if (!ctx || !master || ctx.state !== "running") return;
  if (!takeBudget()) return;

  const t = ctx.currentTime;
  const vol = Math.min(1, Math.max(0, strength)) * 0.25;
  const base = (2600 + Math.random() * 1800) * pitch;
  const decay = 0.06 + Math.random() * 0.1;

  // 金属らしい音にするため、整数倍でない倍音を重ねる
  for (const [ratio, amp] of [
    [1, 1],
    [2.76, 0.5],
    [5.4, 0.25],
  ] as const) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = base * ratio * 0.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol * amp, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay / ratio + 0.02);
    osc.connect(g).connect(master);
    osc.start(t);
    osc.stop(t + decay + 0.05);
  }
}

/** 受け皿にコインが入ったときの音（少し長めで明るい音） */
export function playWin(): void {
  if (!ctx || !master || ctx.state !== "running") return;
  const t = ctx.currentTime;
  for (const [freq, delay] of [
    [1760, 0],
    [2349, 0.05],
  ] as const) {
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t + delay);
    g.gain.exponentialRampToValueAtTime(0.12, t + delay + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.25);
    osc.connect(g).connect(master);
    osc.start(t + delay);
    osc.stop(t + delay + 0.3);
  }
}

/**
 * 奥の壁に当たったときの「カン」という重めの音
 * （短い雑音を帯域で絞った打撃音に、低めの金属的な響きを重ねる）
 * @param strength 0〜1 の強さ
 */
export function playThunk(strength: number): void {
  if (!ctx || !master || ctx.state !== "running") return;
  if (!takeBudget()) return;
  const t = ctx.currentTime;
  const vol = Math.min(1, Math.max(0, strength)) * 0.45;

  // 打撃の「カッ」という部分：ごく短い雑音
  const len = Math.floor(ctx.sampleRate * 0.05);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const noise = ctx.createBufferSource();
  noise.buffer = buf;
  const band = ctx.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.value = 1400 + Math.random() * 400;
  band.Q.value = 2;
  const ng = ctx.createGain();
  ng.gain.value = vol;
  noise.connect(band).connect(ng).connect(master);
  noise.start(t);

  // 響きの「ーン」という部分
  for (const [freq, amp] of [
    [620 + Math.random() * 60, 0.6],
    [1710 + Math.random() * 80, 0.3],
  ] as const) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol * amp, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    osc.connect(g).connect(master);
    osc.start(t);
    osc.stop(t + 0.2);
  }
}

// ---------------------------------------------------------------
// スロット演出の音
// ---------------------------------------------------------------

/** 単純な音を 1 つ鳴らす（start は今からの秒数） */
function tone(
  freq: number,
  start: number,
  dur: number,
  type: OscillatorType = "square",
  vol = 0.06,
  endFreq?: number,
): void {
  if (!ctx || !master || ctx.state !== "running") return;
  const t = ctx.currentTime + start;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(master);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

/** リールが回り始めたときの音 */
export function playReelStart(): void {
  tone(300, 0, 0.25, "sawtooth", 0.05, 900);
}

/** リールが 1 つ止まったときの「カッ」という音 */
export function playReelStop(): void {
  tone(1200, 0, 0.06, "square", 0.07, 600);
}

/** リーチになったときの、上がっていく音 */
export function playReach(): void {
  [660, 880, 1100, 1320].forEach((f, i) => tone(f, i * 0.09, 0.12, "square", 0.05));
  [660, 880, 1100, 1320].forEach((f, i) => tone(f, 0.45 + i * 0.09, 0.12, "square", 0.05));
}

/** 当たったときのファンファーレ */
export function playFanfare(): void {
  const notes = [523, 659, 784, 1047, 784, 1047];
  const times = [0, 0.12, 0.24, 0.36, 0.56, 0.68];
  notes.forEach((f, i) => tone(f, times[i], i === notes.length - 1 ? 0.7 : 0.14, "triangle", 0.12));
  // 最後に和音を重ねる
  for (const f of [523, 659, 784]) tone(f, 0.68, 0.7, "square", 0.025);
}

/** リーチが外れたときの、下がっていく音 */
export function playMiss(): void {
  tone(440, 0, 0.18, "triangle", 0.08);
  tone(330, 0.18, 0.35, "triangle", 0.08, 260);
}

/** チェッカーをコインが通ったときの「ピロリン」という音 */
export function playChecker(): void {
  [988, 1319, 1976].forEach((f, i) => tone(f, i * 0.06, 0.12, "square", 0.05));
}

/** JP 抽選の玉が出てきたときの、転がる前ぶれの音 */
export function playBallRelease(): void {
  tone(200, 0, 0.4, "triangle", 0.1, 600);
  tone(600, 0.4, 0.3, "square", 0.04, 1200);
}

/** JP（ジャックポット）に当たったときの、長めのファンファーレ */
export function playJackpot(): void {
  const melody = [523, 523, 523, 659, 784, 659, 784, 1047, 1047, 1047];
  melody.forEach((f, i) => tone(f, i * 0.13, i === melody.length - 1 ? 1.2 : 0.12, "square", 0.06));
  for (const f of [523, 659, 784, 1047]) tone(f, 1.17, 1.3, "triangle", 0.06);
}

/** 一掃したときの、うなりながら上がっていく音と、決めの和音 */
export function playSweep(): void {
  tone(120, 0, 1.6, "sawtooth", 0.05, 480);
  tone(180, 0.1, 1.5, "square", 0.025, 720);
  [784, 988, 1175, 1568].forEach((f, i) => tone(f, 0.3 + i * 0.08, 0.18, "square", 0.04));
  for (const f of [523, 784, 1047]) tone(f, 1.6, 0.6, "triangle", 0.07);
}

// ---------------------------------------------------------------
// バトルモードの音
// ---------------------------------------------------------------

/** 攻撃が当たったときの「ドカッ」という音（combo が大きいほど高く鳴る） */
export function playHit(combo = 1): void {
  if (!ctx || !master || ctx.state !== "running") return;
  const t = ctx.currentTime;
  // 打撃の雑音
  const len = Math.floor(ctx.sampleRate * 0.12);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
  const noise = ctx.createBufferSource();
  noise.buffer = buf;
  const low = ctx.createBiquadFilter();
  low.type = "lowpass";
  low.frequency.value = 1800;
  const ng = ctx.createGain();
  ng.gain.value = 0.35;
  noise.connect(low).connect(ng).connect(master);
  noise.start(t);
  const up = Math.min(6, combo - 1) * 40;
  tone(180 + up, 0, 0.16, "square", 0.08, 60);
}

/** 攻撃をかわしたときの「ヒュン」という音 */
export function playDodge(): void {
  tone(900, 0, 0.18, "sine", 0.08, 2400);
}

/** スキルを使ったときの、上がっていく音 */
export function playSkill(): void {
  [523, 784, 1047, 1568].forEach((f, i) => tone(f, i * 0.06, 0.2, "square", 0.05));
  tone(200, 0, 0.5, "sawtooth", 0.03, 800);
}

/** HP が回復したときの音 */
export function playHeal(): void {
  [784, 988, 1319, 1568].forEach((f, i) => tone(f, i * 0.08, 0.25, "triangle", 0.07));
}

/** ターンが変わったときの音 */
export function playTurn(): void {
  tone(660, 0, 0.1, "square", 0.05);
  tone(990, 0.1, 0.18, "square", 0.05);
}

/** 勝ったときのファンファーレ */
export function playVictory(): void {
  const melody = [523, 659, 784, 1047, 988, 1047, 1319];
  const times = [0, 0.14, 0.28, 0.42, 0.7, 0.84, 1.0];
  melody.forEach((f, i) => tone(f, times[i], i === melody.length - 1 ? 1.2 : 0.16, "square", 0.06));
  for (const f of [523, 659, 784, 1047]) tone(f, 1.0, 1.4, "triangle", 0.05);
}

/**
 * 優勝したときの、長めのファンファーレ（約 6 秒）。
 * 前ぶれの連打 → 上がっていく主旋律 → もう一度高く繰り返す → 長く伸ばす和音、の順に鳴らす
 */
export function playChampion(): void {
  // 前ぶれ：同じ音を 3 回たたいてから、上へ駆け上がる
  [392, 392, 392].forEach((f, i) => tone(f, i * 0.12, 0.1, "square", 0.05));
  [392, 523, 659, 784].forEach((f, i) => tone(f, 0.42 + i * 0.07, 0.09, "square", 0.05));
  // 主旋律（低音の和音を、拍ごとに添える）
  const beat = 0.22;
  const t0 = 0.8;
  const melody: [number, number][] = [
    [1047, 2], [784, 1], [880, 1], [1047, 2], [1175, 2],
    [1319, 3], [1175, 1], [1047, 2], [880, 2],
    [988, 2], [1047, 2], [1175, 2], [1319, 2],
    [1568, 6],
  ];
  let t = t0;
  for (const [f, len] of melody) {
    tone(f, t, beat * len * 0.92, "square", 0.055);
    tone(f / 2, t, beat * len * 0.9, "triangle", 0.05);
    t += beat * len;
  }
  // 最後に、長く伸ばす和音と、高いきらめき
  for (const f of [523, 659, 784, 1047, 1319]) tone(f, t, 2.2, "triangle", 0.045);
  [2093, 2637, 3136, 4186].forEach((f, i) => tone(f, t + 0.1 + i * 0.09, 0.25, "sine", 0.03));
}

/** 花火が開いたときの、小さく弾ける音 */
export function playFirework(): void {
  tone(180 + Math.random() * 80, 0, 0.25, "sawtooth", 0.025, 60);
  tone(1800 + Math.random() * 600, 0.02, 0.18, "sine", 0.015, 900);
}

/** 成績の数字を数え終えたときの、短い「ピッ」という音 */
export function playTally(): void {
  tone(1319, 0, 0.07, "square", 0.035);
  tone(1760, 0.05, 0.1, "square", 0.03);
}

/** 負けたときの、下がっていく音 */
export function playDefeat(): void {
  [523, 466, 415, 349].forEach((f, i) => tone(f, i * 0.28, 0.32, "triangle", 0.08));
  tone(262, 1.12, 1.0, "triangle", 0.08, 180);
}

/** HP が 0 になった瞬間の、重く響く音（スローモーションに合わせて低く長く鳴らす） */
export function playKo(): void {
  playHit(7);
  tone(90, 0, 1.6, "sawtooth", 0.07, 40);
  tone(1200, 0.05, 1.2, "triangle", 0.05, 300);
}
