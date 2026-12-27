// 画像で探す（逆引き 段階 1。設計書 ユースケース UC-15・決定記録 0069。Issue #226）
//
// 見かけた画像を選ぶ・落とす・貼り付けると、見た目が似た保存済みの画像を近い順に並べ、投稿・日付・出来事へ
// 移れるようにする。見た目のハッシュは API が計算し、渡した画像は保存しない。参加者だけが使える。

import { ImagePlus, ImageOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { BackLink } from "../components/BackLink.tsx";
import { useImage } from "../components/MaterialGallery.tsx";
import { useApp } from "../context.tsx";
import { formatDate, formatPublished } from "../format.ts";
import type { ImageLookupMatch } from "../source/types.ts";

type Lookup =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; matches: ImageLookupMatch[] }
  | { status: "error"; message: string };

/** 違いの度合いを言葉で（0 が同じ見た目。64 ビットのうち違うビットの数） */
function closeness(distance: number): string {
  if (distance === 0) return "同じ見た目";
  if (distance <= 4) return "とても近い";
  return "似ている";
}

function MatchRow({ match }: { match: ImageLookupMatch }) {
  const title = match.postTitle?.trim() || "（題名なし）";
  const url = useImage(
    { assetId: match.assetId, fileAssetId: match.assetId, postTitle: title },
    "thumbnail",
  );
  const date = formatPublished(match);
  return (
    <li className="image-lookup-match">
      <span className="image-lookup-thumb">
        {url ? (
          <img src={url} alt="" loading="lazy" />
        ) : (
          <span className="quiet">
            {url === undefined ? "読み込み中" : <ImageOff size={16} aria-label="表示できません" />}
          </span>
        )}
      </span>
      <span className="image-lookup-info">
        {match.postId ? (
          <Link to={`/posts/${match.postId}`} className="image-lookup-title">
            {title}
          </Link>
        ) : (
          <span className="image-lookup-title">{title}</span>
        )}
        <span className="quiet">{[match.channelName, date].filter(Boolean).join("　")}</span>
        {match.events.length > 0 && (
          <span className="image-lookup-events">
            {match.events.map((e) => (
              <Link key={e.id} to={`/events/${e.id}`} className="tag">
                {e.parentTitle ? `${e.parentTitle} ${e.title}` : e.title}
                {e.startsOn && `（${formatDate(e.startsOn, "day")}）`}
              </Link>
            ))}
          </span>
        )}
      </span>
      <span className={`image-lookup-closeness ${match.distance === 0 ? "is-same" : ""}`}>
        {closeness(match.distance)}
        <span className="quiet">（違い {match.distance}）</span>
      </span>
    </li>
  );
}

export function ImageSearchPage() {
  const { source, viewer } = useApp();
  const [picked, setPicked] = useState<{ url: string; name: string } | null>(null);
  const [lookup, setLookup] = useState<Lookup>({ status: "idle" });
  const [dragging, setDragging] = useState(false);
  // 最後に渡した画像だけの結果を出す（続けて渡したとき、前の結果で上書きしない）
  const turn = useRef(0);

  const run = (file: Blob, name: string) => {
    if (!source.lookupImage) return;
    if (!file.type.startsWith("image/")) {
      setLookup({ status: "error", message: "画像のファイルを選んでください" });
      return;
    }
    const mine = ++turn.current;
    setPicked({ url: URL.createObjectURL(file), name });
    setLookup({ status: "loading" });
    source
      .lookupImage(file)
      .then((matches) => {
        if (turn.current === mine) setLookup({ status: "done", matches });
      })
      .catch((e: unknown) => {
        if (turn.current === mine) {
          setLookup({ status: "error", message: e instanceof Error ? e.message : String(e) });
        }
      });
  };

  // 見せている画像を替えたら、前の画像の URL を手放す
  useEffect(() => {
    const url = picked?.url;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [picked]);

  // 画面のどこででも、貼り付け（Ctrl+V・⌘V）で渡せる
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.items ?? [])]
        .find((i) => i.kind === "file" && i.type.startsWith("image/"))
        ?.getAsFile();
      if (!file) return;
      e.preventDefault();
      runRef.current(file, "貼り付けた画像");
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  if (!viewer.isMember) {
    return (
      <section className="page narrow">
        <h1 className="page-title">画像で探す</h1>
        <p>画像で探す画面は、参加者として登録された人だけが使えます。</p>
      </section>
    );
  }

  return (
    <section className="page">
      <BackLink to="/search">検索に戻る</BackLink>
      <div className="page-head">
        <h1 className="page-title">画像で探す</h1>
        <p className="page-sub">
          見かけた画像を選ぶか、ここに落とすか、貼り付けると、アーカイブに入っている見た目が似た画像を探します。渡した画像は保存しません。
        </p>
      </div>
      {!source.lookupImage ? (
        <p className="empty">この版（デモ版）では、画像で探せません。</p>
      ) : (
        <>
          <label
            className={`image-drop ${dragging ? "is-dragging" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const file = e.dataTransfer.files[0];
              if (file) run(file, file.name);
            }}
          >
            <input
              type="file"
              accept="image/*"
              className="visually-hidden"
              aria-label="探す画像を選ぶ"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) run(file, file.name);
                e.target.value = "";
              }}
            />
            <ImagePlus size={20} aria-hidden="true" />
            <span>画像を選ぶ・ここに落とす・貼り付ける</span>
          </label>

          {picked && (
            <figure className="image-lookup-picked">
              <img src={picked.url} alt="渡した画像" />
              <figcaption className="quiet">{picked.name}</figcaption>
            </figure>
          )}
          {lookup.status === "loading" && <p className="quiet">探しています</p>}
          {lookup.status === "error" && (
            <p className="error" role="alert">
              探せませんでした: {lookup.message}
            </p>
          )}
          {lookup.status === "done" &&
            (lookup.matches.length === 0 ? (
              <p className="empty" role="status">
                アーカイブには入っていません（見た目が似た画像も見つかりませんでした）。大きく切り抜いた画像は、見つからないことがあります。
              </p>
            ) : (
              <section aria-label="見た目が似た画像">
                <h2 className="column-title" role="status">
                  見た目が似た画像 {lookup.matches.length} 件
                </h2>
                <ol className="panel image-lookup-matches">
                  {lookup.matches.map((m) => (
                    <MatchRow key={m.assetId} match={m} />
                  ))}
                </ol>
              </section>
            ))}
        </>
      )}
    </section>
  );
}
