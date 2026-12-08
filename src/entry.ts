// 起動時に、URL の末尾を見て遊ぶモードを振り分ける
//   ?battle：バトルモード（battle.ts）
//   それ以外：フリーモード（main.ts。メニュー画面もこちらが出す）
// モードごとに台の作りが大きく違うので、使う方のモジュールだけを読み込む
const params = new URLSearchParams(location.search);
if (params.has("battle")) {
  await import("./battle");
} else {
  await import("./main");
}

export {};
