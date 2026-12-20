// ファイルの承認待ちへの保存と、承認・却下の後の移動（設計書 データモデル 0 章・9 章）
//
// - 取り込みの時点で、ファイルを承認待ちの場所（_staging）に保存する
// - 承認が確定した後に、本来の場所へ移して asset_files に記録する。失敗しても承認は取り消さず、
//   データ品質の検査（原本のファイルの記録が無い素材）で見つけてやり直す
// - 既に同じファイルが保存されている（重複）場合は、却下の場所（_rejected）へ移す（削除しない）
// - 却下したものは、直近 10 件の間は仮置きの場所のまま置き、押し出されたら消す（決定記録 0043）
// - 承認した下書きの素材に無いファイル（振り分けで選ばなかった画像など）は、保存せずに消す（決定記録 0037）
// - 承認を取り消したときは、保存したファイルを仮置きの場所へ戻す（決定記録 0075）。もう一度承認できるように、
//   下書きの staged_files の場所も戻した先に合わせる
// - 下書きの staged_files は、取り込みのときに仮置きの場所にあることを確かめ、動かす・消す直前にも
//   確かめ直す。仮置きの場所に無いファイルには触らない。消すときはごみ箱に移す（決定記録 0048）

import { createHash } from "node:crypto";
import type { Database } from "@aletheia/db/client";
import type { UndoneFile } from "@aletheia/intake";
import {
  extensionOf,
  type FileStore,
  finalLocation,
  putFromStream,
  rejectedLocation,
  STAGING,
  safeSegment,
  stagingLocation,
} from "@aletheia/storage";
import { HTTPException } from "hono/http-exception";
import { sql } from "kysely";
import { z } from "zod";

export const stagedFileSchema = z.object({
  provider: z.string(),
  storage_key: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().nonnegative(),
  /** 元のファイル名 */
  name: z.string(),
  /** 承認待ちの場所での名前（却下の場所へ移すときにも使う） */
  staged_name: z.string(),
  content_type: z.string().nullable(),
});
export type StagedFile = z.output<typeof stagedFileSchema>;

export async function stageFile(
  files: FileStore,
  input: {
    route: string;
    routeRef: string;
    index: number;
    name: string;
    contentType: string | null;
    bytes: Uint8Array;
  },
): Promise<StagedFile> {
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const place = stagingLocation(
    input.route,
    input.routeRef,
    input.index,
    extensionOf(input.name, input.contentType),
  );
  const stored = await files.put(
    place.folder,
    place.name,
    input.bytes,
    input.contentType ?? "application/octet-stream",
  );
  return {
    provider: files.provider,
    storage_key: stored.key,
    sha256,
    size: input.bytes.byteLength,
    name: input.name,
    staged_name: place.name,
    content_type: input.contentType,
  };
}

/**
 * 大きいファイル（数 GB の動画など）を、受け取りながら仮置きの場所に置く（メモリに丸ごと載せない。
 * 設計書 決定記録 0091）。SHA-256 は送りながら計算する。合わせた大きさが size と違えば失敗する
 */
export async function stageFileStream(
  files: FileStore,
  input: {
    route: string;
    routeRef: string;
    index: number;
    name: string;
    contentType: string | null;
    size: number;
    chunks: AsyncIterable<Uint8Array>;
  },
): Promise<StagedFile> {
  const hash = createHash("sha256");
  let total = 0;
  async function* hashing() {
    for await (const chunk of input.chunks) {
      total += chunk.byteLength;
      hash.update(chunk);
      yield chunk;
    }
  }
  const place = stagingLocation(
    input.route,
    input.routeRef,
    input.index,
    extensionOf(input.name, input.contentType),
  );
  const stored = await putFromStream(
    files,
    place.folder,
    place.name,
    hashing(),
    input.size,
    input.contentType ?? "application/octet-stream",
  );
  if (total !== input.size) {
    await files.trash(stored.key).catch(() => undefined);
    throw new Error("ファイルが、伝えられた大きさと合いません");
  }
  return {
    provider: files.provider,
    storage_key: stored.key,
    sha256: hash.digest("hex"),
    size: total,
    name: input.name,
    staged_name: place.name,
    content_type: input.contentType,
  };
}

/**
 * 承認の画面で丸ごと読んで返すファイルの大きさの上限。これより大きい動画は、承認の画面では再生しない
 * （ブラウザに丸ごと読み込むため。設計書 決定記録 0091）
 */
export const MAX_PREVIEW_BYTES = 500 * 1024 * 1024;

export interface FileReport {
  stored: number;
  duplicates: number;
  /** 下書きの素材に無かった（振り分けで選ばなかった画像など）ので、保存せずに消した数 */
  unselected?: number;
  failed: { storage_key: string; error: string }[];
}

/** 仮置きのファイルを動かせない・消せないときの理由 */
export const NOT_STAGED = "仮置きの場所にありません（触らずに残しました）";

/**
 * ファイルが仮置きの場所（_staging/<経路>/）にあるか。経路を渡さないときは _staging の中のどこか。
 * 下書きの staged_files は取り込む側が書くので、承認済みのファイルなどを指していないかを確かめる
 */
/** 仮置きのファイルを確かめるときに、同時に問い合わせる数 */
const STAGED_CHECKS = 8;

export async function isStaged(files: FileStore, key: string, route?: string): Promise<boolean> {
  const path = await files.locate(key);
  if (!path || path[0] !== STAGING) return false;
  if (route === undefined) return path.length >= 2;
  return path.length === 2 && path[1] === safeSegment(route);
}

/**
 * 取り込みの時点の確認: staged_files のどれもが、この保存先の、この経路の仮置きの場所にあること。
 * 形の誤りは 400、保存先の違い・仮置きの場所に無いものは 422
 */
export async function assertStagedFiles(
  files: FileStore | undefined,
  route: string,
  value: unknown[],
): Promise<void> {
  if (value.length === 0) return;
  if (!files) throw new HTTPException(503, { message: "ファイルの保存先が設定されていません" });
  const keys: string[] = [];
  for (const [i, v] of value.entries()) {
    const parsed = stagedFileSchema.safeParse(v);
    if (!parsed.success) {
      throw new HTTPException(400, { message: `staged_files[${i}] の形が正しくありません` });
    }
    if (parsed.data.provider !== files.provider) {
      throw new HTTPException(422, {
        message: `staged_files[${i}] の保存先が違います: ${parsed.data.provider}`,
      });
    }
    keys.push(parsed.data.storage_key);
  }
  // 保存先への問い合わせは、いくつかずつ並べて行う（画像の多い下書きで、1 件ずつ待たない）
  const staged = new Array<boolean>(keys.length);
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const i = next++;
      staged[i] = await isStaged(files, keys[i]!, route);
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAGED_CHECKS, keys.length) }, worker));
  const missing = staged.findIndex((ok) => !ok);
  if (missing >= 0) {
    throw new HTTPException(422, {
      message: `staged_files[${missing}] は、この経路の仮置きの場所にありません（/files/staging で保存したものだけを渡せます）`,
    });
  }
}

/**
 * 下書きに付いた仮置きのファイルのうち、SHA-256 が合うものの中身を読む（承認の画面で画像・保存したページを見せる）。
 * 下書きに記録の無いファイル・読めないファイル（却下して片付けた後など）は null
 */
export async function readStagedFile(
  files: FileStore,
  stagedFiles: unknown,
  sha256: string,
): Promise<{ bytes: Uint8Array; contentType: string | null; name: string } | null> {
  const staged = stagedFilesOf(stagedFiles, files.provider).find((f) => f.sha256 === sha256);
  if (!staged || staged.size > MAX_PREVIEW_BYTES) return null;
  try {
    const bytes = await files.get(staged.storage_key);
    return { bytes, contentType: staged.content_type, name: staged.name };
  } catch {
    return null;
  }
}

export function stagedFilesOf(value: unknown, provider: string): StagedFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((v) => {
    const parsed = stagedFileSchema.safeParse(v);
    return parsed.success && parsed.data.provider === provider ? [parsed.data] : [];
  });
}

/** 承認の後: 承認待ちのファイルを本来の場所へ移し、asset_files に記録する */
export async function finalizeApprovedFiles(
  db: Database,
  files: FileStore,
  intakeId: string,
  postId: string,
): Promise<FileReport> {
  const report: FileReport = { stored: 0, duplicates: 0, failed: [] };
  const intake = await db
    .selectFrom("intake_items as i")
    .innerJoin("channels as ch", "ch.id", "i.channel_id")
    .select(["i.staged_files", "i.route", "i.external_id", "i.captured_at", "ch.kind", "ch.key"])
    .where("i.id", "=", intakeId)
    .executeTakeFirstOrThrow();
  const staged = stagedFilesOf(intake.staged_files, files.provider);
  if (staged.length === 0) return report;

  const post = await db
    .selectFrom("posts")
    .select(["published_at", "published_date"])
    .where("id", "=", postId)
    .executeTakeFirstOrThrow();
  const assets = await db
    .selectFrom("assets as a")
    .select((eb) => [
      "a.id",
      "a.position",
      "a.sha256",
      "a.classification",
      "a.file_policy",
      sql<string | null>`a.attributes ->> 'poster_sha256'`.as("poster_sha256"),
      eb
        .exists(
          eb
            .selectFrom("asset_files as f")
            .select("f.id")
            .whereRef("f.asset_id", "=", "a.id")
            .where("f.variant", "=", "original"),
        )
        .as("has_original"),
      eb
        .exists(
          eb
            .selectFrom("asset_files as f")
            .select("f.id")
            .whereRef("f.asset_id", "=", "a.id")
            .where("f.variant", "=", "preview"),
        )
        .as("has_preview"),
    ])
    .where("a.post_id", "=", postId)
    .where((eb) =>
      eb.or([
        eb(
          "a.sha256",
          "in",
          staged.map((s) => s.sha256),
        ),
        eb(
          sql<string>`a.attributes ->> 'poster_sha256'`,
          "in",
          staged.map((s) => s.sha256),
        ),
      ]),
    )
    .execute();

  for (const file of staged) {
    try {
      // 記録だけの素材（同じファイルを別の素材が保存している）には、ファイルを置かない
      const asset = assets.find(
        (a) => a.sha256 === file.sha256 && a.file_policy === "stored" && !a.has_original,
      );
      // 動画の表紙の画像。原本の隣に置き、variant = preview で記録する（設計書 決定記録 0057）
      const posterOf = assets.find(
        (a) => a.poster_sha256 === file.sha256 && a.file_policy === "stored" && !a.has_preview,
      );
      // 動かす・消す前に、まだ仮置きの場所にあるかを確かめ直す（決定記録 0048）。原本を待っている素材が
      // 無いもの（保存済み・前の回で片付けたもの）は、仮置きの場所に無くても失敗にしない（やり直しに使う）
      if (!(await isStaged(files, file.storage_key, intake.route))) {
        if (asset) report.failed.push({ storage_key: file.storage_key, error: NOT_STAGED });
        continue;
      }
      if (!asset && posterOf) {
        const place = finalLocation({
          channelKind: intake.kind,
          channelKey: intake.key,
          externalId: intake.external_id,
          publishedAt: post.published_at,
          publishedDate: post.published_date,
          capturedAt: intake.captured_at,
          position: posterOf.position ?? 1,
          extension: extensionOf(file.name, file.content_type),
          suffix: "poster",
        });
        const moved = await files.move(file.storage_key, place.folder, place.name);
        await db
          .insertInto("asset_files")
          .values({
            asset_id: posterOf.id,
            variant: "preview",
            provider: files.provider,
            storage_key: moved.key,
            sha256: file.sha256,
            byte_size: file.size,
            verified_at: new Date(),
            classification: posterOf.classification,
          })
          .execute();
        posterOf.has_preview = true;
        report.stored++;
        continue;
      }
      if (!asset) {
        const place = rejectedLocation(intake.route, file.staged_name);
        if (assets.some((a) => a.sha256 === file.sha256)) {
          // 既に同じファイルが保存されている
          await files.move(file.storage_key, place.folder, `duplicate_${place.name}`);
          report.duplicates++;
        } else {
          // 下書きの素材に無い（振り分けで写っている人を付けなかった画像など）。保存先には残さず、
          // 仮置きのファイルをごみ箱に移す（設計書 決定記録 0037・0048）
          await files.trash(file.storage_key);
          report.unselected = (report.unselected ?? 0) + 1;
        }
        continue;
      }
      const place = finalLocation({
        channelKind: intake.kind,
        channelKey: intake.key,
        externalId: intake.external_id,
        publishedAt: post.published_at,
        publishedDate: post.published_date,
        capturedAt: intake.captured_at,
        position: asset.position ?? 1,
        extension: extensionOf(file.name, file.content_type),
      });
      const moved = await files.move(file.storage_key, place.folder, place.name);
      await db
        .insertInto("asset_files")
        .values({
          asset_id: asset.id,
          variant: "original",
          provider: files.provider,
          storage_key: moved.key,
          sha256: file.sha256,
          byte_size: file.size,
          verified_at: new Date(),
          classification: asset.classification,
        })
        .execute();
      asset.has_original = true;
      report.stored++;
    } catch (e) {
      report.failed.push({
        storage_key: file.storage_key,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return report;
}

/**
 * 承認済みの投稿のファイルの保存をやり直す。その投稿になった承認済みの下書き（経路ごと）について、
 * 承認の後と同じ処理をもう一度行う。保存済みのものはそのまま。残りの「原本の無い素材」の数を返す
 */
export async function retryPostFiles(
  db: Database,
  files: FileStore,
  postId: string,
): Promise<FileReport & { missing: number }> {
  const post = await db
    .selectFrom("posts")
    .select(["channel_id", "external_id"])
    .where("id", "=", postId)
    .executeTakeFirst();
  if (!post) throw new HTTPException(404, { message: "投稿が見つかりません" });
  const intakes = await db
    .selectFrom("intake_items")
    .select("id")
    .where("channel_id", "=", post.channel_id)
    .where("external_id", "=", post.external_id)
    .where("state", "=", "approved")
    .orderBy("reviewed_at")
    .execute();
  const total: FileReport = { stored: 0, duplicates: 0, failed: [] };
  for (const intake of intakes) {
    const r = await finalizeApprovedFiles(db, files, intake.id, postId);
    total.stored += r.stored;
    total.duplicates += r.duplicates;
    if (r.unselected) total.unselected = (total.unselected ?? 0) + r.unselected;
    total.failed.push(...r.failed);
  }
  return { ...total, missing: await missingOriginals(db, postId) };
}

/** 投稿の素材のうち、原本を保存するはずなのに原本の記録が無いものの数（データ品質の検査と同じ条件） */
export async function missingOriginals(db: Database, postId: string): Promise<number> {
  const row = await db
    .selectFrom("assets as a")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("a.post_id", "=", postId)
    .where("a.file_policy", "=", "stored")
    .where("a.media_type", "<>", "text")
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("asset_files as f")
            .select("f.id")
            .whereRef("f.asset_id", "=", "a.id")
            .where("f.variant", "=", "original"),
        ),
      ),
    )
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/**
 * 振り分けで「言及なし」にした・却下した下書きの、仮置きのファイルをごみ箱に移す（設計書 決定記録 0021・0048）。
 * 仮置きの場所に無いものには触らない
 */
export async function removeStagedFiles(
  files: FileStore,
  stagedFiles: unknown,
): Promise<FileReport> {
  const report: FileReport = { stored: 0, duplicates: 0, failed: [] };
  for (const file of stagedFilesOf(stagedFiles, files.provider)) {
    try {
      if (!(await isStaged(files, file.storage_key))) {
        report.failed.push({ storage_key: file.storage_key, error: NOT_STAGED });
        continue;
      }
      await files.trash(file.storage_key);
    } catch (e) {
      report.failed.push({
        storage_key: file.storage_key,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return report;
}

/**
 * 承認を取り消した後: 承認で保存したファイルを、下書きの仮置きの場所へ戻す（設計書 決定記録 0075）。
 * 下書きのファイル（staged_files）に対応する原本・表紙はその名前で戻し、staged_files の場所を戻した先に直す。
 * 重複として却下の場所へ移したものも戻す。下書きのファイルに無いもの（後から作った派生のファイル）は、
 * 却下の場所（_rejected/removed）へ移す。戻せなかったものは結果に返す（取り消しは取り消さない）
 */
export async function restageUndoneFiles(
  db: Database,
  files: FileStore,
  intakeId: string,
  undone: UndoneFile[],
): Promise<{ restaged: number; failed: { storage_key: string; error: string }[] }> {
  const report = { restaged: 0, failed: [] as { storage_key: string; error: string }[] };
  const intake = await db
    .selectFrom("intake_items")
    .select(["staged_files", "route"])
    .where("id", "=", intakeId)
    .executeTakeFirstOrThrow();
  const raw: unknown[] = Array.isArray(intake.staged_files) ? [...intake.staged_files] : [];
  const mine = undone.filter((f) => f.provider === files.provider);
  const used = new Set<UndoneFile>();
  let changed = false;

  for (const [i, value] of raw.entries()) {
    const parsed = stagedFileSchema.safeParse(value);
    if (!parsed.success || parsed.data.provider !== files.provider) continue;
    const file = parsed.data;
    const stored = mine.find(
      (f) =>
        !used.has(f) &&
        f.sha256 === file.sha256 &&
        (f.variant === "original" || f.variant === "preview"),
    );
    if (stored) used.add(stored);
    const key = stored?.storage_key ?? file.storage_key;
    try {
      if (await isStaged(files, key, intake.route)) continue;
      if (!stored && !(await files.locate(key))) {
        // 承認で素材にしなかった画像はごみ箱に移している。ごみ箱にあれば戻す（決定記録 0089）。
        // ごみ箱の期限を過ぎて消えたものは戻せない
        if (!(await files.untrash?.(key))) continue;
        if (await isStaged(files, key, intake.route)) {
          report.restaged++;
          continue;
        }
      }
      const moved = await files.move(key, [STAGING, safeSegment(intake.route)], file.staged_name);
      if (moved.key !== file.storage_key) {
        raw[i] = { ...file, storage_key: moved.key };
        changed = true;
      }
      report.restaged++;
    } catch (e) {
      // 選ばなかった画像としてごみ箱へ移したものなどは戻せないことがある
      if (stored) {
        report.failed.push({ storage_key: key, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  if (changed) {
    await db
      .updateTable("intake_items")
      .set({ staged_files: JSON.stringify(raw) })
      .where("id", "=", intakeId)
      .execute();
  }
  for (const f of mine.filter((m) => !used.has(m))) {
    try {
      const place = rejectedLocation("removed", `${f.asset_id}_${f.variant}`);
      await files.move(f.storage_key, place.folder, place.name);
    } catch (e) {
      report.failed.push({
        storage_key: f.storage_key,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return report;
}

/** 下書きの素材の形（承認で外した画像を戻すときに足す分） */
interface RestoredAsset {
  ref: string;
  media_type: "image" | "video";
  sha256: string;
  byte_size: number;
  mime_type: string;
  original_filename: string;
}

/** 下書きの素材が指していない、仮置きの画像・動画のファイル（承認で素材にしなかったもの） */
export function droppedImageFiles(draft: unknown, staged: StagedFile[]): StagedFile[] {
  const assets = ((draft as { assets?: unknown } | null)?.assets ?? []) as {
    sha256?: unknown;
    attributes?: { poster_sha256?: unknown };
  }[];
  const used = new Set<unknown>(assets.flatMap((a) => [a.sha256, a.attributes?.poster_sha256]));
  return staged.filter((f) => /^(image|video)\//.test(f.content_type ?? "") && !used.has(f.sha256));
}

/**
 * 承認で素材にしなかった画像・動画を、下書きに戻す（承認待ち・保留の下書き。設計書 決定記録 0089）。
 * 仮置きのファイルのうち下書きの素材が指していないものを、ごみ箱から仮置きの場所へ戻し、ファイルの情報
 * （名前・形式・大きさ）から素材を足す。ごみ箱からも消えたものは戻せない（missing に数える）。
 * 写っている人などの印は戻らないので、承認の画面で付け直す
 */
export async function restoreDroppedImages(
  db: Database,
  files: FileStore,
  intakeId: string,
): Promise<{ restored: number; missing: number }> {
  const intake = await db
    .selectFrom("intake_items")
    .select(["draft", "staged_files", "route", "state", "captured_at"])
    .where("id", "=", intakeId)
    .executeTakeFirst();
  if (!intake) throw new HTTPException(404, { message: "見つかりません" });
  if (intake.state !== "pending" && intake.state !== "on_hold") {
    throw new HTTPException(409, { message: "承認待ち・保留の下書きだけ戻せます" });
  }
  const staged = stagedFilesOf(intake.staged_files, files.provider);
  const dropped = droppedImageFiles(intake.draft, staged);
  const assets = ((intake.draft as { assets?: { ref?: unknown }[] }).assets ?? []).map((a) =>
    String(a.ref),
  );
  const restored: RestoredAsset[] = [];
  let missing = 0;
  let next = 1;
  const refOf = (type: "image" | "video") => {
    while (assets.includes(`${type}-${next}`) || restored.some((r) => r.ref === `${type}-${next}`))
      next++;
    return `${type}-${next}`;
  };
  for (const file of dropped) {
    let here = await isStaged(files, file.storage_key, intake.route);
    if (!here && !(await files.locate(file.storage_key))) {
      here =
        (await files.untrash?.(file.storage_key)) === true &&
        (await isStaged(files, file.storage_key, intake.route));
    }
    if (!here) {
      missing++;
      continue;
    }
    const mime = file.content_type ?? "application/octet-stream";
    const type = mime.startsWith("video/") ? "video" : "image";
    restored.push({
      ref: refOf(type),
      media_type: type,
      sha256: file.sha256,
      byte_size: file.size,
      mime_type: mime,
      original_filename: file.name,
    });
  }
  if (restored.length > 0) {
    // 戻している間に置き換わった下書きには足さない
    await db
      .updateTable("intake_items")
      .set({
        draft: sql`jsonb_set(draft, '{assets}',
          coalesce(draft -> 'assets', '[]'::jsonb) || ${JSON.stringify(restored)}::jsonb)`,
      })
      .where("id", "=", intakeId)
      .where("captured_at", "=", intake.captured_at)
      .where("state", "in", ["pending", "on_hold"])
      .execute();
  }
  return { restored: restored.length, missing };
}
