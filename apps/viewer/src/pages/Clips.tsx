// 切り抜きの画面（設計書 決定記録 0097）: 動画の一覧と、残した切り抜き。作業者・運営者が使う
//
// - これから: 出番を決めていない動画。選んで、まとめて切り抜き対象外にできる
// - 残した切り抜き: 押すと、その範囲だけを再生する
// - 済み・対象外・調べ待ち: 対象外は、人が決めたものと、短いので自動でなったもの。どちらも戻せる
//
// 動画を押すと、出番を確かめて範囲を決める画面（ClipEditor）を開く

import { Film, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { clock, lengthLabel } from "../clip-range.ts";
import { BackLink } from "../components/BackLink.tsx";
import { ClipPlayer, type PlayMode } from "../components/ClipPlayer.tsx";
import { tileStyle, useSceneSheets } from "../components/SceneTiles.tsx";
import { useApp } from "../context.tsx";
import { formatDate, formatInstant } from "../format.ts";
import type { VideoClipCard, VideoList, VideoSummary, VideoView } from "../source/types.ts";
import { useLoad } from "../use-load.ts";
import { useLayout } from "./Layout.tsx";

type Tab = VideoView | "clips";
const TABS: { key: Tab; label: string }[] = [
  { key: "todo", label: "これから" },
  { key: "clips", label: "残した切り抜き" },
  { key: "finished", label: "済み" },
  { key: "excluded", label: "対象外" },
  { key: "waiting", label: "調べ待ち" },
];

const PAGE = 50;

const NOTES: Record<VideoView, string> = {
  todo: "動画を開いて、本人の出番のうち残す所を決めます。切り抜かなくてよい動画は、対象外にしてください。",
  finished: "出番をすべて決めた動画です。開くと、決めたことを直せます。",
  excluded:
    "切り抜かなくてよい動画です。短い動画は自動でここに入ります。切り抜きたいものは「切り抜く方に戻す」を押してください。",
  waiting:
    "夜の処理で、まだ調べていない動画です。切り抜かなくてよいものは、先に対象外にすると調べません。",
};

const EMPTY: Record<VideoView, string> = {
  todo: "決める動画はありません。",
  finished: "まだありません。",
  excluded: "対象外の動画はありません。",
  waiting: "調べ待ちの動画はありません。",
};

/** 動画の表紙の縮めた画像 */
function VideoThumb({ assetId }: { assetId: string }) {
  const { source } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    let release: (() => void) | undefined;
    void source.assetThumbnail?.(assetId).then((loaded) => {
      if (stopped) return loaded?.release();
      release = loaded?.release;
      setUrl(loaded?.url ?? null);
    });
    return () => {
      stopped = true;
      release?.();
    };
  }, [source, assetId]);
  return (
    <span className="clip-thumb" aria-hidden="true">
      {url ? <img src={url} alt="" /> : <Film size={20} />}
    </span>
  );
}

function statusText(v: VideoSummary): string {
  if (v.view === "waiting") {
    return v.scan?.state === "failed"
      ? `読めませんでした（${v.scan.error ?? "理由不明"}）`
      : "まだ";
  }
  const parts: string[] = [];
  if (v.appearances === 0 && v.scan) parts.push("本人の出番は見つかっていません");
  if (v.appearances > 0) {
    parts.push(
      v.pending > 0 ? `出番 残り ${v.pending} / ${v.appearances}` : `出番 ${v.appearances}`,
      `映っている長さ ${lengthLabel(v.presenceMs)}`,
    );
  }
  if (v.clips > 0) parts.push(`残した切り抜き ${v.clips}`);
  return parts.join(" ・ ");
}

function VideoRow({
  video,
  selected,
  busy,
  onSelect,
  onReview,
}: {
  video: VideoSummary;
  selected: boolean;
  busy: boolean;
  onSelect: (on: boolean) => void;
  onReview: () => void;
}) {
  const title = video.title ?? "題のない動画";
  const excluded = video.view === "excluded";
  return (
    <li className="clip-video-row" aria-label={title}>
      <label className="clip-video-check">
        <input
          type="checkbox"
          checked={selected}
          aria-label={`「${title}」を選ぶ`}
          onChange={(e) => onSelect(e.target.checked)}
        />
      </label>
      <Link to={`/clips/${video.sha256}`} className="clip-video-link">
        <VideoThumb assetId={video.assetId} />
        <span className="clip-video-text">
          <span className="clip-video-title">{title}</span>
          <span className="quiet">
            {[
              video.durationMs !== null ? clock(video.durationMs) : null,
              video.channelName,
              video.publishedOn ? formatDate(video.publishedOn, null) : null,
            ]
              .filter(Boolean)
              .join(" ・ ")}
          </span>
          <span className="quiet">{statusText(video)}</span>
          {excluded && (
            <span className="quiet">
              {video.excludedBy === "rule"
                ? "短いので自動で対象外"
                : `${video.reviewedByName ?? "誰か"}が対象外にした${
                    video.reviewedAt ? `（${formatInstant(video.reviewedAt)}）` : ""
                  }`}
            </span>
          )}
        </span>
      </Link>
      <button type="button" className="button small" disabled={busy} onClick={onReview}>
        {excluded ? "切り抜く方に戻す" : "対象外にする"}
      </button>
    </li>
  );
}

function VideoTab({
  view,
  version,
  onChanged,
}: {
  view: VideoView;
  version: number;
  onChanged: () => void;
}) {
  const { source } = useApp();
  const [pages, setPages] = useState(1);
  const [list] = useLoad(
    async (): Promise<VideoList> => {
      const loaded = await Promise.all(
        Array.from({ length: pages }, (_, i) => source.listVideos!(view, i * PAGE)),
      );
      return { ...loaded[0]!, items: loaded.flatMap((l) => l.items) };
    },
    [source, view],
    [version, pages],
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const excluded = view === "excluded";

  const review = async (shas: string[]) => {
    setBusy(true);
    setFailure(null);
    setMessage(null);
    try {
      await source.reviewVideos!(shas, excluded ? "needed" : "not_needed");
      setSelected(new Set());
      setMessage(
        excluded
          ? `${shas.length} 本を切り抜く方に戻しました`
          : `${shas.length} 本を対象外にしました（「対象外」から戻せます）`,
      );
      onChanged();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (list.status === "loading") return <p className="quiet">読み込んでいます</p>;
  if (list.status === "error") {
    return (
      <p className="error" role="alert">
        読めませんでした: {list.error.message}
      </p>
    );
  }
  const { items, counts } = list.data;
  const shown = new Set(items.map((v) => v.sha256));
  const chosen = [...selected].filter((sha) => shown.has(sha));
  const allChosen = items.length > 0 && chosen.length === items.length;
  return (
    <>
      <p className="quiet">{NOTES[view]}</p>
      {message && <p role="status">{message}</p>}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {items.length === 0 ? (
        <p className="empty">{EMPTY[view]}</p>
      ) : (
        <>
          <div className="clip-bulk" role="group" aria-label="選んだ動画の操作">
            <label>
              <input
                type="checkbox"
                checked={allChosen}
                onChange={(e) =>
                  setSelected(e.target.checked ? new Set(items.map((v) => v.sha256)) : new Set())
                }
              />
              出ているものを全部選ぶ
            </label>
            {chosen.length > 0 && (
              <button
                type="button"
                className="button small primary"
                disabled={busy}
                onClick={() => void review(chosen)}
              >
                選んだ {chosen.length} 本を{excluded ? "切り抜く方に戻す" : "対象外にする"}
              </button>
            )}
          </div>
          <ul className="panel clip-video-list">
            {items.map((v) => (
              <VideoRow
                key={v.sha256}
                video={v}
                selected={selected.has(v.sha256)}
                busy={busy}
                onSelect={(on) =>
                  setSelected((prev) => {
                    const next = new Set(prev);
                    if (on) next.add(v.sha256);
                    else next.delete(v.sha256);
                    return next;
                  })
                }
                onReview={() => void review([v.sha256])}
              />
            ))}
          </ul>
          {items.length < counts[view] && (
            <button type="button" className="button" onClick={() => setPages((p) => p + 1)}>
              続きを読む（残り {counts[view] - items.length} 本）
            </button>
          )}
        </>
      )}
    </>
  );
}

function ClipTile({ clip }: { clip: VideoClipCard }) {
  const { tile } = clip;
  const urls = useSceneSheets(clip.sha256, clip.sheetsVersion, tile ? [tile.sheet] : []);
  if (!tile) {
    return (
      <span className="clip-card-tile is-empty" aria-hidden="true">
        <Film size={24} />
      </span>
    );
  }
  return (
    <span
      className="clip-card-tile"
      aria-hidden="true"
      style={tileStyle(tile, tile.index, urls.get(tile.sheet))}
    />
  );
}

/** 切り抜きを画面に重ねて再生する */
function ClipDialog({ clip, onClose }: { clip: VideoClipCard; onClose: () => void }) {
  const [mode, setMode] = useState<PlayMode>("clip");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const title = clip.memo ?? clip.title ?? "切り抜き";
  return (
    <div className="image-viewer" role="dialog" aria-modal="true" aria-label={title}>
      <div className="image-viewer-backdrop" aria-hidden="true" onClick={onClose} />
      <div className="image-viewer-panel">
        <header className="image-viewer-head">
          <span className="image-viewer-title">{title}</span>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="閉じる"
            title="閉じる（Esc）"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="image-viewer-body clip-dialog-body">
          {clip.assetId ? (
            <ClipPlayer assetId={clip.assetId} title={title} range={clip} mode={mode} autoPlay />
          ) : (
            <p className="clip-player-empty">元の動画がありません</p>
          )}
          <div className="clip-dialog-foot">
            <span>
              {clip.title ?? "題のない動画"} の {clock(clip.startMs)}–{clock(clip.endMs)}（
              {lengthLabel(clip.endMs - clip.startMs)}）
            </span>
            <button
              type="button"
              className="button small"
              aria-pressed={mode === "around"}
              onClick={() => setMode((m) => (m === "clip" ? "around" : "clip"))}
            >
              {mode === "clip" ? "終わりで止めずに見る" : "切り抜きの終わりで止める"}
            </button>
            <Link className="button small" to={`/clips/${clip.sha256}?clip=${clip.id}`}>
              元の動画で開く・直す
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function ClipsTab({ version }: { version: number }) {
  const { source } = useApp();
  const [pages, setPages] = useState(1);
  const [list] = useLoad(
    async () => {
      const loaded = await Promise.all(
        Array.from({ length: pages }, (_, i) => source.listVideoClips!(i * PAGE)),
      );
      return { total: loaded[0]!.total, items: loaded.flatMap((l) => l.items) };
    },
    [source],
    [version, pages],
  );
  const [open, setOpen] = useState<VideoClipCard | null>(null);
  if (list.status === "loading") return <p className="quiet">読み込んでいます</p>;
  if (list.status === "error") {
    return (
      <p className="error" role="alert">
        読めませんでした: {list.error.message}
      </p>
    );
  }
  const { items, total } = list.data;
  if (items.length === 0) {
    return (
      <p className="empty">
        残した切り抜きはまだありません。「これから」の動画を開いて、残す所を決めてください。
      </p>
    );
  }
  return (
    <>
      {open && <ClipDialog clip={open} onClose={() => setOpen(null)} />}
      <p className="quiet">残した順に {total} 件。押すと、その範囲だけを再生します。</p>
      <ul className="clip-cards">
        {items.map((c) => (
          <li key={c.id}>
            <button type="button" className="clip-card" onClick={() => setOpen(c)}>
              <ClipTile clip={c} />
              <span className="clip-card-title">{c.memo ?? c.title ?? "題のない動画"}</span>
              <span className="quiet">
                {c.memo ? `${c.title ?? "題のない動画"} ・ ` : ""}
                {clock(c.startMs)}–{clock(c.endMs)}（{lengthLabel(c.endMs - c.startMs)}）
              </span>
            </button>
          </li>
        ))}
      </ul>
      {items.length < total && (
        <button type="button" className="button" onClick={() => setPages((p) => p + 1)}>
          続きを読む（残り {total - items.length} 件）
        </button>
      )}
    </>
  );
}

export function ClipsPage() {
  const { source, viewer } = useApp();
  const { changed, version } = useLayout();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((t) => t.key === params.get("tab"))?.key ?? "todo";
  const supported = "listVideos" in source && "listVideoClips" in source;
  const usable = viewer.canWork && supported;
  const [summary] = useLoad(
    () => (usable ? source.listVideos!("todo") : Promise.resolve(null)),
    [source, usable],
    [version],
  );

  if (!usable) {
    return (
      <section className="page narrow">
        <h1 className="page-title">切り抜き</h1>
        <p>
          {viewer.canWork
            ? "この版では使えません。"
            : "切り抜きの画面は、作業者と運営者が使えます。"}
        </p>
      </section>
    );
  }
  const data = summary.status === "ready" ? summary.data : null;
  return (
    <section className="page">
      <div className="page-head">
        <BackLink to="/dashboard">ダッシュボード</BackLink>
        <h1 className="page-title">切り抜き</h1>
        <p className="page-sub">
          動画の中の本人の出番を確かめ、残す所を決める
          {data?.lastScannedAt && ` ・ 最後に動画を調べたのは ${formatInstant(data.lastScannedAt)}`}
        </p>
      </div>
      <div className="tabs clip-tabs" role="tablist" aria-label="動画の分け方">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className="tab"
            onClick={() => setParams(t.key === "todo" ? {} : { tab: t.key })}
          >
            {t.label}
            {data && <span className="clip-tab-count"> {data.counts[t.key]}</span>}
          </button>
        ))}
      </div>
      <div className="clip-tab-body">
        {tab === "clips" ? (
          <ClipsTab version={version} />
        ) : (
          <VideoTab key={tab} view={tab} version={version} onChanged={changed} />
        )}
      </div>
    </section>
  );
}
