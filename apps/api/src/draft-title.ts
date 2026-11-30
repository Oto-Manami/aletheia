// 題名の無い下書き（トークなど）の呼び名（表示用）。承認した後の投稿の呼び名（public.display_title）と
// 同じ書き方にする: 題名があれば題名、無ければ「書いた人 日時（JST）」。
// 書いた人は下書きの発信者（投稿からの author）、無ければ情報源の持ち主、それも無ければ情報源の名前。

import type { Database } from "@aletheia/db/client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface DraftLike {
  post?: {
    title?: string | null;
    published_at?: string | null;
    published_date?: string | null;
    published_date_precision?: string | null;
  };
  links?: { from?: unknown; role?: string; to_type?: string; to_id?: string; accepted?: boolean }[];
}

export interface TitleSource {
  draft: unknown;
  channel_name: string;
  owner_entity_id: string | null;
}

/** 日時を「2026年11月30日 10:46」（JST）、日付だけなら精度に合わせて「2026年11月」などにする */
export function postWhen(post: DraftLike["post"]): string | null {
  if (post?.published_at) {
    const d = new Date(post.published_at);
    if (Number.isNaN(d.getTime())) return null;
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("ja-JP", {
        timeZone: "Asia/Tokyo",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
    return `${parts["year"]}年${parts["month"]}月${parts["day"]}日 ${parts["hour"]}:${parts["minute"]}`;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(post?.published_date ?? "");
  if (!m) return null;
  const [, y, mo, d] = m;
  if (post?.published_date_precision === "year") return `${y}年`;
  if (post?.published_date_precision === "month") return `${y}年${Number(mo)}月`;
  return `${y}年${Number(mo)}月${Number(d)}日`;
}

function authorOf(draft: DraftLike): string | null {
  const link = (draft.links ?? []).find(
    (l) =>
      l.from === "post" &&
      l.role === "author" &&
      l.to_type === "entity" &&
      l.accepted !== false &&
      typeof l.to_id === "string" &&
      UUID.test(l.to_id),
  );
  return link?.to_id ?? null;
}

/** 下書きの呼び名をまとめて作る（人物の名前は 1 回で引く） */
export async function draftDisplayTitles(
  db: Database,
  rows: readonly TitleSource[],
): Promise<(string | null)[]> {
  const drafts = rows.map((r) => (r.draft ?? {}) as DraftLike);
  const ids = [
    ...new Set(
      rows.flatMap((r, i) => {
        if (drafts[i]!.post?.title?.trim()) return [];
        return [authorOf(drafts[i]!), r.owner_entity_id].filter((x): x is string => x !== null);
      }),
    ),
  ];
  const names = new Map(
    ids.length === 0
      ? []
      : (
          await db
            .selectFrom("entities")
            .select(["id", "canonical_name"])
            .where("id", "in", ids)
            .execute()
        ).map((e) => [e.id, e.canonical_name]),
  );
  return rows.map((r, i) => {
    const draft = drafts[i]!;
    const title = draft.post?.title?.trim();
    if (title) return title;
    const author = authorOf(draft);
    const who =
      (author ? names.get(author) : undefined) ??
      (r.owner_entity_id ? names.get(r.owner_entity_id) : undefined) ??
      r.channel_name;
    const label = [who, postWhen(draft.post)].filter(Boolean).join(" ");
    return label || null;
  });
}
