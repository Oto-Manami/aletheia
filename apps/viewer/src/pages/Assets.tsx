// 素材の一覧（アセットの画面）: 保存した画像などを投稿の新しい順に並べ、種類・情報源・写っている人・撮影した人・
// シリーズ・出来事（日程を含む）・年月で絞る。並べ方を変えられ、条件に合う件数を出す（Issue #221）
//
// 画像は、保存した原本から作った縮めた画像を表示する（元のサイトが消えても見られる。保存した原本は保存先で開く）。
// 同じファイルの重複（記録だけの素材）は出さない。参加者だけが見られる。
// 原文（HTML）は画像のように見せられないので、ページ 1 件を 1 行にした一覧で見せる。
// 画像を押すと、その場で元の画質の画像を大きく開き、横に紐付いているもの（投稿・写っている人・出来事など）を出す。
// 動画・音声は、表紙の画像があれば縮めた画像を並べ、押すとその場で再生する（原本は API から読む）。

import {
  ExternalLink,
  FileText,
  Film,
  Globe,
  ImageOff,
  Music,
  Play,
  Search,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { type GalleryImage, ImageViewer } from "../components/MaterialGallery.tsx";
import { MediaViewer } from "../components/StoredMedia.tsx";
import { durationLabel } from "../components/SourcePreview.tsx";
import { useApp } from "../context.tsx";
import { formatBytes } from "../capture.ts";
import { eventDateLabel, formatInstant, formatPublished, MEDIA_LABELS } from "../format.ts";
import type { AssetCard, AssetFilter, AssetSort, EventSummary, RefLabel } from "../source/types.ts";
import { useLoad } from "../use-load.ts";

/** 1 回に読み込む枚数 */
const PAGE = 60;

const TYPES: { key: string; label: string }[] = [
  { key: "image", label: "画像" },
  { key: "video", label: "動画" },
  { key: "audio", label: "音声" },
  { key: "webpage", label: "原文（HTML）" },
  { key: "all", label: "すべて" },
];

/** 並べ方（既定は投稿の新しい順。URL には既定以外だけを書く） */
const SORTS: { key: AssetSort; label: string }[] = [
  { key: "published_desc", label: "投稿の新しい順" },
  { key: "published_asc", label: "投稿の古い順" },
  { key: "saved_desc", label: "保存した新しい順" },
];

/** 件数の言い方（画像 1,234 枚など） */
function countLabel(type: string, n: number): string {
  const num = n.toLocaleString("ja-JP");
  switch (type) {
    case "image":
      return `画像 ${num} 枚`;
    case "video":
      return `動画 ${num} 本`;
    case "audio":
      return `音声 ${num} 件`;
    case "webpage":
      return `原文 ${num} 件`;
    default:
      return `${num} 件`;
  }
}

/** URL の年・月（年は 4 桁、月は 1〜12。月は年と一緒のときだけ） */
function yearMonthOf(params: URLSearchParams): { year?: number; month?: number } {
  const raw = params.get("year") ?? "";
  if (!/^\d{4}$/.test(raw)) return {};
  const year = Number(raw);
  const month = Number(params.get("month"));
  return Number.isInteger(month) && month >= 1 && month <= 12 ? { year, month } : { year };
}

/** 出来事で絞る欄。選んでいれば名前と「外す」、選んでいなければ名前で探す */
function EventFilter({
  eventId,
  onChange,
}: {
  eventId: string;
  onChange: (eventId: string) => void;
}) {
  const { source } = useApp();
  const [query, setQuery] = useState("");
  // 探した言葉ごとの結果（言葉を変えたら、前の結果は出さない）
  const [found, setFound] = useState<{ query: string; items: EventSummary[] } | null>(null);
  const [label] = useLoad(
    () =>
      eventId
        ? source.labels([{ id: eventId, type: "event" }]).then((r) => r[0]?.label ?? null)
        : Promise.resolve(null),
    [source, eventId],
  );
  const q = query.trim();
  useEffect(() => {
    if (!q || eventId) return;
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
  }, [source, q, eventId]);

  if (eventId) {
    const name =
      label.status === "ready" ? (label.data ?? "（見つからない出来事）") : "読み込んでいます";
    return (
      <div className="asset-event" role="group" aria-label="出来事で絞る">
        <span className="asset-event-chosen">
          出来事: <Link to={`/events/${encodeURIComponent(eventId)}`}>{name}</Link>
          <span className="quiet">（日程を含む）</span>
        </span>
        <button
          type="button"
          className="icon-button"
          aria-label="出来事で絞るのをやめる"
          onClick={() => onChange("")}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }
  const items = found && found.query === q && q ? found.items : null;
  return (
    <div className="asset-event" role="group" aria-label="出来事で絞る">
      <label className="triage-select">
        <Search size={14} aria-hidden="true" />
        出来事
        <input
          value={query}
          placeholder="出来事の題名で探す"
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {items && items.length === 0 && <p className="quiet">見つかりません</p>}
      {items && items.length > 0 && (
        <ul className="asset-event-results" aria-label="出来事の候補">
          {items.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setQuery("");
                  onChange(e.id);
                }}
              >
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

function TypeIcon({ type }: { type: string }) {
  const props = { size: 22, "aria-hidden": true } as const;
  if (type === "video") return <Film {...props} />;
  if (type === "audio") return <Music {...props} />;
  if (type === "webpage") return <Globe {...props} />;
  if (type === "image") return <ImageOff {...props} />;
  return <FileText {...props} />;
}

function Tile({ asset, onOpen }: { asset: AssetCard; onOpen?: () => void }) {
  const { source } = useApp();
  const [broken, setBroken] = useState(false);
  // 保存した画像（縮めたもの）を読む。undefined は読んでいる途中、null は読めなかった
  // 動画は表紙の画像（variant = preview）があれば、その縮めた画像を読む
  const usesSaved =
    (asset.mediaType === "image" || (asset.mediaType === "video" && asset.hasPoster)) &&
    "assetThumbnail" in source;
  const [saved, setSaved] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!usesSaved || !source.assetThumbnail) return;
    let stopped = false;
    let release: (() => void) | undefined;
    void source.assetThumbnail(asset.id).then((thumbnail) => {
      if (stopped) return thumbnail?.release();
      release = thumbnail?.release;
      setSaved(thumbnail?.url ?? null);
    });
    return () => {
      stopped = true;
      release?.();
    };
  }, [source, asset.id, usesSaved]);
  const label = asset.postTitle?.trim() || asset.title?.trim() || "（題名なし）";
  const date = formatPublished(asset);
  const isMedia = asset.mediaType === "video" || asset.mediaType === "audio";
  const mediaLabel = asset.mediaType === "video" ? "動画" : "音声";
  // 保存した画像を先に出す。読めなかったときだけ、元のページの画像を代わりに出す
  // （読んでいる途中は、元のサイトには取りに行かない）
  const imageUrl = usesSaved ? (saved ?? (saved === null ? asset.imageUrl : null)) : asset.imageUrl;
  const loading = usesSaved && saved === undefined;
  const picture =
    imageUrl && !broken ? (
      <img src={imageUrl} alt="" loading="lazy" onError={() => setBroken(true)} />
    ) : (
      <span className="asset-tile-empty">
        <TypeIcon type={asset.mediaType} />
        <span>
          {loading
            ? "読み込んでいます"
            : asset.mediaType === "image"
              ? "画像を表示できません"
              : (MEDIA_LABELS[asset.mediaType] ?? asset.mediaType)}
        </span>
      </span>
    );
  return (
    <li className="asset-tile">
      {onOpen ? (
        // 画像は、その場で元の画質で大きく開く。動画・音声はその場で再生する（投稿へは題名から）
        <button
          type="button"
          className="asset-tile-picture asset-tile-zoom"
          aria-label={
            isMedia ? `「${label}」の${mediaLabel}を再生する` : `「${label}」の画像を大きく開く`
          }
          onClick={onOpen}
        >
          {picture}
          {isMedia && (
            <span className="asset-tile-play" aria-hidden="true">
              <Play size={14} />
              {asset.durationMs ? durationLabel(asset.durationMs) : mediaLabel}
            </span>
          )}
        </button>
      ) : asset.postId ? (
        <Link to={`/posts/${asset.postId}`} className="asset-tile-picture" aria-label={label}>
          {picture}
        </Link>
      ) : (
        <span className="asset-tile-picture">{picture}</span>
      )}
      <div className="asset-tile-meta">
        {asset.postId ? (
          <Link to={`/posts/${asset.postId}`} className="asset-tile-title">
            {label}
          </Link>
        ) : (
          <span className="asset-tile-title">{label}</span>
        )}
        <span className="quiet asset-tile-sub">
          {asset.channelName}
          {date && ` ${date}`}
        </span>
      </div>
      {asset.openUrl && (
        <a
          href={asset.openUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="icon-button asset-tile-open"
          aria-label={`「${label}」の保存した原本を開く`}
          title="保存した原本を開く"
        >
          <ExternalLink size={14} aria-hidden="true" />
        </a>
      )}
    </li>
  );
}

/** 名前を並べる（無ければ出さない） */
function Names({
  title,
  refs,
  linkOf,
}: {
  title: string;
  refs: RefLabel[];
  /** 名前から開く先（無ければ出来事だけを開く） */
  linkOf?: (r: RefLabel) => string;
}) {
  if (refs.length === 0) return null;
  return (
    <section>
      <h4>{title}</h4>
      <ul>
        {refs.map((r) => (
          <li key={r.id}>
            {linkOf || r.type === "event" ? (
              <Link to={linkOf ? linkOf(r) : `/events/${r.id}`} className="tag">
                {r.label}
              </Link>
            ) : (
              <span className="tag">{r.label}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 同じものを 1 つにする */
function unique(refs: RefLabel[]): RefLabel[] {
  return refs.filter((r, i) => refs.findIndex((x) => x.id === r.id && x.type === r.type) === i);
}

/** 画像を大きく開いたときに横に出す、紐付いているもの */
function AssetInfo({ asset }: { asset: AssetCard }) {
  const { source } = useApp();
  const [links] = useLoad(
    () => source.getAssetLinks(asset.id, asset.postId),
    [source, asset.id, asset.postId],
    [],
    `asset-links:${asset.id}:${asset.postId}`,
  );
  const title = asset.postTitle?.trim() || asset.title?.trim() || "（題名なし）";
  const date = formatPublished(asset);
  const all = links.status === "ready" ? [...links.data.asset, ...links.data.post] : [];
  const of = (pick: (l: { role: string; target: RefLabel }) => boolean) =>
    unique(all.filter(pick).map((l) => l.target));
  return (
    <>
      <section className="asset-info-post">
        <h4>投稿</h4>
        {asset.postId ? <Link to={`/posts/${asset.postId}`}>{title}</Link> : <span>{title}</span>}
        <span className="quiet">
          {asset.channelName}
          {date && ` ・ ${date}`}
        </span>
        <span className="asset-info-links">
          {asset.pageUrl && (
            <a href={asset.pageUrl} target="_blank" rel="noreferrer noopener" className="ext-link">
              元のページ <ExternalLink size={12} aria-hidden="true" />
            </a>
          )}
          {asset.openUrl && (
            <a href={asset.openUrl} target="_blank" rel="noreferrer noopener" className="ext-link">
              保存した原本 <ExternalLink size={12} aria-hidden="true" />
            </a>
          )}
        </span>
      </section>
      {links.status === "loading" && <p className="quiet">紐付きを読み込んでいます</p>}
      {links.status === "error" && (
        <p className="error" role="alert">
          紐付きを読めませんでした: {links.error.message}
        </p>
      )}
      {links.status === "ready" && (
        <>
          <Names
            title="写っている人"
            refs={of((l) => l.role === "appears" && l.target.type === "entity")}
          />
          <Names
            title="撮影した人"
            refs={of((l) => l.role === "photographer" && l.target.type === "entity")}
          />
          <Names
            title="シリーズ"
            refs={of((l) => l.role === "series" && l.target.type === "entity")}
            linkOf={(r) => `/works/${encodeURIComponent(r.id)}`}
          />
          <Names
            title="出来事"
            refs={of((l) => l.target.type === "event" || l.target.type === "event_item")}
          />
          <Names
            title="書いた人"
            refs={of((l) => l.role === "author" && l.target.type === "entity")}
          />
          <Names
            title="本文に出てくる人"
            refs={of((l) => l.role === "mentioned" && l.target.type === "entity")}
          />
          {all.length === 0 && <p className="quiet">紐付いている人・出来事はありません。</p>}
        </>
      )}
    </>
  );
}

/** 元のサイトの名前（ドメイン）。読めなければ null */
function siteOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** 原文（HTML）の 1 行。題名・情報源・日付・元のサイト・保存した日・大きさと、開くためのリンク */
function PageRow({ asset }: { asset: AssetCard }) {
  const title = asset.postTitle?.trim() || asset.title?.trim() || "（題名なし）";
  const date = formatPublished(asset);
  const site = siteOf(asset.pageUrl);
  const size = formatBytes(asset.byteSize);
  return (
    <li className="asset-page">
      <span className="asset-page-icon" aria-hidden="true">
        <Globe size={18} />
      </span>
      <span className="asset-page-main">
        {asset.postId ? (
          <Link to={`/posts/${asset.postId}`} className="asset-page-title">
            {title}
          </Link>
        ) : (
          <span className="asset-page-title">{title}</span>
        )}
        <span className="asset-page-meta">
          <span>{asset.channelName}</span>
          {date && <span>{date}</span>}
          {site && <span>{site}</span>}
        </span>
        <span className="asset-page-meta quiet">
          {asset.savedAt && <span>{formatInstant(asset.savedAt)} に保存</span>}
          {size && <span>{size}</span>}
        </span>
      </span>
      <span className="asset-page-links">
        {asset.pageUrl && (
          <a href={asset.pageUrl} target="_blank" rel="noreferrer noopener" className="ext-link">
            元のページ <ExternalLink size={12} aria-hidden="true" />
          </a>
        )}
        {asset.openUrl && (
          <a href={asset.openUrl} target="_blank" rel="noreferrer noopener" className="ext-link">
            保存した原文を開く <ExternalLink size={12} aria-hidden="true" />
          </a>
        )}
      </span>
    </li>
  );
}

export function AssetsPage() {
  const { source, viewer } = useApp();
  const [params, setParams] = useSearchParams();
  const type = TYPES.find((t) => t.key === params.get("type"))?.key ?? "image";
  const channelId = params.get("channel") ?? "";
  const personId = params.get("person") ?? "";
  const photographerId = params.get("photographer") ?? "";
  const seriesId = params.get("series") ?? "";
  const eventId = params.get("event") ?? "";
  const { year, month } = yearMonthOf(params);
  const sort = SORTS.find((x) => x.key === params.get("sort"))?.key ?? "published_desc";
  const filter: AssetFilter = {
    mediaType: type,
    sort,
    ...(channelId ? { channelId } : {}),
    ...(personId ? { personId } : {}),
    ...(photographerId ? { photographerId } : {}),
    ...(seriesId ? { seriesId } : {}),
    ...(eventId ? { eventId } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(month !== undefined ? { month } : {}),
  };
  const key = JSON.stringify([
    type,
    sort,
    channelId,
    personId,
    photographerId,
    seriesId,
    eventId,
    year,
    month,
  ]);

  const [first] = useLoad(
    () => source.listAssets(filter, { offset: 0, limit: PAGE }),
    [source, key],
    [],
    `assets:${key}`,
  );
  // 「もっと見る」で足した分（条件が変わったら捨てる）
  const [extra, setExtra] = useState<{ key: string; items: AssetCard[]; hasMore: boolean }>({
    key: "",
    items: [],
    hasMore: false,
  });
  const more = extra.key === key ? extra : { key, items: [], hasMore: false };
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 大きく開いている画像（一覧の画像の中での番号）
  const [viewing, setViewing] = useState<number | null>(null);
  // 再生している動画・音声
  const [playing, setPlaying] = useState<AssetCard | null>(null);

  const [options] = useLoad(
    async () => {
      const [channels, subjects, members, series] = await Promise.all([
        source.listChannels(),
        source.listArchiveSubjects(),
        source.listTagCandidates(),
        source.listSeries ? source.listSeries() : Promise.resolve([]),
      ]);
      const seen = new Set(subjects.map((s) => s.id));
      return {
        channels,
        people: [...subjects, ...members.filter((m) => !seen.has(m.id))],
        series,
      };
    },
    [source],
    [],
    "asset-options",
  );
  // 撮影した人・年月の選択肢（その種類の素材があるものだけ）
  const [facets] = useLoad(
    () => source.assetOptions(type),
    [source, type],
    [],
    `asset-facets:${type}`,
  );
  const photographers = facets.status === "ready" ? facets.data.photographers : [];
  const years = facets.status === "ready" ? facets.data.years : [];
  const monthsOf = years.find((y) => y.year === year)?.months ?? [];

  if (!viewer.isMember) {
    return (
      <section className="page narrow">
        <h1 className="page-title">素材</h1>
        <p>素材の一覧は、参加者として登録された人だけが見られます。</p>
      </section>
    );
  }

  const setView = (patch: {
    type?: string;
    channel?: string;
    person?: string;
    photographer?: string;
    series?: string;
    event?: string;
    year?: string;
    month?: string;
    sort?: string;
  }) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (!v || (k === "type" && v === "image") || (k === "sort" && v === "published_desc")) {
        next.delete(k);
      } else next.set(k, v);
    }
    // 年を外したら月も外す
    if (!next.get("year")) next.delete("month");
    setParams(next);
  };
  const filtered = Boolean(
    channelId || personId || photographerId || seriesId || eventId || year !== undefined,
  );
  const clearFilters = () => {
    const next = new URLSearchParams();
    if (type !== "image") next.set("type", type);
    if (sort !== "published_desc") next.set("sort", sort);
    setParams(next);
  };

  const items = first.status === "ready" ? [...first.data.items, ...more.items] : [];
  // 大きく開ける画像（読み込んだ分）。原本は API から読む。読めない窓口（デモ版）は一覧の画像で見せる
  const images = items.filter((a) => a.mediaType === "image");
  const readsOriginal = "assetOriginal" in source;
  const gallery: GalleryImage[] = images.map((a) => ({
    assetId: a.id,
    fileAssetId: readsOriginal ? a.id : null,
    postTitle: a.postTitle?.trim() || a.title?.trim() || "（題名なし）",
    ...(!readsOriginal && a.imageUrl ? { previewUrl: a.imageUrl } : {}),
  }));
  const hasMore =
    first.status === "ready" && (more.items.length > 0 ? more.hasMore : first.data.hasMore);

  const loadMore = () => {
    setLoadingMore(true);
    setError(null);
    source
      .listAssets(filter, { offset: items.length, limit: PAGE })
      .then((r) => setExtra({ key, items: [...more.items, ...r.items], hasMore: r.hasMore }))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoadingMore(false));
  };

  return (
    <section className="page wide">
      <div className="page-head">
        <h1 className="page-title">素材</h1>
        <p className="page-sub">
          承認して保存した画像・動画・ページです。既定では投稿の日付の新しい順に並びます。題名を押すと投稿を開きます。
        </p>
      </div>

      <div className="triage-toolbar">
        <div className="triage-views">
          <div className="tabs" role="tablist" aria-label="種類">
            {TYPES.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={type === t.key}
                className="tab"
                onClick={() => setView({ type: t.key })}
              >
                {t.label}
              </button>
            ))}
          </div>
          <span className="triage-select">
            <label htmlFor="assets-sort">並び</label>
            <select
              id="assets-sort"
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
            <label htmlFor="assets-channel">情報源</label>
            <select
              id="assets-channel"
              value={channelId}
              onChange={(e) => setView({ channel: e.target.value })}
            >
              <option value="">すべての情報源</option>
              {options.status === "ready" &&
                options.data.channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </span>
          {options.status === "ready" && options.data.series.length > 0 && (
            <span className="triage-select">
              <label htmlFor="assets-series">シリーズ</label>
              <select
                id="assets-series"
                value={seriesId}
                onChange={(e) => setView({ series: e.target.value })}
              >
                <option value="">指定しない</option>
                {options.data.series.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </span>
          )}
          <span className="triage-select">
            <label htmlFor="assets-person">写っている人</label>
            <select
              id="assets-person"
              value={personId}
              onChange={(e) => setView({ person: e.target.value })}
            >
              <option value="">指定しない</option>
              {options.status === "ready" &&
                options.data.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
            </select>
          </span>
          {(photographers.length > 0 || photographerId) && (
            <span className="triage-select">
              <label htmlFor="assets-photographer">撮影した人</label>
              <select
                id="assets-photographer"
                value={photographerId}
                onChange={(e) => setView({ photographer: e.target.value })}
              >
                <option value="">指定しない</option>
                {photographerId && !photographers.some((p) => p.id === photographerId) && (
                  <option value={photographerId}>（選んでいる人）</option>
                )}
                {photographers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </span>
          )}
          <span className="triage-select">
            <label htmlFor="assets-year">年</label>
            <select
              id="assets-year"
              value={year ?? ""}
              onChange={(e) => setView({ year: e.target.value, month: "" })}
            >
              <option value="">指定しない</option>
              {year !== undefined && !years.some((y) => y.year === year) && (
                <option value={year}>{year} 年</option>
              )}
              {years.map((y) => (
                <option key={y.year} value={y.year}>
                  {y.year} 年
                </option>
              ))}
            </select>
          </span>
          <span className="triage-select">
            <label htmlFor="assets-month">月</label>
            <select
              id="assets-month"
              value={month ?? ""}
              disabled={year === undefined}
              onChange={(e) => setView({ month: e.target.value })}
            >
              <option value="">指定しない</option>
              {month !== undefined && !monthsOf.includes(month) && (
                <option value={month}>{month} 月</option>
              )}
              {monthsOf.map((m) => (
                <option key={m} value={m}>
                  {m} 月
                </option>
              ))}
            </select>
          </span>
        </div>
      </div>
      <EventFilter eventId={eventId} onChange={(id) => setView({ event: id })} />
      {first.status === "ready" && (
        <p className="quiet asset-count" role="status">
          {countLabel(type, first.data.total)}
          {filtered && (
            <>
              {"（絞り込んでいます） "}
              <button type="button" className="link-button" onClick={clearFilters}>
                絞り込みを外す
              </button>
            </>
          )}
        </p>
      )}

      {first.status === "loading" && <p className="quiet">読み込んでいます</p>}
      {first.status === "error" && (
        <p className="error" role="alert">
          一覧を読めませんでした: {first.error.message}
        </p>
      )}
      {first.status === "ready" && items.length === 0 && (
        <p className="quiet">
          {filtered || type !== "image"
            ? "条件に合う素材はありません。絞り込みを外すと、ほかのものが見られます。"
            : "まだ保存した画像はありません。承認すると、ここに並びます。"}
        </p>
      )}
      {items.length > 0 &&
        (type === "webpage" ? (
          <ul className="panel asset-pages" aria-label="素材">
            {items.map((a) => (
              <PageRow key={a.id} asset={a} />
            ))}
          </ul>
        ) : (
          <ul className="asset-grid" aria-label="素材">
            {items.map((a) => {
              const at = images.findIndex((x) => x.id === a.id);
              const playable =
                (a.mediaType === "video" || a.mediaType === "audio") && "assetMedia" in source;
              return (
                <Tile
                  key={a.id}
                  asset={a}
                  {...(at >= 0
                    ? { onOpen: () => setViewing(at) }
                    : playable
                      ? { onOpen: () => setPlaying(a) }
                      : {})}
                />
              );
            })}
          </ul>
        ))}
      {viewing !== null && images[viewing] && (
        <ImageViewer
          images={gallery}
          index={viewing}
          onMove={setViewing}
          onClose={() => setViewing(null)}
          aside={(_image, i) => <AssetInfo asset={images[i]!} />}
        />
      )}
      {playing && (
        <MediaViewer
          media={{
            assetId: playing.id,
            mediaType: playing.mediaType === "audio" ? "audio" : "video",
            durationMs: playing.durationMs,
            byteSize: playing.byteSize,
            hasPoster: playing.hasPoster,
            openUrl: playing.openUrl,
          }}
          title={playing.postTitle?.trim() || playing.title?.trim() || "（題名なし）"}
          onClose={() => setPlaying(null)}
          aside={<AssetInfo asset={playing} />}
        />
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {hasMore && (
        <button
          type="button"
          className="button asset-more"
          disabled={loadingMore}
          onClick={loadMore}
        >
          {loadingMore ? "読み込んでいます" : "もっと見る"}
        </button>
      )}
    </section>
  );
}
