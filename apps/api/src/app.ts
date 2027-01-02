// 承認・取り込みの API
//
// | メソッド | パス                      | 内容                               |
// |----------|---------------------------|------------------------------------|
// | GET      | /health                   | 動いているか（認証なし）           |
// | GET      | /ready                    | データベースまで使えるか（認証なし） |
// | GET      | /intake                   | 下書きの一覧（既定は承認待ち）     |
// | GET      | /intake/:id               | 下書き 1 件                        |
// | POST     | /intake                   | 下書きを作る                       |
// | POST     | /intake/known             | 取り込み済み・確認済みの投稿を返す |
// | POST     | /intake/redetect          | 振り分け待ち・承認待ちの人物の候補（言及・発信者）を付け直す |
// | POST     | /intake/:id/approve       | 承認して事実の層に反映する         |
// | POST     | /intake/:id/reject        | 却下する（直近 10 件まで置いておく） |
// | POST     | /intake/:id/reopen        | 却下を取り消して承認待ちへ         |
// | POST     | /intake/:id/undo-approve  | 承認を取り消して承認待ちへ（運営者。決定記録 0075） |
// | POST     | /intake/:id/restore-images | 承認で素材にしなかった画像を下書きに戻す（決定記録 0089） |
// | POST     | /intake/:id/hold          | 保留する                           |
// | POST     | /intake/:id/keep          | 振り分け: 残す（承認待ちへ）       |
// | POST     | /intake/:id/no-mention    | 振り分け: 言及なし（記録して置き場へ） |
// | POST     | /intake/no-mention        | 振り分け: まとめて言及なし         |
// | GET      | /intake/discarded         | 言及なしの置き場（直近 10 件）     |
// | GET      | /intake/counts            | 承認待ち・振り分け待ちの件数（メニュー） |
// | POST     | /intake/:id/restore       | 言及なしを取り消して振り分け待ちへ |
// | POST     | /resolve                  | URL から情報源と外部 ID を判定する |
// | POST     | /resolve/sender           | 発信者・出どころの表記から情報源を探す（決定記録 0067・0073） |
// | GET      | /assets・/assets/options  | 素材の一覧と、絞り込みの選択肢（asset-list.ts。Issue #221） |
// | POST     | /assets/:id/remove        | 要らない素材を外す（assets.ts）     |
// | GET      | /assets/:id/thumbnail     | 素材の縮めた画像（一覧用。保存した原本から作る） |
// | GET      | /assets/:id/thumbnail-url | 縮めた画像の期限つきの URL（置き場が R2 のとき。決定記録 0086） |
// | GET      | /assets/:id/media         | 動画・音声の素材の原本（出来事の画面で再生する） |
// | GET/POST | /posts/:id/edit           | 取り込んだ投稿を直す（運営者。post-edit.ts。決定記録 0076） |
// | POST     | /files/staging            | ファイルを承認待ちの場所に保存する |
// | GET      | /intake/:id/files/:sha256 | 下書きに付いた仮置きのファイルの中身（作業者・運営者）。?size=thumb で縮めた画像 |
// | GET/POST | /events・/entities        | 出来事と作品・相手を作る・直す（events.ts） |
// | GET/POST | /songs                    | 楽曲リスト（songs.ts） |
// | GET      | /dashboard                | ダッシュボード（dashboard.ts） |
// | GET      | /search/names             | 名前で探す（出来事・作品・人物・楽曲。search-names.ts。Issue #220） |
// | GET      | /works・/works/:id         | 作品の一覧と作品の画面（works.ts） |
// | POST     | /works/:id/regular         | 作品のレギュラーの印（works.ts。決定記録 0071） |
// | POST     | /works/:id/episodes        | 作品の回・号をまとめて作る（works.ts。決定記録 0072） |
// | GET/POST | /events/:id/article       | 出来事の記事（articles.ts） |
// | GET      | /people・/people/:id        | 人物の一覧と人物の画面（発言・言及・出演。people.ts。決定記録 0079） |
// | GET/POST | /participation             | 本人の出演の確認と、押すだけで状態を付ける（participation.ts。決定記録 0080） |
// | GET/POST | /work-grouping・/works/:id/attach | 作品にまとめる（work-grouping.ts。決定記録 0080） |
// | GET/POST | /events/:id/setlists・/event-items | セットリストと曲ごとの参加（setlists.ts） |
// | GET      | /work-log・/work-log/:id    | 作業履歴（work-log.ts。決定記録 0101） |
// | GET/POST | /faces/…                  | 顔認識の候補（faces.ts。決定記録 0085・0087） |
// | GET/POST | /video-scans・/videos・/video-clips | 動画の出番と切り抜き（videos.ts。決定記録 0096・0097） |
// | GET      | /assets/:id/media-url     | 動画・音声を再生する期限つきの住所（media-stream.ts。決定記録 0097） |
// | GET      | /media/:token             | その住所の中身。必要な所だけ読める（認証なし。署名で確かめる） |
// | POST     | /images/lookup            | 画像を渡して、似た保存済みの画像を探す（image-lookup.ts。閲覧者も使える。Issue #226） |

import type { Database } from "@aletheia/db/client";
import {
  applyCollectionRules,
  approveIntake,
  askAccountConfig,
  discardTriage,
  type DraftInput,
  draftSchema,
  holdIntake,
  IntakeError,
  isCheckedNoMention,
  keepAndApprove,
  keepTriage,
  rejectIntake,
  reopenRejected,
  restoreDiscarded,
  canUndoApproval,
  normalizeAccount,
  postedAccounts,
  undoApproval,
  type Subject,
  usesChosenImagesOnly,
  withoutAliasMatches,
  withoutReviewerMarks,
} from "@aletheia/intake";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { sql } from "kysely";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { FileStore } from "@aletheia/storage";
import type { ThumbnailCache } from "./thumbnail-cache.ts";
import {
  type Actor,
  assertAdmin,
  assertWorker,
  type AuthEnv,
  type AuthOptions,
  requireMember,
  writesNeedWorker,
} from "./auth.ts";
import { registerArticleRoutes } from "./articles.ts";
import { registerAssetListRoutes } from "./asset-list.ts";
import { registerAssetRoutes, removeSeparateThumbnails } from "./assets.ts";
import { registerSearchNameRoutes } from "./search-names.ts";
import { serial } from "./serial.ts";
import { matchSender, matchUrl } from "./urls.ts";
import { registerEventRoutes, userIdOf } from "./events.ts";
import { registerSetlistRoutes } from "./setlists.ts";
import { registerSongRoutes } from "./songs.ts";
import { registerDashboardRoutes } from "./dashboard.ts";
import { registerWorkRoutes } from "./works.ts";
import { registerPostEditRoutes } from "./post-edit.ts";
import { registerPeopleRoutes } from "./people.ts";
import { registerParticipationRoutes } from "./participation.ts";
import { registerWorkGroupingRoutes } from "./work-grouping.ts";
import { shrink, THUMBNAIL_CONTENT_TYPE } from "./thumbnails.ts";
import { draftDisplayTitles } from "./draft-title.ts";
import { listTriage, SOURCE_KINDS, triageListQuery } from "./triage-list.ts";
import {
  assertStagedFiles,
  finalizeApprovedFiles,
  removeStagedFiles,
  readStagedFile,
  stageFileStream,
  droppedImageFiles,
  restageUndoneFiles,
  restoreDroppedImages,
  retryPostFiles,
  stagedFilesOf,
  stageFile,
} from "./files.ts";
import { addImageHashes } from "./image-hash.ts";
import { nudgeImageHashJob } from "./image-hash-job.ts";
import { linkBroadcastEpisode } from "./broadcast-episodes.ts";
import { countPendingFaces, registerFaceRoutes } from "./faces.ts";
import { registerMediaStream, registerMediaUrl } from "./media-stream.ts";
import { countOpenVideos, registerVideoRoutes } from "./videos.ts";
import { countUnlinkedImages, registerLinkingRoutes } from "./linking.ts";
import { registerSimilarRoutes } from "./similar.ts";
import { AGENT_HEADER, recordWork, registerWorkLogRoutes } from "./work-log.ts";
import { registerImageLookupRoutes } from "./image-lookup.ts";

const uuid = z.uuid();

const createIntakeBody = z.object({
  channel_key: z.string().min(1),
  external_id: z.string().min(1),
  route: z.string().regex(/^(fetch|discord|migration|archive:[a-z0-9_-]+)$/),
  route_ref: z.string().optional(),
  captured_at: z.iso.datetime({ offset: true }),
  /** 下書き。形の検査は承認のときに行う（人が補ってから承認する下書きもあるため） */
  draft: z.record(z.string(), z.unknown()),
  staged_files: z.array(z.unknown()).default([]),
  /**
   * 全件を取り込む経路は triage（振り分け待ち）から始める（設計書 決定記録 0021）。
   * triage で送られた下書きには、発信者と言及の候補を規則で足す。発信者が蓄積対象の人物なら承認待ちから始める
   */
  state: z.enum(["triage", "pending"]).default("pending"),
  /**
   * 同じ経路の下書きが承認待ち・保留なら、新しい内容で置き換える（設計書 決定記録 0054）。
   * Discord の入口から貼り直したときに付ける。自動の取得は付けない（毎週の全件で同じ投稿を送り直すため）
   */
  replace_pending: z.boolean().optional(),
  /**
   * 人が入れたいと判断して送った（Discord の入口に貼った）。振り分けで「言及なし」と確認済みの記事も取り込み、
   * その記録を消す（設計書 決定記録 0055）。自動の取得は付けない
   */
  override_no_mention: z.boolean().optional(),
  /**
   * 承認待ちから始める下書きにも、取り込みの規則（発信者・言及の候補）を足す（決定記録 0067）。
   * 振り分け（triage）で送った下書きには、これにかかわらず足す
   */
  apply_rules: z.boolean().optional(),
});

const knownBody = z.object({
  channel_key: z.string().min(1),
  external_ids: z.array(z.string().min(1)).min(1).max(500),
});

const decisionBody = z.object({
  note: z.string().optional(),
  /** 鍵で呼ぶ仕組みが承認するときに、操作した運営者の利用者 ID を伝える（今の Bot・収集の処理は承認しない） */
  reviewer_id: uuid.optional(),
});

const approveBody = decisionBody.extend({
  draft: z.unknown().optional(),
  /**
   * 承認の画面で開いたときの下書きの、取り込んだ日時（captured_at）。今の下書きと違えば断る
   * （開いている間に、貼り直しで新しい内容に置き換わったとき。置き換えると取り込んだ日時が変わる。決定記録 0054）
   */
  based_on: z.iso.datetime({ offset: true }).optional(),
});

/** 残す。approve を付けると、そのまま承認する（ニュースを出来事に紐付けるとき） */
const keepBody = approveBody.extend({ approve: z.boolean().optional() });

const bulkNoMentionBody = decisionBody.extend({ ids: z.array(uuid).min(1).max(200) });

const resolveBody = z.object({ url: z.url() });

/** 発信者の表記から情報源を探す（決定記録 0067） */
const resolveSenderBody = z.object({
  /** 情報源の種類（channels.kind。メッセージアプリなら message） */
  kind: z.string().regex(/^[a-z][a-z0-9_]*$/),
  name: z.string().trim().min(1).max(100),
});

/** これより大きいファイルは、受け取りながら保存先へ送る（メモリに丸ごと載せない。設計書 決定記録 0091） */
const STREAM_STAGING_BYTES = 64 * 1024 * 1024;

/**
 * 取り込みの返事の前に、画像の見た目のハッシュを計算してよい時間（ミリ秒）。過ぎた分は裏の計算に任せる
 * （画像の多い Web 記事で、送る側の時間の上限を超えないように）
 */
const INLINE_HASH_MS = 15_000;

const stagingQuery = z.object({
  route: z.string().regex(/^(fetch|discord|migration|archive:[a-z0-9_-]+)$/),
  ref: z.string().min(1),
  index: z.coerce.number().int().min(1),
  name: z.string().min(1),
});

/** 情報源の種類（channels.kind。設計書 語彙 10 章） */
const CHANNEL_KINDS = [
  "blog",
  "message",
  "sns",
  "video",
  "broadcast",
  "radio",
  "print",
  "web",
  "game",
  "fanclub",
  "other",
] as const;

const listQuery = z.object({
  state: z.enum(["triage", "pending", "approved", "rejected", "on_hold"]).default("pending"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** 情報源の種類で絞り込む（承認の画面。決定記録 0068） */
  kind: z.enum(CHANNEL_KINDS).optional(),
});

/**
 * 振り分け待ち以外の並べ方（振り分け待ちは、言及の強さなどの別の並べ方。triage-list.ts）
 */
const intakeSortQuery = z.object({
  /**
   * 並べ方。default は、承認待ち・保留は取り込んだ古い順、承認済み・却下は判断の新しい順。
   * captured_* は取り込んだ日時、published_* は投稿の日時（無ければ日付。分からないものは最後）
   */
  sort: z
    .enum(["default", "captured_desc", "captured_asc", "published_desc", "published_asc"])
    .default("default"),
});

/** キーの順に左右されない JSON（データベースの jsonb はキーを並べ替えて返すため） */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** 判断した人の表示名（閲覧サイトの利用者。Discord の ID で利用者の記録とつなぐ） */
const reviewerName = sql<string | null>`(
  select p.display_name from app.user_profiles p
  join auth.identities a on a.provider = 'discord' and a.provider_id = p.discord_user_id
  where a.user_id = i.reviewed_by
  limit 1
)`.as("reviewed_by_name");

/** 誰の判断として記録するか。ログインした利用者ならその人、鍵で呼ぶ仕組みなら伝えられた人 */
function reviewerOf(actor: Actor, body: { reviewer_id?: string | undefined }): string | undefined {
  return actor.kind === "user" ? actor.userId : body.reviewer_id;
}

async function parseBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.output<T>> {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    json = {};
  }
  const result = schema.safeParse(json);
  if (!result.success) {
    throw new HTTPException(400, {
      message: "リクエストの形が正しくありません",
      cause: result.error.issues,
    });
  }
  return result.data;
}

function idParam(value: string): string {
  if (!uuid.safeParse(value).success) throw new HTTPException(404, { message: "見つかりません" });
  return value;
}

export interface AppOptions {
  /** ブラウザから呼んでよい閲覧サイトの URL（オリジン）。無ければブラウザからは呼べない */
  viewerOrigins?: string[];
  /** 一覧用の縮めた画像の保存先。無ければ、原本と同じ保存先に置く */
  thumbnailFiles?: FileStore;
  /** 縮めた画像の、サーバーのディスクの置き場（決定記録 0062） */
  thumbnailCache?: ThumbnailCache;
  /** この機械のファイルの控えの場所。動画の再生に使う（決定記録 0023・0097） */
  mirrorDir?: string;
}

export { matchSender, matchUrl } from "./urls.ts";

export function createApp(
  db: Database,
  auth: AuthOptions,
  files?: FileStore,
  options: AppOptions = {},
) {
  const app = new Hono<AuthEnv>();
  // 承認は 1 件ずつ、データベースへの反映とファイルの移動を終えてから次へ進む（同時に押されても順に通す）
  const inOrder = serial();

  // JSON の返事を圧縮する（画像はもう縮めてあるので対象にしない。決定記録 0062）
  app.use("*", compress({ contentTypeFilter: /^application\/json/ }));

  const origins = options.viewerOrigins ?? [];
  if (origins.length > 0) {
    app.use(
      "*",
      cors({
        origin: (origin) => (origins.includes(origin) ? origin : null),
        allowMethods: ["GET", "POST"],
        allowHeaders: ["authorization", "content-type", AGENT_HEADER],
        // 事前の確認（preflight）の結果を、ブラウザが覚えられる上限（Chrome は 2 時間）まで覚えさせる
        maxAge: 7200,
      }),
    );
  }

  app.get("/health", (c) => c.json({ ok: true }));

  /**
   * データベースに 1 回問い合わせて、使えるかを返す（更新の後の確認に使う）。接続の設定の誤り・表が無い
   * （マイグレーションの流し忘れ）は 503。中身は返さない
   */
  app.get("/ready", async (c) => {
    try {
      await sql`select 1 from public.channels limit 1`.execute(db);
      return c.json({ ok: true });
    } catch (e) {
      console.error("データベースを使えません:", e instanceof Error ? e.message : e);
      return c.json({ ok: false, error: "データベースを使えません" }, 503);
    }
  });

  // 再生用の住所の中身。<video> はログインのトークンを送れないので、住所の署名と期限で確かめる（決定記録 0097）
  const media = { secret: auth.serviceToken, mirrorDir: options.mirrorDir };
  registerMediaStream(app, db, files, media);

  // ここより後のすべての道は、参加者だけが使える（新しい道を足しても、守りを付け忘れない。
  // 上の /health・/ready は誰でも、/media は署名のある住所を持つ人だけが呼べる）。閲覧者は見るだけで、変更（POST）は作業者・運営者だけ
  // （決定記録 0032）
  app.use("*", requireMember(db, auth), writesNeedWorker, recordWork(db));
  registerWorkLogRoutes(app, db);
  registerSimilarRoutes(app, db);
  registerImageLookupRoutes(app, db);
  registerFaceRoutes(app, db);
  registerVideoRoutes(app, db, options.thumbnailFiles ?? files, [files]);
  registerMediaUrl(app, db, files, media);
  registerLinkingRoutes(app, db);
  registerEventRoutes(app, db);
  registerArticleRoutes(app, db);
  registerSetlistRoutes(app, db);
  registerDashboardRoutes(app, db);
  registerWorkRoutes(app, db);
  registerPostEditRoutes(app, db);
  registerPeopleRoutes(app, db);
  registerSearchNameRoutes(app, db);
  registerParticipationRoutes(app, db);
  registerWorkGroupingRoutes(app, db);
  registerSongRoutes(app, db);
  registerAssetListRoutes(app, db);
  registerAssetRoutes(app, db, files, options.thumbnailFiles, options.thumbnailCache);

  /** 承認済みの投稿のファイルの保存をやり直す（承認の後に保存できなかったもの。仮置きの場所に残っていれば移す） */
  app.post("/posts/:id/files/retry", async (c) => {
    assertWorker(c.get("actor"));
    if (!files) throw new HTTPException(503, { message: "ファイルの保存先が設定されていません" });
    const id = idParam(c.req.param("id"));
    return c.json(await retryPostFiles(db, files, id));
  });

  app.post("/files/staging", async (c) => {
    if (!files) throw new HTTPException(503, { message: "ファイルの保存先が設定されていません" });
    const q = stagingQuery.safeParse(c.req.query());
    if (!q.success)
      throw new HTTPException(400, { message: "条件が正しくありません", cause: q.error.issues });
    // 大きいファイル（数 GB の動画など）は、受け取りながら保存先へ送る（設計書 決定記録 0091）
    const length = Number(c.req.header("content-length") ?? NaN);
    const body = c.req.raw.body;
    if (Number.isSafeInteger(length) && length > STREAM_STAGING_BYTES && body) {
      const contentType = c.req.header("content-type") ?? null;
      const staged = await stageFileStream(files, {
        route: q.data.route,
        routeRef: q.data.ref,
        index: q.data.index,
        name: q.data.name,
        contentType,
        size: length,
        chunks: body,
      }).catch((e: unknown) => {
        throw new HTTPException(400, {
          message: `ファイルを受け取れませんでした: ${e instanceof Error ? e.message : String(e)}`,
        });
      });
      return c.json(staged, 201);
    }
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength === 0) throw new HTTPException(400, { message: "ファイルが空です" });
    const staged = await stageFile(files, {
      route: q.data.route,
      routeRef: q.data.ref,
      index: q.data.index,
      name: q.data.name,
      contentType: c.req.header("content-type") ?? null,
      bytes,
    });
    return c.json(staged, 201);
  });

  app.post("/resolve", async (c) => {
    const body = await parseBody(c.req.raw, resolveBody);
    const channels = await db
      .selectFrom("channels")
      .select(["key", "config"])
      .where(sql<boolean>`config ? 'url_patterns'`)
      .orderBy("key")
      .execute();
    const matches = matchUrl(body.url, channels);
    if (matches.length === 0) {
      throw new HTTPException(404, { message: "この URL に当てはまる情報源がありません" });
    }
    if (matches.length > 1) {
      return c.json({ error: "複数の情報源に当てはまります", candidates: matches }, 409);
    }
    return c.json(matches[0]);
  });

  // 発信者・出どころの表記から情報源を探す（メッセージアプリの言及の通知、他のアーカイブの画像など。決定記録 0067・0073）
  app.post("/resolve/sender", async (c) => {
    const body = await parseBody(c.req.raw, resolveSenderBody);
    const channels = await db
      .selectFrom("channels")
      .select(["key", "config"])
      .where("kind", "=", body.kind)
      .where(sql<boolean>`config ?| array['sender_names', 'source_names']`)
      .orderBy("key")
      .execute();
    const keys = matchSender(body.name, channels);
    if (keys.length === 0) {
      throw new HTTPException(404, {
        message: `「${body.name}」の情報源が登録されていません`,
      });
    }
    if (keys.length > 1) {
      return c.json({ error: "複数の情報源に当てはまります", candidates: keys }, 409);
    }
    return c.json({ channel_key: keys[0] });
  });

  app.get("/intake", async (c) => {
    const q = listQuery.safeParse(c.req.query());
    if (!q.success) throw new HTTPException(400, { message: "条件が正しくありません" });
    // 振り分け待ちは、言及の強さで絞り込み・並べ替えられる（triage-list.ts）
    if (q.data.state === "triage") {
      const t = triageListQuery.safeParse(c.req.query());
      if (!t.success) throw new HTTPException(400, { message: "条件が正しくありません" });
      return c.json(await listTriage(db, t.data));
    }
    const order = intakeSortQuery.safeParse(c.req.query());
    if (!order.success) throw new HTTPException(400, { message: "条件が正しくありません" });
    // 既定: 承認済み・却下は判断の新しい順（履歴）、それ以外は取り込んだ古い順
    const decided = q.data.state === "approved" || q.data.state === "rejected";
    const published = sql<string>`coalesce(i.draft -> 'post' ->> 'published_at', i.draft -> 'post' ->> 'published_date')`;
    const items = await db
      .selectFrom("intake_items as i")
      .innerJoin("channels as ch", "ch.id", "i.channel_id")
      .select([
        "i.id",
        "ch.key as channel_key",
        "ch.name as channel_name",
        "ch.kind as channel_kind",
        "ch.owner_entity_id",
        "i.external_id",
        "i.route",
        "i.route_ref",
        "i.captured_at",
        "i.state",
        "i.draft",
        "i.reviewed_at",
        "i.review_note",
        reviewerName,
        // 本人が写っている画像だけを残すものか（usesChosenImagesOnly と同じ条件。決定記録 0037・0040・0084）
        sql<boolean>`(coalesce(ch.config @> '{"chosen_images_only": true}', false) or exists (
          select 1 from public.coverage_checks k
          where k.channel_id = i.channel_id and k.external_id = i.external_id and k.result = 'mention'
        ))`.as("chosen_images_only"),
        // 出典元のアカウントを必ず確かめる情報源なら、そのサービス（決定記録 0102）
        sql<unknown>`ch.config`.as("channel_config"),
      ])
      .where("i.state", "=", q.data.state)
      .$if(q.data.kind !== undefined, (query) => query.where("ch.kind", "=", q.data.kind!))
      .$call((query) => {
        switch (order.data.sort) {
          case "captured_desc":
            return query.orderBy("i.captured_at", "desc");
          case "captured_asc":
            return query.orderBy("i.captured_at", "asc");
          case "published_desc":
            return query
              .orderBy(sql`${published} desc nulls last`)
              .orderBy("i.captured_at", "desc");
          case "published_asc":
            return query.orderBy(sql`${published} asc nulls last`).orderBy("i.captured_at", "asc");
          default:
            return query.orderBy(
              decided ? "i.reviewed_at" : "i.captured_at",
              decided ? "desc" : "asc",
            );
        }
      })
      .limit(q.data.limit)
      .execute();
    // 一覧は上限までしか返さないので、その状態の本当の件数も返す（画面の件数の表示）。種類ごとの件数は、
    // 種類で絞り込む選択肢に出す（決定記録 0068）
    const byKind = await db
      .selectFrom("intake_items as i")
      .innerJoin("channels as ch", "ch.id", "i.channel_id")
      .select(["ch.kind", (eb) => eb.fn.countAll<string>().as("n")])
      .where("i.state", "=", q.data.state)
      .groupBy("ch.kind")
      .orderBy("ch.kind")
      .execute();
    const kinds = byKind.map((r) => ({ kind: r.kind, count: Number(r.n) }));
    const total = kinds
      .filter((k) => q.data.kind === undefined || k.kind === q.data.kind)
      .reduce((sum, k) => sum + k.count, 0);
    // 題名の無い下書き（トークなど）は「書いた人 日時」で呼ぶ（承認した後の投稿の呼び名と同じ）
    const titles = await draftDisplayTitles(db, items);
    return c.json({
      items: items.map((item, i) => {
        // 情報源の持ち主は呼び名を作るためだけに、設定は画面に要るものだけを取り出すために読む（返さない）
        const rest: Partial<typeof item> = { ...item };
        delete rest.owner_entity_id;
        delete rest.channel_config;
        return {
          ...rest,
          display_title: titles[i],
          ask_account: askAccountConfig(item.channel_config),
        };
      }),
      total,
      kinds,
    });
  });

  /**
   * 画面のメニューに出す件数（承認待ち、ブログ・ニュースの振り分け待ち）。下書きの中身は読まず、
   * 数えるだけにする（ページを開くたびに呼ぶため。決定記録 0038）
   */
  app.get("/intake/counts", async (c) => {
    const rows = await db
      .selectFrom("intake_items as i")
      .innerJoin("channels as ch", "ch.id", "i.channel_id")
      .select(["i.state", "ch.kind", (eb) => eb.fn.countAll<string>().as("n")])
      .where("i.state", "in", ["pending", "triage"])
      .groupBy(["i.state", "ch.kind"])
      .execute();
    const sum = (state: string, kind?: string) =>
      rows
        .filter((r) => r.state === state && (kind === undefined || r.kind === kind))
        .reduce((total, r) => total + Number(r.n), 0);
    return c.json({
      pending: sum("pending"),
      triage: { blog: sum("triage", SOURCE_KINDS.blog), news: sum("triage", SOURCE_KINDS.news) },
      // 出来事の付いていない本人の画像（紐付けの画面。設計書 決定記録 0092）
      linking: await countUnlinkedImages(db),
      // 確かめていない顔（顔認識の画面。#222）
      faces: await countPendingFaces(db),
      // 出番を決めていない動画（切り抜きの画面。設計書 決定記録 0097）
      videos: await countOpenVideos(db),
    });
  });

  /** 言及なしの置き場（直近 10 件。決定記録 0031）。本文は返さず、題名・URL・判断した人だけ。作業者・運営者 */
  app.get("/intake/discarded", async (c) => {
    assertWorker(c.get("actor"));
    const items = await db
      .selectFrom("intake_items as i")
      .innerJoin("channels as ch", "ch.id", "i.channel_id")
      .select([
        "i.id",
        "ch.name as channel_name",
        sql<string | null>`i.draft -> 'post' ->> 'title'`.as("title"),
        sql<string | null>`i.draft -> 'post' ->> 'url'`.as("url"),
        "i.reviewed_at",
        reviewerName,
      ])
      .where("i.state", "=", "discarded")
      .orderBy("i.reviewed_at", "desc")
      .execute();
    return c.json({ items });
  });

  app.get("/intake/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const item = await db
      .selectFrom("intake_items as i")
      .selectAll("i")
      .select(reviewerName)
      .where("i.id", "=", id)
      .executeTakeFirst();
    if (!item) throw new HTTPException(404, { message: "見つかりません" });
    const check = draftSchema.safeParse(item.draft);
    const channel = await db
      .selectFrom("channels")
      .select(["name", "owner_entity_id", "config"])
      .where("id", "=", item.channel_id)
      .executeTakeFirst();
    const [displayTitle] = await draftDisplayTitles(db, [
      {
        draft: item.draft,
        channel_name: channel?.name ?? "",
        owner_entity_id: channel?.owner_entity_id ?? null,
      },
    ]);
    // 振り分けで「言及あり」として残したもの・情報源の設定があるものは、承認のときに写っている人を付けた
    // 画像だけを素材にする（決定記録 0037・0040）。承認の画面で知らせるために返す
    return c.json({
      item,
      // 題名が無ければ「書いた人 日時」（一覧と同じ）
      display_title: displayTitle ?? null,
      draft_valid: check.success,
      issues: check.error?.issues ?? [],
      chosen_images_only: await usesChosenImagesOnly(db, item),
      // 出典元のアカウントを必ず確かめる情報源なら、そのサービス（決定記録 0102）
      ask_account: askAccountConfig(channel?.config),
      // 承認を取り消せるか（直近に承認した 10 件で、足したものの記録があるもの。決定記録 0075）
      undoable: await canUndoApproval(db, item),
      // 承認で素材にしなかった画像のうち、まだ下書きに戻していないものの数（承認待ち・保留だけ。決定記録 0089）
      dropped_images:
        files && (item.state === "pending" || item.state === "on_hold")
          ? droppedImageFiles(item.draft, stagedFilesOf(item.staged_files, files.provider)).length
          : 0,
    });
  });

  /**
   * 下書きに付いた仮置きのファイルの中身を返す（承認の画面で、取り込んだ画像と保存したページを見せる）。
   * 承認の前の素材は公開区分が決まっていないので、作業者・運営者だけに返す
   */
  app.get("/intake/:id/files/:sha256", async (c) => {
    assertWorker(c.get("actor"));
    if (!files) throw new HTTPException(503, { message: "ファイルの保存先が設定されていません" });
    const id = idParam(c.req.param("id"));
    const sha256 = c.req.param("sha256");
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      throw new HTTPException(400, { message: "ファイルの指定が正しくありません" });
    }
    const item = await db
      .selectFrom("intake_items")
      .select("staged_files")
      .where("id", "=", id)
      .executeTakeFirst();
    const file = item ? await readStagedFile(files, item.staged_files, sha256) : null;
    if (!file) throw new HTTPException(404, { message: "見つかりません" });
    // 承認の画面の一覧には、縮めた画像を返す。原寸の画像を何十枚も並べると、スマホでは画像を広げる
    // メモリが足りなくなり、画面が白くなる（縮められない画像は原本を返す）
    if (c.req.query("size") === "thumb" && (file.contentType ?? "").startsWith("image/")) {
      const small = await shrink(file.bytes).catch(() => null);
      if (small) {
        return new Response(small, {
          headers: {
            "content-type": THUMBNAIL_CONTENT_TYPE,
            "content-length": String(small.byteLength),
            "cache-control": "private, max-age=86400, immutable",
            "x-content-type-options": "nosniff",
          },
        });
      }
    }
    return new Response(file.bytes, {
      headers: {
        "content-type": file.contentType ?? "application/octet-stream",
        "content-length": String(file.bytes.byteLength),
        // 中身は SHA-256 で決まるので変わらない。ログインした人の手元にだけ残す
        "cache-control": "private, max-age=86400, immutable",
        // 保存したページ（ほかのサイトの HTML）を、この API の場所のページとして動かさない
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        "content-disposition": "attachment",
      },
    });
  });

  /**
   * 蓄積対象（entities.attributes.archive_subject。人物と、その人の期など）。別名はデータから読む。
   * attributes.peer_aliases は、書き手がそのグループに属するときだけ使う呼び方（「同期」）
   */
  async function archiveSubjects(): Promise<Subject[]> {
    const rows = await db
      .selectFrom("entities")
      .select([
        "id",
        "type",
        "canonical_name",
        "aliases",
        sql<unknown>`attributes -> 'peer_aliases'`.as("peer_aliases"),
      ])
      .where(sql<boolean>`attributes -> 'archive_subject' = 'true'::jsonb`)
      .where("merged_into", "is", null)
      .orderBy("canonical_name")
      .execute();
    return rows.map((r) => ({
      id: r.id,
      name: r.canonical_name,
      aliases: r.aliases,
      peerAliases: Array.isArray(r.peer_aliases)
        ? r.peer_aliases.filter((a): a is string => typeof a === "string")
        : [],
      checkImages: r.type === "person",
    }));
  }

  /** 登場するメンバーのタグ付けの候補（entities.attributes.tag_candidate）。名前と別名はデータから読む */
  async function tagCandidates(): Promise<Subject[]> {
    const rows = await db
      .selectFrom("entities")
      .select(["id", "canonical_name", "aliases"])
      .where(sql<boolean>`attributes -> 'tag_candidate' = 'true'::jsonb`)
      .where("merged_into", "is", null)
      .orderBy("canonical_name")
      .execute();
    return rows.map((r) => ({ id: r.id, name: r.canonical_name, aliases: r.aliases }));
  }

  /**
   * アカウントの持ち主（エンティティの属性 accounts。決定記録 0078）の一覧。キーは「サービス:アカウント」（小文字）。
   * 同じアカウントを 2 つのエンティティが持っているときは、どちらにも決めない
   */
  async function accountOwners(): Promise<Map<string, string>> {
    const rows = await db
      .selectFrom("entities")
      .select(["id", sql<unknown>`attributes -> 'accounts'`.as("accounts")])
      .where("merged_into", "is", null)
      .where(sql<boolean>`jsonb_typeof(attributes -> 'accounts') = 'array'`)
      .execute();
    const owners = new Map<string, string | null>();
    for (const row of rows) {
      for (const value of Array.isArray(row.accounts) ? row.accounts : []) {
        const key = typeof value === "string" ? normalizeAccount(value) : null;
        if (!key) continue;
        owners.set(key, owners.has(key) && owners.get(key) !== row.id ? null : row.id);
      }
    }
    return new Map([...owners].flatMap(([k, v]) => (v ? [[k, v] as const] : [])));
  }

  /**
   * 下書きの発信者を決める。情報源の持ち主がいればそれ、いなければ投稿したアカウントの持ち主（決定記録 0078）
   */
  function senderOf(
    channelOwner: string | null,
    draft: DraftInput,
    owners: Map<string, string>,
  ): { ownerId: string | null; ownerEvidence?: Record<string, unknown> } {
    if (channelOwner) return { ownerId: channelOwner };
    for (const account of postedAccounts(draft)) {
      const owner = owners.get(account);
      if (owner) return { ownerId: owner, ownerEvidence: { rule: "account_owner", account } };
    }
    return { ownerId: null };
  }

  /** 発信者が属するグループ（member_of） */
  async function groupsOf(entityId: string | null): Promise<string[]> {
    if (!entityId) return [];
    const rows = await db
      .selectFrom("entity_relations")
      .select("object_id")
      .where("subject_id", "=", entityId)
      .where("relation", "=", "member_of")
      .where("review_state", "!=", "rejected")
      .execute();
    return rows.map((r) => r.object_id);
  }

  // 取り込み済み（下書きがある・投稿になった）か、振り分けで確認済みの外部 ID を返す。
  // 収集の処理が、ファイルを保存する前に飛ばすために使う
  app.post("/intake/known", async (c) => {
    const body = await parseBody(c.req.raw, knownBody);
    const channel = await db
      .selectFrom("channels")
      .select("id")
      .where("key", "=", body.channel_key)
      .executeTakeFirst();
    if (!channel) {
      throw new HTTPException(422, { message: `情報源が登録されていません: ${body.channel_key}` });
    }
    const ids = [...new Set(body.external_ids)];
    const rows = await db
      .selectFrom("intake_items")
      .select("external_id")
      .where("channel_id", "=", channel.id)
      .where("external_id", "in", ids)
      .union(
        db
          .selectFrom("posts")
          .select("external_id")
          .where("channel_id", "=", channel.id)
          .where("external_id", "in", ids),
      )
      .union(
        db
          .selectFrom("coverage_checks")
          .select(sql<string>`external_id`.as("external_id"))
          .where("channel_id", "=", channel.id)
          .where("external_id", "in", ids),
      )
      .execute();
    const known = new Set(rows.map((r) => r.external_id));
    return c.json({ known: ids.filter((id) => known.has(id)) });
  });

  // 振り分け待ち・承認待ちの下書きの言及の印を、今の別名で付け直す（別名やタグ付けの候補を足したとき・
  // 規則を当てずに入った下書き）。経路は問わない。言及の規則が付けた紐付けだけを外して付け直し、人が選んだもの・
  // 付いている発信者は変えない（情報源の持ち主が発信者に無ければ足す）
  app.post("/intake/redetect", async (c) => {
    assertAdmin(c.get("actor"));
    const subjects = await archiveSubjects();
    const candidates = await tagCandidates();
    const items = await db
      .selectFrom("intake_items as i")
      .innerJoin("channels as ch", "ch.id", "i.channel_id")
      .select(["i.id", "i.state", "i.draft", "ch.owner_entity_id"])
      .where("i.state", "in", ["triage", "pending"])
      .execute();
    const groups = new Map<string, string[]>();
    const owners = await accountOwners();
    let updated = 0;
    for (const item of items) {
      const before = item.draft as DraftInput;
      const sender = senderOf(item.owner_entity_id, before, owners);
      const owner = sender.ownerId;
      if (owner && !groups.has(owner)) groups.set(owner, await groupsOf(owner));
      const { draft } = applyCollectionRules(withoutAliasMatches(before), {
        ...sender,
        subjects,
        ownerGroups: owner ? (groups.get(owner) ?? []) : [],
        tagCandidates: candidates,
      });
      // 規則の紐付け（言及・発信者）が変わらなければ書き換えない
      const matches = (d: DraftInput) =>
        (d.links ?? [])
          .filter((l) => l.origin === "rule")
          .map(stableJson)
          .sort()
          .join("\n");
      if (matches(draft) === matches(before)) continue;
      await db
        .updateTable("intake_items")
        .set({ draft: JSON.stringify(draft) })
        .where("id", "=", item.id)
        .where("state", "=", item.state)
        .execute();
      updated++;
    }
    return c.json({ checked: items.length, updated });
  });

  app.post("/intake", async (c) => {
    const body = await parseBody(c.req.raw, createIntakeBody);
    // 渡されたファイルが、この経路の仮置きの場所にあることを確かめる（設計書 決定記録 0048）
    await assertStagedFiles(files, body.route, body.staged_files);
    const channel = await db
      .selectFrom("channels")
      .select(["id", "kind", "name", "owner_entity_id"])
      .where("key", "=", body.channel_key)
      .executeTakeFirst();
    if (!channel) {
      throw new HTTPException(422, { message: `情報源が登録されていません: ${body.channel_key}` });
    }
    // トークは持ち主がそのまま書いた人になるので、持ち主の無い情報源には取り込ませない（決定記録 0068）
    if (channel.kind === "message" && !channel.owner_entity_id) {
      throw new HTTPException(422, {
        message: `トークの情報源「${channel.name}」に持ち主（発信者の人物）が設定されていません。持ち主を設定してから取り込み直してください`,
      });
    }
    // 振り分けで「言及なし」と確認済みの記事は、取り込み直さない。人が入れたいと判断して送ったとき
    // （Discord の入口）は取り込み、「言及なし」の記録を消す（変更履歴に残る。決定記録 0055）
    if (await isCheckedNoMention(db, channel.id, body.external_id)) {
      if (!body.override_no_mention) {
        return c.json(
          { error: "この記事は振り分けで「言及なし」と確認済みです", code: "checked_no_mention" },
          409,
        );
      }
      await db
        .deleteFrom("coverage_checks")
        .where("channel_id", "=", channel.id)
        .where("external_id", "=", body.external_id)
        .where("result", "=", "no_mention")
        .execute();
    }
    // 有料・無料を人が選んだ印は、承認の画面でだけ付く（経路から届いた印は捨てる）
    let draft: unknown = withoutReviewerMarks(body.draft);
    let state = body.state;
    if (body.state === "triage" || body.apply_rules) {
      const sender = senderOf(
        channel.owner_entity_id,
        draft as DraftInput,
        channel.owner_entity_id ? new Map<string, string>() : await accountOwners(),
      );
      const ruled = applyCollectionRules(draft as DraftInput, {
        ...sender,
        subjects: await archiveSubjects(),
        ownerGroups: await groupsOf(sender.ownerId),
        tagCandidates: await tagCandidates(),
      });
      draft = ruled.draft;
      // 承認待ちで送られた下書きは、承認待ちのまま（規則で振り分けに回さない）
      if (body.state === "triage") state = ruled.triage ? "triage" : "pending";
      // 番組告知は、作品の回への紐付けの候補を足す。レギュラーの作品の回が無ければ作る（決定記録 0090）
      draft = (await linkBroadcastEpisode(db, draft as DraftInput, userIdOf(c.get("actor")))).draft;
    }
    // 画像の見た目のハッシュを付ける（同じ画像を見つけるため。決定記録 0069）。振り分け待ちは、残すと
    // 決まったものだけが素材になるので、ここでは計算しない（裏の計算に任せる）
    if (files && state !== "triage") {
      const staged = stagedFilesOf(body.staged_files, files.provider);
      if (staged.length > 0) {
        const hashed = structuredClone(draft) as DraftInput;
        const deadline = Date.now() + INLINE_HASH_MS;
        if ((await addImageHashes(hashed, staged, files, { deadline })) > 0) draft = hashed;
        // 時間内に計算しきれなかった画像は、裏の計算で早めに計算する
        if (Date.now() >= deadline) nudgeImageHashJob();
      }
    }
    const created = await db
      .insertInto("intake_items")
      .values({
        channel_id: channel.id,
        external_id: body.external_id,
        route: body.route,
        route_ref: body.route_ref ?? null,
        captured_at: body.captured_at,
        draft: JSON.stringify(draft),
        staged_files: JSON.stringify(body.staged_files),
        state,
      })
      .onConflict((oc) => oc.columns(["channel_id", "external_id", "route"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    // 同じ経路の下書きが却下済みなら、新しい内容で取り込み直す（設計書 決定記録 0042）。却下の前の内容は
    // 変更履歴に残る。却下の前の仮置きのファイルは、新しいファイルに置き換わるので後から消す（決定記録 0043）
    const before = created
      ? undefined
      : await db
          .selectFrom("intake_items")
          .select("staged_files")
          .where("channel_id", "=", channel.id)
          .where("external_id", "=", body.external_id)
          .where("route", "=", body.route)
          .where("state", "=", "rejected")
          .executeTakeFirst();
    const reopened = !before
      ? undefined
      : await db
          .updateTable("intake_items")
          .set({
            route_ref: body.route_ref ?? null,
            captured_at: body.captured_at,
            draft: JSON.stringify(draft),
            staged_files: JSON.stringify(body.staged_files),
            state,
            reviewed_by: null,
            reviewed_at: null,
            review_note: null,
          })
          .where("channel_id", "=", channel.id)
          .where("external_id", "=", body.external_id)
          .where("route", "=", body.route)
          .where("state", "=", "rejected")
          .returning("id")
          .executeTakeFirst();
    // 同じ経路の下書きが承認待ち・保留で、送る側が置き換えてよいと付けたときは、新しい内容で置き換える。
    // 状態はそのまま。前の内容は変更履歴に残る（設計書 決定記録 0054）
    const pendingBefore =
      created || reopened || !body.replace_pending || body.state === "triage"
        ? undefined
        : await db
            .selectFrom("intake_items")
            .select("staged_files")
            .where("channel_id", "=", channel.id)
            .where("external_id", "=", body.external_id)
            .where("route", "=", body.route)
            .where("state", "in", ["pending", "on_hold"])
            .executeTakeFirst();
    const replaced = !pendingBefore
      ? undefined
      : await db
          .updateTable("intake_items")
          .set({
            route_ref: body.route_ref ?? null,
            captured_at: body.captured_at,
            draft: JSON.stringify(draft),
            staged_files: JSON.stringify(body.staged_files),
          })
          .where("channel_id", "=", channel.id)
          .where("external_id", "=", body.external_id)
          .where("route", "=", body.route)
          .where("state", "in", ["pending", "on_hold"])
          .returning(["id", "state"])
          .executeTakeFirst();
    const id = created?.id ?? reopened?.id ?? replaced?.id;
    // 前の下書きの仮置きのファイルのうち、新しい下書きで使わないものは後から消す
    const previous = reopened ? before : replaced ? pendingBefore : undefined;
    if (previous && Array.isArray(previous.staged_files)) {
      const keyOf = (f: unknown) => (f as { storage_key?: unknown } | null)?.storage_key;
      const keep = new Set(body.staged_files.map(keyOf));
      removeLater(previous.staged_files.filter((f) => !keep.has(keyOf(f))));
    }
    if (!id) {
      throw new HTTPException(409, { message: "同じ経路から、同じ投稿の下書きが既にあります" });
    }
    const check = draftSchema.safeParse(draft);
    return c.json(
      {
        id,
        state: replaced?.state ?? state,
        draft_valid: check.success,
        issues: check.error?.issues ?? [],
        ...(reopened ? { reopened: true } : {}),
        ...(replaced ? { replaced: true } : {}),
      },
      replaced ? 200 : 201,
    );
  });

  app.post("/intake/:id/approve", async (c) => {
    const id = idParam(c.req.param("id"));
    const body = await parseBody(c.req.raw, approveBody);
    const reviewerId = reviewerOf(c.get("actor"), body);
    const report = await inOrder(async () => {
      const result = await approveIntake(db, id, {
        ...(reviewerId ? { reviewerId } : {}),
        ...(body.draft !== undefined ? { draft: body.draft } : {}),
        ...(body.note ? { note: body.note } : {}),
        ...(body.based_on ? { basedOn: body.based_on } : {}),
      });
      // 承認が確定した後に、ファイルを本来の場所へ移す。失敗しても承認は取り消さない
      const filesReport = files ? await finalizeApprovedFiles(db, files, id, result.postId) : null;
      return { ...result, files: filesReport };
    });
    return c.json(report);
  });

  /**
   * 却下する。却下したものは直近 10 件まで置いておき（仮置きのファイルもそのまま。承認待ちに戻せる）、
   * 押し出された古い下書きの仮置きのファイルは後から消す（設計書 決定記録 0043）
   */
  app.post("/intake/:id/reject", async (c) => {
    const id = idParam(c.req.param("id"));
    const body = await parseBody(c.req.raw, decisionBody);
    const reviewerId = reviewerOf(c.get("actor"), body);
    const { stagedFiles } = await rejectIntake(db, id, {
      ...(reviewerId ? { reviewerId } : {}),
      ...(body.note ? { note: body.note } : {}),
    });
    removeLater(stagedFiles);
    return c.json({ ok: true });
  });

  app.post("/intake/:id/hold", async (c) => {
    const id = idParam(c.req.param("id"));
    const body = await parseBody(c.req.raw, decisionBody);
    const reviewerId = reviewerOf(c.get("actor"), body);
    await holdIntake(db, id, {
      ...(reviewerId ? { reviewerId } : {}),
      ...(body.note ? { note: body.note } : {}),
    });
    return c.json({ ok: true });
  });

  /**
   * 承認を取り消し、承認待ちに戻す（運営者だけ。直近に承認した 10 件だけ。設計書 決定記録 0075）。
   * 承認で足したもの（投稿・素材・紐付け・言明）を外し、保存したファイルを仮置きの場所へ戻す
   */
  app.post("/intake/:id/undo-approve", async (c) => {
    assertAdmin(c.get("actor"));
    const id = idParam(c.req.param("id"));
    const report = await inOrder(async () => {
      const result = await undoApproval(db, id);
      for (const f of result.files) await options.thumbnailCache?.remove(f.asset_id);
      await removeSeparateThumbnails(files, options.thumbnailFiles, result.files);
      const filesReport = files ? await restageUndoneFiles(db, files, id, result.files) : null;
      for (const f of filesReport?.failed ?? []) {
        console.error(`取り消した承認のファイルを戻せませんでした: ${f.storage_key}: ${f.error}`);
      }
      // 素材にしなかった画像の記録が無い前の承認は、仮置きのファイルから素材を戻す（決定記録 0089）
      const images = files ? await restoreDroppedImages(db, files, id) : null;
      return { ok: true, post_id: result.postId, files: filesReport, images };
    });
    return c.json(report);
  });

  /**
   * 承認で素材にしなかった画像・動画を、下書きに戻す（承認待ち・保留の下書き。設計書 決定記録 0089）。
   * 取り消した承認の下書きで、画像が欠けているときに使う
   */
  app.post("/intake/:id/restore-images", async (c) => {
    const id = idParam(c.req.param("id"));
    if (!files) throw new HTTPException(503, { message: "ファイルの保存先が設定されていません" });
    const result = await inOrder(() => restoreDroppedImages(db, files, id));
    return c.json(result);
  });

  /** 却下を取り消し、承認待ちに戻す（置いてある直近 10 件だけ。決定記録 0043） */
  app.post("/intake/:id/reopen", async (c) => {
    assertWorker(c.get("actor"));
    const id = idParam(c.req.param("id"));
    await reopenRejected(db, id);
    return c.json({ ok: true });
  });

  // 振り分け（設計書 決定記録 0021）
  app.post("/intake/:id/keep", async (c) => {
    const id = idParam(c.req.param("id"));
    const body = await parseBody(c.req.raw, keepBody);
    const reviewerId = reviewerOf(c.get("actor"), body);
    if (body.approve) {
      // 残すと承認を 1 つのトランザクションで行う。失敗したら振り分け待ちのまま（決定記録 0030）
      const report = await inOrder(async () => {
        const result = await keepAndApprove(db, id, {
          ...(reviewerId ? { reviewerId } : {}),
          ...(body.draft !== undefined ? { draft: body.draft } : {}),
        });
        const filesReport = files
          ? await finalizeApprovedFiles(db, files, id, result.postId)
          : null;
        return { ...result, files: filesReport };
      });
      return c.json(report);
    }
    await keepTriage(db, id, {
      ...(reviewerId ? { reviewerId } : {}),
      ...(body.draft !== undefined ? { draft: body.draft } : {}),
      ...(body.note ? { note: body.note } : {}),
    });
    return c.json({ ok: true });
  });

  /**
   * 言及なしで置き場から押し出された下書きの、仮置きのファイルを後から消す。ファイルの削除を待つと
   * 問い合わせが長くなり、途中で切れると画面とデータベースが食い違うため。消せなかったファイルは
   * ログに残す（仮置きの場所に残るだけで、記録には影響しない）
   */
  function removeLater(staged: unknown[]) {
    if (!files || staged.length === 0) return;
    const store = files;
    void (async () => {
      const report = await removeStagedFiles(store, staged);
      for (const f of report.failed) {
        console.error(`仮置きのファイルを消せませんでした: ${f.storage_key}: ${f.error}`);
      }
    })();
  }

  /**
   * まとめて言及なし。記録を残して下書きを置き場に移し（直近 10 件まで。決定記録 0031）、
   * 置き場から押し出された古い下書きの仮置きのファイルは後から消す
   */
  app.post("/intake/no-mention", async (c) => {
    assertWorker(c.get("actor"));
    const body = await parseBody(c.req.raw, bulkNoMentionBody);
    const reviewerId = reviewerOf(c.get("actor"), body);
    const done: string[] = [];
    const failed: { id: string; error: string }[] = [];
    const staged: unknown[] = [];
    for (const id of body.ids) {
      try {
        const { stagedFiles } = await discardTriage(db, id, {
          ...(reviewerId ? { reviewerId } : {}),
        });
        staged.push(...stagedFiles);
        done.push(id);
      } catch (e) {
        failed.push({ id, error: e instanceof Error ? e.message : String(e) });
      }
    }
    removeLater(staged);
    return c.json({ done, failed });
  });

  app.post("/intake/:id/no-mention", async (c) => {
    assertWorker(c.get("actor"));
    const id = idParam(c.req.param("id"));
    const body = await parseBody(c.req.raw, decisionBody);
    const reviewerId = reviewerOf(c.get("actor"), body);
    const { stagedFiles } = await discardTriage(db, id, {
      ...(reviewerId ? { reviewerId } : {}),
      ...(body.note ? { note: body.note } : {}),
    });
    removeLater(stagedFiles);
    return c.json({ ok: true });
  });

  /** 言及なしを取り消し、振り分け待ちに戻す（置き場にある直近 10 件だけ。決定記録 0031） */
  app.post("/intake/:id/restore", async (c) => {
    assertWorker(c.get("actor"));
    const id = idParam(c.req.param("id"));
    await restoreDiscarded(db, id);
    return c.json({ ok: true });
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      const issues = Array.isArray(err.cause) ? err.cause : undefined;
      return c.json({ error: err.message, ...(issues ? { issues } : {}) }, err.status);
    }
    if (err instanceof IntakeError) {
      const status = {
        not_found: 404,
        already_decided: 409,
        invalid_draft: 422,
        draft_replaced: 409,
        author_mismatch: 422,
        cannot_undo: 409,
      } as const;
      return c.json(
        { error: err.message, code: err.code, issues: err.issues ?? [] },
        status[err.code],
      );
    }
    const code = (err as { code?: string }).code;
    if (code === "23503") {
      return c.json(
        { error: "下書きが、存在しない人物・出来事などを指しています", code: "reference" },
        422,
      );
    }
    if (code === "23505") {
      return c.json({ error: "同じものが既に登録されています", code: "duplicate" }, 409);
    }
    if (code === "23514") {
      return c.json({ error: "値の形が規約に合いません", code: "check" }, 422);
    }
    console.error(err);
    return c.json({ error: "内部のエラーです" }, 500);
  });

  return app;
}
