@echo off
rem コイン落としゲームを起動する（ダブルクリックで実行）
rem 開発用サーバーを起動し、ブラウザーでゲームを開く。
rem このウィンドウを閉じるとサーバーが止まり、ゲームも動かなくなる。
rem ※ コマンドプロンプトで日本語を正しく扱えるよう、このファイルは Shift_JIS（CP932）で保存している。
rem   Git の中には UTF-8 で保存される（.gitattributes の設定）。

set URL=http://localhost:5173/

rem この .bat ファイルがあるフォルダー（プロジェクトのフォルダー）へ移動する
cd /d "%~dp0"

rem すでにサーバーが動いていれば、新しく起動せずにブラウザーで開くだけにする
rem （Vite は同じプロジェクトのサーバーを 2 つ同時に起動できないため）
curl -s -o nul %URL%
if not errorlevel 1 (
  echo ゲームのサーバーはすでに起動しています。ブラウザーで開きます。
  start "" %URL%
  timeout /t 3 > nul
  exit /b 0
)

rem Node.js が入っているか確認する
where npm > nul 2>&1
if errorlevel 1 (
  echo Node.js が見つかりません。Node.js をインストールしてから実行してください。
  pause
  exit /b 1
)

rem 初回など、ライブラリがまだ入っていなければインストールする
if not exist "node_modules" (
  echo ライブラリをインストールしています...
  call npm install
  if errorlevel 1 (
    echo ライブラリのインストールに失敗しました。
    pause
    exit /b 1
  )
)

echo ゲームを起動しています。ブラウザーが自動で開きます。
echo 終了するときは、このウィンドウを閉じてください。
echo.

rem 開発用サーバーを起動し、準備ができたらブラウザーを開く
call npm run dev -- --open

rem サーバーがエラーで止まったときに、メッセージを読めるよう一時停止する
pause
