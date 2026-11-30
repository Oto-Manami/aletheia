// 題名の無い下書きの呼び名（表示用）。データはすべて架空
import { seed } from "@aletheia/db/testing/fixtures";
import { describe, expect, it } from "vitest";
import { postWhen } from "../src/draft-title.ts";
import { withApi } from "./helpers.ts";

describe("下書きの呼び名", () => {
  it("日時は JST、日付だけなら精度に合わせる", () => {
    expect(postWhen({ published_at: "2026-11-29T16:46:00Z" })).toBe("2026年11月30日 01:46");
    expect(postWhen({ published_date: "2026-11-01", published_date_precision: "month" })).toBe(
      "2026年11月",
    );
    expect(postWhen({ published_date: "2026-11-05" })).toBe("2026年11月5日");
    expect(postWhen({})).toBeNull();
  });

  it("承認待ちの一覧と 1 件で、題名が無ければ「書いた人 日時」、あれば題名を返す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const make = async (externalId: string, post: Record<string, unknown>) => {
        const res = await ctx.call("POST", "/intake", {
          channel_key: "sns:test_account",
          external_id: externalId,
          route: "discord",
          captured_at: "2026-11-30T10:00:00+09:00",
          draft: {
            version: 1,
            post: { classification: "public", ...post },
            assets: [
              {
                ref: "body",
                media_type: "text",
                texts: [{ text_type: "body", content: "架空の本文の書き出し" }],
              },
            ],
            links: [
              { from: "post", to_type: "entity", to_id: d.person, role: "author", origin: "rule" },
            ],
          },
        });
        return ((await res.json()) as { id: string }).id;
      };
      const untitled = await make("t-1", { published_at: "2026-11-29T16:46:00Z" });
      const titled = await make("t-2", {
        title: "架空の題名",
        published_at: "2026-11-29T16:46:00Z",
      });
      const { rows } = await ctx.c.query<{ name: string }>(
        "select canonical_name as name from public.entities where id = $1",
        [d.person],
      );
      const expected = `${rows[0]!.name} 2026年11月30日 01:46`;
      const list = (await (await ctx.call("GET", "/intake?state=pending&limit=50")).json()) as {
        items: { id: string; display_title: string | null; owner_entity_id?: unknown }[];
      };
      const byId = new Map(list.items.map((i) => [i.id, i]));
      expect(byId.get(untitled)?.display_title).toBe(expected);
      expect(byId.get(titled)?.display_title).toBe("架空の題名");
      expect(byId.get(untitled)).not.toHaveProperty("owner_entity_id");
      const one = (await (await ctx.call("GET", `/intake/${untitled}`)).json()) as {
        display_title: string | null;
      };
      expect(one.display_title).toBe(expected);
    }));
});
