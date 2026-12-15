// バトルモードの調整用の自動対戦（?battle&sim=回数）

import { CHARS, CHAR_IDS, type CharId } from "./battleChars";
import { LIVE, SIM_CPU_LEVELS, SIM_ROUNDS, STEP, urlParams } from "./battleConfig";
import { bs, stats, turnNumber } from "./battleState";
import { camera, renderer, scene } from "./battleBoard";
import { stepPhysics } from "./battlePhysics";
import { launchFallTrails, updatePhase } from "./battleTurn";
import { updateCpu } from "./battleCpu";
import { createTournament } from "./battleTournament";
import { startMatch } from "./battleMatch";
import { syncMeshes } from "./battle";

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
  dmg?: number[]; // 与えたダメージの合計
  dmgEarly?: number[]; // 同時モードで、最初のゴールドラッシュまでに与えたダメージ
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
/** 結果を保存する名前（CPU の強さを指定したときは、強さごとに分ける） */
const simKey = `simResults_${LIVE ? "live_" : ""}${["liveStat", "power", "lower"].map((k) => (urlParams.has(k) ? `${k}${urlParams.get(k)}_` : "")).join("")}${simShard.k}_${simShard.m}${urlParams.has("cpu") ? `_cpu${SIM_CPU_LEVELS.join("-")}` : ""}`;
let simTotal = 0;
let simTicks = 0; // いまの試合で進めた物理のステップ数
let simNext = false; // 勝負がついたので、次の試合へ進む
let simStartedAt = 0;
let simPanel: HTMLDivElement;
let simLastDraw = 0;

/** 総当たりの組み合わせを作り、最初の試合を始める */
export function startSim(): void {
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
    const saved = JSON.parse(localStorage.getItem(simKey) ?? "[]") as SimResult[];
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
    bs.phase = "select"; // 物理を止める
    simDraw(true);
    console.log("[sim] 終了", JSON.stringify(simResults));
    return;
  }
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k].fill(0);
  simTicks = 0;
  startMatch([CHARS[pair[1]]], [CHARS[pair[0]]]);
}

/** 勝負がついたときに結果を記録する（endGame から呼ぶ） */
export function simRecord(winner: 0 | 1 | 2, reason: string, how?: SimResult["how"]): void {
  const two = (arr: number[]) => [arr[0], arr[1]];
  simResults.push({
    a: bs.fighters[0].char.id,
    b: bs.fighters[1].char.id,
    winner: winner === 0 ? "a" : winner === 1 ? "b" : "draw",
    how: how ?? (reason.includes("K.O.") ? "ko" : reason.includes("手持ち") ? "empty" : "judge"),
    turns: turnNumber(),
    hp: bs.fighters.map((f) => f.hp),
    hand: bs.fighters.map((f) => f.hand),
    put: two(stats.put),
    won: two(stats.won),
    skill: two(stats.skill),
    side: two(stats.side),
    maxCombo: two(stats.maxCombo),
    dmg: two(stats.dmg),
    dmgEarly: two(stats.dmgEarly),
    gameSec: Math.round(simTicks * STEP),
  });
  try {
    localStorage.setItem(simKey, JSON.stringify(simResults));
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
  bs.screen.update(STEP, false);
  bs.koHold = Math.max(0, bs.koHold - STEP);
  simTicks++;
  if (bs.phase !== "over" && simTicks * STEP > SIM_MAX_SEC) {
    bs.phase = "over";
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
    if (bs.phase === "select") break; // すべて終わった
    simTick();
  }
  if (performance.now() - simLastDraw > 1000) simDraw(false);
  if (bs.phase !== "select") simChannel.port2.postMessage(0);
}

/** 進み具合と、キャラごとの集計を表示する（1 秒に 1 回。台の様子も描く） */
function simDraw(done: boolean): void {
  simLastDraw = performance.now();
  if (!done && bs.screen) {
    syncMeshes();
    renderer.render(scene, camera);
  }
  const rows = CHAR_IDS.map((id) => {
    let n = 0, w = 0, d = 0, ko = 0, empty = 0, judge = 0, koLoss = 0, emptyLoss = 0, sk = 0, turns = 0, sec = 0, put = 0, dealt = 0, taken = 0, early = 0;
    for (const r of simResults) {
      const me = r.a === id ? 0 : r.b === id ? 1 : -1;
      if (me < 0) continue;
      n++;
      turns += r.turns;
      sec += r.gameSec;
      put += r.put[me];
      dealt += r.dmg?.[me] ?? 0;
      taken += r.dmg?.[1 - me] ?? 0;
      early += r.dmgEarly?.[me] ?? 0;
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
    const avg = (v: number) => (n ? v / n : 0);
    return { name: CHARS[id].name, n, w, d, pct, ko, empty, judge, koLoss, emptyLoss, sk: avg(sk), turns: avg(turns), sec: avg(sec), put: avg(put), dealt: avg(dealt), taken: avg(taken), early: avg(early) };
  }).sort((x, y) => y.pct - x.pct);
  const pad = (v: string | number, w: number) => String(v).padStart(w);
  const min = (performance.now() - simStartedAt) / 60000;
  let text = `${LIVE ? "【同時】" : ""}自動対戦 ${simResults.length} / ${simTotal} 試合（${min.toFixed(1)} 分）${done ? "　完了" : ""}\n`;
  if (!done && bs.fighters) text += `いま：${bs.fighters[0].char.name} 対 ${bs.fighters[1].char.name}　TURN ${turnNumber()}　HP ${bs.fighters[0].hp} / ${bs.fighters[1].hp}　手持ち ${bs.fighters[0].hand} / ${bs.fighters[1].hand}\n`;
  if (urlParams.has("cpu")) {
    // 強さの違う CPU を戦わせたときは、左（強さ ${SIM_CPU_LEVELS[0]}）の勝率を出す（キャラは左右を入れ替えて戦うので、キャラの差は打ち消し合う）
    const n = simResults.length;
    const w = simResults.filter((r) => r.winner === "a").length + simResults.filter((r) => r.winner === "draw").length / 2;
    text += `CPU の強さ：左 ${SIM_CPU_LEVELS[0]} 対 右 ${SIM_CPU_LEVELS[1]}　左の勝率 ${n ? ((w / n) * 100).toFixed(0) : "-"}%（${n} 試合）\n`;
  }
  if (LIVE) {
    // 同時モード：手持ちで負けることはないので、決着までの秒数・投入した枚数・与えた／受けたダメージを出す
    text += `\nキャラ       試合 勝率   勝(KO/判) 負  引分 秒/試合 投入 与ダメ 前半与 受ダメ スキル\n`;
    for (const r of rows) {
      text += `${r.name.padEnd(5, "　")} ${pad(r.n, 4)} ${pad(r.pct.toFixed(0), 4)}%  ${pad(r.w, 3)}(${r.ko}/${r.judge})  ${pad(r.n - r.w - r.d, 3)} ${pad(r.d, 3)}  ${pad(r.sec.toFixed(0), 6)} ${pad(r.put.toFixed(0), 4)} ${pad(r.dealt.toFixed(0), 6)} ${pad(r.early.toFixed(0), 6)} ${pad(r.taken.toFixed(0), 6)} ${pad(r.sk.toFixed(1), 5)}\n`;
    }
  } else {
    text += `\nキャラ       試合 勝率   勝(KO/手/判) 負(KO/手) 引分 スキル/試合\n`;
    for (const r of rows) {
      text += `${r.name.padEnd(5, "　")} ${pad(r.n, 4)} ${pad(r.pct.toFixed(0), 4)}%  ${pad(r.w, 3)}(${r.ko}/${r.empty}/${r.judge})  ${pad(r.n - r.w - r.d, 3)}(${r.koLoss}/${r.emptyLoss})  ${pad(r.d, 3)}  ${r.sk.toFixed(1)}\n`;
    }
  }
  simPanel.textContent = text;
}
