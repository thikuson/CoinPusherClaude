// バトルモードの設定：URL で決まる遊び方（人と CPU の割り当て・デモ・デバッグ・自動対戦）、台の寸法、ルールの数字

export const urlParams = new URLSearchParams(location.search);
/**
 * 人と CPU の割り当て（?battle&vs=1C-2C のように「左チーム-右チーム」で書く。数字は人（1P〜4P）、C は CPU）。
 * 並びは、左右それぞれのチームの 1 人目・2 人目。1 台の端末を交代で使い、最大 4 人で遊べる
 */
const LINEUPS = ["1-C", "1-2", "1C-CC", "12-CC", "1C-2C", "12-3C", "1C-23", "12-34"];
const vsParam = urlParams.get("vs");
/**
 * 同時モード（?battle&vs=1-C&rule=live）。両チームが同時にコインを投入して戦う（ふつうは交互＝順番制）。
 * シングルスは 1P 対 CPU だけ（1P 対 2P は、スマホ 1 台で 2 人が同時に操作するのが難しいので外した）。
 * ダブルスは「1P・バディ 対 CPU」と「1P・2P 対 CPU」。前に出た 1 人ずつが戦い、後ろの 1 人と交代できる。
 * ほかの割り当てが付いていたら、交互モードで遊ぶ
 */
const LIVE_LINEUPS = ["1-C", "1C-CC", "12-CC"];
/** 同時モードで選べる組み合わせか（タイトル画面のボタンを暗くするのにも使う） */
export function liveLineupOk(vs: string): boolean {
  return LIVE_LINEUPS.includes(vs);
}
/** いまの割り当て（vs がなければ、これまでの URL（?battle、?battle&mode=doubles）と同じ「1P 対 CPU」「1P・バディ対 CPU・CPU」） */
export const LINEUP = vsParam && LINEUPS.includes(vsParam) ? vsParam : urlParams.get("mode") === "doubles" ? "1C-CC" : "1-C";
/** ダブルス（2 対 2）で遊ぶか。false ならシングルス（1 対 1） */
export const DOUBLES = LINEUP.length > 3;
/**
 * 調整用の自動対戦（?battle&sim=回数）。CPU 同士の総当たりを、1 組につき「回数 × 左右入れ替えの 2 試合」行い、勝率などを集計する。
 * 演出（描画・光・音）を省き、物理と進行だけを早回しで進める。&shard=k/m を付けると、m 個に分けた k 番目（0 から）だけを行う
 * （ブラウザのタブを複数開いて、手分けして回すため）
 */
export const SIM_ROUNDS = DOUBLES ? 0 : Math.max(0, Math.floor(Number(urlParams.get("sim") ?? 0) || 0));
export const SIM = SIM_ROUNDS > 0;
/**
 * 自動対戦での CPU の強さ（?battle&sim=回数&cpu=2-0 のように「左-右」で書く。0〜2。なければ両方 0）。
 * 強さの違う CPU を戦わせて、強さの差を勝率で確かめるのに使う
 */
export const SIM_CPU_LEVELS: [number, number] = (() => {
  const m = /^([0-2])-([0-2])$/.exec(urlParams.get("cpu") ?? "");
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
})();
/**
 * デモ（?battle&vs=1-C&demo。ダブルスは vs=1C-CC、同時モードは &rule=live を足す）。
 * 戦っている様子を見るためのもので、人は出ない。8 組とも CPU で、トーナメントの全試合を実際に戦って見せる。
 * 操作は受け付けない（一時停止の画面の、音の設定などは使える）
 */
export const DEMO = !SIM && urlParams.has("demo");
/**
 * 選手の番号ごとの、操作する人の番号（1〜4 が 1P〜4P、0 が CPU）。選手の番号の決まりは teamOf を参照。
 * 自動対戦では、ここに人の番号があっても CPU が動かす（isHuman を参照）。デモでは、全員を CPU にする
 */
export const PLAYERS: number[] = (() => {
  const [l, r] = LINEUP.split("-");
  const no = (ch: string) => (ch === "C" || DEMO ? 0 : Number(ch));
  const list: number[] = [];
  for (let k = 0; k < l.length; k++) list.push(no(l[k]), no(r[k]));
  return list;
})();
/** 遊ぶ人の数（デモでは 0） */
export const HUMANS = Math.max(...PLAYERS);
/** デバッグ（?battle&debug）。試合中に数字キーで HP・SP をすぐに変えられる（フリーモードの ?debug と同じ条件で有効にする） */
export const DEBUG = !SIM && !DEMO && urlParams.has("debug");
/** 人の番も CPU が動かすか（自動対戦とデモ） */
export const AUTO_1P = SIM || DEMO;
/** 同時モードで遊ぶか（自動対戦も ?battle&sim=回数&rule=live で、同時モードの総当たりができる） */
export const LIVE = urlParams.get("rule") === "live" && (SIM || liveLineupOk(LINEUP));

// ---------------------------------------------------------------
// 台の寸法（フリーモードの台の 2/3 ほど。コインの大きさは同じ）
// ---------------------------------------------------------------
export const TABLE_HALF_W = 4.1; // 台の横幅の半分
export const FRONT_Z = 3.4; // 台の手前の端（ここから落ちると受け皿へ）
export const PUSHER_TOP = 0.8; // プッシャー上面の高さ
const PUSHER_BOTTOM = -0.3; // プッシャーの下面（台に食い込ませて、すき間を作らない）
export const PUSHER_CENTER_Y = (PUSHER_TOP + PUSHER_BOTTOM) / 2;
export const PUSHER_HALF_H = (PUSHER_TOP - PUSHER_BOTTOM) / 2;
export const PUSHER_HALF_D = 2.8; // プッシャーの奥行きの半分
export const PUSHER_FRONT_MIN = -1.9; // プッシャー前面の位置（いちばん奥）
export const PUSHER_FRONT_MAX = 0.2; // プッシャー前面の位置（いちばん手前）。手前まで押し出して、縁までのすき間を短くする
export const PUSHER_PERIOD = 3.0; // プッシャーが 1 往復する秒数
export const WALL_Z = -4.0; // 奥の壁の前面
export const WALL_TOP = 5.4; // 奥の壁の上端
export const COIN_R = 0.42;
export const COIN_H = 0.08;
export const MAX_COINS = 500;
export const STEP = 1 / 60;
export const MAX_STEPS_PER_FRAME = 3;

// サイド落ち（下の段の左右の手前寄りにある落とし口。ここから落ちたコインはだれの得にもならない）
export const SIDE_GAP_W = 0.9;
export const SIDE_GAP_Z0 = 1.0;
export const SIDE_GAP_Z1 = 2.6;
// ボーナス物（メダル）を最初に置く位置（最初のコインはここをよけて置く）
export const BONUS_STARTS = [
  { x: -1.6, z: 1.9 },
  { x: 1.6, z: 1.9 },
  { x: 0, z: 1.2 },
];

// スクリーン（スロットの代わりにキャラクターを映す）
export const SCREEN_W = 5.6;
export const SCREEN_H = 2.8;
export const SCREEN_Y = 3.15;
export const HOOD_BOTTOM = 4.85; // 払い出し口（ひさし）の下面の高さ
export const HOOD_DEPTH = 0.5;
export const PAYOUT_HALF_W = SCREEN_W / 2 - 0.4;

// ---------------------------------------------------------------
// バトルのルール（数字は遊びながら調整する）
// ---------------------------------------------------------------
export const START_HAND = 40; // 最初の手持ち
export const MAX_TURNS = 15; // このターン数を終えたら、HP で勝ち負けを決める（ターンの数え方は clock を参照）
export const TURN_TIME = 30; // 1 ターンの持ち時間（秒）
// 投入を終えてから相手のターンになるまでの待ち方：投入したコインがすべて止まり、
// 受け皿へ何も落ちない時間がこの秒数（プッシャーの 1.5 往復分）続いたら、落ちきったとみなす
// （自分が投入したコインが、相手のターンに落ちて相手の攻撃になってしまわないようにする）
export const QUIET_TIME = PUSHER_PERIOD * 1.5;
export const SETTLE_MAX = 15; // 待つ時間の上限（コインが揺れ続けて止まらないときのため）
export const QUIET_TIME_EMPTY = PUSHER_PERIOD * 4; // 手持ちが 0 枚のときに、何も落ちないまま待つ時間（プッシャー 4 往復分）
export const SETTLE_MAX_EMPTY = 30; // 手持ちが 0 枚のときの、待つ時間の上限
export const SETTLE_SPEED = 0.35; // これより遅ければ、コインが止まったとみなす速さ
export const BASE_DAMAGE = 3; // コイン 1 枚が受け皿に落ちたときのダメージのもと
// 受け皿に落ちたコインのうち、手持ちに戻る割合（残りは攻撃に使われる）。
// 0.3 では勝負の 6 割が手持ち切れで決まり、番が多く回る（＝多く投入する）素早いキャラほど不利だったため、0.45 に上げた
export const RETURN_RATE = 0.45;
export const GUARD_PER_SLOT = 0.1; // 投入しなかった枠 1 つあたりの、相手の次のターンに受けるダメージの減り方
// ガードを数える基準の枚数（全キャラ共通）。キャラの上限を基準にすると、上限の多いキャラが
// 同じ枚数を入れてもガードが多く付き、上限が多いことに欠点がなくなるため、共通の 6 枚にする
export const GUARD_BASE_DROPS = 6;
export const COMBO_WINDOW = 1.5; // 前のコインが落ちてから、この秒数の間に次が落ちればコンボが続く
export const COMBO_BONUS_EVERY = 5; // このコンボごとに、スクリーンからコインのごほうびが降ってくる
export const COMBO_BONUS_COINS = 2; // コンボのごほうびのコインの枚数
// 1 ターンに相手へ与えたダメージがこの値に達するごとに、殴られたキャラからコインが 1 枚はじけ飛び、台へ降る
// （以前はコンボ 5 以上の攻撃 1 回ごとに 1 枚だったが、攻撃力の低いキャラでも手数だけで毎ターン 4 枚奪えたので、ダメージの大きさで決める）
export const SPILL_DAMAGE = 30;
export const SPILL_MAX_PER_TURN = 4; // 1 ターンに飛び散るコインの上限（降ったコインでさらに落ちて、止まらなくなるのを防ぐ）
export const RUSH_COMBO = 10; // このコンボに達すると「コインラッシュ」が起きる（1 ターンに 1 回まで）
export const RUSH_COINS = 10; // コインラッシュでスクリーンから降るコインの枚数
export const RUSH_TIME = 6; // コインラッシュ・ラッシュメダルで、プッシャーが速くなる秒数
export const RUSH_SPEED = 1.6; // そのときのプッシャーの速さ（ふだんの何倍か）
// ゴールドラッシュターン。このターンになったら、どのキャラも次に自分の番を始めるときに 1 回だけコインが降ってくる
// （素早いキャラが同じターンに 2 回もらったり、遅いキャラがそのターンに番がなくてもらい損ねたりしないように、1 キャラ 1 回ずつ）
export const GOLD_TURNS = [5, 10]; // 最大 15 ターンに合わせて、試合の 1/3 と 2/3 のところ
export const GOLD_TURN_COINS = 8; // ゴールドラッシュターンに降ってくる枚数
export const BIG_HIT_FROM = 8; // 1 ターンにこの枚数が落ちたら「○ HIT!」の演出をする
export const BIG_HIT_EVERY = 4; // そのあとは、この枚数ごとに演出する
export const SP_PER_COIN = 0.5; // 受け皿にコインが 1 枚落ちるごとにたまる SP
export const SP_MAX = 20; // SP の上限
export const START_SP = 2; // 最初の SP

// ---------------------------------------------------------------
// 同時モードのルール（番がないので、交互モードの「1 ターン」の決まりの代わりに使う）
// ---------------------------------------------------------------
// 試合の制限時間（秒）。過ぎたら HP で判定する。
// ダブルスは 2 人分の HP があり、交代で攻撃をかわせるので、3 分では時間切れの決着が多かった。そのため 5 分にする
export const LIVE_TIME = DOUBLES ? 300 : 180;
export const LIVE_GOLD_AT = [60, 120]; // ゴールドラッシュが起きる、試合開始からの秒数
// 投入できるコイン（投入枠）が 1 枚回復するまでの秒数（素早さ 1.0 のとき。素早さで割る）。
// 枠の上限は、キャラの 1 ターンの上限（maxDrops）と同じ
// 1.6 秒だと素早さの高いキャラが連打するだけの遊びになり、両方の受け皿に雪崩のように落ちて殴り合いになったので、遅くした
export const LIVE_REGEN = 2.4;
export const LIVE_SPEED_TIME = 8; // 素早さのスキル・メダルで、回復が速く（遅く）なる秒数
export const LIVE_HASTE = 2; // 速くなるときの、回復の速さの倍率
export const LIVE_SLOW = 0.5; // 遅くなるときの、回復の速さの倍率
export const LIVE_GUARD_MAX = 0.5; // 投入枠が満タンのときのガード（受けるダメージの減る割合）。残りの枠の割合に比例する
// 同時モードのダブルス：前に出た 1 人ずつが戦い、後ろの 1 人と交代できる
export const LIVE_SWAP_TIME = 1.5; // 交代で入れ替わっている秒数（この間は、相手の攻撃がすべて MISS になる）
export const LIVE_SWAP_COOLDOWN = 30; // 交代したあと、次に交代できるまでの秒数
export const LIVE_SKILL_COOLDOWN = 10; // スキルを使ったあと、次に使えるまでの秒数
// 同時モードのダメージの倍率（交互モードの「投入した枚数による倍率」の代わり。数字は遊びながら調整する）
export const LIVE_DAMAGE_MUL = 2.5;
// 自分の色のコインが、受け皿の相手側の半分に落ちたときのダメージの割合（自分の側で押し出すほど得になるように）
export const LIVE_AWAY_RATE = 0.5;
// 同時モードの、試合中に降ってくるごほうびのコイン（交互より少なくする）。
// 多いと、入れた枚数に関係なく両方の受け皿へ落ち続け、素早さや投入枠の多さが勝ち負けに効かなかったため
export const LIVE_SPILL_DAMAGE = 90; // 与えたダメージがこの値に届くごとに、殴った側の台にコインが 1 枚降る（交互は 30）
export const LIVE_COMBO_BONUS_COINS = 1; // 5 コンボごとのごほうびの枚数（交互は 2）
export const LIVE_RUSH_COINS = 5; // 10 コンボのコインラッシュで降る枚数（交互は 10）
export const LIVE_HASTE_SELF_TIME = 4; // ネコのスキルで、投入枠の回復が速くなる秒数（すぐ満タンにする効果はなくした。8 秒では 1 試合の 4 割近くが速いままで、勝率が 8 割を超えたので縮めた）
export const LIVE_PANDA_ADD = 4; // パンダのスキルで増える投入枠（10 枚まで）
export const LIVE_TANUKI_COINS = 4; // タヌキのスキルで、自分の側の上の段に降るコイン
export const LIVE_SLIP_TIME = 10; // ペンギンのスキルで、自分の色のコインが滑りやすい秒数（交互は 6。8 秒では勝率が 2〜3 割にとどまったので延ばした。サイドのふたを付けた 12 秒では勝率が 6 割台まで上がったので、10 秒に戻した）
// 素早さアップ・ダウンのメダルが受け皿に落ちたときに、回復が速く（遅く）なる秒数。
// 同時モードでこのメダルが出るのはウサギのスキルだけ。8 秒ではウサギの勝率が 2〜3 割にとどまったので延ばした
export const LIVE_MEDAL_SPEED_TIME = 12;
// 速攻型と晩成型：攻撃力と防御力の差が、試合の時間とともに効いてくる（HP の差は最初から効く）。
// 前半は 1 枚あたりのダメージがどのキャラもほぼ同じで、落とした枚数（素早さ）の勝負になる。
// ゴールドラッシュ（LIVE_GOLD_AT）のたびに、次の段階の効き方に上がる
// （攻撃力の高いキャラが最初から押し切ってしまい、素早さがほとんど効かなかったため）
export const LIVE_POWER_STEPS: number[] = (() => {
  const v = SIM ? urlParams.get("power") : null;
  const arr = v ? v.split(",").map(Number) : [];
  return arr.length === LIVE_GOLD_AT.length + 1 && arr.every((x) => x >= 0) ? arr : [0, 0.5, 1];
})();
// 同時モードで、最初に下の段（プッシャーの前）に置くコイン。少なめにして、台が育つまでは入れた枚数が効くようにする
export const LIVE_START_LOWER = (() => {
  const v = SIM ? Number(urlParams.get("lower")) : 0;
  return v > 0 ? v : 60;
})();

/**
 * 投入した枚数によるダメージの倍率（1 枚で 1.1 倍、6 枚で 2.0 倍）。
 * 7 枚目からは（上限の多いキャラやスキルのとき）、1 枚ごとに 0.1 倍ずつ増える
 */
export function dropMultiplier(n: number): number {
  const table = [1.0, 1.1, 1.2, 1.35, 1.5, 1.7, 2.0];
  if (n <= 6) return table[Math.max(0, n)];
  return 2.0 + (n - 6) * 0.1;
}

/**
 * コンボ（続けて受け皿へ落ちた枚数）によるダメージの倍率。2 枚目から 1 枚ごとに 0.05 倍ずつ増え、1.5 倍で止まる
 * （台が崩れて一度に大量に落ちたときに、1 ターンで勝負がつかないよう上限を設ける）
 */
export function comboMultiplier(combo: number): number {
  return Math.min(1.5, 1 + 0.05 * Math.max(0, combo - 1));
}
