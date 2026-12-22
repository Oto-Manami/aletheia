// 出来事の表示の画面。開いたときは中身を見せ、直すときは「編集」から編集の画面（EventEditPage）に移る
//
// 並び: 題名と日付 → 記事（まとまりだけ。決定記録 0058） → 紐付いた画像（アセットの画面と同じ形のタイル。
// 押すと原本を開く） → 出典の記事 → 日程とセットリスト（日程はこの画面の中で開く。決定記録 0060）

import { ExternalLink, Link2, Pencil } from "lucide-react";
import { useState } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router";
import { BackLink } from "../components/BackLink.tsx";
import { EventArticleSection } from "../components/EventArticle.tsx";
import { EventSetlistsSection } from "../components/EventSetlists.tsx";
import { type GalleryImage, GalleryGrid, ImageViewer } from "../components/MaterialGallery.tsx";
import { StoredMedia } from "../components/StoredMedia.tsx";
import { useApp } from "../context.tsx";
import {
  EVENT_KIND_LABELS,
  EVENT_KIND_SHORT,
  eventDateLabel,
  formatPublished,
  jstTime,
} from "../format.ts";
import type { EventDetail, EventMaterial } from "../source/types.ts";
import { useLoad } from "../use-load.ts";
import { listSearch } from "./Events.tsx";
import { useLayout } from "./Layout.tsx";

/** 日付と時刻（時刻が分かれば付ける） */
function whenOf(d: {
  startsOn: string | null;
  endsOn: string | null;
  datePrecision: string | null;
  startsAt: string | null;
  endsAt?: string | null;
}): string {
  const date = eventDateLabel(d.startsOn, d.endsOn, d.datePrecision);
  const start = jstTime(d.startsAt);
  const end = jstTime(d.endsAt ?? null);
  if (!start) return date;
  return `${date} ${start}${end ? `〜${end}` : ""}`;
}

export function EventViewPage() {
  const { id = "" } = useParams();
  const { source } = useApp();
  const layout = useLayout();
  // 編集の画面で直したり素材を紐付けたりしたら、裏で読み直す
  const [loaded] = useLoad(
    () => source.getEvent(id),
    [source, id],
    [layout.version],
    `event:${id}`,
  );
  const location = useLocation();
  const notice = (location.state as { notice?: string } | null)?.notice ?? null;

  if (loaded.status === "loading") return <p className="quiet">読み込んでいます</p>;
  if (loaded.status === "error") {
    return (
      <p className="error" role="alert">
        出来事を読めませんでした: {loaded.error.message}
      </p>
    );
  }
  // 日程は専用の画面を持たず、まとまりの画面で開く（決定記録 0060）
  if (loaded.data.parentId && loaded.data.parentKind) {
    return (
      <Navigate
        to={`/events/${loaded.data.parentId}?schedule=${encodeURIComponent(loaded.data.id)}`}
        replace
      />
    );
  }
  return (
    <>
      {notice && (
        <p className="notice event-notice" role="status">
          {notice}
        </p>
      )}
      <EventView key={id} detail={loaded.data} />
    </>
  );
}

/** 写真を撮る場になる出来事か（公式発表・受賞は、紐付けの候補にならない） */
function isOccasion(detail: EventDetail): boolean {
  return detail.kind !== "announcement" && detail.kind !== "recognition";
}

/** 出来事の画面に出す素材（日程に紐付いたものは、その日程の名前を添える） */
type Shown = EventMaterial & { scheduleId: string | null; scheduleLabel: string | null };

function EventView({ detail }: { detail: EventDetail }) {
  const { viewer } = useApp();
  const [params] = useSearchParams();
  const [viewing, setViewing] = useState<number | null>(null);
  const search = listSearch(params);

  // 日程（まとまりの各日・各部）に紐付いた素材も、まとまりの画面でまとめて見せる（日程の名前を添える）
  const scheduleLabel = (id: string) => {
    const c = detail.children.find((x) => x.id === id);
    if (!c) return "日程";
    return (
      [eventDateLabel(c.startsOn, c.endsOn, c.datePrecision), c.part].filter(Boolean).join(" ") ||
      c.title
    );
  };
  const all: Shown[] = [
    ...detail.materials.map((m) => ({ ...m, scheduleId: null, scheduleLabel: null })),
    ...(detail.scheduleMaterials ?? []).map((m) => ({
      ...m,
      scheduleId: m.eventId,
      scheduleLabel: scheduleLabel(m.eventId),
    })),
  ];
  // 本編（part_of。出来事そのものの映像・誌面など。決定記録 0083）は、いちばん上に大きく出す。無ければ出さない
  const main = all.filter((m) => m.role === "part_of");
  const others = all.filter((m) => m.role !== "part_of");
  const imagesOf = (m: Shown): GalleryImage[] => {
    const title = m.title?.trim() || "（題名なし）";
    const caption = [m.scheduleLabel, m.channelName, formatPublished(m)]
      .filter(Boolean)
      .join(" ・ ");
    return m.images.map((image) => ({ ...image, postTitle: title, caption }));
  };
  // 本編以外の画像は、まとまり全体 → 日程の順に分けて並べる（日程の素材が無ければ分けない）
  const groups = [
    { key: "whole", label: "全体", items: others.filter((m) => m.scheduleId === null) },
    ...detail.children.map((c) => ({
      key: c.id,
      label: scheduleLabel(c.id),
      items: others.filter((m) => m.scheduleId === c.id),
    })),
  ]
    .map((g) => ({ ...g, images: g.items.flatMap(imagesOf) }))
    .filter((g) => g.images.length > 0);
  const grouped = groups.some((g) => g.key !== "whole");
  // 大きく開く画像の並び（本編の画像を先に、その後にほかの素材の画像）
  const mainImages = main.flatMap(imagesOf);
  const otherImages = groups.flatMap((g) => g.images);
  const gallery: GalleryImage[] = [...mainImages, ...otherImages];
  const otherMedia = others.flatMap((m) =>
    m.media.map((media) => ({
      media,
      title: m.title?.trim() || "（題名なし）",
      scheduleLabel: m.scheduleLabel,
    })),
  );
  // 素材として紐付いていない出典の URL（素材の URL と同じものは、出典の記事の方に出す）
  const materialUrls = new Set(all.flatMap((m) => (m.url ? [m.url] : [])));
  const otherSources = detail.sources.filter((s) => !materialUrls.has(s.url));
  const isSchedule = Boolean(detail.parentId);

  return (
    <article className="panel panel-pad event-view" aria-labelledby="event-view-title">
      <header className="event-view-head">
        <div className="event-view-nav">
          <BackLink list to={{ pathname: "/events", search }}>
            一覧に戻る
          </BackLink>
          {detail.workId && (
            // 番組の回・雑誌の号は、作品の画面にまとまっている（レギュラーの回は出来事の一覧に出ない。決定記録 0071）
            <BackLink to={`/works/${detail.workId}`}>{detail.workName ?? "作品"}</BackLink>
          )}
          {viewer.canWork && (
            <Link className="button" to={{ pathname: `/events/${detail.id}/edit`, search }}>
              <Pencil size={14} aria-hidden="true" />
              編集
            </Link>
          )}
          {viewer.canWork && isOccasion(detail) && (
            // 出来事の付いていない画像のうち、この出来事が候補に出るもの（決定記録 0092）
            <Link className="button" to={{ pathname: "/linking", search: `?event=${detail.id}` }}>
              <Link2 size={14} aria-hidden="true" />
              写真の候補
            </Link>
          )}
        </div>
        {isSchedule && (
          <Link
            className="event-schedule-of"
            to={{ pathname: `/events/${detail.parentId}`, search }}
          >
            「{detail.parentTitle ?? "（題名なし）"}」{detail.parentKind ? "の日程" : ""}
          </Link>
        )}
        <h2 id="event-view-title" className="event-view-title">
          {detail.title || "（題名なし）"}
        </h2>
        <p className="event-view-when">{whenOf(detail)}</p>
        <p className="event-view-meta">
          <span className="tag">
            {EVENT_KIND_LABELS[detail.kind] ?? EVENT_KIND_SHORT[detail.kind] ?? detail.kind}
          </span>
          {detail.part && <span>{detail.part}</span>}
          {detail.workName &&
            (detail.workId ? (
              <Link to={`/works/${detail.workId}`}>{detail.workName}</Link>
            ) : (
              <span>{detail.workName}</span>
            ))}
          {detail.venueName && <span>{detail.venueName}</span>}
          {detail.classification === "private" && <span className="tag tag-private">非公開</span>}
        </p>
      </header>

      {main.length > 0 && (
        <section className="event-view-section event-main" aria-labelledby="event-view-main">
          <h3 id="event-view-main">本編</h3>
          {main.map((m, i) => {
            const title = m.title?.trim() || "（題名なし）";
            const date = formatPublished(m);
            // この素材の画像が、大きく開く画像の並びの何枚目から始まるか
            const offset = main.slice(0, i).reduce((n, x) => n + x.images.length, 0);
            return (
              <div
                key={`${m.scheduleId ?? ""}-${m.postId ?? m.url ?? ""}-${i}`}
                className="event-main-item"
              >
                <p className="event-main-title">
                  {m.scheduleLabel && <span className="tag">{m.scheduleLabel}</span>}
                  {m.postId ? <Link to={`/posts/${m.postId}`}>{title}</Link> : <span>{title}</span>}
                  <span className="quiet">
                    {[m.channelName, date].filter(Boolean).join(" ・ ")}
                  </span>
                </p>
                {m.media.map((media) => (
                  <StoredMedia key={media.assetId} media={media} title={title} large />
                ))}
                {m.images.length > 0 && (
                  <div className="event-main-images">
                    <GalleryGrid
                      images={imagesOf(m)}
                      onOpen={(index) => setViewing(offset + index)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      <EventArticleSection detail={detail} gallery={gallery} onOpenImage={setViewing} />

      {otherMedia.length > 0 && (
        <section className="event-view-section" aria-labelledby="event-view-media">
          <h3 id="event-view-media">動画・音声（{otherMedia.length} 件）</h3>
          <div className="event-media-list">
            {otherMedia.map(({ media, title, scheduleLabel: label }) => (
              <StoredMedia
                key={media.assetId}
                media={media}
                title={label ? `${label} ${title}` : title}
              />
            ))}
          </div>
        </section>
      )}

      {(otherImages.length > 0 || main.length === 0) && (
        <section className="event-view-section" aria-labelledby="event-view-images">
          <h3 id="event-view-images">画像（{otherImages.length} 枚）</h3>
          {otherImages.length === 0 ? (
            <p className="quiet">紐付いている素材に画像はありません。</p>
          ) : grouped ? (
            // まとまり全体と日程ごとに分けて並べる
            groups.map((g, i) => {
              const offset =
                mainImages.length + groups.slice(0, i).reduce((n, x) => n + x.images.length, 0);
              return (
                <div key={g.key} className="event-image-group">
                  <h4>
                    {g.label}
                    <span className="quiet">（{g.images.length} 枚）</span>
                  </h4>
                  <GalleryGrid images={g.images} onOpen={(index) => setViewing(offset + index)} />
                </div>
              );
            })
          ) : (
            <GalleryGrid
              images={otherImages}
              onOpen={(index) => setViewing(mainImages.length + index)}
            />
          )}
          {otherImages.length > 0 && (
            <p className="event-view-more">
              <Link to={`/assets?event=${encodeURIComponent(detail.id)}`}>
                素材の画面で、撮影した人・年月などで絞って見る
              </Link>
            </p>
          )}
        </section>
      )}

      <section className="event-view-section" aria-labelledby="event-view-sources">
        <h3 id="event-view-sources">出典の記事（{all.length + otherSources.length} 件）</h3>
        {all.length === 0 && otherSources.length === 0 ? (
          <p className="quiet">
            出典はまだありません。
            {viewer.canWork && "「編集」から出典の URL を足すか、素材を紐付けます。"}
          </p>
        ) : (
          <ul className="event-sources">
            {all.map((m, i) => {
              const title = m.title?.trim() || "（題名なし）";
              const date = formatPublished(m);
              return (
                <li key={`${m.scheduleId ?? ""}-${m.postId ?? m.url ?? ""}-${i}`}>
                  <span className="event-material-channel">{m.channelName}</span>
                  {m.scheduleLabel && <span className="tag">{m.scheduleLabel}</span>}
                  {m.role === "part_of" && <span className="tag tag-main">本編</span>}
                  {m.postId ? (
                    <Link to={`/posts/${m.postId}`} className="event-material-title">
                      {title}
                    </Link>
                  ) : (
                    <span className="event-material-title">{title}</span>
                  )}
                  {date && <span className="quiet event-material-date">{date}</span>}
                  {m.images.length > 0 && <span className="quiet">画像 {m.images.length}</span>}
                  {m.media.length > 0 && <span className="quiet">動画・音声 {m.media.length}</span>}
                  {m.url && (
                    <a
                      href={m.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="icon-button event-material-open"
                      aria-label={`「${title}」の元のページを開く`}
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                    </a>
                  )}
                </li>
              );
            })}
            {otherSources.map((s) => (
              <li key={s.url}>
                <span className="event-material-channel">出典の URL</span>
                <a
                  href={s.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="event-material-title ext-link"
                >
                  {s.url}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <EventSetlistsSection detail={detail} focus={params.get("schedule")} search={search} />

      {viewing !== null && (
        <ImageViewer
          images={gallery}
          index={viewing}
          onMove={setViewing}
          onClose={() => setViewing(null)}
        />
      )}
    </article>
  );
}
