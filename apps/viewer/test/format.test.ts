import { describe, expect, it } from "vitest";
import {
  clipLabel,
  eventDateLabel,
  formatDate,
  formatInstant,
  formatPublished,
  MAX_PREVIEW_BYTES,
  pageLabel,
  tooLargeToPreview,
} from "../src/format.ts";

describe("表示の書式", () => {
  it("出来事の日付の範囲は、終わりの側で同じ年・月を繰り返さない", () => {
    expect(eventDateLabel("2026-12-01", "2026-12-02", "day")).toBe("2026年12月1日〜2日");
    expect(eventDateLabel("2026-11-30", "2026-12-02", "day")).toBe("2026年11月30日〜12月2日");
    expect(eventDateLabel("2026-12-30", "2027-01-02", "day")).toBe("2026年12月30日〜2027年1月2日");
    expect(eventDateLabel("2026-09-01", "2026-10-01", "month")).toBe("2026年9月〜10月");
    expect(eventDateLabel("2026-01-01", "2026-12-31", "year")).toBe("2026年");
    expect(eventDateLabel("2026-12-01", "2026-12-01", "day")).toBe("2026年12月1日");
    expect(eventDateLabel("2026-12-01", null, null)).toBe("2026年12月1日");
  });

  it("日時は JST で表示する（UTC の日付をまたぐ場合も）", () => {
    expect(formatInstant("2026-10-15T15:30:00Z")).toBe("2026年10月16日 00:30");
    expect(formatInstant("2026-10-15T21:58:00+09:00")).toBe("2026年10月15日 21:58");
  });

  it("日付は精度に合わせて表示する", () => {
    expect(formatDate("2026-10-01", "month")).toBe("2026年10月");
    expect(formatDate("2026-01-01", "year")).toBe("2026年");
    expect(formatDate("2026-10-14", "day")).toBe("2026年10月14日");
  });

  it("投稿の日付は、日時があれば日時を使う", () => {
    expect(
      formatPublished({
        publishedAt: null,
        publishedDate: "2026-09-14",
        publishedDatePrecision: "day",
      }),
    ).toBe("2026年9月14日");
    expect(formatPublished({})).toBeNull();
  });

  it("誌面のページと、映像の切り出しの範囲", () => {
    expect(pageLabel({ page_from: 12, page_to: 13 })).toBe("p.12–13");
    expect(pageLabel({ page_from: 14 })).toBe("p.14");
    expect(pageLabel({ page_label: "表紙", page_from: 1 })).toBe("表紙");
    expect(pageLabel({})).toBeNull();
    expect(clipLabel({ clip_from: 312, clip_to: 498 })).toBe("5:12–8:18");
  });
});

describe("承認の画面で再生する大きさ（決定記録 0091）", () => {
  it("上限を超える動画・音声は再生しない。大きさが分からなければ再生してみる", () => {
    expect(tooLargeToPreview(MAX_PREVIEW_BYTES)).toBe(false);
    expect(tooLargeToPreview(MAX_PREVIEW_BYTES + 1)).toBe(true);
    expect(tooLargeToPreview(undefined)).toBe(false);
  });
});
