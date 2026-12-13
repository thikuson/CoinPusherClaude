// フリーモードの遊びの状態（free）。いくつものファイルから書き換えるので、1 つのオブジェクトにまとめている

import { DEMO_MODE, JP_BASE, PUSHER_FRONT_MAX, PUSHER_PERIOD_START, START_CREDIT, WAVE_EVERY } from "./freeConfig";

// ---------------------------------------------------------------
// 遊びの状態（いくつものファイルから読み書きするもの）。
// ほかのファイルからは書き換えられないよう、ファイルごとの let にはせず、ここにまとめる
// ---------------------------------------------------------------
interface FreeState {
  pusherFrontMax: number;
  pusherFrontMaxTarget: number;
  coverClose: number;
  checkerFlash: number;
  checkerGate: number;
  checkerPitDrawnK: number;
  checkerLocked: boolean;
  sevenCount: number;
  credit: number;
  won: number;
  sideLost: number;
  gainInFlight: number;
  sideInFlight: number;
  payoutLeft: number;
  jpPool: number;
  jpQueue: number;
  checkerPoints: number;
  sweepCount: number;
  nextWaveAt: number;
  grandDone: boolean;
  feverLeft: number;
  specialUnlocked: boolean;
  gameStarted: boolean;
  halted: boolean;
  continueUsed: boolean;
  cleared: boolean;
  clearDelay: number;
  playTime: number;
  insertedTotal: number;
  statsComplete: boolean;
  pusherPhase: number;
  pusherPeriod: number;
  warmingUp: boolean;
  lastFrame: number;
}
export const free: FreeState = {
  // いまのプッシャー前面のいちばん手前の位置。エンドレスで台が厳しくなると奥へ下がる
  // （急に変えるとプッシャーが飛んでコインがはじかれるので、目標の位置へ少しずつ近づける）
  pusherFrontMax: PUSHER_FRONT_MAX,
  pusherFrontMaxTarget: PUSHER_FRONT_MAX, // pusherFrontMax を近づけていく目標の位置
  coverClose: 0, // ふたの閉まり具合（0 = 開いている、1 = 閉じている）
  checkerFlash: 0, // チェッカーの看板を光らせる残り時間
  checkerGate: 0, // ツメの閉まり具合（0 = 開いている、1 = 閉じている）
  checkerPitDrawnK: -1, // 最後に描いたときの扉の閉まり具合
  // ツメが閉じているか。保留が満杯（4）になったときと、777 がそろったときに閉じ、
  // 一度閉じたら、保留が 0 になる（JP 抽選も終わる）まで開かない
  checkerLocked: false,
  sevenCount: 0, // 777 がそろった回数（王冠の出現に使う）
  credit: START_CREDIT, // 手持ち
  won: 0, // 獲得の合計
  sideLost: 0, // サイド落ちした枚数
  gainInFlight: 0, // 獲得したが、光の軌跡がまだ表示に届いていない枚数
  sideInFlight: 0, // サイド落ちしたが、光の軌跡がまだ表示に届いていない枚数
  payoutLeft: 0, // 払い出しの残り枚数（スクリーンに表示する）
  jpPool: JP_BASE, // JP の枚数（端数は積み立て途中）
  jpQueue: 0, // JP 抽選の待ち回数
  checkerPoints: 0, // チェッカーのポイント（5 たまるとスロットの保留が 1 つ増える）
  sweepCount: 0, // ゴールドラッシュをした回数
  nextWaveAt: WAVE_EVERY, // 次のビッグウェーブが起きる獲得の枚数
  grandDone: false, // 全段一掃を済ませたか（1 回だけ起きる）
  feverLeft: 0, // フィーバーの残り秒数
  specialUnlocked: false, // 王冠が解放されたか
  gameStarted: DEMO_MODE, // タイトル画面の間は false（物理を止め、操作を受け付けない）
  halted: false, // コンティニューの確認中とゲームオーバーの後は、ゲームを止める
  continueUsed: false, // コンティニューを使ったか
  cleared: false, // LEVEL 10 のクリアを済ませたか
  clearDelay: -1, // クリアの画面を出すまでの残り秒数（-1 なら待っていない）
  playTime: 0, // 遊んだ時間（秒。一時停止中・コンティニューの確認中などは数えない）
  insertedTotal: 0, // 投入した枚数の合計
  // 遊んだ時間を最初から数えているか（記録のない古い保存データから続けたときは false。自己ベストには数えない）
  statsComplete: true,
  pusherPhase: 0, // プッシャーの往復の進み具合（0〜1）
  pusherPeriod: PUSHER_PERIOD_START, // プッシャーが 1 往復する秒数（ステージで変わる）
  warmingUp: true, // 最初の安定化中は音を鳴らさず、得点も数えない
  lastFrame: performance.now(), // 前のフレームの時刻（毎フレームの処理で、経過時間を求める）
};

