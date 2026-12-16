// バトルモードの優勝の表彰の画面（スポットライト・トロフィー・花火・紙吹雪）

import { playChampion, playFirework } from "./sound";
import { makePortrait } from "./battleChars";
import { DEMO, DOUBLES, HUMANS } from "./battleConfig";
import { newTourStat, playersLabel, tourStats } from "./battleState";
import { ROUND_NAMES, bracketEl, championOf, demoCountdown, entryName, opponentOf, tour, tourPicks } from "./battleTournament";
import { countUpStats } from "./battleMatch";
import { battleUrl } from "./battleSelect";

// ---------------------------------------------------------------
// 優勝の表彰の画面
// ---------------------------------------------------------------
interface CeremonyFx {
  spark: { x: number; y: number; vx: number; vy: number; color: string; time: number; life: number }[];
  confetti: { x: number; y: number; vx: number; vy: number; rot: number; vr: number; color: string }[];
  time: number;
  nextFirework: number;
}

/**
 * 1P が優勝したときの表彰の画面。スポットライトの当たる台にキャラを大きく出し、トロフィー・花火・紙吹雪で祝う。
 * 下に、倒した 3 人（3 組）の顔と、大会を通した成績を出す。長いファンファーレを鳴らす
 * @param onShown デモのとき、出し終えてから呼ぶ（残り秒数を数えて、最初からやり直す）
 */
export function showChampionCeremony(onShown: (() => void) | null): void {
  if (!bracketEl.isConnected) return;
  const el = document.createElement("div");
  el.id = "ceremony";
  if (DOUBLES) el.classList.add("doubles");
  const champ = championOf();
  const me = tour.entrants[champ];
  const beaten = [0, 1, 2].map((r) => opponentOf(champ, r)).filter((i) => i >= 0);
  const st = tourStats.get(champ) ?? newTourStat();
  const stat = (name: string, v: number, unit: string) =>
    `<div class="row"><span class="name">${name}</span><b data-v="${v}">0</b><span class="unit">${unit}</span></div>`;
  const buttons = DEMO
    ? `<div class="demoNote"></div>`
    : `<button id="cAgain">${DOUBLES && HUMANS === 1 ? "同じ 2 人でもう一度" : "同じキャラでもう一度"}</button>` +
      `<button id="cReselect">キャラを選び直す</button>` +
      `<button id="cMenu">メニューへ</button>`;
  el.innerHTML =
    `<canvas class="fx"></canvas>` +
    `<div class="inner">` +
    `<div class="title">CHAMPION</div>` +
    `<div class="stage"><div class="trophy"></div><div class="heroes"></div></div>` +
    // 人が 2 人以上のときは、優勝した人の番号を出す（例：「2P 優勝！」）
    (HUMANS > 1 ? `<div class="champWho">${playersLabel(tour.players[champ])} 優勝！</div>` : "") +
    `<div class="name">${entryName(me)}</div>` +
    `<div class="beaten"><span class="cap">倒した相手</span>${beaten.map((_, k) => `<div class="foe"><div class="face"></div><div class="rnd">${ROUND_NAMES[k]}</div></div>`).join("")}</div>` +
    `<div class="stats">` +
    stat("与えたダメージ", st.dmg, "") +
    stat("最大コンボ", st.maxCombo, "") +
    stat("K.O.", st.ko, "回") +
    stat("投入", st.put, "枚") +
    stat("受け皿へ", st.won, "枚") +
    stat("スキル", st.skill, "回") +
    `</div>` +
    `<div class="buttons">${buttons}</div>` +
    `</div>`;
  // キャラは勝ちポーズで大きく、トロフィーは絵で描く
  const heroScale = DOUBLES ? 5 : 7;
  me.forEach((c, k) => el.querySelector(".heroes")!.appendChild(makePortrait(c.id, heroScale, "win", k === 1, c.variant)));
  el.querySelector(".trophy")!.appendChild(drawTrophy());
  beaten.forEach((idx, k) => {
    const face = el.querySelectorAll(".foe .face")[k];
    for (const c of tour.entrants[idx]) face.appendChild(makePortrait(c.id, 2, "lose", true, c.variant));
  });
  document.body.appendChild(el);
  playChampion();
  countUpStats(el);
  el.querySelector("#cAgain")?.addEventListener("click", () => (location.href = battleUrl(tourPicks)));
  el.querySelector("#cReselect")?.addEventListener("click", () => (location.href = battleUrl([])));
  el.querySelector("#cMenu")?.addEventListener("click", () => (location.href = location.pathname));
  // 背景の演出（スポットライト・花火・紙吹雪）
  const canvas = el.querySelector<HTMLCanvasElement>("canvas.fx")!;
  const fx: CeremonyFx = { spark: [], confetti: [], time: 0, nextFirework: 0.3 };
  const colors = ["#ffd75a", "#ff6070", "#7fdcff", "#80ff90", "#d090ff", "#ffffff"];
  const resize = () => {
    canvas.width = Math.round(innerWidth * Math.min(2, devicePixelRatio));
    canvas.height = Math.round(innerHeight * Math.min(2, devicePixelRatio));
  };
  resize();
  addEventListener("resize", resize);
  const burstConfetti = (n: number) => {
    for (let i = 0; i < n; i++)
      fx.confetti.push({
        x: Math.random(),
        y: -0.05 - Math.random() * 0.3,
        vx: (Math.random() - 0.5) * 0.08,
        vy: 0.12 + Math.random() * 0.15,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 8,
        color: colors[i % colors.length],
      });
  };
  burstConfetti(160);
  let last = performance.now();
  const loop = (now: number) => {
    if (!el.isConnected) {
      removeEventListener("resize", resize);
      return;
    }
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    stepCeremony(fx, dt, colors);
    if (fx.time < 8 && Math.random() < dt * 6) burstConfetti(3);
    drawCeremony(canvas, fx);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  if (onShown) {
    // デモは、表彰の画面の下に残り秒数を出し、時間がたったら最初からやり直す
    demoCountdown(el.querySelector(".demoNote"), DEMO_RESTART_WAIT, (s) => `${s} 秒後に最初からやり直します`, () => (location.href = battleUrl([])));
  }
}

/** 表彰の画面の花火と紙吹雪を dt 秒進める（位置は画面の幅・高さに対する割合） */
function stepCeremony(fx: CeremonyFx, dt: number, colors: string[]): void {
  fx.time += dt;
  fx.nextFirework -= dt;
  if (fx.nextFirework <= 0) {
    fx.nextFirework = 0.35 + Math.random() * 0.5;
    const x = 0.12 + Math.random() * 0.76;
    const y = 0.1 + Math.random() * 0.3;
    const color = colors[Math.floor(Math.random() * (colors.length - 1))];
    const n = 44;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const v = 0.22 + Math.random() * 0.06;
      fx.spark.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, color, time: 0, life: 1 + Math.random() * 0.5 });
    }
    playFirework();
  }
  for (let i = fx.spark.length - 1; i >= 0; i--) {
    const p = fx.spark[i];
    p.time += dt;
    p.vy += 0.18 * dt;
    p.vx *= 1 - 1.3 * dt;
    p.vy *= 1 - 1.3 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.time >= p.life) fx.spark.splice(i, 1);
  }
  for (const p of fx.confetti) {
    p.x += (p.vx + Math.sin(fx.time * 2 + p.rot) * 0.03) * dt;
    p.y += p.vy * dt;
    p.rot += p.vr * dt;
  }
  fx.confetti = fx.confetti.filter((p) => p.y < 1.05);
}

/** 表彰の画面の背景（左右から振れるスポットライト・花火・紙吹雪） */
function drawCeremony(canvas: HTMLCanvasElement, fx: CeremonyFx): void {
  const g = canvas.getContext("2d")!;
  const w = canvas.width;
  const h = canvas.height;
  g.clearRect(0, 0, w, h);
  g.save();
  g.globalCompositeOperation = "lighter";
  // スポットライト：左右の上から、キャラの立つ台を照らして、ゆっくり振れる
  for (const side of [-1, 1]) {
    const sx = w / 2 + side * w * 0.55;
    const sy = -h * 0.05;
    const tx = w / 2 + Math.sin(fx.time * 0.9 + (side > 0 ? 1.5 : 0)) * w * 0.12;
    const ty = h * 0.48;
    const ang = Math.atan2(ty - sy, tx - sx);
    const len = Math.hypot(tx - sx, ty - sy) * 1.25;
    const grad = g.createLinearGradient(sx, sy, sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
    grad.addColorStop(0, "rgba(255, 245, 200, 0.35)");
    grad.addColorStop(1, "rgba(255, 245, 200, 0)");
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(sx, sy);
    g.arc(sx, sy, len, ang - 0.13, ang + 0.13);
    g.closePath();
    g.fill();
  }
  // 花火
  for (const p of fx.spark) {
    const k = p.time / p.life;
    g.globalAlpha = 1 - k;
    g.fillStyle = p.color;
    g.beginPath();
    g.arc(p.x * w, p.y * h, Math.max(1.5, h * 0.004) * (1 - k * 0.6), 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
  // 紙吹雪
  const size = Math.max(5, h * 0.009);
  for (const p of fx.confetti) {
    g.save();
    g.translate(p.x * w, p.y * h);
    g.rotate(p.rot);
    g.scale(1, Math.cos(p.rot * 1.7));
    g.fillStyle = p.color;
    g.fillRect(-size, -size / 2, size * 2, size);
    g.restore();
  }
}

/** 金色のトロフィーの絵 */
function drawTrophy(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 120;
  c.height = 140;
  const g = c.getContext("2d")!;
  const gold = g.createLinearGradient(20, 0, 100, 0);
  gold.addColorStop(0, "#a8761c");
  gold.addColorStop(0.35, "#ffe58a");
  gold.addColorStop(0.6, "#ffc93a");
  gold.addColorStop(1, "#9a6a12");
  g.fillStyle = gold;
  g.strokeStyle = "#6a4608";
  g.lineWidth = 3;
  // 取っ手
  g.lineWidth = 9;
  g.strokeStyle = "#e0a830";
  for (const side of [-1, 1]) {
    g.beginPath();
    g.arc(60 + side * 38, 36, 16, side < 0 ? Math.PI * 0.5 : -Math.PI * 0.5, side < 0 ? Math.PI * 1.5 : Math.PI * 0.5, side > 0);
    g.stroke();
  }
  g.lineWidth = 3;
  g.strokeStyle = "#6a4608";
  // 杯
  g.beginPath();
  g.moveTo(22, 12);
  g.lineTo(98, 12);
  g.quadraticCurveTo(98, 76, 60, 84);
  g.quadraticCurveTo(22, 76, 22, 12);
  g.closePath();
  g.fill();
  g.stroke();
  // 柄と台
  g.fillRect(52, 84, 16, 22);
  g.strokeRect(52, 84, 16, 22);
  g.beginPath();
  g.moveTo(34, 106);
  g.lineTo(86, 106);
  g.lineTo(92, 124);
  g.lineTo(28, 124);
  g.closePath();
  g.fill();
  g.stroke();
  g.fillStyle = "#3a2a10";
  g.fillRect(24, 124, 72, 12);
  // 星
  g.fillStyle = "#fff6c8";
  g.beginPath();
  for (let k = 0; k < 10; k++) {
    const r = k % 2 === 0 ? 14 : 6;
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    g.lineTo(60 + Math.cos(a) * r, 42 + Math.sin(a) * r);
  }
  g.closePath();
  g.fill();
  return c;
}

// ---------------------------------------------------------------
// デモ（?battle&demo）：ボタンの代わりに残り秒数を出し、時間がたったら自動で進める
// ---------------------------------------------------------------
export const DEMO_BRACKET_WAIT = 3; // トーナメント表の演出が終わってから、試合を始めるまでの秒数
export const DEMO_RESULT_WAIT = 5; // 勝ち負けの表示を出してから、次の試合へ（トーナメント表へ）進むまでの秒数
export const DEMO_RESTART_WAIT = 10; // 優勝・敗退のトーナメント表を出してから、最初からやり直すまでの秒数
