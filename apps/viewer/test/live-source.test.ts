import { setAgent } from "../src/agent.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveSource, openUrlOf } from "../src/source/live.ts";
import { SourceError } from "../src/source/types.ts";

function fakeSupabase(token: string | null) {
  return {
    auth: {
      getSession: () =>
        Promise.resolve({ data: { session: token ? { access_token: token } : null } }),
    },
  } as unknown as SupabaseClient;
}

function respond(body: unknown, status = 200) {
  return vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("本番の窓口", () => {
  it("API はログインした利用者のトークンで呼び、承認では直した下書きも送る", async () => {
    const fetchMock = respond({ postId: "p1" });
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase("user-token"), "https://api.example.test");
    const draft = { version: 1 as const, post: { classification: "public" as const } };
    const result = await source.decide("abc", "approve", { draft, note: "確認済み" });
    expect(result).toEqual({ postId: "p1" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url.toString()).toBe("https://api.example.test/intake/abc/approve");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer user-token");
    expect(JSON.parse(init?.body as string)).toEqual({ note: "確認済み", draft });
  });

  it("AI と名乗っているタブからは、書き込みのときだけ AI の名前を送る（決定記録 0100）", async () => {
    const fetchMock = respond({ id: "e1" });
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase("t"), "https://api.example.test");
    const agentOf = (n: number) =>
      new Headers(fetchMock.mock.calls[n]![1]?.headers).get("x-aletheia-agent");
    setAgent("claude");
    await source.decide("abc", "hold", {});
    await source.menuCounts();
    setAgent(null);
    await source.decide("abc", "hold", {});
    expect([agentOf(0), agentOf(1), agentOf(2)]).toEqual(["claude", null, null]);
  });

  it("メニューの件数は、件数だけを返す窓口から 1 回で受け取る", async () => {
    const counts = { pending: 3, triage: { blog: 40, news: 2 } };
    const fetchMock = respond(counts);
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase("t"), "https://api.example.test");
    expect(await source.menuCounts()).toEqual(counts);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0].toString()).toBe("https://api.example.test/intake/counts");
  });

  it("振り分け待ちは、一度に 50 件まで読む", async () => {
    const fetchMock = respond({ items: [], total: 0, counts: { all: 0 }, subject_ids: [] });
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase("t"), "https://api.example.test");
    await source.listTriage({ source: "blog" });
    const url = new URL(fetchMock.mock.calls[0]![0].toString());
    expect(url.searchParams.get("limit")).toBe("50");
    expect(url.searchParams.get("source")).toBe("blog");
  });

  it("動画は API の期限つきの住所から読む。住所を渡せないときだけ丸ごと読む", async () => {
    const fetchMock = respond({ path: "/media/token.sig", expires_at: "2026-12-28T06:00:00Z" });
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase("t"), "https://api.example.test");
    expect((await source.assetMedia("a1")).url).toBe("https://api.example.test/media/token.sig");
    expect(fetchMock.mock.calls[0]![0].toString()).toBe(
      "https://api.example.test/assets/a1/media-url",
    );

    // 前の版の API（住所の窓口が無い）
    const old = vi.fn<(url: URL) => Promise<Response>>((url) =>
      Promise.resolve(
        url.pathname.endsWith("/media-url")
          ? new Response(JSON.stringify({ error: "見つかりません" }), { status: 404 })
          : new Response("架空の動画"),
      ),
    );
    vi.stubGlobal("fetch", old);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:fake" }));
    expect((await source.assetMedia("a1")).url).toBe("blob:fake");
    expect(old.mock.calls.map(([u]) => u.pathname)).toEqual([
      "/assets/a1/media-url",
      "/assets/a1/media",
    ]);
  });

  it("動画の出番は、画面の形に直して受け取り、決めたことを API の形で送る", async () => {
    const sha = "a".repeat(64);
    const fetchMock = respond({
      sha256: sha,
      asset_id: "a1",
      post_id: null,
      title: "見本の番組",
      published_on: "2026-12-01",
      channel_name: "見本テレビ",
      duration_ms: 600_000,
      view: "todo",
      scan: { state: "done", error: null, scanned_at: "2026-12-27T00:55:00Z" },
      appearances: 1,
      pending: 1,
      presence_ms: 9000,
      clips: 0,
      excluded_by: null,
      reviewed_at: null,
      reviewed_by_name: null,
      people: [{ label: "見本 花子", entity_id: null, presence_ms: 9000 }],
      scenes: [{ start_ms: 0, end_ms: 9000, people: [[0, 0.6]] }],
      chapters: [],
      sheets: [{ columns: 1, count: 1, tile_width: 160, tile_height: 90 }],
      sheets_version: "v1",
      appearances_list: [],
      clips_list: [],
      next_todo: null,
    });
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase("t"), "https://api.example.test");
    const video = await source.getVideo(sha);
    expect(video.scenes).toEqual([{ startMs: 0, endMs: 9000, people: ["見本 花子"] }]);
    expect(video.sheets[0]).toEqual({ columns: 1, count: 1, tileWidth: 160, tileHeight: 90 });

    const decide = respond({ ok: true, clip_id: "c1" });
    vi.stubGlobal("fetch", decide);
    expect(
      await source.decideVideo(sha, {
        action: "keep",
        appearanceId: "p1",
        startMs: 0,
        endMs: 9000,
        more: true,
      }),
    ).toBe("c1");
    expect(JSON.parse(decide.mock.calls[0]![1]?.body as string)).toEqual({
      action: "keep",
      appearance_id: "p1",
      start_ms: 0,
      end_ms: 9000,
      more: true,
    });
  });

  it("却下・保留では下書きを送らない", async () => {
    const fetchMock = respond({});
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase("t"), "https://api.example.test");
    await source.decide("abc", "reject", {
      draft: { version: 1, post: { classification: "public" } },
    });
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(init?.body as string)).toEqual({});
  });

  it("API の失敗は、メッセージと直すところをそのまま返す", async () => {
    vi.stubGlobal(
      "fetch",
      respond(
        { error: "下書きの形が正しくありません", issues: [{ path: ["post"], message: "x" }] },
        422,
      ),
    );
    const source = new LiveSource(fakeSupabase("t"), "https://api.example.test");
    const error = await source.decide("abc", "approve").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).message).toBe("下書きの形が正しくありません");
    expect((error as SourceError).issues).toHaveLength(1);
  });

  it("出来事を直すときは、API の形（snake_case）にして送る", async () => {
    const fetchMock = respond({ id: "ev1" });
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase("t"), "https://api.example.test");
    const id = await source.saveEvent("ev1", {
      kind: "episode",
      eventType: null,
      title: "試験の番組 第 1 回",
      parentId: null,
      workId: "w1",
      venueId: null,
      episodeNumber: 1,
      startsOn: "2026-11-01",
      endsOn: null,
      datePrecision: "day",
      startsAt: "2026-11-01T21:00:00+09:00",
      endsAt: null,
      sources: [{ url: "https://example.com/news/1" }],
      classification: "public",
      participants: [{ entityId: "p1", role: "guest", status: "appeared", characterName: null }],
    });
    expect(id).toBe("ev1");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url.toString()).toBe("https://api.example.test/events/ev1");
    expect(JSON.parse(init?.body as string)).toMatchObject({
      work_id: "w1",
      episode_number: 1,
      starts_at: "2026-11-01T21:00:00+09:00",
      date_precision: "day",
      participants: [{ entity_id: "p1", role: "guest", status: "appeared", character_name: null }],
    });
  });

  it("ログインしていなければ API を呼ばない", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase(null), "https://api.example.test");
    await expect(source.listIntake("pending")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("原本を開く URL は Drive のものだけ作る", () => {
    expect(openUrlOf({ provider: "gdrive", storage_key: "abc" })).toBe(
      "https://drive.google.com/file/d/abc/view",
    );
    expect(openUrlOf({ provider: "local", storage_key: "x/y.jpg" })).toBeNull();
    expect(openUrlOf(undefined)).toBeNull();
  });
});

describe("承認の画面のファイル", () => {
  it("画像は縮めた画像で読み、保存したページは開いたときには読まない", async () => {
    const fetchMock = vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response(new Blob(["x"]), { status: 200 })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const source = new LiveSource(fakeSupabase("user-token"), "https://api.example.test");
    const stop = source.loadIntakeFiles(
      {
        id: "d1",
        draft: {
          version: 1,
          post: { classification: "public" },
          assets: [
            { ref: "img", media_type: "image", sha256: "a".repeat(64) },
            { ref: "page", media_type: "webpage", sha256: "b".repeat(64) },
          ],
        },
      } as unknown as Parameters<typeof source.loadIntakeFiles>[0],
      () => {},
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    stop();
    expect(fetchMock.mock.calls.map(([url]) => url.toString())).toEqual([
      `https://api.example.test/intake/d1/files/${"a".repeat(64)}?size=thumb`,
    ]);
  });
});
