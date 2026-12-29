// 切り抜きの範囲を、場面の区切りに合わせて動かす（設計書 決定記録 0097）。時刻は動画の始まりからのミリ秒
import type { VideoAppearance, VideoClip, VideoDetail, VideoScene } from "./source/types.ts";

export interface ClipRange {
  startMs: number;
  endMs: number;
}

/** 切り抜きの短さの下限（API と同じ） */
export const MIN_CLIP_MS = 500;

/** 1:02:03 の形。long なら 1 時間より短くても時を付けない（12:05 など） */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** 長さ（「12 秒」「3 分 5 秒」） */
export function lengthLabel(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  return s % 60 === 0 ? `${m} 分` : `${m} 分 ${s % 60} 秒`;
}

/** 範囲と重なる場面の、最初と最後の番号（重ならなければ null） */
export function selectedScenes(
  scenes: readonly VideoScene[],
  range: ClipRange | null,
): { first: number; last: number } | null {
  if (!range) return null;
  const first = scenes.findIndex((s) => s.endMs > range.startMs);
  if (first < 0 || scenes[first]!.startMs >= range.endMs) return null;
  let last = first;
  while (last + 1 < scenes.length && scenes[last + 1]!.startMs < range.endMs) last++;
  return { first, last };
}

/**
 * 場面を押したときの新しい範囲。外の場面なら、そこまで広げる。中の場面なら、近い方の端をそこに合わせる。
 * まだ範囲が無ければ、その場面だけを選ぶ
 */
export function pickScene(
  scenes: readonly VideoScene[],
  range: ClipRange | null,
  index: number,
): ClipRange | null {
  const scene = scenes[index];
  if (!scene) return range;
  const sel = selectedScenes(scenes, range);
  if (!range || !sel) return { startMs: scene.startMs, endMs: scene.endMs };
  if (index < sel.first) return { ...range, startMs: scene.startMs };
  if (index > sel.last) return { ...range, endMs: scene.endMs };
  return index - sel.first < sel.last - index
    ? { ...range, startMs: scene.startMs }
    : { ...range, endMs: scene.endMs };
}

/** 始まり・終わりを、1 場面ぶん前（-1）・後（+1）の区切りに動かす。動かせなければそのまま */
export function nudge(
  scenes: readonly VideoScene[],
  range: ClipRange,
  edge: "start" | "end",
  step: -1 | 1,
): ClipRange {
  const now = edge === "start" ? range.startMs : range.endMs;
  const marks = scenes.map((s) => (edge === "start" ? s.startMs : s.endMs));
  const next = step < 0 ? marks.findLast((m) => m < now) : marks.find((m) => m > now);
  if (next === undefined) return range;
  const moved = edge === "start" ? { ...range, startMs: next } : { ...range, endMs: next };
  return moved.endMs - moved.startMs >= MIN_CLIP_MS ? moved : range;
}

/**
 * 出番を選んだときの初めの範囲。前に途中まで残していれば、その続きから。最後まで残してあれば null
 * （同じ範囲を 2 度残さないように、自分で選んでもらう）
 */
export function initialRange(a: VideoAppearance, clips: readonly VideoClip[]): ClipRange | null {
  const done = clips.filter((c) => c.appearanceId === a.id).map((c) => c.endMs);
  const from = Math.max(a.startMs, ...done);
  return a.endMs - from >= MIN_CLIP_MS ? { startMs: from, endMs: a.endMs } : null;
}

/** 次に決める出番: fromMs より後の決めていない出番。無ければ、最初の決めていない出番 */
export function nextPending(video: VideoDetail, fromMs: number): VideoAppearance | null {
  const pending = video.appearanceList.filter((a) => a.state === "pending");
  return pending.find((a) => a.startMs >= fromMs) ?? pending[0] ?? null;
}
