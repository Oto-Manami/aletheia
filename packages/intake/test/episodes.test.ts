// 番組告知の下書きから作品と回を決める（設計書 決定記録 0090）。題名・作品はすべて架空
import { describe, expect, it } from "vitest";
import {
  BROADCAST_EPISODE_RULE,
  broadcastHint,
  episodeMarks,
  matchBroadcastWork,
  withBroadcastDate,
  withEpisodeLink,
} from "../src/episodes.ts";
import type { DraftInput } from "../src/draft.ts";

describe("episodeMarks", () => {
  it.each([
    ["【26/7/6配信】#370", 370, "2026-07-06"],
    ["【26/11/30配信】#391", 391, "2026-11-30"],
    ["【２６/１/２配信】＃１２", 12, "2026-01-02"],
    ["見本番組 第12話", 12, null],
    ["見本番組 第 3 回", 3, null],
    ["【26/2/30配信】#5", 5, null],
    ["見本番組 SP", null, null],
  ])("%s → %s・%s", (title, number, date) => {
    expect(episodeMarks(title)).toEqual({ number, date });
  });
});

describe("broadcastHint", () => {
  const draft = (context: Record<string, unknown>): Pick<DraftInput, "context"> => ({
    context: { broadcast_episode: true, ...context },
  });

  it("出どころの名前・回の題名・番号か日付があれば読む", () => {
    expect(
      broadcastHint(draft({ source_name: "見本番組", episode_title: "【26/7/6配信】#370" })),
    ).toEqual({
      sourceName: "見本番組",
      episodeTitle: "【26/7/6配信】#370",
      number: 370,
      date: "2026-07-06",
      role: "about",
    });
  });

  it("番号も日付も読めない・手がかりが無いときは null", () => {
    expect(broadcastHint(draft({ source_name: "見本番組", episode_title: "特別編" }))).toBeNull();
    expect(broadcastHint(draft({ episode_title: "#1" }))).toBeNull();
    expect(broadcastHint({})).toBeNull();
  });

  it("episode_role が part_of なら回の本体として紐付ける（本編の動画。決定記録 0091）", () => {
    expect(
      broadcastHint(
        draft({ source_name: "見本番組", episode_title: "#1", episode_role: "part_of" }),
      )?.role,
    ).toBe("part_of");
    expect(
      broadcastHint(draft({ source_name: "見本番組", episode_title: "#1", episode_role: "x" }))
        ?.role,
    ).toBe("about");
  });

  it("回の規則の印が無い下書きは読まない", () => {
    expect(
      broadcastHint({ context: { source_name: "見本番組", episode_title: "【26/7/6配信】#370" } }),
    ).toBeNull();
  });
});

describe("matchBroadcastWork", () => {
  const works = [
    { id: "w1", name: "見本で会おう", aliases: [] },
    { id: "w2", name: "もっと！見本で会おう", aliases: ["もっと見本"] },
    { id: "w3", name: "見本ラジオ", aliases: [] },
  ];

  it("出どころの名前が名前・別名と同じ作品", () => {
    expect(matchBroadcastWork({ sourceName: "見本で会おう", episodeTitle: "#1" }, works)?.id).toBe(
      "w1",
    );
    expect(
      matchBroadcastWork({ sourceName: "もっと!見本で会おう", episodeTitle: "#1" }, works)?.id,
    ).toBe("w2");
    expect(matchBroadcastWork({ sourceName: "もっと見本", episodeTitle: "#1" }, works)?.id).toBe(
      "w2",
    );
  });

  it("出どころが配信サービスなら、回の題名にいちばん長い名前で合う作品", () => {
    expect(
      matchBroadcastWork(
        { sourceName: "見本配信", episodeTitle: "もっと！見本で会おう #391" },
        works,
      )?.id,
    ).toBe("w2");
    expect(
      matchBroadcastWork({ sourceName: "見本配信", episodeTitle: "見本で会おう #370" }, works)?.id,
    ).toBe("w1");
  });

  it("決まらなければ null", () => {
    expect(matchBroadcastWork({ sourceName: "見本配信", episodeTitle: "#370" }, works)).toBeNull();
    expect(
      matchBroadcastWork({ sourceName: "見本配信", episodeTitle: "見本ラジオ・見本で会おう" }, [
        { id: "a", name: "見本ラジオ", aliases: [] },
        { id: "b", name: "見本の会", aliases: ["見本で会う"] },
        { id: "c", name: "見本の街", aliases: ["見本ラジオ"] },
      ]),
    ).toBeNull();
  });
});

describe("withEpisodeLink", () => {
  const base: DraftInput = { version: 1, post: { classification: "public" } };
  const eventId = "00000000-0000-4000-8000-000000000001";

  it("回への about の候補を、規則の出どころで足す", () => {
    const next = withEpisodeLink(base, eventId, { number: 1 });
    expect(next.links).toEqual([
      {
        from: "post",
        to_type: "event",
        to_id: eventId,
        role: "about",
        origin: "rule",
        confidence: 1,
        accepted: true,
        evidence: { rule: BROADCAST_EPISODE_RULE, number: 1 },
      },
    ]);
  });

  it("役割を渡せば、その役割で足す", () => {
    expect(withEpisodeLink(base, eventId, {}, "part_of").links?.[0]?.role).toBe("part_of");
  });

  it("同じ回への紐付けがあれば足さない", () => {
    const once = withEpisodeLink(base, eventId, {});
    expect(withEpisodeLink(once, eventId, {})).toBe(once);
  });
});

describe("withBroadcastDate", () => {
  const base: DraftInput = { version: 1, post: { classification: "public" } };

  it("投稿の日付が空なら、配信日を日の精度で入れる", () => {
    expect(withBroadcastDate(base, { date: "2026-07-06" }).post).toEqual({
      classification: "public",
      published_date: "2026-07-06",
      published_date_precision: "day",
    });
  });

  it("日付・日時が既にある・配信日が読めないときは変えない", () => {
    const dated: DraftInput = {
      ...base,
      post: { ...base.post, published_date: "2026-01-02", published_date_precision: "day" },
    };
    expect(withBroadcastDate(dated, { date: "2026-07-06" })).toBe(dated);
    const timed: DraftInput = {
      ...base,
      post: { ...base.post, published_at: "2026-01-02T10:00:00+09:00" },
    };
    expect(withBroadcastDate(timed, { date: "2026-07-06" })).toBe(timed);
    expect(withBroadcastDate(base, { date: null })).toBe(base);
  });
});
