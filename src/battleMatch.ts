// バトルモードの試合の準備（台を戻す・選手をそろえる）と、勝負の終わり（結果の画面）

import { playDefeat, playFanfare, playFirework, playTally, playVictory } from "./sound";
import { BattleScreen } from "./battleScreen";
import { type CharDef, liveCharOf } from "./battleChars";
import { BONUS_STARTS, DEMO, HUMANS, LIVE, MAX_TURNS, SIM, START_HAND, START_SP } from "./battleConfig";
import { aliveOf, bs, chosenTarget, membersOf, mods, newTourStat, otherTeam, slotsOf, spillQueue, stats, teamLabel, teamOf, tourStats, wonCoins } from "./battleState";
import { BONUS_HALF_H, WARMUP_STEPS, bonusItems, coins, removeCoinBody, pickBonusKind, placeStartCoins, screenBezels, screenMat, screenMesh, skillMedalQueue, skillMedalTeams, world } from "./battleBoard";
import { removeTempMedal, stepPhysics } from "./battlePhysics";
import { fallQueue, gainTrails, setSlippery } from "./battleTurn";
import { KO_CAM_TIME, KO_CAM_TIME_SUB, buildBottom, buildOrderBar, buildTop, dialogEl, hideBanner, hideHandoff, hideTurnResult, layoutBand, showBanner, updateCamera } from "./battleHud";
import { type Entry, advanceTournament, demoCountdown, entryName, matchEntrants, roundName, roundWinners, showBracket, tour } from "./battleTournament";
import { DEMO_RESULT_WAIT } from "./battleCeremony";
import { simRecord } from "./battleSim";
import { placeLiveFront } from "./battleLive";

// ---------------------------------------------------------------
// 勝負の終わり
// ---------------------------------------------------------------
const VICTORY_COINS = 45; // 勝ったときに、払い出し口から台へ降らせるコインの枚数（祝いの演出。手持ちには入らない）

interface MatchResult {
  dmg: number;
  maxCombo: number;
  put: number;
  won: number;
  side: number;
  skill: number;
}

/** 選手の番号の集まりについて、この試合の成績をまとめる */
function matchResultOf(ids: number[]): MatchResult {
  const sum = (arr: number[]) => ids.reduce((a, i) => a + arr[i], 0);
  return {
    dmg: sum(stats.dmg),
    maxCombo: Math.max(...ids.map((i) => stats.maxCombo[i])),
    put: sum(stats.put),
    won: sum(stats.won),
    side: sum(stats.side),
    skill: sum(stats.skill),
  };
}

/** 人どうしの試合の結果の画面に出す、両チームの成績の表（左のチーム｜項目｜右のチーム） */
function versusStatsHtml(a: MatchResult, b: MatchResult): string {
  const rows: [string, keyof MatchResult][] = [
    ["与えたダメージ", "dmg"],
    ["最大コンボ", "maxCombo"],
    ["投入", "put"],
    ["受け皿へ", "won"],
    ["サイド落ち", "side"],
    ["スキル", "skill"],
  ];
  return (
    `<div class="stats versus">` +
    `<div class="row head show"><span class="l">${teamLabel(0)}</span><span class="name"></span><span class="r">${teamLabel(1)}</span></div>` +
    rows.map(([name, k]) => `<div class="row"><b class="l" data-v="${a[k]}">0</b><span class="name">${name}</span><b class="r" data-v="${b[k]}">0</b></div>`).join("") +
    `</div>`
  );
}

/** 結果の画面に出す、人のチームの成績の表（数字は countUpStats で 0 から数えあげる） */
function resultStatsHtml(r: MatchResult): string {
  const rows: [string, number, string][] = [
    ["与えたダメージ", r.dmg, ""],
    ["最大コンボ", r.maxCombo, ""],
    ["投入", r.put, "枚"],
    ["受け皿へ", r.won, "枚"],
    ["サイド落ち", r.side, "枚"],
    ["スキル", r.skill, "回"],
  ];
  return (
    `<div class="stats">` +
    rows.map(([name, v, unit]) => `<div class="row"><span class="name">${name}</span><b data-v="${v}">0</b><span class="unit">${unit}</span></div>`).join("") +
    `</div>`
  );
}

/** 成績の行を 1 行ずつ出し、数字を 0 から数えあげる（数え終えるたびに「ピッ」と鳴らす） */
export function countUpStats(root: HTMLElement): void {
  const rows = [...root.querySelectorAll<HTMLElement>(".stats .row:not(.head)")];
  rows.forEach((row, k) => {
    window.setTimeout(() => {
      if (!row.isConnected) return;
      row.classList.add("show");
      // 人どうしの試合では、1 行に左右のチームの 2 つの数字がある（音は 1 行に 1 回だけ鳴らす）
      row.querySelectorAll<HTMLElement>("b").forEach((b, j) => {
        const v = Number(b.dataset.v);
        const t0 = performance.now();
        const dur = v > 0 ? 450 : 0;
        const tick = (now: number) => {
          if (!b.isConnected) return;
          const k2 = dur > 0 ? Math.min(1, (now - t0) / dur) : 1;
          b.textContent = String(Math.round(v * (1 - (1 - k2) ** 3)));
          if (k2 < 1) requestAnimationFrame(tick);
          else if (j === 0) playTally();
        };
        requestAnimationFrame(tick);
      });
    }, 500 + k * 280);
  });
}
/**
 * 勝負をつける（winner：0 が左のチーム、1 が右のチーム、2 が引き分け）
 * @param delay 結果を出すまでの秒数（KO のときは、スクリーンへ寄せたカメラが戻ってから出す）
 */
export function endGame(winner: 0 | 1 | 2, reason: string, delay = 2.2): void {
  if (bs.phase === "over") return;
  bs.phase = "over";
  bs.phaseTime = 0;
  if (SIM) {
    simRecord(winner, reason);
    return;
  }
  bs.screen.result = winner;
  bs.screen.message = "";
  bs.screen.owner = -1;
  hideBanner();
  hideTurnResult();
  // 試合の結果の見出し。人が 1 人のときは、これまでどおり「YOU WIN!」「YOU LOSE…」。
  // 人が 2 人以上のときは「1P の勝ち！」のように、勝ったチームの人の番号を出す（人のチームが CPU に負けたら「2P の負け…」）
  const hasPlayer = (team: 0 | 1) => slotsOf(team).some((i) => bs.matchPlayers[i] > 0);
  let label = "DRAW";
  let cls = "draw";
  if (winner !== 2) {
    const loser = otherTeam(winner);
    // デモ（人がいない）では、勝ったチームのキャラの名前を出す
    if (DEMO) [label, cls] = [`${membersOf(winner).map((i) => bs.fighters[i].char.name).join("＆")} の勝ち！`, "win named"];
    else if (HUMANS === 1) [label, cls] = hasPlayer(winner) ? ["YOU WIN!", "win"] : ["YOU LOSE…", "over"];
    else if (hasPlayer(winner)) [label, cls] = [`${teamLabel(winner)} の勝ち！`, "win"];
    else [label, cls] = [`${teamLabel(loser)} の負け…`, "over"];
  }
  // 勝ったチームに人がいれば、勝ったときの音とお祝いにする
  const happy = winner !== 2 && hasPlayer(winner);
  // 大会を通した人の組ごとの成績に、この試合の分を足す（優勝の表彰の画面に出す）
  const results = ([0, 1] as const).map((team) => matchResultOf(membersOf(team)));
  for (const team of [0, 1] as const) {
    const entry = matchEntrants[team];
    if (!hasPlayer(team) || entry < 0) continue;
    const r = results[team];
    const st = tourStats.get(entry) ?? newTourStat();
    st.dmg += r.dmg;
    st.maxCombo = Math.max(st.maxCombo, r.maxCombo);
    st.put += r.put;
    st.won += r.won;
    st.side += r.side;
    st.skill += r.skill;
    st.ko += membersOf(otherTeam(team)).filter((i) => bs.fighters[i].hp <= 0).length;
    tourStats.set(entry, st);
  }
  window.setTimeout(() => {
    if (happy) playVictory();
    else playDefeat();
  }, delay * 500);
  window.setTimeout(() => {
    // 勝った組が人の組で、決勝なら優勝の表彰へ。引き分けは同じ 2 組で再試合
    const final = tour.round >= 2 && winner !== 2 && hasPlayer(winner);
    let button = "";
    if (DEMO) button = `<div class="demoNote"></div>`; // デモはボタンを置かず、数秒後に自動で進める
    else if (winner === 2) button = `<button id="retry">再試合</button>`;
    else button = final ? `<button id="next">優勝の表彰へ</button>` : `<button id="next">次の試合へ</button>`;
    // 成績：両方のチームに人がいるときは左右に並べ、片方だけなら人のチームの分を出す
    const stats = hasPlayer(0) && hasPlayer(1) ? versusStatsHtml(results[0], results[1]) : resultStatsHtml(results[hasPlayer(1) ? 1 : 0]);
    dialogEl.innerHTML =
      `<div class="label ${cls}">${label}</div>` +
      `<div class="text">${reason}</div>` +
      stats +
      `<div class="buttons">${button}</div>`;
    // バトルの結果は、画面の下寄せにして背景を薄くし、上のスクリーンの勝ちポーズと台のコインシャワーが見えるようにする
    dialogEl.classList.add("on", "battleResult");
    countUpStats(dialogEl);
    bs.screen.celebrate = true; // 結果が出てから、勝ったキャラが喜ぶ（スクリーンの真ん中に出て、花火が上がる）
    // 勝ったときは、払い出し口から台へコインを降らせて祝う（試合はもう終わっているので、手持ちには入らない）
    if (happy) bs.payoutLeft += VICTORY_COINS;
    const mine = membersOf(0).map((i) => bs.fighters[i].char);
    const opp = membersOf(1).map((i) => bs.fighters[i].char);
    const goNext = () => {
      dialogEl.classList.remove("on", "battleResult");
      // この試合の勝者を表に書き、次の人の試合へ進める（その前の CPU 同士の試合は、くじで決める）
      roundWinners(tour.round)[tour.match] = matchEntrants[winner as 0 | 1];
      advanceTournament();
      showBracket();
    };
    const retry = () => {
      dialogEl.classList.remove("on", "battleResult");
      startMatch(opp, mine);
    };
    dialogEl.querySelector("#next")?.addEventListener("click", goNext);
    dialogEl.querySelector("#retry")?.addEventListener("click", retry);
    if (DEMO) {
      const note = dialogEl.querySelector(".demoNote");
      const text = winner === 2 ? "再試合" : "次の試合へ進みます";
      demoCountdown(note, DEMO_RESULT_WAIT, (s) => `${s} 秒後に${text}`, winner === 2 ? retry : goNext);
    }
  }, delay * 1000);
}

// ---------------------------------------------------------------
// 試合の準備
// ---------------------------------------------------------------
/** 台を最初の状態に戻す（2 試合目からの前に呼ぶ） */
function resetTable(): void {
  for (const c of coins) removeCoinBody(c);
  coins.length = 0;
  // スキルで落としたメダルは片付ける（残りの予約も消す）
  for (const b of bonusItems.filter((o) => o.temp)) removeTempMedal(b);
  skillMedalQueue.length = 0;
  skillMedalTeams.length = 0;
  bonusItems.forEach((b, i) => {
    if (b.body) world.removeRigidBody(b.body);
    b.body = null;
    b.respawn = -1;
    b.setKind(pickBonusKind());
    b.spawn({ x: BONUS_STARTS[i].x, y: BONUS_HALF_H + 0.02, z: BONUS_STARTS[i].z });
  });
  for (const l of bs.launchers) l.pending = 0;
  bs.payoutLeft = 0;
  wonCoins.clear();
  spillQueue.length = 0;
  bs.rushDrop = 0;
  bs.rushDropTeam = [0, 0];
  bs.payoutTeam = [0, 0];
  bs.rushLeft = 0;
  if (bs.slipLeft > 0) setSlippery(false);
  bs.slipLeft = 0;
  placeStartCoins();
  bs.warmingUp = true;
  for (let i = 0; i < WARMUP_STEPS; i++) stepPhysics();
  bs.warmingUp = false;
}

let matchCount = 0;

/**
 * 試合を始める（だれが人かは、先に setMatchPlayers で決めておく）
 * @param cpu 右のチームの組
 * @param me 左のチームの組
 */
export function startMatch(cpu: Entry, me: Entry): void {
  if (matchCount > 0) resetTable();
  matchCount++;
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k].fill(0);
  // 選手の番号は、0：1P、1：敵の 1 人目、2：バディ、3：敵の 2 人目（偶数が味方、奇数が敵）
  const chars: CharDef[] = [];
  for (let k = 0; k < me.length; k++) chars.push(me[k], cpu[k]);
  // 同時モードでは、能力の差を縮めたキャラで戦う（liveCharOf を参照）
  if (LIVE) chars.forEach((c, i) => (chars[i] = liveCharOf(c)));
  bs.fighters = chars.map((c, idx) => ({
    idx,
    team: teamOf(idx),
    char: c,
    down: false,
    hp: c.maxHp,
    hand: START_HAND,
    sp: START_SP,
    returnAcc: 0,
    guard: 0,
    sideLost: 0,
    atb: 0,
    boost: 0,
    gold: 0,
    // 同時モード：投入枠は満タンから始める
    regen: 0,
    hasteLeft: 0,
    slowLeft: 0,
    skillCd: 0,
    combo: 0,
    comboTimer: 0,
    dmgDealt: 0,
  }));
  if (LIVE) for (const f of bs.fighters) f.hand = f.char.maxDrops;
  bs.liveTime = 0;
  bs.liveGold = 0;
  bs.clock = 0;
  bs.half = 0;
  bs.owner = -1;
  chosenTarget.fill(-1);
  bs.lastHuman = -1;
  bs.handoffFrom = -1;
  hideHandoff();
  bs.turnTarget = -1;
  mods.length = 0;
  hideTurnResult();
  bs.turnDamage = 0;
  bs.pendingHits = 0;
  gainTrails.clear(); // 前の試合の光が残っていると、着いたときに pendingHits がずれる
  fallQueue.length = 0;
  fallQueue.length = 0;
  // KO で寄ったカメラは、すぐにふだんの位置へ戻す
  bs.koHold = 0;
  bs.koBlend = 0;
  updateCamera(0);
  bs.screen?.texture.dispose();
  bs.screen = new BattleScreen(bs.fighters.map((f) => f.char));
  bs.screen.maxTurn = MAX_TURNS;
  // 同時モードでは、両チームのコンボが同時に続くので、コンボの数をチームごとに、それぞれのキャラの頭の上に出す
  bs.screen.comboSplit = LIVE;
  // 同時モード：前に出る選手を、試合開始の演出の前から立たせておく
  if (LIVE) placeLiveFront();
  // とどめの攻撃が動き出す瞬間に、カメラをスクリーンへ寄せ始める（アッパーの出だしから寄った状態で見せる）
  bs.screen.onFirework = () => playFirework();
  bs.screen.onFinisher = (target) => {
    bs.koHold = Math.max(bs.koHold, aliveOf(bs.fighters[target].team).length > 1 ? KO_CAM_TIME_SUB : KO_CAM_TIME);
  };
  screenMat.map = bs.screen.texture;
  screenMat.color.set(0xffffff);
  screenMat.needsUpdate = true;
  bs.screenDark = false;
  screenMesh.material = screenMat;
  for (const m of screenBezels) m.visible = true;
  // 帯を出すかどうかは、次のフレームの updateBand で決め直す
  buildTop();
  buildBottom();
  bs.prevOwner = -1;
  buildOrderBar();
  document.body.classList.remove("titleMode");
  layoutBand();
  bs.phase = "intro";
  bs.phaseTime = 0;
  // 試合の始まりは、スクリーンでは「VS」だけを見せる（文字を減らす）
  bs.screen.message = "";
  showBanner(roundName(), `${entryName(me)} VS ${entryName(cpu)}`, 0);
  playFanfare();
  bs.lastFrame = performance.now();
}
