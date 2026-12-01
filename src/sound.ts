// 効果音（音声ファイルを使わず、Web Audio で金属音を合成する）

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

// 1 秒あたりの発音数の上限（大量の衝突で音が割れないようにする）
const MAX_PER_SEC = 40;
let budget = MAX_PER_SEC;
let lastRefill = 0;

/** ブラウザの制限により、ユーザー操作の後に呼んで音声を有効にする */
export function unlockAudio(): void {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);
  }
  if (ctx.state === "suspended") void ctx.resume();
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
