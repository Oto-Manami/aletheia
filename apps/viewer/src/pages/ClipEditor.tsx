// 切り抜きを決める画面（設計書 決定記録 0097）: 動画 1 本の出番を順に確かめ、残す範囲を決める
//
// - 出番を選ぶと、その範囲だけを再生できる。前後も続けて見られる
// - 範囲は、場面の小さい画像を押して広げる・縮める。1 場面ずつ、または今の時刻にも合わせられる
// - 決めると、次の出番に進む。1 つの出番から何本でも残せる。機械が見落とした所も、自分で選んで残せる
// - 残すのは範囲だけで、動画のファイルは作らない

import { ChevronLeft, ChevronRight } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  type ClipRange,
  clock,
  initialRange,
  lengthLabel,
  nextPending,
  nudge,
  pickScene,
  MIN_CLIP_MS,
  selectedScenes,
} from "../clip-range.ts";
import { BackLink } from "../components/BackLink.tsx";
import {
  ClipPlayer,
  type ClipPlayerHandle,
  LEAD_MS,
  type PlayMode,
} from "../components/ClipPlayer.tsx";
import { tilePlace, tileStyle, useSceneSheets } from "../components/SceneTiles.tsx";
import {
  ShortcutHelp,
  type ShortcutHelpItem,
  ShortcutHint,
  useShortcuts,
} from "../components/Shortcuts.tsx";
import { useApp } from "../context.tsx";
import { formatDate } from "../format.ts";
import type { VideoAppearance, VideoClip, VideoDetail } from "../source/types.ts";
import { useLoad } from "../use-load.ts";
import { useLayout } from "./Layout.tsx";

/** 今、何の範囲を見ているか。free は、出番に関係なく自分で選んだ範囲 */
type Target = { kind: "appearance"; id: string } | { kind: "clip"; id: string } | { kind: "free" };

const STATE_LABELS: Record<VideoAppearance["state"], string> = {
  pending: "まだ",
  kept: "残した",
  dismissed: "見送った",
  rejected: "本人ではない",
};

const KEYS: ShortcutHelpItem[] = [
  { keys: ["A"], label: "この範囲を残す" },
  { keys: ["C"], label: "残して、同じ出番の続きも選ぶ" },
  { keys: ["R"], label: "見送る" },
  { keys: ["N"], label: "本人ではない" },
  { keys: ["O"], label: "この動画を対象外にする" },
  { keys: ["J", "K"], label: "次・前の出番" },
  { keys: ["Space"], label: "再生・止める" },
  { keys: ["←", "→"], label: "5 秒戻る・進む" },
  { keys: ["[", "]"], label: "今の時刻を始まり・終わりに" },
  { keys: ["M"], label: "切り抜きだけ・前後も見る" },
];

/** 動画全体の中の、出番・切り抜き・今の範囲の場所 */
function Timeline({
  video,
  length,
  range,
  at,
  target,
  onSeek,
  onAppearance,
  onClip,
}: {
  video: VideoDetail;
  length: number;
  range: ClipRange | null;
  at: number;
  target: Target;
  onSeek: (ms: number) => void;
  onAppearance: (a: VideoAppearance) => void;
  onClip: (c: VideoClip) => void;
}) {
  const place = (r: ClipRange) => ({
    left: `${(r.startMs / length) * 100}%`,
    width: `${Math.max(0.4, ((r.endMs - r.startMs) / length) * 100)}%`,
  });
  return (
    <div className="clip-timeline" role="group" aria-label="動画全体">
      <div
        className="clip-timeline-track"
        // 棒の空いた所を押すと、その時刻へ動く（キーでは ← → と再生の操作で同じことができる）
        onClick={(e) => {
          if (e.target !== e.currentTarget) return;
          const box = e.currentTarget.getBoundingClientRect();
          if (box.width > 0) onSeek(((e.clientX - box.left) / box.width) * length);
        }}
      >
        {video.chapters.slice(1).map((c) => (
          <span
            key={c.startMs}
            className="clip-timeline-chapter"
            aria-hidden="true"
            style={{ left: `${(c.startMs / length) * 100}%` }}
          />
        ))}
        {video.appearanceList.map((a, i) => (
          <button
            key={a.id}
            type="button"
            className={`clip-timeline-appearance is-${a.state}`}
            aria-pressed={target.kind === "appearance" && target.id === a.id}
            aria-label={`出番 ${i + 1}（${clock(a.startMs)}–${clock(a.endMs)}、${STATE_LABELS[a.state]}）`}
            title={`出番 ${i + 1}: ${clock(a.startMs)}–${clock(a.endMs)}（${STATE_LABELS[a.state]}）`}
            style={place(a)}
            onClick={() => onAppearance(a)}
          />
        ))}
        {video.clipList.map((c, i) => (
          <button
            key={c.id}
            type="button"
            className="clip-timeline-clip"
            aria-pressed={target.kind === "clip" && target.id === c.id}
            aria-label={`残した切り抜き ${i + 1}（${clock(c.startMs)}–${clock(c.endMs)}）`}
            title={`残した切り抜き ${i + 1}: ${clock(c.startMs)}–${clock(c.endMs)}`}
            style={place(c)}
            onClick={() => onClip(c)}
          />
        ))}
        {range && <span className="clip-timeline-range" aria-hidden="true" style={place(range)} />}
        <span
          className="clip-timeline-now"
          aria-hidden="true"
          style={{ left: `${Math.min(100, (at / length) * 100)}%` }}
        />
      </div>
      <div className="clip-timeline-legend quiet" aria-hidden="true">
        <span className="legend-pending">決めていない出番</span>
        <span className="legend-done">決めた出番</span>
        <span className="legend-clip">残した切り抜き</span>
        <span className="legend-range">今の範囲</span>
      </div>
    </div>
  );
}

const SceneTile = memo(function SceneTile({
  index,
  startMs,
  lengthMs,
  mine,
  selected,
  playing,
  style,
  onPick,
}: {
  index: number;
  startMs: number;
  lengthMs: number;
  mine: boolean;
  selected: boolean;
  playing: boolean;
  style: React.CSSProperties;
  onPick: (index: number) => void;
}) {
  return (
    <button
      type="button"
      className={`scene-tile ${selected ? "is-selected" : ""} ${playing ? "is-playing" : ""}`}
      data-scene={index}
      aria-pressed={selected}
      aria-label={`場面 ${clock(startMs)}（${lengthLabel(lengthMs)}${mine ? "、本人の候補あり" : ""}）`}
      onClick={() => onPick(index)}
    >
      <span className="scene-tile-image" style={style} />
      <span className="scene-tile-foot">
        <span>{clock(startMs)}</span>
        {mine && (
          <span className="scene-tile-mine" title="本人の候補が映っている場面">
            ●
          </span>
        )}
      </span>
    </button>
  );
});

/** 場面の小さい画像を時刻の順に並べる。押すと範囲が変わる */
function SceneGrid({
  video,
  range,
  at,
  onPick,
}: {
  video: VideoDetail;
  range: ClipRange | null;
  at: number;
  onPick: (index: number) => void;
}) {
  const { scenes, sheets } = video;
  const numbers = useMemo(() => sheets.map((_, i) => i), [sheets]);
  const urls = useSceneSheets(video.sha256, video.sheetsVersion, numbers);
  const styles = useMemo(
    () =>
      scenes.map((_, i) => {
        const place = tilePlace(sheets, i);
        const sheet = place ? sheets[place.sheet] : undefined;
        return place && sheet
          ? tileStyle(sheet, place.index, urls.get(place.sheet))
          : { aspectRatio: "16 / 9" };
      }),
    [scenes, sheets, urls],
  );
  const labels = useMemo(
    () => new Set(video.appearanceList.map((a) => a.label)),
    [video.appearanceList],
  );
  const selected = selectedScenes(scenes, range);
  const playing = scenes.findIndex((s) => at >= s.startMs && at < s.endMs);
  const box = useRef<HTMLDivElement>(null);
  const first = selected?.first ?? null;
  // 選んだ範囲の始まりを、並びの中で見える所に出す（画面そのものは動かさない）
  useEffect(() => {
    const area = box.current;
    const tile =
      first === null ? null : area?.querySelector<HTMLElement>(`[data-scene="${first}"]`);
    if (!area || !tile) return;
    const a = area.getBoundingClientRect();
    const t = tile.getBoundingClientRect();
    if (t.top < a.top || t.bottom > a.bottom) {
      area.scrollTop = Math.max(0, area.scrollTop + t.top - a.top - t.height / 2);
    }
  }, [first]);
  if (scenes.length === 0) {
    return (
      <p className="empty">場面の画像はありません。再生しながら、始まりと終わりを決められます。</p>
    );
  }
  return (
    <div className="scene-grid" ref={box} role="group" aria-label="場面">
      {scenes.map((s, i) => (
        <SceneTile
          key={s.startMs}
          index={i}
          startMs={s.startMs}
          lengthMs={s.endMs - s.startMs}
          mine={s.people.some((p) => labels.has(p))}
          selected={selected !== null && i >= selected.first && i <= selected.last}
          playing={i === playing}
          style={styles[i]!}
          onPick={onPick}
        />
      ))}
    </div>
  );
}

function RangeEdge({
  label,
  ms,
  disabled,
  onStep,
  onNow,
}: {
  label: string;
  ms: number | null;
  disabled: boolean;
  onStep: (step: -1 | 1) => void;
  onNow: () => void;
}) {
  return (
    <div className="clip-edge" role="group" aria-label={label}>
      <span className="clip-edge-label">{label}</span>
      <button
        type="button"
        className="icon-button"
        disabled={disabled}
        aria-label={`${label}を 1 場面前へ`}
        title="1 場面前へ"
        onClick={() => onStep(-1)}
      >
        <ChevronLeft size={16} aria-hidden="true" />
      </button>
      <span className="clip-edge-time">{ms === null ? "–" : clock(ms)}</span>
      <button
        type="button"
        className="icon-button"
        disabled={disabled}
        aria-label={`${label}を 1 場面後へ`}
        title="1 場面後へ"
        onClick={() => onStep(1)}
      >
        <ChevronRight size={16} aria-hidden="true" />
      </button>
      <button type="button" className="button small" onClick={onNow}>
        今の時刻に
      </button>
    </div>
  );
}

interface Choice {
  target: Target;
  range: ClipRange | null;
  memo: string;
}

const FREE: Choice = { target: { kind: "free" }, range: null, memo: "" };

const ofAppearance = (v: VideoDetail, a: VideoAppearance): Choice => ({
  target: { kind: "appearance", id: a.id },
  range:
    a.state === "pending" ? initialRange(a, v.clipList) : { startMs: a.startMs, endMs: a.endMs },
  memo: "",
});

const ofClip = (c: VideoClip): Choice => ({
  target: { kind: "clip", id: c.id },
  range: { startMs: c.startMs, endMs: c.endMs },
  memo: c.memo ?? "",
});

function firstChoice(v: VideoDetail, clipId: string | null): Choice {
  const clip = v.clipList.find((c) => c.id === clipId);
  if (clip) return ofClip(clip);
  const next = nextPending(v, 0);
  return next ? ofAppearance(v, next) : FREE;
}

function Editor({ initial, clipId }: { initial: VideoDetail; clipId: string | null }) {
  const { source } = useApp();
  const { changed } = useLayout();
  const navigate = useNavigate();
  const player = useRef<ClipPlayerHandle>(null);
  const [video, setVideo] = useState(initial);
  const [choice, setChoice] = useState<Choice>(() => firstChoice(initial, clipId));
  const [mode, setMode] = useState<PlayMode>("clip");
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const { target, range } = choice;

  const lastScene = video.scenes.at(-1)?.endMs ?? 0;
  const length = Math.max(1, video.durationMs ?? 0, lastScene, range?.endMs ?? 0);
  const appearance =
    target.kind === "appearance"
      ? (video.appearanceList.find((a) => a.id === target.id) ?? null)
      : null;
  const clip =
    target.kind === "clip" ? (video.clipList.find((c) => c.id === target.id) ?? null) : null;
  const deciding = appearance?.state === "pending";
  const alreadyKept =
    appearance !== null && video.clipList.some((c) => c.appearanceId === appearance.id);
  const usable = range !== null && range.endMs - range.startMs >= MIN_CLIP_MS;
  const pending = video.appearanceList.filter((a) => a.state === "pending").length;
  const excluded = video.view === "excluded";

  const show = (next: Choice, playMode: PlayMode = mode) => {
    setChoice(next);
    if (next.range) {
      player.current?.seek(
        playMode === "around" ? Math.max(0, next.range.startMs - LEAD_MS) : next.range.startMs,
      );
    }
  };
  const setRange = (next: ClipRange | null) => setChoice((c) => ({ ...c, range: next }));
  const pick = useCallback(
    (index: number) =>
      setChoice((c) => ({ ...c, range: pickScene(initial.scenes, c.range, index) })),
    [initial.scenes],
  );

  /** 何かを決めて、新しい中身を読み、次に見せるものを選ぶ */
  const act = async (
    work: () => Promise<unknown>,
    then: (fresh: VideoDetail) => Choice,
    done: string,
  ) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    setMessage(null);
    try {
      await work();
      const fresh = await source.getVideo!(video.sha256);
      setVideo(fresh);
      show(then(fresh));
      setMessage(done);
      changed();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const advance = (fresh: VideoDetail): Choice => {
    const next = nextPending(fresh, appearance?.startMs ?? 0);
    return next ? ofAppearance(fresh, next) : FREE;
  };

  const keep = (more = false) => {
    if (!usable || !range) return;
    const memo = choice.memo.trim();
    if (clip) {
      void act(
        () => source.updateVideoClip!(clip.id, { ...range, memo }),
        (fresh) => {
          const same = fresh.clipList.find((c) => c.id === clip.id);
          return same ? ofClip(same) : FREE;
        },
        "切り抜きを直しました",
      );
      return;
    }
    if (appearance && !deciding) return;
    const again = more && appearance !== null;
    void act(
      () =>
        source.decideVideo!(video.sha256, {
          action: "keep",
          ...range,
          ...(appearance ? { appearanceId: appearance.id } : {}),
          ...(memo ? { memo } : {}),
          ...(again ? { more: true } : {}),
        }),
      (fresh) => {
        const same = again && fresh.appearanceList.find((a) => a.id === appearance.id);
        return same ? ofAppearance(fresh, same) : advance(fresh);
      },
      again
        ? `${clock(range.startMs)}–${clock(range.endMs)} を残しました。続きの範囲を選んでください`
        : `${clock(range.startMs)}–${clock(range.endMs)} を残しました`,
    );
  };

  const turnDown = (action: "dismiss" | "reject") => {
    if (!appearance || !deciding || (action === "reject" && alreadyKept)) return;
    void act(
      () => source.decideVideo!(video.sha256, { action, appearanceId: appearance.id }),
      advance,
      action === "reject" ? "本人ではないと記録しました" : "見送りました",
    );
  };

  const undo = (a: VideoAppearance) => {
    const made = video.clipList.filter((c) => c.appearanceId === a.id).length;
    if (
      made > 0 &&
      !window.confirm(`この出番から残した切り抜き ${made} 本も消えます。決め直しますか？`)
    ) {
      return;
    }
    void act(
      () => source.undoAppearance!(a.id),
      (fresh) => {
        const same = fresh.appearanceList.find((x) => x.id === a.id);
        return same ? ofAppearance(fresh, same) : FREE;
      },
      "決める前に戻しました",
    );
  };

  const removeClip = (c: VideoClip) => {
    if (!window.confirm(`${clock(c.startMs)}–${clock(c.endMs)} の切り抜きを消しますか？`)) return;
    void act(
      () => source.removeVideoClip!(c.id),
      (fresh) => {
        const same = fresh.appearanceList.find((a) => a.id === c.appearanceId);
        return same ? ofAppearance(fresh, same) : FREE;
      },
      "切り抜きを消しました",
    );
  };

  const exclude = async () => {
    if (busy) return;
    if (excluded) {
      void act(
        () => source.reviewVideos!([video.sha256], "needed"),
        (fresh) => firstChoice(fresh, null),
        "切り抜く方に戻しました",
      );
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await source.reviewVideos!([video.sha256], "not_needed");
      changed();
      await navigate(video.nextTodo ? `/clips/${video.nextTodo}` : "/clips");
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const step = (by: -1 | 1) => {
    const list = video.appearanceList;
    if (list.length === 0) return;
    const now = appearance ? list.indexOf(appearance) : by > 0 ? -1 : list.length;
    const next = list[now + by];
    if (next) show(ofAppearance(video, next));
  };

  const edgeNow = (edge: "start" | "end") => {
    const now = Math.min(length, Math.max(0, player.current?.now() ?? at));
    if (edge === "start") {
      setRange({
        startMs: now,
        endMs:
          range && range.endMs - now >= MIN_CLIP_MS ? range.endMs : Math.min(length, now + 10_000),
      });
    } else {
      setRange({
        startMs:
          range && now - range.startMs >= MIN_CLIP_MS ? range.startMs : Math.max(0, now - 10_000),
        endMs: now,
      });
    }
  };

  const changeMode = (next: PlayMode) => {
    setMode(next);
    if (range) {
      player.current?.seek(
        next === "around" ? Math.max(0, range.startMs - LEAD_MS) : range.startMs,
      );
    }
  };

  const { helpOpen, setHelpOpen } = useShortcuts((key, e) => {
    const on = e.target as HTMLElement | null;
    // ボタンや動画に合わせているときの Space・矢印は、そちらの操作に任せる
    const focused = !!on?.closest?.("button, a, video, summary");
    switch (key) {
      case "a":
        keep();
        return true;
      case "c":
        if (deciding) keep(true);
        return true;
      case "r":
        turnDown("dismiss");
        return true;
      case "n":
        turnDown("reject");
        return true;
      case "o":
        void exclude();
        return true;
      case "j":
        step(1);
        return true;
      case "k":
        step(-1);
        return true;
      case "m":
        changeMode(mode === "clip" ? "around" : "clip");
        return true;
      case "[":
        edgeNow("start");
        return true;
      case "]":
        edgeNow("end");
        return true;
      case " ":
        if (focused) return false;
        player.current?.toggle();
        return true;
      case "ArrowLeft":
      case "ArrowRight": {
        if (on?.tagName === "VIDEO") return false;
        const now = player.current?.now() ?? 0;
        player.current?.seek(Math.max(0, now + (key === "ArrowLeft" ? -5000 : 5000)));
        return true;
      }
      default:
        return false;
    }
  });

  const heading = clip
    ? "残した切り抜きを直す"
    : appearance
      ? `出番 ${video.appearanceList.indexOf(appearance) + 1} / ${video.appearanceList.length}`
      : "自分で選んだ範囲";
  const title = video.title ?? "題のない動画";

  return (
    <section className="page wide clip-editor">
      <div className="page-head">
        <BackLink to="/clips">切り抜き</BackLink>
        <h1 className="page-title clip-editor-title">{title}</h1>
        <p className="page-sub">
          {[
            clock(length),
            video.channelName,
            video.publishedOn ? formatDate(video.publishedOn, null) : null,
            video.appearanceList.length > 0
              ? `決めていない出番 ${pending} / ${video.appearanceList.length}`
              : null,
          ]
            .filter(Boolean)
            .join(" ・ ")}
          {video.postId && (
            <>
              {" ・ "}
              <Link to={`/posts/${video.postId}`}>元の投稿</Link>
            </>
          )}
        </p>
      </div>

      {excluded && (
        <div className="notice clip-notice">
          <span>
            {video.excludedBy === "rule"
              ? "短い動画なので、自動で切り抜き対象外になっています。このままでも、残す所を選べます。"
              : "切り抜き対象外にした動画です。"}
          </span>
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={() => void exclude()}
          >
            切り抜く方に戻す
          </button>
        </div>
      )}
      {!excluded && video.scan?.state !== "done" && (
        <div className="notice clip-notice">
          <span>
            {video.scan?.state === "failed"
              ? `夜の処理で読めませんでした（${video.scan.error ?? "理由不明"}）。`
              : "まだ調べていない動画です。夜の処理で調べます。"}
            待たずに、自分で範囲を選んで残すこともできます。
          </span>
        </div>
      )}
      {!excluded && video.scan?.state === "done" && pending === 0 && (
        <div className="notice clip-notice" role="status">
          <span>
            {video.appearanceList.length > 0
              ? "この動画の出番は、すべて決めました。"
              : video.clipList.length > 0
                ? "残した切り抜きがあります。"
                : "本人の出番は見つかりませんでした。映っている所があれば自分で選び、無ければ対象外にしてください。"}
          </span>
          {video.nextTodo && (
            <Link className="button small primary" to={`/clips/${video.nextTodo}`}>
              次の動画へ
            </Link>
          )}
        </div>
      )}

      <div className="clip-editor-main">
        <div className="clip-view">
          <ClipPlayer
            ref={player}
            assetId={video.assetId}
            title={title}
            range={range}
            mode={mode}
            onTime={setAt}
          />
          <Timeline
            video={video}
            length={length}
            range={range}
            at={at}
            target={target}
            onSeek={(ms) => player.current?.seek(ms)}
            onAppearance={(a) => show(ofAppearance(video, a))}
            onClip={(c) => show(ofClip(c))}
          />
        </div>
        <div className="clip-controls panel panel-pad" role="group" aria-label="範囲を決める">
          <div className="clip-controls-head">
            <h2>{heading}</h2>
            <div className="tabs" role="group" aria-label="再生のしかた">
              <button
                type="button"
                className="tab"
                aria-pressed={mode === "clip"}
                onClick={() => changeMode("clip")}
              >
                切り抜きだけ
              </button>
              <button
                type="button"
                className="tab"
                aria-pressed={mode === "around"}
                onClick={() => changeMode("around")}
              >
                前後も見る
              </button>
            </div>
          </div>
          <div className="clip-edges">
            <RangeEdge
              label="始まり"
              ms={range?.startMs ?? null}
              disabled={!range}
              onStep={(by) => range && setRange(nudge(video.scenes, range, "start", by))}
              onNow={() => edgeNow("start")}
            />
            <RangeEdge
              label="終わり"
              ms={range?.endMs ?? null}
              disabled={!range}
              onStep={(by) => range && setRange(nudge(video.scenes, range, "end", by))}
              onNow={() => edgeNow("end")}
            />
            <span className="quiet">
              {range
                ? `長さ ${lengthLabel(range.endMs - range.startMs)}`
                : "下の場面を押すと、範囲を選べます"}
            </span>
          </div>
          {appearance && !deciding ? (
            <div className="clip-decide">
              <span>
                {STATE_LABELS[appearance.state]}
                {appearance.reviewedByName && `（${appearance.reviewedByName}）`}
              </span>
              <button
                type="button"
                className="button small"
                disabled={busy}
                onClick={() => undo(appearance)}
              >
                決め直す
              </button>
            </div>
          ) : (
            <>
              <label className="clip-memo">
                <span>メモ（なくてもよい）</span>
                <input
                  type="text"
                  value={choice.memo}
                  maxLength={500}
                  placeholder="何をしている所か"
                  onChange={(e) => {
                    const memo = e.target.value;
                    setChoice((c) => ({ ...c, memo }));
                  }}
                />
              </label>
              <div className="clip-decide">
                <button
                  type="button"
                  className="button primary"
                  disabled={busy || !usable}
                  onClick={() => keep()}
                >
                  {clip ? "この範囲に直す" : "残す"} <kbd>A</kbd>
                </button>
                {deciding && (
                  <>
                    <button
                      type="button"
                      className="button"
                      disabled={busy || !usable}
                      onClick={() => keep(true)}
                    >
                      残して続きも選ぶ <kbd>C</kbd>
                    </button>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => turnDown("dismiss")}
                    >
                      {alreadyKept ? "残りは見送る" : "見送る"} <kbd>R</kbd>
                    </button>
                    {!alreadyKept && (
                      <button
                        type="button"
                        className="button"
                        disabled={busy}
                        onClick={() => turnDown("reject")}
                      >
                        本人ではない <kbd>N</kbd>
                      </button>
                    )}
                  </>
                )}
              </div>
            </>
          )}
          <div aria-live="polite">
            {message && <p className="quiet">{message}</p>}
            {failure && (
              <p className="error" role="alert">
                {failure}
              </p>
            )}
          </div>
        </div>

        <aside className="clip-lists">
          <section aria-labelledby="clip-appearances">
            <h2 id="clip-appearances">本人の出番</h2>
            {video.appearanceList.length === 0 ? (
              <p className="quiet">見つかっていません。</p>
            ) : (
              <ol className="clip-side-list">
                {video.appearanceList.map((a, i) => (
                  <li key={a.id}>
                    <button
                      type="button"
                      className="clip-side-item"
                      aria-pressed={appearance?.id === a.id}
                      onClick={() => show(ofAppearance(video, a))}
                    >
                      <span className="clip-side-time">
                        {i + 1}. {clock(a.startMs)}–{clock(a.endMs)}
                      </span>
                      <span className={`clip-state is-${a.state}`}>{STATE_LABELS[a.state]}</span>
                      <span className="quiet">
                        {lengthLabel(a.endMs - a.startMs)} ・ 似ている度 {Math.round(a.score * 100)}
                        {a.closeup && " ・ 大きく映る"}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>
          <section aria-labelledby="clip-kept">
            <h2 id="clip-kept">残した切り抜き</h2>
            {video.clipList.length === 0 ? (
              <p className="quiet">まだありません。</p>
            ) : (
              <ul className="clip-side-list">
                {video.clipList.map((c) => (
                  <li key={c.id} className="clip-side-clip">
                    <button
                      type="button"
                      className="clip-side-item"
                      aria-pressed={clip?.id === c.id}
                      aria-label={`${clock(c.startMs)}–${clock(c.endMs)} の切り抜きを開く`}
                      onClick={() => show(ofClip(c))}
                    >
                      <span className="clip-side-time">
                        {clock(c.startMs)}–{clock(c.endMs)}
                      </span>
                      <span className="quiet">
                        {lengthLabel(c.endMs - c.startMs)}
                        {c.memo && ` ・ ${c.memo}`}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="button small"
                      disabled={busy}
                      onClick={() => removeClip(c)}
                    >
                      消す
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="button small" onClick={() => setChoice(FREE)}>
              自分で範囲を選ぶ
            </button>
          </section>
          {!excluded && (
            <button
              type="button"
              className="button small clip-exclude"
              disabled={busy}
              onClick={() => void exclude()}
            >
              この動画は切り抜き対象外 <kbd>O</kbd>
            </button>
          )}
          <ShortcutHint onOpen={() => setHelpOpen(true)} />
        </aside>
        <section className="clip-scenes" aria-labelledby="clip-scenes">
          <h2 id="clip-scenes">場面</h2>
          <p className="quiet">
            範囲の外を押すとそこまで広がり、中を押すとそこまで縮みます。●
            は本人の候補が映っている場面です。
          </p>
          <SceneGrid video={video} range={range} at={at} onPick={pick} />
        </section>
      </div>
      <ShortcutHelp items={KEYS} open={helpOpen} onClose={() => setHelpOpen(false)} />
    </section>
  );
}

export function ClipEditorPage() {
  const { source, viewer } = useApp();
  const { sha256 = "" } = useParams();
  const [params] = useSearchParams();
  const usable = viewer.canWork && "getVideo" in source;
  const [video] = useLoad(
    () => (usable ? source.getVideo!(sha256) : Promise.resolve(null)),
    [source, sha256, usable],
  );
  if (!usable) {
    return (
      <section className="page narrow">
        <h1 className="page-title">切り抜き</h1>
        <p>切り抜きの画面は、作業者と運営者が使えます。</p>
      </section>
    );
  }
  if (video.status === "loading") return <p className="quiet">読み込んでいます</p>;
  if (video.status === "error") {
    return (
      <section className="page narrow">
        <BackLink to="/clips">切り抜き</BackLink>
        <p className="error" role="alert">
          読めませんでした: {video.error.message}
        </p>
      </section>
    );
  }
  return video.data ? (
    <Editor key={video.data.sha256} initial={video.data} clipId={params.get("clip")} />
  ) : null;
}
