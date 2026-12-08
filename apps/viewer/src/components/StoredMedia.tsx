// 保存した動画・音声を、その場で再生する（出来事の画面）
//
// 大きいので開いたときには読まず、押したときだけ API から原本を読んで再生する。表紙の画像（variant = preview）が
// あれば縮めた画像を出す。大きすぎるもの・読めないものは、保存先で開くリンクを出す。

import { ExternalLink, Film, Music, Play, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useApp } from "../context.tsx";
import { SourceError } from "../source/types.ts";
import type { EventMaterialMedia } from "../source/types.ts";
import { durationLabel, sizeLabel } from "./SourcePreview.tsx";

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; url: string; release: () => void }
  | { kind: "error"; message: string };

/** 表紙の縮めた画像を読む */
function usePoster(media: EventMaterialMedia): string | null {
  const { source } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!media.hasPoster || !source.assetThumbnail) return;
    let stopped = false;
    let release: (() => void) | undefined;
    void source.assetThumbnail(media.assetId).then((loaded) => {
      if (stopped) return loaded?.release();
      release = loaded?.release;
      setUrl(loaded?.url ?? null);
    });
    return () => {
      stopped = true;
      release?.();
    };
  }, [source, media.assetId, media.hasPoster]);
  return url;
}

export function StoredMedia({
  media,
  title,
  large = false,
  autoStart = false,
}: {
  media: EventMaterialMedia;
  title: string;
  /** 本編として大きく出す */
  large?: boolean;
  /** 開いたらすぐ読み込んで再生する（大きく開いたとき） */
  autoStart?: boolean;
}) {
  const { source } = useApp();
  const [state, setState] = useState<State>({ kind: "idle" });
  const poster = usePoster(media);
  // 読んだ原本の URL は、画面を離れるときに片付ける
  useEffect(
    () => () => {
      if (state.kind === "ready") state.release();
    },
    [state],
  );
  const isVideo = media.mediaType === "video";
  const label = isVideo ? "動画" : "音声";
  const meta = [label, durationLabel(media.durationMs), sizeLabel(media.byteSize)].filter(Boolean);
  const play = async () => {
    if (!source.assetMedia) return;
    setState({ kind: "loading" });
    try {
      const loaded = await source.assetMedia(media.assetId);
      setState({ kind: "ready", url: loaded.url, release: loaded.release });
    } catch (e) {
      setState({
        kind: "error",
        message:
          e instanceof SourceError && e.status === 413
            ? `大きい${label}なので、ここでは再生しません`
            : `${label}を読み込めませんでした`,
      });
    }
  };

  const started = useRef(false);
  useEffect(() => {
    if (!autoStart || started.current) return;
    started.current = true;
    void play();
    // 開いたときに 1 回だけ読む
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  return (
    <figure className={`stored-media ${large ? "is-large" : ""} ${isVideo ? "" : "is-audio"}`}>
      {state.kind === "ready" ? (
        isVideo ? (
          <video src={state.url} controls autoPlay preload="metadata" aria-label={title} />
        ) : (
          <audio src={state.url} controls autoPlay preload="metadata" aria-label={title} />
        )
      ) : (
        <button
          type="button"
          className="stored-media-start"
          disabled={state.kind === "loading" || !source.assetMedia}
          onClick={() => void play()}
          aria-label={`「${title}」の${label}を再生する`}
        >
          {poster ? (
            <img src={poster} alt="" />
          ) : (
            <span className="stored-media-icon" aria-hidden="true">
              {isVideo ? <Film size={large ? 40 : 24} /> : <Music size={large ? 40 : 24} />}
            </span>
          )}
          <span className="stored-media-play" aria-hidden="true">
            <Play size={large ? 28 : 18} />
            {state.kind === "loading" ? "読み込んでいます" : "再生"}
          </span>
        </button>
      )}
      <figcaption className="stored-media-meta">
        <span className="quiet">{meta.join(" ・ ")}</span>
        {state.kind === "error" && (
          <span className="error" role="alert">
            {state.message}
          </span>
        )}
        {media.openUrl && (
          <a href={media.openUrl} target="_blank" rel="noreferrer noopener" className="ext-link">
            <ExternalLink size={12} aria-hidden="true" />
            保存先で開く
          </a>
        )}
      </figcaption>
    </figure>
  );
}

/**
 * 動画・音声を画面の上に大きく開いて再生する（アセットの画面）。横（狭い画面では下）に紐付いているものを出す
 */
export function MediaViewer({
  media,
  title,
  onClose,
  aside,
}: {
  media: EventMaterialMedia;
  title: string;
  onClose: () => void;
  aside?: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const label = media.mediaType === "video" ? "動画" : "音声";
  return (
    <div className="image-viewer" role="dialog" aria-modal="true" aria-label={label}>
      <div className="image-viewer-backdrop" aria-hidden="true" onClick={onClose} />
      <div className={`image-viewer-panel ${aside ? "has-aside" : ""}`}>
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
        <div className="image-viewer-body media-viewer-body">
          <StoredMedia media={media} title={title} large autoStart />
        </div>
        {aside && (
          <aside className="image-viewer-aside" aria-label="紐付いているもの">
            {aside}
          </aside>
        )}
      </div>
    </div>
  );
}
