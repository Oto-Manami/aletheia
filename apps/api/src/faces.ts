// 顔認識の候補（設計書 決定記録 0085・0087・0100）
//
// | メソッド | パス                | 内容                                                                     |
// |----------|---------------------|--------------------------------------------------------------------------|
// | GET      | /faces/queue        | まだ調べていない、保存済みの画像（ワーカー。?model= 必須・?untagged=1） |
// | POST     | /faces/detections   | 画像ごとの顔と候補を書き込む（ワーカー）                                 |
// | GET      | /faces/review       | 確かめていない顔（作業者・運営者。?entity_id= でその人が候補の顔だけ）   |
// | POST     | /faces/decide       | 顔ごとに「この人」（accept）・「違う」（reject）を決める（作業者・運営者） |
// | GET      | /faces/stats        | 人ごとの確かめた結果と、取り違えた組（作業者・運営者）                   |
// | GET      | /faces/decided      | 判定済みの顔（確かめた新しい順。誰が・いつ。作業者・運営者）             |
// | POST     | /faces/:id/undo     | 判定を取り消し、確かめていない顔に戻す（作業者・運営者）                 |
// | GET      | /faces/labels       | 確かめた顔の枠と、決めた人（ワーカーが参照を育てる・答え合わせに使う）   |
// | POST     | /faces/learning-runs | 参照を育てるのを試した結果を書き込む（ワーカー）                        |
// | GET      | /faces/learning-runs | 試した結果（新しい順）と、確かめた顔の今の数（作業者・運営者）          |
//
// - 画像はファイルの中身（SHA-256）で指す。ワーカーはサーバーのファイルの控えから同じ中身の画像を読む
// - 顔の特徴量は受け取らない・持たない。候補の人は名前（label）で受け取り、人物に引き当てる
// - 採用すると、その中身の素材すべてから人物へ appears の紐付けを作る（出どころ ai。候補の 1 位で
//   ない人を選んだときは、人が選んだので human）。却下は「却下した提案」として紐付けに残す
// - 参照を育てて版が変わったら（モデルの名前が変わる）、ワーカーが画像を調べ直す。書き込むと、その画像の
//   確かめていない顔は新しい結果に置き換わる。人が確かめた顔は残し、同じ所の顔は二度出さない（決定記録 0093）

import type { Database } from "@aletheia/db/client";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { sql } from "kysely";
import { z } from "zod";
import { type AuthEnv, assertAdmin, assertWorker } from "./auth.ts";
import { inTransaction, userIdOf } from "./events.ts";

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "sha256 は 16 進 64 桁です");
const model = z.string().trim().min(1).max(200);
const pixel = z.number().finite().min(0).max(100_000);

const detectionsBody = z.object({
  model,
  images: z
    .array(
      z.object({
        sha256,
        width: z.number().int().positive().max(100_000).optional(),
        height: z.number().int().positive().max(100_000).optional(),
        // 候補にする顔だけ。空なら「調べたが候補にする顔が無かった」
        faces: z
          .array(
            z.object({
              bbox: z.tuple([pixel, pixel, pixel, pixel]),
              det_score: z.number().min(0).max(1).optional(),
              candidates: z
                .array(
                  z.object({
                    label: z.string().trim().min(1).max(200),
                    score: z.number().min(-1).max(1),
                  }),
                )
                .min(1)
                .max(10),
            }),
          )
          .max(50),
      }),
    )
    .min(1)
    .max(200),
});

const decideBody = z.object({
  items: z
    .array(
      z.object({
        id: z.uuid(),
        decision: z.enum(["accept", "reject"]),
        // accept のとき、選んだ人（省けば候補の 1 位）
        entity_id: z.uuid().optional(),
      }),
    )
    .min(1)
    .max(200),
});

const faceCount = z.number().int().min(0).max(10_000_000);
const learningScore = z.object({
  hits: faceCount,
  wrong: faceCount,
  missed: faceCount,
  found: faceCount,
});
const perStage = z.object({ official: faceCount, current: faceCount, candidate: faceCount });

/** 参照を育てるのを試した結果（数だけ。決定記録 0100） */
const learningRunBody = z.object({
  tried_at: z.iso.datetime({ offset: true }),
  model,
  threshold: z.number().min(-1).max(1),
  version_before: z.string().trim().min(1).max(100).nullable(),
  version_after: z.string().trim().min(1).max(100).nullable(),
  adopted: z.boolean(),
  method: z.enum(["official", "references", "negatives", "both"]).nullable(),
  judged: faceCount,
  next_after: z.number().int().positive().max(100_000),
  holdout_faces: faceCount,
  tagged_people: faceCount,
  results: z.object({
    official: learningScore,
    current: learningScore,
    candidate: learningScore,
  }),
  people: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(200),
        references: faceCount,
        negatives: faceCount,
        faces: faceCount,
        hits: perStage,
        wrong: perStage,
        tagged: faceCount,
        found: perStage,
      }),
    )
    .max(500),
});

/** 試した結果を返す数 */
const LEARNING_RUNS = 20;

export interface Candidate {
  entity_id: string | null;
  label: string;
  score: number;
}

/** 名前の空白を除く（参照画像のフォルダの名前と、人物の正式名を突き合わせる） */
export function compactName(name: string): string {
  return name.normalize("NFKC").replace(/\s+/g, "");
}

/** 人物（統合済みでないもの）を、空白を除いた正式名で引けるようにする */
export async function personsByName(db: Database): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom("entities")
    .select(["id", "canonical_name"])
    .where("type", "=", "person")
    .where("merged_into", "is", null)
    .execute();
  const map = new Map<string, string>();
  for (const r of rows) map.set(compactName(r.canonical_name), r.id);
  return map;
}

function parseCandidates(value: unknown): Candidate[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((v) => {
    if (typeof v !== "object" || v === null) return [];
    const c = v as Record<string, unknown>;
    if (typeof c.label !== "string" || typeof c.score !== "number") return [];
    return [
      {
        entity_id: typeof c.entity_id === "string" ? c.entity_id : null,
        label: c.label,
        score: c.score,
      },
    ];
  });
}

type Box = [number, number, number, number];

/** 2 つの枠の重なり（共通部分 ÷ 合わせた面積） */
export function overlap(a: Box, b: Box): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  const area = (r: Box) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
  return inter / (area(a) + area(b) - inter);
}

/** これ以上重なる顔は、同じ顔とみなす */
const SAME_FACE = 0.5;

function badRequest(message: string): never {
  throw new HTTPException(400, { message });
}

/**
 * その顔の画像を、原本を保存している素材がある（f は face_detections）。確かめていない顔を数える・並べる
 * ときは、必ずこれも条件に入れる（数と一覧が食い違わないように）
 */
const storedImageExists = sql`exists (
  select 1 from public.assets a
  where a.sha256 = f.image_sha256 and a.file_policy = 'stored'
)`;

/** 確かめていない顔の数（メニューとダッシュボードの「やること」に出す。#222） */
export async function countPendingFaces(db: Database): Promise<number> {
  const { count } = await db
    .selectFrom("face_detections as f")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("f.state", "=", "pending")
    .where(sql<boolean>`${storedImageExists}`)
    .executeTakeFirstOrThrow();
  return Number(count);
}

const FACE_COLUMNS = [
  "f.id",
  "f.image_sha256",
  "f.model",
  "f.face_index",
  "f.bbox_left",
  "f.bbox_top",
  "f.bbox_right",
  "f.bbox_bottom",
  "f.image_width",
  "f.image_height",
  "f.candidates",
] as const;

interface FaceRow {
  id: string;
  image_sha256: string;
  model: string;
  face_index: number;
  bbox_left: number | null;
  bbox_top: number | null;
  bbox_right: number | null;
  bbox_bottom: number | null;
  image_width: number | null;
  image_height: number | null;
  candidates: unknown;
}

/**
 * 確かめると精度に効く顔を先にする点数の決め方（決定記録 0100）。類似度はコサイン類似度
 *
 * - 取り違えやすさ（0〜1）: 候補の 1 位と 2 位が近いほど高い。1 位の類似度が低いものは、知らない人の
 *   ことが多いので控えめにする
 * - 参照の足りなさ（0〜1）: 1 位の人の、確かめて採用した顔が少ないほど高い
 * - 参照に足せない小さい顔・参照とほとんど同じ顔は、後ろに回す
 */
const PRIORITY = {
  /** 1 位と 2 位の差がこれ以上なら、取り違えやすさは 0 */
  margin: 0.15,
  /** 1 位の類似度がこの間で、取り違えやすさを 0 倍から 1 倍にする */
  lowScore: 0.25,
  sureScore: 0.4,
  /** 採用した顔がこの数で、参照は足りているとみなす（ワーカーが 1 人に足す上限と同じ） */
  enough: 20,
  /** 短い辺がこれ未満の顔（画素）は、参照に足せない（ワーカーと同じ） */
  smallFace: 40,
  /** 参照とこれ以上似ている顔は、参照に足しても変わらない（ワーカーと同じ） */
  sameAsReference: 0.85,
} as const;

/** 「確かめる」で、無作為に選んだ顔を混ぜる割合（この数に 1 件） */
const RANDOM_EVERY = 5;

type ReviewReason = "close" | "few" | "random";

/**
 * 確かめていない顔を、確かめると精度に効く順に。人を絞らないときは 5 件に 1 件を無作為に混ぜる
 * （難しい顔だけを確かめると、ワーカーの答え合わせの顔も難しいものに偏るため）
 */
async function pendingFaces(
  db: Database,
  entityId: string | null,
  limit: number,
): Promise<{ face: FaceRow; reasons: ReviewReason[] }[]> {
  const { rows } = await sql<
    FaceRow & { close: boolean; few: boolean; random: boolean; useful: boolean }
  >`
    with known as (
      select chosen_entity_id::text as entity_id, count(*)::int as n
      from public.face_detections where state = 'accepted' group by 1
    ), pending as (
      select f.*,
        coalesce((f.candidates -> 0 ->> 'score')::float8, 0) as first_score,
        coalesce((f.candidates -> 1 ->> 'score')::float8, 0) as second_score,
        least(f.bbox_right - f.bbox_left, f.bbox_bottom - f.bbox_top) as size,
        -- 人物に引き当たらない名前には、参照を足しようがない
        case when f.candidates -> 0 ->> 'entity_id' is null then ${PRIORITY.enough}::int
          else coalesce(k.n, 0) end as known,
        ${entityId}::uuid is null
          and mod(abs(hashtext(f.id::text)::bigint), ${RANDOM_EVERY}::int) = 0 as random
      from public.face_detections f
      left join known k on k.entity_id = f.candidates -> 0 ->> 'entity_id'
      -- 原本を保存している素材がある画像だけ（承認の前の下書きの画像は承認の画面で扱う。決定記録 0087。
      -- 記録だけの素材にしか無い画像は、同じ画像を保存している方で確かめる）
      where f.state = 'pending' and ${storedImageExists}
        and (${entityId}::text is null or f.candidates -> 0 ->> 'entity_id' = ${entityId}::text)
    ), scored as (
      select p.*,
        greatest(0, 1 - (first_score - second_score) / ${PRIORITY.margin}::float8)
          * least(1, greatest(0, (first_score - ${PRIORITY.lowScore}::float8)
              / ${PRIORITY.sureScore - PRIORITY.lowScore}::float8)) as closeness,
        greatest(0, 1 - known / ${PRIORITY.enough}::float8) as need,
        size >= ${PRIORITY.smallFace}::int
          and first_score < ${PRIORITY.sameAsReference}::float8 as useful
      from pending p
    ), ranked as (
      select s.*, row_number() over (
        partition by random
        order by case when random then 0
            else closeness + need - case when useful then 0 else 1 end end desc,
          case when random then md5(id::text) end, created_at desc, id
      ) as n
      from scored s
    )
    select id, image_sha256, model, face_index, bbox_left, bbox_top, bbox_right, bbox_bottom,
      image_width, image_height, candidates, random, useful,
      closeness >= 0.5 as close, need >= 0.5 as few
    from ranked
    -- 無作為の n 件目は 5n 番目に、ほかはその間に並べる
    order by case when random then n * ${RANDOM_EVERY}::int
      else n + (n - 1) / ${RANDOM_EVERY - 1}::int end
    limit ${limit}
  `.execute(db);
  return rows.map(({ close, few, random, useful, ...face }) => ({
    face,
    reasons: random
      ? ["random"]
      : useful
        ? [...(close ? (["close"] as const) : []), ...(few ? (["few"] as const) : [])]
        : [],
  }));
}

/** 顔に、同じ中身の素材と、その画像に既に付いている「写っている人」を添える */
async function describeFaces(db: Database, faces: FaceRow[]) {
  const shas = [...new Set(faces.map((f) => f.image_sha256))];
  const assets = shas.length
    ? await db
        .selectFrom("assets as a")
        .leftJoin("posts as p", "p.id", "a.post_id")
        .select([
          "a.id",
          "a.sha256",
          "a.post_id",
          sql<string | null>`public.display_title(p)`.as("post_title"),
        ])
        .where("a.sha256", "in", shas)
        // 原本を保存している素材を先に（画面はいちばん前の素材の画像を出す）
        .orderBy(sql`a.file_policy = 'stored'`, "desc")
        .orderBy("a.created_at")
        .execute()
    : [];
  const assetIds = assets.map((a) => a.id);
  const tagged = assetIds.length
    ? await db
        .selectFrom("links")
        .select(["from_id", "to_id"])
        .where("from_type", "=", "asset")
        .where("from_id", "in", assetIds)
        .where("to_type", "=", "entity")
        .where("role", "=", "appears")
        .where("review_state", "=", "accepted")
        .execute()
    : [];
  return faces.map((f) => {
    const mine = assets.filter((a) => a.sha256 === f.image_sha256);
    const ids = new Set(mine.map((a) => a.id));
    return {
      id: f.id,
      sha256: f.image_sha256,
      model: f.model,
      face_index: f.face_index,
      bbox: [f.bbox_left, f.bbox_top, f.bbox_right, f.bbox_bottom],
      width: f.image_width,
      height: f.image_height,
      candidates: parseCandidates(f.candidates),
      assets: mine.map((a) => ({ id: a.id, post_id: a.post_id, post_title: a.post_title })),
      // その画像に既に付いている「写っている人」
      tagged: [...new Set(tagged.filter((t) => ids.has(t.from_id)).map((t) => t.to_id))],
    };
  });
}

export function registerFaceRoutes(app: Hono<AuthEnv>, db: Database) {
  /** まだ調べていない保存済みの画像（中身ごとに 1 つ。新しい順） */
  app.get("/faces/queue", async (c) => {
    assertAdmin(c.get("actor"));
    const m = model.safeParse(c.req.query("model"));
    if (!m.success) badRequest("model を指定してください");
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50) || 50, 1), 500);
    const untagged = c.req.query("untagged") === "1";
    const { rows } = await sql<{ sha256: string; width: number | null; height: number | null }>`
      select a.sha256, max(a.width) as width, max(a.height) as height
      from public.assets a
      where a.media_type = 'image'
        and a.sha256 is not null
        and a.status = 'organized'
        -- 記録だけの素材（同じ画像を別の素材が保存している）は、保存している方を調べる
        and a.file_policy = 'stored'
        and not exists (
          select 1 from public.face_detections f
          where f.image_sha256 = a.sha256 and f.model = ${m.data}
        )
        and (not ${untagged} or not exists (
          select 1 from public.links l
          join public.entities e on e.id = l.to_id and e.type = 'person'
          join public.assets s on s.id = l.from_id and s.sha256 = a.sha256
          where l.from_type = 'asset' and l.to_type = 'entity'
            and l.role = 'appears' and l.review_state = 'accepted'
        ))
      group by a.sha256
      order by max(a.created_at) desc
      limit ${limit}
    `.execute(db);
    return c.json({ items: rows });
  });

  /**
   * 画像ごとの顔と候補を書き込む。その画像の確かめていない顔（前の版の結果を含む）は、この結果に置き換える。
   * 人が確かめた顔は残し、それと重なる顔は書かない
   */
  app.post("/faces/detections", async (c) => {
    const actor = c.get("actor");
    assertAdmin(actor);
    const body = detectionsBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) badRequest(body.error.issues[0]?.message ?? "形が正しくありません");
    const persons = await personsByName(db);
    const unknown = new Set<string>();
    let faces = 0;
    let alreadyDecided = 0;
    await inTransaction(db, userIdOf(actor), async (trx) => {
      for (const image of body.data.images) {
        await trx
          .deleteFrom("face_detections")
          .where("image_sha256", "=", image.sha256)
          .where("state", "in", ["pending", "none"])
          .execute();
        const decided = await trx
          .selectFrom("face_detections")
          .select(["model", "face_index", "bbox_left", "bbox_top", "bbox_right", "bbox_bottom"])
          .where("image_sha256", "=", image.sha256)
          .execute();
        const decidedBoxes = decided.flatMap((d) =>
          d.bbox_left === null ||
          d.bbox_top === null ||
          d.bbox_right === null ||
          d.bbox_bottom === null
            ? []
            : [[d.bbox_left, d.bbox_top, d.bbox_right, d.bbox_bottom] as Box],
        );
        // 同じモデルの、確かめた顔の番号は空ける
        const used = new Set(
          decided.filter((d) => d.model === body.data.model).map((d) => d.face_index),
        );
        let next = 0;
        const freeIndex = () => {
          while (used.has(next)) next++;
          used.add(next);
          return next;
        };
        const fresh = image.faces
          .map((f) => ({ ...f, bbox: f.bbox.map((v) => Math.round(v)) as Box }))
          .filter((f) => {
            const known = decidedBoxes.some((b) => overlap(b, f.bbox) >= SAME_FACE);
            if (known) alreadyDecided++;
            return !known;
          });
        const rows =
          fresh.length === 0
            ? // 調べた印（候補にする顔が無い・あっても確かめた顔だけ）
              [
                {
                  state: "none",
                  bbox: null,
                  det_score: null,
                  candidates: [] as Candidate[],
                },
              ]
            : fresh.map((f) => ({
                state: "pending",
                bbox: f.bbox,
                det_score: f.det_score ?? null,
                candidates: [...f.candidates]
                  .sort((a, b) => b.score - a.score)
                  .map((cand) => {
                    const id = persons.get(compactName(cand.label)) ?? null;
                    if (!id) unknown.add(cand.label);
                    return { entity_id: id, label: cand.label, score: cand.score };
                  }),
              }));
        for (const r of rows) {
          await trx
            .insertInto("face_detections")
            .values({
              image_sha256: image.sha256,
              model: body.data.model,
              face_index: freeIndex(),
              bbox_left: r.bbox?.[0] ?? null,
              bbox_top: r.bbox?.[1] ?? null,
              bbox_right: r.bbox?.[2] ?? null,
              bbox_bottom: r.bbox?.[3] ?? null,
              image_width: image.width ?? null,
              image_height: image.height ?? null,
              det_score: r.det_score,
              candidates: JSON.stringify(r.candidates),
              state: r.state,
            })
            .execute();
          if (r.state === "pending") faces++;
        }
      }
    });
    return c.json({
      ok: true,
      faces,
      already_decided: alreadyDecided,
      unknown_labels: [...unknown].sort(),
    });
  });

  /**
   * 確かめた顔（採用・却下）の枠と、決めた人。ワーカーが参照を育て、答え合わせに使う（決定記録 0093）。
   * ID の順。?after= に前の頁の next を渡すと続き
   */
  app.get("/faces/labels", async (c) => {
    assertAdmin(c.get("actor"));
    const after = c.req.query("after");
    const afterId = after ? z.uuid().safeParse(after) : null;
    if (afterId && !afterId.success) badRequest("after が正しくありません");
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 500) || 500, 1), 1000);
    let q = db
      .selectFrom("face_detections as f")
      .leftJoin("entities as e", "e.id", "f.chosen_entity_id")
      .select([
        "f.id",
        "f.image_sha256",
        "f.model",
        "f.bbox_left",
        "f.bbox_top",
        "f.bbox_right",
        "f.bbox_bottom",
        "f.state",
        "e.canonical_name as chosen_name",
        sql<string | null>`f.candidates -> 0 ->> 'label'`.as("top_label"),
      ])
      .where("f.state", "in", ["accepted", "rejected"]);
    if (afterId?.success) q = q.where("f.id", ">", afterId.data);
    const rows = await q.orderBy("f.id").limit(limit).execute();
    return c.json({
      items: rows.map((r) => ({
        id: r.id,
        sha256: r.image_sha256,
        model: r.model,
        bbox: [r.bbox_left, r.bbox_top, r.bbox_right, r.bbox_bottom],
        state: r.state,
        chosen: r.chosen_name,
        top_label: r.top_label,
      })),
      next: rows.length === limit ? (rows.at(-1)?.id ?? null) : null,
    });
  });

  /**
   * 参照を育てるのを試した結果を書き込む（ワーカー）。同じ結果（試した日時とモデル）を送り直しても
   * 増えない
   */
  app.post("/faces/learning-runs", async (c) => {
    assertAdmin(c.get("actor"));
    const body = learningRunBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      throw new HTTPException(400, { message: "形が正しくありません", cause: body.error.issues });
    }
    const { results, people, ...rest } = body.data;
    const persons = await personsByName(db);
    const row = await db
      .insertInto("face_learning_runs")
      .values({
        ...rest,
        results: JSON.stringify(results),
        people: JSON.stringify(
          people.map((p) => ({ ...p, entity_id: persons.get(compactName(p.label)) ?? null })),
        ),
      })
      .onConflict((oc) => oc.columns(["tried_at", "model"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    return c.json({ created: row !== undefined }, row ? 201 : 200);
  });

  /** 試した結果（新しい順）と、確かめた顔の今の数（次に試すまであと何件かを出すため） */
  app.get("/faces/learning-runs", async (c) => {
    assertWorker(c.get("actor"));
    const [runs, judged] = await Promise.all([
      db
        .selectFrom("face_learning_runs")
        .select([
          "id",
          "tried_at",
          "version_before",
          "version_after",
          "adopted",
          "method",
          "judged",
          "next_after",
          "holdout_faces",
          "tagged_people",
          "results",
          "people",
        ])
        .orderBy("tried_at", "desc")
        .limit(LEARNING_RUNS)
        .execute(),
      db
        .selectFrom("face_detections")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("state", "in", ["accepted", "rejected"])
        .executeTakeFirstOrThrow(),
    ]);
    return c.json({ judged: Number(judged.n), items: runs });
  });

  /** 確かめていない顔（精度に効く順。決定記録 0100）。?entity_id= でその人が 1 位の候補の顔だけ */
  app.get("/faces/review", async (c) => {
    assertWorker(c.get("actor"));
    const entity = c.req.query("entity_id");
    const entityId = entity ? z.uuid().safeParse(entity) : null;
    if (entityId && !entityId.success) badRequest("entity_id が正しくありません");
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 60) || 60, 1), 200);
    const faces = await pendingFaces(db, entityId?.success ? entityId.data : null, limit);
    const reasons = new Map(faces.map((f) => [f.face.id, f.reasons]));
    const items = await describeFaces(
      db,
      faces.map((f) => f.face),
    );
    return c.json({
      total_pending: await countPendingFaces(db),
      // なぜ先に出したか（close 取り違えやすい・few 参照が少ない・random 無作為）
      items: items.map((i) => ({ ...i, reasons: reasons.get(i.id) ?? [] })),
    });
  });

  /**
   * 判定済みの顔（確かめた新しい順）。?entity_id= でその人に決めた顔・その人が候補の 1 位だった顔、
   * ?state=accepted|rejected で絞る。?before= に前の頁の最後の reviewed_at を渡すと続き
   */
  app.get("/faces/decided", async (c) => {
    assertWorker(c.get("actor"));
    const entity = c.req.query("entity_id");
    const entityId = entity ? z.uuid().safeParse(entity) : null;
    if (entityId && !entityId.success) badRequest("entity_id が正しくありません");
    const state = c.req.query("state");
    if (state && state !== "accepted" && state !== "rejected") {
      badRequest("state は accepted か rejected です");
    }
    const before = c.req.query("before");
    const beforeAt = before ? z.iso.datetime({ offset: true }).safeParse(before) : null;
    if (beforeAt && !beforeAt.success) badRequest("before が正しくありません");
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 60) || 60, 1), 200);
    let q = db
      .selectFrom("face_detections as f")
      .leftJoin("entities as e", "e.id", "f.chosen_entity_id")
      .select([
        ...FACE_COLUMNS,
        "f.state",
        "f.chosen_entity_id",
        "e.canonical_name as chosen_name",
        "f.reviewed_at",
        sql<string | null>`(
          select p.display_name from app.user_profiles p
          join auth.identities a on a.provider = 'discord' and a.provider_id = p.discord_user_id
          where a.user_id = f.reviewed_by
          limit 1
        )`.as("reviewed_by_name"),
      ])
      .where("f.state", "in", state ? [state] : ["accepted", "rejected"]);
    if (entityId?.success) {
      q = q.where((eb) =>
        eb.or([
          eb("f.chosen_entity_id", "=", entityId.data),
          sql<boolean>`f.candidates -> 0 ->> 'entity_id' = ${entityId.data}`,
        ]),
      );
    }
    if (beforeAt?.success) q = q.where("f.reviewed_at", "<", new Date(beforeAt.data));
    const faces = await q.orderBy("f.reviewed_at", "desc").orderBy("f.id").limit(limit).execute();
    const described = await describeFaces(db, faces);
    return c.json({
      items: faces.map((f, i) => ({
        ...described[i],
        state: f.state,
        chosen: f.chosen_entity_id ? { entity_id: f.chosen_entity_id, name: f.chosen_name } : null,
        reviewed_at: f.reviewed_at,
        reviewed_by_name: f.reviewed_by_name,
      })),
    });
  });

  /** 判定を取り消し、まだ確かめていない顔に戻す。その判定で作った紐付け（採用・却下した提案）も消す */
  app.post("/faces/:id/undo", async (c) => {
    const actor = c.get("actor");
    assertWorker(actor);
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) badRequest("id が正しくありません");
    const done = await inTransaction(db, userIdOf(actor), async (trx) => {
      const face = await trx
        .selectFrom("face_detections")
        .select(["id", "image_sha256", "state"])
        .where("id", "=", id.data)
        .forUpdate()
        .executeTakeFirst();
      if (!face) throw new HTTPException(404, { message: "見つかりません" });
      if (face.state !== "accepted" && face.state !== "rejected") return false;
      await trx
        .deleteFrom("links")
        .where("from_type", "=", "asset")
        .where("role", "=", "appears")
        .where("to_type", "=", "entity")
        .where(sql<boolean>`evidence ->> 'face_detection_id' = ${face.id}`)
        .where("from_id", "in", (eb) =>
          eb.selectFrom("assets").select("id").where("sha256", "=", face.image_sha256),
        )
        .execute();
      await trx
        .updateTable("face_detections")
        .set({ state: "pending", chosen_entity_id: null, reviewed_by: null, reviewed_at: null })
        .where("id", "=", face.id)
        .execute();
      return true;
    });
    if (!done) badRequest("まだ確かめていない顔です");
    return c.json({ ok: true });
  });

  /** 顔ごとに決める。採用・却下は紐付け（appears）に残す */
  app.post("/faces/decide", async (c) => {
    const actor = c.get("actor");
    assertWorker(actor);
    const body = decideBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) badRequest(body.error.issues[0]?.message ?? "形が正しくありません");
    const userId = userIdOf(actor);
    const result = await inTransaction(db, userId, async (trx) => {
      let decided = 0;
      const skipped: string[] = [];
      for (const item of body.data.items) {
        const face = await trx
          .selectFrom("face_detections")
          .select(["id", "image_sha256", "model", "candidates", "state"])
          .where("id", "=", item.id)
          .forUpdate()
          .executeTakeFirst();
        if (!face || face.state !== "pending") {
          skipped.push(item.id);
          continue;
        }
        const candidates = parseCandidates(face.candidates);
        const top = candidates[0];
        const chosen = item.decision === "accept" ? (item.entity_id ?? top?.entity_id) : null;
        if (item.decision === "accept") {
          if (!chosen) badRequest("候補の 1 位が人物に引き当たっていません。人を選んでください");
          const person = await trx
            .selectFrom("entities")
            .select("id")
            .where("id", "=", chosen)
            .where("type", "=", "person")
            .where("merged_into", "is", null)
            .executeTakeFirst();
          if (!person) badRequest("選んだ人が見つかりません");
        }
        const target = item.decision === "accept" ? chosen : top?.entity_id;
        const score = candidates.find((cand) => cand.entity_id === target)?.score;
        // 候補にいた人なら AI の提案、候補にいない人を選んだなら人が付けたもの
        const fromAi = target !== null && target !== undefined && score !== undefined;
        const assets = await trx
          .selectFrom("assets")
          .select(["id", "classification"])
          .where("sha256", "=", face.image_sha256)
          .execute();
        if (target) {
          for (const a of assets) {
            const insert = trx.insertInto("links").values({
              from_type: "asset",
              from_id: a.id,
              to_type: "entity",
              to_id: target,
              role: "appears",
              origin: item.decision === "accept" && !fromAi ? "human" : "ai",
              confidence:
                item.decision === "accept" && !fromAi
                  ? 1
                  : Math.min(1, Math.max(0, Number((score ?? 0).toFixed(3)))),
              evidence: JSON.stringify({
                rule: "face_recognition",
                face_detection_id: face.id,
                model: face.model,
                ...(score !== undefined ? { score } : {}),
              }),
              review_state: item.decision === "accept" ? "accepted" : "rejected",
              created_by: userId,
              reviewed_by: userId,
              reviewed_at: new Date(),
              classification: a.classification,
            });
            await (
              item.decision === "accept"
                ? insert.onConflict((oc) =>
                    oc
                      .columns(["from_type", "from_id", "to_type", "to_id", "role"])
                      // 前に却下した提案なら、採用に直す。人が付けたものはそのまま
                      .doUpdateSet((eb) => ({
                        review_state: "accepted",
                        reviewed_by: userId,
                        reviewed_at: new Date(),
                        // 取り消したときに消せるよう、この判定の根拠に置き換える
                        evidence: eb.ref("excluded.evidence"),
                        origin: eb.ref("excluded.origin"),
                        confidence: eb.ref("excluded.confidence"),
                      }))
                      .where("links.review_state", "=", "rejected"),
                  )
                : insert.onConflict((oc) =>
                    oc.columns(["from_type", "from_id", "to_type", "to_id", "role"]).doNothing(),
                  )
            ).execute();
          }
        }
        await trx
          .updateTable("face_detections")
          .set({
            state: item.decision === "accept" ? "accepted" : "rejected",
            chosen_entity_id: item.decision === "accept" ? chosen : null,
            reviewed_by: userId,
            reviewed_at: new Date(),
          })
          .where("id", "=", face.id)
          .execute();
        decided++;
      }
      return { decided, skipped };
    });
    return c.json({ ok: true, ...result });
  });

  /** 人ごとの結果（候補の 1 位として出た回数と、採用・却下）と、取り違えた組 */
  app.get("/faces/stats", async (c) => {
    assertWorker(c.get("actor"));
    const people = await sql<{
      entity_id: string;
      name: string;
      pending: string;
      accepted: string;
      rejected: string;
      replaced: string;
    }>`
      select e.id as entity_id, e.canonical_name as name,
        -- 「人ごと」の一覧（/faces/review）に出る顔と同じ数え方にする
        count(*) filter (where f.state = 'pending' and ${storedImageExists}) as pending,
        count(*) filter (where f.state = 'accepted' and f.chosen_entity_id = e.id) as accepted,
        count(*) filter (where f.state = 'rejected') as rejected,
        count(*) filter (where f.state = 'accepted' and f.chosen_entity_id <> e.id) as replaced
      from public.face_detections f
      join public.entities e on e.id::text = f.candidates -> 0 ->> 'entity_id'
      where f.state <> 'none'
      group by e.id, e.canonical_name
      order by count(*) desc, e.canonical_name
    `.execute(db);
    const confusions = await sql<{
      top_id: string;
      top_name: string;
      chosen_id: string;
      chosen_name: string;
      n: string;
    }>`
      select t.id as top_id, t.canonical_name as top_name,
        ch.id as chosen_id, ch.canonical_name as chosen_name, count(*) as n
      from public.face_detections f
      join public.entities t on t.id::text = f.candidates -> 0 ->> 'entity_id'
      join public.entities ch on ch.id = f.chosen_entity_id
      where f.state = 'accepted' and f.chosen_entity_id::text <> f.candidates -> 0 ->> 'entity_id'
      group by t.id, t.canonical_name, ch.id, ch.canonical_name
      order by count(*) desc
      limit 30
    `.execute(db);
    return c.json({
      people: people.rows.map((r) => ({
        entity_id: r.entity_id,
        name: r.name,
        pending: Number(r.pending),
        accepted: Number(r.accepted),
        rejected: Number(r.rejected),
        replaced: Number(r.replaced),
      })),
      confusions: confusions.rows.map((r) => ({
        top: { entity_id: r.top_id, name: r.top_name },
        chosen: { entity_id: r.chosen_id, name: r.chosen_name },
        count: Number(r.n),
      })),
    });
  });
}
