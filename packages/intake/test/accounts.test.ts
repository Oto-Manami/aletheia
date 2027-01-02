// 投稿したアカウントの読み取り（設計書 決定記録 0078）。アカウントはすべて架空
import { describe, expect, it } from "vitest";
import {
  askAccountConfig,
  normalizeAccount,
  postedAccountOf,
  postedAccounts,
  withPostedAccount,
} from "../src/accounts.ts";

describe("投稿したアカウント", () => {
  it("X・YouTube・TikTok・Instagram の文脈から「サービス:アカウント」を小文字で返す", () => {
    expect(
      postedAccounts({
        context: { x_author: { id: "1", name: "架空の雑誌", screen_name: "Kakuu_Mag" } },
      }),
    ).toEqual(["x:kakuu_mag"]);
    expect(
      postedAccounts({
        context: { youtube_channel: { id: "UCabc", handle: "@KakuuTV", name: "架空 TV" } },
      }),
    ).toEqual(["youtube:kakuutv", "youtube:ucabc"]);
    expect(postedAccounts({ context: { tiktok_author: { handle: "kakuu" } } })).toEqual([
      "tiktok:kakuu",
    ]);
    expect(
      postedAccounts({ context: { instagram_author: { username: "Kakuu.Official" } } }),
    ).toEqual(["instagram:kakuu.official"]);
    expect(postedAccounts({})).toEqual([]);
    expect(postedAccounts({ context: { x_author: "壊れた値" } })).toEqual([]);
  });

  it("属性の書き方の揺れ（大文字・先頭の @）をそろえる", () => {
    expect(normalizeAccount("X:@Kakuu_Mag")).toBe("x:kakuu_mag");
    expect(normalizeAccount("youtube:UCabc")).toBe("youtube:ucabc");
    expect(normalizeAccount("サービス無し")).toBeNull();
  });
});

describe("出典元のアカウントを人が選ぶ（決定記録 0102）", () => {
  it("情報源の設定から、必ず確かめるサービスを読む", () => {
    expect(askAccountConfig({ ask_account: "instagram" })).toBe("instagram");
    expect(askAccountConfig({ ask_account: "知らないサービス" })).toBeNull();
    expect(askAccountConfig({ ask_account: true })).toBeNull();
    expect(askAccountConfig({ url_patterns: [] })).toBeNull();
    expect(askAccountConfig(null)).toBeNull();
  });

  it("選んだアカウントは、取得のときと同じ場所に入る（ほかの文脈は残す）", () => {
    const before = { context: { memo: "架空のメモ", instagram_author: { username: "chigau" } } };
    const after = withPostedAccount(before, "instagram", "kakuu.official");
    expect(after.context).toEqual({
      memo: "架空のメモ",
      instagram_author: { username: "kakuu.official" },
    });
    expect(postedAccounts(after)).toEqual(["instagram:kakuu.official"]);
    expect(postedAccountOf(after, "instagram")).toBe("kakuu.official");
    expect(postedAccountOf(after, "x")).toBeNull();
    expect(before.context.instagram_author.username).toBe("chigau");
    for (const service of ["x", "youtube", "tiktok"] as const) {
      expect(postedAccounts(withPostedAccount({}, service, "kakuu"))).toEqual([`${service}:kakuu`]);
    }
  });

  it("分からないときは、アカウントだけを消す", () => {
    const before = { context: { memo: "架空のメモ", instagram_author: { username: "chigau" } } };
    expect(withPostedAccount(before, "instagram", null).context).toEqual({ memo: "架空のメモ" });
  });
});
