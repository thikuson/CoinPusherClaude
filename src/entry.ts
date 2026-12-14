// 起動時に、URL の末尾を見て遊ぶモードを振り分ける
//   ?battle：バトルモード（battle.ts）
//   それ以外：フリーモード（main.ts。メニュー画面もこちらが出す）
// モードごとに台の作りが大きく違うので、使う方のモジュールだけを読み込む
import { watchForUpdate } from "./update";

// 新しい版が公開されていたら、読み込み直して最新にする（スマホで古い版のまま遊ばないように）
watchForUpdate();
// Android の Chrome が初めて開いたときに自動で出す「ホーム画面に追加」の案内を出さない。
// 案内は、ホーム画面に追加するための設定（public/manifest.webmanifest）を見てブラウザーが出すもので、
// 遊び始めた直後に画面をふさぐため。ホーム画面への追加は、ブラウザーのメニューからこれまでどおりできる
window.addEventListener("beforeinstallprompt", (ev) => ev.preventDefault());

const params = new URLSearchParams(location.search);
if (params.has("battle")) {
  await import("./battle");
} else {
  await import("./main");
}

export {};
