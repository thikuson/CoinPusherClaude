// バトルモードのキャラクター選択の画面

import { playReelStop, unlockAudio } from "./sound";
import { CHARS, CHAR_IDS, type CharId, liveCharOf, makePortrait, skillDesc } from "./battleChars";
import { DEMO, DOUBLES, HUMANS, LINEUP, LIVE, PLAYERS } from "./battleConfig";
import { bs, lineupLabel, slotsOf } from "./battleState";
import { createTournament, showBracket } from "./battleTournament";

// ---------------------------------------------------------------
// キャラクター選択
// ---------------------------------------------------------------
/** バトルモードの URL（picks は選んだキャラ（PICK_ORDER の順）。空ならキャラ選択から） */
export function battleUrl(picks: CharId[]): string {
  let url = `${location.pathname}?battle&vs=${LINEUP}`;
  if (LIVE) url += "&rule=live";
  if (DEMO) url += "&demo";
  if (picks.length > 0) url += `&chars=${picks.join(",")}`;
  return url;
}

/**
 * キャラを選ぶ順（選手の番号）。人の番号の順（1P → 2P → …）に選ぶ。
 * 人が 1 人のダブルスでは、そのあとにバディ（CPU が動かす味方）を選ぶ。ほかの CPU のキャラはくじで決める
 */
export const PICK_ORDER: number[] = (() => {
  const order = PLAYERS.map((_, i) => i)
    .filter((i) => PLAYERS[i] > 0)
    .sort((a, b) => PLAYERS[a] - PLAYERS[b]);
  if (DOUBLES && HUMANS === 1) order.push(2);
  return order;
})();

/** キャラ選択の上に出す、割り当ての列（左のチーム VS 右のチーム。選び終えたキャラと、いま選んでいる人を示す） */
function lineupBarHtml(picks: CharId[]): string {
  const step = picks.length;
  const chip = (i: number) => {
    const k = PICK_ORDER.indexOf(i);
    const picked = k >= 0 && k < step ? CHARS[picks[k]].name : "";
    // CPU のキャラ：人と組む CPU はくじ（おまかせ）。人のいないチームは、大会の相手（CPU の組）
    const withHuman = slotsOf((i % 2) as 0 | 1).some((j) => PLAYERS[j] > 0);
    const rest = k >= 0 ? "？" : withHuman ? "おまかせ" : "大会の相手";
    const now = k === step ? " now" : "";
    const cpu = PLAYERS[i] > 0 ? "" : " cpu";
    return `<span class="slot t${i % 2}${now}${cpu}"><b>${lineupLabel(i)}</b>${picked || rest}</span>`;
  };
  const side = (team: 0 | 1) => `<span class="team">${slotsOf(team).map(chip).join("")}</span>`;
  return `<div class="lineupBar">${side(0)}<span class="vs">VS</span>${side(1)}</div>`;
}

/**
 * キャラクター選択。選ぶ人ごとに 1 回ずつ出す（PICK_ORDER の順）
 * @param picks 選び終えたキャラ（PICK_ORDER の順）
 */
export function showCharSelect(picks: CharId[] = []): void {
  bs.phase = "select";
  document.body.classList.add("titleMode");
  const step = picks.length;
  const me = PICK_ORDER[step];
  const team = me % 2;
  // 同じチームの人がもう選んだキャラは選べない（相手のチームと同じキャラは選べる。後から選んだ方を色違いにする）
  const taken = PICK_ORDER.slice(0, step)
    .map((f, k) => (f % 2 === team ? picks[k] : null))
    .filter((id): id is CharId => !!id);
  const el = document.createElement("div");
  el.id = "charSelect";
  const ids = CHAR_IDS.filter((id) => !taken.includes(id));
  const cards = ids.map((id) => {
    // 同時モードでは、差を縮めた能力を見せる（liveCharOf を参照）
    const c = LIVE ? liveCharOf(CHARS[id]) : CHARS[id];
    // 能力は文字の代わりに記号で示す（マウスを乗せると名前が出る）
    const stat = (label: string, v: number, max: number) =>
      `<div class="stat"><span class="icon">${label}</span><span class="bar"><span style="width:${Math.min(100, (v / max) * 100)}%"></span></span></div>`;
    return (
      `<button class="card" data-id="${id}">` +
      `<div class="pic"></div>` +
      `<div class="cname">${c.name}</div>` +
      // 1 ターンに投入できる枚数は、ほかの能力と同じ並びに、コインの印と数字で示す
      `<div class="stat dropsRow" title="1 ターンに投入できる枚数"><span><i class="pip"></i></span><b>${c.maxDrops}</b></div>` +
      `<div title="HP">${stat("♥", c.maxHp, 1050)}</div>` +
      `<div title="攻撃">${stat("⚔", c.atk, 1.4)}</div>` +
      `<div title="防御">${stat("🛡", c.def, 1.25)}</div>` +
      `<div title="回避">${stat("💨", c.eva, 0.18)}</div>` +
      `<div title="素早さ">${stat("⚡", c.spd, 1.35)}</div>` +
      `<div class="skillBox"><div class="sname">${c.skill.name}<span>SP ${c.skill.cost}</span></div><div class="sdesc">${skillDesc(c.skill, LIVE)}</div></div>` +
      `</button>`
    );
  }).join("");
  // 見出し：人が 1 人のシングルスは「キャラクター選択」。人が 1 人のダブルスは 2 段階（自分 → バディ）。
  // 人が 2 人以上のときは「2P のキャラを選択」のように、選ぶ人の番号をチームの色で出し、割り当ての列を添える
  let title = "キャラクター選択";
  let sub = "";
  if (HUMANS === 1 && DOUBLES) {
    const mine = picks[0];
    title = mine ? "バディを選択" : "あなたのキャラを選択";
    sub = mine
      ? `<div class="step"><span class="mine">あなた：${CHARS[mine].name}</span> ＋ いっしょに戦うバディ（CPU が動かします）を選んでください</div>`
      : `<div class="step">ダブルス（2 対 2）：まず、あなたが動かすキャラを選んでください</div>`;
  } else if (HUMANS > 1) {
    title = `<span class="who t${team}">${lineupLabel(me)}</span> のキャラを選択`;
    sub = lineupBarHtml(picks);
  }
  el.innerHTML =
    `<h1>${title}</h1>` +
    sub +
    // 記号の凡例（初めて遊ぶときに迷わないように）
    `<div class="legend"><span><i class="pip"></i>1 ターンに投入できる枚数</span><span>♥ HP</span><span>⚔ 攻撃</span><span>🛡 防御</span><span>💨 回避</span><span>⚡ 素早さ</span></div>` +
    `<div class="cards">${cards}</div>` +
    `<div class="buttons">${step > 0 ? `<button id="backChar">ひとつ前に戻る</button>` : ""}<button id="backMenu">メニューへ戻る</button></div>`;
  document.body.appendChild(el);
  el.querySelectorAll<HTMLButtonElement>(".card").forEach((card) => {
    card.querySelector(".pic")!.appendChild(makePortrait(card.dataset.id as CharId, 4));
    card.addEventListener("click", () => {
      unlockAudio();
      el.remove();
      const next = [...picks, card.dataset.id as CharId];
      if (next.length < PICK_ORDER.length) {
        // 続けて、次の人（またはバディ）が選ぶ
        playReelStop();
        showCharSelect(next);
        return;
      }
      startFromPicks(next);
    });
  });
  el.querySelector("#backChar")?.addEventListener("click", () => {
    el.remove();
    showCharSelect(picks.slice(0, -1));
  });
  el.querySelector("#backMenu")!.addEventListener("click", () => (location.href = location.pathname));
}

/** 全員がキャラを選び終えたら、トーナメントを作って表を出す */
function startFromPicks(picks: CharId[]): void {
  createTournament(picks);
  showBracket();
}
