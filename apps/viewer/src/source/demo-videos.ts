// デモ版の切り抜き（動画の出番を確かめ、残す範囲を決める。設計書 決定記録 0097）。データはすべて架空
//
// 一覧の分け方・決めたときの動きは本番（API）と同じ。動画そのものは無いので、再生はできない。

import {
  type SceneSheet,
  SourceError,
  type VideoAppearance,
  type VideoClip,
  type VideoClipCard,
  type VideoDecision,
  type VideoDetail,
  type VideoList,
  type VideoScene,
  type VideoSummary,
  type VideoView,
} from "./types.ts";

const SHORT_MS = 3 * 60 * 1000;
const PAGE = 50;
const SUBJECT = "見本 花子";
const FRIEND = "見本 さくら";
const REVIEWER = "デモの運営者";

interface DemoVideo {
  sha256: string;
  title: string;
  channelName: string;
  publishedOn: string;
  durationMs: number;
  scan: VideoSummary["scan"];
  decision: "needed" | "not_needed" | null;
  reviewedAt: string | null;
  scenes: VideoScene[];
  chapters: { startMs: number; endMs: number }[];
  appearances: VideoAppearance[];
  clips: VideoClip[];
}

const sheetOf = (scenes: VideoScene[]): SceneSheet[] =>
  scenes.length === 0
    ? []
    : [{ columns: 10, count: scenes.length, tileWidth: 160, tileHeight: 90 }];

/** 秒数の並びから場面を作る。印（*）の付いた場面に本人が映っている */
function scenesOf(marks: string, seconds: number[]): VideoScene[] {
  let at = 0;
  return [...marks].map((mark, i) => {
    const startMs = at;
    at += (seconds[i % seconds.length] ?? 5) * 1000;
    const people = mark === "*" ? [SUBJECT] : mark === "+" ? [SUBJECT, FRIEND] : [];
    return { startMs, endMs: at, people };
  });
}

/** 本人の映る場面が続く所を出番にする（間の 1 場面まではつなぐ） */
function appearancesOf(prefix: string, scenes: VideoScene[]): VideoAppearance[] {
  const out: VideoAppearance[] = [];
  let gap = 9;
  for (const s of scenes) {
    if (!s.people.includes(SUBJECT)) {
      gap++;
      continue;
    }
    const last = out.at(-1);
    const length = s.endMs - s.startMs;
    if (last && gap <= 1) {
      last.endMs = s.endMs;
      last.presenceMs += length;
    } else {
      out.push({
        id: `${prefix}-0000-4000-8000-${String(out.length + 1).padStart(12, "0")}`,
        label: SUBJECT,
        startMs: s.startMs,
        endMs: s.endMs,
        presenceMs: length,
        score: 0.62 - out.length * 0.07,
        closeup: out.length % 2 === 0,
        state: "pending",
        reviewedAt: null,
        reviewedByName: null,
      });
    }
    gap = 0;
  }
  return out;
}

const scanned = { state: "done" as const, error: null, scannedAt: "2026-12-28T00:55:00+09:00" };

function sampleVideos(): DemoVideo[] {
  const long = scenesOf(
    "...**+*..........+**.***.............***+*..........",
    [8, 6, 9, 5, 7, 10],
  );
  const making = scenesOf("*..**.*......*+*....", [9, 8, 10, 7]);
  const short = scenesOf("*", [8]);
  const end = (s: VideoScene[]) => s.at(-1)?.endMs ?? 0;
  const video = (
    n: number,
    title: string,
    channelName: string,
    scenes: VideoScene[],
    over: Partial<DemoVideo> = {},
  ): DemoVideo => ({
    sha256: String(n).repeat(64),
    title,
    channelName,
    publishedOn: `2026-12-${String(28 - n * 2).padStart(2, "0")}`,
    durationMs: end(scenes),
    scan: scanned,
    decision: null,
    reviewedAt: null,
    scenes,
    chapters: [{ startMs: 0, endMs: end(scenes) }],
    appearances: appearancesOf(`c097000${n}`, scenes),
    clips: [],
    ...over,
  });
  const half = long[Math.floor(long.length / 2)]!.startMs;
  return [
    video(1, "見本の番組 第12回", "見本テレビ", long, {
      chapters: [
        { startMs: 0, endMs: half },
        { startMs: half, endMs: end(long) },
      ],
    }),
    // 長いのに出番が見つからなかった動画（見落としを自分で選べる）と、短いが人が候補に戻せる動画
    video(2, "見本の撮影メイキング", "見本チャンネル", making, { durationMs: 200_000 }),
    video(3, "見本のあいさつ", "見本メッセージ", short),
    video(4, "見本の告知", "見本メッセージ", scenesOf("*.", [6, 5])),
    video(5, "見本の配信（きのう保存）", "見本配信", [], {
      durationMs: 45 * 60_000,
      scan: null,
      chapters: [],
    }),
    video(6, "見本の古い映像", "見本配信", [], {
      durationMs: 12 * 60_000,
      scan: { state: "failed", error: "映像がありません", scannedAt: scanned.scannedAt },
      chapters: [],
    }),
  ];
}

export class DemoVideos {
  videos: DemoVideo[] = sampleVideos();
  private seq = 0;

  private now(): string {
    return new Date(Date.now() + this.seq).toISOString();
  }

  private viewOf(v: DemoVideo): VideoView {
    if (v.decision === "not_needed") return "excluded";
    if (v.decision === null && v.durationMs < SHORT_MS) return "excluded";
    if (v.scan?.state !== "done") return "waiting";
    const pending = v.appearances.some((a) => a.state === "pending");
    return !pending && (v.appearances.length > 0 || v.clips.length > 0) ? "finished" : "todo";
  }

  private summary(v: DemoVideo): VideoSummary {
    const view = this.viewOf(v);
    return {
      sha256: v.sha256,
      assetId: `d0970000-0000-4000-8000-${v.sha256.slice(0, 12)}`,
      postId: null,
      title: v.title,
      publishedOn: v.publishedOn,
      channelName: v.channelName,
      durationMs: v.durationMs,
      view,
      scan: v.scan,
      appearances: v.appearances.length,
      pending: v.appearances.filter((a) => a.state === "pending").length,
      presenceMs: v.appearances
        .filter((a) => a.state !== "rejected")
        .reduce((n, a) => n + a.presenceMs, 0),
      clips: v.clips.length,
      excludedBy: view === "excluded" ? (v.decision ? "human" : "rule") : null,
      reviewedAt: v.reviewedAt,
      reviewedByName: v.reviewedAt ? REVIEWER : null,
    };
  }

  private find(sha256: string): DemoVideo {
    const v = this.videos.find((x) => x.sha256 === sha256);
    if (!v) throw new SourceError("見つかりません", 404);
    return v;
  }

  todoCount(): number {
    return this.videos.filter((v) => this.viewOf(v) === "todo").length;
  }

  list(view: VideoView, offset: number): VideoList {
    const all = this.videos.map((v) => this.summary(v));
    const count = (w: VideoView) => all.filter((v) => v.view === w).length;
    return {
      counts: {
        todo: count("todo"),
        finished: count("finished"),
        excluded: count("excluded"),
        waiting: count("waiting"),
        clips: this.videos.reduce((n, v) => n + v.clips.length, 0),
      },
      lastScannedAt: scanned.scannedAt,
      shortVideoMs: SHORT_MS,
      items: all.filter((v) => v.view === view).slice(offset, offset + PAGE),
    };
  }

  get(sha256: string): VideoDetail {
    const v = this.find(sha256);
    const at = this.videos.indexOf(v);
    const order = [...this.videos.slice(at + 1), ...this.videos.slice(0, at)];
    const summary = this.summary(v);
    return structuredClone({
      ...summary,
      people: [
        { label: SUBJECT, presenceMs: summary.presenceMs },
        ...(v.scenes.some((s) => s.people.includes(FRIEND))
          ? [{ label: FRIEND, presenceMs: 12_000 }]
          : []),
      ],
      scenes: v.scenes,
      chapters: v.chapters,
      sheets: sheetOf(v.scenes),
      sheetsVersion: v.scan?.scannedAt ?? null,
      appearanceList: v.appearances,
      clipList: [...v.clips].sort((a, b) => a.startMs - b.startMs),
      nextTodo: order.find((x) => this.viewOf(x) === "todo")?.sha256 ?? null,
    });
  }

  review(sha256s: string[], decision: "needed" | "not_needed"): void {
    for (const sha of sha256s) {
      const v = this.find(sha);
      v.decision = decision;
      v.reviewedAt = this.now();
    }
  }

  decide(sha256: string, d: VideoDecision): string | null {
    const v = this.find(sha256);
    const appearance = d.appearanceId
      ? v.appearances.find((a) => a.id === d.appearanceId)
      : undefined;
    if (d.appearanceId && appearance?.state !== "pending") {
      throw new SourceError("この出番は、もう決めてあります", 409);
    }
    let id: string | null = null;
    if (d.action === "keep") {
      id = `c0970000-0000-4000-9000-${String(++this.seq).padStart(12, "0")}`;
      v.clips.push({
        id,
        appearanceId: d.appearanceId ?? null,
        startMs: d.startMs,
        endMs: d.endMs,
        memo: d.memo?.trim() || null,
        createdAt: this.now(),
        createdByName: REVIEWER,
      });
      if (d.more) return id;
    }
    if (appearance) {
      const kept = v.clips.some((c) => c.appearanceId === appearance.id);
      if (kept && d.action === "reject") {
        throw new SourceError("この出番から残した切り抜きがあります", 409);
      }
      appearance.state = kept ? "kept" : d.action === "reject" ? "rejected" : "dismissed";
      appearance.reviewedAt = this.now();
      appearance.reviewedByName = REVIEWER;
    }
    return id;
  }

  undo(appearanceId: string): void {
    for (const v of this.videos) {
      const a = v.appearances.find((x) => x.id === appearanceId);
      if (!a) continue;
      Object.assign(a, { state: "pending", reviewedAt: null, reviewedByName: null });
      v.clips = v.clips.filter((c) => c.appearanceId !== appearanceId);
      return;
    }
    throw new SourceError("見つかりません", 404);
  }

  clips(offset: number): { total: number; items: VideoClipCard[] } {
    const all = this.videos.flatMap((v) =>
      v.clips.map((c): VideoClipCard => {
        const middle = (c.startMs + c.endMs) / 2;
        const index = v.scenes.findIndex((s) => middle >= s.startMs && middle < s.endMs);
        const sheet = sheetOf(v.scenes)[0];
        const s = this.summary(v);
        return {
          ...c,
          sha256: v.sha256,
          assetId: s.assetId,
          postId: null,
          title: v.title,
          publishedOn: v.publishedOn,
          channelName: v.channelName,
          tile: sheet && index >= 0 ? { ...sheet, sheet: 0, index } : null,
          sheetsVersion: v.scan?.scannedAt ?? null,
        };
      }),
    );
    all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { total: all.length, items: structuredClone(all.slice(offset, offset + PAGE)) };
  }

  updateClip(id: string, clip: { startMs: number; endMs: number; memo: string }): void {
    const found = this.videos.flatMap((v) => v.clips).find((c) => c.id === id);
    if (!found) throw new SourceError("見つかりません", 404);
    Object.assign(found, { ...clip, memo: clip.memo.trim() || null });
  }

  removeClip(id: string): void {
    for (const v of this.videos) {
      const clip = v.clips.find((c) => c.id === id);
      if (!clip) continue;
      v.clips = v.clips.filter((c) => c.id !== id);
      const a = v.appearances.find((x) => x.id === clip.appearanceId);
      if (a && !v.clips.some((c) => c.appearanceId === a.id)) {
        Object.assign(a, { state: "pending", reviewedAt: null, reviewedByName: null });
      }
      return;
    }
    throw new SourceError("見つかりません", 404);
  }

  /** 場面の小さい画像の見本（番号と、本人のいる場面の印だけの絵） */
  sheet(sha256: string): string | null {
    const v = this.videos.find((x) => x.sha256 === sha256);
    const sheet = v ? sheetOf(v.scenes)[0] : undefined;
    if (!v || !sheet) return null;
    const { columns, tileWidth: w, tileHeight: h } = sheet;
    const rows = Math.ceil(v.scenes.length / columns);
    const tiles = v.scenes.map((s, i) => {
      const x = (i % columns) * w;
      const y = Math.floor(i / columns) * h;
      const mine = s.people.includes(SUBJECT);
      const hue = (Math.floor(i / 5) * 47 + 200) % 360;
      return (
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="hsl(${hue} 30% ${mine ? 62 : 38}%)"/>` +
        (mine
          ? `<circle cx="${x + w / 2}" cy="${y + 38}" r="17" fill="#fff" opacity=".85"/>` +
            `<rect x="${x + w / 2 - 28}" y="${y + 58}" width="56" height="32" rx="14" fill="#fff" opacity=".85"/>`
          : `<rect x="${x + 30}" y="${y + 30}" width="100" height="34" rx="6" fill="#fff" opacity=".18"/>`)
      );
    });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${columns * w}" height="${rows * h}">${tiles.join("")}</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }
}
