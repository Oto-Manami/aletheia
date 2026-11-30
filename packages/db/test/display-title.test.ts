// 題名の無い投稿の呼び名（public.display_title）。データはすべて架空
import { describe, expect, it } from "vitest";
import { seed } from "./fixtures.ts";
import { insert, withRollback } from "./helpers.ts";

describe("投稿の呼び名", () => {
  it("題名があれば題名、無ければ「書いた人 日時（JST）」。日付だけなら精度に合わせる", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      const titled = await insert(c, "public.posts", {
        channel_id: d.freeChannel,
        external_id: "t1",
        title: "架空の題名",
        classification: "public",
      });
      const talk = await insert(c, "public.posts", {
        channel_id: d.freeChannel,
        external_id: "t2",
        // JST 2026-11-30 01:46
        published_at: "2026-11-29T16:46:00Z",
        classification: "public",
      });
      await insert(c, "public.links", {
        from_type: "post",
        from_id: talk,
        to_type: "entity",
        to_id: d.person,
        role: "author",
        classification: "public",
      });
      const monthly = await insert(c, "public.posts", {
        channel_id: d.freeChannel,
        external_id: "t3",
        published_date: "2026-11-01",
        published_date_precision: "month",
        classification: "public",
      });
      const { rows } = await c.query<{ id: string; label: string }>(
        `select p.id, public.display_title(p) as label from public.posts p where p.id = any($1)`,
        [[titled, talk, monthly]],
      );
      const { rows: names } = await c.query<{ person: string; channel: string }>(
        `select (select canonical_name from public.entities where id = $1) as person,
                (select coalesce(e.canonical_name, ch.name) from public.channels ch
                   left join public.entities e on e.id = ch.owner_entity_id where ch.id = $2) as channel`,
        [d.person, d.freeChannel],
      );
      const label = (id: string) => rows.find((r) => r.id === id)?.label;
      expect(label(titled)).toBe("架空の題名");
      expect(label(talk)).toBe(`${names[0]!.person} 2026年11月30日 01:46`);
      expect(label(monthly)).toBe(`${names[0]!.channel} 2026年11月`);
    }));
});
