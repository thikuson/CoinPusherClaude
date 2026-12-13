// フリーモードの画面の表示：画面左の情報、左下の操作ボタン（保存・一時停止・音）、ゴールドラッシュと目押しのボタン

import { setAudioPaused, setSoundSettings, unlockAudio } from "./sound";
import { PAYOUTS, SYMBOL_NAMES } from "./slot";
import { createFullscreenButton } from "./fullscreen";
import { createTouchPad, usesTouchPad } from "./touchPad";
import { CLEAR_LEVEL, DEMO_MODE, SPECIAL_UNLOCK_SEVENS } from "./freeConfig";
import { slot } from "./freeBoard";
import { levelOf } from "./freeStage";
import { JP_RANKS, jpSeen, pocketValue, slotSeen } from "./freePayout";
import { BONUS_KINDS, BONUS_UNLOCKS, SPECIAL_KIND, bonusGot, bonusItems, bonusValue, boosted, unlockedKinds } from "./freeBonus";
import { AIM_NUDGE, launcher, launcherTargetAim, setLauncherAim } from "./freeLauncher";
import { creditEl, usableCredit } from "./freeScore";
import { canOperate, keys } from "./freeInput";
import { updateSweepButton } from "./freeSweep";
import { saveBlockedReason, saveGame } from "./freeSave";
import { dialogEl } from "./freeEnd";
import { free } from "./freeState";

// スマホ・タブレット用の「↑」「↓」「投入」ボタン（タッチ操作の端末だけに出す。PC では style.css で隠す）
if (!DEMO_MODE) {
  createTouchPad({
    keys,
    enabled: canOperate,
    nudge: (dir) => setLauncherAim(launcherTargetAim + dir * AIM_NUDGE),
    drop: () => launcher.drop(),
    onPress: unlockAudio,
  });
}

// 左上の「手持ち」の枠：いまコインを投入できる（手持ちが 1 枚以上ある）ときは黄色、0 枚のときは灰色にする
const creditItem = creditEl.closest(".item")!;
let creditItemState = "";
/** 「手持ち」の枠の色を更新する（状態が変わったときだけ書き換える） */
export function updateCreditItem(): void {
  const state = usableCredit() - launcher.pending > 0 ? "ready" : "empty";
  if (state === creditItemState) return;
  creditItemState = state;
  creditItem.classList.toggle("ready", state === "ready");
  creditItem.classList.toggle("empty", state === "empty");
}

// 目押しのボタン（ゴールドラッシュのボタンの上。S キーと同じ働き）
const manualBtn = document.createElement("button");
manualBtn.id = "manualBtn";
manualBtn.className = "gameUi";
if (!DEMO_MODE) document.body.appendChild(manualBtn);
manualBtn.addEventListener("click", () => {
  unlockAudio();
  if (!paused && !free.halted) slot.pressStop();
});
let manualBtnState = "";
/** 目押しのボタンの表示を更新する（内容が変わったときだけ書き換える） */
export function updateManualButton(): void {
  const mode = paused || free.halted ? "off" : slot.manualActive ? "stop" : slot.canStartManual ? "start" : "off";
  if (mode === manualBtnState) return;
  manualBtnState = mode;
  manualBtn.disabled = mode === "off";
  manualBtn.classList.toggle("stop", mode === "stop");
  const [title, sub] =
    mode === "stop" ? ["ストップ", "リールを止める"] : mode === "start" ? ["目押し", "保留を 1 つ使う"] : ["目押し", "回り始めに押せます"];
  manualBtn.innerHTML =
    `<span class="title">${title}</span><span class="sub">${sub}</span><span class="count key">S キー</span>`;
}

// ---------------------------------------------------------------
// 画面左の情報（ステージ・ボーナス物の払い出し枚数）
// ---------------------------------------------------------------
const infoEl = document.createElement("div");
infoEl.id = "info";
infoEl.className = "gameUi";
// 狭い画面では、ふだんは「LEVEL」の行だけを出し、押すと一覧を開く（CSS の .open を参照）。
// 広い画面では一覧を常に出していて、押しても見た目は変わらない
infoEl.addEventListener("click", () => infoEl.classList.toggle("open"));
document.body.appendChild(infoEl);
let infoState = "";
export function updateInfo(): void {
  // ボーナス物とスロットを 1 つの表にまとめ、数字と「枚」の位置が上下でそろうようにする
  const row = (name: string, n: number, cls = "") =>
    `<tr class="${cls}"><td>${name}</td><td class="num">${n}</td><td class="unit">枚</td></tr>`;
  const head = (text: string) => `<tr class="head"><td colspan="3">${text}</td></tr>`;
  // ボーナス物は払い出し枚数の多い順に並べる。王冠は出現する前から同じ位置（一番上）に置き、
  // 出現するまでは名前と枚数の代わりに「？？？」と 777 の回数を出す
  const kinds = [...BONUS_KINDS, SPECIAL_KIND].sort((a, b) => bonusValue(b) - bonusValue(a));
  const rows = [
    // 見出しには、台に出てくるボーナス物の合計の数（最初の 1 個＋解放・レベルアップで増えた数）を出す
    head(`ボーナス物（合計 ${bonusItems.length} 個）`),
    ...kinds.map((k) => {
      const u = BONUS_UNLOCKS.find((x) => x.name === k.name);
      if (u && !unlockedKinds.has(k.name)) {
        // まだ解放していない物は、名前と枚数を隠して、解放の条件の進み具合を出す
        const n = Math.max(0, Math.min(u.progress(), u.target));
        return `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span>${u.label} ${n.toLocaleString()} / ${u.target.toLocaleString()}</span></div></td></tr>`;
      }
      // まだ一度も受け皿に落ちていない物には「初回 ×2」の印を付ける
      const name = bonusGot.has(k.name) ? k.name : `${k.name}<span class="first">初回×2</span>`;
      if (k !== SPECIAL_KIND) return row(name, bonusValue(k));
      if (free.specialUnlocked) return row(name, bonusValue(k), "special");
      const sevens = Math.min(free.sevenCount, SPECIAL_UNLOCK_SEVENS);
      return `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span>777 ${sevens} / ${SPECIAL_UNLOCK_SEVENS}</span></div></td></tr>`;
    }),
  ];
  // スロットの払い出し枚数（図柄ごと）。まだそろったことのない図柄は「？？？」にして隠す
  rows.push(
    head("スロット"),
    ...PAYOUTS.map((p, i) =>
      slotSeen.has(i)
        ? row(`${SYMBOL_NAMES[i]} そろい`, boosted(p))
        : `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span>初回 ×2</span></div></td></tr>`,
    ),
  );
  // JP 抽選の穴（ランク）ごとの払い出し枚数。まだ玉が入ったことのないランクは「？？？」にして隠す。
  // JP の行は、いまたまっている JP の枚数を出す（JP は初回 ×2 にしないので、隠している間も印は出さない）
  rows.push(
    head("JP 抽選"),
    jpSeen.has("JP")
      ? row("JP", Math.floor(free.jpPool), "special")
      : `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span></span></div></td></tr>`,
    ...JP_RANKS.map((r) =>
      jpSeen.has(r)
        ? row(`${r} ランク`, pocketValue(r))
        : `<tr class="locked"><td colspan="3"><div class="lockedRow"><span>？？？</span><span>初回 ×2</span></div></td></tr>`,
    ),
  );
  // クリアまでは「LEVEL 3 / 10」のように残りを、クリアしたら「CLEAR」、その先は「エンドレス」と出す
  const level = levelOf(free.sweepCount);
  const stage = `LEVEL ${level}${level < CLEAR_LEVEL ? ` / ${CLEAR_LEVEL}` : level === CLEAR_LEVEL ? "　CLEAR" : "（エンドレス）"}`;
  const cols = `<colgroup><col class="name"><col class="num"><col class="unit"></colgroup>`;
  const html = `<div class="stage">${stage}</div><table>${cols}${rows.join("")}</table>`;
  if (html === infoState) return;
  infoState = html;
  infoEl.innerHTML = html;
}

// ---------------------------------------------------------------
// 画面左下の操作ボタン（保存・一時停止・音の設定）
// ---------------------------------------------------------------
const controlsEl = document.createElement("div");
controlsEl.id = "controls";
controlsEl.className = "gameUi";
document.body.appendChild(controlsEl);

// 保存ボタン（デモモードにはない）
const saveBtn = document.createElement("button");
saveBtn.id = "saveBtn";
saveBtn.textContent = "保存";
if (!DEMO_MODE) controlsEl.appendChild(saveBtn);

// 一時停止（すべてのモードで使える。P キーでも切り替えられる）
export let paused = false;
const pauseBtn = document.createElement("button");
pauseBtn.id = "pauseBtn";
controlsEl.appendChild(pauseBtn);
const pauseOverlay = document.createElement("div");
pauseOverlay.id = "pauseOverlay";
pauseOverlay.innerHTML = `<div class="label">PAUSE</div><div class="hint">${usesTouchPad() ? "「再開」ボタンで続きから遊べます" : "「再開」ボタンか P キーで続きから遊べます"}</div>`;
document.body.appendChild(pauseOverlay);

export function setPaused(p: boolean): void {
  paused = p;
  // 名前の部分（.lbl）は、スマホの縦向きでは止めていないときだけ隠して、記号だけにする（style.css）
  pauseBtn.innerHTML = paused ? `▶<span class="lbl"> 再開</span>` : `❚❚<span class="lbl"> 一時停止</span>`;
  pauseBtn.classList.toggle("active", paused);
  pauseOverlay.classList.toggle("on", paused);
  // 一時停止中は、音も画面の文字の点滅などの動きもすべて止める
  setAudioPaused(paused);
  document.body.classList.toggle("paused", paused);
  keys.clear(); // 押しっぱなしの矢印キーが再開後に残らないようにする
  updateSweepButton();
}
pauseBtn.addEventListener("click", () => {
  unlockAudio();
  if (free.halted) return;
  setPaused(!paused);
});

// 音の設定（ON/OFF と音量 0〜10）。この端末のブラウザーに覚えておく
const SOUND_KEY = "coinPusherClaude.sound.v1";
let soundOn = true;
let soundLevel = 5;
try {
  const saved = JSON.parse(localStorage.getItem(SOUND_KEY) ?? "null") as { on: boolean; level: number } | null;
  if (saved) {
    soundOn = !!saved.on;
    soundLevel = Math.max(0, Math.min(10, Math.round(saved.level)));
  }
} catch {
  // 読めないときは最初の設定のまま
}
const soundGroup = document.createElement("div");
soundGroup.id = "soundGroup";
soundGroup.innerHTML =
  `<button id="soundToggle"></button>` +
  `<button id="volDown" title="音量を下げる">−</button>` +
  `<span id="volLevel"></span>` +
  `<button id="volUp" title="音量を上げる">＋</button>`;
// スマホの縦向きでは、音の設定をまとめた小さなボタン（「🔊 5」）だけを並べ、押すと音の設定の小窓を開く
// （画面の上の「LEVEL」と同じ行に収めるため。小窓の位置と表示は style.css で決める）
const soundMini = document.createElement("button");
soundMini.id = "soundMini";
soundMini.title = "音の設定";
controlsEl.appendChild(soundMini);
controlsEl.appendChild(soundGroup);
soundMini.addEventListener("click", () => {
  unlockAudio();
  controlsEl.classList.toggle("soundOpen");
});
// 小窓の外を押したら閉じる
document.addEventListener("pointerdown", (ev) => {
  const t = ev.target as Node | null;
  if (controlsEl.classList.contains("soundOpen") && t && !soundGroup.contains(t) && !soundMini.contains(t))
    controlsEl.classList.remove("soundOpen");
});
const soundToggle = soundGroup.querySelector<HTMLButtonElement>("#soundToggle")!;
const volDown = soundGroup.querySelector<HTMLButtonElement>("#volDown")!;
const volUp = soundGroup.querySelector<HTMLButtonElement>("#volUp")!;
const volLevelEl = soundGroup.querySelector<HTMLSpanElement>("#volLevel")!;

function applySound(): void {
  setSoundSettings(soundOn, soundLevel);
  soundToggle.textContent = soundOn ? "🔊 音 ON" : "🔇 音 OFF";
  soundToggle.title = "M キーでも切り替えられます";
  soundToggle.classList.toggle("off", !soundOn);
  volLevelEl.textContent = `音量 ${soundLevel}`;
  volDown.disabled = soundLevel <= 0;
  volUp.disabled = soundLevel >= 10;
  soundGroup.classList.toggle("muted", !soundOn);
  soundMini.textContent = soundOn ? `🔊 ${soundLevel}` : "🔇";
  soundMini.classList.toggle("off", !soundOn);
  try {
    localStorage.setItem(SOUND_KEY, JSON.stringify({ on: soundOn, level: soundLevel }));
  } catch {
    // 保存できなくても、この場の設定としては使える
  }
}
applySound();
export function toggleSound(): void {
  soundOn = !soundOn;
  applySound();
}
soundToggle.addEventListener("click", () => {
  unlockAudio();
  toggleSound();
});
volDown.addEventListener("click", () => {
  unlockAudio();
  soundLevel--;
  applySound();
});
volUp.addEventListener("click", () => {
  unlockAudio();
  soundLevel++;
  // 音量を上げたときは、音が出ている状態にする
  soundOn = true;
  applySound();
});
// メニューへ戻るボタン（バトルモードと同じく、操作ボタンの並びの右端に置く）。
// スマホでは並びに入りきらないので、一時停止の画面の「メニューへ」から戻る（style.css）
const menuBtn = document.createElement("button");
menuBtn.id = "menuBtn";
menuBtn.textContent = "メニューへ";
controlsEl.appendChild(menuBtn);
menuBtn.addEventListener("click", () => {
  unlockAudio();
  confirmToMenu();
});
const pauseMenuBtn = document.createElement("button");
pauseMenuBtn.className = "toMenu";
pauseMenuBtn.textContent = "メニューへ";
pauseOverlay.appendChild(pauseMenuBtn);
// スマホ・タブレットでは、一時停止の画面に全画面の切り替えボタンも置く
const pauseFsBtn = createFullscreenButton();
if (pauseFsBtn) pauseOverlay.appendChild(pauseFsBtn);
pauseMenuBtn.addEventListener("click", () => {
  unlockAudio();
  confirmToMenu();
});

/** メニューの画面へ戻る（ページを読み込み直して、メニューを出す） */
function goToMenu(): void {
  location.href = location.pathname;
}

/**
 * メニューへ戻ってよいかを聞く。保存していない分が失われるので、保存してから戻るか、保存せずに戻るかを選んでもらう
 * （JP 抽選中などで保存できないときは、「保存して戻る」を押せなくし、理由を出す）
 */
function confirmToMenu(): void {
  // デモモードは保存しないので、聞かずに戻る
  if (DEMO_MODE) {
    goToMenu();
    return;
  }
  if (free.halted) return; // コンティニューの確認中とゲームオーバーの後は、その画面のボタンで戻る
  const wasPaused = paused;
  if (paused) setPaused(false);
  free.halted = true; // 聞いている間は、ゲームを止める
  setAudioPaused(true);
  const blocked = saveBlockedReason();
  dialogEl.innerHTML =
    `<div class="label menuAsk">メニューへ戻りますか？</div>` +
    `<div class="text">保存していない分は失われます。` +
    (blocked ? `<br>いまは${blocked}のため、保存できません。` : "") +
    `</div>` +
    `<div class="buttons">` +
    `<button id="menuSave"${blocked ? " disabled" : ""}>保存して戻る</button>` +
    `<button id="menuNoSave">保存せずに戻る</button>` +
    `<button id="menuCancel">やめる</button>` +
    `</div>`;
  dialogEl.classList.add("on");
  dialogEl.querySelector("#menuSave")!.addEventListener("click", () => {
    if (saveGame()) goToMenu();
    else showToast("保存に失敗しました");
  });
  dialogEl.querySelector("#menuNoSave")!.addEventListener("click", goToMenu);
  dialogEl.querySelector("#menuCancel")!.addEventListener("click", () => {
    dialogEl.classList.remove("on");
    free.halted = false;
    setAudioPaused(false);
    if (wasPaused) setPaused(true);
  });
}

const toastEl = document.createElement("div");
toastEl.id = "toast";
document.body.appendChild(toastEl);
let toastTimer = 0;
function showToast(text: string): void {
  toastEl.textContent = text;
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("on"), 1800);
}
saveBtn.addEventListener("click", () => {
  unlockAudio();
  const blocked = saveBlockedReason();
  if (blocked) showToast(`${blocked}は保存できません`);
  else if (saveGame()) showToast("保存しました");
  else showToast("保存に失敗しました");
});
let saveBtnState = "";
export function updateSaveButton(): void {
  const blocked = saveBlockedReason();
  const state = blocked ?? "";
  if (state === saveBtnState) return;
  saveBtnState = state;
  // 保存できない理由（.why）は、スマホの縦向きでは隠して、ボタンを暗くするだけにする（style.css）
  saveBtn.innerHTML = blocked ? `保存<span class="why">（${blocked}は不可）</span>` : "保存";
  saveBtn.classList.toggle("blocked", !!blocked);
}
