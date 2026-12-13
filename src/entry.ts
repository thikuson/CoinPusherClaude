// 起動時に、URL の末尾を見て遊ぶモードを振り分ける
//   ?battle：バトルモード（battle.ts）
//   それ以外：フリーモード（main.ts。メニュー画面もこちらが出す）
// モードごとに台の作りが大きく違うので、使う方のモジュールだけを読み込む
import { setupFullscreen } from "./fullscreen";
import { watchForUpdate } from "./update";

// 新しい版が公開されていたら、読み込み直して最新にする（スマホで古い版のまま遊ばないように）
watchForUpdate();
// スマホ・タブレットでは、最初のタップで全画面にする（画面下の「戻る・ホーム」などのボタンを隠す）
setupFullscreen();

const params = new URLSearchParams(location.search);
if (params.has("battle")) {
  await import("./battle");
} else {
  await import("./main");
}

export {};
