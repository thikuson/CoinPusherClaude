// バトルモードのトーナメント：組み合わせ、表の演出、VS の画面、デモの進め方

import { playHit, playReach, playReelStart, playReelStop, playTurn, unlockAudio } from "./sound";
import { CHARS, CHAR_IDS, type CharDef, type CharId, getSprite, makePortrait, variantOf } from "./battleChars";
import { usesTouchPad } from "./touchPad";
import { DEMO, DOUBLES, HUMANS, PLAYERS } from "./battleConfig";
import { bs, entryWho, playersLabel, slotsOf, tourStats } from "./battleState";
import { FAST_SPEED, fastForward } from "./battleHud";
import { DEMO_BRACKET_WAIT, DEMO_RESTART_WAIT, showChampionCeremony } from "./battleCeremony";
import { startMatch } from "./battleMatch";
import { PICK_ORDER, battleUrl } from "./battleSelect";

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
export const ROUND_NAMES = ["1 回戦", "準決勝", "決勝"];
/** 試合の名前（回戦の名前） */
export function roundName(): string {
  return ROUND_NAMES[tour.round];
}
/** トーナメントの 1 組（シングルスは 1 人、ダブルスは 2 人組） */
export type Entry = CharDef[];
/** 組の呼び名（ダブルスは「ネコ＆イヌ」） */
export function entryName(e: Entry): string {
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
export let tour: Tournament;
/** 大会で選んだキャラ（キャラを選ぶ順。「同じキャラでもう一度」に使う） */
export let tourPicks: CharId[] = [];
// シャドウの出る確率（元のキャラが出る確率 0.85 の、およそ 1/5 以下）
const SHADOW_RATE = 0.15;

export function shuffle<T>(a: T[]): T[] {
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

/** その組の試合を、くじで決めずに実際に戦うか（人のいる組。デモでは、全部の組の試合を戦って見せる） */
function isPlayedEntry(i: number): boolean {
  return DEMO || isHumanEntry(i);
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
export function createTournament(picks: CharId[]): void {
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
export function opponentOf(i: number, round: number): number {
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
export function roundWinners(round: number): number[] {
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
    if (isPlayedEntry(a) || isPlayedEntry(b)) continue;
    w[k] = Math.random() < 0.5 ? a : b;
  }
}

/**
 * 次に戦う人の試合へ進める。その試合より左の CPU 同士の試合は、先にくじで決める。
 * 回戦の人の試合が終わっていれば、残りの CPU 同士の試合を決めて次の回戦へ。
 * 人の組が全部負けていたら、残りをすべてくじで決める（out）。人の組が決勝に勝ったら round を 3 にする
 */
export function advanceTournament(): void {
  while (tour.round < 3) {
    const alive = aliveIn(tour.round);
    if (!alive.some(isPlayedEntry)) {
      // 人の組が全部負けた：残りの試合もくじで決めて、優勝者まで見せる
      tour.out = true;
      for (let r = tour.round; r < 3; r++) resolveCpuMatches(r);
      tour.match = -1;
      return;
    }
    const w = roundWinners(tour.round);
    const k = w.findIndex((x, kk) => x < 0 && matchEntries(tour.round, kk).some(isPlayedEntry));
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
export function championOf(): number {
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
export let matchEntrants: [number, number] = [-1, -1];

/** 試合の左右の組から、選手の番号ごとの操作する人を決める（番号の決まりは teamOf を参照） */
function setMatchPlayers(left: number, right: number): void {
  matchEntrants = [left, right];
  const l = tour.players[left];
  const r = tour.players[right];
  bs.matchPlayers = [];
  for (let k = 0; k < l.length; k++) bs.matchPlayers.push(l[k], r[k]);
}

export const bracketEl = document.createElement("div");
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
export function advanceBracket(dt: number): void {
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
export function skipBracket(): void {
  while (brView.step < brView.steps.length) advanceBracket(brView.steps[brView.step].dur - brView.t + 0.001);
}

function bracketLoop(now: number): void {
  if (!bracketEl.isConnected) return;
  const dt = Math.max(0, Math.min(0.1, (now - brView.last) / 1000));
  brView.last = now;
  advanceBracket(fastForward() ? dt * FAST_SPEED : dt);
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
    // デモ（人がいない）では、優勝した組のキャラの名前を出す
    const who = DEMO ? `${entryName(tour.entrants[champ])} ` : HUMANS > 1 ? `${playersLabel(tour.players[champ])} ` : "";
    head.innerHTML = `<h1 class="champ">${who}優勝！</h1>`;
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
const VS_TIME = 2000; // 出しておくミリ秒（以前の 2.6 秒では長く感じたので縮めた。「VS」が打ち付けられる動きは 1.2 秒ほどで終わる）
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
  const timer = window.setTimeout(finish, fastForward() ? VS_TIME / FAST_SPEED : VS_TIME);
  el.addEventListener("click", finish);
}

export function showBracket(): void {
  bs.phase = "bracket";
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

/**
 * 残り秒数を el に出しながら数え、0 になったら done を呼ぶ（一時停止中は数えない）
 * @param text 残り秒数から、出す文を作る
 */
export function demoCountdown(el: Element | null, sec: number, text: (s: number) => string, done: () => void): void {
  let left = sec;
  const show = () => {
    if (el) el.textContent = text(Math.ceil(left));
  };
  show();
  const id = window.setInterval(() => {
    if (bs.paused) return;
    left -= 0.25;
    if (left > 0) {
      show();
      return;
    }
    window.clearInterval(id);
    done();
  }, 250);
}
