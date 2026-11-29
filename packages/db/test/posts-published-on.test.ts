// 投稿の日付を JST の暦日でそろえた列（posts.published_on。Issue #136）。データはすべて架空
import { describe, expect, it } from "vitest";
import { seed } from "./fixtures.ts";
import { insert, withRollback } from "./helpers.ts";

describe("投稿の日付（JST）", () => {
  it("接続が UTC でも、JST の 0 時〜9 時の投稿はその日の日付になる。日付だけの投稿はその日付", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      await c.query("set local timezone = 'UTC'");
      const night = await insert(c, "public.posts", {
        channel_id: d.freeChannel,
        external_id: "jst-0130",
        // JST 2026-10-12 01:30
        published_at: "2026-10-11T16:30:00Z",
        classification: "public",
      });
      const dated = await insert(c, "public.posts", {
        channel_id: d.freeChannel,
        external_id: "date-only",
        published_date: "2026-10-05",
        published_date_precision: "day",
        classification: "public",
      });
      const { rows } = await c.query<{ id: string; published_on: string }>(
        "select id, published_on::text from public.posts where id = any($1) order by published_on",
        [[night, dated]],
      );
      expect(rows).toEqual([
        { id: dated, published_on: "2026-10-05" },
        { id: night, published_on: "2026-10-12" },
      ]);
    }));
});
