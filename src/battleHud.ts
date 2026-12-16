// バトルモードの画面の表示：順番の線、スマホの帯、上下の枠、時計、お知らせ、一時停止と音、KO のときのカメラ

import * as THREE from "three";
import { playFanfare, playReelStop, playTurn, setAudioPaused, setSoundSettings, unlockAudio } from "./sound";
import { type CharDef, getSprite, makePortrait, skillDesc } from "./battleChars";
import { usesTouchPad } from "./touchPad";
import { DEBUG, DEMO, DOUBLES, FRONT_Z, HUMANS, LIVE, LIVE_DAMAGE_MUL, MAX_TURNS, SCREEN_H, SCREEN_W, SCREEN_Y, SIM, SP_MAX, TABLE_HALF_W, TURN_TIME, WALL_Z, dropMultiplier } from "./battleConfig";
import { type TeamNo, alive, atkMul, bs, chosenTarget, controller, isHuman, liveFront, membersOf, selectedTarget, teamOf, turnHolder, turnNumber, whoLabel } from "./battleState";
import { CAM_POS, CAM_TARGET, CHUTE_TOP_Y, LAUNCHER_PIVOT_Z, camera, coins, frameMat, screenBezels, screenMat, screenMesh, teamOfCoin } from "./battleBoard";
import { canEndTurn, canResign, canUseSkill, finishInput, guardFor, resign } from "./battleTurn";
import { humanSkill, humanSwap, keys } from "./battleInput";
import { canSwap, liveLeft } from "./battleLive";

/** 画面下の順番の線（キャラの顔のアイコンが、左から右へ進む） */
const orderEl = document.createElement("div");
orderEl.id = "bOrder";
orderEl.className = "gameUi";
document.body.appendChild(orderEl);
const orderShown = [0, 0, 0, 0]; // アイコンの表示上の位置（0〜1。ゲージを追いかける）

// ---------------------------------------------------------------
// スマホの縦向き：奥のスクリーンは小さく映るので、同じ映像を、上の枠から台の奥の壁にかけて、帯として大きく写す。
// 帯は奥のスクリーンの上に重ねる（重なった奥のスクリーンは、映像を消して暗くしておく）。
// 帯の下に左右の投入機が見えるよう、台の映像（カメラの写す範囲）を少し下へずらす。台の操作は変わらない
// ---------------------------------------------------------------
const BAND_MIN_H = 64; // これより低い帯しか置けない画面では、帯を出さない
const BAND_GAP = 4; // 帯と、上の枠・台とのすき間
const BAND_BORDER = 3; // 帯の縁取りの太さ（style.css の #bScreenBand と合わせる）
export const BAND_SRC_BOTTOM = 500; // スクリーンの絵のうち、帯に写す部分の下端（足もとの少し下まで）
const bandEl = document.createElement("canvas");
bandEl.id = "bScreenBand";
bandEl.className = "gameUi";
document.body.appendChild(bandEl);
const bandCtx = bandEl.getContext("2d")!;
let bandOn = false; // 帯を出せる画面の形か（スマホの縦向きで、置く場所が足りるとき）
let viewShift = 0; // 台の映像を下へずらす量（px）
export const bandRect = { left: 0, top: 0, width: 0, height: 0 }; // 帯の映像の部分の、画面上の位置と大きさ（縁取りの内側）
const bandProbe = new THREE.Vector3();

/** ずらしていないカメラで、台の上の点が画面のどの高さ（px）に映るか */
function projectY(x: number, y: number, z: number): number {
  bandProbe.set(x, y, z).project(camera);
  return ((1 - bandProbe.y) / 2) * window.innerHeight;
}

/** 帯の位置と大きさ、台をずらす量を決める（画面の大きさが変わったときと、試合を始めるとき） */
export function layoutBand(): void {
  bandOn = false;
  viewShift = 0;
  if (!bs.screen || SIM || !usesTouchPad() || window.innerHeight <= window.innerWidth) return;
  // ずらす前の台の映り方を測る（寄ったカメラやずらした分は外して測る）
  camera.clearViewOffset();
  camera.position.copy(CAM_POS);
  camera.lookAt(CAM_TARGET);
  camera.updateMatrixWorld();
  // 帯の下端は、左右の投入機（腕の上端と、コインを入れる箱の上端）より上に収める
  const launcherTop = Math.min(
    projectY(TABLE_HALF_W + 0.75, CHUTE_TOP_Y + 1.3, LAUNCHER_PIVOT_Z),
    projectY(TABLE_HALF_W - 0.55, CHUTE_TOP_Y + 1.1, LAUNCHER_PIVOT_Z),
  );
  const boardBottom = projectY(0, -0.6, FRONT_Z); // 台の手前の縁の下
  const top = topEl.getBoundingClientRect().bottom + BAND_GAP;
  const orderTop = orderEl.getBoundingClientRect().top;
  // 台の下端を、順番の線より上に収める。同時モードには順番の線がないので、操作ボタン（スライダーと「投入」）より上に収める
  // （以前は画面の下端まで使っていたので、台の手前が操作ボタンの下に隠れていた）
  let bottomY = orderTop > 0 ? orderTop : window.innerHeight;
  const pad = document.getElementById("touchPad");
  if (orderTop <= 0 && pad) {
    // 試合の始めは操作ボタンを隠していることがあるので、位置は CSS の値から求める
    const cs = getComputedStyle(pad);
    const padTop = window.innerHeight - parseFloat(cs.bottom) - parseFloat(cs.height);
    if (padTop > 0) bottomY = Math.min(bottomY, padTop);
  }
  const limit = bottomY - BAND_GAP;
  // 投入機より上と台の下の空きを合わせた分だけ、帯を高くできる（横幅いっぱいに写せる高さが上限）
  const w = window.innerWidth - 16 - BAND_BORDER * 2;
  const srcH = BAND_SRC_BOTTOM - bs.screen.viewTop;
  const h = Math.floor(Math.min((w * srcH) / 1024, launcherTop - top + (limit - boardBottom) - BAND_GAP - BAND_BORDER * 2));
  if (h < BAND_MIN_H) return;
  bandOn = true;
  viewShift = Math.max(0, top + h + BAND_BORDER * 2 + BAND_GAP - launcherTop);
  const bw = Math.round((h * 1024) / srcH);
  bandRect.left = (window.innerWidth - bw) / 2;
  bandRect.top = top + BAND_BORDER;
  bandRect.width = bw;
  bandRect.height = h;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  bandEl.width = Math.round(bw * dpr);
  bandEl.height = Math.round(h * dpr);
  bandEl.style.top = `${top}px`;
  bandEl.style.width = `${bw}px`;
  bandEl.style.height = `${h}px`;
}
window.addEventListener("resize", () => layoutBand());

/** 帯にスクリーンの映像を写す（毎フレーム）。スクリーンへ寄っている間と、試合の外では隠す */
export function updateBand(): void {
  const show = bandOn && !!bs.screen && bs.koBlend < 0.05 && bs.phase !== "select" && bs.phase !== "bracket" && bs.phase !== "over";
  bandEl.classList.toggle("on", show);
  // 帯を重ねている間は、奥のスクリーンを壁と同じ見た目にして（縁も隠す）、壁になじませる
  // （帯の下からはみ出た部分に、同じ映像が二重に見えたり、黒い面が目立ったりしないように）。
  // KO でスクリーンへ寄るときは、帯を隠して奥のスクリーンを大きく映す
  if (bs.screen && show !== bs.screenDark) {
    bs.screenDark = show;
    screenMesh.material = show ? frameMat : screenMat;
    for (const m of screenBezels) m.visible = !show;
  }
  if (!show) return;
  const top = bs.screen.viewTop;
  bandCtx.imageSmoothingEnabled = true;
  bandCtx.drawImage(bs.screen.canvas, 0, top, 1024, BAND_SRC_BOTTOM - top, 0, 0, bandEl.width, bandEl.height);
}

export function buildOrderBar(): void {
  // 線の上に味方、下に敵のアイコンを置く。ダブルスでも 1 段ずつにし、同じ側の 2 人は同じ段に並べる
  // （素早さが違うので、たいていは少しずれて見分けられる。重なったときは 1P・番のキャラが手前）
  const icons = bs.fighters.map((f) => `<div class="icon p${f.team} slot${f.idx >> 1} f${f.idx}"></div>`).join("");
  orderEl.innerHTML = `<div class="track"><div class="line"></div><div class="goal">TURN</div>${icons}</div>`;
  orderEl.classList.toggle("doubles", DOUBLES);
  for (const f of bs.fighters) {
    const face = makeFace(f.char, f.team === 1);
    orderEl.querySelector(`.icon.f${f.idx}`)!.appendChild(face);
    orderShown[f.idx] = 0;
  }
}

/** ドット絵の頭だけを切り出したアイコン */
function makeFace(c: CharDef, flip: boolean): HTMLCanvasElement {
  const src = getSprite(c.id, "idle", c.variant);
  const canvas = document.createElement("canvas");
  const scale = 2;
  canvas.width = 32 * scale;
  canvas.height = 28 * scale;
  const g = canvas.getContext("2d")!;
  g.imageSmoothingEnabled = false;
  if (flip) {
    g.translate(canvas.width, 0);
    g.scale(-1, 1);
  }
  g.drawImage(src, 0, 0, 32, 28, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** アイコンの位置を更新する（毎フレーム） */
export function updateOrderBar(dt: number): void {
  if (!bs.fighters) return;
  // 番のキャラの側の色で、右端の「TURN」の札も光らせる
  const holder = turnHolder();
  orderEl.classList.toggle("turnP0", holder >= 0 && teamOf(holder) === 0);
  orderEl.classList.toggle("turnP1", holder >= 0 && teamOf(holder) === 1);
  for (const f of bs.fighters) {
    const side = f.idx;
    const target = Math.max(0, Math.min(1, f.atb));
    // 番を終えて左端へ戻るときは、動かさずにすぐ左端へ置く。進むときはゲージにぴったりついていく
    if (target < orderShown[side]) orderShown[side] = target;
    else orderShown[side] += (target - orderShown[side]) * Math.min(1, dt * 25);
    const el = orderEl.querySelector<HTMLElement>(`.icon.f${side}`);
    if (el) {
      el.style.left = `${orderShown[side] * 100}%`;
      // 番のキャラのアイコンは、大きくして光らせる（「○○のターン」の表示が出たときから、番の終わりまで）
      el.classList.toggle("now", turnHolder() === side);
      // 倒れた選手は、もう番が回ってこないので暗くする
      el.classList.toggle("down", !alive(side));
    }
  }
}

// 交代の確認（人が 2 人以上のとき）。「2P の番です」と出し、押されてから持ち時間を数え始める
const handoffEl = document.createElement("div");
handoffEl.id = "handoff";
document.body.appendChild(handoffEl);

export function showHandoff(side: number): void {
  bs.waitingHandoff = true;
  // 帯（「TURN n／○○のターン」）と重ならないよう、帯は消して、ターン数もこちらに出す
  hideBanner();
  const hint = usesTouchPad() ? "タップして開始" : "クリック（またはスペースキー）で開始";
  handoffEl.innerHTML =
    `<div class="box"><div class="turn">TURN ${turnNumber()}</div><div class="who">${bs.matchPlayers[side]}P の番です</div>` +
    `<div class="name">${bs.fighters[side].char.name}</div>` +
    `<div class="hint">${hint}</div></div>`;
  handoffEl.className = `on side${teamOf(side)}`;
}

export function hideHandoff(): void {
  bs.waitingHandoff = false;
  handoffEl.className = "";
}

// 押されたら開始する（押した指で、そのままコインを投入しないよう、pointerdown を止める）
handoffEl.addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  unlockAudio();
  if (!bs.paused) hideHandoff();
});

// ---------------------------------------------------------------
// カメラ：HP が 0 になった瞬間は、JP 抽選のようにスクリーンへ寄せる
// ---------------------------------------------------------------
export const KO_CAM_TIME = 4.0; // スクリーンへ寄せておく秒数（倒れたキャラと勝ったキャラの姿を見せる）
export const KO_AFTERGLOW = 1.5; // カメラが戻り始めてから、勝ち負けの表示を出すまでの秒数（余韻。以前の 2 秒では長く感じたので縮めた）
export const KO_CAM_TIME_SUB = 3.0; // ダブルスで 1 人目が倒れたときに、スクリーンへ寄せておく秒数（試合は続く）
const camTarget = new THREE.Vector3();
const koCamPos = new THREE.Vector3();
const koCamTarget = new THREE.Vector3(0, SCREEN_Y, WALL_Z);

export function updateCamera(dt: number): void {
  bs.koHold = Math.max(0, bs.koHold - dt);
  const want = bs.koHold > 0 ? 1 : 0;
  // 寄るときは素早く、戻るときはゆっくり
  bs.koBlend += (want - bs.koBlend) * Math.min(1, dt * (want > bs.koBlend ? 5 : 3));
  // スクリーンがちょうど画面いっぱいに入る距離（画面の縦横比で変わる）
  const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const tanX = tanY * camera.aspect;
  const dist = Math.max((SCREEN_H / 2) * 1.25 / tanY, (SCREEN_W / 2) * 1.08 / tanX);
  koCamPos.set(0, SCREEN_Y + 0.2, WALL_Z + dist);
  const k = bs.koBlend * bs.koBlend * (3 - 2 * bs.koBlend);
  camera.position.lerpVectors(CAM_POS, koCamPos, k);
  camTarget.lerpVectors(CAM_TARGET, koCamTarget, k);
  camera.lookAt(camTarget);
  // スマホの縦向きでは、帯を置く分だけ台を下へずらす（スクリーンへ寄るときは、ずらすのをやめて真ん中に映す）
  const shift = viewShift * (1 - k);
  if (shift > 0.5) camera.setViewOffset(window.innerWidth, window.innerHeight, 0, -shift, window.innerWidth, window.innerHeight);
  else if (camera.view?.enabled) camera.clearViewOffset();
}

// ---------------------------------------------------------------
// 画面の表示（DOM）
// ---------------------------------------------------------------
const topEl = document.createElement("div");
topEl.id = "bTop";
topEl.className = "gameUi";
document.body.appendChild(topEl);
// 上の枠の高さが変わったら、スマホの帯の位置も直す
new ResizeObserver(() => layoutBand()).observe(topEl);
// 時計の下の「投了」ボタン（中身は毎回書き換えるので、外側の枠で押されたことを受け取る）
topEl.addEventListener("click", (ev) => {
  if (DEMO) return; // デモでは、投了や攻撃の相手の選択を受け付けない
  const el = ev.target as HTMLElement;
  if (el.closest(".resign")) {
    unlockAudio();
    resign();
    return;
  }
  // ダブルス：いま操作している人の敵の枠をクリックすると、攻撃の相手に選ぶ
  // （もう一度クリックすると、選ぶのをやめてランダムに戻す）
  const panel = el.closest<HTMLElement>(".bPanel.selectable");
  const c = controller();
  if (panel && c >= 0) {
    unlockAudio();
    const i = Number(panel.dataset.idx);
    if (!alive(i) || teamOf(i) === teamOf(c)) return;
    chosenTarget[c] = chosenTarget[c] === i ? -1 : i;
    playReelStop();
  }
});
const bottomEl = document.createElement("div");
bottomEl.id = "bBottom";
bottomEl.className = "gameUi";
document.body.appendChild(bottomEl);
const bannerEl = document.createElement("div");
bannerEl.id = "bBanner";
document.body.appendChild(bannerEl);
export const dialogEl = document.createElement("div");
dialogEl.id = "dialog";
document.body.appendChild(dialogEl);
const toastEl = document.createElement("div");
toastEl.id = "toast";
document.body.appendChild(toastEl);
let toastTimer = 0;
/** ボーナス物の効果を、画面の真ん中より少し下に大きく出す（どちらのキャラの効果かを色で分ける） */
const bonusToastEl = document.createElement("div");
bonusToastEl.id = "bonusToast";
document.body.appendChild(bonusToastEl);
export function showBonusToast(side: number, medal: string, text: string): void {
  // 1 行目に取ったメダル、2 行目に効果（ダブルスでは、だれが取ったかも出す）
  const who = DOUBLES ? `<small>${bs.fighters[side].char.name}</small>` : "";
  bonusToastEl.innerHTML = `<div class="medal">${who}${medal}</div><div class="effect">${text}</div>`;
  bonusToastEl.className = "";
  void bonusToastEl.offsetWidth;
  bonusToastEl.className = `on side${teamOf(side)}`;
}

export function showToast(text: string): void {
  toastEl.textContent = text;
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("on"), 2200);
}

export function showBanner(title: string, sub: string, side: 0 | 1): void {
  bannerEl.innerHTML = `<div class="title">${title}</div><div class="sub">${sub}</div>`;
  bannerEl.className = `on side${side}`;
}
export function hideBanner(): void {
  bannerEl.className = "";
}

/** 1 ターンに大量に落ちたときの「○ HIT!」の演出 */
const bigHitEl = document.createElement("div");
bigHitEl.id = "bigHit";
document.body.appendChild(bigHitEl);
const hitFlashEl = document.createElement("div");
hitFlashEl.id = "hitFlash";
document.body.appendChild(hitFlashEl);
export function showBigHit(n: number): void {
  if (bs.owner === -1) return;
  bigHitEl.innerHTML = `<b>${n}</b> HIT!`;
  bigHitEl.className = "";
  void bigHitEl.offsetWidth;
  bigHitEl.className = `on side${teamOf(bs.owner)}`;
  // 目線がずれないよう、カメラは動かさず、画面のふちを光らせて強調する
  hitFlashEl.className = "";
  void hitFlashEl.offsetWidth;
  hitFlashEl.className = `on side${teamOf(bs.owner)}`;
  playFanfare();
}

/** 投入を終えた理由 */
export type EndReason = "full" | "end" | "time" | "empty";

/** 上限まで使わずに投入を終えたときの「ターン終了」の表示 */
const endNoticeEl = document.createElement("div");
endNoticeEl.id = "endNotice";
document.body.appendChild(endNoticeEl);
export function showEndNotice(side: number, why: EndReason, guard: number): void {
  // 見出しとガードだけを出す（温存した枚数は、時計の下のコインの印で見える）
  const title = why === "time" ? "時間切れ" : why === "empty" ? "手持ちなし" : "ターン終了";
  const guardText = guard > 0 ? `<div class="guard">🛡 <b>${Math.round(guard * 100)}%</b></div>` : "";
  endNoticeEl.innerHTML = `<div class="title">${title}</div>` + guardText;
  endNoticeEl.className = "";
  void endNoticeEl.offsetWidth;
  endNoticeEl.className = `on side${teamOf(side)}`;
  playTurn();
}

/** ターンの終わりの「合計ダメージ」の表示 */
export const TURN_RESULT_TIME = 1.0; // 表示しておく秒数（長いとテンポが悪くなる）
const turnResultEl = document.createElement("div");
turnResultEl.id = "turnResult";
document.body.appendChild(turnResultEl);
export function showTurnResult(side: number, dmg: number, hits: number, maxCombo: number): void {
  // 数字を主役にし、文字は短い英語の記号だけにする
  const detail = [`${hits} HIT`, maxCombo >= 2 ? `${maxCombo} COMBO` : ""].filter(Boolean).join("　");
  turnResultEl.innerHTML = `<div class="total"><b>${dmg}</b> DMG</div>` + `<div class="detail">${detail}</div>`;
  turnResultEl.className = "";
  void turnResultEl.offsetWidth;
  turnResultEl.className = `on side${teamOf(side)}`;
  playFanfare();
}
export function hideTurnResult(): void {
  turnResultEl.className = "";
}

/** 手持ちが増えたときに、キャラの枠の枚数を弾ませる */
export function popPanel(side: number, cls: "gain"): void {
  if (SIM) return; // 自動対戦では、画面の演出を省く
  const el = topEl.querySelector<HTMLElement>(`.bPanel.f${side}`);
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

// 残り時間のアナログ時計（30 秒で 1 周。10・20・30 の目盛りに数字を書き、残りの時間を扇形で塗る）
const CLOCK_PX = 192; // 時計の絵の大きさ（表示は CSS で縮める）
const clockCanvas = document.createElement("canvas");
clockCanvas.width = CLOCK_PX;
clockCanvas.height = CLOCK_PX;
clockCanvas.className = "clock";
let clockState = "";

function drawClock(): void {
  const active = bs.phase === "turn";
  const left = active ? Math.max(0, bs.turnLeft) : bs.phase === "settle" ? 0 : TURN_TIME;
  const side = bs.owner >= 0 ? teamOf(bs.owner) : 0;
  const state = `${active}|${bs.phase}|${side}|${left.toFixed(1)}`;
  if (state === clockState) return;
  clockState = state;
  const g = clockCanvas.getContext("2d")!;
  const c = CLOCK_PX / 2;
  const r = c - 8;
  g.clearRect(0, 0, CLOCK_PX, CLOCK_PX);
  // 文字盤
  g.fillStyle = "#f8f4ec";
  g.strokeStyle = side === 0 ? "#ffd75a" : "#7fdcff";
  g.lineWidth = 10;
  g.beginPath();
  g.arc(c, c, r, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  // 秒数 n の位置の角度。キッチンタイマーのように、針は 30（真上）→ 20 → 10 と時計回りに進む
  const angleOf = (n: number) => -Math.PI / 2 + (1 - n / TURN_TIME) * Math.PI * 2;
  // 残りの時間を扇形で塗る（針の位置から真上まで、時計回りに）
  const hurry = active && left <= 5;
  if (left > 0) {
    g.fillStyle = hurry ? "rgba(255, 60, 60, 0.75)" : side === 0 ? "rgba(255, 190, 40, 0.65)" : "rgba(60, 170, 255, 0.6)";
    g.beginPath();
    g.moveTo(c, c);
    g.arc(c, c, r - 6, angleOf(left), Math.PI * 1.5);
    g.closePath();
    g.fill();
  }
  // 目盛り（1 秒ごとに小さく、5 秒ごとに大きく）
  g.strokeStyle = "#302030";
  for (let i = 0; i < 30; i++) {
    const a = (i / 30) * Math.PI * 2 - Math.PI / 2;
    const big = i % 5 === 0;
    g.lineWidth = big ? 5 : 2;
    g.beginPath();
    g.moveTo(c + Math.cos(a) * (r - (big ? 22 : 12)), c + Math.sin(a) * (r - (big ? 22 : 12)));
    g.lineTo(c + Math.cos(a) * (r - 4), c + Math.sin(a) * (r - 4));
    g.stroke();
  }
  // 10・20・30 の数字（30 は真上）
  g.fillStyle = "#302030";
  g.font = "bold 30px sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const n of [10, 20, 30]) {
    const a = angleOf(n);
    g.fillText(String(n), c + Math.cos(a) * (r - 44), c + Math.sin(a) * (r - 44));
  }
  // 針（残りの秒数を指す）
  const a = angleOf(left);
  g.strokeStyle = hurry ? "#d01020" : "#202030";
  g.lineWidth = 7;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(c, c);
  g.lineTo(c + Math.cos(a) * (r - 26), c + Math.sin(a) * (r - 26));
  g.stroke();
  g.fillStyle = "#202030";
  g.beginPath();
  g.arc(c, c, 9, 0, Math.PI * 2);
  g.fill();
  // 投入を終えて待っている間は「待機」と出す
  if (!active) {
    g.fillStyle = "rgba(40, 30, 50, 0.55)";
    g.beginPath();
    g.arc(c, c, r, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#ffffff";
    g.font = "bold 40px sans-serif";
    g.fillText(bs.phase === "settle" ? "待機" : "－", c, c);
  }
}

// 画面に出すボタンは一時停止（❚❚）だけにする（画面のいちばん下に置く）。
// 音・早送り・ガイド・メニューへのボタンは、コイン落としの操作に直接関係がなく、遊んでいる最中に
// 間違えて押すと困る（特に「メニューへ」）ので、一時停止の画面の中にまとめる。
// 一時停止の幕（#pauseOverlay）より手前に出し、一時停止中でも「再開」を押せるようにする
const controlsEl = document.createElement("div");
controlsEl.id = "bControls";
controlsEl.className = "gameUi";
document.body.appendChild(controlsEl);
const pauseBtn = document.createElement("button");
pauseBtn.className = "pauseBtn";
controlsEl.appendChild(pauseBtn);
// 一時停止の画面：「PAUSE」の下に、再開・音の設定・早送り・ガイド・メニューへのボタンを並べる
const pauseOverlay = document.createElement("div");
pauseOverlay.id = "pauseOverlay";
pauseOverlay.innerHTML =
  `<div class="label">PAUSE</div>` +
  `<div class="pausePanel">` +
  `<button class="resume">▶ 再開</button>` +
  `<div class="row soundRow">` +
  `<button class="toggle"></button>` +
  `<button class="down" title="音量を下げる">−</button>` +
  `<span class="level"></span>` +
  `<button class="up" title="音量を上げる">＋</button>` +
  `</div>` +
  `<div class="row"><button class="fastBtn"></button><button class="guideBtn"></button></div>` +
  `<button class="toMenu">メニューへ</button>` +
  `</div>` +
  `<div class="hint">${usesTouchPad() ? "「再開」ボタンで続きから遊べます" : "「再開」ボタンか P キーで続きから遊べます"}</div>`;
document.body.appendChild(pauseOverlay);
const resumeBtn = pauseOverlay.querySelector<HTMLButtonElement>(".resume")!;
const soundRow = pauseOverlay.querySelector<HTMLElement>(".soundRow")!;
const soundToggleBtn = soundRow.querySelector<HTMLButtonElement>(".toggle")!;
const volDownBtn = soundRow.querySelector<HTMLButtonElement>(".down")!;
const volUpBtn = soundRow.querySelector<HTMLButtonElement>(".up")!;
const volLevelEl = soundRow.querySelector<HTMLSpanElement>(".level")!;
const fastBtn = pauseOverlay.querySelector<HTMLButtonElement>(".fastBtn")!;
const guideBtn = pauseOverlay.querySelector<HTMLButtonElement>(".guideBtn")!;
const menuBtn = pauseOverlay.querySelector<HTMLButtonElement>(".toMenu")!;
menuBtn.addEventListener("click", () => {
  location.href = location.pathname;
});

/** 上の段：左右のキャラの枠（HP・手持ち・SP）と、真ん中のターン数・時計 */
export function buildTop(): void {
  // 枠の色や左右の向きは、チームで決める（p0：味方、p1：敵）。f○ は選手の番号
  const panel = (side: number) => {
    const c = bs.fighters[side].char;
    const team = teamOf(side);
    // 札：人は「1P」〜「4P」、CPU は「CPU」（人が 1 人のときの味方は「バディ」）。CPU の札は灰色にする
    const who = whoLabel(side);
    const cpu = bs.matchPlayers[side] > 0 ? "" : " cpu";
    // ダブルスでは、いま操作している人の敵の枠を、クリックで攻撃の相手に選べる（selectable は updateUi で付け外しする）
    return (
      `<div class="bPanel p${team} f${side}" data-idx="${side}">` +
      `<div class="portrait"></div>` +
      `<div class="info">` +
      `<div class="name"><span class="who${cpu}">${who}</span>${c.name}</div>` +
      `<div class="hpbar"><div class="fill"></div></div>` +
      // 同時モードでは、手持ちの代わりに「いま投入できる枚数／上限」を出し、その下に回復の進み具合のバーを出す
      `<div class="row"><span class="hand" title="${LIVE ? "投入できる枚数（時間で回復する）" : "手持ち"}">🪙 <b></b></span><span class="sp">SP</span></div>` +
      (LIVE ? `<div class="regenbar" title="投入枠の回復"><div class="fill"></div></div>` : "") +
      // SP のバー。スキルに必要な SP の位置に目印の線を引く
      `<div class="spbar" title="SP"><div class="fill"></div><i class="mark" style="${team === 0 ? "left" : "right"}:${(c.skill.cost / SP_MAX) * 100}%"></i></div>` +
      `<div class="effects"></div>` +
      `</div></div>`
    );
  };
  // 左の列に左のチーム（1 人目、その下に 2 人目）、右の列に右のチーム（1 人目、その下に 2 人目）
  const col = (team: TeamNo) => membersOf(team).map(panel).join("");
  topEl.innerHTML =
    `<div class="bCol left">${col(0)}</div>` +
    // ターン数（同時モードは残り時間）の下に、いま台の上にあるコインの枚数を出す（updateOnTable）
    `<div class="bCenter"><div class="turnBox"><div class="turnNo"></div><div class="onTable"></div></div><div class="clockBox"></div><div class="dropsLeft"></div></div>` +
    `<div class="bCol right">${col(1)}</div>`;
  topEl.classList.toggle("doubles", DOUBLES);
  for (const f of bs.fighters) {
    const c = f.char;
    topEl.querySelector(`.f${f.idx} .portrait`)!.appendChild(makePortrait(c.id, 2, "idle", f.team === 1, c.variant));
  }
  topEl.querySelector(".clockBox")!.appendChild(clockCanvas);
  clockState = "";
  topState = "";
  onTableState = "";
}

/**
 * 「台の上」のコインの枚数（バトルの目安にする）。同時モードでは、コインの色（チーム）ごとに分けて出す
 * （左のチームは金色、右のチームは青みがかった銀色）
 */
let onTableState = "";
export function updateOnTable(): void {
  const el = topEl.querySelector<HTMLElement>(".onTable");
  if (!el) return;
  let html: string;
  if (LIVE) {
    let n1 = 0;
    for (const c of coins) if (teamOfCoin(c) === 1) n1++;
    const n0 = coins.length - n1;
    html = `<span class="lbl">台の上</span><span class="t0"><i></i><b>${n0}</b></span><span class="t1"><i></i><b>${n1}</b></span>`;
  } else {
    html = `<span class="lbl">台の上</span><b>${coins.length}</b><span class="unit">枚</span>`;
  }
  if (html === onTableState) return;
  onTableState = html;
  el.innerHTML = html;
}

/** スキルの説明が 2 行分の高さに収まるまで、文字を小さくする（下の段の高さを変えないため。style.css を参照） */
// 下の段を隠している間は測れないので、出してから（updateUi で）測り直す
let descFitPending = false;
function fitSkillDesc(): void {
  const el = bottomEl.querySelector<HTMLElement>(".skillBtn .desc");
  descFitPending = !el || el.clientHeight === 0;
  if (!el || descFitPending) return;
  el.style.fontSize = "";
  let size = parseFloat(getComputedStyle(el).fontSize);
  while (el.scrollHeight > el.clientHeight + 1 && size > 8) {
    size -= 0.5;
    el.style.fontSize = `${size}px`;
  }
}
window.addEventListener("resize", () => fitSkillDesc());

/** 下の段のスキルのボタンを、どの選手のスキルで作ったか */
let bottomFor = -1;

/**
 * 下の段のスキルのボタンに出す選手（いま操作している人。人がいなければ最初の選手）。
 * 同時モードでは、いま操作している人のチームの、前に出ている選手（バディが前なら、バディのスキル）
 */
function bottomFighter(): number {
  const c = Math.max(0, controller());
  return LIVE && bs.fighters ? liveFront(teamOf(c)) : c;
}

/** 下の段：ターンの情報・スキルのボタン・ターン終了ボタン（人が交代したら、その人のスキルで作り直す） */
export function buildBottom(): void {
  bottomFor = bottomFighter();
  const s = bs.fighters[bottomFor].char.skill;
  // 人が 2 人以上のときは、だれのスキルかを札で示す
  const who = HUMANS > 1 && isHuman(bottomFor) ? `<span class="who">${whoLabel(bottomFor)}</span>` : "";
  bottomEl.innerHTML =
    `<div class="turnBar">` +
    `<div class="info"><span class="mul" title="ダメージの倍率"></span><span class="guardNow" title="いま終えたときのガード"></span></div>` +
    `<button id="skillBtn" class="skillBtn" title="スキル（S キー）">` +
    `<span class="top">${who}<span class="name">${s.name}</span><span class="cost">SP ${s.cost}</span></span>` +
    `<span class="desc">${skillDesc(s, LIVE)}</span>` +
    `</button>` +
    // 同時モードでは、ターン終了の代わりに「交代」（ダブルスだけ出す。style.css）
    (LIVE
      ? `<button id="endTurn" class="swapBtn" title="前と後ろの選手を入れ替える（C キー）">交代<span class="key">C</span></button>`
      : `<button id="endTurn" title="ターン終了（E キー）">ターン終了<span class="key">E</span></button>`) +
    `</div>`;
  bottomEl.querySelector("#endTurn")!.addEventListener("click", () => {
    unlockAudio();
    if (LIVE) humanSwap();
    else if (canEndTurn()) finishInput("end");
  });
  bottomEl.querySelector("#skillBtn")!.addEventListener("click", () => {
    unlockAudio();
    if (!DEMO) humanSkill(); // デモでは、スキルは CPU が使う
  });
  bottomEl.classList.toggle("team1", teamOf(bottomFor) === 1);
  bottomState = "";
  fitSkillDesc();
}

/** 同時モードの、スキルのボタンの「SP ○」の所に出す文字（使ったあとの待ち時間は残りの秒数） */
function liveCostText(side: number): string {
  const f = bs.fighters[side];
  return f.skillCd > 0 ? `あと ${Math.ceil(f.skillCd)} 秒` : `SP ${f.char.skill.cost}`;
}

/** 効いている効果の一覧（キャラの枠に小さく出す） */
function effectChips(side: number): string {
  const chips: string[] = [];
  if (bs.skillUsed && bs.owner === side && (bs.phase === "turn" || bs.phase === "settle")) {
    chips.push(`<span class="chip up" title="${bs.fighters[side].char.skill.name}">★</span>`);
  }
  const m = atkMul(side);
  if (m !== 1) chips.push(`<span class="chip up" title="攻撃">⚔×${m}</span>`);
  if (LIVE) {
    const f = bs.fighters[side];
    if (f.hasteLeft > 0) chips.push(`<span class="chip up" title="投入枠の回復が速い">⚡↑</span>`);
    if (f.slowLeft > 0) chips.push(`<span class="chip down" title="投入枠の回復が遅い">⚡↓</span>`);
    // スキルを使ったあとの待ち時間：使えないことと、あと何秒かを出す
    if (f.skillCd > 0) chips.push(`<span class="chip skillWait" title="スキルを使ったあと、しばらくは使えない">スキル× ${Math.ceil(f.skillCd)}</span>`);
  }
  const lost = bs.fighters[side].sideLost;
  if (lost > 0) chips.push(`<span class="chip down" title="サイドに落ちて相手のものになった枚数">サイド落ち ${lost}</span>`);
  const g = bs.fighters[side].guard;
  if (g > 0) chips.push(`<span class="chip guard" title="ガード">🛡${Math.round(g * 100)}%</span>`);
  return chips.join("");
}

let topState = "";
let bottomState = "";
export function updateUi(): void {
  if (descFitPending) fitSkillDesc();
  if (LIVE) {
    updateUiLive();
    return;
  }
  drawClock();
  // 上の段
  // 投入機に入れて、まだ出ていない分は、いま番の選手の手持ちから引いて見せる
  const shownHand = (i: number) => bs.fighters[i].hand - (bs.owner === i ? bs.launchers[teamOf(i)].pending : 0);
  const parts: string[] = [];
  for (const f of bs.fighters) {
    parts.push(`${f.hp}|${shownHand(f.idx)}|${Math.floor(f.sp)}|${effectChips(f.idx)}|${alive(f.idx)}`);
  }
  // 操作できない待ち時間には、何を待っているのかを時計の下に出す（操作できるときは出さない）
  let waitText = "";
  const inTurn = bs.phase === "turn" || bs.phase === "settle";
  const human = isHuman(bs.owner);
  const emptyNow = bs.owner >= 0 && shownHand(bs.owner) <= 0;
  if (bs.phase === "order") waitText = "順番待ち中…";
  else if (bs.phase === "banner" && bs.waitingHandoff) waitText = "交代待ち…";
  else if (inTurn && bs.owner >= 0 && !human) waitText = whoLabel(bs.owner) === "バディ" ? "バディのターン中…" : "CPU のターン中…";
  else if (bs.phase === "turn" && human && emptyNow && bs.drops === 0) waitText = "手持ちなし…待機中";
  else if (bs.phase === "settle" && human) waitText = emptyNow ? "手持ち 0 枚…待機中" : "落ちきるまで待機中…";
  else if (bs.phase === "result") waitText = "待機中…";
  const resignable = canResign();
  const ctrl = controller();
  const target = selectedTarget();
  const state = `${parts.join("/")}|${turnNumber()}|${bs.owner}|${bs.phase}|${bs.drops}|${bs.maxDrops}|${waitText}|${resignable}|${target}|${ctrl}`;
  if (state !== topState) {
    topState = state;
    for (const f of bs.fighters) {
      const side = f.idx;
      const p = topEl.querySelector(`.bPanel.f${side}`)!;
      const ratio = f.hp / f.char.maxHp;
      const fill = p.querySelector<HTMLElement>(".hpbar .fill")!;
      fill.style.width = `${ratio * 100}%`;
      fill.className = `fill ${ratio > 0.5 ? "high" : ratio > 0.25 ? "mid" : "low"}`;
      // HP はバーの長さと色で見せる（数値は、PC でバーにマウスを乗せたときだけ出す）
      p.querySelector<HTMLElement>(".hpbar")!.title = `HP ${f.hp} / ${f.char.maxHp}`;
      const hand = shownHand(side);
      p.querySelector(".hand b")!.textContent = String(hand);
      p.querySelector(".hand")!.classList.toggle("few", hand <= 10);
      // 1 ターンで使い切ってしまう枚数（キャラの上限以下）になったら、点滅して知らせる
      p.querySelector(".hand")!.classList.toggle("danger", hand <= f.char.maxDrops);
      p.querySelector(".sp")!.classList.toggle("ready", f.sp >= f.char.skill.cost);
      p.querySelector<HTMLElement>(".spbar .fill")!.style.width = `${(f.sp / SP_MAX) * 100}%`;
      p.querySelector(".effects")!.innerHTML = effectChips(side);
      // 手番のキャラの枠を目立たせ、相手の枠は暗くする
      const playing = bs.phase === "turn" || bs.phase === "settle" || bs.phase === "result" || bs.phase === "banner";
      p.classList.toggle("active", bs.owner === side && playing);
      p.classList.toggle("waiting", bs.owner !== side && bs.owner !== -1 && playing);
      // 倒れた選手の枠は、暗くして「DOWN」と出す。攻撃の相手に選んでいる敵の枠には、印をつける
      p.classList.toggle("down", !alive(side));
      p.classList.toggle("target", target === side);
      // ダブルスでは、いま操作している人の敵の枠を、クリックで攻撃の相手に選べる
      const selectable = DOUBLES && !DEMO && ctrl >= 0 && f.team !== teamOf(ctrl);
      p.classList.toggle("selectable", selectable);
      if (selectable) p.setAttribute("title", `${usesTouchPad() ? "タップ" : "クリック"}で攻撃の相手に選ぶ`);
      else p.removeAttribute("title");
    }
    topEl.querySelector(".turnNo")!.innerHTML = `TURN <b>${Math.min(turnNumber(), MAX_TURNS)}</b> / ${MAX_TURNS}`;
    // 時計の下：このターンにあと何枚投入できるか（コインの印で、残りを明るく、使った分を暗く）と、待ちの文字
    const left = topEl.querySelector<HTMLElement>(".dropsLeft")!;
    let html = waitText ? `<div class="wait">${waitText}</div>` : "";
    // 手持ちが 0 枚で待つしかないときは、待ちの文字の横に「投了」ボタンを出す
    if (resignable) html += `<button class="resign" title="この試合を負けにして終える">投了</button>`;
    if (bs.phase === "turn" && bs.owner !== -1) {
      const rest = Math.max(0, bs.maxDrops - bs.drops);
      const pips = Array.from({ length: bs.maxDrops }, (_, i) => `<i class="${i < rest ? "on" : ""}"></i>`).join("");
      html += `<div class="pips">${pips}</div>`;
    }
    left.innerHTML = html;
    left.className = html ? `dropsLeft show side${bs.owner >= 0 ? teamOf(bs.owner) : 0}` : "dropsLeft";
  }
  // スクリーンにも、狙っている相手の頭の上に印を出す
  bs.screen.targetMark = target;

  // 下の段（人が交代したら、その人のスキルで作り直す）
  if (bottomFighter() !== bottomFor) buildBottom();
  const mine = human && inTurn;
  // 倍率とガードは記号つきで出す
  const mul = inTurn && human ? `×${dropMultiplier(Math.max(1, bs.drops)).toFixed(2)}` : "";
  const guardNow = bs.phase === "turn" && human && bs.drops >= 1 ? guardFor(bs.drops) : 0;
  const guardText = guardNow > 0 ? `🛡${Math.round(guardNow * 100)}%` : "";
  const skillState = canUseSkill(bottomFor) && human ? "on" : bs.skillUsed && bs.owner === bottomFor && human ? "used" : "off";
  const bState = `${mul}|${guardText}|${canEndTurn()}|${skillState}|${mine}|${bs.owner}|${bs.phase}`;
  if (bState !== bottomState) {
    bottomState = bState;
    bottomEl.querySelector(".mul")!.textContent = mul;
    bottomEl.querySelector(".guardNow")!.textContent = guardText;
    bottomEl.querySelector<HTMLButtonElement>("#endTurn")!.disabled = !canEndTurn();
    const sb = bottomEl.querySelector<HTMLButtonElement>("#skillBtn")!;
    sb.disabled = skillState !== "on";
    sb.classList.toggle("used", skillState === "used");
    bottomEl.classList.toggle("mine", mine);
    bottomEl.classList.toggle("cpu", bs.owner >= 0 && !human && inTurn);
  }
}

// ---------------------------------------------------------------
// 一時停止と音
// ---------------------------------------------------------------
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
function applySound(): void {
  setSoundSettings(soundOn, soundLevel);
  soundToggleBtn.title = "M キーでも切り替えられます";
  soundToggleBtn.textContent = soundOn ? "🔊 音 ON" : "🔇 音 OFF";
  soundToggleBtn.classList.toggle("off", !soundOn);
  volLevelEl.textContent = `音量 ${soundLevel}`;
  volDownBtn.disabled = soundLevel <= 0;
  volUpBtn.disabled = soundLevel >= 10;
  soundRow.classList.toggle("muted", !soundOn);
  try {
    localStorage.setItem(SOUND_KEY, JSON.stringify({ on: soundOn, level: soundLevel }));
  } catch {
    // 保存できなくても、この場の設定としては使える
  }
}
// 早送り：人がコインを入れている間を除き、待つだけの場面（CPU の番・コインが落ちきるまでの待ち・順番のゲージ・
// KO の演出・トーナメント表の演出・VS の画面）を FAST_SPEED 倍の速さで進める。切り替えはブラウザーに覚えておく
export const FAST_SPEED = 2;
const FAST_KEY = "coinPusherClaude.fast.v1";
let fastOn = false;
try {
  fastOn = localStorage.getItem(FAST_KEY) === "1";
} catch {
  // 読めないときは、早送りなしで始める
}
function applyFast(): void {
  fastBtn.textContent = fastOn ? `▶▶ ${FAST_SPEED} 倍速` : "▶▶ 早送り";
  fastBtn.classList.toggle("active", fastOn);
  fastBtn.title = "F キーでも切り替えられます";
  try {
    localStorage.setItem(FAST_KEY, fastOn ? "1" : "0");
  } catch {
    // 保存できなくても、この場の設定としては使える
  }
}
/** 早送りを切り替える */
export function toggleFast(): void {
  fastOn = !fastOn;
  applyFast();
}
applyFast();
fastBtn.addEventListener("click", () => {
  unlockAudio();
  toggleFast();
});
/** 早送りがオンか（オンでも、人がコインを入れている間はふつうの速さで進める。battle.ts の frame を参照） */
export function fastForward(): boolean {
  return fastOn;
}
/** 早送りが効かない場面（人の番など）では、ボタンを薄くして、いまは効いていないことを示す（押して切り替えることはできる） */
export function setFastIdle(idle: boolean): void {
  fastBtn.classList.toggle("idle", idle);
}

// 狙いのガイド（battleGuide.ts）：好みが分かれるので、出すかどうかを選べるようにする。初めは出さない。
// 切り替えはブラウザーに覚えておく
const GUIDE_KEY = "coinPusherClaude.guide.v1";
let guideOn = false;
try {
  guideOn = localStorage.getItem(GUIDE_KEY) === "1";
} catch {
  // 読めないときは、ガイドなしで始める
}
function applyGuide(): void {
  guideBtn.textContent = guideOn ? "◎ ガイド ON" : "◎ ガイド OFF";
  guideBtn.classList.toggle("active", guideOn);
  guideBtn.title = "G キーでも切り替えられます";
  try {
    localStorage.setItem(GUIDE_KEY, guideOn ? "1" : "0");
  } catch {
    // 保存できなくても、この場の設定としては使える
  }
}
/** 狙いのガイドを出すかどうかを切り替える */
export function toggleGuide(): void {
  guideOn = !guideOn;
  applyGuide();
}
applyGuide();
guideBtn.addEventListener("click", () => {
  unlockAudio();
  toggleGuide();
});
/** 狙いのガイドを出す設定か */
export function guideEnabled(): boolean {
  return guideOn;
}

export function toggleSound(): void {
  soundOn = !soundOn;
  applySound();
}
applySound();
soundToggleBtn.addEventListener("click", () => {
  unlockAudio();
  toggleSound();
});
volDownBtn.addEventListener("click", () => {
  unlockAudio();
  soundLevel = Math.max(0, soundLevel - 1);
  applySound();
});
volUpBtn.addEventListener("click", () => {
  unlockAudio();
  soundLevel = Math.min(10, soundLevel + 1);
  // 音量を上げたときは、音が出ている状態にする（フリーモードと同じ）
  soundOn = true;
  applySound();
});
export function setPaused(p: boolean): void {
  bs.paused = p;
  // 止めていない間は記号（❚❚）だけにして、ボタンを小さくする（止めている間は「▶ 再開」と出す）
  pauseBtn.textContent = bs.paused ? "▶ 再開" : "❚❚";
  pauseBtn.title = bs.paused ? "再開する（P キー）" : "一時停止（P キー）。音・早送り・ガイド・メニューへは、一時停止の画面にあります";
  pauseBtn.classList.toggle("active", bs.paused);
  pauseOverlay.classList.toggle("on", bs.paused);
  setAudioPaused(bs.paused);
  document.body.classList.toggle("paused", bs.paused);
  keys.clear();
}
setPaused(false);
/** 一時停止を切り替えてよい場面か（キャラ選択とトーナメント表は、それぞれの画面にメニューへのボタンがあるので止めない。
 * 勝負がついたあと（結果の画面）は、音やメニューへのボタンを使えるよう、止められるようにする） */
export function canPause(): boolean {
  return bs.phase !== "select" && bs.phase !== "bracket";
}
pauseBtn.addEventListener("click", () => {
  unlockAudio();
  if (!canPause()) return;
  setPaused(!bs.paused);
});
resumeBtn.addEventListener("click", () => {
  unlockAudio();
  setPaused(false);
});

if (DEMO) {
  const badge = document.createElement("div");
  badge.id = "modeBadge";
  badge.className = "battle";
  badge.textContent = "デモ";
  // 一時停止のボタンの右に出す
  controlsEl.appendChild(badge);
}

// デバッグ：デモと同じ場所（一時停止のボタンの右）に、青いしま模様で「デバッグ」とキーの説明を出す
if (DEBUG) {
  const badge = document.createElement("div");
  badge.id = "modeBadge";
  badge.className = "battle debug";
  badge.innerHTML = "デバッグ<small>1：HP 20　2：SP 最大</small>";
  controlsEl.appendChild(badge);
}

// ---------------------------------------------------------------
// 同時モードの上下の段（番がないので、残り時間・投入枠・ガード・スキルの待ち時間を出す）
// ---------------------------------------------------------------
/** 秒数を「2:05」の形にする */
function mmss(sec: number): string {
  const t = Math.ceil(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

function updateUiLive(): void {
  const parts: string[] = [];
  for (const f of bs.fighters) {
    parts.push(`${f.hp}|${f.hand}|${Math.floor(f.sp)}|${effectChips(f.idx)}|${alive(f.idx)}|${Math.ceil(f.skillCd)}`);
  }
  parts.push(`${bs.liveFront.join(",")}|${bs.swapLeft.map((t) => t > 0).join(",")}`);
  const left = liveLeft();
  const state = `${parts.join("/")}|${Math.ceil(left)}|${bs.phase}`;
  if (state !== topState) {
    topState = state;
    for (const f of bs.fighters) {
      const side = f.idx;
      const p = topEl.querySelector(`.bPanel.f${side}`)!;
      const ratio = f.hp / f.char.maxHp;
      const fill = p.querySelector<HTMLElement>(".hpbar .fill")!;
      fill.style.width = `${ratio * 100}%`;
      fill.className = `fill ${ratio > 0.5 ? "high" : ratio > 0.25 ? "mid" : "low"}`;
      p.querySelector<HTMLElement>(".hpbar")!.title = `HP ${f.hp} / ${f.char.maxHp}`;
      p.querySelector(".hand b")!.textContent = `${f.hand}/${f.char.maxDrops}`;
      // 投入枠が 0 枚のときは、灰色にして知らせる
      p.querySelector(".hand")!.classList.toggle("few", f.hand <= 0);
      p.querySelector(".sp")!.classList.toggle("ready", f.sp >= f.char.skill.cost && f.skillCd <= 0);
      p.querySelector<HTMLElement>(".spbar .fill")!.style.width = `${(f.sp / SP_MAX) * 100}%`;
      // スキルを使えない待ち時間の間は、SP のバーを灰色にする
      p.querySelector(".spbar")!.classList.toggle("cooldown", f.skillCd > 0);
      p.querySelector(".effects")!.innerHTML = effectChips(side);
      p.classList.toggle("down", !alive(side));
      // ダブルス：後ろにいる選手の枠は暗くして「控え」と出す。入れ替わっている間は、前に出た選手の枠を光らせる
      p.classList.toggle("bench", DOUBLES && alive(side) && liveFront(f.team) !== side);
      p.classList.toggle("swapping", DOUBLES && liveFront(f.team) === side && bs.swapLeft[f.team] > 0);
    }
    // 時計の代わりに、残り時間を出す（最後の 10 秒は赤く点滅させる）
    const t = topEl.querySelector<HTMLElement>(".turnNo")!;
    t.innerHTML = `残り <b>${mmss(left)}</b>`;
    t.classList.toggle("hurry", bs.phase === "live" && left <= 10);
    const dl = topEl.querySelector<HTMLElement>(".dropsLeft")!;
    const html = bs.phase === "live" && left <= 0 ? `<div class="wait">時間切れ！</div>` : "";
    dl.innerHTML = html;
    dl.className = html ? "dropsLeft show" : "dropsLeft";
  }
  // 回復の進み具合のバー（毎フレーム動くので、状態の文字列には入れない）
  for (const f of bs.fighters) {
    const bar = topEl.querySelector<HTMLElement>(`.bPanel.f${f.idx} .regenbar .fill`);
    if (!bar) continue;
    const w = `${(f.hand >= f.char.maxDrops ? 1 : f.regen) * 100}%`;
    if (bar.style.width !== w) bar.style.width = w;
  }
  bs.screen.targetMark = -1;

  // 下の段：スキルのボタンと、ダメージの倍率・いまのガード、ダブルスでは「交代」のボタン
  if (bottomFighter() !== bottomFor) buildBottom();
  const btns = [...bottomEl.querySelectorAll<HTMLButtonElement>(".skillBtn")];
  const sides = btns.map(() => bottomFor);
  const me = bs.fighters[bottomFor];
  const info = `×${LIVE_DAMAGE_MUL.toFixed(2)}|🛡${Math.round(me.guard * 100)}%`;
  const ctrl = controller();
  const swapTeam = teamOf(Math.max(0, ctrl));
  const swapOk = DOUBLES && !DEMO && isHuman(ctrl) && canSwap(swapTeam);
  const swapCd = Math.ceil(bs.swapCd[swapTeam]);
  const bState = `${info}|${sides.map((i) => `${canUseSkill(i)}${liveCostText(i)}`).join("/")}|${bs.phase}|${swapOk}|${swapCd}`;
  if (bState !== bottomState) {
    bottomState = bState;
    const mulEl = bottomEl.querySelector(".mul");
    const guardEl = bottomEl.querySelector(".guardNow");
    if (mulEl) mulEl.textContent = info ? `×${LIVE_DAMAGE_MUL.toFixed(2)}` : "";
    if (guardEl) guardEl.textContent = info ? `🛡${Math.round(me.guard * 100)}%` : "";
    btns.forEach((b, k) => {
      const i = sides[k];
      b.disabled = !canUseSkill(i) || DEMO || !isHuman(i);
      b.classList.toggle("used", bs.fighters[i].skillCd > 0);
      const cost = b.querySelector(".cost");
      if (cost) cost.textContent = liveCostText(i);
    });
    bottomEl.classList.toggle("mine", bs.phase === "live" && isHuman(bottomFor));
    // 交代のボタン：交代したあとの待ち時間は、残りの秒数を出す
    const sw = bottomEl.querySelector<HTMLButtonElement>("#endTurn");
    if (sw && DOUBLES) {
      sw.disabled = !swapOk;
      // 残りの秒数は、キーの案内（スマホでは隠す）とは別の札にして、スマホでも出す
      sw.innerHTML = swapCd > 0 ? `交代<span class="wait">あと ${swapCd} 秒</span>` : `交代<span class="key">C</span>`;
    }
  }
}
