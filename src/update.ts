// 新しい版が公開されたら、読み込み直して最新にする。
//
// スマホのブラウザーは、閉じていたタブを開き直すときなどに、前に読み込んだページをそのまま使うことがあり、
// 公開し直しても古い版のまま遊ぶことになる（スーパーリロードもしにくい）。そこで、ビルドのたびに
// version.json（いま公開している版の番号）を書き出しておき（vite.config.ts）、ゲームの番号と比べる。
// ・起動したとき：違っていれば、すぐに読み込み直す（まだ遊び始めていないので、失うものはない）。
// ・別のアプリから戻ってきたとき：遊んでいる途中かもしれないので、勝手には読み込み直さず、
//   画面の上に「新しい版があります」と「更新」ボタンを出す。
const RELOAD_KEY = "coinPusherClaude.reloadFor"; // 読み込み直したときの版（何度も読み込み直さないための目印）

/** 公開している版の番号を読む（読めなければ null） */
async function latestBuild(): Promise<string | null> {
  try {
    // ブラウザーと配信元の控えを使わず、必ず最新を読む
    const res = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { build?: unknown };
    return typeof data.build === "string" ? data.build : null;
  } catch {
    return null; // 電波がないときなどは、確かめずにそのまま遊ぶ
  }
}

/** 画面の上に「新しい版があります」と出す（「更新」で読み込み直す） */
function showUpdateNotice(): void {
  if (document.getElementById("updateNotice")) return;
  const el = document.createElement("div");
  el.id = "updateNotice";
  el.innerHTML = `<span>新しい版があります</span><button class="go">更新</button><button class="close" title="閉じる">×</button>`;
  el.querySelector(".go")!.addEventListener("click", () => location.reload());
  el.querySelector(".close")!.addEventListener("click", () => el.remove());
  document.body.appendChild(el);
}

/**
 * 版を確かめる
 * @param atStart 起動したときか（そうなら、すぐに読み込み直す）
 */
async function check(atStart: boolean): Promise<void> {
  const latest = await latestBuild();
  if (!latest || latest === __BUILD_ID__) return;
  // 読み込み直しても古い版が届くとき（配信元の控えが入れ替わるまでの数分間）は、何度も読み込み直さず、お知らせだけにする
  let tried: string | null = null;
  try {
    tried = sessionStorage.getItem(RELOAD_KEY);
  } catch {
    // 読めなくても続ける
  }
  if (atStart && tried !== latest) {
    try {
      sessionStorage.setItem(RELOAD_KEY, latest);
    } catch {
      // 書けなくても続ける
    }
    location.reload();
    return;
  }
  showUpdateNotice();
}

/** 版の確かめを始める（entry.ts から、起動したときに呼ぶ） */
export function watchForUpdate(): void {
  if (__BUILD_ID__ === "dev") return;
  void check(true);
  // 別のアプリやタブから戻ってきたとき（画面が見えるようになったとき）にも確かめる
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void check(false);
  });
  // 戻る・進むでページがそのまま復元されたときも、遊んでいる途中のことがあるので、お知らせだけにする
  window.addEventListener("pageshow", (ev) => {
    if (ev.persisted) void check(false);
  });
}
