// 番組告知の下書きを、作品の回に紐付ける。回が無ければ、レギュラーの作品のときだけ作る（設計書 決定記録 0090）
// 送る側が回の規則の印（context.broadcast_episode: true）を付けた下書きだけに当てる（入口ごとに決める）
//
// - 作品: 出どころの名前（source_name）か回の題名（episode_title）に名前・別名のある作品
// - 回: 同じ作品の同じ番号の回（番号が無ければ同じ日付）。日付が空なら埋める。ほかは変えない
// - 無い回: 作品がレギュラー（決定記録 0071）なら作る。題名は「作品名 #番号」、公開の出来事。本人の出演は
//   付けない（未確認。決定記録 0072 の unknown と同じ）。レギュラーでなければ紐付けない
// 回は下書きを承認しなくても残る（却下しても作品の回の一覧は埋まる）。下書きには回への about の候補を足す
// （下書きの記録の episode_role が part_of なら、回の本体として part_of。本編の動画。決定記録 0091）。
// 投稿の日付が空なら、配信日を入れる（作品が決まらなくても入れる）

import type { Database } from "@aletheia/db/client";
import {
  broadcastHint,
  type DraftInput,
  matchBroadcastWork,
  withBroadcastDate,
  withEpisodeLink,
} from "@aletheia/intake";
import { sql } from "kysely";
import { inTransaction } from "./events.ts";
import { MUSIC_SUBTYPES } from "./works.ts";

/** 号として数える作品の種類（それ以外は番組の回。works.ts と同じ） */
const PUBLICATION_SUBTYPES = new Set(["magazine", "series", "book", "photobook"]);

export interface BroadcastEpisodeResult {
  draft: DraftInput;
  /** 紐付けた回（紐付けなければ undefined） */
  eventId?: string;
  /** 回を新しく作ったか */
  created: boolean;
}

/**
 * 番組告知の下書きに、投稿の日付（空なら配信日）と、作品の回への紐付けの候補を足す。番組告知でなければ
 * 下書きをそのまま返す。作品が決まらない・レギュラーでない作品の回が無いときは、紐付けは足さない
 */
export async function linkBroadcastEpisode(
  db: Database,
  input: DraftInput,
  userId: string | null,
): Promise<BroadcastEpisodeResult> {
  const hint = broadcastHint(input);
  if (!hint) return { draft: input, created: false };
  const draft = withBroadcastDate(input, hint);
  const works = await db
    .selectFrom("entities")
    .select(["id", "canonical_name as name", "aliases"])
    .where("type", "=", "work")
    .where("merged_into", "is", null)
    .where(sql<boolean>`coalesce(subtype, '') <> all(${[...MUSIC_SUBTYPES]}::text[])`)
    .execute();
  const matched = matchBroadcastWork(hint, works);
  if (!matched) return { draft, created: false };
  const found = await inTransaction(db, userId, async (trx) => {
    // 同じ回を同時に作らないよう、作品の行で順番を取る（回をまとめて作るのと同じ）
    const work = await trx
      .selectFrom("entities")
      .select([
        "id",
        "canonical_name as name",
        "subtype",
        sql<boolean>`attributes @> '{"regular": true}'`.as("regular"),
      ])
      .where("id", "=", matched.id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const kind = PUBLICATION_SUBTYPES.has(work.subtype ?? "") ? "publication" : "episode";
    let query = trx
      .selectFrom("events")
      .select(["id", sql<string | null>`starts_on::text`.as("starts_on")])
      .where("work_id", "=", work.id)
      .where("kind", "=", kind);
    query =
      hint.number !== null
        ? query.where("episode_number", "=", hint.number)
        : query.where("episode_number", "is", null).where("starts_on", "=", hint.date);
    const existing = await query.orderBy("created_at").executeTakeFirst();
    if (existing) {
      if (existing.starts_on === null && hint.date !== null) {
        await trx
          .updateTable("events")
          .set({ starts_on: hint.date, date_precision: "day", updated_by: userId })
          .where("id", "=", existing.id)
          .execute();
      }
      return { id: existing.id, workId: work.id, created: false };
    }
    if (!work.regular) return null;
    const row = await trx
      .insertInto("events")
      .values({
        kind,
        title: hint.number === null ? work.name : `${work.name} #${hint.number}`,
        work_id: work.id,
        episode_number: hint.number,
        starts_on: hint.date,
        date_precision: hint.date ? "day" : null,
        classification: "public",
        created_by: userId,
        updated_by: userId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { id: row.id, workId: work.id, created: true };
  });
  if (!found) return { draft, created: false };
  return {
    draft: withEpisodeLink(
      draft,
      found.id,
      {
        work_id: found.workId,
        ...(hint.number !== null ? { number: hint.number } : {}),
        ...(hint.date !== null ? { date: hint.date } : {}),
      },
      hint.role,
    ),
    eventId: found.id,
    created: found.created,
  };
}
