import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useApp } from "../context.tsx";
import { formatInstant, formatDate, TEXT_TYPE_LABELS } from "../format.ts";
import { useLoad } from "../use-load.ts";

function formatHitDate(value: string | null): string | null {
  if (!value) return null;
  return value.length > 10 ? formatInstant(value) : formatDate(value, "day");
}

export function SearchPage() {
  const { source } = useApp();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const [input, setInput] = useState(query);
  const [hits] = useLoad(() => source.search(query), [source, query], [], `search:${query}`);
  // 投稿の題名（SNS ならアカウント名を含む）でも探す（Issue #66）
  const [titles] = useLoad(
    () => source.searchPostTitles(query),
    [source, query],
    [],
    `search-titles:${query}`,
  );
  const titleHits = titles.status === "ready" ? titles.data : [];

  return (
    <section className="page">
      <div className="page-head">
        <h1 className="page-title">検索</h1>
        <p className="page-sub">
          投稿の題名（アカウント名）と、本文・キャプション・誌面の文字・書き起こしから探します
        </p>
      </div>
      <form
        className="search-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setParams(input.trim() ? { q: input.trim() } : {});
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
      {query && hits.status === "loading" && <p className="quiet">探しています</p>}
      {query && hits.status === "error" && (
        <p className="error" role="alert">
          探せませんでした: {hits.error.message}
        </p>
      )}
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
      {query && hits.status === "ready" && (
        <>
          <p className="result-count">
            「{query}」 本文などに {hits.data.length} 件
          </p>
          {hits.data.length === 0 && titleHits.length === 0 && (
            <p className="empty">
              見つかりませんでした。言葉を短くするか、別の言い方で探してください。
            </p>
          )}
          <ol className="panel hits">
            {hits.data.map((h) => (
              <li key={`${h.assetId}:${h.textType}`} className="hit">
                <p
                  className="words hit-snippet"
                  // データベース（PGroonga）が作った、一致した部分だけを囲んだ HTML
                  dangerouslySetInnerHTML={{ __html: h.snippetHtml }}
                />
                <p className="hit-meta">
                  {h.postId ? (
                    <Link to={`/posts/${h.postId}`}>{h.postTitle ?? "（題名なし）"}</Link>
                  ) : (
                    <span>（投稿に属さない素材）</span>
                  )}
                  <span className="sep" aria-hidden="true" />
                  {h.channelName}
                  {formatHitDate(h.date) && (
                    <>
                      <span className="sep" aria-hidden="true" />
                      {formatHitDate(h.date)}
                    </>
                  )}
                  <span className="sep" aria-hidden="true" />
                  {TEXT_TYPE_LABELS[h.textType] ?? h.textType}
                </p>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
