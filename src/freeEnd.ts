// フリーモードのコンティニュー・ゲームオーバー・クリア

import { liveLineupOk } from "./battleConfig";
import { unlockAudio } from "./sound";
import { CLEAR_LEVEL, DEBUG_MODE, DEMO_MODE } from "./freeConfig";
import { slot } from "./freeBoard";
import { levelOf } from "./freeStage";
import { jp } from "./freePayout";
import { launcher } from "./freeLauncher";
import { usableCredit } from "./freeScore";
import { loadGame, readSave } from "./freeSave";
import { free } from "./freeState";

// ---------------------------------------------------------------
// コンティニューとゲームオーバー
//   手持ちが 0 枚のまま 10 秒たつと、コンティニューするかを聞く（1 回だけ）。
//   コンティニューすると、いまの状態のまま手持ちが 100 枚になる。
//   2 回目に手持ちが 0 枚のまま 10 秒たったときは、ゲームオーバーにする。
//   払い出しやスロット・JP 抽選の途中など、まだコインが増える見込みがある間は数えない
//   デモモードでは、コンティニューを聞かずにすぐゲームオーバーにし、10 秒後に最初からやり直す
//   （画面を操作できないので、手持ちが 0 枚のまま止まらず、遊び続ける様子を見せ続けるため）
// ---------------------------------------------------------------
const ZERO_WAIT = 10; // 手持ちが 0 枚のまま待つ秒数
const DEMO_RESTART_WAIT = 10; // デモモードで、ゲームオーバーから最初に戻るまでの秒数
let demoRestartLeft: number | null = null; // デモモードで最初に戻るまでの残り秒数（ゲームオーバー中だけ数える）
const CONTINUE_CREDIT = 100; // コンティニューしたときの手持ち
export let zeroTime = 0; // 手持ちが 0 枚になってからの秒数
const zeroEl = document.createElement("div");
zeroEl.id = "zeroWarn";
document.body.appendChild(zeroEl);
export const dialogEl = document.createElement("div");
dialogEl.id = "dialog";
document.body.appendChild(dialogEl);

/** まだコインが増える見込みがあるか（払い出し・スロット・JP 抽選・光が飛んでいる途中） */
function coinsMayCome(): boolean {
  return free.payoutLeft > 0 || free.gainInFlight > 0 || slot.stock > 0 || slot.spinning || jp.active || free.jpQueue > 0;
}

/** 手持ちが 0 枚の時間を数え、10 秒たったらコンティニューかゲームオーバーにする（毎フレーム） */
export function updateZeroCredit(dt: number): void {
  const zero = usableCredit() <= 0 && launcher.pending === 0 && !coinsMayCome();
  zeroTime = zero ? zeroTime + dt : 0;
  zeroEl.classList.toggle("on", zeroTime > 1);
  if (zeroTime > 1) {
    zeroEl.textContent = `手持ちが 0 枚です　あと ${Math.max(1, Math.ceil(ZERO_WAIT - zeroTime))} 秒`;
  }
  if (zeroTime < ZERO_WAIT) return;
  zeroTime = 0;
  zeroEl.classList.remove("on");
  if (DEMO_MODE) showDemoGameOver();
  else if (free.continueUsed) showGameOver();
  else showContinue();
}

/** デモモードのゲームオーバー。ボタンは置かず、数秒後に最初からやり直す */
function showDemoGameOver(): void {
  free.halted = true;
  demoRestartLeft = DEMO_RESTART_WAIT;
  dialogEl.innerHTML =
    `<div class="label over">GAME OVER</div>` +
    `<div class="text">獲得 ${free.won.toLocaleString()} 枚・LEVEL ${levelOf(free.sweepCount)}<br>` +
    `<span id="demoRestart"></span></div>`;
  dialogEl.classList.add("on");
  updateDemoRestart(0);
}

/** デモモードのゲームオーバー中に、最初に戻るまでの秒数を数える（毎フレーム。一時停止中は数えない） */
export function updateDemoRestart(dt: number): void {
  if (demoRestartLeft === null) return;
  demoRestartLeft -= dt;
  if (demoRestartLeft <= 0) {
    demoRestartLeft = null;
    // ページを読み込み直して、最初の状態から始める（URL の ?demo はそのまま残る）
    location.reload();
    return;
  }
  const el = dialogEl.querySelector("#demoRestart");
  if (el) el.textContent = `${Math.ceil(demoRestartLeft)} 秒後に最初からやり直します`;
}

/** コンティニューするかを聞く */
function showContinue(): void {
  free.halted = true;
  dialogEl.innerHTML =
    `<div class="label">CONTINUE?</div>` +
    `<div class="text">コンティニューしますか？<br>いまの状態のまま、手持ち ${CONTINUE_CREDIT} 枚で続けられます（1 回だけ）</div>` +
    `<div class="buttons"><button id="continueYes">はい</button><button id="continueNo">いいえ</button></div>`;
  dialogEl.classList.add("on");
  dialogEl.querySelector("#continueYes")!.addEventListener("click", () => {
    unlockAudio();
    free.continueUsed = true;
    free.credit += CONTINUE_CREDIT;
    dialogEl.classList.remove("on");
    free.halted = false;
    slot.notice(`コンティニュー！ 手持ち ${CONTINUE_CREDIT} 枚`, 3);
  });
  dialogEl.querySelector("#continueNo")!.addEventListener("click", () => {
    unlockAudio();
    showGameOver();
  });
}

/** ゲームオーバーの画面を出す（タイトルへ戻るボタンだけを置く） */
function showGameOver(): void {
  free.halted = true;
  dialogEl.innerHTML =
    `<div class="label over">GAME OVER</div>` +
    `<div class="text">獲得 ${free.won.toLocaleString()} 枚・LEVEL ${levelOf(free.sweepCount)}</div>` +
    `<div class="buttons"><button id="toTitle">タイトルへ戻る</button></div>`;
  dialogEl.classList.add("on");
  dialogEl.querySelector("#toTitle")!.addEventListener("click", () => location.reload());
}

// ---------------------------------------------------------------
// クリア：LEVEL 10 になったらクリア。成績（遊んだ時間・投入した枚数・獲得枚数）を出し、
// エンドレスで続けるか、タイトルへ戻るかを選ぶ。いちばん短い時間でクリアした記録を残す。
// デモモードでは画面を出さず、そのまま続ける（デバッグモードでは自己ベストを記録しない）
// ---------------------------------------------------------------
const RECORD_KEY = "coinPusherClaude.record.v1";
export const CLEAR_DIALOG_DELAY = 3; // クリアのお知らせから、クリアの画面を出すまでの秒数

interface RecordData {
  bestClearTime?: number; // いちばん短いクリアの時間（秒）
}

function readRecord(): RecordData {
  try {
    return JSON.parse(localStorage.getItem(RECORD_KEY) ?? "{}") as RecordData;
  } catch {
    return {};
  }
}

/** 秒を「1 時間 02 分 03 秒」の形にする */
function formatTime(sec: number): string {
  const t = Math.floor(sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = t % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h} 時間 ${pad(m)} 分 ${pad(ss)} 秒` : `${m} 分 ${pad(ss)} 秒`;
}

/** クリアの画面を出すまでの時間を数える（毎フレーム。止まっている間は数えない） */
export function updateClear(dt: number): void {
  if (free.clearDelay < 0) return;
  free.clearDelay -= dt;
  if (free.clearDelay < 0) showClear();
}

/** クリアの画面を出す */
function showClear(): void {
  if (DEMO_MODE) return; // デモモードは画面を出さずに、そのまま続ける
  // 自己ベスト（いちばん短いクリアの時間）を調べて、更新していれば記録する
  const record = readRecord();
  let bestText = "";
  if (!free.statsComplete) {
    bestText = "（保存データの記録がない分の時間は含まないため、自己ベストには数えません）";
  } else if (DEBUG_MODE) {
    bestText = "（デバッグモードでは自己ベストを記録しません）";
  } else if (record.bestClearTime === undefined || free.playTime < record.bestClearTime) {
    bestText = `<span style="color:#ffd75a;font-weight:bold">自己ベスト更新！</span>`;
    try {
      localStorage.setItem(RECORD_KEY, JSON.stringify({ ...record, bestClearTime: free.playTime }));
    } catch {
      // 記録できなくても、ゲームはそのまま続ける
    }
  } else {
    bestText = `自己ベスト ${formatTime(record.bestClearTime)}`;
  }
  free.halted = true;
  dialogEl.innerHTML =
    `<div class="label">CLEAR!</div>` +
    `<div class="text">LEVEL ${CLEAR_LEVEL} 達成！<br>` +
    `遊んだ時間 ${formatTime(free.playTime)}・投入 ${free.insertedTotal.toLocaleString()} 枚・獲得 ${free.won.toLocaleString()} 枚<br>` +
    `${bestText}<br>` +
    `<small>エンドレスで続けると、レベルが上がるたびに台が厳しくなります（払い出しは増えません）。<br>` +
    `タイトルへ戻ると、保存していない分は失われます。</small></div>` +
    `<div class="buttons"><button id="clearContinue">エンドレスで続ける</button><button id="clearToTitle">タイトルへ戻る</button></div>`;
  dialogEl.classList.add("on");
  dialogEl.querySelector("#clearContinue")!.addEventListener("click", () => {
    unlockAudio();
    dialogEl.classList.remove("on");
    free.halted = false;
    slot.notice("エンドレス スタート！", 3);
  });
  dialogEl.querySelector("#clearToTitle")!.addEventListener("click", () => location.reload());
}

/** バトルモードの遊び方（交互／同時）を覚えておく場所 */
const RULE_KEY = "coinPusherClaude.battleRule.v1";

/** タイトル画面を出す（止まったゲーム画面の上に重ねる） */
export function showTitle(): void {
  document.body.classList.add("titleMode");
  const title = document.createElement("div");
  title.id = "title";
  const data = readSave();
  let info = "保存したデータはありません";
  if (data) {
    const d = new Date(data.savedAt);
    info =
      `保存日時 ${d.toLocaleString("ja-JP")}<br>` +
      `手持ち ${data.credit} 枚・獲得 ${data.won} 枚・LEVEL ${levelOf(data.sweepCount)}`;
  }
  // バトルモードの組み合わせのボタン。1 回押すだけで始められるよう、全部の組み合わせを表に並べる
  // （行が人数、列がシングルスとダブルス。シングルスは 3 人以上の組み合わせがないので空ける）。
  // シングルスとダブルスは、文字で見分けなくてよいよう、ボタンと列の見出しの色を分ける。
  // ボタンの中に、2 つのチームの札（人は「1P」〜「4P」をチームの色で、CPU は灰色）を VS で分けて並べ、
  // だれがどちらのチームで、CPU が何人いるかを、ひと目でわかるようにする。
  // どの組み合わせも 8 組のトーナメントで、人のいるチームがそれぞれ 1 組として出場する（人どうしは、表で当たれば戦う）
  const chip = (ch: string, team: 0 | 1) => (ch === "C" ? `<i class="chip cpu">CPU</i>` : `<i class="chip t${team}">${ch}P</i>`);
  const lineup = (vs: string) => {
    const [l, r] = vs.split("-");
    const kind = l.length > 1 ? "doubles" : "singles";
    return (
      `<button class="lineup ${kind}" data-vs="${vs}">` +
      `<span class="side">${[...l].map((c) => chip(c, 0)).join("")}</span><span class="vs">VS</span>` +
      `<span class="side">${[...r].map((c) => chip(c, 1)).join("")}</span></button>`
    );
  };
  // 1 行：人数・シングルスの欄・ダブルスの欄（ダブルスは 1 つの欄に 2 つまで縦に積む）
  const row = (n: number, singles: string[], doubles: string[]) =>
    `<span class="people r${n}">${n} 人</span>` +
    `<div class="cell singles r${n}">${singles.map(lineup).join("")}</div>` +
    `<div class="cell doubles r${n}">${doubles.map(lineup).join("")}</div>`;
  // メニュー：フリーモード（はじめから・つづきから）と、バトルモード（1〜4 人で出るトーナメント）
  title.innerHTML =
    `<h1>コイン落とし</h1>` +
    `<div class="modes">` +
    `<section class="mode free">` +
    `<h2>フリーモード</h2>` +
    `<p class="desc">自由にコインを落として、獲得枚数を増やそう</p>` +
    `<div class="buttons">` +
    `<button id="newGame">はじめから</button>` +
    `<button id="continueGame" ${data ? "" : "disabled"}>つづきから</button>` +
    `</div>` +
    `<div class="saveInfo">${info}</div>` +
    // デモ：投入機の向きとコインの投入を自動で行う様子を見る（URL に ?demo を付けて読み込み直す）
    `<div class="demoLinks">` +
    `<span class="demoHead">デモ（自動で遊ぶ様子を見る）</span>` +
    `<div class="demoGrid single">` +
    `<button class="demo" id="freeDemo">フリーモード</button>` +
    `</div>` +
    `</div>` +
    `</section>` +
    `<section class="mode battle">` +
    `<h2>バトルモード</h2>` +
    `<p class="desc">コインを落として戦おう。</p>` +
    // 遊び方の切り替え：交互（素早さで決まる順番に投入する）と、同時（両チームが同時に投入する。前に出た 1 人ずつが戦う）
    `<div class="ruleSwitch"><button data-rule="turn">交互（順番制）</button><button data-rule="live">同時（リアルタイム）</button></div>` +
    `<div class="lineupGrid">` +
    `<span></span><span class="colHead singles">シングルス</span><span class="colHead doubles">ダブルス</span>` +
    row(1, ["1-C"], ["1C-CC"]) +
    row(2, ["1-2"], ["12-CC", "1C-2C"]) +
    row(3, [], ["12-3C", "1C-23"]) +
    row(4, [], ["12-34"]) +
    `</div>` +
    // デモ：CPU どうしが戦う様子を見る（人は出ない）。遊び方（交互・同時）と人数（シングルス・ダブルス）の 4 とおり
    `<div class="demoLinks">` +
    `<span class="demoHead">デモ（CPU どうしの対戦を見る）</span>` +
    `<div class="demoGrid">` +
    `<button class="demo" data-vs="1-C" data-rule="turn">交互・シングルス</button>` +
    `<button class="demo" data-vs="1C-CC" data-rule="turn">交互・ダブルス</button>` +
    `<button class="demo" data-vs="1-C" data-rule="live">同時・シングルス</button>` +
    `<button class="demo" data-vs="1C-CC" data-rule="live">同時・ダブルス</button>` +
    `</div>` +
    `</div>` +
    `</section>` +
    `</div>`;
  document.body.appendChild(title);
  // 作者の表記。ソースコードの置き場所（GitHub）へのリンクも兼ねる。
  // メニューの中に置くと、スマホで下へスクロールしたときに途中の位置に残ったり、バトルモードのボタンにかぶったりするので、
  // メニューとは別に、画面のいちばん下の帯として出す（メニューはこの帯の上までの範囲でスクロールする。style.css）
  const credit = document.createElement("div");
  credit.id = "titleCredit";
  credit.innerHTML = `<a href="https://github.com/thikuson/CoinPusherClaude" target="_blank" rel="noopener">© 2026 thikuson</a>`;
  document.body.appendChild(credit);
  // 遊び方（交互／同時）の切り替え。選んだ方はブラウザーに覚えておく。
  // 同時モードで選べない組み合わせ（liveLineupOk を参照）のボタンは押せなくする
  let rule = "turn";
  try {
    rule = localStorage.getItem(RULE_KEY) === "live" ? "live" : "turn";
  } catch {
    // 読めないときは交互で始める
  }
  const applyRule = () => {
    title.querySelectorAll<HTMLButtonElement>(".ruleSwitch button").forEach((b) => b.classList.toggle("on", b.dataset.rule === rule));
    title.querySelectorAll<HTMLButtonElement>(".lineup").forEach((b) => (b.disabled = rule === "live" && !liveLineupOk(b.dataset.vs!)));
    try {
      localStorage.setItem(RULE_KEY, rule);
    } catch {
      // 保存できなくても、この場の設定としては使える
    }
  };
  title.querySelectorAll<HTMLButtonElement>(".ruleSwitch button").forEach((b) => {
    b.addEventListener("click", () => {
      rule = b.dataset.rule!;
      applyRule();
    });
  });
  applyRule();
  // バトルモードは台の作りが違うので、URL に ?battle と組み合わせ（&vs=左-右）を付けて読み込み直す（entry.ts で振り分ける）
  // 同時モードは、さらに &rule=live を付ける
  title.querySelectorAll<HTMLButtonElement>(".lineup").forEach((btn) => {
    btn.addEventListener("click", () => {
      location.href = `${location.pathname}?battle&vs=${btn.dataset.vs}${rule === "live" ? "&rule=live" : ""}`;
    });
  });
  title.querySelector<HTMLButtonElement>("#freeDemo")!.addEventListener("click", () => {
    location.href = `${location.pathname}?demo`;
  });
  title.querySelectorAll<HTMLButtonElement>(".mode.battle button.demo").forEach((btn) => {
    btn.addEventListener("click", () => {
      location.href = `${location.pathname}?battle&vs=${btn.dataset.vs}&demo${btn.dataset.rule === "live" ? "&rule=live" : ""}`;
    });
  });
  const start = (load: boolean) => {
    unlockAudio();
    if (load && data) loadGame(data);
    title.remove();
    credit.remove();
    document.body.classList.remove("titleMode");
    free.gameStarted = true;
    free.lastFrame = performance.now();
  };
  title.querySelector("#newGame")!.addEventListener("click", () => start(false));
  title.querySelector("#continueGame")!.addEventListener("click", () => start(true));
}
