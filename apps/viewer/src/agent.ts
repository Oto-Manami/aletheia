// AI の作業の名乗り（設計書 決定記録 0101）
//
// AI が閲覧サイトを操作するときは、頼んだ人のログインを使う。名乗ったタブからの書き込みは、作業履歴に
// AI の作業として残る。人が使っているほかのタブに広がらないよう、タブごとに覚える（sessionStorage）。
// - 始める: URL に ?agent=claude を付けて開くか、設定の「AI の作業として記録する」を押す
// - 終える: 画面の上の知らせか、設定から外す

const KEY = "aletheia.agent";
const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const listeners = new Set<() => void>();
/** sessionStorage を使えないときの控え */
let fallback: string | null = null;

export function currentAgent(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return fallback;
  }
}

export function setAgent(name: string | null): void {
  const next = name !== null && NAME.test(name) ? name : null;
  fallback = next;
  try {
    if (next) sessionStorage.setItem(KEY, next);
    else sessionStorage.removeItem(KEY);
  } catch {
    // 控えだけで続ける
  }
  for (const fn of listeners) fn();
}

export function subscribeAgent(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** URL の ?agent= を読んで名乗り、URL からは消す（ほかの人に渡した URL で名乗らないように） */
export function captureAgent(): void {
  const url = new URL(window.location.href);
  const name = url.searchParams.get("agent");
  if (name === null) return;
  url.searchParams.delete("agent");
  window.history.replaceState(window.history.state, "", url);
  if (NAME.test(name)) setAgent(name);
}
