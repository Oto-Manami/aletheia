// 全文検索の検査
import { describe, expect, it } from "vitest";
import { seed } from "./fixtures.ts";
import { actAs, actAsOwner, type Client, createUser, withRollback } from "./helpers.ts";

type Hit = { asset_id: string; snippet: string };

describe("全文検索", () => {
  it("日本語の部分一致で見つかり、登録のない人には何も出ない", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      const viewer = await createUser(c, {});
      await actAs(c, "authenticated", viewer);
      const { rows } = await c.query<Hit>(
        "select asset_id, snippet from public.search_texts('お菓子')",
      );
      // 閲覧サイトでは、非公開・有料の素材も見える
      expect(rows.map((r) => r.asset_id).sort()).toEqual(
        [d.freePost.asset, d.privatePost.asset, d.paidPost.asset].sort(),
      );
      await actAsOwner(c);
      const stranger = await createUser(c);
      await actAs(c, "authenticated", stranger);
      const { rows: none } = await c.query("select asset_id from public.search_texts('お菓子')");
      expect(none).toEqual([]);
    }));

  it("全角・半角の違いを吸収する", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      const admin = await createUser(c, { role: "admin" });
      await actAs(c, "authenticated", admin);
      const { rows } = await c.query<Hit>(
        "select asset_id, snippet from public.search_texts('abc')",
      );
      expect(rows.map((r) => r.asset_id)).toEqual([d.freePost.asset]);
      expect(rows[0]?.snippet).toContain("<span");
    }));

  it("置換記号は検索の対象にならない", () =>
    withRollback(async (c) => {
      await seed(c);
      const admin = await createUser(c, { role: "admin" });
      await actAs(c, "authenticated", admin);
      const { rows } = await c.query("select asset_id from public.search_texts('recipient')");
      expect(rows).toEqual([]);
    }));

  it("未ログインでは使えない", () =>
    withRollback(async (c) => {
      await seed(c);
      await actAs(c, "anon");
      await c.query("savepoint s");
      await expect(c.query("select * from public.search_texts('お菓子')")).rejects.toMatchObject({
        code: "42501",
      });
      await c.query("rollback to savepoint s");
    }));

  it("件数の上限を守る", () =>
    withRollback(async (c) => {
      await seed(c);
      const admin = await createUser(c, { role: "admin" });
      await actAs(c, "authenticated", admin);
      const { rows } = await c.query("select asset_id from public.search_texts('お菓子', 1)");
      expect(rows).toHaveLength(1);
      const { rows: atLeastOne } = await c.query(
        "select asset_id from public.search_texts('お菓子', 0)",
      );
      expect(atLeastOne).toHaveLength(1);
    }));

  it("投稿の題名（アカウント名）で見つかり、見えない投稿・登録のない人には出ない（Issue #66）", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      await c.query("update public.posts set title = $1 where id = $2", [
        "見本 花子 (@Mihon_Hanako)",
        d.freePost.post,
      ]);
      await c.query("update public.posts set title = $1 where id = $2", [
        "内部 (@mihon_hanako)",
        d.privatePost.post,
      ]);
      const viewer = await createUser(c, {});
      await actAs(c, "authenticated", viewer);
      type Row = { post_id: string; title: string; channel_name: string };
      // 全角・大文字小文字の違いを吸収する。閲覧サイトでは非公開の投稿も見える
      const { rows } = await c.query<Row>(
        "select post_id, title, channel_name from public.search_post_titles('＠mihon_hanako')",
      );
      expect(rows.map((r) => r.post_id).sort()).toEqual(
        [d.freePost.post, d.privatePost.post].sort(),
      );
      expect(rows.every((r) => r.channel_name !== "")).toBe(true);
      const { rows: one } = await c.query(
        "select post_id from public.search_post_titles('花子', 1)",
      );
      expect(one).toHaveLength(1);

      await actAsOwner(c);
      const stranger = await createUser(c);
      await actAs(c, "authenticated", stranger);
      const { rows: none } = await c.query(
        "select post_id from public.search_post_titles('mihon_hanako')",
      );
      expect(none).toEqual([]);

      await actAsOwner(c);
      await actAs(c, "anon");
      await c.query("savepoint s");
      await expect(
        c.query("select * from public.search_post_titles('mihon_hanako')"),
      ).rejects.toMatchObject({ code: "42501" });
      await c.query("rollback to savepoint s");
    }));

  it("人物の別名でも見つかる", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      await c.query("set local search_path = public, extensions");
      const { rows } = await c.query<{ id: string }>(
        "select id from public.entities where canonical_name &@~ $1 or reading &@~ $1 or aliases &@~ $1",
        ["はなちゃん"],
      );
      expect(rows.map((r) => r.id)).toEqual([d.person]);
    }));

  describe("絞り込み・並べ方・続きのある検索（search_post_texts。Issue #220）", () => {
    type Row = {
      asset_id: string;
      post_id: string | null;
      channel_kind: string | null;
      snippet: string;
      total: string;
    };
    const call = (c: Client, args: string, values: unknown[] = []) =>
      c.query<Row>(
        `select asset_id, post_id, channel_kind, snippet, total from public.search_post_texts(${args})`,
        values,
      );

    /** 「お菓子」を含む 3 件の日付をずらす（公開・SNS 9/1、非公開・SNS 10/12、有料・メッセージ 11/5 8:00 JST） */
    async function dated(c: Client) {
      const d = await seed(c);
      await c.query("update public.posts set published_date = '2026-09-01' where id = $1", [
        d.freePost.post,
      ]);
      // UTC では 11 月 4 日。日付は JST で数える
      await c.query(
        `update public.posts set published_date = null, published_date_precision = null,
           published_at = '2026-11-05T08:00:00+09:00' where id = $1`,
        [d.paidPost.post],
      );
      const viewer = await createUser(c, {});
      await actAs(c, "authenticated", viewer);
      return d;
    }

    it("書いた人・情報源の種類・期間（JST）で絞り、全部の件数を返す", () =>
      withRollback(async (c) => {
        const d = await dated(c);
        const { rows: byAuthor } = await call(c, "'お菓子', author_id => $1", [d.person]);
        expect(byAuthor.map((r) => r.asset_id).sort()).toEqual(
          [d.freePost.asset, d.paidPost.asset].sort(),
        );
        expect(byAuthor.every((r) => Number(r.total) === 2)).toBe(true);
        expect(byAuthor.every((r) => r.snippet !== "")).toBe(true);

        const { rows: message } = await call(c, "'お菓子', channel_kind => 'message'");
        expect(message.map((r) => r.asset_id)).toEqual([d.paidPost.asset]);
        expect(message[0]?.channel_kind).toBe("message");

        const { rows: autumn } = await call(
          c,
          "'お菓子', date_from => '2026-10-01', date_to => '2026-11-05'",
        );
        expect(autumn.map((r) => r.asset_id).sort()).toEqual(
          [d.privatePost.asset, d.paidPost.asset].sort(),
        );
        const { rows: before } = await call(c, "'お菓子', date_to => '2026-11-04'");
        expect(before.map((r) => r.asset_id).sort()).toEqual(
          [d.freePost.asset, d.privatePost.asset].sort(),
        );
      }));

    it("投稿の新しい順・古い順に並べ、続きを区切って読める", () =>
      withRollback(async (c) => {
        const d = await dated(c);
        const { rows: newest } = await call(c, "'お菓子', sort => 'newest'");
        expect(newest.map((r) => r.asset_id)).toEqual([
          d.paidPost.asset,
          d.privatePost.asset,
          d.freePost.asset,
        ]);
        const { rows: oldest } = await call(c, "'お菓子', sort => 'oldest'");
        expect(oldest.map((r) => r.asset_id)).toEqual([
          d.freePost.asset,
          d.privatePost.asset,
          d.paidPost.asset,
        ]);
        const { rows: second } = await call(
          c,
          "'お菓子', sort => 'oldest', max_rows => 1, skip_rows => 1",
        );
        expect(second.map((r) => r.asset_id)).toEqual([d.privatePost.asset]);
        expect(Number(second[0]?.total)).toBe(3);
        const { rows: past } = await call(c, "'お菓子', max_rows => 10, skip_rows => 3");
        expect(past).toEqual([]);
      }));

    it("登録のない人には何も出ず、未ログインでは使えない", () =>
      withRollback(async (c) => {
        await seed(c);
        const stranger = await createUser(c);
        await actAs(c, "authenticated", stranger);
        const { rows } = await call(c, "'お菓子'");
        expect(rows).toEqual([]);

        await actAsOwner(c);
        await actAs(c, "anon");
        await c.query("savepoint s");
        await expect(call(c, "'お菓子'")).rejects.toMatchObject({ code: "42501" });
        await c.query("rollback to savepoint s");
      }));
  });
});
