// 名前で探す（検索の画面の上に出す、出来事・作品・人物・楽曲。Issue #220）
//
// - 名前・読み・別名の一部で当てはめる。全角・半角などの違いは NFKC でそろえて比べる（app.normalize_text）
// - 出来事は、題名・作品の名前・別名（attributes.aliases）で当てはめる。作品全体の出来事（決定記録 0088）は出さない
// - 種類ごとに上限まで返し、当てはまる全部の数も返す（「一覧で探す」に使う）
// - 名前はログインした利用者の全員が読めるので、同じ範囲（閲覧者を含む）に返す

import type { Database } from "@aletheia/db/client";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { type RawBuilder, sql } from "kysely";
import { z } from "zod";
import type { AuthEnv } from "./auth.ts";
import { WORK_WHOLE } from "./events.ts";
import { MUSIC_SUBTYPES } from "./works.ts";

/** 種類ごとに返す数 */
export const NAME_HITS_LIMIT = 5;

const nameQuery = z.object({ q: z.string().trim().min(1).max(100) });

/** そろえた言葉の部分一致の型（ilike。% と _ は文字として扱う） */
function patternOf(text: string): string {
  const normalized = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  return `%${normalized.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

/** 人物・作品の名前・読み・別名のどれかが当てはまる */
function entityMatch(pattern: string): RawBuilder<boolean> {
  return sql<boolean>`(
    app.normalize_text(e.canonical_name) ilike ${pattern}
    or app.normalize_text(coalesce(e.reading, '')) ilike ${pattern}
    or exists (select 1 from unnest(e.aliases) x(v) where app.normalize_text(x.v) ilike ${pattern})
  )`;
}

interface EntityHit {
  id: string;
  name: string;
  total: string;
}

export function registerSearchNameRoutes(app: Hono<AuthEnv>, db: Database): void {
  app.get("/search/names", async (c) => {
    const parsed = nameQuery.safeParse(c.req.query());
    if (!parsed.success) throw new HTTPException(400, { message: "探す言葉が正しくありません" });
    const pattern = patternOf(parsed.data.q);
    const entities = (where: RawBuilder<boolean>, order: RawBuilder<unknown>) =>
      sql<EntityHit>`
        select e.id, e.canonical_name as name, count(*) over () as total
        from public.entities e
        where e.merged_into is null and ${where} and ${entityMatch(pattern)}
        order by ${order}
        limit ${NAME_HITS_LIMIT}
      `.execute(db);
    const [events, people, works, songs] = await Promise.all([
      sql<{
        id: string;
        title: string;
        kind: string;
        parent_title: string | null;
        starts_on: string | null;
        ends_on: string | null;
        date_precision: string | null;
        total: string;
      }>`
        select e.id, e.title, e.kind, pe.title as parent_title, e.starts_on::text as starts_on,
          e.ends_on::text as ends_on, e.date_precision::text as date_precision,
          count(*) over () as total
        from public.events e
        left join public.events pe on pe.id = e.parent_id
        left join public.entities w on w.id = e.work_id
        where e.kind <> ${WORK_WHOLE}
          and (
            app.normalize_text(e.title) ilike ${pattern}
            or app.normalize_text(coalesce(w.canonical_name, '')) ilike ${pattern}
            or exists (
              select 1 from jsonb_array_elements_text(
                case when jsonb_typeof(e.attributes -> 'aliases') = 'array'
                  then e.attributes -> 'aliases' else '[]'::jsonb end
              ) x(v)
              where app.normalize_text(x.v) ilike ${pattern}
            )
          )
        order by e.starts_on desc nulls last, e.title, e.id
        limit ${NAME_HITS_LIMIT}
      `.execute(db),
      entities(
        sql<boolean>`e.type = 'person'`,
        sql`(e.attributes @> '{"archive_subject": true}') desc, e.reading nulls last, e.canonical_name, e.id`,
      ),
      entities(
        sql<boolean>`e.type = 'work' and coalesce(e.subtype, '') <> all(${[...MUSIC_SUBTYPES]}::text[])`,
        sql`e.canonical_name, e.id`,
      ),
      entities(sql<boolean>`e.type = 'work' and e.subtype = 'song'`, sql`e.canonical_name, e.id`),
    ]);
    const group = (rows: EntityHit[]) => ({
      items: rows.map((r) => ({ id: r.id, name: r.name })),
      total: Number(rows[0]?.total ?? 0),
    });
    return c.json({
      events: {
        items: events.rows.map((e) => ({
          id: e.id,
          title: e.title,
          kind: e.kind,
          parent_title: e.parent_title,
          starts_on: e.starts_on,
          ends_on: e.ends_on,
          date_precision: e.date_precision,
        })),
        total: Number(events.rows[0]?.total ?? 0),
      },
      people: group(people.rows),
      works: group(works.rows),
      songs: group(songs.rows),
    });
  });
}
