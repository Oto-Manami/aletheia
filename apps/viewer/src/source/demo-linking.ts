// デモ版の紐付け（出来事の付いていない画像を出来事に付ける。設計書 決定記録 0092）。データはすべて架空
//
// 候補の並べ方は本番（API）を簡単にしたもの: 本文の名前（題名・別名）・題名の一部・この記事でもう付けた出来事・
// 日付の近さ

import { placeholderImage } from "./demo-data.ts";
import type { DemoEvents } from "./demo-events.ts";
import {
  type LinkingCandidate,
  type LinkingCard,
  type LinkingEvent,
  type LinkingList,
  type LinkingQuery,
  type LinkingReason,
  SourceError,
} from "./types.ts";

interface DemoLinkingImage {
  assetId: string;
  previewUrl: string;
  own: boolean;
  events: string[];
  decision: "out_of_scope" | "event_created" | null;
  answeredAt: string | null;
}

interface DemoLinkingPost {
  id: string;
  title: string;
  authorName: string;
  channelName: string;
  channelKind: string;
  publishedAt: string;
  text: string;
  images: DemoLinkingImage[];
}

const image = (post: number, n: number, hue: number, own: boolean): DemoLinkingImage => ({
  assetId: `d0920000-0000-4000-8000-${String(post * 10 + n).padStart(12, "0")}`,
  previewUrl: placeholderImage(`写真 ${n}`, hue),
  own,
  events: [],
  decision: null,
  answeredAt: null,
});

function demoPosts(): DemoLinkingPost[] {
  return [
    {
      id: "d0920000-0000-4000-8000-000000000001",
      title: "冬の公演、ありがとうございました",
      authorName: "試験 花子",
      channelName: "試験 花子 公式ブログ",
      channelKind: "blog",
      publishedAt: "2026-12-03T21:10:00+09:00",
      text: "冬の試験公演の楽屋で撮ってもらった写真と、この前の月刊ミホンの撮影のオフショットです。",
      images: [
        image(1, 1, 200, true),
        image(1, 2, 210, true),
        image(1, 3, 30, true),
        image(1, 4, 40, true),
      ],
    },
    {
      id: "d0920000-0000-4000-8000-000000000002",
      title: "おやすみなさい",
      authorName: "見本 さくら",
      channelName: "見本 さくら 公式ブログ",
      channelKind: "blog",
      publishedAt: "2026-11-24T22:00:00+09:00",
      text: "花子と一緒に撮った写真です。また遊ぼうね。",
      images: [image(2, 1, 320, false), image(2, 2, 330, false)],
    },
    {
      id: "d0920000-0000-4000-8000-000000000003",
      title: "今日のごはん",
      authorName: "試験 花子",
      channelName: "試験 花子 公式ブログ",
      channelKind: "blog",
      publishedAt: "2026-11-12T19:30:00+09:00",
      text: "今日はオムライスを作りました。",
      images: [image(3, 1, 90, true)],
    },
  ];
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
const DAY = 24 * 60 * 60 * 1000;
const jstDate = (iso: string) =>
  new Date(Date.parse(iso) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

export class DemoLinking {
  private posts = demoPosts();

  /**
   * @param events 出来事
   * @param eventImages 出来事に付いている画像（デモ版の素材）。候補の代表の写真に使う
   */
  constructor(
    private events: DemoEvents,
    private eventImages: (eventId: string) => { assetId: string; previewUrl: string }[] = () => [],
  ) {}

  /** 代表の写真（ほかの記事でその出来事に付けた画像 → 出来事の素材 → 日程のまとまりの素材） */
  private cover(eventId: string, parentId: string | null, postId: string) {
    const linked = this.posts
      .filter((p) => p.id !== postId)
      .flatMap((p) => p.images)
      .find((i) => i.events.includes(eventId));
    if (linked) return { fileAssetId: linked.assetId, previewUrl: linked.previewUrl };
    const material =
      this.eventImages(eventId)[0] ?? (parentId ? this.eventImages(parentId)[0] : undefined);
    return material ? { fileAssetId: material.assetId, previewUrl: material.previewUrl } : null;
  }

  private eventRef(id: string): LinkingEvent | null {
    const e = this.events.linkingEvents().find((x) => x.id === id);
    return e
      ? {
          id: e.id,
          title: e.title,
          kind: e.kind,
          startsOn: e.startsOn,
          endsOn: e.endsOn,
          datePrecision: e.datePrecision,
          parentId: e.parentId,
          parentTitle: e.parentTitle,
          part: e.part,
        }
      : null;
  }

  private answered = (i: DemoLinkingImage) => i.events.length > 0 || i.decision === "out_of_scope";

  private candidates(post: DemoLinkingPost): LinkingCandidate[] {
    const date = jstDate(post.publishedAt);
    const from = new Date(`${date}T00:00:00Z`);
    from.setUTCMonth(from.getUTCMonth() - 3);
    const fromDate = from.toISOString().slice(0, 10);
    const toDate = new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
    const text = normalize(post.text);
    const used = new Set(post.images.flatMap((i) => i.events));
    const out: LinkingCandidate[] = [];
    for (const e of this.events.linkingEvents()) {
      const end = e.endsOn ?? e.startsOn;
      if (!e.startsOn || !end || end < fromDate || e.startsOn > toDate) continue;
      if (e.subjectStatus === "not_appearing" || e.subjectStatus === "cancelled") continue;
      const reasons: LinkingReason[] = [];
      const names = [e.title, e.parentTitle, ...e.aliases]
        .filter((n): n is string => !!n)
        .map(normalize);
      const name = names.find((n) => n.length >= 2 && text.includes(n));
      if (name) reasons.push({ kind: "name", strength: "strong", text: `本文に「${name}」` });
      else {
        const part = [e.title, e.parentTitle]
          .flatMap((t) => (t ?? "").normalize("NFKC").split(/[\s『』「」（）()]+/u))
          .map(normalize)
          .find((w) => [...w].length >= 4 && text.includes(w));
        if (part)
          reasons.push({ kind: "title_part", strength: "medium", text: `本文に「${part}」` });
      }
      const isUsed = used.has(e.id);
      if (isUsed) reasons.push({ kind: "used", strength: "medium", text: "この記事でもう付けた" });
      const daysAfter = Math.round(
        (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${end}T00:00:00Z`)) / DAY,
      );
      if (daysAfter <= 1) {
        reasons.push({
          kind: "date",
          strength: "weak",
          text: daysAfter < 0 ? "投稿の翌日" : daysAfter === 0 ? "投稿と同じ日" : "投稿の前日",
        });
      }
      const weight = { strong: 3, medium: 1.5, weak: 0 } as const;
      const score =
        reasons.reduce((s, r) => s + weight[r.strength], 0) +
        (daysAfter < 0 ? 0.5 : 1 / (1 + daysAfter / 7));
      const ref = this.eventRef(e.id);
      if (!ref) continue;
      out.push({
        event: ref,
        score: Math.round(score * 100) / 100,
        strong: reasons.some((r) => r.strength === "strong"),
        daysAfter,
        reasons,
        usedInPost: isUsed,
        subjectStatus: e.subjectStatus,
        statusEventId: e.statusEventId,
      });
    }
    return out.sort((a, b) => b.score - a.score || a.event.id.localeCompare(b.event.id));
  }

  list(query: LinkingQuery): LinkingList {
    const remaining = (p: DemoLinkingPost) => p.images.filter((i) => !this.answered(i)).length;
    const todo = this.posts.filter((p) => remaining(p) > 0);
    const done = this.posts.filter(
      (p) => remaining(p) === 0 && p.images.some((i) => i.events.length > 0 || i.decision),
    );
    const rows = (query.tab === "todo" ? todo : done)
      .filter(
        (p) =>
          query.target === "all" ||
          (query.target === "own" ? p.images.some((i) => i.own) : p.images.some((i) => !i.own)),
      )
      .map((p) => ({ post: p, candidates: this.candidates(p) }));
    const kinds = [...new Set(rows.map((r) => r.post.channelKind))].map((kind) => ({
      kind,
      count: rows.filter((r) => r.post.channelKind === kind).length,
    }));
    const byKind = rows.filter((r) => !query.kind || r.post.channelKind === query.kind);
    const events = new Map<string, LinkingEvent & { count: number }>();
    for (const r of byKind) {
      for (const c of r.candidates.slice(0, 5)) {
        events.set(c.event.id, { ...c.event, count: (events.get(c.event.id)?.count ?? 0) + 1 });
      }
    }
    // まとまりを選んだら、その日程が候補の記事も出す
    const hasEvent = (r: (typeof rows)[number]) =>
      r.candidates
        .slice(0, 5)
        .some((c) => c.event.id === query.eventId || c.event.parentId === query.eventId);
    const filtered = byKind
      .filter((r) => !query.eventId || hasEvent(r))
      .filter((r) => !query.strong || r.candidates[0]?.strong);
    if (query.eventId && !events.has(query.eventId)) {
      const e = this.events.summaryOf(query.eventId);
      if (e) events.set(e.id, { ...e, count: byKind.filter(hasEvent).length });
    }
    filtered.sort((a, b) => {
      switch (query.sort) {
        case "published_asc":
          return a.post.publishedAt.localeCompare(b.post.publishedAt);
        case "strength":
          return (b.candidates[0]?.score ?? 0) - (a.candidates[0]?.score ?? 0);
        case "remaining":
          return remaining(b.post) - remaining(a.post);
        default:
          return b.post.publishedAt.localeCompare(a.post.publishedAt);
      }
    });
    return {
      total: filtered.length,
      counts: { todo: todo.length, done: done.length },
      kinds,
      events: [...events.values()].sort((a, b) => b.count - a.count),
      items: filtered.map(({ post, candidates }) => {
        const best = candidates[0];
        return {
          postId: post.id,
          title: post.title,
          authorName: post.authorName,
          channelName: post.channelName,
          channelKind: post.channelKind,
          publishedAt: post.publishedAt,
          imagesTotal: post.images.length,
          imagesRemaining: remaining(post),
          best: best ? { event: best.event, strong: best.strong, reasons: best.reasons } : null,
        };
      }),
    };
  }

  card(postId: string): LinkingCard {
    const post = this.posts.find((p) => p.id === postId);
    if (!post) throw new SourceError("紐付けの対象の画像がありません", 404);
    return {
      post: {
        id: post.id,
        title: post.title,
        url: null,
        publishedAt: post.publishedAt,
        channelName: post.channelName,
        channelKind: post.channelKind,
        authorName: post.authorName,
        text: post.text,
      },
      images: post.images.map((i) => ({
        assetId: i.assetId,
        fileAssetId: i.assetId,
        previewUrl: i.previewUrl,
        own: i.own,
        events: i.events.map((id) => this.eventRef(id)).filter((e): e is LinkingEvent => !!e),
        decision: i.decision,
      })),
      candidates: this.candidates(post)
        .slice(0, 8)
        .map((c) => ({ ...c, cover: this.cover(c.event.id, c.event.parentId, post.id) })),
      monthsBefore: 3,
    };
  }

  private image(assetId: string): DemoLinkingImage {
    const found = this.posts.flatMap((p) => p.images).find((i) => i.assetId === assetId);
    if (!found) throw new SourceError("画像が見つかりません", 404);
    return found;
  }

  link(assetIds: string[], eventId: string, created?: boolean): void {
    if (!this.eventRef(eventId)) throw new SourceError("出来事が見つかりません", 404);
    for (const id of assetIds) {
      const i = this.image(id);
      if (!i.events.includes(eventId)) i.events.push(eventId);
      if (i.decision === "out_of_scope") i.decision = null;
      if (created) i.decision = "event_created";
      i.answeredAt = new Date().toISOString();
    }
  }

  unlink(assetId: string, eventId: string): void {
    const i = this.image(assetId);
    i.events = i.events.filter((e) => e !== eventId);
    if (i.decision === "event_created" && i.events.length === 0) i.decision = null;
  }

  unrelated(assetIds: string[]): void {
    for (const id of assetIds) {
      const i = this.image(id);
      if (i.events.length > 0) {
        throw new SourceError(
          "出来事が付いている画像は「関係ない」にできません。先に出来事を外してください",
          409,
        );
      }
      i.decision = "out_of_scope";
      i.answeredAt = new Date().toISOString();
    }
  }

  undo(assetId: string): void {
    const i = this.image(assetId);
    if (i.decision === "out_of_scope") i.decision = null;
  }

  /** 出来事の付いていない画像の数 */
  count(): number {
    return this.posts.flatMap((p) => p.images).filter((i) => !this.answered(i)).length;
  }
}
