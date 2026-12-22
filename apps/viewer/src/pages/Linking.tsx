// 紐付け: 出来事の付いていない画像を、出来事に付ける（設計書 決定記録 0092）
//
// - 承認の画面と同じく、左に記事の一覧（タブ・絞り込み・並べ方）、右に選んだ記事のカード
// - カードは、答えていない画像を選んだ状態で開く。候補の出来事を選ぶと選んだ画像に付く。混ざった記事は、
//   画像を選び直して続けて付ける。押すたびに保存し、全部答えたら次の記事へ進む
// - キー: 1〜8 で候補、0 で「関係ない」、A で答えていない画像を全部選ぶ
// - 日程を持つまとまりは 1 行。行（数字キー）でまとまり全体、行の中の日程のボタンでその日程に付ける（決定記録 0094）
// - 候補は規則で並べる（AI は使わない）。手がかりと代表の写真を候補の横に出す

import { Check, Maximize2, Plus, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Link,
  NavLink,
  Outlet,
  useMatch,
  useNavigate,
  useOutletContext,
  useParams,
  useSearchParams,
} from "react-router";
import { BackLink } from "../components/BackLink.tsx";
import { QuickEvent } from "../components/EventLinks.tsx";
import { type GalleryImage, ImageViewer, useImage } from "../components/MaterialGallery.tsx";
import { useApp } from "../context.tsx";
import { CHANNEL_KIND_LABELS, channelKindLabel, eventDateLabel, formatInstant } from "../format.ts";
import type {
  EventSummary,
  LinkingCandidate,
  LinkingCard,
  LinkingEvent,
  LinkingImage,
  LinkingSort,
  LinkingTab,
  LinkingTarget,
  RefLabel,
} from "../source/types.ts";
import { useLoad } from "../use-load.ts";
import { type LayoutOutlet, useLayout } from "./Layout.tsx";

const TABS: { tab: LinkingTab; label: string }[] = [
  { tab: "todo", label: "まだ" },
  { tab: "done", label: "済み" },
];
const TARGETS: { target: LinkingTarget; label: string }[] = [
  { target: "all", label: "すべて" },
  { target: "own", label: "本人の投稿" },
  { target: "subject", label: "本人が写っている・撮影した" },
];
const SORTS: { sort: LinkingSort; label: string }[] = [
  { sort: "published_desc", label: "投稿の新しい順（既定）" },
  { sort: "published_asc", label: "投稿の古い順" },
  { sort: "strength", label: "手がかりの強い順" },
  { sort: "remaining", label: "残りの画像の多い順" },
];
/** 押して選べる候補の数（キーの 1〜8） */
const KEYED = 8;

/** 直近の操作（この画面を開いている間だけ覚える。戻せる） */
interface LinkingHistoryEntry {
  id: number;
  /** 何をしたか（「記事」の 2 枚を「出来事」に付けた、など） */
  label: string;
  /** 戻す（逆の操作をする） */
  undo: () => Promise<void>;
}

/** 直近の操作を覚える数 */
const HISTORY_LIMIT = 10;

interface LinkingOutlet extends LayoutOutlet {
  listIds: string[] | null;
  history: LinkingHistoryEntry[];
  record: (label: string, undo: () => Promise<void>) => void;
  forget: (id: number) => void;
}

/** 出来事の名前と日付（題名の無い日程は、まとまりの題名と部） */
export function linkingEventLabel(e: LinkingEvent): string {
  const date = eventDateLabel(e.startsOn, e.endsOn, e.datePrecision);
  const title = e.title ?? [e.parentTitle, e.part].filter(Boolean).join(" ");
  return `${title || "（題名なし）"}（${date}）`;
}

/** まとまりの行の中の日程の名前（日付と、まとまりの題名と重なる頭を除いた題名。部があれば部） */
export function scheduleLabel(e: LinkingEvent): string {
  const date = e.startsOn
    ? `${Number(e.startsOn.slice(5, 7))}/${Number(e.startsOn.slice(8, 10))}`
    : "";
  let name = e.part ?? e.title ?? "";
  if (!e.part && e.title && e.parentTitle) {
    const a = [...e.title];
    const b = [...e.parentTitle];
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    const rest = a.slice(n).join("").trim();
    if (n >= 4 && rest) name = rest;
  }
  return [date, name].filter(Boolean).join(" ");
}

/** 出来事の画面（日程は、まとまりの画面で開く） */
function eventPath(e: LinkingEvent): string {
  return e.parentId && e.kind !== "episode"
    ? `/events/${e.parentId}?schedule=${e.id}`
    : `/events/${e.id}`;
}

export function LinkingPage() {
  const { source, viewer } = useApp();
  const layout = useLayout();
  const [params, setParams] = useSearchParams();
  const detail = useMatch("/linking/:postId");
  // 直近の操作（記事を移っても残す。画面を閉じたら消える）
  const [history, setHistory] = useState<LinkingHistoryEntry[]>([]);
  const historyId = useRef(0);
  const record = useCallback((label: string, undo: () => Promise<void>) => {
    historyId.current += 1;
    const entry = { id: historyId.current, label, undo };
    setHistory((cur) => [entry, ...cur].slice(0, HISTORY_LIMIT));
  }, []);
  const forget = useCallback(
    (id: number) => setHistory((cur) => cur.filter((e) => e.id !== id)),
    [],
  );
  const tab: LinkingTab = params.get("tab") === "done" ? "done" : "todo";
  const target: LinkingTarget =
    TARGETS.find((t) => t.target === params.get("target"))?.target ?? "all";
  const sort: LinkingSort =
    SORTS.find((s) => s.sort === params.get("sort"))?.sort ?? "published_desc";
  const kind = params.get("kind") ?? "";
  const eventId = params.get("event") ?? "";
  const strong = params.get("strong") === "1";
  const [list] = useLoad(
    () =>
      source.listLinking
        ? source.listLinking({
            tab,
            target,
            sort,
            strong,
            ...(kind ? { kind } : {}),
            ...(eventId ? { eventId } : {}),
          })
        : Promise.reject(new Error("この版では使えません")),
    [source, tab, target, sort, kind, eventId, strong],
    [layout.version],
    `linking:${tab}:${target}:${sort}:${kind}:${eventId}:${strong}`,
  );
  /** URL の条件を変える（既定のものは URL に書かない） */
  const choose = (next: {
    tab?: LinkingTab;
    target?: LinkingTarget;
    sort?: LinkingSort;
    kind?: string;
    event?: string;
    strong?: boolean;
  }) => {
    const t = next.tab ?? tab;
    const g = next.target ?? target;
    const o = next.sort ?? sort;
    const k = next.kind ?? kind;
    const e = next.event ?? eventId;
    const s = next.strong ?? strong;
    setParams({
      ...(t !== "todo" ? { tab: t } : {}),
      ...(g !== "all" ? { target: g } : {}),
      ...(o !== "published_desc" ? { sort: o } : {}),
      ...(k ? { kind: k } : {}),
      ...(e ? { event: e } : {}),
      ...(s ? { strong: "1" } : {}),
    });
  };

  if (!viewer.canWork) {
    return (
      <section className="page narrow">
        <h1 className="page-title">紐付け</h1>
        <p>紐付けの画面は、作業者と運営者が使えます。</p>
      </section>
    );
  }

  const data = list.status === "ready" ? list.data : null;
  const kindOptions = data?.kinds ?? [];
  return (
    <div className={`split ${detail ? "has-detail" : ""}`}>
      <section className="split-list" aria-label="記事の一覧">
        <div className="page-head">
          <h1 className="page-title">紐付け</h1>
          <p className="page-sub">
            出来事の付いていない、本人の投稿の画像と本人が写っている画像
            {data && ` — ${data.total} 件の記事`}
          </p>
        </div>
        <div className="tabs" role="tablist" aria-label="状態">
          {TABS.map((t) => (
            <button
              key={t.tab}
              type="button"
              role="tab"
              aria-selected={t.tab === tab}
              className="tab"
              onClick={() => choose({ tab: t.tab })}
            >
              {t.label}
              {data && ` ${data.counts[t.tab]}`}
            </button>
          ))}
        </div>
        <div className="intake-filters linking-filters">
          <label className="intake-sort">
            対象
            <select
              value={target}
              onChange={(e) => choose({ target: e.target.value as LinkingTarget })}
            >
              {TARGETS.map((t) => (
                <option key={t.target} value={t.target}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label className="intake-sort">
            種類
            <select
              aria-label="情報源の種類"
              value={kind}
              onChange={(e) => choose({ kind: e.target.value })}
            >
              <option value="">すべて</option>
              {kindOptions.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {CHANNEL_KIND_LABELS[k.kind] ?? channelKindLabel(k.kind)}（{k.count}）
                </option>
              ))}
            </select>
          </label>
          <label className="intake-sort">
            候補の出来事
            <select value={eventId} onChange={(e) => choose({ event: e.target.value })}>
              <option value="">指定なし</option>
              {(data?.events ?? []).map((e) => (
                <option key={e.id} value={e.id}>
                  {linkingEventLabel(e)}（{e.count}）
                </option>
              ))}
            </select>
          </label>
          {tab === "todo" && (
            <label className="intake-sort">
              並べ方
              <select
                value={sort}
                onChange={(e) => choose({ sort: e.target.value as LinkingSort })}
              >
                {SORTS.map((s) => (
                  <option key={s.sort} value={s.sort}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="linking-strong">
            <input
              type="checkbox"
              checked={strong}
              onChange={(e) => choose({ strong: e.target.checked })}
            />
            強い手がかりがある記事だけ
          </label>
        </div>
        {list.status === "loading" && <p className="quiet">読み込んでいます</p>}
        {list.status === "error" && (
          <p className="error" role="alert">
            一覧を読めませんでした: {list.error.message}
          </p>
        )}
        {data && data.items.length === 0 && (
          <p className="empty">
            {tab === "todo"
              ? "出来事の付いていない画像はありません。"
              : "答えた記事はまだありません。"}
          </p>
        )}
        {data && data.total > data.items.length && (
          <p className="quiet intake-cap">
            全 {data.total} 件のうち {data.items.length}{" "}
            件を出しています。絞り込むと、ほかの記事も見られます。
          </p>
        )}
        {data && data.items.length > 0 && (
          <ol className="panel intake-list">
            {data.items.map((item) => (
              <li key={item.postId}>
                <NavLink
                  to={{ pathname: `/linking/${item.postId}`, search: params.toString() }}
                  className="intake-row"
                >
                  <span className="intake-title">{item.title ?? "（題名なし）"}</span>
                  <span className="intake-meta">
                    <span className={`kind-badge kind-${item.channelKind}`}>
                      {channelKindLabel(item.channelKind)}
                    </span>
                    {item.authorName ?? item.channelName}
                    <span className="sep" aria-hidden="true" />
                    {item.publishedAt ? formatInstant(item.publishedAt) : "日時なし"}
                  </span>
                  <span className="intake-flags">
                    <span className="quiet">
                      {tab === "todo"
                        ? `残り ${item.imagesRemaining} / ${item.imagesTotal} 枚`
                        : `画像 ${item.imagesTotal} 枚`}
                    </span>
                    {tab === "todo" && item.best && (
                      <span className={`linking-best ${item.best.strong ? "is-strong" : ""}`}>
                        {linkingEventLabel(item.best.event)}
                      </span>
                    )}
                  </span>
                </NavLink>
              </li>
            ))}
          </ol>
        )}
      </section>
      <section key={detail?.params.postId ?? ""} className="split-detail" aria-label="記事の画像">
        {detail ? (
          <Outlet
            context={
              {
                ...layout,
                listIds: data ? data.items.map((i) => i.postId) : null,
                history,
                record,
                forget,
              } satisfies LinkingOutlet
            }
          />
        ) : (
          <p className="empty linking-empty">
            左の一覧から記事を選ぶと、画像と出来事の候補が出ます。
          </p>
        )}
      </section>
    </div>
  );
}

/** 本文の中の、手がかりになった言葉に印を付ける */
function Highlighted({ text, words }: { text: string; words: string[] }) {
  const parts = useMemo(() => {
    if (words.length === 0) return [text];
    // 本文の文字のまま探す（正規化した言葉が、元の本文と同じ形で出てくるものだけ）
    const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return text.split(new RegExp(`(${escaped.join("|")})`, "giu"));
  }, [text, words]);
  return (
    <p className="linking-text">
      {parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))}
    </p>
  );
}

/** 手がかりの文（本文に「…」）から、言葉を取り出す */
function wordsOf(candidates: LinkingCandidate[]): string[] {
  const words = new Set<string>();
  for (const c of candidates) {
    for (const r of c.reasons) {
      const m = /「(.+)」/u.exec(r.text);
      if (m?.[1]) words.add(m[1]);
    }
  }
  return [...words];
}

function ImageTile({
  image,
  index,
  selected,
  onToggle,
  onOpen,
  onUnlink,
  onUndo,
  busy,
}: {
  image: LinkingImage;
  index: number;
  selected: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onUnlink: (event: LinkingEvent) => void;
  onUndo: () => void;
  busy: boolean;
}) {
  const url = useImage(
    {
      assetId: image.assetId,
      fileAssetId: image.fileAssetId,
      postTitle: "",
      ...(image.previewUrl ? { previewUrl: image.previewUrl } : {}),
    },
    "thumbnail",
  );
  return (
    <li className={`linking-image ${selected ? "is-selected" : ""}`}>
      <button
        type="button"
        className="linking-image-pick"
        aria-pressed={selected}
        aria-label={`画像 ${index + 1}${selected ? "（選んでいます）" : ""}`}
        onClick={onToggle}
      >
        {url ? (
          <img src={url} alt="" loading="lazy" />
        ) : (
          <span className="linking-image-empty">
            {url === undefined ? "読み込み中" : "表示できません"}
          </span>
        )}
        {selected && (
          <span className="linking-image-check" aria-hidden="true">
            <Check size={16} />
          </span>
        )}
      </button>
      <button
        type="button"
        className="link-button linking-image-open"
        aria-label={`画像 ${index + 1} を大きく見る`}
        onClick={onOpen}
      >
        <Maximize2 size={12} aria-hidden="true" />
      </button>
      <ul className="linking-chips" aria-label={`画像 ${index + 1} の出来事`}>
        {image.events.map((e) => (
          <li key={e.id} className="linking-chip">
            <Link to={eventPath(e)}>{linkingEventLabel(e)}</Link>
            <button
              type="button"
              className="link-button"
              aria-label={`画像 ${index + 1} から「${linkingEventLabel(e)}」を外す`}
              disabled={busy}
              onClick={onUnlink.bind(null, e)}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </li>
        ))}
        {image.decision === "out_of_scope" && (
          <li className="linking-chip is-unrelated">
            関係ない
            <button
              type="button"
              className="link-button"
              aria-label={`画像 ${index + 1} の「関係ない」を取り消す`}
              disabled={busy}
              onClick={onUndo}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </li>
        )}
      </ul>
    </li>
  );
}

/** 候補の出来事の代表の写真（押すと大きく見る） */
function CandidateCover({
  cover,
  label,
  onOpen,
}: {
  cover: NonNullable<LinkingCandidate["cover"]>;
  label: string;
  onOpen: (image: GalleryImage) => void;
}) {
  const image: GalleryImage = {
    assetId: cover.fileAssetId,
    fileAssetId: cover.fileAssetId,
    postTitle: label,
    ...(cover.previewUrl ? { previewUrl: cover.previewUrl } : {}),
  };
  const url = useImage(image, "thumbnail");
  return (
    <button
      type="button"
      className="linking-cover"
      aria-label={`「${label}」の写真を大きく見る`}
      onClick={() => onOpen(image)}
    >
      {url ? <img src={url} alt="" loading="lazy" /> : null}
    </button>
  );
}

/** 出来事を名前で探して選ぶ（候補に無いとき） */
function EventSearch({ onPick, busy }: { onPick: (e: EventSummary) => void; busy: boolean }) {
  const { source } = useApp();
  const [query, setQuery] = useState("");
  // 探した言葉ごとの結果（言葉を変えたら、前の結果は出さない）
  const [found, setFound] = useState<{ query: string; items: EventSummary[] } | null>(null);
  const q = query.trim();
  useEffect(() => {
    if (!q) return;
    let stopped = false;
    const timer = setTimeout(() => {
      void source.listEvents({ query: q }).then((r) => {
        if (!stopped) setFound({ query: q, items: r.items.slice(0, 8) });
      });
    }, 250);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [source, q]);
  const items = found && found.query === q && q ? found.items : null;
  return (
    <div className="linking-search" role="group" aria-label="ほかの出来事を探す">
      <label>
        <Search size={14} aria-hidden="true" /> ほかの出来事を探す
        <input value={query} placeholder="題名で探す" onChange={(e) => setQuery(e.target.value)} />
      </label>
      {items && items.length === 0 && <p className="quiet">見つかりません</p>}
      {items && items.length > 0 && (
        <ul className="linking-search-results">
          {items.map((e) => (
            <li key={e.id}>
              <button type="button" disabled={busy} onClick={() => onPick(e)}>
                {e.parentTitle ? `${e.parentTitle} ` : ""}
                {e.title}（{eventDateLabel(e.startsOn, e.endsOn, e.datePrecision)}）
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function LinkingCardPage() {
  const { source } = useApp();
  const { postId = "" } = useParams();
  const outlet = useOutletContext<LinkingOutlet>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [version, setVersion] = useState(0);
  const [card] = useLoad(
    () =>
      source.getLinkingPost
        ? source.getLinkingPost(postId)
        : Promise.reject(new Error("この版では使えません")),
    [source, postId, version],
  );
  const [selected, setSelected] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [opened, setOpened] = useState<number | null>(null);
  const [cover, setCover] = useState<GalleryImage | null>(null);
  const [creating, setCreating] = useState(false);
  const [subjects] = useLoad(() => source.listArchiveSubjects(), [source]);
  const data: LinkingCard | null = card.status === "ready" ? card.data : null;
  const open = useMemo(
    () => data?.images.filter((i) => i.events.length === 0 && i.decision !== "out_of_scope") ?? [],
    [data],
  );
  // 開いたとき・答えた後は、答えていない画像をすべて選んだ状態にする
  const chosen = selected ?? open.map((i) => i.assetId);

  const nextPost = useCallback(() => {
    const ids = outlet.listIds ?? [];
    const at = ids.indexOf(postId);
    const next = ids.slice(at + 1).find((id) => id !== postId) ?? ids.find((id) => id !== postId);
    void navigate(
      next
        ? { pathname: `/linking/${next}`, search: params.toString() }
        : { pathname: "/linking", search: params.toString() },
    );
  }, [outlet.listIds, postId, navigate, params]);

  /**
   * 書き込んで、カードと一覧を読み直す。全部答えたら次の記事へ。戻し方（undo）があれば、直近の操作に覚える
   */
  const run = useCallback(
    (
      label: string,
      write: () => Promise<void>,
      remaining?: number,
      undo?: { label: string; run: () => Promise<void> },
    ) => {
      setBusy(true);
      setError(null);
      void write()
        .then(() => {
          setNotice(label);
          setSelected(null);
          setVersion((v) => v + 1);
          outlet.changed();
          if (undo) outlet.record(undo.label, undo.run);
          if (remaining === 0) nextPost();
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
        .finally(() => setBusy(false));
    },
    [outlet, nextPost],
  );

  const remainingAfter = (ids: string[]) => open.filter((i) => !ids.includes(i.assetId)).length;
  /** 直近の操作に出す記事の名前 */
  const postName = `「${card.status === "ready" ? (card.data.post.title ?? "（題名なし）") : ""}」`;
  const link = useCallback(
    (event: LinkingEvent | { id: string; title: string }, created = false) => {
      if (chosen.length === 0 || !source.linkImages) return setError("画像を選んでください");
      const label = "kind" in event ? linkingEventLabel(event) : event.title;
      const ids = [...chosen];
      run(
        `${ids.length} 枚を「${label}」に付けました`,
        () => source.linkImages!(ids, event.id, created),
        remainingAfter(ids),
        {
          label: `${postName}の ${ids.length} 枚を「${label}」に付けた${created ? "（作った出来事は残ります）" : ""}`,
          run: async () => {
            for (const id of ids) await source.unlinkImage!(id, event.id);
          },
        },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chosen, source, run, open, postName],
  );
  const unrelated = useCallback(() => {
    const ids = chosen.filter((id) => open.some((i) => i.assetId === id));
    if (ids.length === 0 || !source.markUnrelated) {
      return setError("出来事の付いていない画像を選んでください");
    }
    run(
      `${ids.length} 枚を「関係ない」にしました`,
      () => source.markUnrelated!(ids),
      remainingAfter(ids),
      {
        label: `${postName}の ${ids.length} 枚を「関係ない」にした`,
        run: async () => {
          for (const id of ids) await source.undoUnrelated!(id);
        },
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen, open, source, run, postName]);

  /** 直近の操作を戻す */
  const undoEntry = (entry: LinkingHistoryEntry) => {
    setBusy(true);
    setError(null);
    void entry
      .undo()
      .then(() => {
        outlet.forget(entry.id);
        setNotice(`戻しました: ${entry.label}`);
        setSelected(null);
        setVersion((v) => v + 1);
        outlet.changed();
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  // キー: 1〜8 で候補、0 で関係ない、A で答えていない画像を全部選ぶ
  useEffect(() => {
    if (!data) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      )
        return;
      if (e.metaKey || e.ctrlKey || e.altKey || busy || creating) return;
      if (e.key === "0") {
        e.preventDefault();
        unrelated();
      } else if (/^[1-8]$/.test(e.key)) {
        const c = data.candidates[Number(e.key) - 1];
        if (c) {
          e.preventDefault();
          link(c.event);
        }
      } else if (e.key === "a" || e.key === "A") {
        e.preventDefault();
        setSelected(open.map((i) => i.assetId));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [data, busy, creating, link, unrelated, open]);

  if (card.status === "loading") return <p className="quiet">読み込んでいます</p>;
  if (card.status === "error") {
    return (
      <p className="error" role="alert">
        読めませんでした: {card.error.message}
      </p>
    );
  }
  if (!data) return null;
  const gallery: GalleryImage[] = data.images.map((i) => ({
    assetId: i.assetId,
    fileAssetId: i.fileAssetId,
    postTitle: data.post.title ?? "",
    ...(i.previewUrl ? { previewUrl: i.previewUrl } : {}),
  }));
  const toggle = (id: string) =>
    setSelected((cur) => {
      const base = cur ?? open.map((i) => i.assetId);
      return base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    });
  const person: RefLabel | null = subjects.status === "ready" ? (subjects.data[0] ?? null) : null;
  const postDate = data.post.publishedAt
    ? new Date(Date.parse(data.post.publishedAt) + 9 * 3600 * 1000).toISOString().slice(0, 10)
    : null;

  return (
    <article className="panel panel-pad linking-card" aria-label={data.post.title ?? "記事"}>
      <BackLink list to={{ pathname: "/linking", search: params.toString() }}>
        一覧に戻る
      </BackLink>
      <header className="linking-head">
        <h2>
          <Link to={`/posts/${data.post.id}`}>{data.post.title ?? "（題名なし）"}</Link>
        </h2>
        <p className="quiet">
          {data.post.authorName ?? data.post.channelName}
          <span className="sep" aria-hidden="true" />
          {data.post.publishedAt ? formatInstant(data.post.publishedAt) : "日時なし"}
          <span className="sep" aria-hidden="true" />
          画像 {data.images.length} 枚（残り {open.length} 枚）
        </p>
      </header>
      {data.post.text && <Highlighted text={data.post.text} words={wordsOf(data.candidates)} />}

      <ul className="linking-images" aria-label="画像">
        {data.images.map((image, i) => (
          <ImageTile
            key={image.assetId}
            image={image}
            index={i}
            selected={chosen.includes(image.assetId)}
            onToggle={() => toggle(image.assetId)}
            onOpen={() => setOpened(i)}
            busy={busy}
            onUnlink={(e) =>
              run(
                `画像 ${i + 1} から「${linkingEventLabel(e)}」を外しました`,
                () => source.unlinkImage!(image.assetId, e.id),
                undefined,
                {
                  label: `${postName}の画像 ${i + 1} から「${linkingEventLabel(e)}」を外した`,
                  run: () => source.linkImages!([image.assetId], e.id, false),
                },
              )
            }
            onUndo={() =>
              run(
                `画像 ${i + 1} の「関係ない」を取り消しました`,
                () => source.undoUnrelated!(image.assetId),
                undefined,
                {
                  label: `${postName}の画像 ${i + 1} の「関係ない」を取り消した`,
                  run: () => source.markUnrelated!([image.assetId]),
                },
              )
            }
          />
        ))}
      </ul>
      <p className="quiet linking-hint">
        画像を押して選び直せます（A で残りを全部選ぶ）。選んでいる画像: {chosen.length} 枚
      </p>

      <section className="linking-candidates" aria-label="出来事の候補">
        <h3>
          選んだ画像はどの出来事？
          <span className="quiet">（投稿の {data.monthsBefore} か月前から翌日まで）</span>
        </h3>
        {data.candidates.length === 0 && <p className="quiet">候補の出来事はありません。</p>}
        <ol>
          {data.candidates.map((c, i) => (
            <li key={c.event.id} className={`linking-candidate ${c.strong ? "is-strong" : ""}`}>
              {c.cover ? (
                <CandidateCover
                  cover={c.cover}
                  label={linkingEventLabel(c.event)}
                  onOpen={setCover}
                />
              ) : (
                <span className="linking-cover is-empty" aria-hidden="true" />
              )}
              <button
                type="button"
                className="linking-candidate-pick"
                disabled={busy || chosen.length === 0}
                onClick={() => link(c.event)}
              >
                {i < KEYED && <kbd>{i + 1}</kbd>}
                <span className="linking-candidate-name">{linkingEventLabel(c.event)}</span>
                <span className="quiet linking-candidate-days">
                  {c.daysAfter > 0 ? `${c.daysAfter} 日前` : c.daysAfter === 0 ? "同じ日" : "翌日"}
                </span>
              </button>
              <span className="linking-reasons">
                {c.reasons
                  .filter((r) => r.kind !== "date")
                  .map((r) => (
                    <span key={r.kind + r.text} className={`linking-reason is-${r.strength}`}>
                      {r.text}
                    </span>
                  ))}
              </span>
              {c.schedules && c.schedules.length > 0 && (
                // まとまりの行: 行（数字キー）でまとまり全体、日程のボタンでその日程に付ける（決定記録 0094）
                <span
                  className="linking-schedules"
                  role="group"
                  aria-label={`「${linkingEventLabel(c.event)}」の日程`}
                >
                  <span className="quiet">日程</span>
                  {c.schedules.map((d) => (
                    <button
                      key={d.event.id}
                      type="button"
                      className={`linking-schedule ${d.best ? "is-best" : ""}`}
                      disabled={busy || chosen.length === 0}
                      title={d.reasons.map((r) => r.text).join("、") || undefined}
                      onClick={() => link(d.event)}
                    >
                      {scheduleLabel(d.event)}
                      {d.best && d.reasons[0] && (
                        <span className="linking-schedule-reason">{d.reasons[0].text}</span>
                      )}
                    </button>
                  ))}
                </span>
              )}
              {c.usedInPost && c.subjectStatus !== "appeared" && (
                <button
                  type="button"
                  className="link-button linking-appeared"
                  disabled={busy}
                  onClick={() =>
                    run(`「${linkingEventLabel(c.event)}」の本人の出演を「出た」にしました`, () =>
                      source.setSubjectParticipation(c.statusEventId, "appeared"),
                    )
                  }
                >
                  本人の出演を「出た」にする
                </button>
              )}
            </li>
          ))}
        </ol>
        <div className="linking-actions">
          <button type="button" disabled={busy} onClick={unrelated}>
            <kbd>0</kbd> 関係ない
          </button>
          <button type="button" disabled={busy} onClick={() => setCreating((v) => !v)}>
            <Plus size={14} aria-hidden="true" /> 新しい出来事を作る
          </button>
        </div>
        {creating && (
          <QuickEvent
            initialTitle=""
            subject={data.post.title ?? ""}
            dates={postDate ? [postDate] : []}
            person={person}
            participation={{
              status: "appeared",
              reason: "本人の写真から作るため（違えば選び直してください）",
            }}
            onCancel={() => setCreating(false)}
            onCreated={(e) => {
              setCreating(false);
              link(e, true);
            }}
          />
        )}
        <EventSearch
          busy={busy}
          onPick={(e) =>
            link({
              id: e.id,
              title: e.title,
              kind: e.kind,
              startsOn: e.startsOn,
              endsOn: e.endsOn,
              datePrecision: e.datePrecision,
              parentId: e.parentId,
              parentTitle: e.parentTitle,
              part: e.part,
            })
          }
        />
      </section>
      <p className="linking-status" aria-live="polite" aria-atomic="true">
        {notice}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {outlet.history.length > 0 && (
        // 押し間違いをすぐ戻せるように（振り分けの「直近に言及なしにしたもの」と同じ考え方）
        <details className="linking-recent">
          <summary>
            直近の操作を戻す（{outlet.history.length} 件。この画面を開いている間、{HISTORY_LIMIT}{" "}
            件まで）
          </summary>
          <ul aria-label="直近の操作">
            {outlet.history.map((entry) => (
              <li key={entry.id}>
                <span>{entry.label}</span>
                <button type="button" disabled={busy} onClick={() => undoEntry(entry)}>
                  戻す
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {cover && (
        <ImageViewer images={[cover]} index={0} onMove={() => {}} onClose={() => setCover(null)} />
      )}
      {opened !== null && (
        <ImageViewer
          images={gallery}
          index={opened}
          onMove={setOpened}
          onClose={() => setOpened(null)}
        />
      )}
    </article>
  );
}
