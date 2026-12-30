// 変更履歴の検査
import { describe, expect, it } from "vitest";
import { seed } from "./fixtures.ts";
import { actAsOwner, createUser, expectError, fakeDiscordId, withRollback } from "./helpers.ts";

describe("変更履歴", () => {
  it("更新すると、更新前の行が残る", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      await c.query("update public.entities set canonical_name = '試験 花子（改）' where id = $1", [
        d.person,
      ]);
      const { rows } = await c.query<{ operation: string; name: string }>(
        `select operation, old_row ->> 'canonical_name' as name from app.history
         where table_name = 'entities' and row_id = $1`,
        [d.person],
      );
      expect(rows).toEqual([{ operation: "UPDATE", name: "試験 花子" }]);
    }));

  it("削除すると、削除前の行が残る", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      await c.query("delete from public.statements where id = $1", [d.mentionStatement]);
      const { rows } = await c.query<{ operation: string; value: string }>(
        `select operation, old_row ->> 'value_text' as value from app.history
         where table_name = 'statements' and row_id = $1`,
        [d.mentionStatement],
      );
      expect(rows).toEqual([{ operation: "DELETE", value: "はなちゃん" }]);
    }));

  it("誰が変更したかを記録する", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      const admin = await createUser(c, { role: "admin" });
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: admin }),
      ]);
      await c.query("update public.events set title = 'x' where id = $1", [d.publicEvent]);
      await actAsOwner(c);
      const { rows } = await c.query<{ changed_by: string }>(
        "select changed_by from app.history where row_id = $1",
        [d.publicEvent],
      );
      expect(rows).toEqual([{ changed_by: admin }]);
    }));

  it("履歴は書き換え・削除・全件削除ができない（所有者でも）", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      await c.query("update public.entities set reading = 'x' where id = $1", [d.person]);
      expect(await expectError(c, "update app.history set operation = 'DELETE'")).toBe("42501");
      expect(await expectError(c, "delete from app.history")).toBe("42501");
      expect(await expectError(c, "truncate app.history")).toBe("42501");
    }));

  it("変更のたびに updated_at が進む", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      // 同じトランザクションの中では now() が変わらないため、作成日時をずらして確かめる
      await c.query(
        "update public.entities set created_at = '2000-01-01', updated_at = '2000-01-01' where id = $1",
        [d.person],
      );
      const { rows } = await c.query<{ moved: boolean }>(
        "select updated_at > '2000-01-01' as moved from public.entities where id = $1",
        [d.person],
      );
      expect(rows).toEqual([{ moved: true }]);
    }));

  it("利用者の役割の変更も残る", () =>
    withRollback(async (c) => {
      const discordId = fakeDiscordId();
      await createUser(c, {}, discordId);
      const { rows: updated } = await c.query<{ id: string }>(
        "update app.user_profiles set role = 'admin' where discord_user_id = $1 returning id",
        [discordId],
      );
      const { rows } = await c.query<{ role: string }>(
        `select old_row ->> 'role' as role from app.history
         where table_name = 'user_profiles' and row_id = $1`,
        [updated[0]?.id],
      );
      expect(rows).toEqual([{ role: "viewer" }]);
    }));

  it("直接接続での変更は、変更者が空になる（API が別途記録する）", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      await c.query("update public.events set title = 'y' where id = $1", [d.venueEvent]);
      const { rows } = await c.query<{ changed_by: string | null; db_user: string }>(
        "select changed_by, db_user from app.history where row_id = $1",
        [d.venueEvent],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.changed_by).toBeNull();
      expect(rows[0]?.db_user).not.toBe("");
    }));
});

describe("作業履歴（決定記録 0101）", () => {
  const INSERT = `insert into app.work_log (request_id, worker_kind, user_id, agent, action)
    values (gen_random_uuid(), 'ai', gen_random_uuid(), 'claude', 'event_edit')`;

  it("追記のみで、書き換え・削除・全件削除ができない", () =>
    withRollback(async (c) => {
      await c.query(INSERT);
      expect(await expectError(c, "update app.work_log set agent = 'x'")).toBe("42501");
      expect(await expectError(c, "delete from app.work_log")).toBe("42501");
      expect(await expectError(c, "truncate app.work_log")).toBe("42501");
    }));

  it("AI の作業は名前が要り、人の作業には付けられない", () =>
    withRollback(async (c) => {
      expect(await expectError(c, INSERT.replace("'claude'", "null"))).toBe("23514");
      expect(await expectError(c, INSERT.replace("'ai'", "'human'"))).toBe("23514");
    }));

  it("変更履歴に、作業の番号と AI の名前を残す", () =>
    withRollback(async (c) => {
      const d = await seed(c);
      const request = "77777777-7777-4777-8777-777777777777";
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ request_id: request, agent: "claude" }),
      ]);
      await c.query("update public.events set title = 'x' where id = $1", [d.publicEvent]);
      const { rows } = await c.query(
        "select request_id, agent, changed_by from app.history where row_id = $1",
        [d.publicEvent],
      );
      expect(rows).toEqual([{ request_id: request, agent: "claude", changed_by: null }]);
    }));

  it("閲覧サイトの利用者は、直接読めない", () =>
    withRollback(async (c) => {
      const { rows } = await c.query(
        "select has_table_privilege('authenticated', 'app.work_log', 'select') as ok",
      );
      expect(rows).toEqual([{ ok: false }]);
    }));
});
