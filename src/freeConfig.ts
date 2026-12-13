// フリーモードの設定：動作モード（?debug・?demo）、台の寸法、ボーナス物などの数字

// 動作モード（URL の末尾で切り替える）
//   ?debug：数字キーで効果をすぐに起こす（1：777、2：ゴールドラッシュ、3：ビッグウェーブ、4：ゴッド・ストーム）
//   ?demo ：投入機の向きとコインの投入を自動で行う（操作は受け付けない）
const urlParams = new URLSearchParams(location.search);
export const DEBUG_MODE = urlParams.has("debug");
export const DEMO_MODE = urlParams.has("demo");

// ---------------------------------------------------------------
// 台の寸法など（単位はゲーム内の長さ。コインの直径がおよそ 1）
// ---------------------------------------------------------------
// 台の横幅の半分。以前の 7 から、左右それぞれコイン 1 枚分（直径 0.84）狭めてある
// （台が広いと押し出すのに多くのコインが要り、はじめから遊ぶとコンティニューが必要になりやすかったため）
export const TABLE_HALF_W = 7 - 0.84;
export const FRONT_Z = 5.2; // 台の手前の端（ここから落ちると受け皿へ）。下の段にコインを多く蓄えられるよう、縦に長めにしてある
export const PUSHER_TOP = 0.8; // プッシャー上面の高さ
// プッシャーの下面の高さ。台の上面（y = 0）より下まで伸ばして、プッシャーと台の間にすき間を作らない
// （プログラムで動かす物体は台とはぶつからないので、台に食い込ませておける）。
// こうすると、プッシャーの前に押し付けられたコインが、プッシャーの下へ入り込まない
const PUSHER_BOTTOM = -0.3;
export const PUSHER_CENTER_Y = (PUSHER_TOP + PUSHER_BOTTOM) / 2;
export const PUSHER_HALF_H = (PUSHER_TOP - PUSHER_BOTTOM) / 2;
export const PUSHER_HALF_D = 4; // プッシャーの奥行きの半分
export const PUSHER_FRONT_MIN = -2.4; // プッシャー前面の位置（いちばん奥）
export const PUSHER_FRONT_MAX = -0.4; // プッシャー前面の位置（いちばん手前）
// クリア後のエンドレスで、台がいちばん厳しくなったときのプッシャー前面のいちばん手前の位置
// （押し出す距離が 2.0 から 1.4 に縮み、押し出せるコインが減る）
export const PUSHER_FRONT_MAX_HARD = -1.0;
export const PUSHER_PERIOD_START = 3.2; // プッシャーが 1 往復する秒数（ステージ 1）
export const PUSHER_PERIOD_END = 2.6; // プッシャーが 1 往復する秒数（最終ステージ。少しずつ速くなる）
export const WALL_Z = -6; // 奥の壁の前面（プッシャー上のコインをせき止める）
export const WALL_TOP = 6.6; // 奥の壁の上端（スクリーンを付けるので高くし、コインが裏へ飛び越えないようにする）
export const WALL_RESTITUTION = 0.55; // 奥の壁の跳ね返りの強さ（壁に当たった感を出す）
export const COIN_R = 0.42; // コインの半径
export const COIN_H = 0.08; // コインの厚さ
export const MAX_COINS = 1000; // 同時に存在できるコインの上限
// 物理演算の 1 ステップの時間。コインが 1000 枚あっても軽く動くよう、描画 1 回につき 1 ステップにする
// （以前は 1/120 で 2 ステップずつ計算していたが、枚数が多いと処理が追いつかなかった）
export const STEP = 1 / 60;
export const MAX_STEPS_PER_FRAME = 3; // 1 回の描画で追いつきのために計算するステップの上限
export const START_CREDIT = DEMO_MODE ? 300 : 100; // 最初の手持ち枚数（デモモードは長く見られるよう多めにする。下の段を長くした分、台が埋まるまでに多くのコインが要るので 300 枚にする）

// チェッカー（台の手前の落ち口の中央。ここを通って受け皿に落ちたコインでポイントがたまる）
export const CHECKER_HALF_W_START = 0.9; // チェッカーの横幅の半分（ステージ 1）
export const CHECKER_HALF_W_END = 1.4; // チェッカーの横幅の半分（最終ステージ。少しずつ広がる）
export const CHECKER_POINTS = 5; // スロットを 1 回回すのに必要なポイント

// サイド落ち（下の段の左右の端にある落とし口。ここから落ちたコインは獲得にならない）
// 落とし口は長方形で、斜めになった左右の壁に沿うように傾けて置く
export const SIDE_GAP_W = 1.0; // 落とし口の幅（壁から内側へ。コインの直径の 1.2 倍ほど。台の横幅を狭めた分、サイド落ちが増えすぎないよう狭くする）
export const SIDE_GAP_Z0 = 1.4; // 落とし口の奥の端のおおよその位置（壁の上での z。短くした分、真ん中の位置が変わらないよう少し手前にずらす）
export const SIDE_GAP_LEN = 2.4; // 落とし口の長さ（壁に沿った向き。台の横幅を狭めた分、サイド落ちが増えすぎないよう短くする）

// ボーナス物（下の段に置いてある宝箱・ボール・フィギュア・コインの束）
export const CHEST_HALF: [number, number, number] = [0.6, 0.32, 0.4]; // 宝箱の大きさ（半分）
export const BALL_R = 0.45; // ボールの半径
export const FIGURE_R = 0.32; // フィギュアの半径（円柱として扱う）
export const FIGURE_HALF_H = 0.55; // フィギュアの高さの半分
export const BUNDLE_COUNT = 10; // コインの束の枚数（獲得するとこの枚数が払い出される）
export const BUNDLE_HALF_H = (BUNDLE_COUNT * COIN_H) / 2; // コインの束の高さの半分
// 最初に置くボーナス物（コインの束 1 つだけ）の位置
export const BONUS_START = { x: -0.8, z: 1.2 };
export const BONUS_RESPAWN = 4; // 獲得してから、払い出し口から代わりが出てくるまでの秒数
export const MAX_BONUS_ITEMS = 16; // ゴールドラッシュで増えるボーナス物の上限（物理演算が重くならないようにする）

// ゴールドラッシュ（一掃。手持ちのコインを使って、上の段のコインを下の段へ押し出す）
export const SWEEP_BASE_COST = 500; // ゴールドラッシュに必要な枚数（n 回目は n 倍になる）
export const SWEEP_SPEED = 2.2; // ゴールドラッシュのバーが進む速さ（1 秒あたり）
export const SWEEP_FADE = 0.4; // バーが現れる・消えるのにかかる秒数
export const SWEEP_HALF: [number, number, number] = [TABLE_HALF_W - 0.05, 0.3, 0.12]; // バーの大きさ（半分）
export const SWEEP_START_Z = WALL_Z + SWEEP_HALF[2] + 0.02; // バーが現れる位置（奥の壁の前）
export const SWEEP_END_Z = PUSHER_FRONT_MAX + 0.3; // バーが止まる位置（プッシャーがいちばん手前に来たときの前面より先）

// JP（ジャックポット）
export const JP_BASE = 150; // JP の最初の枚数（JP が出たらこの枚数に戻る。ステージが上がると増える）
export const JP_BASE_PER_STAGE = 30; // ステージが 1 つ上がるごとに増える JP の最初の枚数（LEVEL 10 で 420 枚。払い出しと同じく最初の 2.8 倍）

// ステージ：ゴールドラッシュ（一掃）でレベルが上がるたびに、台が少しずつ変化する。
// LEVEL 10 でクリア。そこで台は最終ステージ（金色）になる
export const CLEAR_LEVEL = 10;
export const STAGE_MAX = CLEAR_LEVEL - 1; // 最終ステージの段数（LEVEL 1 = 0 … LEVEL 10 = 9）
// クリア後（エンドレス）は、レベルが上がるたびに台が厳しくなる。この段数（LEVEL 20）でいちばん厳しくなる
export const HARD_MAX = 10;

// フィーバー：777 がそろったときと JP が出たときに始まる特別な時間
export const FEVER_TIME = 30; // 1 回のフィーバーの秒数（続けて起きたら延長する）
export const FEVER_MAX = 60; // フィーバーの残り時間の上限
export const FEVER_MULTIPLIER = 2; // フィーバー中の払い出しの倍率

// 特別なボーナス物（王冠）：777 がこの回数そろうと、1 つだけ現れる
export const SPECIAL_UNLOCK_SEVENS = 3;
export const CROWN_R = 0.48; // 王冠の半径（円柱として扱う）
export const CROWN_HALF_H = 0.32; // 王冠の高さの半分
export const JP_PER_COIN = 1 / 3; // コインを 1 枚投入するごとに JP に積み立てる枚数

export const PUSHER_REACH_SPEED = 0.1; // 押し出す位置を動かす速さ（1 秒あたり）

export const WAVE_EVERY = 5000; // 獲得がこの枚数に達するごとに起きる
