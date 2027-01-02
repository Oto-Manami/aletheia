// デモ版の窓口: 架空のデータを手元に持ち、承認などはその場で反映する（どこにも送らない）

import type { AccountService } from "@aletheia/intake/accounts";
import { type DraftInput, draftSchema } from "@aletheia/intake/draft";
import {
  ACCOUNT_OWNERS,
  DEMO_GENERATION,
  DEMO_SUBJECT,
  DEMO_TAGS,
  type DemoIntake,
  type DemoTriage,
  demoIntakes,
  demoPageHtml,
  demoPosts,
  demoSnsPostHtml,
  demoTriage,
  placeholderImage,
  PEOPLE,
  REFS,
} from "./demo-data.ts";
import { onlyChosenImages } from "@aletheia/intake/images";
import { proposeSubjectLinks } from "@aletheia/intake/mentions";
import { hasOnlyAuthor } from "./tags.ts";
import { postedAccountsOf } from "./posted-accounts.ts";
import { draftTitle, draftWarnings, reviewReasons, untaggedImages } from "./summarize.ts";
import { DemoEvents } from "./demo-events.ts";
import { DEMO_FACE_RUNS } from "./demo-faces.ts";
import { DemoLinking } from "./demo-linking.ts";
import { DemoVideos } from "./demo-videos.ts";
import type { EpisodeRow } from "./regular.ts";
import {
  byNewest,
  byOldest,
  bySignal,
  matchesMention,
  queryHitsOf,
  queryWords,
  TRIAGE_FILTERS,
  triageItemOf,
} from "./triage.ts";
import {
  type ApproveOutcome,
  type ArchiveSource,
  type AssetCard,
  type AssetFilter,
  type AssetOptions,
  type Dashboard,
  type Decision,
  type DiscardedItem,
  type EntityOption,
  type EventDetail,
  type EventMaterial,
  type EventInput,
  type IntakeDetail,
  type IntakeSort,
  type IntakeIssue,
  type IntakeKindCount,
  type ImageSimilarity,
  type DuplicatePair,
  type FaceDecidedItem,
  type FaceDecision,
  type FaceLearningRun,
  type FaceReviewItem,
  type FaceStats,
  type IntakeState,
  type IntakeSummary,
  type InviteView,
  type MemberView,
  type NewEntity,
  type SourcePreview,
  type PostTitleHit,
  type NameHits,
  type PostEdit,
  type PostedAccount,
  type ParticipantStatus,
  type ParticipationCheck,
  type WorkGrouping,
  type PersonEvent,
  type PersonMention,
  type PersonPost,
  type PersonSummary,
  type PersonView,
  type PostView,
  type RefLabel,
  type Role,
  type SearchHit,
  type TextSearchOptions,
  SourceError,
  type LinkingCard,
  type LinkingList,
  type LinkingQuery,
  type MenuCounts,
  type TriageCounts,
  type TriageMentionFilter,
  type TriageSort,
  type TriageSource,
  type VideoClipCard,
  type VideoDecision,
  type VideoDetail,
  type VideoList,
  type VideoView,
  type WorkChange,
  type WorkerKind,
  type WorkLog,
  type WorkLogItem,
} from "./types.ts";

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/** 一致した部分の前後を切り出し、一致した部分を囲む（データベースの検索の代わり） */
export function demoSnippet(text: string, query: string, width = 40): string | null {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return null;
  const from = Math.max(0, at - width);
  const to = Math.min(text.length, at + query.length + width);
  return (
    (from > 0 ? "…" : "") +
    escapeHtml(text.slice(from, at)) +
    `<span class="keyword">${escapeHtml(text.slice(at, at + query.length))}</span>` +
    escapeHtml(text.slice(at + query.length, to)) +
    (to < text.length ? "…" : "")
  );
}

function issuesOf(draft: unknown): IntakeIssue[] {
  const check = draftSchema.safeParse(draft);
  return check.success
    ? []
    : check.error.issues.map((i) => ({
        path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
        message: i.message,
      }));
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 見本の情報源のキーの頭から、情報源の種類（channels.kind）を決める */
const DEMO_KINDS: Record<string, string> = {
  blog: "blog",
  message: "message",
  magazine: "print",
  print: "print",
  fanclub: "fanclub",
  web: "web",
  official: "web",
  radio: "radio",
  tv: "broadcast",
  x: "sns",
  instagram: "sns",
  game: "game",
  other: "other",
};

function demoChannelKind(key: string): string | null {
  return DEMO_KINDS[key.split(":")[0] ?? ""] ?? null;
}

/** デモ版の情報源の種類（投稿は情報源の名前しか持たないので、名前から決める。検索の絞り込み用） */
const DEMO_CHANNEL_KINDS: Record<string, string> = {
  "公式ブログ（架空）": "blog",
  "『月刊ミホン』（架空）": "print",
  "Web 記事（架空）": "web",
  "ライブ配信（架空・有料）": "broadcast",
  "番組公式 YouTube（架空）": "video",
};

export class DemoSource implements ArchiveSource {
  readonly demo = true;
  private intakes: DemoIntake[];
  private posts: PostView[];
  private previews = new Map<string, Record<string, string>>();
  private pageHtml = new Map<string, Record<string, string>>();
  private invites: (InviteView & { token: string })[] = [];
  private events = new DemoEvents();
  /** 紐付けの見本（決定記録 0092） */
  // 候補の代表の写真には、出来事に付いている素材の見本の画像を使う
  readonly linking = new DemoLinking(this.events, (id) =>
    this.materialsOf(id)
      .flatMap((m) => m.images)
      .flatMap((i) => (i.previewUrl ? [{ assetId: i.assetId, previewUrl: i.previewUrl }] : [])),
  );
  private discarded: { item: DemoTriage; at: string }[] = [];
  private triage: DemoTriage[] = demoTriage().map((t) => ({
    ...t,
    // 取り込みのときと同じ規則で、言及と画像の確認の候補を付ける
    draft: DEMO_TAGS.reduce(
      (d, tag) => proposeSubjectLinks(d, tag, { purpose: "tag" }),
      proposeSubjectLinks(proposeSubjectLinks(t.draft, DEMO_SUBJECT), DEMO_GENERATION),
    ),
  }));
  private members: MemberView[] = [
    {
      discordUserId: "100000000000000001",
      role: "admin",
      displayName: "デモの運営者",
      createdAt: "2026-10-25T10:00:00+09:00",
    },
    {
      discordUserId: "100000000000000002",
      role: "viewer",
      displayName: "試験 花子",
      createdAt: "2026-10-26T21:15:00+09:00",
    },
    {
      discordUserId: "100000000000000003",
      role: "worker",
      displayName: "見本 作業者",
      createdAt: "2026-10-27T20:00:00+09:00",
    },
  ];

  constructor(private readonly latencyMs = 120) {
    this.intakes = demoIntakes();
    this.posts = demoPosts();
    const hues = [200, 32, 160, 280, 340, 90];
    for (const item of this.intakes) {
      const map: Record<string, string> = {};
      const html: Record<string, string> = {};
      (item.draft.assets ?? []).forEach((a, i) => {
        if (a.media_type === "webpage") {
          const text = (item.draft.assets ?? [])
            .flatMap((x) => x.texts ?? [])
            .map((t) => t.content)
            .join("\n");
          html[a.ref] = item.channelKey.startsWith("x:")
            ? demoSnsPostHtml(item.channelName, text, item.draft.post.published_at ?? "")
            : demoPageHtml(item.draft.post.title ?? "（題名なし）", text);
          return;
        }
        if (a.media_type !== "image") return;
        const attrs = a.attributes ?? {};
        const label =
          typeof attrs.page_label === "string"
            ? attrs.page_label
            : attrs.page_from
              ? `p.${String(attrs.page_from)}${attrs.page_to ? `–${String(attrs.page_to)}` : ""}`
              : `写真 ${i}`;
        map[a.ref] = placeholderImage(
          label,
          hues[i % hues.length]!,
          attrs.page_to ? "spread" : "portrait",
        );
      });
      this.previews.set(item.id, map);
      this.pageHtml.set(item.id, html);
    }
  }

  private async delay(): Promise<void> {
    if (this.latencyMs > 0) await wait(this.latencyMs);
  }

  private summary(item: DemoIntake): IntakeSummary {
    return {
      id: item.id,
      channelKey: item.channelKey,
      channelName: item.channelName,
      channelKind: demoChannelKind(item.channelKey),
      externalId: item.externalId,
      route: item.route,
      capturedAt: item.capturedAt,
      publishedAt: item.draft.post.published_at ?? null,
      publishedDate: item.draft.post.published_date ?? null,
      state: item.state,
      title: draftTitle(item.draft),
      classification: item.draft.post.classification ?? null,
      availability: item.draft.post.availability ?? null,
      assetCount: (item.draft.assets ?? []).length,
      warningCount: draftWarnings(item.draft, item.askAccount).length,
      reviewReasons: reviewReasons(item.draft, item.askAccount),
      untaggedImages: untaggedImages(item.draft, item.triaged === true),
      chosenImagesOnly: item.triaged === true,
      askAccount: item.askAccount ?? null,
      reviewedAt: item.reviewedAt ?? null,
      reviewedByName: item.reviewedAt ? "デモの運営者" : null,
    };
  }

  viewer() {
    return Promise.resolve({
      name: "デモの運営者",
      isMember: true,
      isAdmin: true,
      canWork: true,
      discordUserId: null,
    });
  }

  /** 見本では、似た画像の組を外から入れられる（テスト・画面の見本用） */
  duplicates: DuplicatePair[] = [];
  similar = new Map<string, ImageSimilarity[]>();

  async similarImages(intakeId: string): Promise<ImageSimilarity[]> {
    await this.delay();
    return structuredClone(this.similar.get(intakeId) ?? []);
  }

  /** 見本の作業履歴（架空。決定記録 0101） */
  workItems: WorkLogItem[] = [
    {
      id: 2,
      workedAt: "2026-12-30T12:10:00+09:00",
      kind: "ai",
      userName: "見本 運営",
      agent: "claude",
      action: "event_edit",
      label: "出来事を直した",
      targetType: "event",
      targetId: null,
      targetLabel: "架空のライブ",
      itemCount: 1,
    },
    {
      id: 1,
      workedAt: "2026-12-30T12:00:00+09:00",
      kind: "human",
      userName: "見本 運営",
      agent: null,
      action: "intake_approve",
      label: "承認した",
      targetType: "intake",
      targetId: null,
      targetLabel: "架空の投稿",
      itemCount: 1,
    },
  ];

  async workLog(filter: { kind?: WorkerKind; userId?: string; before?: number }): Promise<WorkLog> {
    await this.delay();
    return {
      items: this.workItems.filter((i) => !filter.kind || i.kind === filter.kind),
      next: null,
      workers: this.workItems.map((i) => ({
        kind: i.kind,
        userId: "u1",
        userName: i.userName,
        agent: i.agent,
        total: 1,
        week: 1,
        lastAt: i.workedAt,
      })),
    };
  }

  async workChanges(id: number): Promise<{ changes: WorkChange[]; total: number }> {
    await this.delay();
    if (id !== 2) return { changes: [], total: 0 };
    const fields = [{ column: "title", from: "架空のライフ", to: "架空のライブ" }];
    return { changes: [{ table: "events", operation: "UPDATE", fields }], total: 1 };
  }

  async listDuplicates(): Promise<{ total: number; items: DuplicatePair[] }> {
    await this.delay();
    return { total: this.duplicates.length, items: structuredClone(this.duplicates) };
  }

  /** 見本の顔認識の候補（架空。テストでは入れ替えられる。決定記録 0087） */
  faces: FaceReviewItem[] = this.sampleFaces();
  /** 判定済みの顔（新しい順） */
  facesDecided: FaceDecidedItem[] = [];

  private sampleFaces(): FaceReviewItem[] {
    const [hanako, sakura, yui] = [PEOPLE.hanako, PEOPLE.sakura, PEOPLE.yui].map((id) => ({
      entityId: id,
      label: REFS.find((r) => r.id === id)?.label ?? id,
    }));
    const face = (
      n: number,
      candidates: { entityId: string; label: string; score: number }[],
      bbox: [number, number, number, number],
      reasons: FaceReviewItem["reasons"] = [],
    ): FaceReviewItem => ({
      id: `f1000000-0000-4000-8000-00000000000${n}`,
      model: "demo",
      bbox,
      width: 800,
      height: 600,
      candidates,
      assets: [
        {
          assetId: `f2000000-0000-4000-8000-00000000000${n}`,
          postId: null,
          postTitle: "見本の写真",
        },
      ],
      tagged: [],
      reasons,
    });
    return [
      face(
        1,
        [
          { ...hanako!, score: 0.62 },
          { ...sakura!, score: 0.31 },
        ],
        [300, 120, 460, 320],
      ),
      face(
        2,
        [
          { ...sakura!, score: 0.48 },
          { ...yui!, score: 0.45 },
        ],
        [120, 140, 260, 320],
        ["close", "few"],
      ),
      face(
        3,
        [
          { ...yui!, score: 0.55 },
          { ...hanako!, score: 0.2 },
        ],
        [520, 100, 660, 280],
        ["random"],
      ),
    ];
  }

  async listFaceReview(
    entityId?: string,
  ): Promise<{ totalPending: number; items: FaceReviewItem[] }> {
    await this.delay();
    const items = this.faces.filter((f) => !entityId || f.candidates[0]?.entityId === entityId);
    return { totalPending: this.faces.length, items: structuredClone(items) };
  }

  async decideFaces(items: FaceDecision[]): Promise<{ decided: number; skipped: string[] }> {
    await this.delay();
    let decided = 0;
    const skipped: string[] = [];
    for (const item of items) {
      const face = this.faces.find((f) => f.id === item.id);
      if (!face) {
        skipped.push(item.id);
        continue;
      }
      const top = face.candidates[0]?.entityId ?? null;
      const chosen = item.decision === "accept" ? (item.entityId ?? top) : null;
      this.faces = this.faces.filter((f) => f.id !== item.id);
      this.facesDecided.unshift({
        ...face,
        state: item.decision === "accept" ? "accepted" : "rejected",
        chosen: chosen
          ? { entityId: chosen, name: REFS.find((r) => r.id === chosen)?.label ?? chosen }
          : null,
        reviewedAt: new Date(Date.now() + decided).toISOString(),
        reviewedByName: "デモの運営者",
      });
      decided++;
    }
    return { decided, skipped };
  }

  async faceStats(): Promise<FaceStats> {
    await this.delay();
    const name = (id: string) => REFS.find((r) => r.id === id)?.label ?? id;
    const tops: { top: string | null; chosen: string | null | undefined }[] = [
      ...this.faces.map((f) => ({ top: f.candidates[0]?.entityId ?? null, chosen: undefined })),
      ...this.facesDecided.map((f) => ({
        top: f.candidates[0]?.entityId ?? null,
        chosen: f.chosen?.entityId ?? null,
      })),
    ];
    const people = new Map<string, FaceStats["people"][number]>();
    const confusions = new Map<string, FaceStats["confusions"][number]>();
    for (const t of tops) {
      if (!t.top) continue;
      const p = people.get(t.top) ?? {
        entityId: t.top,
        name: name(t.top),
        pending: 0,
        accepted: 0,
        rejected: 0,
        replaced: 0,
      };
      if (t.chosen === undefined) p.pending++;
      else if (t.chosen === null) p.rejected++;
      else if (t.chosen === t.top) p.accepted++;
      else {
        p.replaced++;
        const key = `${t.top}/${t.chosen}`;
        const c = confusions.get(key) ?? {
          top: { entityId: t.top, name: name(t.top) },
          chosen: { entityId: t.chosen, name: name(t.chosen) },
          count: 0,
        };
        c.count++;
        confusions.set(key, c);
      }
      people.set(t.top, p);
    }
    return {
      people: [...people.values()],
      confusions: [...confusions.values()].sort((a, b) => b.count - a.count),
    };
  }

  async listFaceDecided(filter: {
    entityId?: string;
    state?: "accepted" | "rejected";
    before?: string;
  }): Promise<FaceDecidedItem[]> {
    await this.delay();
    return structuredClone(
      this.facesDecided.filter(
        (f) =>
          (!filter.state || f.state === filter.state) &&
          (!filter.entityId ||
            f.chosen?.entityId === filter.entityId ||
            f.candidates[0]?.entityId === filter.entityId) &&
          (!filter.before || (f.reviewedAt ?? "") < filter.before),
      ),
    );
  }

  async undoFace(id: string): Promise<void> {
    await this.delay();
    const face = this.facesDecided.find((f) => f.id === id);
    if (!face) throw new Error("まだ確かめていない顔です");
    this.facesDecided = this.facesDecided.filter((f) => f.id !== id);
    this.faces.unshift({
      id: face.id,
      model: face.model,
      bbox: face.bbox,
      width: face.width,
      height: face.height,
      candidates: face.candidates,
      assets: face.assets,
      tagged: face.tagged,
      reasons: face.reasons,
    });
  }

  /** お手本を育てるのを試した結果（架空。テストでは入れ替えられる。決定記録 0100） */
  faceRuns: FaceLearningRun[] = DEMO_FACE_RUNS;

  async faceLearning(): Promise<{ judged: number; runs: FaceLearningRun[] }> {
    await this.delay();
    return { judged: 212 + this.facesDecided.length, runs: structuredClone(this.faceRuns) };
  }

  async decideDuplicate(id: string): Promise<void> {
    await this.delay();
    const before = this.duplicates.length;
    this.duplicates = this.duplicates.filter((p) => p.id !== id);
    if (this.duplicates.length === before) {
      throw new SourceError("この組は見つからないか、既に決まっています", 409);
    }
  }

  async intakeKinds(state: IntakeState): Promise<IntakeKindCount[]> {
    await this.delay();
    const counts = new Map<string, number>();
    for (const i of this.intakes.filter((x) => x.state === state)) {
      const kind = demoChannelKind(i.channelKey) ?? "other";
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return [...counts]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([kind, count]) => ({ kind, count }));
  }

  async listIntake(
    state: IntakeState,
    sort: IntakeSort = "default",
    kind?: string,
  ): Promise<IntakeSummary[]> {
    await this.delay();
    // API と同じ並べ方（投稿の日時が分からないものは最後）
    const published = (i: DemoIntake) =>
      i.draft.post.published_at ?? i.draft.post.published_date ?? null;
    const byPublished = (dir: 1 | -1) => (a: DemoIntake, b: DemoIntake) => {
      const pa = published(a);
      const pb = published(b);
      if (pa === pb) return dir * a.capturedAt.localeCompare(b.capturedAt);
      if (pa === null) return 1;
      if (pb === null) return -1;
      return dir * pa.localeCompare(pb);
    };
    const decided = state === "approved" || state === "rejected";
    const compare: Record<IntakeSort, (a: DemoIntake, b: DemoIntake) => number> = {
      default: decided
        ? (a, b) => (b.reviewedAt ?? "").localeCompare(a.reviewedAt ?? "")
        : (a, b) => a.capturedAt.localeCompare(b.capturedAt),
      captured_desc: (a, b) => b.capturedAt.localeCompare(a.capturedAt),
      captured_asc: (a, b) => a.capturedAt.localeCompare(b.capturedAt),
      published_desc: byPublished(-1),
      published_asc: byPublished(1),
    };
    return this.intakes
      .filter((i) => i.state === state)
      .filter((i) => kind === undefined || demoChannelKind(i.channelKey) === kind)
      .sort(compare[sort])
      .map((i) => this.summary(i));
  }

  async countIntake(state: IntakeState): Promise<number> {
    await this.delay();
    if (state === "triage") return this.triage.length;
    return this.intakes.filter((i) => i.state === state).length;
  }

  /** ダッシュボード（決定記録 0063）。デモ版は、手元の架空のデータから数える */
  async getDashboard(): Promise<Dashboard> {
    await this.delay();
    const counts = await this.menuCounts();
    const pending = this.intakes.filter((i) => i.state === "pending");
    const byChannel = new Map<string, number>();
    const byMedia = new Map<string, { count: number; stored: number }>();
    const subjectId = this.events.subjects()[0]?.id ?? null;
    const writings = new Map<string, number>();
    for (const p of this.posts) {
      byChannel.set(p.channelName, (byChannel.get(p.channelName) ?? 0) + 1);
      for (const a of p.assets) {
        const m = byMedia.get(a.mediaType) ?? { count: 0, stored: 0 };
        byMedia.set(a.mediaType, { count: m.count + 1, stored: m.stored + (a.stored ? 1 : 0) });
      }
      const hasBody = p.assets.some((a) => a.texts.some((t) => t.textType === "body"));
      if (subjectId && this.authorOf(p) === subjectId && hasBody) {
        // デモの投稿は情報源の種類を持たないので、同じ情報源の下書きの鍵から決める
        const key = this.intakes.find((i) => i.channelName === p.channelName)?.channelKey;
        const kind = (key && demoChannelKind(key)) ?? "other";
        writings.set(kind, (writings.get(kind) ?? 0) + 1);
      }
    }
    const dates = this.posts
      .map((p) => p.publishedAt?.slice(0, 10))
      .filter((d): d is string => !!d)
      .sort();
    const stats = this.events.stats();
    const today = new Date(Date.now() + 9 * 3600_000);
    const days = Array.from({ length: 7 }, (_, k) => {
      const d = new Date(today.getTime() - (6 - k) * 86_400_000).toISOString().slice(0, 10);
      const on = (state: IntakeState) =>
        this.intakes.filter((i) => i.state === state && i.reviewedAt?.slice(0, 10) === d).length;
      return { date: d, approved: on("approved"), rejected: on("rejected"), discarded: 0 };
    });
    return {
      subject: this.events.subjects()[0]
        ? { id: this.events.subjects()[0]!.id, name: this.events.subjects()[0]!.label }
        : null,
      tasks: {
        pending: counts.pending,
        pendingOldest: pending.map((i) => i.capturedAt).sort()[0] ?? null,
        triage: counts.triage,
        missingFiles: { count: 0, posts: [] },
        unknownParticipation: { count: 0, events: [] },
        setlistMissing: { count: 0, events: [] },
        overdue: { count: 0, events: [] },
        participationMissing: (() => {
          const check = this.events.participationCheck(new Date().toISOString().slice(0, 10));
          return {
            count: check.counts.missing,
            events: check.missing.slice(0, 5).map((e) => ({
              id: e.id,
              title: e.title,
              parentId: null,
              parentTitle: e.parentTitle,
              startsOn: e.startsOn,
            })),
          };
        })(),
        episodesWithoutWork: (() => {
          const g = this.events.workGrouping();
          const events = g.groups
            .flatMap((x) => x.events)
            .filter((e) => e.kind === "episode" || e.kind === "publication");
          return {
            count: g.counts.episodes,
            events: events.slice(0, 5).map((e) => ({
              id: e.id,
              title: e.title,
              parentId: null,
              parentTitle: null,
              startsOn: e.startsOn,
            })),
          };
        })(),
        similarImages: { count: this.duplicates.length, unhashed: 0 },
        unlinkedImages: this.linking.count(),
        pendingFaces: this.faces.length,
        openVideos: this.videos.todoCount(),
      },
      data: {
        posts: [...byChannel].map(([name, count]) => ({ channelId: name, name, kind: "", count })),
        assets: [...byMedia].map(([mediaType, m]) => ({ mediaType, ...m })),
        events: stats.events,
        schedules: stats.schedules,
        people: stats.people,
        songs: stats.songs,
        postsRange: { oldest: dates[0] ?? null, newest: dates.at(-1) ?? null },
        writings: subjectId
          ? [...writings]
              .map(([kind, count]) => ({ kind, count }))
              .sort((a, b) => b.count - a.count)
          : null,
      },
      recent: {
        days,
        approved: this.intakes
          .filter((i) => i.state === "approved" && i.reviewedAt)
          .sort((a, b) => (b.reviewedAt ?? "").localeCompare(a.reviewedAt ?? ""))
          .slice(0, 5)
          .map((i) => ({
            postId: null,
            title: draftTitle(i.draft),
            channel: i.channelName,
            reviewedAt: i.reviewedAt!,
          })),
      },
    };
  }

  async menuCounts(): Promise<MenuCounts> {
    await this.delay();
    const news = this.triage.filter((t) => t.channelKind === "web").length;
    return {
      pending: this.intakes.filter((i) => i.state === "pending").length,
      triage: { blog: this.triage.length - news, news },
      linking: this.linking.count(),
      faces: this.faces.length,
      videos: this.videos.todoCount(),
    };
  }

  /** 見本の動画の出番と切り抜き（架空。決定記録 0097） */
  readonly videos = new DemoVideos();

  async listVideos(view: VideoView, offset = 0): Promise<VideoList> {
    await this.delay();
    return this.videos.list(view, offset);
  }

  async getVideo(sha256: string): Promise<VideoDetail> {
    await this.delay();
    return this.videos.get(sha256);
  }

  async reviewVideos(sha256s: string[], decision: "needed" | "not_needed"): Promise<void> {
    await this.delay();
    this.videos.review(sha256s, decision);
  }

  async decideVideo(sha256: string, decision: VideoDecision): Promise<string | null> {
    await this.delay();
    return this.videos.decide(sha256, decision);
  }

  async undoAppearance(id: string): Promise<void> {
    await this.delay();
    this.videos.undo(id);
  }

  async listVideoClips(offset = 0): Promise<{ total: number; items: VideoClipCard[] }> {
    await this.delay();
    return this.videos.clips(offset);
  }

  async updateVideoClip(
    id: string,
    clip: { startMs: number; endMs: number; memo: string },
  ): Promise<void> {
    await this.delay();
    this.videos.updateClip(id, clip);
  }

  async removeVideoClip(id: string): Promise<void> {
    await this.delay();
    this.videos.removeClip(id);
  }

  async sceneSheet(sha256: string): Promise<{ url: string; release: () => void } | null> {
    await this.delay();
    const url = this.videos.sheet(sha256);
    return url ? { url, release: () => {} } : null;
  }

  async listLinking(query: LinkingQuery): Promise<LinkingList> {
    await this.delay();
    return structuredClone(this.linking.list(query));
  }

  async getLinkingPost(postId: string): Promise<LinkingCard> {
    await this.delay();
    return structuredClone(this.linking.card(postId));
  }

  async linkImages(assetIds: string[], eventId: string, created?: boolean): Promise<void> {
    await this.delay();
    this.linking.link(assetIds, eventId, created);
  }

  async unlinkImage(assetId: string, eventId: string): Promise<void> {
    await this.delay();
    this.linking.unlink(assetId, eventId);
  }

  async markUnrelated(assetIds: string[]): Promise<void> {
    await this.delay();
    this.linking.unrelated(assetIds);
  }

  async undoUnrelated(assetId: string): Promise<void> {
    await this.delay();
    this.linking.undo(assetId);
  }

  private find(id: string): DemoIntake {
    const item = this.intakes.find((i) => i.id === id);
    if (!item) throw new SourceError("下書きが見つかりません", 404);
    return item;
  }

  async getIntake(id: string): Promise<IntakeDetail> {
    await this.delay();
    const item = this.find(id);
    const issues = issuesOf(item.draft);
    return {
      ...this.summary(item),
      draft: structuredClone(item.draft),
      draftValid: issues.length === 0,
      issues,
      reviewNote: item.reviewNote,
      previews: this.previews.get(id) ?? {},
      pageHtml: this.pageHtml.get(id) ?? {},
      channelAvailability: item.channelKey.startsWith("blog:") ? "free" : null,
      channelOwnerId: item.channelOwnerId ?? null,
      chosenImagesOnly: item.triaged === true,
      undoable: item.state === "approved" && this.recentApproved().includes(item.id),
      droppedImages: 0,
    };
  }

  /** 承認を取り消せる、直近に承認した 10 件（API と同じ規則。決定記録 0075） */
  private recentApproved(): string[] {
    return this.intakes
      .filter((i) => i.state === "approved")
      .sort((a, b) => (b.reviewedAt ?? "").localeCompare(a.reviewedAt ?? ""))
      .slice(0, 10)
      .map((i) => i.id);
  }

  async undoApproval(id: string): Promise<void> {
    await this.delay();
    const item = this.intakes.find((i) => i.id === id);
    if (!item) throw new SourceError("下書きが見つかりません", 404);
    if (item.state !== "approved") throw new SourceError("この下書きは承認されていません", 409);
    if (!this.recentApproved().includes(id)) {
      throw new SourceError("取り消せるのは、直近に承認した 10 件だけです", 409);
    }
    item.state = "pending";
    item.reviewNote = null;
    item.reviewedAt = null;
  }

  async decide(
    id: string,
    decision: Decision,
    options: { draft?: DraftInput; note?: string; basedOn?: string } = {},
  ): Promise<ApproveOutcome> {
    await this.delay();
    const item = this.find(id);
    if (item.state === "approved" || item.state === "rejected") {
      throw new SourceError("この下書きは既に判断済みです", 409);
    }
    // 開いている間に置き換わっていたら断る（API と同じ。決定記録 0054）
    if (decision === "approve" && options.basedOn && options.basedOn !== item.capturedAt) {
      throw new SourceError(
        "この下書きは、開いている間に新しい内容に置き換わりました。開き直してから承認してください",
        409,
      );
    }
    if (decision === "approve") {
      const draft = options.draft ?? item.draft;
      const issues = issuesOf(draft);
      if (issues.length > 0) {
        throw new SourceError("下書きに直すところがあります", 422, issues);
      }
      // トークは、書いた人が情報源の持ち主 1 人だけのときに限る（API と同じ規則。決定記録 0068）
      if (
        demoChannelKind(item.channelKey) === "message" &&
        (!item.channelOwnerId || !hasOnlyAuthor(draft, item.channelOwnerId))
      ) {
        throw new SourceError("トークの書いた人は、情報源の持ち主 1 人だけにしてください", 422);
      }
      // 振り分けで残したものは、本人が写っている画像だけを素材にする（API と同じ規則。決定記録 0084）
      item.draft = item.triaged
        ? onlyChosenImages(
            draftSchema.parse(draft),
            new Set(this.events.subjects().map((s) => s.id)),
          )
        : structuredClone(draft);
    }
    item.state = { approve: "approved", reject: "rejected", hold: "on_hold" }[
      decision
    ] as IntakeState;
    item.reviewNote = options.note ?? null;
    item.reviewedAt = new Date().toISOString();
    if (decision === "reject") this.dropOldRejected();
    const postId = this.posts[0]?.id;
    return decision === "approve" && postId ? { postId } : {};
  }

  /** 却下したものは直近 10 件まで置いておく（API と同じ規則。決定記録 0043） */
  private dropOldRejected() {
    const old = this.intakes
      .filter((i) => i.state === "rejected")
      .sort((a, b) => (b.reviewedAt ?? "").localeCompare(a.reviewedAt ?? ""))
      .slice(10)
      .map((i) => i.id);
    this.intakes = this.intakes.filter((i) => !old.includes(i.id));
  }

  /** デモ版の下書きは規則の紐付けが付いたままなので、見ただけで書き換えない */
  async redetectIntake(): Promise<{ checked: number; updated: number }> {
    await this.delay();
    const checked = this.intakes.filter(
      (i) => i.state === "pending" || i.state === "triage",
    ).length;
    return { checked, updated: 0 };
  }

  async reopenIntake(id: string): Promise<void> {
    await this.delay();
    const item = this.intakes.find((i) => i.id === id);
    if (!item) throw new SourceError("戻せる下書きが見つかりません", 404);
    if (item.state !== "rejected") throw new SourceError("この下書きは却下されていません", 409);
    item.state = "pending";
    item.reviewNote = null;
    item.reviewedAt = null;
  }

  labels(refs: { id: string; type: RefLabel["type"] }[]): Promise<RefLabel[]> {
    return Promise.resolve(
      refs.map(
        (r) =>
          REFS.find((x) => x.id === r.id && x.type === r.type) ?? {
            ...r,
            label:
              ACCOUNT_OWNERS.find((o) => o.id === r.id)?.canonical_name ?? "（見つからない参照先）",
          },
      ),
    );
  }

  async findRefs(query: string): Promise<RefLabel[]> {
    await this.delay();
    const q = query.trim();
    return q ? REFS.filter((r) => r.label.includes(q)) : [];
  }

  async listTagCandidates(): Promise<RefLabel[]> {
    await this.delay();
    return REFS.filter((r) => r.type === "entity" && r.id !== PEOPLE.gen5);
  }

  async listPostedAccounts(service: AccountService): Promise<PostedAccount[]> {
    await this.delay();
    return postedAccountsOf(ACCOUNT_OWNERS, service);
  }

  async searchPostTitles(query: string): Promise<PostTitleHit[]> {
    await this.delay();
    const fold = (v: string) => v.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    const q = fold(query);
    if (!q) return [];
    return this.posts
      .filter((p) => p.title && fold(p.title).includes(q))
      .map((p) => ({
        postId: p.id,
        title: p.title!,
        channelName: p.channelName,
        date: p.publishedAt ?? p.publishedDate,
      }))
      .slice(0, 50);
  }

  async search(
    query: string,
    options: TextSearchOptions = {},
    page: { offset: number; limit: number } = { offset: 0, limit: 50 },
  ): Promise<{ items: SearchHit[]; total: number }> {
    await this.delay();
    const q = query.trim();
    if (!q) return { items: [], total: 0 };
    // 投稿の日付（JST の暦日。本番の posts.published_on と同じ）
    const dayOf = (p: PostView): string | null =>
      p.publishedDate ??
      (p.publishedAt
        ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(
            new Date(p.publishedAt),
          )
        : null);
    // 並べるための投稿の日付（日付と日時）を添える
    const hits: { hit: SearchHit; key: string }[] = [];
    for (const post of this.posts) {
      const day = dayOf(post);
      if (
        options.authorId &&
        !post.links.some((l) => l.role === "author" && l.target.id === options.authorId)
      ) {
        continue;
      }
      if (options.channelKind && DEMO_CHANNEL_KINDS[post.channelName] !== options.channelKind) {
        continue;
      }
      if (options.from && (!day || day < options.from)) continue;
      if (options.to && (!day || day > options.to)) continue;
      for (const asset of post.assets) {
        for (const text of asset.texts) {
          const snippetHtml = demoSnippet(text.content, q);
          if (snippetHtml) {
            hits.push({
              hit: {
                assetId: asset.id,
                postId: post.id,
                postTitle: post.title,
                channelName: post.channelName,
                channelKind: DEMO_CHANNEL_KINDS[post.channelName] ?? null,
                date: post.publishedAt ?? post.publishedDate,
                datePrecision: post.publishedAt ? null : post.publishedDatePrecision,
                textType: text.textType,
                snippetHtml,
              },
              key: `${day ?? ""}|${post.publishedAt ?? ""}`,
            });
          }
        }
      }
    }
    if (options.sort === "newest") hits.sort((a, b) => b.key.localeCompare(a.key));
    if (options.sort === "oldest") hits.sort((a, b) => a.key.localeCompare(b.key));
    return {
      items: hits.slice(page.offset, page.offset + page.limit).map((h) => h.hit),
      total: hits.length,
    };
  }

  async searchNames(query: string): Promise<NameHits> {
    const q = query.normalize("NFKC").trim();
    const empty = { items: [], total: 0 };
    if (!q) return { events: empty, people: empty, works: empty, songs: empty };
    const limit = 5;
    const events = (await this.listEvents({ query: q })).items;
    const people = await this.listPeople(q);
    const works = await this.listWorks({ query: q });
    return {
      events: {
        total: events.length,
        items: events.slice(0, limit).map((e) => ({
          id: e.id,
          title: e.title,
          parentTitle: e.parentTitle,
          startsOn: e.startsOn,
          endsOn: e.endsOn,
          datePrecision: e.datePrecision,
        })),
      },
      people: {
        total: people.length,
        items: people.slice(0, limit).map((p) => ({ id: p.id, type: "entity", label: p.name })),
      },
      works: {
        total: works.length,
        items: works.slice(0, limit).map((w) => ({ id: w.id, type: "entity", label: w.name })),
      },
      // デモ版には楽曲の一覧が無い
      songs: empty,
    };
  }

  async listAssets(
    filter: AssetFilter,
    page: { offset: number; limit: number },
  ): Promise<{ items: AssetCard[]; hasMore: boolean; total: number }> {
    await this.delay();
    const type = filter.mediaType ?? "image";
    // デモ版では、投稿の紐付け（写っている人・撮影した人・出来事）で絞る（本番は素材ごとの紐付けも見る）
    const family = filter.eventId ? new Set(this.events.familyOf(filter.eventId)) : null;
    const linked = (p: PostView, role: string | null, ids: ReadonlySet<string>) =>
      p.links.some((l) => (role === null || l.role === role) && ids.has(l.target.id));
    const sortKey = (p: PostView) => `${demoPublishedOn(p) ?? ""}|${p.publishedAt ?? ""}`;
    const sort = filter.sort ?? "published_desc";
    const all = this.posts
      .filter((p) => !filter.channelId || p.channelName === filter.channelId)
      .filter((p) => !filter.personId || linked(p, "appears", new Set([filter.personId])))
      .filter(
        (p) =>
          !filter.photographerId || linked(p, "photographer", new Set([filter.photographerId])),
      )
      .filter((p) => !family || linked(p, null, family))
      .filter((p) => filter.year === undefined || inMonth(p, filter.year, filter.month))
      .sort((a, b) =>
        sort === "saved_desc"
          ? (b.capturedAt ?? "").localeCompare(a.capturedAt ?? "")
          : sort === "published_asc"
            ? sortKey(a).localeCompare(sortKey(b))
            : sortKey(b).localeCompare(sortKey(a)),
      )
      .flatMap((p) =>
        p.assets
          .filter((a) => (type === "all" ? a.mediaType !== "text" : a.mediaType === type))
          .map((a): AssetCard => ({
            id: a.id,
            postId: p.id,
            postTitle: p.title,
            channelName: p.channelName,
            publishedAt: p.publishedAt,
            publishedDate: p.publishedDate,
            publishedDatePrecision: p.publishedDatePrecision,
            mediaType: a.mediaType,
            title: a.title,
            imageUrl: a.mediaType === "image" ? a.previewUrl : null,
            openUrl: a.openUrl,
            pageUrl: p.url,
            byteSize: a.byteSize,
            savedAt: p.capturedAt,
            hasPoster: false,
            durationMs: null,
          })),
      );
    return {
      items: all.slice(page.offset, page.offset + page.limit),
      hasMore: all.length > page.offset + page.limit,
      total: all.length,
    };
  }

  async assetOptions(mediaType: string): Promise<AssetOptions> {
    await this.delay();
    const posts = this.posts.filter((p) =>
      p.assets.some((a) =>
        mediaType === "all" ? a.mediaType !== "text" : a.mediaType === mediaType,
      ),
    );
    const photographers = new Map<string, RefLabel>();
    for (const p of posts) {
      for (const l of p.links)
        if (l.role === "photographer") photographers.set(l.target.id, l.target);
    }
    const years = new Map<number, Set<number>>();
    for (const p of posts) {
      const on = demoPublishedOn(p);
      if (!on) continue;
      const set = years.get(Number(on.slice(0, 4))) ?? new Set<number>();
      if (p.publishedAt || p.publishedDatePrecision !== "year") set.add(Number(on.slice(5, 7)));
      years.set(Number(on.slice(0, 4)), set);
    }
    return {
      photographers: [...photographers.values()].sort((a, b) => a.label.localeCompare(b.label)),
      years: [...years]
        .sort(([a], [b]) => b - a)
        .map(([year, set]) => ({ year, months: [...set].sort((a, b) => a - b) })),
    };
  }

  async listChannels(): Promise<{ id: string; name: string }[]> {
    await this.delay();
    // デモ版では、情報源の名前を ID の代わりにする
    const names = [...new Set(this.posts.map((p) => p.channelName))].sort();
    return names.map((name) => ({ id: name, name }));
  }

  async getPost(id: string): Promise<PostView> {
    await this.delay();
    const post = this.posts.find((p) => p.id === id);
    if (!post) throw new SourceError("投稿が見つかりません", 404);
    const view = structuredClone(post);
    view.links = view.links.map((l) => {
      // 架空の期はグループ（人物の画面で開ける。決定記録 0079）
      const kind =
        l.target.type !== "entity"
          ? null
          : l.target.id === PEOPLE.gen5
            ? { type: "group", subtype: "generation" }
            : this.events.entityKind(l.target.id);
      return { ...l, entityType: kind?.type ?? null, entitySubtype: kind?.subtype ?? null };
    });
    return view;
  }

  /** デモ版の投稿は、紐付けを投稿と素材で分けていないので、すべて投稿のものとして返す */
  async getAssetLinks(_assetId: string, postId: string | null) {
    await this.delay();
    const post = this.posts.find((p) => p.id === postId);
    return { asset: [], post: structuredClone(post?.links ?? []) };
  }

  async removeAsset(assetId: string): Promise<void> {
    await this.delay();
    const post = this.posts.find((p) => p.assets.some((a) => a.id === assetId));
    const asset = post?.assets.find((a) => a.id === assetId);
    if (!post || !asset) throw new SourceError("素材が見つかりません", 404);
    if (asset.mediaType === "text" || asset.mediaType === "webpage") {
      throw new SourceError("本文・保存したページは投稿の中身なので外せません", 422);
    }
    post.assets = post.assets.filter((a) => a.id !== assetId);
  }

  /** デモ版の投稿の中身を、直すための下書きの形にする（紐付けは投稿のものとして扱う。決定記録 0076） */
  private postDraftOf(post: PostView): DraftInput {
    const own = (c: string) => (c === post.classification ? undefined : (c as "public"));
    return {
      version: 1,
      post: {
        ...(post.title ? { title: post.title } : {}),
        ...(post.publishedAt ? { published_at: post.publishedAt } : {}),
        ...(post.publishedDate ? { published_date: post.publishedDate } : {}),
        ...(post.publishedDatePrecision
          ? { published_date_precision: post.publishedDatePrecision as "day" }
          : {}),
        ...(post.url ? { url: post.url } : {}),
        ...(post.archivedUrl ? { archived_url: post.archivedUrl } : {}),
        ...(post.availability ? { availability: post.availability as "free" } : {}),
        classification: post.classification,
      },
      assets: post.assets.map((a) => ({
        ref: a.id,
        media_type: a.mediaType as "image",
        ...(a.title ? { title: a.title } : {}),
        ...(a.description ? { description: a.description } : {}),
        ...(own(a.classification) ? { classification: own(a.classification)! } : {}),
        texts: a.texts.map((t) => ({ text_type: t.textType as "body", content: t.content })),
      })),
      links: post.links.map((l) => ({
        from: "post" as const,
        to_type: l.target.type,
        to_id: l.target.id,
        role: l.role,
      })),
      statements: [],
    };
  }

  async getPostEdit(postId: string): Promise<PostEdit> {
    await this.delay();
    const post = this.posts.find((p) => p.id === postId);
    if (!post) throw new SourceError("投稿が見つかりません", 404);
    const draft = this.postDraftOf(post);
    return {
      draft,
      basedOn: JSON.stringify(draft),
      channelName: post.channelName,
      channelKind: null,
      channelAvailability: null,
      channelOwnerId: null,
    };
  }

  async savePostEdit(postId: string, draft: DraftInput, basedOn: string): Promise<void> {
    await this.delay();
    const post = this.posts.find((p) => p.id === postId);
    if (!post) throw new SourceError("投稿が見つかりません", 404);
    if (JSON.stringify(this.postDraftOf(post)) !== basedOn) {
      throw new SourceError(
        "開いている間に、この投稿がほかで変わりました。開き直してから直してください",
        409,
      );
    }
    const parsed = draftSchema.safeParse(draft);
    if (!parsed.success) throw new SourceError("下書きの形が正しくありません", 422);
    const d = parsed.data;
    const refs = new Set(d.assets.map((a) => a.ref));
    if (refs.size !== post.assets.length || post.assets.some((a) => !refs.has(a.id))) {
      throw new SourceError("編集では素材を足したり消したりできません", 422);
    }
    post.title = d.post.title ?? null;
    post.publishedAt = d.post.published_at ?? null;
    post.publishedDate = d.post.published_date ?? null;
    post.publishedDatePrecision = d.post.published_date_precision ?? null;
    post.url = d.post.url ?? null;
    post.archivedUrl = d.post.archived_url ?? null;
    post.availability = d.post.availability ?? null;
    post.classification = d.post.classification;
    for (const a of post.assets) {
      const next = d.assets.find((x) => x.ref === a.id)!;
      a.title = next.title ?? null;
      a.description = next.description ?? null;
      a.classification = next.classification ?? d.post.classification;
      a.texts = next.texts.map((t) => ({ textType: t.text_type, content: t.content }));
    }
    const labels = await this.labels(d.links.map((l) => ({ id: l.to_id, type: l.to_type })));
    post.links = d.links
      .map((l, i) => ({ accepted: l.accepted, role: l.role, target: labels[i]! }))
      .filter((l) => l.accepted)
      .map(({ role, target }) => ({ role, target }));
  }

  /** デモ版では、原本の無い素材をすべて保存できたことにする */
  async retryPostFiles(postId: string): Promise<{ stored: number; missing: number }> {
    await this.delay();
    const post = this.posts.find((p) => p.id === postId);
    if (!post) throw new SourceError("投稿が見つかりません", 404);
    const missing = post.assets.filter((a) => a.missingOriginal);
    for (const a of missing) {
      a.missingOriginal = false;
      a.stored = true;
    }
    return { stored: missing.length, missing: 0 };
  }

  async createInvite(note?: string) {
    await this.delay();
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const now = new Date();
    const invite = {
      id: crypto.randomUUID(),
      token,
      note: note?.trim() ? note.trim() : null,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
      usedAt: null,
      usedBy: null,
      usedByName: null,
      state: "open" as const,
    };
    this.invites.unshift(invite);
    return { id: invite.id, token, expiresAt: invite.expiresAt };
  }

  async listInvites(): Promise<InviteView[]> {
    await this.delay();
    // リンクの中の値は一覧に出さない
    return this.invites.map((i) => ({
      id: i.id,
      note: i.note,
      createdAt: i.createdAt,
      expiresAt: i.expiresAt,
      usedAt: i.usedAt,
      usedBy: i.usedBy,
      usedByName: i.usedByName,
      state: i.state,
    }));
  }

  async revokeInvite(id: string): Promise<void> {
    await this.delay();
    const invite = this.invites.find((i) => i.id === id && i.state === "open");
    if (!invite) throw new SourceError("取り消せる招待がありません");
    invite.state = "revoked";
  }

  async acceptInvite(token: string): Promise<Role> {
    await this.delay();
    const invite = this.invites.find((i) => i.token === token);
    if (!invite || invite.state !== "open") throw new SourceError("招待リンクが使えません");
    invite.state = "used";
    invite.usedAt = new Date().toISOString();
    return "viewer";
  }

  async listMembers(): Promise<MemberView[]> {
    await this.delay();
    return [...this.members];
  }

  async removeMember(discordUserId: string): Promise<void> {
    await this.delay();
    const before = this.members.length;
    this.members = this.members.filter(
      (m) => !(m.discordUserId === discordUserId && m.role !== "admin"),
    );
    if (this.members.length === before) throw new SourceError("外せる利用者がいません");
  }

  async setMemberRole(discordUserId: string, role: "worker" | "viewer"): Promise<void> {
    await this.delay();
    const member = this.members.find((m) => m.discordUserId === discordUserId);
    if (!member || member.role === "admin") {
      throw new SourceError(
        "切り替えられる利用者がいません（運営者は画面からは切り替えられません）",
      );
    }
    member.role = role;
  }

  async listTriage(
    options: {
      mention?: TriageMentionFilter;
      sort?: TriageSort;
      source?: TriageSource;
      query?: string;
    } = {},
  ) {
    await this.delay();
    const subjects = new Set([DEMO_SUBJECT.id]);
    const source = options.source ?? "all";
    const words = queryWords(options.query);
    const inSource = this.triage.filter(
      (t) => source === "all" || (source === "news") === (t.channelKind === "web"),
    );
    const all = inSource.map((t) =>
      triageItemOf(
        {
          id: t.id,
          channelName: t.channelName,
          capturedAt: t.capturedAt,
          draft: t.draft,
          channelKind: t.channelKind ?? "blog",
          queryHits: queryHitsOf(t.draft, words),
          previews: Object.fromEntries(
            Object.entries(t.photos).map(([ref, hue]) => [ref, placeholderImage(ref, hue)]),
          ),
        },
        subjects,
      ),
    );
    const counts = Object.fromEntries(
      TRIAGE_FILTERS.map((f) => [f, all.filter((i) => matchesMention(i, f)).length]),
    ) as TriageCounts;
    const mention = options.mention ?? "all";
    const items = all.filter((i) => matchesMention(i, mention));
    // API と同じく記事の日付で並べ、言及の強い順は同じ強さの中を古い順にする
    items.sort(options.sort === "newest" ? byNewest : byOldest);
    if (options.sort === "signal") items.sort(bySignal);
    // 言葉を含むもの（多く含むもの）を先に。並べ替えは安定なので、その中はいまの並びのまま
    items.sort((a, b) => b.queryHits - a.queryHits);
    return {
      items,
      total: counts[mention],
      counts,
      queryMatches: words.length > 0 ? items.filter((i) => i.queryHits > 0).length : null,
    };
  }

  async keepAndApprove(id: string, draft: DraftInput): Promise<ApproveOutcome> {
    // 承認できない下書きなら、振り分け待ちのまま残す
    const issues = issuesOf(draft);
    if (issues.length > 0) throw new SourceError("下書きに直すところがあります", 422, issues);
    await this.keepTriage(id, draft);
    return this.decide(id, "approve", { draft });
  }

  async keepTriage(id: string, draft: DraftInput): Promise<void> {
    await this.delay();
    const item = this.triage.find((t) => t.id === id);
    if (!item) throw new SourceError("振り分け待ちの記事が見つかりません", 404);
    this.triage = this.triage.filter((t) => t.id !== id);
    this.intakes.push({
      id,
      channelKey: "blog:member",
      channelName: item.channelName,
      externalId: id.slice(-4),
      route: "fetch",
      capturedAt: item.capturedAt,
      state: "pending",
      reviewNote: null,
      triaged: true,
      draft,
    });
  }

  async listDiscarded(): Promise<DiscardedItem[]> {
    await this.delay();
    return this.discarded.map(({ item, at }) => ({
      id: item.id,
      channelName: item.channelName,
      title: item.draft.post.title ?? null,
      url: item.draft.post.url ?? null,
      discardedAt: at,
      discardedByName: "デモの運営者",
    }));
  }

  async restoreDiscarded(id: string): Promise<void> {
    await this.delay();
    const held = this.discarded.find((d) => d.item.id === id);
    if (!held) throw new SourceError("戻せる記事が見つかりません", 404);
    this.discarded = this.discarded.filter((d) => d.item.id !== id);
    this.triage = [...this.triage, held.item].sort((a, b) =>
      a.capturedAt.localeCompare(b.capturedAt),
    );
  }

  async discardTriage(ids: string[]) {
    await this.delay();
    const done = ids.filter((id) => this.triage.some((t) => t.id === id));
    // 言及なしにしたものは、直近 10 件まで置いておく（決定記録 0031）
    const now = Date.now();
    const moved = done.map((id, i) => ({
      item: this.triage.find((t) => t.id === id)!,
      at: new Date(now + i).toISOString(),
    }));
    this.discarded = [...moved.reverse(), ...this.discarded].slice(0, 10);
    this.triage = this.triage.filter((t) => !ids.includes(t.id));
    return {
      done,
      failed: ids.filter((id) => !done.includes(id)).map((id) => ({ id, error: "見つかりません" })),
    };
  }

  async listEvents(filter?: {
    query?: string;
    kind?: string;
    from?: string;
    to?: string;
    schedule?: "hide" | "include";
    regular?: "hide" | "include";
  }) {
    await this.delay();
    const linked = new Set(
      this.intakes.flatMap((i) =>
        (i.draft.links ?? []).filter((l) => l.to_type === "event").map((l) => l.to_id),
      ),
    );
    return this.events.list(filter, linked);
  }

  async getEvent(id: string): Promise<EventDetail> {
    await this.delay();
    const detail = this.events.get(id, this.materialsOf(id));
    // 日程を持つまとまりは、日程に紐付いた素材もまとめて見せる（まとまりにも紐付いた投稿は除く）
    if (!["live", "meet_greet", "event"].includes(detail.kind)) return detail;
    const own = new Set(detail.materials.map((m) => m.postId ?? m.title));
    const scheduleMaterials = detail.children
      .filter((c) => c.kind !== "episode")
      .flatMap((c) =>
        this.materialsOf(c.id)
          .filter((m) => !own.has(m.postId ?? m.title))
          .map((m) => ({ ...m, eventId: c.id })),
      );
    return { ...detail, scheduleMaterials };
  }

  /** 出来事に紐付いた素材（デモ版） */
  private materialsOf(id: string): EventMaterial[] {
    // デモ版では、出来事に紐付けた下書き（承認待ち・承認済み）を、紐付いた素材として見せる
    const materials: EventMaterial[] = this.intakes.flatMap((i): EventMaterial[] => {
      const link = (i.draft.links ?? []).find((l) => l.to_type === "event" && l.to_id === id);
      if (!link) return [];
      return [
        {
          postId: null,
          title: i.draft.post.title ?? null,
          url: i.draft.post.url ?? null,
          publishedAt: i.draft.post.published_at ?? null,
          publishedDate: i.draft.post.published_date ?? null,
          channelName: i.channelName,
          channelKind: i.channelKey.split(":")[0] ?? "other",
          role: link.role,
          // デモ版では、下書きの画像の見本の画像を、縮めた画像と原本の代わりに見せる
          images: (i.draft.assets ?? [])
            .filter((a) => a.media_type === "image")
            .flatMap((a) => {
              const url = this.previews.get(i.id)?.[a.ref];
              return url
                ? [{ assetId: `${i.id}:${a.ref}`, fileAssetId: null, previewUrl: url }]
                : [];
            }),
          // デモ版では、下書きの動画・音声は再生しない（原本が無い）
          media: [],
        },
      ];
    });
    // 後から紐付けた保存済みの投稿
    for (const postId of this.eventPosts.get(id) ?? []) {
      const post = this.posts.find((p) => p.id === postId);
      if (!post) continue;
      materials.push({
        postId: post.id,
        title: post.title,
        url: post.url,
        publishedAt: post.publishedAt,
        publishedDate: post.publishedDate,
        channelName: post.channelName,
        channelKind: "web",
        role: this.eventPostRoles.get(`${id}:${post.id}`) ?? "about",
        images: [],
        media: [],
      });
    }
    return materials;
  }

  /** 出来事に後から紐付けた保存済みの投稿（デモ版だけ） */
  private eventPosts = new Map<string, Set<string>>();
  /** 後から紐付けた投稿の役割（本体は part_of。決定記録 0083）。鍵は「出来事の ID:投稿の ID」 */
  private eventPostRoles = new Map<string, "about" | "part_of">();

  async linkEventMaterial(eventId: string, postId: string): Promise<void> {
    await this.delay();
    if (!this.posts.some((p) => p.id === postId))
      throw new SourceError("投稿が見つかりません", 404);
    this.eventPosts.set(eventId, new Set([...(this.eventPosts.get(eventId) ?? []), postId]));
  }

  async setEventMaterialRole(
    eventId: string,
    postId: string,
    role: "about" | "part_of",
  ): Promise<void> {
    await this.delay();
    if (!this.eventPosts.get(eventId)?.has(postId)) {
      throw new SourceError("この出来事には、その投稿が紐付いていません", 404);
    }
    this.eventPostRoles.set(`${eventId}:${postId}`, role);
  }

  async unlinkEventMaterial(eventId: string, postId: string): Promise<void> {
    await this.delay();
    const linked = this.eventPosts.get(eventId);
    if (!linked?.delete(postId)) {
      throw new SourceError("この出来事には、その投稿が紐付いていません", 404);
    }
  }

  async listWorks(filter: { subtype?: string; query?: string }) {
    await this.delay();
    return this.events.works(filter);
  }

  async getWork(id: string) {
    await this.delay();
    return this.events.work(id);
  }

  async ensureWorkWhole(workId: string) {
    await this.delay();
    return this.events.ensureWhole(workId);
  }

  async setWorkRegular(id: string, regular: boolean): Promise<void> {
    await this.delay();
    this.events.setRegular(id, regular);
  }

  async addWorkEpisodes(id: string, episodes: EpisodeRow[], dryRun: boolean) {
    await this.delay();
    return this.events.addEpisodes(id, episodes, dryRun);
  }

  async saveEvent(id: string | null, input: EventInput): Promise<string> {
    await this.delay();
    return this.events.save(id, input);
  }

  async deleteEvent(id: string): Promise<void> {
    await this.delay();
    // デモ版では、承認待ち・承認済みの下書きの紐付けも、紐付いているものとして数える
    const linked = this.intakes.filter((i) =>
      (i.draft.links ?? []).some((l) => l.to_type === "event" && l.to_id === id),
    ).length;
    this.events.remove(id, linked);
  }

  async previewSource(url: string): Promise<SourcePreview | null> {
    await this.delay();
    // 書き方の違い（http・末尾の /・# 以降）はそろえて比べる
    const key = (u: string) =>
      u
        .trim()
        .replace(/#.*$/, "")
        .replace(/^https?:\/\//i, "")
        .replace(/\/$/, "");
    const post = this.posts.find((p) => p.url && key(p.url) === key(url));
    if (post) {
      return {
        state: "saved",
        postId: post.id,
        intakeId: null,
        title: post.title,
        channelName: post.channelName,
        publishedAt: post.publishedAt,
        publishedDate: post.publishedDate,
      };
    }
    const triage = this.triage.find((t) => t.draft.post.url && key(t.draft.post.url) === key(url));
    if (triage) {
      return {
        state: "triage",
        postId: null,
        intakeId: triage.id,
        title: triage.draft.post.title ?? null,
        channelName: triage.channelName,
        publishedAt: triage.draft.post.published_at ?? null,
        publishedDate: triage.draft.post.published_date ?? null,
      };
    }
    const intake = this.intakes.find(
      (i) =>
        i.draft.post.url &&
        key(i.draft.post.url) === key(url) &&
        (i.state === "pending" || i.state === "on_hold"),
    );
    if (!intake) return null;
    return {
      state: intake.state as SourcePreview["state"],
      postId: null,
      intakeId: intake.id,
      title: intake.draft.post.title ?? null,
      channelName: intake.channelName,
      publishedAt: intake.draft.post.published_at ?? null,
      publishedDate: intake.draft.post.published_date ?? null,
    };
  }

  async findEntities(query: string, types: readonly string[]): Promise<EntityOption[]> {
    await this.delay();
    return this.events.find(query, types);
  }

  async createEntity(entity: NewEntity) {
    await this.delay();
    return this.events.create(entity);
  }

  async getParticipationCheck(): Promise<ParticipationCheck> {
    await this.delay();
    return this.events.participationCheck(new Date().toISOString().slice(0, 10));
  }

  async getWorkGrouping(): Promise<WorkGrouping> {
    await this.delay();
    return this.events.workGrouping();
  }

  async setNoWork(eventIds: string[], skip: boolean): Promise<{ changed: number }> {
    await this.delay();
    return this.events.setNoWork(eventIds, skip);
  }

  async attachToWork(
    workId: string,
    eventIds: string[],
  ): Promise<{ attached: number; skipped: number }> {
    await this.delay();
    return this.events.attachToWork(workId, eventIds);
  }

  async setSubjectParticipation(
    eventId: string,
    status: ParticipantStatus,
    role?: string,
  ): Promise<void> {
    await this.delay();
    this.events.setSubjectParticipation(eventId, status, role);
  }

  /** デモ版の人物（決定記録 0079）。所属は架空の期だけ */
  private demoPeople() {
    return [PEOPLE.hanako, PEOPLE.sakura, PEOPLE.yui].map((id) => ({
      id,
      name: REFS.find((r) => r.id === id)?.label ?? "",
      archiveSubject: id === PEOPLE.hanako,
    }));
  }

  private authorOf(post: PostView): string | null {
    return post.links.find((l) => l.role === "author")?.target.id ?? null;
  }

  async listPeople(query?: string): Promise<PersonSummary[]> {
    await this.delay();
    const q = query?.trim() ?? "";
    const gen = REFS.find((r) => r.id === PEOPLE.gen5)!;
    return this.demoPeople()
      .filter((p) => !q || p.name.includes(q))
      .map((p) => ({
        id: p.id,
        name: p.name,
        reading: null,
        subtype: "member",
        archiveSubject: p.archiveSubject,
        groups: [{ id: gen.id, name: gen.label, subtype: "generation" }],
        counts: {
          posts: this.posts.filter((x) => this.authorOf(x) === p.id).length,
          mentioned: this.posts.filter(
            (x) =>
              this.authorOf(x) !== p.id &&
              x.links.some((l) => l.role === "mentioned" && l.target.id === p.id),
          ).length,
          mentionsSubject: p.archiveSubject
            ? 0
            : this.posts.filter(
                (x) =>
                  this.authorOf(x) === p.id &&
                  x.links.some((l) => l.role === "mentioned" && l.target.id === PEOPLE.hanako),
              ).length,
          appears: this.posts.filter((x) =>
            x.links.some((l) => l.role === "appears" && l.target.id === p.id),
          ).length,
          events: this.events.participationOf(p.id).length,
        },
      }));
  }

  async getPerson(id: string): Promise<PersonView> {
    await this.delay();
    const person = this.demoPeople().find((p) => p.id === id);
    if (!person) throw new SourceError("人物が見つかりません", 404);
    const gen = REFS.find((r) => r.id === PEOPLE.gen5)!;
    const mentions = this.posts.filter(
      (x) =>
        this.authorOf(x) !== id &&
        x.links.some((l) => l.role === "mentioned" && l.target.id === id),
    );
    const speakers = new Map<string | null, number>();
    for (const m of mentions) {
      const speaker = this.authorOf(m);
      speakers.set(speaker, (speakers.get(speaker) ?? 0) + 1);
    }
    const events = this.events.participationOf(id);
    const count = (status: string) => events.filter((e) => e.status === status).length;
    const own = this.posts.filter((x) => this.authorOf(x) === id);
    return {
      person: {
        id,
        name: person.name,
        reading: null,
        aliases: [],
        subtype: "member",
        archiveSubject: person.archiveSubject,
      },
      subject: { id: PEOPLE.hanako, name: REFS[0]!.label },
      relations: [
        {
          id: `rel-${id}`,
          relation: "member_of",
          direction: "out",
          other: { id: gen.id, name: gen.label, type: "group", subtype: "generation" },
          validFrom: null,
          validTo: null,
        },
      ],
      statements: [],
      counts: {
        posts: own.length,
        mentioned: mentions.length,
        appears: this.posts.filter((x) =>
          x.links.some((l) => l.role === "appears" && l.target.id === id),
        ).length,
        events: {
          appeared: count("appeared"),
          scheduled: count("scheduled"),
          notAppearing: count("not_appearing"),
          cancelled: count("cancelled"),
        },
      },
      postKinds: own.length > 0 ? [{ kind: "blog", count: own.length }] : [],
      speakers: [...speakers].map(([speaker, n]) => ({
        id: speaker,
        name: speaker ? (REFS.find((r) => r.id === speaker)?.label ?? null) : null,
        type: speaker ? "person" : null,
        count: n,
      })),
      mentionsOfSubject: person.archiveSubject
        ? null
        : own.filter((x) =>
            x.links.some((l) => l.role === "mentioned" && l.target.id === PEOPLE.hanako),
          ).length,
    };
  }

  async listPersonPosts(
    id: string,
    filter: { kind?: string },
    page: { offset: number; limit: number },
  ): Promise<{ items: PersonPost[]; hasMore: boolean }> {
    await this.delay();
    const all = this.posts
      .filter((x) => this.authorOf(x) === id && (!filter.kind || filter.kind === "blog"))
      .map((x) => {
        const body = x.assets.flatMap((a) => a.texts).find((t) => t.textType === "body");
        return {
          postId: x.id,
          title: x.title,
          date: x.publishedAt ?? x.publishedDate,
          precision: x.publishedAt ? null : x.publishedDatePrecision,
          channelName: x.channelName,
          channelKind: "blog",
          availability: x.availability,
          images: x.assets.filter((a) => a.mediaType === "image").length,
          head: body ? body.content.slice(0, 140) : null,
        };
      });
    return {
      items: all.slice(page.offset, page.offset + page.limit),
      hasMore: all.length > page.offset + page.limit,
    };
  }

  async listPersonMentions(
    id: string,
    filter: { speaker?: string },
    page: { offset: number; limit: number },
  ): Promise<{ items: PersonMention[]; hasMore: boolean }> {
    await this.delay();
    const name = REFS.find((r) => r.id === id)?.label ?? "";
    // 名の部分（「見本 さくら」なら「さくら」）が本文に出てくる前後を抜き出す
    const given = name.split(/\s+/).pop() ?? name;
    const all = this.posts
      .filter(
        (x) =>
          this.authorOf(x) !== id &&
          x.links.some((l) => l.role === "mentioned" && l.target.id === id),
      )
      .filter((x) => {
        const speaker = this.authorOf(x);
        if (!filter.speaker) return true;
        return filter.speaker === "none" ? speaker === null : speaker === filter.speaker;
      })
      .map((x): PersonMention => {
        const speaker = this.authorOf(x);
        const body = x.assets.flatMap((a) => a.texts).find((t) => t.textType === "body");
        const at = body ? body.content.indexOf(given) : -1;
        const snippet =
          body && at >= 0
            ? {
                before: body.content.slice(Math.max(0, at - 40), at),
                match: given,
                after: body.content.slice(at + given.length, at + given.length + 60),
              }
            : { before: body?.content.slice(0, 140) ?? "", match: "", after: "" };
        return {
          postId: x.id,
          title: x.title,
          date: x.publishedAt ?? x.publishedDate,
          precision: x.publishedAt ? null : x.publishedDatePrecision,
          channelName: x.channelName,
          channelKind: "blog",
          speaker: speaker
            ? { id: speaker, name: REFS.find((r) => r.id === speaker)?.label ?? "", type: "person" }
            : null,
          marked: false,
          snippets: [snippet],
        };
      });
    return {
      items: all.slice(page.offset, page.offset + page.limit),
      hasMore: all.length > page.offset + page.limit,
    };
  }

  async listPersonEvents(id: string): Promise<PersonEvent[]> {
    await this.delay();
    return this.events.participationOf(id);
  }

  async listArchiveSubjects(): Promise<RefLabel[]> {
    await this.delay();
    return this.events.subjects();
  }
}

/** 投稿の日付（JST の暦日。本番の posts.published_on と同じ） */
function demoPublishedOn(p: PostView): string | null {
  if (p.publishedDate) return p.publishedDate;
  if (!p.publishedAt) return null;
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(
    new Date(p.publishedAt),
  );
}

/** 投稿の日付がその年（月）か。年だけの日付は、月で絞ると出さない */
function inMonth(p: PostView, year: number, month: number | undefined): boolean {
  const on = demoPublishedOn(p);
  if (!on || Number(on.slice(0, 4)) !== year) return false;
  if (month === undefined) return true;
  if (!p.publishedAt && p.publishedDatePrecision === "year") return false;
  return Number(on.slice(5, 7)) === month;
}
