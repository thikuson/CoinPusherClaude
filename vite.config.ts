import { defineConfig } from "vite";

// GitHub Pages では https://thikuson.github.io/CoinPusherClaude/ の下で配信されるので、
// ビルドするときと、ビルド結果を手元で確かめるとき（npm run preview）だけ、
// ファイルの読み込み先の起点をリポジトリ名のフォルダーにする。
// 開発サーバー（npm run dev・start.bat）は、これまでどおり http://localhost:5173/ で開く。
export default defineConfig(({ command, isPreview }) => ({
  base: command === "build" || isPreview ? "/CoinPusherClaude/" : "/",
}));
