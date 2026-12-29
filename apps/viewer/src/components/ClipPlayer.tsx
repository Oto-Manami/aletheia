// 動画を、切り抜きの範囲だけ・前後も続けて再生する（設計書 決定記録 0097）
//
// - 動画は API の期限つきの住所から、必要な所だけ読む。住所の期限が切れたら、もう一度もらって続きから再生する
// - 「切り抜きだけ」は範囲の終わりで止まり、もう一度再生すると範囲の始まりに戻る。
//   「前後も見る」は範囲の少し前から始めて、止まらない

import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { ClipRange } from "../clip-range.ts";
import { useApp } from "../context.tsx";
import { SourceError } from "../source/types.ts";

export type PlayMode = "clip" | "around";

/** 前後も見るとき、範囲の何ミリ秒前から始めるか */
export const LEAD_MS = 10_000;

export interface ClipPlayerHandle {
  /** その時刻へ動かす（再生中ならそのまま続ける） */
  seek: (ms: number) => void;
  /** 今の時刻 */
  now: () => number;
  toggle: () => void;
  play: () => void;
}

function startPlay(video: HTMLVideoElement): void {
  // 再生を止められた（利用者の操作の前など）ときは、そのまま止まっているだけでよい
  void Promise.resolve(video.play()).catch(() => undefined);
}

export function ClipPlayer({
  assetId,
  title,
  range,
  mode,
  onTime,
  ref,
  autoPlay = false,
}: {
  assetId: string;
  title: string;
  range: ClipRange | null;
  mode: PlayMode;
  onTime?: ((ms: number) => void) | undefined;
  ref?: Ref<ClipPlayerHandle>;
  autoPlay?: boolean;
}) {
  const { source } = useApp();
  const video = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** 読み直した後・読み終える前に動かす先（ミリ秒） */
  const wanted = useRef<{ at: number; play: boolean } | null>(null);

  useEffect(() => {
    let stopped = false;
    let release: (() => void) | undefined;
    const load = source.assetMedia
      ? source.assetMedia(assetId)
      : Promise.reject(new SourceError("デモ版には動画がないので、再生できません"));
    load.then(
      (loaded) => {
        if (stopped) return loaded.release();
        release = loaded.release;
        setUrl(loaded.url);
      },
      (e: unknown) => {
        if (stopped) return;
        setFailure(
          e instanceof SourceError && e.status === undefined
            ? e.message
            : "動画を読み込めませんでした",
        );
      },
    );
    return () => {
      stopped = true;
      release?.();
    };
  }, [source, assetId, attempt]);

  const seek = (ms: number) => {
    const v = video.current;
    if (!v || v.readyState < 1) {
      wanted.current = { at: ms, play: wanted.current?.play ?? false };
      return;
    }
    v.currentTime = ms / 1000;
  };

  /** 再生を始める所（範囲の外にいれば、範囲の始まりに戻す） */
  const entry = (): number | null => {
    const v = video.current;
    if (!v || !range || mode !== "clip") return null;
    const at = v.currentTime * 1000;
    return at >= range.endMs - 60 || at < range.startMs - 250 ? range.startMs : null;
  };

  useImperativeHandle(ref, () => ({
    seek,
    now: () => Math.round((video.current?.currentTime ?? 0) * 1000),
    play: () => video.current && startPlay(video.current),
    toggle: () => {
      const v = video.current;
      if (!v) return;
      if (v.paused) startPlay(v);
      else v.pause();
    },
  }));

  // 範囲の終わりで止める。timeupdate は間が空くので、再生中は描画のたびに見る
  const endMs = range?.endMs ?? null;
  const watching = useRef(0);
  const last = useRef(0);
  useEffect(() => () => cancelAnimationFrame(watching.current), []);
  const latest = useRef({ mode, endMs });
  useEffect(() => {
    latest.current = { mode, endMs };
  }, [mode, endMs]);
  const watch = () => {
    cancelAnimationFrame(watching.current);
    last.current = (video.current?.currentTime ?? 0) * 1000;
    const step = () => {
      const v = video.current;
      if (!v || v.paused) return;
      const at = v.currentTime * 1000;
      const { mode: m, endMs: end } = latest.current;
      if (m === "clip" && end !== null && last.current < end && at >= end) {
        v.pause();
        v.currentTime = end / 1000;
        return;
      }
      last.current = at;
      watching.current = requestAnimationFrame(step);
    };
    watching.current = requestAnimationFrame(step);
  };

  return (
    <div className="clip-player">
      {url && !failure ? (
        <video
          ref={video}
          src={url}
          controls
          playsInline
          preload="metadata"
          aria-label={title}
          onLoadedMetadata={(e) => {
            const go = wanted.current;
            wanted.current = null;
            e.currentTarget.currentTime = (go?.at ?? range?.startMs ?? 0) / 1000;
            if (go?.play || (autoPlay && attempt === 0)) startPlay(e.currentTarget);
          }}
          onPlay={(e) => {
            const at = entry();
            if (at !== null) e.currentTarget.currentTime = at / 1000;
            watch();
          }}
          onTimeUpdate={(e) => onTime?.(Math.round(e.currentTarget.currentTime * 1000))}
          onError={(e) => {
            // 住所の期限が切れた（長く開いていた）ときは、もらい直して続きから。2 度目は諦める
            const v = e.currentTarget;
            if (attempt >= 3 || v.currentTime === 0) {
              setFailure("この動画は、ここでは再生できませんでした");
              return;
            }
            wanted.current = { at: v.currentTime * 1000, play: !v.paused };
            setAttempt((n) => n + 1);
          }}
        />
      ) : (
        <p className="clip-player-empty" role={failure ? "alert" : undefined}>
          {failure ?? "動画を読み込んでいます"}
        </p>
      )}
    </div>
  );
}
