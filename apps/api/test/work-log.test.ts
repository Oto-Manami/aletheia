// 作業履歴（設計書 決定記録 0100）。人物・出来事・投稿はすべて架空
import { seed } from "@aletheia/db/testing/fixtures";
import { describe, expect, it } from "vitest";
import { ACTIONS } from "../src/work-log.ts";
import { type Ctx, discordUser, SERVICE_TOKEN, tokenFor, withApi } from "./helpers.ts";

const WORKER = "44444444-4444-4444-8444-444444444444";
const ADMIN = "55555555-5555-4555-8555-555555555555";

interface Log {
  items: {
    id: string;
    worker_kind: string;
    user_id: string | null;
    agent: string | null;
    action: string;
    label: string;
    target_type: string | null;
    target_id: string | null;
    target_label: string | null;
    item_count: number;
  }[];
  next: number | null;
  workers: { worker_kind: string; agent: string | null; total: number; week: number }[];
}

const EVENT = {
  kind: "live",
  title: "架空のライブ",
  starts_on: "2026-05-01",
  date_precision: "day",
  classification: "public",
};

async function post(ctx: Ctx, path: string, body: unknown, token: string, agent?: string) {
  return ctx.app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...(agent ? { "x-aletheia-agent": agent } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function logs(ctx: Ctx, token: string, query = ""): Promise<Log> {
  const res = await ctx.call("GET", `/work-log${query}`, undefined, token);
  expect(res.status).toBe(200);
  return (await res.json()) as Log;
}

describe("作業履歴", () => {
  it("書き込みの道は、すべて作業の一覧に載っている", () =>
    withApi((ctx) => {
      const paths = new Set(ctx.app.routes.filter((r) => r.method === "POST").map((r) => r.path));
      expect([...paths].filter((p) => !(p in ACTIONS))).toEqual([]);
      expect(Object.keys(ACTIONS).filter((p) => !paths.has(p))).toEqual([]);
      return Promise.resolve();
    }));

  it("人の作業と、同じ人が頼んだ AI の作業を見分けられ、絞り込める", () =>
    withApi(async (ctx) => {
      await seed(ctx.c);
      const token = await tokenFor(await discordUser(ctx.c, WORKER, "worker"));
      const made = await post(ctx, "/events", EVENT, token);
      const { id } = (await made.json()) as { id: string };
      expect(
        (await post(ctx, `/events/${id}`, { ...EVENT, title: "直した題名" }, token, "claude"))
          .status,
      ).toBe(200);

      const all = await logs(ctx, token);
      expect(
        all.items.map((i) => [
          i.worker_kind,
          i.user_id,
          i.agent,
          i.action,
          i.target_id,
          i.target_label,
        ]),
      ).toEqual([
        ["ai", WORKER, "claude", "event_edit", id, "直した題名"],
        ["human", WORKER, null, "event_create", id, "架空のライブ"],
      ]);
      expect(all.items[0]!.label).toBe("出来事を直した");
      expect(all.workers.map((w) => [w.worker_kind, w.agent, w.total, w.week])).toEqual(
        expect.arrayContaining([
          ["ai", "claude", 1, 1],
          ["human", null, 1, 1],
        ]),
      );
      expect((await logs(ctx, token, "?kind=ai")).items.map((i) => i.action)).toEqual([
        "event_edit",
      ]);
      expect((await logs(ctx, token, `?before=${all.items[0]!.id}`)).items).toHaveLength(1);

      // 変更履歴にも、作業の番号と AI の名前が残り、前と後を読める
      const { rows } = await ctx.c.query<{ changed_by: string; agent: string; request_id: string }>(
        "select changed_by, agent, request_id from app.history where row_id = $1",
        [id],
      );
      expect(rows[0]!.request_id).toBeTruthy();
      expect(rows).toEqual([
        { changed_by: WORKER, agent: "claude", request_id: rows[0]!.request_id },
      ]);
      const detail = await ctx.call("GET", `/work-log/${all.items[0]!.id}`, undefined, token);
      expect(await detail.json()).toEqual({
        total: 1,
        changes: [
          {
            table: "events",
            operation: "UPDATE",
            fields: [{ column: "title", from: "架空のライブ", to: "直した題名" }],
          },
        ],
      });
    }));

  it("AI が付けた出演は、出どころが ai になる", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const token = await tokenFor(await discordUser(ctx.c, WORKER, "worker"));
      const participants = [{ entity_id: d.person, role: "performer", status: "appeared" }];
      const origins = [];
      for (const agent of [undefined, "claude"]) {
        const res = await post(ctx, "/events", { ...EVENT, participants }, token, agent);
        const { id } = (await res.json()) as { id: string };
        const { rows } = await ctx.c.query<{ origin: string }>(
          "select origin from public.event_participants where event_id = $1",
          [id],
        );
        origins.push(...rows.map((r) => r.origin));
      }
      expect(origins).toEqual(["human", "ai"]);
    }));

  it("消す・承認・公開区分の変更は、AI の作業としては断る", () =>
    withApi(async (ctx) => {
      await seed(ctx.c);
      const token = await tokenFor(await discordUser(ctx.c, ADMIN, "admin"));
      const { id } = (await (await post(ctx, "/events", EVENT, token)).json()) as { id: string };
      for (const path of [`/events/${id}/delete`, `/intake/${id}/approve`, "/faces/decide"]) {
        expect((await post(ctx, path, {}, token, "claude")).status, path).toBe(403);
      }
      const hidden = { ...EVENT, classification: "private" };
      expect((await post(ctx, `/events/${id}`, hidden, token, "claude")).status).toBe(403);
      expect((await post(ctx, `/events/${id}`, hidden, token)).status).toBe(200);

      // 消した出来事も、名前が残る
      expect((await post(ctx, `/events/${id}/delete`, {}, token)).status).toBe(200);
      const [last] = (await logs(ctx, token)).items;
      expect(last).toMatchObject({ action: "event_delete", target_label: "架空のライブ" });
    }));

  it("AI は投稿を直せるが、公開区分は変えられない", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const token = await tokenFor(await discordUser(ctx.c, ADMIN, "admin"));
      const path = `/posts/${d.freePost.post}/edit`;
      const open = async () =>
        (await (await ctx.call("GET", path, undefined, token)).json()) as {
          draft: { post: { classification: string; title?: string } };
          based_on: string;
        };
      const hidden = await open();
      hidden.draft.post.classification = "private";
      expect((await post(ctx, path, hidden, token, "claude")).status).toBe(403);
      const titled = await open();
      titled.draft.post.title = "直した題名";
      expect((await post(ctx, path, titled, token, "claude")).status).toBe(200);
      expect((await post(ctx, path, { ...hidden, ...(await open()) }, token)).status).toBe(200);
    }));

  it("失敗した操作は残さず、AI の名前の形が違えば断る", () =>
    withApi(async (ctx) => {
      await seed(ctx.c);
      const token = await tokenFor(await discordUser(ctx.c, WORKER, "worker"));
      expect((await post(ctx, "/events", { kind: "live" }, token)).status).toBe(400);
      expect((await post(ctx, "/events", EVENT, token, "Bad Name")).status).toBe(400);
      expect((await logs(ctx, token)).items).toEqual([]);
    }));

  it("Bot の鍵の作業は仕組みとして残す", () =>
    withApi(async (ctx) => {
      await seed(ctx.c);
      expect((await post(ctx, "/events", EVENT, SERVICE_TOKEN)).status).toBe(201);
      const [item] = (await logs(ctx, SERVICE_TOKEN)).items;
      expect(item).toMatchObject({ worker_kind: "system", user_id: null, agent: null });
    }));

  it("閲覧者は見られない", () =>
    withApi(async (ctx) => {
      const token = await tokenFor(await discordUser(ctx.c, WORKER, "viewer"));
      expect((await ctx.call("GET", "/work-log", undefined, token)).status).toBe(403);
      expect((await ctx.call("GET", "/work-log/1", undefined, token)).status).toBe(403);
    }));
});
