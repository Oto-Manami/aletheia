import {
  CalendarDays,
  Filter,
  History,
  Images,
  Inbox,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Music,
  Newspaper,
  ScanFace,
  Scissors,
  Search,
  Settings,
  Tv,
  Users,
  X,
} from "lucide-react";
import { Suspense, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { NavLink, Outlet, useOutletContext } from "react-router";
import { currentAgent, setAgent, subscribeAgent } from "../agent.ts";
import { useApp } from "../context.tsx";
import { DecisionQueue, type QueuedDecision } from "../decision-queue.ts";
import { TRIAGE_ROUTES, type TriageRoute } from "../triage-routes.ts";
import { useLoad } from "../use-load.ts";
import { startVersionPolling, versionWatcher } from "../version.ts";

export interface LayoutOutlet {
  /** 承認・却下などで件数が変わったときに呼ぶ */
  changed: () => void;
  version: number;
  /** 承認・保留・却下の順番待ちの列（画面を移っても続く） */
  decisions: DecisionQueue;
}

export function useLayout(): LayoutOutlet {
  return useOutletContext<LayoutOutlet>();
}

/** 順番待ちの列の今の中身（変わると描き直す） */
export function useQueued(queue: DecisionQueue): readonly QueuedDecision[] {
  return useSyncExternalStore(queue.subscribe, queue.snapshot);
}

function Brand() {
  return (
    <span className="brand">
      <span className="brand-mark" aria-hidden="true">
        a
      </span>
      <span className="brand-text">
        <span className="brand-name">aletheia</span>
        <span className="brand-sub">アーカイブ</span>
      </span>
    </span>
  );
}

export function Layout() {
  const { source, viewer, signOut } = useApp();
  const [version, setVersion] = useState(0);
  // 閲覧サイトの新しい版が出ていれば知らせる（勝手には読み直さない。Issue #73）
  const newerVersion = useSyncExternalStore(
    (onChange) => versionWatcher.subscribe(onChange),
    () => versionWatcher.newer,
  );
  useEffect(() => startVersionPolling(), []);
  const agent = useSyncExternalStore(subscribeAgent, currentAgent);
  const [menuOpen, setMenuOpen] = useState(false);
  const changed = useCallback(() => setVersion((v) => v + 1), []);
  // 判断は列に入れて 1 件ずつ送る。1 件終わるたびに、一覧と件数を裏で読み直す
  const [decisions] = useState(() => new DecisionQueue(source, changed));
  useEffect(() => {
    // 送り終わる前にページを閉じようとしたら確かめる
    const warn = (e: BeforeUnloadEvent) => {
      if (decisions.busy) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [decisions]);
  // 件数だけを 1 回で数える（一覧の上限に関わらない本当の件数。振り分け待ちはブログとニュースで分ける）
  const [counts] = useLoad(
    () => (viewer.canWork ? source.menuCounts() : Promise.resolve(null)),
    [source, viewer.canWork],
    [version],
    `menu-counts:${viewer.canWork}`,
  );
  const pendingCount = counts.status === "ready" && counts.data ? counts.data.pending : null;
  const triageCount = (route: TriageRoute) =>
    counts.status === "ready" && counts.data ? counts.data.triage[route] : 0;
  const linkingCount = counts.status === "ready" && counts.data ? (counts.data.linking ?? 0) : 0;
  const facesCount = counts.status === "ready" && counts.data ? (counts.data.faces ?? 0) : 0;
  const videosCount = counts.status === "ready" && counts.data ? (counts.data.videos ?? 0) : 0;
  const close = () => setMenuOpen(false);

  return (
    <div className="shell">
      <header className="mobile-bar">
        <button
          type="button"
          className="icon-button"
          aria-label={menuOpen ? "メニューを閉じる" : "メニューを開く"}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
        >
          {menuOpen ? <X size={20} /> : <Menu size={20} />}
        </button>
        <Brand />
      </header>
      {menuOpen && <div className="overlay" aria-hidden="true" onClick={close} />}

      <aside className={`sidebar ${menuOpen ? "is-open" : ""}`}>
        <div className="sidebar-head">
          <NavLink to="/" onClick={close} className="brand-link">
            <Brand />
          </NavLink>
        </div>
        <nav className="sidebar-nav" aria-label="画面">
          {viewer.isMember && (
            <NavLink to="/dashboard" className="nav-item" onClick={close}>
              <LayoutDashboard size={16} aria-hidden="true" />
              ダッシュボード
            </NavLink>
          )}
          {viewer.canWork && (
            // 作業（件数の出る画面）と、見る画面を分ける（#222）
            <div className="nav-group" role="group" aria-labelledby="nav-work">
              <p className="nav-heading" id="nav-work">
                作業
              </p>
              <NavLink to="/intake" className="nav-item" onClick={close}>
                <Inbox size={16} aria-hidden="true" />
                承認
                {pendingCount !== null && pendingCount > 0 && (
                  <span className="count" aria-label={`承認待ち ${pendingCount} 件`}>
                    {pendingCount}
                  </span>
                )}
              </NavLink>
              {(["blog", "news"] as const).map((route) => {
                const count = triageCount(route);
                const Icon = route === "news" ? Newspaper : Filter;
                return (
                  <NavLink key={route} to={`/triage/${route}`} className="nav-item" onClick={close}>
                    <Icon size={16} aria-hidden="true" />
                    {TRIAGE_ROUTES[route].nav}
                    {count > 0 && (
                      <span className="count" aria-label={`振り分け待ち ${count} 件`}>
                        {count}
                      </span>
                    )}
                  </NavLink>
                );
              })}
              <NavLink to="/faces" className="nav-item" onClick={close}>
                <ScanFace size={16} aria-hidden="true" />
                顔認識
                {facesCount > 0 && (
                  <span className="count" aria-label={`確かめていない顔 ${facesCount} 件`}>
                    {facesCount}
                  </span>
                )}
              </NavLink>
              <NavLink to="/clips" className="nav-item" onClick={close}>
                <Scissors size={16} aria-hidden="true" />
                切り抜き
                {videosCount > 0 && (
                  <span className="count" aria-label={`出番を決めていない動画 ${videosCount} 本`}>
                    {videosCount}
                  </span>
                )}
              </NavLink>
              <NavLink to="/linking" className="nav-item" onClick={close}>
                <Link2 size={16} aria-hidden="true" />
                紐付け
                {linkingCount > 0 && (
                  <span
                    className="count"
                    aria-label={`出来事の付いていない画像 ${linkingCount} 枚`}
                  >
                    {linkingCount}
                  </span>
                )}
              </NavLink>
            </div>
          )}
          <div className="nav-group" role="group" aria-labelledby="nav-browse">
            {viewer.canWork && (
              <p className="nav-heading" id="nav-browse">
                見る
              </p>
            )}
            {viewer.isMember && (
              <NavLink to="/people" className="nav-item" onClick={close}>
                <Users size={16} aria-hidden="true" />
                人物
              </NavLink>
            )}
            {viewer.isMember && (
              <NavLink to="/events" className="nav-item" onClick={close}>
                <CalendarDays size={16} aria-hidden="true" />
                出来事
              </NavLink>
            )}
            {viewer.isMember && (
              <NavLink to="/songs" className="nav-item" onClick={close}>
                <Music size={16} aria-hidden="true" />
                楽曲
              </NavLink>
            )}
            {viewer.isMember && (
              <NavLink to="/works" className="nav-item" onClick={close}>
                <Tv size={16} aria-hidden="true" />
                作品
              </NavLink>
            )}
            {viewer.isMember && (
              <NavLink to="/assets" className="nav-item" onClick={close}>
                <Images size={16} aria-hidden="true" />
                素材
              </NavLink>
            )}
            <NavLink to="/search" className="nav-item" onClick={close}>
              <Search size={16} aria-hidden="true" />
              検索
            </NavLink>
            {viewer.canWork && (
              <NavLink to="/work-log" className="nav-item" onClick={close}>
                <History size={16} aria-hidden="true" />
                作業履歴
              </NavLink>
            )}
          </div>
        </nav>
        <div className="sidebar-foot">
          <span className="user-name">{viewer.name}</span>
          <NavLink to="/settings" className="nav-item" onClick={close}>
            <Settings size={16} aria-hidden="true" />
            設定
          </NavLink>
          {signOut && (
            <button type="button" className="nav-item" onClick={() => void signOut()}>
              <LogOut size={16} aria-hidden="true" />
              ログアウト
            </button>
          )}
        </div>
      </aside>

      <main className="main">
        {newerVersion && (
          <p className="notice notice-update" role="status">
            閲覧サイトの新しい版が出ています。入力の途中のものがあれば控えてから、
            <button type="button" className="link-button" onClick={() => window.location.reload()}>
              読み直してください
            </button>
            。古い版のままでは、承認などの操作を送れません。
          </p>
        )}
        {agent && (
          <p className="notice notice-agent" role="status">
            このタブの作業は、AI（{agent}）の作業として記録します。人が作業するときは
            <button type="button" className="link-button" onClick={() => setAgent(null)}>
              名乗りを外してください
            </button>
            。
          </p>
        )}
        {source.demo && (
          <p className="notice">
            デモ版です。人物・情報源はすべて架空で、操作はこの画面の中だけで反映されます。
          </p>
        )}
        <Suspense fallback={<PageLoading />}>
          <Outlet context={{ changed, version, decisions } satisfies LayoutOutlet} />
        </Suspense>
      </main>
    </div>
  );
}

/** 画面のプログラムを読んでいる間（決定記録 0062） */
export function PageLoading() {
  return <p className="quiet page-loading">読み込んでいます</p>;
}
