// 作業履歴（設計書 決定記録 0101）
//
// | メソッド | パス             | 内容                                                       |
// |----------|------------------|------------------------------------------------------------|
// | GET      | /work-log        | 誰が・いつ・何をしたかの一覧（作業者・運営者）             |
// | GET      | /work-log/:id    | その作業で変わった行の、前と後（作業者・運営者）           |
//
// - API への書き込みが成功したら 1 行残す。どの道を何として残すかは ACTIONS に書く（書き忘れはテストで見つける）
// - AI は、X-Aletheia-Agent のヘッダーで名乗る。名乗った呼び出しは AI の作業として残り、消す・承認・公開区分の
//   変更など、人だけが行う操作は断る

import { randomUUID } from "node:crypto";
import type { Database } from "@aletheia/db/client";
import { currentWork, runWork } from "@aletheia/db/work";
import type { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { sql } from "kysely";
import { z } from "zod";
import { assertWorker, type AuthEnv } from "./auth.ts";

/** AI が名乗るヘッダー */
export const AGENT_HEADER = "x-aletheia-agent";
const AGENT_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

type TargetType = "event" | "post" | "intake" | "entity";

interface Action {
  action: string;
  label: string;
  /** 道の :id などが指すもの */
  target?: TargetType;
  /** 作ったものを返事の id から読む */
  created?: TargetType;
  /** AI が行ってよいか（決定記録 0101 の線引き） */
  ai: boolean;
}

/** 書き込みの道と、作業の呼び方。null は作業として残さない（調べるだけ・仕組みの内部の処理） */
export const ACTIONS: Record<string, Action | null> = {
  "/events": { action: "event_create", label: "出来事を作った", created: "event", ai: true },
  "/events/:id": { action: "event_edit", label: "出来事を直した", target: "event", ai: true },
  "/events/:id/delete": {
    action: "event_delete",
    label: "出来事を消した",
    target: "event",
    ai: false,
  },
  "/events/:id/materials": {
    action: "material_link",
    label: "投稿を出来事に紐付けた",
    target: "event",
    ai: true,
  },
  "/events/:id/materials/role": {
    action: "material_role",
    label: "出来事の素材の役割を変えた",
    target: "event",
    ai: true,
  },
  "/events/:id/materials/remove": {
    action: "material_unlink",
    label: "投稿を出来事から外した",
    target: "event",
    ai: true,
  },
  "/events/:id/article": {
    action: "article_edit",
    label: "出来事の記事を書いた",
    target: "event",
    ai: true,
  },
  "/events/:id/items": {
    action: "setlist_edit",
    label: "セットリストを直した",
    target: "event",
    ai: true,
  },
  "/event-items/:id/participants": {
    action: "song_participation",
    label: "曲ごとの参加を付けた",
    ai: true,
  },
  "/participation/:event_id": {
    action: "participation",
    label: "本人の出演を付けた",
    target: "event",
    ai: true,
  },
  "/entities": {
    action: "entity_create",
    label: "作品・会場・人物などを作った",
    created: "entity",
    ai: true,
  },
  "/songs/import": { action: "songs_import", label: "楽曲をまとめて入れた", ai: true },
  "/works/:id/episodes": {
    action: "episodes_create",
    label: "作品に回・号を足した",
    target: "entity",
    ai: true,
  },
  "/works/:id/whole": {
    action: "work_whole",
    label: "作品全体の出来事を用意した",
    target: "entity",
    ai: true,
  },
  "/works/:id/regular": {
    action: "work_regular",
    label: "レギュラーの印を変えた",
    target: "entity",
    ai: true,
  },
  "/works/:id/attach": {
    action: "work_attach",
    label: "出来事を作品にまとめた",
    target: "entity",
    ai: true,
  },
  "/work-grouping/skip": {
    action: "work_skip",
    label: "作品にまとめない印を付けた",
    ai: true,
  },
  "/linking/link": { action: "image_link", label: "画像を出来事に紐付けた", ai: true },
  "/linking/unlink": { action: "image_unlink", label: "画像を出来事から外した", ai: true },
  "/linking/unrelated": {
    action: "image_unrelated",
    label: "画像を「関係ない」にした",
    ai: false,
  },
  "/linking/undo": { action: "image_undo", label: "紐付けの判断を取り消した", ai: false },
  "/posts/:id/edit": { action: "post_edit", label: "投稿を直した", target: "post", ai: true },
  "/assets/:id/remove": { action: "asset_remove", label: "素材を外した", ai: false },
  "/duplicates/:id": { action: "duplicate_decide", label: "似た画像を判断した", ai: false },
  "/faces/decide": { action: "face_decide", label: "写っている人を確かめた", ai: false },
  "/faces/:id/undo": { action: "face_undo", label: "顔の判断を取り消した", ai: false },
  "/videos/review": { action: "video_review", label: "動画を見終えた印を変えた", ai: false },
  "/videos/:sha256/decide": { action: "clip_decide", label: "動画の出番を判断した", ai: false },
  "/video-appearances/:id/undo": {
    action: "clip_undo",
    label: "動画の出番の判断を取り消した",
    ai: false,
  },
  "/video-clips/:id": { action: "clip_edit", label: "切り抜きを直した", ai: false },
  "/video-clips/:id/remove": { action: "clip_remove", label: "切り抜きを外した", ai: false },
  "/intake": { action: "intake_create", label: "取り込んだ", created: "intake", ai: true },
  "/intake/redetect": {
    action: "intake_redetect",
    label: "人物の候補を付け直した",
    ai: false,
  },
  "/intake/:id/approve": {
    action: "intake_approve",
    label: "承認した",
    target: "intake",
    ai: false,
  },
  "/intake/:id/reject": {
    action: "intake_reject",
    label: "却下した",
    target: "intake",
    ai: false,
  },
  "/intake/:id/hold": { action: "intake_hold", label: "保留した", target: "intake", ai: false },
  "/intake/:id/undo-approve": {
    action: "intake_undo_approve",
    label: "承認を取り消した",
    target: "intake",
    ai: false,
  },
  "/intake/:id/restore-images": {
    action: "intake_restore_images",
    label: "下書きに画像を戻した",
    target: "intake",
    ai: false,
  },
  "/intake/:id/reopen": {
    action: "intake_reopen",
    label: "却下を取り消した",
    target: "intake",
    ai: false,
  },
  "/intake/:id/keep": {
    action: "intake_keep",
    label: "振り分けで残した",
    target: "intake",
    ai: false,
  },
  "/intake/no-mention": {
    action: "intake_no_mention_bulk",
    label: "まとめて「言及なし」にした",
    ai: false,
  },
  "/intake/:id/no-mention": {
    action: "intake_no_mention",
    label: "「言及なし」にした",
    target: "intake",
    ai: false,
  },
  "/intake/:id/restore": {
    action: "intake_restore",
    label: "「言及なし」を取り消した",
    target: "intake",
    ai: false,
  },
  "/images/lookup": null,
  "/resolve": null,
  "/resolve/sender": null,
  "/intake/known": null,
  "/files/staging": null,
  "/posts/:id/files/retry": null,
  "/faces/detections": null,
  "/faces/learning-runs": null,
  "/video-scans": null,
};

const ACTION_LABELS = new Map(
  Object.values(ACTIONS).flatMap((a) => (a ? [[a.action, a.label] as const] : [])),
);

// 決まった語の道を、:id などの道より先に当てる
const PATTERNS = Object.keys(ACTIONS)
  .sort((a, b) => a.split(":").length - b.split(":").length)
  .map((path) => ({
    path,
    pattern: new RegExp(`^${path.replace(/:[a-z0-9_]+/g, "([^/]+)")}$`),
  }));

function actionOf(path: string): { action: Action | null; param: string | null } | undefined {
  for (const { path: key, pattern } of PATTERNS) {
    const m = pattern.exec(path);
    if (m) return { action: ACTIONS[key] ?? null, param: m[1] ?? null };
  }
  return undefined;
}

const aiForbidden = (what: string) =>
  new HTTPException(403, { message: `${what}は、人だけが行えます（AI の作業としては断ります）` });

/** AI の作業なら断る（道では決まらず、中身を見て決まる操作に使う） */
export function forbidAi(what: string): void {
  if (currentWork()?.agent) throw aiForbidden(what);
}

/** 人が足した紐付け・出演の出どころ。AI の作業なら ai にして、後から見分けられるようにする */
export function originOfWork(): "human" | "ai" {
  return currentWork()?.agent ? "ai" : "human";
}

const isUuid = (v: unknown): v is string => z.uuid().safeParse(v).success;

/** 対象の名前。消した後も分かるように、作業のときに読んで残す */
async function labelOf(db: Database, type: TargetType, id: string): Promise<string | null> {
  const query = {
    event: sql<{ label: string | null }>`select title as label from public.events where id = ${id}`,
    entity: sql<{ label: string | null }>`
      select canonical_name as label from public.entities where id = ${id}`,
    post: sql<{ label: string | null }>`
      select public.display_title(p) as label from public.posts p where p.id = ${id}`,
    intake: sql<{ label: string | null }>`
      select coalesce(nullif(i.draft #>> '{post,title}', ''), ch.name) as label
      from public.intake_items i join public.channels ch on ch.id = i.channel_id
      where i.id = ${id} and i.state not in ('triage', 'discarded')`,
  }[type];
  return (await query.execute(db)).rows[0]?.label ?? null;
}

/** まとめて行った作業の件数（送った中身の、並びの数） */
function countOf(body: unknown): number {
  if (!body || typeof body !== "object") return 1;
  const b = body as Record<string, unknown>;
  for (const key of ["ids", "asset_ids", "event_ids", "sha256s", "episodes", "releases"]) {
    const v = b[key];
    if (Array.isArray(v)) return v.length;
  }
  return 1;
}

/**
 * 書き込みの作業を覚え、成功したら作業履歴に残す。requireMember・writesNeedWorker の後に置く。
 * 履歴を残せなくても、済んだ作業は失敗にしない（変更履歴には、作業と同じトランザクションで残っている）
 */
export function recordWork(db: Database) {
  return createMiddleware<AuthEnv>(async (c, next) => {
    if (c.req.method !== "POST") return next();
    const agent = c.req.header(AGENT_HEADER) ?? null;
    if (agent !== null && !AGENT_NAME.test(agent)) {
      throw new HTTPException(400, { message: "AI の名前の形が正しくありません" });
    }
    const found = actionOf(c.req.path);
    const action = found?.action ?? null;
    // 線引きを決めていない道は、AI には使わせない
    if (agent && (found === undefined || action?.ai === false)) {
      throw aiForbidden(action ? `「${action.label}」操作` : "この操作");
    }
    const actor = c.get("actor");
    const work = {
      requestId: randomUUID(),
      userId: actor.kind === "user" ? actor.userId : null,
      agent,
    };
    const targetId = action?.target && isUuid(found?.param) ? found.param.toLowerCase() : null;
    // 消す作業は、消す前に名前を読む
    const before =
      action?.action === "event_delete" && targetId ? await labelOf(db, "event", targetId) : null;

    // まとめて行う作業の件数を数えるため、中身を控える（道の処理が中身を読み切るため）
    const sent =
      action && c.req.header("content-type")?.includes("json") ? c.req.raw.clone() : null;

    await runWork(work, async () => {
      await next();
    });
    if (!action || !c.res.ok) return;

    try {
      const type = action.target ?? action.created ?? null;
      let id = targetId;
      if (action.created) {
        const made = (await c.res.clone().json()) as { id?: unknown; created?: unknown };
        // 同じ名前のものが既にあって、新しく作らなかったときは残さない
        if (made.created === false) return;
        id = isUuid(made.id) ? made.id : null;
      }
      const label = before ?? (type && id ? await labelOf(db, type, id) : null);
      const body: unknown = await sent?.json().catch(() => null);
      await sql`
        insert into app.work_log
          (request_id, worker_kind, user_id, agent, action, target_type, target_id, target_label, item_count)
        values (${work.requestId}, ${agent ? "ai" : actor.kind === "user" ? "human" : "system"},
          ${work.userId}, ${agent}, ${action.action}, ${id ? type : null}, ${id},
          ${label?.slice(0, 300) ?? null}, ${countOf(body)})`.execute(db);
    } catch (e) {
      console.error("作業履歴を残せませんでした:", e instanceof Error ? e.message : e);
    }
  });
}

const PAGE = 50;

const listQuery = z.object({
  /** human・system は種類、ai はすべての AI */
  kind: z.enum(["human", "ai", "system"]).optional(),
  user_id: z.uuid().optional(),
  /** これより前（小さい番号）を返す */
  before: z.coerce.number().int().positive().optional(),
});

interface LogRow {
  id: string;
  worked_at: string;
  worker_kind: "human" | "ai" | "system";
  user_id: string | null;
  user_name: string | null;
  agent: string | null;
  action: string;
  target_type: TargetType | null;
  target_id: string | null;
  target_label: string | null;
  item_count: number;
}

const userName = sql`(
  select p.display_name from app.user_profiles p
  join auth.identities a on a.provider = 'discord' and a.provider_id = p.discord_user_id
  where a.user_id = w.user_id limit 1
)`;

/** 前と後を見せない列（内部の番号・時刻と、長い中身） */
const HIDDEN_COLUMNS = new Set([
  "id",
  "created_at",
  "updated_at",
  "created_by",
  "updated_by",
  "reviewed_by",
  "draft",
  "staged_files",
  "normalized_name",
  "normalized_content",
]);

/** 見せるための短い文字にする */
function short(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

export function registerWorkLogRoutes(app: Hono<AuthEnv>, db: Database): void {
  app.get("/work-log", async (c) => {
    assertWorker(c.get("actor"));
    const q = listQuery.safeParse(c.req.query());
    if (!q.success) throw new HTTPException(400, { message: "条件が正しくありません" });
    const { kind, user_id, before } = q.data;
    const [{ rows }, { rows: workers }] = await Promise.all([
      sql<LogRow>`
        select w.id::text, w.worked_at::text, w.worker_kind, w.user_id, ${userName} as user_name,
          w.agent, w.action, w.target_type, w.target_id, w.target_label, w.item_count
        from app.work_log w
        where (${kind ?? null}::text is null or w.worker_kind = ${kind ?? null})
          and (${user_id ?? null}::uuid is null or w.user_id = ${user_id ?? null})
          and (${before ?? null}::bigint is null or w.id < ${before ?? null})
        order by w.id desc limit ${PAGE + 1}`.execute(db),
      sql<{
        worker_kind: string;
        user_id: string | null;
        user_name: string | null;
        agent: string | null;
        total: string;
        week: string;
        last_at: string;
      }>`
        select w.worker_kind, w.user_id, ${userName} as user_name, w.agent, count(*) as total,
          count(*) filter (where w.worked_at >= now() - interval '7 days') as week,
          max(w.worked_at)::text as last_at
        from app.work_log w
        group by w.worker_kind, w.user_id, w.agent
        order by max(w.worked_at) desc`.execute(db),
    ]);
    return c.json({
      items: rows.slice(0, PAGE).map((r) => ({
        ...r,
        label: ACTION_LABELS.get(r.action) ?? r.action,
      })),
      next: rows.length > PAGE ? Number(rows[PAGE - 1]!.id) : null,
      workers: workers.map((w) => ({ ...w, total: Number(w.total), week: Number(w.week) })),
    });
  });

  app.get("/work-log/:id", async (c) => {
    assertWorker(c.get("actor"));
    const id = z.coerce.number().int().positive().safeParse(c.req.param("id"));
    if (!id.success) throw new HTTPException(404, { message: "見つかりません" });
    const { rows: found } = await sql<{ request_id: string }>`
      select request_id from app.work_log where id = ${id.data}`.execute(db);
    if (!found[0]) throw new HTTPException(404, { message: "見つかりません" });
    // 変更の後の値は、同じ行の次の変更履歴の「前の値」。無ければ今の行
    const { rows } = await sql<{
      table_name: string;
      row_id: string;
      operation: "UPDATE" | "DELETE";
      old_row: Record<string, unknown>;
      next_row: Record<string, unknown> | null;
      total: string;
    }>`
      select h.table_name, h.row_id, h.operation, h.old_row, n.old_row as next_row,
        count(*) over () as total
      from app.history h
      left join lateral (
        select x.old_row from app.history x
        where x.table_name = h.table_name and x.row_id = h.row_id and x.id > h.id
        order by x.id limit 1
      ) n on true
      where h.request_id = ${found[0].request_id} and h.table_schema = 'public'
      order by h.id limit 100`.execute(db);
    const changes = [];
    for (const r of rows) {
      let after = r.next_row;
      if (r.operation === "UPDATE" && !after) {
        const now = await sql<{ row: Record<string, unknown> }>`
          select to_jsonb(t) as row from ${sql.table(`public.${r.table_name}`)} t
          where t.id = ${r.row_id}`.execute(db);
        after = now.rows[0]?.row ?? null;
      }
      const keys = Object.keys(r.old_row).filter((k) => !HIDDEN_COLUMNS.has(k));
      changes.push({
        table: r.table_name,
        operation: r.operation,
        fields: keys.flatMap((column) => {
          const from = short(r.old_row[column]);
          const to = r.operation === "DELETE" ? null : short(after?.[column]);
          return from === to ? [] : [{ column, from, to }];
        }),
      });
    }
    return c.json({ changes, total: Number(rows[0]?.total ?? 0) });
  });
}
