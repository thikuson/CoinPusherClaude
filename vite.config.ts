import { defineConfig, type Plugin } from "vite";

// ビルドごとに違う番号（ビルドした日時）。ゲームの中に埋め込み、同じ番号を version.json にも書き出す。
// ゲームは起動したときなどに version.json を読み、自分の番号と違えば、新しい版が公開されたとわかる（src/update.ts）
const BUILD_ID = new Date().toISOString();

/** ビルド結果に version.json（いま公開している版の番号）を加える */
function versionFile(): Plugin {
  return {
    name: "version-file",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build: BUILD_ID }) });
    },
  };
}

// GitHub Pages では https://thikuson.github.io/CoinPusherClaude/ の下で配信されるので、
// ビルドするときと、ビルド結果を手元で確かめるとき（npm run preview）だけ、
// ファイルの読み込み先の起点をリポジトリ名のフォルダーにする。
// 開発サーバー（npm run dev・start.bat）は、これまでどおり http://localhost:5173/ で開く。
export default defineConfig(({ command, isPreview }) => ({
  base: command === "build" || isPreview ? "/CoinPusherClaude/" : "/",
  // 開発サーバーでは版の確かめをしない（"dev" のときは src/update.ts が何もしない）
  define: { __BUILD_ID__: JSON.stringify(command === "build" ? BUILD_ID : "dev") },
  plugins: [versionFile()],
}));
