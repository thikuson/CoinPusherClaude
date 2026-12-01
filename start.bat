@echo off
rem コイン落としゲームを起動する（ダブルクリックで実行）
rem 開発用サーバーを起動し、ブラウザーでゲームを開く。
rem このウィンドウを閉じるとサーバーが止まり、ゲームも動かなくなる。

rem 日本語の表示が文字化けしないよう、文字コードを UTF-8 にする
chcp 65001 > nul

rem この .bat ファイルがあるフォルダー（プロジェクトのフォルダー）へ移動する
cd /d "%~dp0"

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
