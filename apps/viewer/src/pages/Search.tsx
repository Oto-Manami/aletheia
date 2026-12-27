// 検索: 名前（出来事・作品・人物・楽曲）、投稿の題名（アカウント名）、本文・キャプション・誌面の文字・書き起こしから探す
//
// 本文などは、書いた人・情報源の種類・期間（投稿の日付。JST）で絞り、当てはまる順・新しい順・古い順に並べ、
// 続きを読める（Issue #220）。条件は URL に残す（q・sort・author・kind・from・to。既定のものは書かない）

import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useApp } from "../context.tsx";
import {
  CHANNEL_KIND_LABELS,
  eventDateLabel,
  formatDate,
  formatInstant,
  TEXT_TYPE_LABELS,
} from "../format.ts";
import type {
  NameHits,
  RefLabel,
  SearchHit,
  TextSearchOptions,
  TextSearchSort,
} from "../source/types.ts";
import { useLoad } from "../use-load.ts";

/** 1 回に読む本文などの件数 */
const PAGE = 50;

const SORTS: { key: TextSearchSort; label: string }[] = [
  { key: "score", label: "当てはまる順" },
  { key: "newest", label: "新しい順" },
  { key: "oldest", label: "古い順" },
];

function formatHitDate(value: string | null, precision?: string | null): string | null {
  if (!value) return null;
  return value.length > 10 ? formatInstant(value) : formatDate(value, precision ?? "day");
}

/** URL の日付（YYYY-MM-DD のときだけ使う） */
function dateParam(value: string | null): string | undefined {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

/** 名前が当てはまるもの（出来事・人物・作品・楽曲を、種類ごとに数件） */
function NameResults({ query, hits }: { query: string; hits: NameHits }) {
  const q = encodeURIComponent(query);
  const refs = (items: RefLabel[], path: string) =>
    items.map((r) => ({ id: r.id, to: `/${path}/${r.id}`, label: r.label, sub: null }));
  const groups = [
    {
      key: "events",
      title: "出来事",
      total: hits.events.total,
      more: `/events?q=${q}`,
      items: hits.events.items.map((e) => ({
        id: e.id,
        to: `/events/${e.id}`,
        label: e.title,
        // 日程は、まとまりの名前を添える（題名にまとまりの名前を含まないことがある）
        sub: e.parentTitle
          ? `${eventDateLabel(e.startsOn, e.endsOn, e.datePrecision)}（${e.parentTitle} の日程）`
          : eventDateLabel(e.startsOn, e.endsOn, e.datePrecision),
      })),
    },
    {
      key: "people",
      title: "人物",
      total: hits.people.total,
      more: `/people?q=${q}`,
      items: refs(hits.people.items, "people"),
    },
    {
      key: "works",
      title: "作品",
      total: hits.works.total,
      more: `/works?q=${q}`,
      items: refs(hits.works.items, "works"),
    },
    {
      key: "songs",
      title: "楽曲",
      total: hits.songs.total,
      more: null,
      items: refs(hits.songs.items, "songs"),
    },
  ].filter((g) => g.items.length > 0);
  if (groups.length === 0) return null;
  return (
    <section className="search-names" aria-label="名前が当てはまるもの">
      <h2 className="column-title">名前が当てはまるもの</h2>
      <div className="search-name-groups">
        {groups.map((g) => (
          <div key={g.key} className="panel search-name-group" role="group" aria-label={g.title}>
            <h3>
              {g.title}
              <span className="quiet"> {g.total.toLocaleString("ja-JP")} 件</span>
            </h3>
            <ul>
              {g.items.map((i) => (
                <li key={i.id}>
                  <Link to={i.to}>{i.label}</Link>
                  {i.sub && <span className="quiet"> {i.sub}</span>}
                </li>
              ))}
            </ul>
            {g.more && g.total > g.items.length && (
              <Link to={g.more} className="search-name-more">
                {g.title}の一覧で、ほかの {(g.total - g.items.length).toLocaleString("ja-JP")}{" "}
                件も見る
              </Link>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** 本文などの 1 件 */
function TextHit({ hit }: { hit: SearchHit }) {
  const date = formatHitDate(hit.date, hit.datePrecision);
  return (
    <li className="hit">
      <p
        className="words hit-snippet"
        // データベース（PGroonga）が作った、一致した部分だけを囲んだ HTML
        dangerouslySetInnerHTML={{ __html: hit.snippetHtml }}
      />
      <p className="hit-meta">
        {hit.postId ? (
          <Link to={`/posts/${hit.postId}`}>{hit.postTitle ?? "（題名なし）"}</Link>
        ) : (
          <span>（投稿に属さない素材）</span>
        )}
        <span className="sep" aria-hidden="true" />
        {hit.channelName}
        {date && (
          <>
            <span className="sep" aria-hidden="true" />
            {date}
          </>
        )}
        <span className="sep" aria-hidden="true" />
        {TEXT_TYPE_LABELS[hit.textType] ?? hit.textType}
      </p>
    </li>
  );
}

export function SearchPage() {
  const { source } = useApp();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const sort = SORTS.find((x) => x.key === params.get("sort"))?.key ?? "score";
  const authorId = params.get("author") ?? "";
  const channelKind = params.get("kind") ?? "";
  const from = dateParam(params.get("from"));
  const to = dateParam(params.get("to"));
  const options: TextSearchOptions = {
    sort,
    ...(authorId ? { authorId } : {}),
    ...(channelKind ? { channelKind } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
  const key = JSON.stringify([query, sort, authorId, channelKind, from, to]);
  const filtered = Boolean(authorId || channelKind || from || to);

  const [input, setInput] = useState(query);
  const [hits] = useLoad(
    () => source.search(query, options, { offset: 0, limit: PAGE }),
    [source, key],
    [],
    `search:${key}`,
  );
  // 投稿の題名（SNS ならアカウント名を含む）でも探す（Issue #66）
  const [titles] = useLoad(
    () => source.searchPostTitles(query),
    [source, query],
    [],
    `search-titles:${query}`,
  );
  const titleHits = titles.status === "ready" ? titles.data : [];
  // 出来事・人物・作品・楽曲の名前でも探す（Issue #220）
  const [names] = useLoad(
    () => source.searchNames(query),
    [source, query],
    [],
    `search-names:${query}`,
  );
  const nameCount =
    names.status === "ready"
      ? names.data.events.total +
        names.data.people.total +
        names.data.works.total +
        names.data.songs.total
      : 0;
  // 書いた人の選択肢（蓄積対象の人物を先に、ほかのメンバー）
  const [authors] = useLoad(
    async () => {
      const [subjects, members] = await Promise.all([
        source.listArchiveSubjects(),
        source.listTagCandidates(),
      ]);
      const seen = new Set(subjects.map((s) => s.id));
      return [...subjects, ...members.filter((m) => !seen.has(m.id))];
    },
    [source],
    [],
    "search-authors",
  );

  // 「続きを読む」で足した分（条件が変わったら捨てる）
  const [extra, setExtra] = useState<{ key: string; items: SearchHit[] }>({ key: "", items: [] });
  const more = extra.key === key ? extra.items : [];
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const items = hits.status === "ready" ? [...hits.data.items, ...more] : [];
  const total = hits.status === "ready" ? hits.data.total : 0;
  const loadMore = () => {
    setLoadingMore(true);
    setMoreError(null);
    source
      .search(query, options, { offset: items.length, limit: PAGE })
      .then((r) => setExtra({ key, items: [...more, ...r.items] }))
      .catch((e: unknown) => setMoreError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoadingMore(false));
  };

  /** URL の条件を変える（空・既定のものは書かない） */
  const setView = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (!v || (k === "sort" && v === "score")) next.delete(k);
      else next.set(k, v);
    }
    setParams(next);
  };

  return (
    <section className="page">
      <div className="page-head">
        <h1 className="page-title">検索</h1>
        <p className="page-sub">
          出来事・人物・作品・楽曲の名前、投稿の題名（アカウント名）、本文・キャプション・誌面の文字・書き起こしから探します
        </p>
      </div>
      <form
        className="search-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          // 言葉を変えても、本文の絞り込みと並べ方はそのまま
          setView({ q: input.trim() });
        }}
      >
        <label htmlFor="search-q" className="visually-hidden">
          探す言葉
        </label>
        <input
          id="search-q"
          type="search"
          className="search-input"
          placeholder="言葉の一部を入力"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button type="submit" className="button primary">
          検索
        </button>
      </form>
      <p className="search-alt">
        <Link to="/search/image">画像を渡して探す</Link>（見かけた画像がアーカイブに入っているか）
      </p>

      {!query && (
        <p className="empty">覚えている言葉の一部で探せます。全角・半角の違いは区別しません。</p>
      )}
      {query && names.status === "ready" && <NameResults query={query} hits={names.data} />}
      {query && titleHits.length > 0 && (
        <section className="search-titles" aria-label="題名が当てはまる投稿">
          <h2 className="column-title">題名が当てはまる投稿 {titleHits.length} 件</h2>
          <ol className="panel hits">
            {titleHits.map((t) => (
              <li key={t.postId} className="hit">
                <p className="hit-meta">
                  <Link to={`/posts/${t.postId}`}>{t.title}</Link>
                  <span className="sep" aria-hidden="true" />
                  {t.channelName}
                  {formatHitDate(t.date) && (
                    <>
                      <span className="sep" aria-hidden="true" />
                      {formatHitDate(t.date)}
                    </>
                  )}
                </p>
              </li>
            ))}
          </ol>
        </section>
      )}
      {query && (
        <section className="search-texts" aria-label="本文などに当てはまるもの">
          <div className="triage-views search-filters" role="group" aria-label="本文などの絞り込み">
            <span className="triage-select">
              <label htmlFor="search-sort">並び</label>
              <select
                id="search-sort"
                value={sort}
                onChange={(e) => setView({ sort: e.target.value })}
              >
                {SORTS.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </select>
            </span>
            <span className="triage-select">
              <label htmlFor="search-author">書いた人</label>
              <select
                id="search-author"
                value={authorId}
                onChange={(e) => setView({ author: e.target.value })}
              >
                <option value="">指定しない</option>
                {authorId &&
                  authors.status === "ready" &&
                  !authors.data.some((a) => a.id === authorId) && (
                    <option value={authorId}>（選んでいる人）</option>
                  )}
                {authors.status === "ready" &&
                  authors.data.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
              </select>
            </span>
            <span className="triage-select">
              <label htmlFor="search-kind">情報源の種類</label>
              <select
                id="search-kind"
                value={channelKind}
                onChange={(e) => setView({ kind: e.target.value })}
              >
                <option value="">すべて</option>
                {Object.entries(CHANNEL_KIND_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </span>
            <span className="triage-select">
              <label htmlFor="search-from">期間</label>
              <input
                id="search-from"
                type="date"
                aria-label="期間の始め"
                value={from ?? ""}
                onChange={(e) => setView({ from: e.target.value })}
              />
              〜
              <input
                type="date"
                aria-label="期間の終わり"
                value={to ?? ""}
                onChange={(e) => setView({ to: e.target.value })}
              />
            </span>
            {filtered && (
              <button
                type="button"
                className="link-button"
                onClick={() => setView({ author: "", kind: "", from: "", to: "" })}
              >
                絞り込みを外す
              </button>
            )}
          </div>
          {hits.status === "loading" && <p className="quiet">探しています</p>}
          {hits.status === "error" && (
            <p className="error" role="alert">
              探せませんでした: {hits.error.message}
            </p>
          )}
          {hits.status === "ready" && (
            <>
              <p className="result-count">
                「{query}」 本文などに {total.toLocaleString("ja-JP")} 件
                {filtered && "（絞り込んでいます）"}
              </p>
              {total === 0 && filtered && (
                <p className="empty">
                  条件に合う本文などはありません。絞り込みを外すと、ほかのものが見られます。
                </p>
              )}
              {total === 0 && !filtered && titleHits.length === 0 && nameCount === 0 && (
                <p className="empty">
                  見つかりませんでした。言葉を短くするか、別の言い方で探してください。
                </p>
              )}
              {items.length > 0 && (
                <ol className="panel hits">
                  {items.map((h) => (
                    <TextHit key={`${h.assetId}:${h.textType}`} hit={h} />
                  ))}
                </ol>
              )}
              {moreError && (
                <p className="error" role="alert">
                  続きを読めませんでした: {moreError}
                </p>
              )}
              {items.length < total && (
                <button
                  type="button"
                  className="button search-more"
                  disabled={loadingMore}
                  onClick={loadMore}
                >
                  {loadingMore
                    ? "読み込んでいます"
                    : `続きを読む（残り ${(total - items.length).toLocaleString("ja-JP")} 件）`}
                </button>
              )}
            </>
          )}
        </section>
      )}
    </section>
  );
}
