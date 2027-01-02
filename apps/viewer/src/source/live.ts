// 本番の窓口: 読み取りはデータベース（ログインした利用者の権限）、承認などの書き込みは API
//
// データベースの行レベルセキュリティが見える範囲を決める。承認の画面は管理者だけが使える（API が確かめる）。

import { currentAgent } from "../agent.ts";
import { versionWatcher } from "../version.ts";
import { clearLoadCache } from "../load-cache.ts";
import type { AccountService } from "@aletheia/intake/accounts";
import type { DraftInput } from "@aletheia/intake/draft";
import type { WorkGroup } from "@aletheia/intake/titles";
import type { SupabaseClient } from "@supabase/supabase-js";
import { draftTitle, draftWarnings, reviewReasons, untaggedImages } from "./summarize.ts";
import { triageItemOf } from "./triage.ts";
import { type EpisodeRow, WORK_WHOLE } from "./regular.ts";
import {
  type Dashboard,
  type LinkingCard,
  type LinkingEvent,
  type LinkingList,
  type LinkingQuery,
  type LinkingReason,
  type WorkGrouping,
  type WorkSummary,
  type WorkView,
  type MentionSnippet,
  type GroupingWorkOption,
  type ParticipationCheck,
  type ParticipationCheckEvent,
  type PersonEvent,
  type PersonMention,
  type PersonPost,
  type PersonSummary,
  type PersonView,
  type DashboardEvent,
  type ApproveOutcome,
  type ArticleDay,
  type ArchiveSource,
  type AssetCard,
  type AssetFilter,
  type AssetOptions,
  type AssetView,
  type Classification,
  type Decision,
  type DiscardedItem,
  type EntityOption,
  type EventArticleView,
  type EventSetlistsView,
  type EventDetail,
  type EventMaterial,
  type EventInput,
  type EventSummary,
  type NewEntity,
  type SourcePreview,
  type ParticipantStatus,
  type IntakeDetail,
  type ItemParticipation,
  type IntakeSort,
  type IntakeFile,
  type IntakeIssue,
  type IntakeKindCount,
  type ImageSimilarity,
  type DuplicatePair,
  type FaceDecidedItem,
  type FaceDecision,
  type FaceLearningRun,
  type FaceReviewItem,
  type FaceReviewReason,
  type FaceStats,
  type SimilarAsset,
  type IntakeState,
  type IntakeSummary,
  type InviteState,
  type InviteView,
  type MemberView,
  type ImageLookupMatch,
  type PostTitleHit,
  type NameHits,
  type PostEdit,
  type PostedAccount,
  type PostView,
  type RefLabel,
  type Role,
  type SearchHit,
  type TextSearchOptions,
  type SetlistItem,
  type SongDetail,
  type SongImportResult,
  type SongList,
  SourceError,
  type MenuCounts,
  type SceneSheet,
  type VideoAppearance,
  type VideoClip,
  type VideoClipCard,
  type VideoDecision,
  type VideoDetail,
  type VideoList,
  type VideoSummary,
  type VideoView,
  type TriageCounts,
  type TriageItem,
  type TriageMentionFilter,
  type TriageSort,
  type TriageSource,
  type Viewer,
  type WorkChange,
  type WorkerKind,
  type WorkLog,
  type WorkLogItem,
} from "./types.ts";
import { INVITE_ERRORS } from "../invite.ts";
import { type AccountOwnerRow, postedAccountsOf } from "./posted-accounts.ts";
import { groupingGroupOf } from "./work-grouping.ts";

interface Result {
  data: unknown;
  error: { message: string } | null;
}

/** 招待・利用者の関数の失敗を、画面に出せる文にする */
function rpcRows<T>(res: Result): T[] {
  if (res.error) {
    const known = INVITE_ERRORS[res.error.message];
    throw new SourceError(known ?? `操作できませんでした: ${res.error.message}`);
  }
  return (res.data ?? []) as T[];
}

function rowsOf<T>(res: Result): T[] {
  if (res.error) throw new SourceError(`データを読めませんでした: ${res.error.message}`);
  return (res.data ?? []) as T[];
}

interface ApiVideo {
  sha256: string;
  asset_id: string;
  post_id: string | null;
  title: string | null;
  published_on: string | null;
  channel_name: string | null;
  duration_ms: number | null;
  view: VideoView;
  scan: { state: "done" | "failed"; error: string | null; scanned_at: string } | null;
  appearances: number;
  pending: number;
  presence_ms: number;
  clips: number;
  excluded_by: "human" | "rule" | null;
  reviewed_at: string | null;
  reviewed_by_name: string | null;
}

function videoFromApi(v: ApiVideo): VideoSummary {
  return {
    sha256: v.sha256,
    assetId: v.asset_id,
    postId: v.post_id,
    title: v.title,
    publishedOn: v.published_on,
    channelName: v.channel_name,
    durationMs: v.duration_ms,
    view: v.view,
    scan: v.scan
      ? { state: v.scan.state, error: v.scan.error, scannedAt: v.scan.scanned_at }
      : null,
    appearances: v.appearances,
    pending: v.pending,
    presenceMs: v.presence_ms,
    clips: v.clips,
    excludedBy: v.excluded_by,
    reviewedAt: v.reviewed_at,
    reviewedByName: v.reviewed_by_name,
  };
}

interface ApiSheet {
  columns: number;
  count: number;
  tile_width: number;
  tile_height: number;
}

function sheetFromApi(s: ApiSheet): SceneSheet {
  return {
    columns: s.columns,
    count: s.count,
    tileWidth: s.tile_width,
    tileHeight: s.tile_height,
  };
}

interface ApiClip {
  id: string;
  appearance_id?: string | null;
  start_ms: number;
  end_ms: number;
  memo: string | null;
  created_at: string;
  created_by_name: string | null;
}

function clipFromApi(c: ApiClip): VideoClip {
  return {
    id: c.id,
    appearanceId: c.appearance_id ?? null,
    startMs: c.start_ms,
    endMs: c.end_ms,
    memo: c.memo,
    createdAt: c.created_at,
    createdByName: c.created_by_name,
  };
}

interface IntakeRow {
  /** 情報源の種類（決定記録 0068） */
  channel_kind?: string;
  id: string;
  channel_key: string;
  channel_name: string;
  external_id: string;
  route: string;
  captured_at: string;
  state: IntakeState;
  draft: DraftInput;
  reviewed_at?: string | null;
  reviewed_by_name?: string | null;
  /** 本人が写っている画像だけを残すものか（決定記録 0037・0084） */
  chosen_images_only?: boolean;
  /** 出典元のアカウントを必ず確かめる情報源なら、そのサービス（決定記録 0102） */
  ask_account?: AccountService | null;
  /** 題名が無ければ「書いた人 日時」（表示用） */
  display_title?: string | null;
}

interface IntakeDetailRow {
  id: string;
  channel_id: string;
  external_id: string;
  route: string;
  captured_at: string;
  state: IntakeState;
  draft: DraftInput;
  review_note: string | null;
  reviewed_at?: string | null;
  reviewed_by_name?: string | null;
  staged_files?: unknown;
}

interface ChannelRow {
  id: string;
  key: string;
  name: string;
  kind?: string;
  availability?: string;
  owner_entity_id?: string | null;
}

interface AssetRow {
  id: string;
  post_id: string | null;
  position: number | null;
  media_type: string;
  title: string | null;
  description: string | null;
  classification: Classification;
  attributes: Record<string, unknown>;
  file_policy?: string;
  asset_texts: { text_type: string; content: string }[];
  asset_files: {
    variant: string;
    provider: string;
    storage_key: string;
    byte_size: number | null;
  }[];
}

/** 承認の API の応答（必要なところだけ） */
interface ApproveResponse {
  postId?: string;
  files?: { failed: unknown[] } | null;
}

function approveOutcome(res: ApproveResponse): ApproveOutcome {
  const failed = res.files?.failed.length ?? 0;
  return {
    ...(res.postId ? { postId: res.postId } : {}),
    ...(failed > 0 ? { filesFailed: failed } : {}),
  };
}

interface PostRow {
  id: string;
  title: string | null;
  /** 題名が無ければ「書いた人 日時」（public.display_title。表示用） */
  display_title?: string | null;
  published_at: string | null;
  published_date: string | null;
  published_date_precision: string | null;
  url: string | null;
  archived_url: string | null;
  captured_at: string | null;
  availability: string | null;
  classification: Classification;
  channels: { name: string; availability: string } | null;
}

/** 保存先で動画を再生する URL（画面に重ねて出す。Drive は、権限のある人だけが見られる） */
export function playUrlOf(
  file: { provider: string; storage_key: string } | undefined,
): string | null {
  if (file?.provider === "gdrive") {
    return `https://drive.google.com/file/d/${encodeURIComponent(file.storage_key)}/preview`;
  }
  return null;
}

/** 下書きの動画ごとの、仮置きのファイルを保存先で再生する URL */
export function stagedPlayUrls(draft: DraftInput, stagedFiles: unknown): Record<string, string> {
  const staged = (Array.isArray(stagedFiles) ? stagedFiles : []).flatMap((f: unknown) => {
    const o = f as { provider?: unknown; storage_key?: unknown; sha256?: unknown } | null;
    return o &&
      typeof o.provider === "string" &&
      typeof o.storage_key === "string" &&
      typeof o.sha256 === "string"
      ? [{ provider: o.provider, storage_key: o.storage_key, sha256: o.sha256 }]
      : [];
  });
  const urls: Record<string, string> = {};
  for (const a of draft.assets ?? []) {
    if (a.media_type !== "video" || !a.sha256) continue;
    const url = playUrlOf(staged.find((s) => s.sha256 === a.sha256));
    if (url) urls[a.ref] = url;
  }
  return urls;
}

/** 保存先で原本を開く URL（Drive は、権限のある人だけが開ける） */
export function openUrlOf(
  file: { provider: string; storage_key: string } | undefined,
): string | null {
  if (file?.provider === "gdrive") {
    return `https://drive.google.com/file/d/${encodeURIComponent(file.storage_key)}/view`;
  }
  return null;
}

interface SimilarAssetRow {
  asset_id: string;
  width: number | null;
  height: number | null;
  post_id: string | null;
  post_title: string | null;
  published_at: string | null;
  channel_name: string | null;
  channel_kind: string | null;
}

function similarAssetOf(r: SimilarAssetRow): SimilarAsset {
  return {
    assetId: r.asset_id,
    width: r.width,
    height: r.height,
    postId: r.post_id,
    postTitle: r.post_title,
    publishedAt: r.published_at,
    channelName: r.channel_name,
    channelKind: r.channel_kind,
  };
}

function summarize(row: IntakeRow): IntakeSummary {
  return {
    id: row.id,
    channelKey: row.channel_key,
    channelName: row.channel_name,
    channelKind: row.channel_kind ?? null,
    externalId: row.external_id,
    route: row.route,
    capturedAt: row.captured_at,
    publishedAt: row.draft.post?.published_at ?? null,
    publishedDate: row.draft.post?.published_date ?? null,
    state: row.state,
    // 題名の無い下書き（トークなど）は、API が作る「書いた人 日時」で呼ぶ
    title: row.display_title ?? draftTitle(row.draft),
    classification: row.draft.post?.classification ?? null,
    availability: row.draft.post?.availability ?? null,
    assetCount: (row.draft.assets ?? []).length,
    warningCount: draftWarnings(row.draft, row.ask_account).length,
    reviewReasons: reviewReasons(row.draft, row.ask_account),
    untaggedImages: untaggedImages(row.draft, row.chosen_images_only === true),
    chosenImagesOnly: row.chosen_images_only === true,
    askAccount: row.ask_account ?? null,
    reviewedAt: row.reviewed_at ?? null,
    reviewedByName: row.reviewed_by_name ?? null,
  };
}

/** 振り分け待ちを一度に読む件数 */
const TRIAGE_PAGE = 50;

export class LiveSource implements ArchiveSource {
  readonly demo = false;

  constructor(
    private readonly supabase: SupabaseClient,
    private readonly apiUrl: string,
  ) {}

  private async api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    // 古い版の画面のまま書き込まない（新しい API と食い違うおそれがある。Issue #73）
    if (method === "POST") await versionWatcher.assertCurrent();
    const { data } = await this.supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new SourceError("ログインが必要です", 401);
    // AI の作業は、書き込みのときに名乗る（決定記録 0101）
    const agent = method === "POST" ? currentAgent() : null;
    const res = await fetch(new URL(path, this.apiUrl), {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(agent ? { "x-aletheia-agent": agent } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json().catch(() => ({}))) as {
      error?: string;
      issues?: IntakeIssue[];
    };
    if (!res.ok) {
      throw new SourceError(
        json.error ?? `API の呼び出しに失敗しました（${res.status}）`,
        res.status,
        json.issues ?? [],
      );
    }
    // 変えたら、覚えた画面のデータを捨てる（決定記録 0062）
    if (method !== "GET") clearLoadCache();
    return json as T;
  }

  /** 縮めた画像を同時に読む数（保存先に負担をかけない） */
  private thumbnailSlots = 6;
  private readonly thumbnailWaiters: (() => void)[] = [];
  /**
   * 読んだ縮めた画像を、タブを開いている間だけ覚える（決定記録 0062）。メモリにだけ持ち、数に上限を置く。
   * 縮めた画像は素材ごとに変わらないので、変更をしても捨てない
   */
  private readonly thumbnailBlobs = new Map<string, Blob>();
  private static readonly THUMBNAIL_LIMIT = 600;
  /**
   * 縮めた画像の期限つきの URL（置き場が R2 のとき。決定記録 0086）。画像は R2 から直接読み、
   * ブラウザが覚える。URL は期限の 10 分前まで使い回す
   */
  private readonly thumbnailUrls = new Map<string, { url: string; until: number }>();
  /** API が URL を返せない（置き場が R2 でない）と分かったら、画像の中身を API から読む */
  private thumbnailUrlUnsupported = false;

  async assetThumbnail(assetId: string): Promise<{ url: string; release: () => void } | null> {
    const known = this.thumbnailBlobs.get(assetId);
    if (known) {
      this.thumbnailBlobs.delete(assetId);
      this.thumbnailBlobs.set(assetId, known);
      const url = URL.createObjectURL(known);
      return { url, release: () => URL.revokeObjectURL(url) };
    }
    const signed = this.thumbnailUrls.get(assetId);
    if (signed && signed.until > Date.now()) return { url: signed.url, release: () => {} };
    if (this.thumbnailSlots === 0) {
      await new Promise<void>((resolve) => this.thumbnailWaiters.push(resolve));
    } else {
      this.thumbnailSlots--;
    }
    try {
      if (!this.thumbnailUrlUnsupported) {
        try {
          const { url, expires_at } = await this.api<{ url?: unknown; expires_at?: unknown }>(
            "GET",
            `/assets/${encodeURIComponent(assetId)}/thumbnail-url`,
          );
          const until = typeof expires_at === "string" ? Date.parse(expires_at) - 10 * 60_000 : NaN;
          if (typeof url !== "string" || !url.startsWith("https://") || !(until > Date.now())) {
            throw new SourceError("縮めた画像の URL を読めませんでした");
          }
          this.thumbnailUrls.set(assetId, { url, until });
          while (this.thumbnailUrls.size > LiveSource.THUMBNAIL_LIMIT) {
            const oldest = this.thumbnailUrls.keys().next().value;
            if (oldest === undefined) break;
            this.thumbnailUrls.delete(oldest);
          }
          return { url, release: () => {} };
        } catch (e) {
          if (!(e instanceof SourceError && e.status === 501)) throw e;
          this.thumbnailUrlUnsupported = true;
        }
      }
      const blob = await this.apiBlob(`/assets/${encodeURIComponent(assetId)}/thumbnail`);
      this.thumbnailBlobs.set(assetId, blob);
      while (this.thumbnailBlobs.size > LiveSource.THUMBNAIL_LIMIT) {
        const oldest = this.thumbnailBlobs.keys().next().value;
        if (oldest === undefined) break;
        this.thumbnailBlobs.delete(oldest);
      }
      const url = URL.createObjectURL(blob);
      return { url, release: () => URL.revokeObjectURL(url) };
    } catch {
      return null;
    } finally {
      const next = this.thumbnailWaiters.shift();
      if (next) next();
      else this.thumbnailSlots++;
    }
  }

  async assetOriginal(assetId: string): Promise<{ url: string; release: () => void } | null> {
    try {
      const blob = await this.apiBlob(`/assets/${encodeURIComponent(assetId)}/original`);
      const url = URL.createObjectURL(blob);
      return { url, release: () => URL.revokeObjectURL(url) };
    } catch {
      return null;
    }
  }

  async assetMedia(assetId: string): Promise<{ url: string; release: () => void }> {
    // 期限つきの住所から、必要な所だけ読む（決定記録 0097）。住所を渡せない API・保存先なら丸ごと読む
    try {
      const { path } = await this.api<{ path: string }>(
        "GET",
        `/assets/${encodeURIComponent(assetId)}/media-url`,
      );
      return { url: new URL(path, this.apiUrl).toString(), release: () => {} };
    } catch (e) {
      if (!(e instanceof SourceError && (e.status === 404 || e.status === 501))) throw e;
    }
    const blob = await this.apiBlob(`/assets/${encodeURIComponent(assetId)}/media`);
    const url = URL.createObjectURL(blob);
    return { url, release: () => URL.revokeObjectURL(url) };
  }

  async lookupImage(image: Blob): Promise<ImageLookupMatch[]> {
    const { data } = await this.supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new SourceError("ログインが必要です", 401);
    // 中身を変えないので、読み込んだ画面のデータは捨てない（api() は POST の後に捨てる）
    const res = await fetch(new URL("/images/lookup", this.apiUrl), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": image.type || "application/octet-stream",
      },
      body: image,
    });
    const json = (await res.json().catch(() => ({}))) as {
      error?: string;
      matches?: {
        asset_id: string;
        distance: number;
        post_id: string | null;
        post_title: string | null;
        channel_name: string | null;
        published_at: string | null;
        published_date: string | null;
        events: {
          id: string;
          title: string;
          parent_title: string | null;
          starts_on: string | null;
        }[];
      }[];
    };
    if (!res.ok) {
      throw new SourceError(json.error ?? `画像を探せませんでした（${res.status}）`, res.status);
    }
    return (json.matches ?? []).map((m) => ({
      assetId: m.asset_id,
      distance: m.distance,
      postId: m.post_id,
      postTitle: m.post_title,
      channelName: m.channel_name,
      publishedAt: m.published_at,
      publishedDate: m.published_date,
      events: m.events.map((e) => ({
        id: e.id,
        title: e.title,
        parentTitle: e.parent_title,
        startsOn: e.starts_on,
      })),
    }));
  }

  /** API からファイルの中身を読む */
  private async apiBlob(path: string): Promise<Blob> {
    const { data } = await this.supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new SourceError("ログインが必要です", 401);
    const res = await fetch(new URL(path, this.apiUrl), {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new SourceError(`ファイルを読めませんでした（${res.status}）`, res.status);
    return res.blob();
  }

  async viewer(): Promise<Viewer> {
    const { data } = await this.supabase.auth.getUser();
    const user = data.user;
    const meta = user?.user_metadata as { full_name?: string; name?: string } | undefined;
    // 表示用。照合はデータベースが認証の記録で行う
    const discordUserId = user?.identities?.find((i) => i.provider === "discord")?.id ?? null;
    const [profile] = rowsOf<{ role: string; display_name: string | null }>(
      await this.supabase.rpc("my_profile"),
    );
    return {
      name: profile?.display_name ?? meta?.full_name ?? meta?.name ?? "ログイン中",
      isMember: profile !== undefined,
      isAdmin: profile?.role === "admin",
      canWork: profile?.role === "admin" || profile?.role === "worker",
      discordUserId,
    };
  }

  async listIntake(
    state: IntakeState,
    sort: IntakeSort = "default",
    kind?: string,
  ): Promise<IntakeSummary[]> {
    const { items } = await this.api<{ items: IntakeRow[] }>(
      "GET",
      `/intake?${new URLSearchParams({ state, limit: "200", sort, ...(kind ? { kind } : {}) }).toString()}`,
    );
    return items.map(summarize);
  }

  async similarImages(intakeId: string): Promise<ImageSimilarity[]> {
    const { items } = await this.api<{
      items: { ref: string; matches: (SimilarAssetRow & { distance: number })[] }[];
    }>("GET", `/intake/${encodeURIComponent(intakeId)}/similar`);
    return items.map((i) => ({
      ref: i.ref,
      matches: i.matches.map((m) => ({ ...similarAssetOf(m), distance: m.distance })),
    }));
  }

  async workLog(filter: { kind?: WorkerKind; userId?: string; before?: number }): Promise<WorkLog> {
    const query = new URLSearchParams({
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.userId ? { user_id: filter.userId } : {}),
      ...(filter.before ? { before: String(filter.before) } : {}),
    });
    const r = await this.api<{
      items: {
        id: string;
        worked_at: string;
        worker_kind: WorkerKind;
        user_name: string | null;
        agent: string | null;
        action: string;
        label: string;
        target_type: WorkLogItem["targetType"];
        target_id: string | null;
        target_label: string | null;
        item_count: number;
      }[];
      next: number | null;
      workers: {
        worker_kind: WorkerKind;
        user_id: string | null;
        user_name: string | null;
        agent: string | null;
        total: number;
        week: number;
        last_at: string;
      }[];
    }>("GET", `/work-log?${query.toString()}`);
    return {
      items: r.items.map((i) => ({
        id: Number(i.id),
        workedAt: i.worked_at,
        kind: i.worker_kind,
        userName: i.user_name,
        agent: i.agent,
        action: i.action,
        label: i.label,
        targetType: i.target_type,
        targetId: i.target_id,
        targetLabel: i.target_label,
        itemCount: i.item_count,
      })),
      next: r.next,
      workers: r.workers.map((w) => ({
        kind: w.worker_kind,
        userId: w.user_id,
        userName: w.user_name,
        agent: w.agent,
        total: w.total,
        week: w.week,
        lastAt: w.last_at,
      })),
    };
  }

  async workChanges(id: number): Promise<{ changes: WorkChange[]; total: number }> {
    return this.api("GET", `/work-log/${id}`);
  }

  async listDuplicates(): Promise<{ total: number; items: DuplicatePair[] }> {
    const r = await this.api<{
      total: number;
      items: {
        id: string;
        distance: number | null;
        left: SimilarAssetRow;
        right: SimilarAssetRow;
      }[];
    }>("GET", "/duplicates");
    return {
      total: r.total,
      items: r.items.map((p) => ({
        id: p.id,
        distance: p.distance,
        left: similarAssetOf(p.left),
        right: similarAssetOf(p.right),
      })),
    };
  }

  async decideDuplicate(id: string, decision: "same" | "distinct"): Promise<void> {
    await this.api("POST", `/duplicates/${encodeURIComponent(id)}`, { decision });
  }

  async listFaceDecided(filter: {
    entityId?: string;
    state?: "accepted" | "rejected";
    before?: string;
  }): Promise<FaceDecidedItem[]> {
    const q = new URLSearchParams();
    if (filter.entityId) q.set("entity_id", filter.entityId);
    if (filter.state) q.set("state", filter.state);
    if (filter.before) q.set("before", filter.before);
    const r = await this.api<{
      items: (ApiFace & {
        state: "accepted" | "rejected";
        chosen: { entity_id: string; name: string } | null;
        reviewed_at: string | null;
        reviewed_by_name: string | null;
      })[];
    }>("GET", `/faces/decided${q.size ? `?${q.toString()}` : ""}`);
    return r.items.map((f) => ({
      ...faceFromApi(f),
      state: f.state,
      chosen: f.chosen ? { entityId: f.chosen.entity_id, name: f.chosen.name } : null,
      reviewedAt: f.reviewed_at,
      reviewedByName: f.reviewed_by_name,
    }));
  }

  async undoFace(id: string): Promise<void> {
    await this.api("POST", `/faces/${encodeURIComponent(id)}/undo`);
  }

  async listVideos(view: VideoView, offset = 0): Promise<VideoList> {
    const q = new URLSearchParams({ view, limit: "50", offset: String(offset) });
    const r = await this.api<{
      counts: VideoList["counts"];
      last_scanned_at: string | null;
      short_video_ms: number;
      items: ApiVideo[];
    }>("GET", `/videos?${q.toString()}`);
    return {
      counts: r.counts,
      lastScannedAt: r.last_scanned_at,
      shortVideoMs: r.short_video_ms,
      items: r.items.map(videoFromApi),
    };
  }

  async getVideo(sha256: string): Promise<VideoDetail> {
    const r = await this.api<
      ApiVideo & {
        people: { label: string; presence_ms: number }[];
        scenes: { start_ms: number; end_ms: number; people: [number, number][] }[];
        chapters: { start_ms: number; end_ms: number }[];
        sheets: ApiSheet[];
        sheets_version: string | null;
        appearances_list: {
          id: string;
          label: string;
          start_ms: number;
          end_ms: number;
          presence_ms: number;
          score: number;
          closeup: boolean;
          state: VideoAppearance["state"];
          reviewed_at: string | null;
          reviewed_by_name: string | null;
        }[];
        clips_list: ApiClip[];
        next_todo: string | null;
      }
    >("GET", `/videos/${encodeURIComponent(sha256)}`);
    return {
      ...videoFromApi(r),
      people: r.people.map((p) => ({ label: p.label, presenceMs: p.presence_ms })),
      scenes: r.scenes.map((s) => ({
        startMs: s.start_ms,
        endMs: s.end_ms,
        people: s.people.flatMap(([i]) => r.people[i]?.label ?? []),
      })),
      chapters: r.chapters.map((c) => ({ startMs: c.start_ms, endMs: c.end_ms })),
      sheets: r.sheets.map(sheetFromApi),
      sheetsVersion: r.sheets_version,
      appearanceList: r.appearances_list.map((a) => ({
        id: a.id,
        label: a.label,
        startMs: a.start_ms,
        endMs: a.end_ms,
        presenceMs: a.presence_ms,
        score: a.score,
        closeup: a.closeup,
        state: a.state,
        reviewedAt: a.reviewed_at,
        reviewedByName: a.reviewed_by_name,
      })),
      clipList: r.clips_list.map(clipFromApi),
      nextTodo: r.next_todo,
    };
  }

  async reviewVideos(sha256s: string[], decision: "needed" | "not_needed"): Promise<void> {
    await this.api("POST", "/videos/review", { sha256s, decision });
  }

  async decideVideo(sha256: string, d: VideoDecision): Promise<string | null> {
    const body =
      d.action === "keep"
        ? {
            action: d.action,
            ...(d.appearanceId ? { appearance_id: d.appearanceId } : {}),
            start_ms: d.startMs,
            end_ms: d.endMs,
            ...(d.memo ? { memo: d.memo } : {}),
            ...(d.more ? { more: true } : {}),
          }
        : { action: d.action, appearance_id: d.appearanceId };
    const r = await this.api<{ clip_id: string | null }>(
      "POST",
      `/videos/${encodeURIComponent(sha256)}/decide`,
      body,
    );
    return r.clip_id;
  }

  async undoAppearance(id: string): Promise<void> {
    await this.api("POST", `/video-appearances/${encodeURIComponent(id)}/undo`);
  }

  async listVideoClips(offset = 0): Promise<{ total: number; items: VideoClipCard[] }> {
    const r = await this.api<{
      total: number;
      items: (ApiClip & {
        sha256: string;
        asset_id: string | null;
        post_id: string | null;
        title: string | null;
        published_on: string | null;
        channel_name: string | null;
        tile: (ApiSheet & { sheet: number; index: number }) | null;
        sheets_version: string | null;
      })[];
    }>("GET", `/video-clips?limit=50&offset=${offset}`);
    return {
      total: r.total,
      items: r.items.map((c) => ({
        ...clipFromApi(c),
        sha256: c.sha256,
        assetId: c.asset_id,
        postId: c.post_id,
        title: c.title,
        publishedOn: c.published_on,
        channelName: c.channel_name,
        tile: c.tile ? { ...sheetFromApi(c.tile), sheet: c.tile.sheet, index: c.tile.index } : null,
        sheetsVersion: c.sheets_version,
      })),
    };
  }

  async updateVideoClip(
    id: string,
    clip: { startMs: number; endMs: number; memo: string },
  ): Promise<void> {
    await this.api("POST", `/video-clips/${encodeURIComponent(id)}`, {
      start_ms: clip.startMs,
      end_ms: clip.endMs,
      memo: clip.memo,
    });
  }

  async removeVideoClip(id: string): Promise<void> {
    await this.api("POST", `/video-clips/${encodeURIComponent(id)}/remove`);
  }

  async sceneSheet(
    sha256: string,
    sheet: number,
    version: string | null,
  ): Promise<{ url: string; release: () => void } | null> {
    try {
      // 版を付けて、調べ直した後にブラウザが前の画像を使わないようにする
      const q = version ? `?v=${encodeURIComponent(version)}` : "";
      const blob = await this.apiBlob(`/videos/${encodeURIComponent(sha256)}/sheets/${sheet}${q}`);
      const url = URL.createObjectURL(blob);
      return { url, release: () => URL.revokeObjectURL(url) };
    } catch {
      return null;
    }
  }

  async listLinking(query: LinkingQuery): Promise<LinkingList> {
    const params = new URLSearchParams({ tab: query.tab, target: query.target, sort: query.sort });
    if (query.kind) params.set("kind", query.kind);
    if (query.eventId) params.set("event_id", query.eventId);
    if (query.strong) params.set("strong", "1");
    const r = await this.api<{
      total: number;
      counts: { todo: number; done: number };
      kinds: { kind: string; count: number }[];
      events: (ApiLinkingEvent & { count: number })[];
      items: {
        post_id: string;
        title: string | null;
        author_name: string | null;
        channel_name: string;
        channel_kind: string;
        published_at: string | null;
        images_total: number;
        images_remaining: number;
        best: { event: ApiLinkingEvent; strong: boolean; reasons: LinkingReason[] } | null;
      }[];
    }>("GET", `/linking?${params}`);
    return {
      total: r.total,
      counts: r.counts,
      kinds: r.kinds,
      events: r.events.map((e) => ({ ...linkingEventOf(e), count: e.count })),
      items: r.items.map((i) => ({
        postId: i.post_id,
        title: i.title,
        authorName: i.author_name,
        channelName: i.channel_name,
        channelKind: i.channel_kind,
        publishedAt: i.published_at,
        imagesTotal: i.images_total,
        imagesRemaining: i.images_remaining,
        best: i.best && {
          event: linkingEventOf(i.best.event),
          strong: i.best.strong,
          reasons: i.best.reasons,
        },
      })),
    };
  }

  async getLinkingPost(postId: string): Promise<LinkingCard> {
    const r = await this.api<{
      post: {
        id: string;
        title: string | null;
        url: string | null;
        published_at: string | null;
        channel_name: string;
        channel_kind: string;
        author_name: string | null;
        text: string;
      };
      images: {
        asset_id: string;
        file_asset_id: string | null;
        own: boolean;
        events: ApiLinkingEvent[];
        decision: string | null;
      }[];
      candidates: {
        event: ApiLinkingEvent;
        score: number;
        strong: boolean;
        days_after: number;
        reasons: LinkingReason[];
        used_in_post: boolean;
        subject_status: ParticipantStatus | null;
        status_event_id: string;
        cover_file_asset_id: string | null;
        schedules: {
          event: ApiLinkingEvent;
          reasons: LinkingReason[];
          days_after: number;
          used_in_post: boolean;
          best: boolean;
        }[];
      }[];
      months_before: number;
    }>("GET", `/linking/posts/${encodeURIComponent(postId)}`);
    return {
      post: {
        id: r.post.id,
        title: r.post.title,
        url: r.post.url,
        publishedAt: r.post.published_at,
        channelName: r.post.channel_name,
        channelKind: r.post.channel_kind,
        authorName: r.post.author_name,
        text: r.post.text,
      },
      images: r.images.map((i) => ({
        assetId: i.asset_id,
        fileAssetId: i.file_asset_id,
        own: i.own,
        events: i.events.map(linkingEventOf),
        decision: i.decision,
      })),
      candidates: r.candidates.map((c) => ({
        event: linkingEventOf(c.event),
        score: c.score,
        strong: c.strong,
        daysAfter: c.days_after,
        reasons: c.reasons,
        usedInPost: c.used_in_post,
        subjectStatus: c.subject_status,
        statusEventId: c.status_event_id,
        cover: c.cover_file_asset_id ? { fileAssetId: c.cover_file_asset_id } : null,
        schedules: c.schedules.map((d) => ({
          event: linkingEventOf(d.event),
          reasons: d.reasons,
          daysAfter: d.days_after,
          usedInPost: d.used_in_post,
          best: d.best,
        })),
      })),
      monthsBefore: r.months_before,
    };
  }

  async linkImages(assetIds: string[], eventId: string, created?: boolean): Promise<void> {
    await this.api("POST", "/linking/link", {
      asset_ids: assetIds,
      event_id: eventId,
      ...(created ? { created: true } : {}),
    });
  }

  async unlinkImage(assetId: string, eventId: string): Promise<void> {
    await this.api("POST", "/linking/unlink", { asset_id: assetId, event_id: eventId });
  }

  async markUnrelated(assetIds: string[]): Promise<void> {
    await this.api("POST", "/linking/unrelated", { asset_ids: assetIds });
  }

  async undoUnrelated(assetId: string): Promise<void> {
    await this.api("POST", "/linking/undo", { asset_id: assetId });
  }

  async listFaceReview(
    entityId?: string,
  ): Promise<{ totalPending: number; items: FaceReviewItem[] }> {
    const r = await this.api<{ total_pending: number; items: ApiFace[] }>(
      "GET",
      `/faces/review${entityId ? `?${new URLSearchParams({ entity_id: entityId }).toString()}` : ""}`,
    );
    return { totalPending: r.total_pending, items: r.items.map(faceFromApi) };
  }

  async decideFaces(items: FaceDecision[]): Promise<{ decided: number; skipped: string[] }> {
    return this.api("POST", "/faces/decide", {
      items: items.map((i) => ({
        id: i.id,
        decision: i.decision,
        ...(i.entityId ? { entity_id: i.entityId } : {}),
      })),
    });
  }

  async faceStats(): Promise<FaceStats> {
    const r = await this.api<{
      people: {
        entity_id: string;
        name: string;
        pending: number;
        accepted: number;
        rejected: number;
        replaced: number;
      }[];
      confusions: {
        top: { entity_id: string; name: string };
        chosen: { entity_id: string; name: string };
        count: number;
      }[];
    }>("GET", "/faces/stats");
    return {
      people: r.people.map((p) => ({
        entityId: p.entity_id,
        name: p.name,
        pending: p.pending,
        accepted: p.accepted,
        rejected: p.rejected,
        replaced: p.replaced,
      })),
      confusions: r.confusions.map((c) => ({
        top: { entityId: c.top.entity_id, name: c.top.name },
        chosen: { entityId: c.chosen.entity_id, name: c.chosen.name },
        count: c.count,
      })),
    };
  }

  async faceLearning(): Promise<{ judged: number; runs: FaceLearningRun[] } | null> {
    const r = await this.api<{
      judged: number;
      items: {
        id: string;
        tried_at: string;
        adopted: boolean;
        judged: number;
        next_after: number;
        holdout_faces: number;
        tagged_people: number;
        results: FaceLearningRun["results"];
        people: FaceLearningRun["people"];
      }[];
    }>("GET", "/faces/learning-runs").catch((e: unknown) => {
      if (e instanceof SourceError && e.status === 404) return null;
      throw e;
    });
    if (!r) return null;
    return {
      judged: r.judged,
      runs: r.items.map((i) => ({
        id: i.id,
        triedAt: i.tried_at,
        adopted: i.adopted,
        judged: i.judged,
        nextAfter: i.next_after,
        holdoutFaces: i.holdout_faces,
        taggedPeople: i.tagged_people,
        results: i.results,
        people: i.people,
      })),
    };
  }

  async intakeKinds(state: IntakeState): Promise<IntakeKindCount[]> {
    const { kinds } = await this.api<{ kinds?: IntakeKindCount[] }>(
      "GET",
      `/intake?${new URLSearchParams({ state, limit: "1" }).toString()}`,
    );
    return kinds ?? [];
  }

  async countIntake(state: IntakeState): Promise<number> {
    const { total } = await this.api<{ total: number }>(
      "GET",
      `/intake?${new URLSearchParams({ state, limit: "1" }).toString()}`,
    );
    return total;
  }

  menuCounts(): Promise<MenuCounts> {
    return this.api<MenuCounts>("GET", "/intake/counts");
  }

  async getIntake(id: string): Promise<IntakeDetail> {
    const {
      item,
      draft_valid,
      issues,
      chosen_images_only,
      ask_account,
      undoable,
      display_title,
      dropped_images,
    } = await this.api<{
      item: IntakeDetailRow;
      draft_valid: boolean;
      issues: IntakeIssue[];
      chosen_images_only?: boolean;
      ask_account?: AccountService | null;
      undoable?: boolean;
      display_title?: string | null;
      dropped_images?: number;
    }>("GET", `/intake/${encodeURIComponent(id)}`);
    const [channel] = rowsOf<ChannelRow>(
      await this.supabase
        .from("channels")
        .select("id, key, name, kind, availability, owner_entity_id")
        .eq("id", item.channel_id),
    );
    return {
      ...summarize({
        ...item,
        channel_key: channel?.key ?? "",
        channel_name: channel?.name ?? "（不明な情報源）",
        ...(channel?.kind ? { channel_kind: channel.kind } : {}),
        display_title: display_title ?? null,
        ask_account: ask_account ?? null,
      }),
      draft: item.draft,
      draftValid: draft_valid,
      issues,
      reviewNote: item.review_note,
      // 取り込んだファイルは数が多く大きいので、別に読む（loadIntakeFiles）
      previews: {},
      pageHtml: {},
      playUrls: stagedPlayUrls(item.draft, item.staged_files),
      channelAvailability: channel?.availability ?? null,
      channelOwnerId: channel?.owner_entity_id ?? null,
      chosenImagesOnly: chosen_images_only === true,
      undoable: undoable === true,
      droppedImages: dropped_images ?? 0,
    };
  }

  loadIntakeFiles(detail: IntakeDetail, onFile: (file: IntakeFile) => void): () => void {
    // 取り込んだ画像（SHA-256 が付いているもの）と、動画の表紙の画像を、縮めた画像で読む。原寸の画像を
    // 何十枚も並べると、スマホでは画像を広げるメモリが足りなくなり、画面が白くなる。原寸は押したときに読む。
    // 保存した Web ページ（数 MB〜十数 MB）は、「保存した原文を見る」を押したときに読む（loadIntakeMedia）
    const targets = (detail.draft.assets ?? []).flatMap((a) => {
      const poster = a.attributes?.["poster_sha256"];
      if (a.media_type === "video" && typeof poster === "string") {
        return [{ ref: a.ref, sha256: poster, page: false }];
      }
      return a.sha256 && a.media_type === "image"
        ? [{ ref: a.ref, sha256: a.sha256, page: false }]
        : [];
    });
    const urls: string[] = [];
    let stopped = false;
    const next = async (): Promise<void> => {
      for (let t = targets.shift(); t && !stopped; t = targets.shift()) {
        try {
          const blob = await this.apiBlob(
            `/intake/${encodeURIComponent(detail.id)}/files/${t.sha256}${t.page ? "" : "?size=thumb"}`,
          );
          if (stopped) return;
          if (t.page) {
            onFile({ ref: t.ref, html: await blob.text() });
          } else {
            const url = URL.createObjectURL(blob);
            urls.push(url);
            onFile({ ref: t.ref, previewUrl: url });
          }
        } catch {
          // 読めないファイル（片付けた後・保存先に届かない）は、表示しないだけ
        }
      }
    };
    // 保存先に負担をかけないよう、同時に読むのは 4 つまで
    for (let i = 0; i < 4; i++) void next();
    return () => {
      stopped = true;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }

  async getEventArticle(eventId: string): Promise<EventArticleView> {
    const res = await this.api<{
      article: {
        body: string;
        sections: {
          days?: {
            date: string;
            outfit_note: string;
            outfit_assets: string[];
            content: string;
            streams: { url: string; title: string; note: string }[];
          }[];
        };
        updated_at: string;
        author_name: string | null;
      } | null;
    }>("GET", `/events/${encodeURIComponent(eventId)}/article`);
    return {
      article: res.article
        ? {
            body: res.article.body,
            days: (res.article.sections.days ?? []).map((d) => ({
              date: d.date,
              outfitNote: d.outfit_note,
              outfitAssets: d.outfit_assets,
              content: d.content,
              streams: d.streams,
            })),
            updatedAt: res.article.updated_at,
            authorName: res.article.author_name,
          }
        : null,
    };
  }

  async getEventSetlists(eventId: string): Promise<EventSetlistsView> {
    const res = await this.api<{
      subject: { id: string; name: string } | null;
      has_schedule: boolean;
      setlists: {
        event_id: string;
        title: string | null;
        starts_on: string | null;
        part: string | null;
        is_schedule: boolean;
        is_legacy: boolean;
        items: {
          id: string;
          item_type: string;
          work_id: string | null;
          work_name: string | null;
          title: string | null;
          note: string | null;
          subject_status: ItemParticipation;
        }[];
      }[];
    }>("GET", `/events/${encodeURIComponent(eventId)}/setlists`);
    return {
      subject: res.subject,
      hasSchedule: res.has_schedule,
      setlists: res.setlists.map((s) => ({
        eventId: s.event_id,
        title: s.title,
        startsOn: s.starts_on,
        part: s.part,
        isSchedule: s.is_schedule,
        isLegacy: s.is_legacy,
        items: s.items.map((i) => ({
          id: i.id,
          itemType: i.item_type,
          workId: i.work_id,
          workName: i.work_name,
          title: i.title,
          note: i.note,
          subjectStatus: i.subject_status,
        })),
      })),
    };
  }

  async setItemParticipation(
    itemId: string,
    entityId: string,
    status: ItemParticipation,
  ): Promise<void> {
    await this.api("POST", `/event-items/${encodeURIComponent(itemId)}/participants`, {
      entity_id: entityId,
      status,
    });
  }

  async saveEventArticle(
    eventId: string,
    article: { body: string; days: ArticleDay[] },
  ): Promise<void> {
    await this.api("POST", `/events/${encodeURIComponent(eventId)}/article`, {
      body: article.body,
      sections: {
        days: article.days.map((d) => ({
          date: d.date,
          outfit_note: d.outfitNote,
          outfit_assets: d.outfitAssets,
          content: d.content,
          streams: d.streams,
        })),
      },
    });
  }

  async saveEventItems(eventId: string, items: SetlistItem[]): Promise<void> {
    await this.api("POST", `/events/${encodeURIComponent(eventId)}/items`, {
      items: items.map((i) => ({
        id: i.id,
        item_type: i.itemType,
        work_id: i.workId,
        title: i.workId ? null : i.title,
        note: i.note,
      })),
    });
  }

  async getDashboard(): Promise<Dashboard> {
    interface Ev {
      id: string;
      title: string | null;
      parent_id: string | null;
      parent_title: string | null;
      starts_on: string | null;
      songs?: number;
    }
    const ev = (e: Ev): DashboardEvent => ({
      id: e.id,
      title: e.title,
      parentId: e.parent_id,
      parentTitle: e.parent_title,
      startsOn: e.starts_on,
      ...(e.songs !== undefined ? { songs: e.songs } : {}),
    });
    const r = await this.api<{
      subject: { id: string; name: string } | null;
      tasks: null | {
        pending: number;
        pending_oldest: string | null;
        triage: { blog: number; news: number };
        missing_files: {
          count: number;
          posts: { id: string; title: string | null; published_at: string | null; files: number }[];
        };
        unknown_participation: { count: number; events: Ev[] } | null;
        setlist_missing: { count: number; events: Ev[] } | null;
        overdue: { count: number; events: Ev[] };
        participation_missing?: { count: number; events: Ev[] } | null;
        episodes_without_work?: { count: number; events: Ev[] };
        similar_images?: { count: number; unhashed: number };
        unlinked_images?: number | null;
        pending_faces?: number;
        open_videos?: number;
      };
      data: {
        posts: { channel_id: string; name: string; kind: string; count: number }[];
        assets: { media_type: string; count: number; stored?: number }[];
        events: { kind: string; count: number }[];
        schedules: number;
        people: number;
        songs: number;
        posts_range: { oldest: string | null; newest: string | null };
        writings?: { kind: string; count: number }[] | null;
      };
      recent: {
        days: { date: string; approved: number; rejected: number; discarded: number }[];
        approved: {
          post_id: string | null;
          title: string | null;
          channel: string;
          reviewed_at: string;
        }[];
      };
    }>("GET", "/dashboard");
    const t = r.tasks;
    return {
      subject: r.subject,
      tasks: t && {
        pending: t.pending,
        pendingOldest: t.pending_oldest,
        triage: t.triage,
        missingFiles: {
          count: t.missing_files.count,
          posts: t.missing_files.posts.map((p) => ({
            id: p.id,
            title: p.title,
            publishedAt: p.published_at,
            files: p.files,
          })),
        },
        unknownParticipation: t.unknown_participation && {
          count: t.unknown_participation.count,
          events: t.unknown_participation.events.map(ev),
        },
        setlistMissing: t.setlist_missing && {
          count: t.setlist_missing.count,
          events: t.setlist_missing.events.map(ev),
        },
        overdue: { count: t.overdue.count, events: t.overdue.events.map(ev) },
        participationMissing: t.participation_missing
          ? {
              count: t.participation_missing.count,
              events: t.participation_missing.events.map(ev),
            }
          : null,
        episodesWithoutWork: {
          count: t.episodes_without_work?.count ?? 0,
          events: (t.episodes_without_work?.events ?? []).map(ev),
        },
        similarImages: t.similar_images ?? { count: 0, unhashed: 0 },
        unlinkedImages: t.unlinked_images ?? null,
        pendingFaces: t.pending_faces ?? 0,
        ...(t.open_videos !== undefined ? { openVideos: t.open_videos } : {}),
      },
      data: {
        posts: r.data.posts.map((p) => ({
          channelId: p.channel_id,
          name: p.name,
          kind: p.kind,
          count: p.count,
        })),
        assets: r.data.assets.map((a) => ({
          mediaType: a.media_type,
          count: a.count,
          stored: a.stored ?? 0,
        })),
        events: r.data.events,
        schedules: r.data.schedules,
        people: r.data.people,
        songs: r.data.songs,
        postsRange: r.data.posts_range,
        writings: r.data.writings ?? null,
      },
      recent: {
        days: r.recent.days,
        approved: r.recent.approved.map((a) => ({
          postId: a.post_id,
          title: a.title,
          channel: a.channel,
          reviewedAt: a.reviewed_at,
        })),
      },
    };
  }

  async listSongs(): Promise<SongList> {
    const res = await this.api<{
      releases: {
        id: string;
        subtype: string;
        name: string;
        released_on: string | null;
        tracks: {
          song_id: string;
          name: string;
          position: number | null;
          is_title: boolean;
          editions: string[];
        }[];
      }[];
      songs: {
        id: string;
        name: string;
        performed: number;
        appeared: number;
        not_appearing: number;
        in_release: boolean;
      }[];
      subject: { id: string; name: string } | null;
    }>("GET", "/songs");
    return {
      subject: res.subject,
      releases: res.releases.map((r) => ({
        id: r.id,
        subtype: r.subtype,
        name: r.name,
        releasedOn: r.released_on,
        tracks: r.tracks.map((t) => ({
          songId: t.song_id,
          name: t.name,
          position: t.position,
          isTitle: t.is_title,
          editions: t.editions,
        })),
      })),
      songs: res.songs.map((s) => ({
        id: s.id,
        name: s.name,
        performed: s.performed,
        appeared: s.appeared,
        notAppearing: s.not_appearing,
        inRelease: s.in_release,
      })),
    };
  }

  async getParticipationCheck(): Promise<ParticipationCheck> {
    type Row = {
      id: string;
      title: string | null;
      kind: string;
      starts_on: string | null;
      ends_on: string | null;
      date_precision: string | null;
      parent_title: string | null;
      work_name: string | null;
      regular: boolean;
      role: string;
      status: ParticipantStatus | null;
    };
    const r = await this.api<{
      subject: { id: string; name: string } | null;
      overdue: Row[];
      missing: Row[];
      counts: { overdue: number; missing: number } | null;
    }>("GET", "/participation");
    const row = (e: Row): ParticipationCheckEvent => ({
      id: e.id,
      title: e.title,
      kind: e.kind,
      startsOn: e.starts_on,
      endsOn: e.ends_on,
      datePrecision: e.date_precision,
      parentTitle: e.parent_title,
      workName: e.work_name,
      regular: e.regular,
      role: e.role,
      status: e.status,
    });
    return {
      subject: r.subject,
      overdue: r.overdue.map(row),
      missing: r.missing.map(row),
      counts: r.counts ?? { overdue: 0, missing: 0 },
    };
  }

  async setSubjectParticipation(
    eventId: string,
    status: ParticipantStatus,
    role?: string,
  ): Promise<void> {
    await this.api("POST", `/participation/${encodeURIComponent(eventId)}`, {
      status,
      ...(role ? { role } : {}),
    });
  }

  async getWorkGrouping(): Promise<WorkGrouping> {
    const r = await this.api<{
      groups: WorkGroup[];
      works: GroupingWorkOption[];
      counts: { episodes: number };
      skipped?: {
        id: string;
        title: string | null;
        kind: string;
        starts_on: string | null;
        date_precision: string | null;
      }[];
    }>("GET", "/work-grouping");
    return {
      groups: r.groups.map(groupingGroupOf),
      works: r.works,
      counts: r.counts,
      skipped: (r.skipped ?? []).map((e) => ({
        id: e.id,
        title: e.title,
        kind: e.kind,
        startsOn: e.starts_on,
        datePrecision: e.date_precision,
      })),
    };
  }

  async setNoWork(eventIds: string[], skip: boolean): Promise<{ changed: number }> {
    return this.api<{ changed: number }>("POST", "/work-grouping/skip", {
      event_ids: eventIds,
      skip,
    });
  }

  async attachToWork(
    workId: string,
    eventIds: string[],
  ): Promise<{ attached: number; skipped: number }> {
    return this.api<{ attached: number; skipped: number }>(
      "POST",
      `/works/${encodeURIComponent(workId)}/attach`,
      { event_ids: eventIds },
    );
  }

  async listPeople(query?: string): Promise<PersonSummary[]> {
    const q = query?.trim();
    const { items } = await this.api<{
      items: {
        id: string;
        name: string;
        reading: string | null;
        subtype: string | null;
        archive_subject: boolean;
        groups: { id: string; name: string; subtype: string | null }[];
        counts: {
          posts: number;
          mentioned: number;
          mentions_subject: number;
          appears: number;
          events: number;
        };
      }[];
    }>("GET", `/people${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    return items.map((p) => ({
      id: p.id,
      name: p.name,
      reading: p.reading,
      subtype: p.subtype,
      archiveSubject: p.archive_subject,
      groups: p.groups,
      counts: {
        posts: p.counts.posts,
        mentioned: p.counts.mentioned,
        mentionsSubject: p.counts.mentions_subject,
        appears: p.counts.appears,
        events: p.counts.events,
      },
    }));
  }

  async getPerson(id: string): Promise<PersonView> {
    const r = await this.api<{
      person: {
        id: string;
        name: string;
        reading: string | null;
        aliases: string[];
        subtype: string | null;
        archive_subject: boolean;
      };
      subject: { id: string; name: string } | null;
      relations: {
        id: string;
        relation: string;
        direction: "out" | "in";
        other_id: string;
        other_name: string;
        other_type: string;
        other_subtype: string | null;
        valid_from: string | null;
        valid_to: string | null;
      }[];
      statements: {
        id: string;
        property: string;
        value_text: string | null;
        value_entity_id: string | null;
        value_entity_name: string | null;
        value_date: string | null;
        stated_on: string | null;
        valid_from: string | null;
        valid_to: string | null;
        speaker_type: string;
        speaker_id: string | null;
        speaker_name: string | null;
        post_id: string | null;
        post_title: string | null;
        classification: Classification;
      }[];
      counts: {
        posts: number;
        mentioned: number;
        appears: number;
        events: { appeared: number; scheduled: number; not_appearing: number; cancelled: number };
      };
      post_kinds: { kind: string; count: number }[];
      speakers: { id: string | null; name: string | null; type: string | null; count: number }[];
      mentions_of_subject: number | null;
    }>("GET", `/people/${encodeURIComponent(id)}`);
    return {
      person: {
        id: r.person.id,
        name: r.person.name,
        reading: r.person.reading,
        aliases: r.person.aliases,
        subtype: r.person.subtype,
        archiveSubject: r.person.archive_subject,
      },
      subject: r.subject,
      relations: r.relations.map((x) => ({
        id: x.id,
        relation: x.relation,
        direction: x.direction,
        other: { id: x.other_id, name: x.other_name, type: x.other_type, subtype: x.other_subtype },
        validFrom: x.valid_from,
        validTo: x.valid_to,
      })),
      statements: r.statements.map((x) => ({
        id: x.id,
        property: x.property,
        value: x.value_text ?? x.value_entity_name ?? x.value_date ?? "",
        valueEntityId: x.value_entity_id,
        statedOn: x.stated_on,
        validFrom: x.valid_from,
        validTo: x.valid_to,
        speakerType: x.speaker_type,
        speaker: x.speaker_id ? { id: x.speaker_id, name: x.speaker_name ?? "" } : null,
        post: x.post_id ? { id: x.post_id, title: x.post_title } : null,
        classification: x.classification,
      })),
      counts: {
        posts: r.counts.posts,
        mentioned: r.counts.mentioned,
        appears: r.counts.appears,
        events: {
          appeared: r.counts.events.appeared,
          scheduled: r.counts.events.scheduled,
          notAppearing: r.counts.events.not_appearing,
          cancelled: r.counts.events.cancelled,
        },
      },
      postKinds: r.post_kinds,
      speakers: r.speakers,
      mentionsOfSubject: r.mentions_of_subject,
    };
  }

  async listPersonPosts(
    id: string,
    filter: { kind?: string },
    page: { offset: number; limit: number },
  ): Promise<{ items: PersonPost[]; hasMore: boolean }> {
    const params = new URLSearchParams({ offset: String(page.offset), limit: String(page.limit) });
    if (filter.kind) params.set("kind", filter.kind);
    const r = await this.api<{
      items: {
        post_id: string;
        title: string | null;
        date: string | null;
        precision: string | null;
        channel_name: string;
        channel_kind: string;
        availability: string | null;
        images: number;
        head: string | null;
      }[];
      has_more: boolean;
    }>("GET", `/people/${encodeURIComponent(id)}/posts?${params.toString()}`);
    return {
      items: r.items.map((p) => ({
        postId: p.post_id,
        title: p.title,
        date: p.date,
        precision: p.precision,
        channelName: p.channel_name,
        channelKind: p.channel_kind,
        availability: p.availability,
        images: p.images,
        head: p.head,
      })),
      hasMore: r.has_more,
    };
  }

  async listPersonMentions(
    id: string,
    filter: { speaker?: string },
    page: { offset: number; limit: number },
  ): Promise<{ items: PersonMention[]; hasMore: boolean }> {
    const params = new URLSearchParams({ offset: String(page.offset), limit: String(page.limit) });
    if (filter.speaker) params.set("speaker", filter.speaker);
    const r = await this.api<{
      items: {
        post_id: string;
        title: string | null;
        date: string | null;
        precision: string | null;
        channel_name: string;
        channel_kind: string;
        speaker: { id: string; name: string; type: string | null } | null;
        marked: boolean;
        snippets: MentionSnippet[];
      }[];
      has_more: boolean;
    }>("GET", `/people/${encodeURIComponent(id)}/mentions?${params.toString()}`);
    return {
      items: r.items.map((m) => ({
        postId: m.post_id,
        title: m.title,
        date: m.date,
        precision: m.precision,
        channelName: m.channel_name,
        channelKind: m.channel_kind,
        speaker: m.speaker,
        marked: m.marked,
        snippets: m.snippets,
      })),
      hasMore: r.has_more,
    };
  }

  async listPersonEvents(id: string): Promise<PersonEvent[]> {
    const { items } = await this.api<{
      items: {
        id: string;
        title: string | null;
        kind: string;
        starts_on: string | null;
        ends_on: string | null;
        date_precision: string | null;
        episode_number: number | null;
        parent_id: string | null;
        work_id: string | null;
        work_name: string | null;
        regular: boolean;
        role: string;
        status: ParticipantStatus;
        character_name: string | null;
      }[];
    }>("GET", `/people/${encodeURIComponent(id)}/events`);
    return items.map((e) => ({
      id: e.id,
      title: e.title,
      kind: e.kind,
      startsOn: e.starts_on,
      endsOn: e.ends_on,
      datePrecision: e.date_precision,
      episodeNumber: e.episode_number,
      parentId: e.parent_id,
      work: e.work_id ? { id: e.work_id, name: e.work_name ?? "", regular: e.regular } : null,
      role: e.role,
      status: e.status,
      characterName: e.character_name,
    }));
  }

  async listWorks(filter: { subtype?: string; query?: string }): Promise<WorkSummary[]> {
    const params = new URLSearchParams();
    if (filter.subtype) params.set("subtype", filter.subtype);
    if (filter.query?.trim()) params.set("q", filter.query.trim());
    const { items } = await this.api<{
      items: (Omit<WorkSummary, "wholeId"> & { whole_id?: string | null })[];
    }>("GET", `/works${params.size > 0 ? `?${params.toString()}` : ""}`);
    return items.map(({ whole_id, ...w }) => ({ ...w, wholeId: whole_id ?? null }));
  }

  async addWorkEpisodes(id: string, episodes: EpisodeRow[], dryRun: boolean) {
    return this.api<{
      created: { index: number; id: string | null; title: string }[];
      skipped: { index: number; reason: string }[];
    }>("POST", `/works/${encodeURIComponent(id)}/episodes`, { episodes, dry_run: dryRun });
  }

  async ensureWorkWhole(workId: string): Promise<{ id: string; title: string }> {
    const r = await this.api<{ id: string; title: string }>(
      "POST",
      `/works/${encodeURIComponent(workId)}/whole`,
      {},
    );
    return { id: r.id, title: r.title };
  }

  async setWorkRegular(id: string, regular: boolean): Promise<void> {
    await this.api("POST", `/works/${encodeURIComponent(id)}/regular`, { regular });
  }

  async getWork(id: string): Promise<WorkView> {
    const r = await this.api<{
      work: {
        id: string;
        name: string;
        subtype: string | null;
        reading: string | null;
        regular: boolean;
      };
      subject: { id: string; name: string } | null;
      whole: { id: string; materials: number } | null;
      events: {
        id: string;
        title: string | null;
        kind: string;
        starts_on: string | null;
        date_precision: string | null;
        episode_number: number | null;
        parent_id: string | null;
        subject_status: string | null;
        materials: number;
      }[];
      images: {
        asset_id: string;
        file_asset_id: string | null;
        post_id: string;
        post_title: string | null;
        published_at: string | null;
        published_date: string | null;
        channel_name: string;
        event_id: string | null;
        event_title: string | null;
        event_starts_on: string | null;
        subject_appears: boolean;
      }[];
      more_images: boolean;
      // API が古い間は無い
      posts_without_images?: {
        id: string;
        title: string | null;
        published_at: string | null;
        published_date: string | null;
        channel_name: string;
        event_id: string | null;
        event_title: string | null;
      }[];
      more_posts?: boolean;
    }>("GET", `/works/${encodeURIComponent(id)}`);
    return {
      work: r.work,
      subject: r.subject,
      whole: r.whole ?? null,
      events: r.events.map((e) => ({
        id: e.id,
        title: e.title,
        kind: e.kind,
        startsOn: e.starts_on,
        datePrecision: e.date_precision,
        episodeNumber: e.episode_number,
        parentId: e.parent_id,
        subjectStatus: e.subject_status,
        materials: e.materials,
      })),
      images: r.images.map((i) => ({
        assetId: i.asset_id,
        fileAssetId: i.file_asset_id,
        postId: i.post_id,
        postTitle: i.post_title,
        publishedAt: i.published_at,
        publishedDate: i.published_date,
        channelName: i.channel_name,
        eventId: i.event_id,
        eventTitle: i.event_title,
        eventStartsOn: i.event_starts_on,
        subjectAppears: i.subject_appears,
      })),
      moreImages: r.more_images,
      postsWithoutImages: (r.posts_without_images ?? []).map((p) => ({
        id: p.id,
        title: p.title,
        publishedAt: p.published_at,
        publishedDate: p.published_date,
        channelName: p.channel_name,
        eventId: p.event_id,
        eventTitle: p.event_title,
      })),
      morePosts: r.more_posts === true,
    };
  }

  async getSong(id: string): Promise<SongDetail> {
    const res = await this.api<{
      song: { id: string; name: string; reading: string | null };
      releases: {
        id: string;
        subtype: string;
        name: string;
        position: number | null;
        is_title: boolean;
        released_on: string | null;
      }[];
      performances: {
        item_id: string;
        id: string;
        title: string;
        kind: string;
        starts_on: string | null;
        part: string | null;
        parent_id: string | null;
        parent_title: string | null;
        parent_kind: string | null;
        subject_status: ItemParticipation;
      }[];
      subject: { id: string; name: string } | null;
    }>("GET", `/songs/${encodeURIComponent(id)}`);
    return {
      ...res.song,
      releases: res.releases.map((r) => ({
        id: r.id,
        subtype: r.subtype,
        name: r.name,
        position: r.position,
        isTitle: r.is_title,
        releasedOn: r.released_on,
      })),
      subject: res.subject,
      performances: res.performances.map((p) => ({
        itemId: p.item_id,
        eventId: p.id,
        title: p.title,
        kind: p.kind,
        startsOn: p.starts_on,
        part: p.part,
        parentId: p.parent_id,
        parentTitle: p.parent_title,
        parentKind: p.parent_kind,
        subjectStatus: p.subject_status,
      })),
    };
  }

  importSongs(data: unknown): Promise<SongImportResult> {
    return this.api<SongImportResult>("POST", "/songs/import", data);
  }

  async loadIntakeMedia(intakeId: string, sha256: string): Promise<string> {
    const blob = await this.apiBlob(`/intake/${encodeURIComponent(intakeId)}/files/${sha256}`);
    return URL.createObjectURL(blob);
  }

  async decide(
    id: string,
    decision: Decision,
    options: { draft?: DraftInput; note?: string; basedOn?: string } = {},
  ): Promise<ApproveOutcome> {
    const body = {
      ...(options.note ? { note: options.note } : {}),
      ...(decision === "approve" && options.draft ? { draft: options.draft } : {}),
      ...(decision === "approve" && options.basedOn ? { based_on: options.basedOn } : {}),
    };
    const res = await this.api<ApproveResponse>(
      "POST",
      `/intake/${encodeURIComponent(id)}/${decision}`,
      body,
    );
    return approveOutcome(res);
  }

  async undoApproval(id: string): Promise<void> {
    await this.api("POST", `/intake/${encodeURIComponent(id)}/undo-approve`, {});
  }

  async restoreIntakeImages(id: string): Promise<{ restored: number; missing: number }> {
    return this.api<{ restored: number; missing: number }>(
      "POST",
      `/intake/${encodeURIComponent(id)}/restore-images`,
      {},
    );
  }

  async redetectIntake(): Promise<{ checked: number; updated: number }> {
    return this.api<{ checked: number; updated: number }>("POST", "/intake/redetect", {});
  }

  async reopenIntake(id: string): Promise<void> {
    await this.api("POST", `/intake/${encodeURIComponent(id)}/reopen`, {});
  }

  async labels(refs: { id: string; type: RefLabel["type"] }[]): Promise<RefLabel[]> {
    const byType = (type: RefLabel["type"]) => refs.filter((r) => r.type === type).map((r) => r.id);
    const found: RefLabel[] = [];
    const queries = [
      { type: "entity", table: "entities", column: "canonical_name" },
      { type: "event", table: "events", column: "title" },
      { type: "event_item", table: "event_items", column: "title" },
      { type: "term", table: "terms", column: "name" },
    ] as const;
    for (const q of queries) {
      const ids = byType(q.type);
      if (ids.length === 0) continue;
      const rows = rowsOf<Record<string, string>>(
        await this.supabase
          .from(q.table)
          .select(q.type === "event" ? `id, ${q.column}, kind` : `id, ${q.column}`)
          .in("id", ids),
      );
      for (const row of rows) {
        // 作品全体の出来事は、題名が作品の名前なので、回・号と見分けられるように添える（決定記録 0088）
        const whole = row["kind"] === WORK_WHOLE ? "（作品全体）" : "";
        found.push({ id: row["id"] ?? "", type: q.type, label: `${row[q.column] ?? ""}${whole}` });
      }
    }
    return refs.map(
      (r) =>
        found.find((f) => f.id === r.id && f.type === r.type) ?? {
          ...r,
          label: "（見つからない参照先）",
        },
    );
  }

  async findRefs(query: string): Promise<RefLabel[]> {
    const q = query.trim();
    if (!q) return [];
    const pattern = `%${q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    const [entities, events] = await Promise.all([
      this.supabase
        .from("entities")
        .select("id, canonical_name")
        .ilike("canonical_name", pattern)
        .limit(10),
      this.supabase.from("events").select("id, title").ilike("title", pattern).limit(10),
    ]);
    return [
      ...rowsOf<{ id: string; canonical_name: string }>(entities).map((r) => ({
        id: r.id,
        type: "entity" as const,
        label: r.canonical_name,
      })),
      ...rowsOf<{ id: string; title: string }>(events).map((r) => ({
        id: r.id,
        type: "event" as const,
        label: r.title,
      })),
    ];
  }

  async listTagCandidates(): Promise<RefLabel[]> {
    const rows = rowsOf<{ id: string; canonical_name: string }>(
      await this.supabase
        .from("entities")
        .select("id, canonical_name")
        .eq("attributes->>tag_candidate", "true")
        .is("merged_into", null)
        .order("reading", { ascending: true, nullsFirst: false })
        .limit(500),
    );
    return rows.map((r) => ({ id: r.id, type: "entity" as const, label: r.canonical_name }));
  }

  async listPostedAccounts(service: AccountService): Promise<PostedAccount[]> {
    const rows = rowsOf<AccountOwnerRow>(
      await this.supabase
        .from("entities")
        .select("id, type, canonical_name, accounts:attributes->accounts")
        .not("attributes->accounts", "is", null)
        .is("merged_into", null)
        .order("reading", { ascending: true, nullsFirst: false })
        .order("canonical_name")
        .limit(1000),
    );
    return postedAccountsOf(rows, service);
  }

  async search(
    query: string,
    options: TextSearchOptions = {},
    page: { offset: number; limit: number } = { offset: 0, limit: 50 },
  ): Promise<{ items: SearchHit[]; total: number }> {
    const q = query.trim();
    if (!q) return { items: [], total: 0 };
    // 絞り込み・並べ方・続きは、呼び出した人の権限で動く関数で行う（Issue #220）
    const rows = rowsOf<{
      asset_id: string;
      text_type: string;
      snippet: string;
      post_id: string | null;
      post_title: string | null;
      channel_name: string | null;
      channel_kind: string | null;
      published_at: string | null;
      published_date: string | null;
      published_date_precision: string | null;
      total: number | string;
    }>(
      await this.supabase.rpc("search_post_texts", {
        query: q,
        author_id: options.authorId ?? null,
        channel_kind: options.channelKind ?? null,
        date_from: options.from ?? null,
        date_to: options.to ?? null,
        sort: options.sort ?? "score",
        max_rows: page.limit,
        skip_rows: page.offset,
      }),
    );
    return {
      // 続きが無いところを読んだときは行が無いので、読んだところまでを全部とする
      total: rows.length > 0 ? Number(rows[0]!.total) : page.offset,
      items: rows.map((r) => ({
        assetId: r.asset_id,
        postId: r.post_id,
        postTitle: r.post_title,
        channelName: r.channel_name ?? "",
        channelKind: r.channel_kind,
        date: r.published_at ?? r.published_date,
        datePrecision: r.published_at ? null : r.published_date_precision,
        textType: r.text_type,
        snippetHtml: r.snippet,
      })),
    };
  }

  async searchNames(query: string): Promise<NameHits> {
    const q = query.trim();
    const empty = { items: [], total: 0 };
    if (!q) return { events: empty, people: empty, works: empty, songs: empty };
    type Entity = { id: string; name: string };
    const r = await this.api<{
      events: {
        items: {
          id: string;
          title: string;
          parent_title: string | null;
          starts_on: string | null;
          ends_on: string | null;
          date_precision: string | null;
        }[];
        total: number;
      };
      people: { items: Entity[]; total: number };
      works: { items: Entity[]; total: number };
      songs: { items: Entity[]; total: number };
    }>("GET", `/search/names?${new URLSearchParams({ q })}`);
    const refs = (g: { items: Entity[]; total: number }) => ({
      total: g.total,
      items: g.items.map((e) => ({ id: e.id, type: "entity" as const, label: e.name })),
    });
    return {
      events: {
        total: r.events.total,
        items: r.events.items.map((e) => ({
          id: e.id,
          title: e.title,
          parentTitle: e.parent_title,
          startsOn: e.starts_on,
          endsOn: e.ends_on,
          datePrecision: e.date_precision,
        })),
      },
      people: refs(r.people),
      works: refs(r.works),
      songs: refs(r.songs),
    };
  }

  async searchPostTitles(query: string): Promise<PostTitleHit[]> {
    const q = query.trim();
    if (!q) return [];
    const rows = rowsOf<{
      post_id: string;
      title: string;
      channel_name: string;
      published_at: string | null;
      published_date: string | null;
    }>(await this.supabase.rpc("search_post_titles", { query: q, max_rows: 50 }));
    return rows.map((r) => ({
      postId: r.post_id,
      title: r.title,
      channelName: r.channel_name,
      date: r.published_at ?? r.published_date,
    }));
  }

  async listAssets(
    filter: AssetFilter,
    page: { offset: number; limit: number },
  ): Promise<{ items: AssetCard[]; hasMore: boolean; total: number }> {
    const params = new URLSearchParams({
      type: filter.mediaType ?? "image",
      sort: filter.sort ?? "published_desc",
      offset: String(page.offset),
      limit: String(page.limit),
    });
    if (filter.channelId) params.set("channel", filter.channelId);
    if (filter.personId) params.set("person", filter.personId);
    if (filter.photographerId) params.set("photographer", filter.photographerId);
    if (filter.seriesId) params.set("series", filter.seriesId);
    if (filter.eventId) params.set("event", filter.eventId);
    if (filter.year !== undefined) params.set("year", String(filter.year));
    if (filter.year !== undefined && filter.month !== undefined) {
      params.set("month", String(filter.month));
    }
    const r = await this.api<{
      total: number;
      items: {
        id: string;
        media_type: string;
        title: string | null;
        source_url: string | null;
        duration_ms: number | null;
        saved_at: string;
        post_id: string;
        post_title: string | null;
        page_url: string | null;
        published_at: string | null;
        published_date: string | null;
        published_date_precision: string | null;
        channel_name: string;
        original: { provider: string; storage_key: string; byte_size: number | null } | null;
        has_poster: boolean;
      }[];
    }>("GET", `/assets?${params}`);
    return {
      total: r.total,
      hasMore: page.offset + r.items.length < r.total,
      items: r.items.map((a) => ({
        id: a.id,
        postId: a.post_id,
        postTitle: a.post_title,
        channelName: a.channel_name,
        publishedAt: a.published_at,
        publishedDate: a.published_date,
        publishedDatePrecision: a.published_date_precision,
        mediaType: a.media_type,
        title: a.title,
        imageUrl: a.source_url,
        openUrl: openUrlOf(a.original ?? undefined),
        pageUrl: a.page_url,
        byteSize: a.original?.byte_size ?? null,
        savedAt: a.saved_at,
        hasPoster: a.has_poster,
        durationMs: a.duration_ms,
      })),
    };
  }

  async assetOptions(mediaType: string): Promise<AssetOptions> {
    const r = await this.api<{
      photographers: { id: string; name: string }[];
      years: { year: number; months: number[] }[];
    }>("GET", `/assets/options?${new URLSearchParams({ type: mediaType })}`);
    return {
      photographers: r.photographers.map((p) => ({ id: p.id, type: "entity", label: p.name })),
      years: r.years,
    };
  }

  async listChannels(): Promise<{ id: string; name: string }[]> {
    return rowsOf<{ id: string; name: string }>(
      await this.supabase.from("channels").select("id, name").order("name"),
    );
  }

  async getPost(id: string): Promise<PostView> {
    const [post] = rowsOf<PostRow>(
      await this.supabase
        .from("posts")
        .select(
          "id, title, display_title, published_at, published_date, published_date_precision, url, archived_url, captured_at, availability, classification, channels(name, availability)",
        )
        .eq("id", id),
    );
    if (!post) throw new SourceError("投稿が見つかりません", 404);
    const assets = rowsOf<AssetRow>(
      await this.supabase
        .from("assets")
        .select(
          "id, post_id, position, media_type, title, description, classification, attributes, file_policy, asset_texts(text_type, content), asset_files(variant, provider, storage_key, byte_size)",
        )
        .eq("post_id", id)
        .order("position"),
    );
    const links = rowsOf<{ role: string; to_type: RefLabel["type"]; to_id: string }>(
      await this.supabase
        .from("links")
        .select("role, to_type, to_id")
        .eq("review_state", "accepted")
        .or(
          [
            `and(from_type.eq.post,from_id.eq.${id})`,
            ...assets.map((a) => `and(from_type.eq.asset,from_id.eq.${a.id})`),
          ].join(","),
        ),
    );
    const entityIds = [...new Set(links.filter((l) => l.to_type === "entity").map((l) => l.to_id))];
    const [labels, kinds] = await Promise.all([
      this.labels(links.map((l) => ({ id: l.to_id, type: l.to_type }))),
      entityIds.length > 0
        ? this.supabase
            .from("entities")
            .select("id, type, subtype")
            .in("id", entityIds)
            .then((r) => rowsOf<{ id: string; type: string; subtype: string | null }>(r))
        : Promise.resolve([]),
    ]);
    const kindOf = new Map(kinds.map((k) => [k.id, k]));
    const assetViews: AssetView[] = assets.map((a) => ({
      id: a.id,
      position: a.position,
      mediaType: a.media_type,
      title: a.title,
      description: a.description,
      classification: a.classification,
      attributes: a.attributes,
      texts: a.asset_texts.map((t) => ({ textType: t.text_type, content: t.content })),
      // 画像そのものの表示は、API がファイルを返せるようになってから
      previewUrl: null,
      openUrl: openUrlOf(a.asset_files.find((f) => f.variant === "original")),
      stored: a.asset_files.some((f) => f.variant === "original"),
      // データ品質の検査（stored_without_file）と同じ条件
      missingOriginal:
        a.file_policy === "stored" &&
        a.media_type !== "text" &&
        !a.asset_files.some((f) => f.variant === "original"),
      byteSize: a.asset_files.find((f) => f.variant === "original")?.byte_size ?? null,
      inlineHtml: null,
    }));
    return {
      id: post.id,
      title: post.display_title ?? post.title,
      channelName: post.channels?.name ?? "",
      publishedAt: post.published_at,
      publishedDate: post.published_date,
      publishedDatePrecision: post.published_date_precision,
      url: post.url,
      archivedUrl: post.archived_url,
      capturedAt: post.captured_at,
      availability: post.availability ?? post.channels?.availability ?? null,
      classification: post.classification,
      assets: assetViews,
      links: links.map((l, i) => ({
        role: l.role,
        target: labels[i]!,
        entityType: l.to_type === "entity" ? (kindOf.get(l.to_id)?.type ?? null) : null,
        entitySubtype: l.to_type === "entity" ? (kindOf.get(l.to_id)?.subtype ?? null) : null,
      })),
    };
  }

  /** 連載・企画（シリーズ）の一覧（決定記録 0064） */
  async listSeries(): Promise<RefLabel[]> {
    const rows = rowsOf<{ id: string; canonical_name: string }>(
      await this.supabase
        .from("entities")
        .select("id, canonical_name")
        .eq("type", "work")
        .eq("subtype", "series")
        .is("merged_into", null)
        .order("canonical_name"),
    );
    return rows.map((r) => ({ id: r.id, type: "entity" as const, label: r.canonical_name }));
  }

  async getAssetLinks(assetId: string, postId: string | null) {
    const rows = rowsOf<{
      role: string;
      from_type: string;
      to_type: RefLabel["type"];
      to_id: string;
    }>(
      await this.supabase
        .from("links")
        .select("role, from_type, to_type, to_id")
        .eq("review_state", "accepted")
        .or(
          [
            `and(from_type.eq.asset,from_id.eq.${assetId})`,
            ...(postId ? [`and(from_type.eq.post,from_id.eq.${postId})`] : []),
          ].join(","),
        ),
    );
    const labels = await this.labels(rows.map((l) => ({ id: l.to_id, type: l.to_type })));
    const all = rows.map((l, i) => ({ from: l.from_type, role: l.role, target: labels[i]! }));
    return {
      asset: all.filter((l) => l.from === "asset").map(({ role, target }) => ({ role, target })),
      post: all.filter((l) => l.from === "post").map(({ role, target }) => ({ role, target })),
    };
  }

  async createInvite(note?: string) {
    const [row] = rpcRows<{ id: string; token: string; expires_at: string }>(
      await this.supabase.rpc("create_invite", { note: note ?? null }),
    );
    if (!row) throw new SourceError("招待を作れませんでした");
    return { id: row.id, token: row.token, expiresAt: row.expires_at };
  }

  async listInvites(): Promise<InviteView[]> {
    const rows = rpcRows<{
      id: string;
      note: string | null;
      created_at: string;
      expires_at: string;
      used_at: string | null;
      used_by: string | null;
      used_by_name: string | null;
      state: InviteState;
    }>(await this.supabase.rpc("list_invites"));
    return rows.map((r) => ({
      id: r.id,
      note: r.note,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      usedAt: r.used_at,
      usedBy: r.used_by,
      usedByName: r.used_by_name,
      state: r.state,
    }));
  }

  async revokeInvite(id: string): Promise<void> {
    rpcRows(await this.supabase.rpc("revoke_invite", { invite_id: id }));
  }

  async acceptInvite(token: string): Promise<Role> {
    const res = await this.supabase.rpc("accept_invite", { token });
    rpcRows(res);
    return res.data as Role;
  }

  async listMembers(): Promise<MemberView[]> {
    const rows = rpcRows<{
      discord_user_id: string;
      role: Role;
      display_name: string | null;
      created_at: string;
    }>(await this.supabase.rpc("list_members"));
    return rows.map((r) => ({
      discordUserId: r.discord_user_id,
      role: r.role,
      displayName: r.display_name,
      createdAt: r.created_at,
    }));
  }

  async setMemberRole(discordUserId: string, role: "worker" | "viewer"): Promise<void> {
    rpcRows(
      await this.supabase.rpc("set_member_role", {
        member_discord_user_id: discordUserId,
        new_role: role,
      }),
    );
  }

  async removeMember(discordUserId: string): Promise<void> {
    rpcRows(await this.supabase.rpc("remove_member", { member_discord_user_id: discordUserId }));
  }

  async listTriage(
    options: {
      mention?: TriageMentionFilter;
      sort?: TriageSort;
      source?: TriageSource;
      query?: string;
    } = {},
  ) {
    // 1 件ずつ本文と画像を見て判断するため、一度に読むのは 50 件まで（多いと開くのが遅くなる）
    const params = new URLSearchParams({ state: "triage", limit: String(TRIAGE_PAGE) });
    if (options.source && options.source !== "all") params.set("source", options.source);
    if (options.mention && options.mention !== "all") params.set("mention", options.mention);
    if (options.sort && options.sort !== "oldest") params.set("sort", options.sort);
    if (options.query?.trim()) params.set("q", options.query.trim());
    const { items, total, counts, subject_ids, query_matches } = await this.api<{
      items: (IntakeRow & { query_hits?: number })[];
      total: number;
      counts: TriageCounts;
      subject_ids: string[];
      query_matches?: number | null;
    }>("GET", `/intake?${params.toString()}`);
    const subjects = new Set(subject_ids);
    return {
      total,
      counts,
      queryMatches: query_matches ?? null,
      items: items.map((i): TriageItem =>
        triageItemOf(
          {
            id: i.id,
            channelName: i.channel_name,
            capturedAt: i.captured_at,
            draft: i.draft,
            channelKind: i.channel_kind ?? null,
            queryHits: i.query_hits ?? 0,
          },
          subjects,
        ),
      ),
    };
  }

  async keepAndApprove(id: string, draft: DraftInput): Promise<ApproveOutcome> {
    return approveOutcome(
      await this.api<ApproveResponse>("POST", `/intake/${encodeURIComponent(id)}/keep`, {
        draft,
        approve: true,
      }),
    );
  }

  async getPostEdit(postId: string): Promise<PostEdit> {
    const res = await this.api<{
      draft: DraftInput;
      based_on: string;
      channel: {
        name: string;
        kind: string | null;
        availability: string | null;
        ownerEntityId: string | null;
      };
    }>("GET", `/posts/${encodeURIComponent(postId)}/edit`);
    return {
      draft: res.draft,
      basedOn: res.based_on,
      channelName: res.channel.name,
      channelKind: res.channel.kind,
      channelAvailability: res.channel.availability,
      channelOwnerId: res.channel.ownerEntityId,
    };
  }

  async savePostEdit(postId: string, draft: DraftInput, basedOn: string): Promise<void> {
    await this.api("POST", `/posts/${encodeURIComponent(postId)}/edit`, {
      draft,
      based_on: basedOn,
    });
  }

  async retryPostFiles(postId: string): Promise<{ stored: number; missing: number }> {
    const res = await this.api<{ stored: number; missing: number }>(
      "POST",
      `/posts/${encodeURIComponent(postId)}/files/retry`,
      {},
    );
    return { stored: res.stored, missing: res.missing };
  }

  async keepTriage(id: string, draft: DraftInput): Promise<void> {
    await this.api("POST", `/intake/${encodeURIComponent(id)}/keep`, { draft });
  }

  async listDiscarded(): Promise<DiscardedItem[]> {
    const { items } = await this.api<{
      items: {
        id: string;
        channel_name: string;
        title: string | null;
        url: string | null;
        reviewed_at: string | null;
        reviewed_by_name: string | null;
      }[];
    }>("GET", "/intake/discarded");
    return items.map((i) => ({
      id: i.id,
      channelName: i.channel_name,
      title: i.title,
      url: i.url,
      discardedAt: i.reviewed_at,
      discardedByName: i.reviewed_by_name,
    }));
  }

  async restoreDiscarded(id: string): Promise<void> {
    await this.api("POST", `/intake/${encodeURIComponent(id)}/restore`, {});
  }

  discardTriage(ids: string[]) {
    return this.api<{ done: string[]; failed: { id: string; error: string }[] }>(
      "POST",
      "/intake/no-mention",
      { ids },
    );
  }

  async listEvents(
    filter: {
      query?: string;
      kind?: string;
      from?: string;
      to?: string;
      schedule?: "hide" | "include";
      regular?: "hide" | "include";
    } = {},
  ) {
    const params = new URLSearchParams({ limit: "200" });
    if (filter.schedule === "hide") params.set("schedule", "hide");
    if (filter.regular === "hide") params.set("regular", "hide");
    if (filter.query?.trim()) params.set("q", filter.query.trim());
    if (filter.kind) params.set("kind", filter.kind);
    if (filter.from) params.set("from", filter.from);
    if (filter.to) params.set("to", filter.to);
    const { items, total } = await this.api<{ items: EventRow[]; total: number }>(
      "GET",
      `/events?${params.toString()}`,
    );
    return {
      total,
      items: items.map((r): EventSummary => ({
        id: r.id,
        kind: r.kind,
        eventType: r.event_type,
        title: r.title ?? "（題名なし）",
        parentId: r.parent_id,
        parentTitle: r.parent_title ?? null,
        part: r.part ?? null,
        scheduleCount: r.schedule_count ?? 0,
        startsOn: r.starts_on,
        endsOn: r.ends_on,
        datePrecision: r.date_precision,
        workName: r.work_name,
        episodeNumber: r.episode_number ?? null,
        regular: r.regular === true,
        hasSources: r.has_sources,
        subjectStatus: r.subject_status,
        classification: r.classification,
      })),
    };
  }

  async getEvent(id: string): Promise<EventDetail> {
    const {
      event: e,
      participants,
      children,
      usage,
      can_delete,
      materials,
      schedule_materials,
      items,
    } = await this.api<EventDetailResponse>("GET", `/events/${encodeURIComponent(id)}`);
    const attributes = e.attributes ?? {};
    const sources = Array.isArray(attributes["sources"])
      ? (attributes["sources"] as { url?: unknown }[])
          .filter((x): x is { url: string } => typeof x.url === "string")
          .map((x) => ({ url: x.url }))
      : [];
    const aliases = Array.isArray(attributes["aliases"])
      ? (attributes["aliases"] as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    return {
      id: e.id,
      kind: e.kind,
      eventType: typeof attributes["event_type"] === "string" ? attributes["event_type"] : null,
      title: e.title ?? "",
      parentId: e.parent_id,
      parentTitle: e.parent_title,
      parentKind: e.parent_kind ?? null,
      part: typeof attributes["part"] === "string" ? attributes["part"] : null,
      workId: e.work_id,
      workName: e.work_name,
      venueId: e.venue_id,
      venueName: e.venue_name,
      episodeNumber: e.episode_number,
      startsOn: e.starts_on,
      endsOn: e.ends_on,
      datePrecision: e.date_precision,
      startsAt: e.starts_at,
      endsAt: e.ends_at,
      sources,
      aliases,
      classification: e.classification,
      participants: participants.map((p) => ({
        entityId: p.entity_id,
        entityName: p.entity_name,
        role: p.role,
        status: p.status,
        characterName: p.character_name,
      })),
      children: children.map((c) => ({
        id: c.id,
        kind: c.kind,
        title: c.title ?? "（題名なし）",
        startsOn: c.starts_on,
        endsOn: c.ends_on ?? null,
        startsAt: c.starts_at ?? null,
        datePrecision: c.date_precision,
        venueName: c.venue_name ?? null,
        part: c.part ?? null,
        subjectStatus: c.subject_status ?? null,
      })),
      createdAt: e.created_at,
      updatedAt: e.updated_at,
      createdByName: e.created_by_name,
      updatedByName: e.updated_by_name,
      canDelete: can_delete,
      usage,
      items: (items ?? []).map((i) => ({
        id: i.id,
        itemType: i.item_type,
        workId: i.work_id,
        workName: i.work_name,
        title: i.title,
        note: i.note,
        linked: i.linked,
      })),
      materials: materials.map(materialFromApi),
      scheduleMaterials: (schedule_materials ?? []).map((m) => ({
        ...materialFromApi(m),
        eventId: m.event_id ?? "",
      })),
    };
  }

  async saveEvent(id: string | null, input: EventInput): Promise<string> {
    const body = {
      kind: input.kind,
      event_type: input.eventType,
      title: input.title,
      parent_id: input.parentId,
      work_id: input.workId,
      venue_id: input.venueId,
      episode_number: input.episodeNumber,
      part: input.part ?? null,
      ...(input.aliases ? { aliases: input.aliases } : {}),
      starts_on: input.startsOn,
      ends_on: input.endsOn,
      date_precision: input.datePrecision,
      starts_at: input.startsAt,
      ends_at: input.endsAt,
      sources: input.sources,
      classification: input.classification,
      participants: input.participants.map((p) => ({
        entity_id: p.entityId,
        role: p.role,
        status: p.status,
        character_name: p.characterName,
      })),
      ...(input.items
        ? {
            items: input.items.map((i) => ({
              id: i.id,
              item_type: i.itemType,
              work_id: i.workId,
              title: i.title,
              note: i.note,
            })),
          }
        : {}),
    };
    const path = id ? `/events/${encodeURIComponent(id)}` : "/events";
    const result = await this.api<{ id: string }>("POST", path, body);
    return result.id;
  }

  /** 覚えた縮めた画像を捨てる（ログアウト・利用者が替わったとき） */
  forgetThumbnails(): void {
    this.thumbnailBlobs.clear();
    this.thumbnailUrls.clear();
  }

  async removeAsset(assetId: string): Promise<void> {
    this.thumbnailBlobs.delete(assetId);
    this.thumbnailUrls.delete(assetId);
    await this.api("POST", `/assets/${encodeURIComponent(assetId)}/remove`, {});
  }

  async deleteEvent(id: string): Promise<void> {
    await this.api("POST", `/events/${encodeURIComponent(id)}/delete`, {});
  }

  async linkEventMaterial(eventId: string, postId: string): Promise<void> {
    await this.api("POST", `/events/${encodeURIComponent(eventId)}/materials`, {
      post_id: postId,
    });
  }

  async setEventMaterialRole(
    eventId: string,
    postId: string,
    role: "about" | "part_of",
  ): Promise<void> {
    await this.api("POST", `/events/${encodeURIComponent(eventId)}/materials/role`, {
      post_id: postId,
      role,
    });
  }

  async unlinkEventMaterial(eventId: string, postId: string): Promise<void> {
    await this.api("POST", `/events/${encodeURIComponent(eventId)}/materials/remove`, {
      post_id: postId,
    });
  }

  async previewSource(url: string): Promise<SourcePreview | null> {
    const r = await this.api<
      | { found: false }
      | {
          found: true;
          state: SourcePreview["state"];
          post_id: string | null;
          intake_id: string | null;
          title: string | null;
          channel_name: string;
          published_at: string | null;
          published_date: string | null;
        }
    >("GET", `/events/source-preview?url=${encodeURIComponent(url)}`);
    if (!r.found) return null;
    return {
      state: r.state,
      postId: r.post_id,
      intakeId: r.intake_id,
      title: r.title,
      channelName: r.channel_name,
      publishedAt: r.published_at,
      publishedDate: r.published_date,
    };
  }

  async findEntities(query: string, types: readonly string[]): Promise<EntityOption[]> {
    // 読みでも探す（or の条件の書き方を壊す文字は除く）
    const q = query.replace(/[,()"\\]/g, " ").trim();
    if (!q) return [];
    const pattern = `%${q.replace(/[%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = rowsOf<{
      id: string;
      type: string;
      subtype: string | null;
      canonical_name: string;
    }>(
      await this.supabase
        .from("entities")
        .select("id, type, subtype, canonical_name")
        .in("type", [...types])
        .is("merged_into", null)
        .or(`canonical_name.ilike.${pattern},reading.ilike.${pattern}`)
        .order("canonical_name")
        .limit(20),
    );
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      subtype: r.subtype,
      label: r.canonical_name,
    }));
  }

  async createEntity(entity: NewEntity) {
    const result = await this.api<{ id: string; name: string; created: boolean }>(
      "POST",
      "/entities",
      {
        type: entity.type,
        subtype: entity.subtype,
        canonical_name: entity.name,
        classification: entity.classification,
      },
    );
    return {
      id: result.id,
      type: entity.type,
      subtype: entity.subtype,
      label: result.name,
      created: result.created,
    };
  }

  async listArchiveSubjects(): Promise<RefLabel[]> {
    const rows = rowsOf<{ id: string; canonical_name: string }>(
      await this.supabase
        .from("entities")
        .select("id, canonical_name")
        .eq("type", "person")
        .is("merged_into", null)
        .contains("attributes", { archive_subject: true })
        .order("canonical_name"),
    );
    return rows.map((r) => ({ id: r.id, type: "entity" as const, label: r.canonical_name }));
  }

  async listArchiveSubjectGroups(): Promise<RefLabel[]> {
    const rows = rowsOf<{ id: string; canonical_name: string }>(
      await this.supabase
        .from("entities")
        .select("id, canonical_name")
        .eq("type", "group")
        .is("merged_into", null)
        .contains("attributes", { archive_subject: true })
        .order("canonical_name"),
    );
    return rows.map((r) => ({ id: r.id, type: "entity" as const, label: r.canonical_name }));
  }
}

interface EventRow {
  id: string;
  kind: string;
  event_type: string | null;
  title: string | null;
  parent_id: string | null;
  parent_title?: string | null;
  part?: string | null;
  schedule_count?: number;
  starts_on: string | null;
  ends_on: string | null;
  date_precision: string | null;
  work_name: string | null;
  episode_number: number | null;
  regular?: boolean;
  has_sources: boolean;
  subject_status: ParticipantStatus | null;
  classification: Classification;
}

interface EventDetailResponse {
  event: {
    id: string;
    kind: string;
    title: string | null;
    parent_id: string | null;
    parent_title: string | null;
    parent_kind?: string | null;
    work_id: string | null;
    work_name: string | null;
    venue_id: string | null;
    venue_name: string | null;
    episode_number: number | null;
    starts_on: string | null;
    ends_on: string | null;
    date_precision: string | null;
    starts_at: string | null;
    ends_at: string | null;
    attributes: Record<string, unknown> | null;
    classification: Classification;
    created_at: string;
    updated_at: string;
    created_by_name: string | null;
    updated_by_name: string | null;
  };
  participants: {
    entity_id: string;
    entity_name: string;
    role: string;
    status: ParticipantStatus;
    character_name: string | null;
  }[];
  items?: {
    id: string;
    item_type: string;
    work_id: string | null;
    work_name: string | null;
    title: string | null;
    note: string | null;
    linked: boolean;
  }[];
  children: {
    id: string;
    kind: string;
    title: string | null;
    starts_on: string | null;
    ends_on?: string | null;
    starts_at?: string | null;
    date_precision: string | null;
    venue_name?: string | null;
    part?: string | null;
    subject_status?: ParticipantStatus | null;
  }[];
  usage: { links: number; drafts: number; children: number; items?: number };
  can_delete: boolean;
  materials: ApiEventMaterial[];
  schedule_materials?: ApiEventMaterial[];
}

/** API が返す出来事の素材（日程の素材は event_id にその日程） */
interface ApiEventMaterial {
  event_id?: string;
  post_id: string;
  title: string | null;
  url: string | null;
  published_at: string | null;
  published_date: string | null;
  channel_name: string;
  channel_kind: string;
  role: string;
  images?: { asset_id: string; file_asset_id: string | null }[];
  media?: {
    asset_id: string;
    media_type: "video" | "audio";
    duration_ms: number | null;
    byte_size: number | string | null;
    has_poster: boolean;
    provider: string;
    storage_key: string;
  }[];
}

/** API が返す出来事の素材を、画面の形にする */
function materialFromApi(m: ApiEventMaterial): EventMaterial {
  return {
    postId: m.post_id,
    title: m.title,
    url: m.url,
    publishedAt: m.published_at,
    publishedDate: m.published_date,
    channelName: m.channel_name,
    channelKind: m.channel_kind,
    role: m.role,
    images: (m.images ?? []).map((i) => ({
      assetId: i.asset_id,
      fileAssetId: i.file_asset_id,
    })),
    media: (m.media ?? []).map((v) => ({
      assetId: v.asset_id,
      mediaType: v.media_type,
      durationMs: v.duration_ms,
      byteSize: v.byte_size === null ? null : Number(v.byte_size),
      hasPoster: v.has_poster,
      openUrl: openUrlOf(v),
    })),
  };
}

/** API が返す顔（顔認識の候補） */
interface ApiFace {
  id: string;
  model: string;
  bbox: [number, number, number, number];
  width: number | null;
  height: number | null;
  candidates: { entity_id: string | null; label: string; score: number }[];
  assets: { id: string; post_id: string | null; post_title: string | null }[];
  tagged: string[];
  /** 確かめていない顔だけ。API が古い間は無い */
  reasons?: FaceReviewReason[];
}

function faceFromApi(f: ApiFace): FaceReviewItem {
  return {
    id: f.id,
    model: f.model,
    bbox: f.bbox,
    width: f.width,
    height: f.height,
    candidates: f.candidates.map((c) => ({
      entityId: c.entity_id,
      label: c.label,
      score: c.score,
    })),
    assets: f.assets.map((a) => ({ assetId: a.id, postId: a.post_id, postTitle: a.post_title })),
    tagged: f.tagged,
    reasons: f.reasons ?? [],
  };
}

/** 紐付けの API が返す出来事 */
interface ApiLinkingEvent {
  id: string;
  title: string | null;
  kind: string;
  starts_on: string | null;
  ends_on: string | null;
  date_precision: string | null;
  parent_id: string | null;
  parent_title: string | null;
  part: string | null;
}

function linkingEventOf(e: ApiLinkingEvent): LinkingEvent {
  return {
    id: e.id,
    title: e.title,
    kind: e.kind,
    startsOn: e.starts_on,
    endsOn: e.ends_on,
    datePrecision: e.date_precision,
    parentId: e.parent_id,
    parentTitle: e.parent_title,
    part: e.part,
  };
}
