// 出典元のアカウントを承認の画面で必ず確かめる（設計書 決定記録 0102）。アカウント・人物はすべて架空
import type { DraftInput } from "@aletheia/intake/draft";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { Ctx } from "../src/context.tsx";
import { clearLoadCache } from "../src/load-cache.ts";
import { bulkApprovable } from "../src/pages/IntakeList.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import { PEOPLE } from "../src/source/demo-data.ts";
import {
  groupPostedAccounts,
  postedAccountsOf,
  typedAccount,
} from "../src/source/posted-accounts.ts";
import { reviewItems, reviewReasons } from "../src/source/summarize.ts";
import { authorsOf, setPostedAccount } from "../src/source/tags.ts";

afterEach(() => {
  cleanup();
  clearLoadCache();
});

const INSTAGRAM = "d1000000-0000-4000-8000-000000000019";
const OWNER = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";

const post = (
  links: DraftInput["links"] = [],
  context: Record<string, unknown> = {},
): DraftInput => ({
  version: 1,
  post: { title: "架空の投稿", published_date: "2026-10-15", classification: "public" },
  assets: [],
  links,
  context,
});

const byRule = {
  from: "post" as const,
  to_type: "entity" as const,
  to_id: OWNER,
  role: "author",
  origin: "rule" as const,
  confidence: 1,
  accepted: true,
  evidence: { rule: "account_owner", account: "instagram:example_a" },
};

const account = (draft: DraftInput) =>
  reviewItems(draft, draft, "instagram").find((i) => i.kind === "posted_account");

describe("出典元のアカウントの確認", () => {
  it("設定のある情報源では、分かっているときも必ず先頭に出す。無い情報源では出さない", () => {
    const known = post([byRule], { instagram_author: { username: "Example_A" } });
    expect(reviewItems(known, known, "instagram")[0]).toEqual({
      key: "account",
      kind: "posted_account",
      service: "instagram",
      account: "example_a",
      resolved: true,
    });
    expect(reviewReasons(known, "instagram")).toEqual([]);
    expect(reviewItems(known).some((i) => i.kind === "posted_account")).toBe(false);
  });

  it("発信者が付いていなければ、アカウントが分かっていても確かめ終わらない", () => {
    expect(account(post())?.resolved).toBe(false);
    expect(account(post([], { instagram_author: { username: "example_a" } }))?.resolved).toBe(
      false,
    );
    expect(account(post([{ ...byRule, accepted: false }]))?.resolved).toBe(false);
    expect(reviewReasons(post(), "instagram")).toContain("出典元");
  });

  it("選んだアカウントの持ち主を、前の発信者と入れ替えて付ける", () => {
    const before = post([byRule], { memo: "架空", instagram_author: { username: "example_a" } });
    const after = setPostedAccount(before, "instagram", { account: "example_b", ownerId: OTHER });
    expect(after.links).toEqual([
      {
        from: "post",
        to_type: "entity",
        to_id: OTHER,
        role: "author",
        origin: "human",
        confidence: 1,
        accepted: true,
        evidence: { account: "instagram:example_b" },
      },
    ]);
    expect(after.context).toEqual({ memo: "架空", instagram_author: { username: "example_b" } });
    expect(account(after)).toMatchObject({ account: "example_b", resolved: true });
  });

  it("規則と同じものを選び直しても、規則の根拠を残す", () => {
    const before = post([byRule], { instagram_author: { username: "example_a" } });
    const same = setPostedAccount(before, "instagram", { account: "example_a", ownerId: OWNER });
    expect(same.links).toEqual([byRule]);
  });

  it("持ち主の無いアカウント・分からないは、発信者を付けずに確かめた印を残す", () => {
    const before = post([byRule], { instagram_author: { username: "example_a" } });
    const noOwner = setPostedAccount(before, "instagram", { account: "example_c", ownerId: null });
    expect(authorsOf(noOwner)).toEqual([]);
    expect(account(noOwner)).toMatchObject({ account: "example_c", resolved: true });
    const unknown = setPostedAccount(before, "instagram", { account: null, ownerId: null });
    expect(unknown.context).toEqual({ posted_account_checked: true });
    expect(account(unknown)).toMatchObject({ account: null, resolved: true });
    // 後から持ち主のあるアカウントを選べば、印は要らない
    const chosen = setPostedAccount(unknown, "instagram", { account: "example_a", ownerId: OWNER });
    expect(chosen.context).not.toHaveProperty("posted_account_checked");
  });
});

describe("選ぶ欄の候補", () => {
  const rows = [
    { id: "p1", type: "person", canonical_name: "試験 花子", accounts: ["Instagram:@Example_A"] },
    { id: "g1", type: "group", canonical_name: "試験グループ", accounts: ["instagram:example_g"] },
    { id: "w1", type: "work", canonical_name: "架空の雑誌", accounts: ["x:example_mag"] },
    { id: "o1", type: "organization", canonical_name: "架空の会社", accounts: "壊れた値" },
    { id: "o2", type: "organization", canonical_name: "架空の催し", accounts: ["instagram:ev"] },
  ];

  it("そのサービスのアカウントだけを、書き方をそろえて種類ごとに並べる", () => {
    const accounts = postedAccountsOf(rows, "instagram");
    expect(accounts.map((a) => a.account)).toEqual(["example_a", "example_g", "ev"]);
    expect(groupPostedAccounts(accounts).map((g) => [g.label, g.accounts.length])).toEqual([
      ["グループ", 1],
      ["組織（イベントの主催・企業など）", 1],
      ["人物", 1],
    ]);
  });

  it("手で書いたアカウント名は @ と大文字をそろえ、名前の形でなければ受け付けない", () => {
    expect(typedAccount(" @Example.Official_ ")).toBe("example.official_");
    expect(typedAccount("https://example.com/a")).toBeNull();
    expect(typedAccount("二つ の語")).toBeNull();
    expect(typedAccount("@")).toBeNull();
  });
});

describe("承認の画面で出典元を選ぶ", () => {
  async function openInstagram() {
    const source = new DemoSource(0);
    const router = createMemoryRouter(routes, { initialEntries: [`/intake/${INSTAGRAM}`] });
    render(
      <Ctx.Provider
        value={{
          source,
          viewer: {
            name: "試験 運営者",
            isMember: true,
            isAdmin: true,
            canWork: true,
            discordUserId: null,
          },
        }}
      >
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    const checklist = await screen.findByRole("region", { name: "確認すること" });
    const select = await within(checklist).findByRole("combobox", { name: "出典元のアカウント" });
    await waitFor(() => expect(select).toHaveProperty("disabled", false));
    return { source, checklist, select };
  }

  it("一覧に「出典元」を出し、まとめて承認の対象から外す", async () => {
    const item = (await new DemoSource(0).listIntake("pending")).find((i) => i.id === INSTAGRAM)!;
    expect(item.reviewReasons[0]).toBe("出典元");
    // ほかに確かめることが無くても、出典元が決まるまではまとめて承認できない
    const only = item.reviewReasons.filter((r) => r === "出典元");
    expect(bulkApprovable({ ...item, untaggedImages: 0, reviewReasons: only })).toBe(false);
  });

  it("アカウントを選ぶと書いた人に入り、選び直せる", async () => {
    const user = userEvent.setup();
    const { checklist, select } = await openInstagram();
    expect(screen.getByRole("button", { name: "承認する" })).toHaveProperty("disabled", true);
    await user.selectOptions(select, "見本 さくら（@example.sakura）");
    expect(within(checklist).getByText("@example.sakura")).toBeTruthy();
    const record = screen.getByRole("region", { name: "この記事で記録すること" });
    expect(within(record).getByText("見本 さくら", { selector: "dd" })).toBeTruthy();

    await user.click(within(checklist).getByRole("button", { name: "選び直す" }));
    await user.click(within(checklist).getByRole("button", { name: "やめる" }));
    expect(within(checklist).getByText("@example.sakura")).toBeTruthy();
    await user.click(within(checklist).getByRole("button", { name: "選び直す" }));
    await user.click(within(checklist).getByRole("button", { name: "分からない" }));
    expect(within(checklist).getByText("分からない")).toBeTruthy();
    expect(within(record).getByText("（なし）")).toBeTruthy();
  });

  it("一覧に無いアカウントを書ける。登録されている名前なら持ち主も付く", async () => {
    const user = userEvent.setup();
    const { checklist, select } = await openInstagram();
    await user.selectOptions(select, "一覧に無いアカウントを書く");
    const input = within(checklist).getByRole("textbox", { name: "アカウント名" });
    const decide = within(checklist).getByRole("button", { name: "決める" });
    expect(decide).toHaveProperty("disabled", true);
    await user.type(input, "@Example_Brand{Enter}");
    expect(within(checklist).getByText("@example_brand")).toBeTruthy();
    expect(within(checklist).getByText(/持ち主の登録なし/)).toBeTruthy();

    await user.click(within(checklist).getByRole("button", { name: "選び直す" }));
    await user.selectOptions(
      within(checklist).getByRole("combobox", { name: "出典元のアカウント" }),
      "一覧に無いアカウントを書く",
    );
    await user.type(
      within(checklist).getByRole("textbox", { name: "アカウント名" }),
      "example_yui",
    );
    await user.click(within(checklist).getByRole("button", { name: "決める" }));
    expect(within(checklist).getByText(/仮名 ゆい/)).toBeTruthy();
  });

  it("選んだ出典元は、承認した下書きに発信者とアカウントで残る", async () => {
    const source = new DemoSource(0);
    const detail = await source.getIntake(INSTAGRAM);
    const draft = setPostedAccount(detail.draft, "instagram", {
      account: "example_yui",
      ownerId: PEOPLE.yui,
    });
    await source.decide(INSTAGRAM, "approve", {
      draft: { ...draft, post: { ...draft.post, published_date: "2026-10-15" } },
    });
    const after = await source.getIntake(INSTAGRAM);
    expect(authorsOf(after.draft)).toEqual([PEOPLE.yui]);
    expect(after.draft.context).toEqual({ instagram_author: { username: "example_yui" } });
  });
});
