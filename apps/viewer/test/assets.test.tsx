// 素材の一覧（アセットの画面。デモ版の窓口で確かめる）。人物・投稿はすべて架空
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import type { AssetCard, Viewer } from "../src/source/types.ts";

afterEach(cleanup);

const member: Viewer = {
  name: "試験 参加者",
  isMember: true,
  isAdmin: false,
  canWork: true,
  discordUserId: null,
};

function open(viewer: Viewer = member, path = "/assets") {
  const source = new DemoSource(0);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Ctx.Provider value={{ source, viewer }}>
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  return { source, router };
}

const tiles = () => within(screen.getByRole("list", { name: "素材" })).getAllByRole("listitem");

describe("アセットの一覧", () => {
  it("画像を並べ、押すと投稿を開ける。種類と情報源で絞れる", async () => {
    const user = userEvent.setup();
    const { router } = open();
    await screen.findByRole("list", { name: "素材" });
    const images = tiles().length;
    expect(images).toBeGreaterThan(0);
    for (const tile of tiles()) expect(tile.querySelector("img")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "すべて" }));
    await waitFor(() => expect(tiles().length).toBeGreaterThan(images));
    expect(router.state.location.search).toBe("?type=all");

    const channel = screen.getByLabelText<HTMLSelectElement>("情報源");
    await waitFor(() => expect(channel.options.length).toBeGreaterThan(1));
    await user.selectOptions(channel, "公式ブログ（架空）");
    await waitFor(() =>
      tiles().forEach((t) => expect(t.textContent).toContain("公式ブログ（架空）")),
    );
    const first = within(tiles()[0]!).getAllByRole("link")[0]!;
    await user.click(first);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/posts\//));
  });

  it("原文（HTML）は、ページ 1 件を 1 行にして、題名・情報源・元のサイト・保存した日・大きさを出す", async () => {
    const user = userEvent.setup();
    const { router } = open(member, "/assets?type=webpage");
    await screen.findByRole("list", { name: "素材" });
    const rows = tiles();
    expect(rows.length).toBeGreaterThan(0);
    // 画像のタイルではなく、行の一覧
    for (const row of rows) {
      expect(row.querySelector("img")).toBeNull();
      expect(row.className).toContain("asset-page");
    }
    const row = rows.find((r) => r.textContent?.includes("月刊ミホン"))!;
    expect(row.textContent).toContain("example.com");
    expect(row.textContent).toContain("に保存");
    expect(row.textContent).toContain("1.8 MB");
    expect(
      within(row)
        .getByRole("link", { name: /元のページ/ })
        .getAttribute("href"),
    ).toContain("https://example.com/");
    await user.click(within(row).getAllByRole("link")[0]!);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/posts\//));
  });

  it("画像を押すと、その場で大きく開き、横に投稿・写っている人などの紐付きを出す。前後に移れ、Esc で閉じる", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole("list", { name: "素材" });
    const zooms = screen.getAllByRole("button", { name: /の画像を大きく開く/ });
    expect(zooms.length).toBeGreaterThan(1);

    await user.click(zooms[0]!);
    const viewer = await screen.findByRole("dialog", { name: "元の画像" });
    expect(within(viewer).getByRole("img")).toBeTruthy();
    const aside = within(viewer).getByRole("complementary", { name: "紐付いているもの" });
    expect(within(aside).getByText("投稿")).toBeTruthy();
    // 投稿の画面へのリンクと、紐付いている人
    expect(within(aside).getAllByRole("link")[0]!.getAttribute("href")).toMatch(/^\/posts\//);
    // 紐付きを読み終えると、投稿のほかに人・出来事などの見出しが並ぶ
    await waitFor(() =>
      expect(within(aside).getAllByRole("heading", { level: 4 }).length).toBeGreaterThan(1),
    );

    await user.click(within(viewer).getByRole("button", { name: "次の画像" }));
    expect(within(viewer).getByText(/2 \/ /)).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "元の画像" })).toBeNull());
  });

  it("参加者として登録されていない人には、一覧もメニューも出さない", async () => {
    open({ ...member, isMember: false });
    expect(
      await screen.findByText("素材の一覧は、参加者として登録された人だけが見られます。"),
    ).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "画面" });
    expect(within(nav).queryByRole("link", { name: "素材" })).toBeNull();
  });
});

describe("素材の一覧の絞り込み・並べ方・件数（Issue #221）", () => {
  const titles = () => tiles().map((t) => t.querySelector(".asset-tile-title")?.textContent ?? "");
  const status = () => screen.getByRole("status").textContent ?? "";

  it("件数を出し、並べ方を選ぶと URL に残り、その順に並ぶ", async () => {
    const user = userEvent.setup();
    const { source, router } = open();
    await screen.findByRole("list", { name: "素材" });
    const all = await source.listAssets({ mediaType: "image" }, { offset: 0, limit: 60 });
    expect(status()).toBe(`画像 ${all.total} 枚`);

    await user.selectOptions(screen.getByLabelText("並び"), "投稿の古い順");
    expect(router.state.location.search).toBe("?sort=published_asc");
    const oldest = await source.listAssets(
      { mediaType: "image", sort: "published_asc" },
      { offset: 0, limit: 60 },
    );
    await waitFor(() =>
      expect(titles()).toEqual(oldest.items.map((a) => a.postTitle?.trim() || "（題名なし）")),
    );
    expect(titles()).not.toEqual(all.items.map((a) => a.postTitle?.trim() || "（題名なし）"));
  });

  it("撮影した人で絞ると、その人が撮影した素材だけになり、絞り込みを外せる", async () => {
    const user = userEvent.setup();
    const { router } = open();
    await screen.findByRole("list", { name: "素材" });
    const select = await screen.findByLabelText<HTMLSelectElement>("撮影した人");
    await user.selectOptions(select, "見本 カメラマン");
    await waitFor(() => expect(status()).toBe("画像 3 枚（絞り込んでいます） 絞り込みを外す"));
    expect(new Set(titles())).toEqual(new Set(["『月刊ミホン』2026 年 11 月号"]));
    expect(router.state.location.search).toMatch(/^\?photographer=/);

    await user.click(screen.getByRole("button", { name: "絞り込みを外す" }));
    await waitFor(() => expect(status()).toMatch(/^画像 \d+ 枚$/));
    expect(router.state.location.search).toBe("");
  });

  it("年と月で、投稿の日付（JST）の範囲に絞る。月は年を選ぶまで選べない", async () => {
    const user = userEvent.setup();
    const { source, router } = open();
    await screen.findByRole("list", { name: "素材" });
    const month = screen.getByLabelText<HTMLSelectElement>("月");
    expect(month.disabled).toBe(true);
    const year = screen.getByLabelText<HTMLSelectElement>("年");
    await waitFor(() => expect(year.options.length).toBeGreaterThan(1));
    await user.selectOptions(year, "2026 年");
    await waitFor(() => expect(month.disabled).toBe(false));
    await user.selectOptions(month, "9 月");
    expect(router.state.location.search).toBe("?year=2026&month=9");
    const september = await source.listAssets(
      { mediaType: "image", year: 2026, month: 9 },
      { offset: 0, limit: 60 },
    );
    expect(september.total).toBeGreaterThan(0);
    await waitFor(() => expect(status()).toContain(`画像 ${september.total} 枚`));
    for (const a of september.items) {
      expect((a.publishedAt ?? a.publishedDate ?? "").slice(0, 7)).toBe("2026-09");
    }

    // 年を外すと、月も外れる
    await user.selectOptions(year, "指定しない");
    expect(router.state.location.search).toBe("");
  });

  it("出来事を題名で探して選ぶと、その出来事（日程を含む）の素材に絞り、外せる", async () => {
    const user = userEvent.setup();
    const { router } = open();
    await screen.findByRole("list", { name: "素材" });
    const group = screen.getByRole("group", { name: "出来事で絞る" });
    await user.type(within(group).getByLabelText("出来事"), "冬の試験公演");
    const candidates = await within(group).findByRole("list", { name: "出来事の候補" });
    await user.click(within(candidates).getAllByRole("button", { name: /^冬の試験公演/ })[0]!);
    await waitFor(() => expect(router.state.location.search).toMatch(/^\?event=/));
    expect(await within(group).findByRole("link", { name: /冬の試験公演/ })).toBeTruthy();
    await waitFor(() => expect(new Set(titles())).toEqual(new Set(["はじめての公演"])));

    await user.click(within(group).getByRole("button", { name: "出来事で絞るのをやめる" }));
    expect(router.state.location.search).toBe("");
  });

  it("URL の条件から開ける（出来事の画面などからのリンク）", async () => {
    open(member, "/assets?type=video&event=e1000000-0000-4000-8000-000000000003");
    await waitFor(() => expect(status()).toBe("動画 1 本（絞り込んでいます） 絞り込みを外す"));
  });
});

describe("アセットの一覧の動画・音声", () => {
  const card = (over: Partial<AssetCard>): AssetCard => ({
    id: "v1",
    postId: null,
    postTitle: "架空の CM",
    channelName: "架空の情報源",
    publishedAt: null,
    publishedDate: "2026-10-01",
    mediaType: "video",
    title: null,
    imageUrl: null,
    openUrl: "https://drive.example/v1",
    pageUrl: null,
    byteSize: 1_000,
    savedAt: null,
    hasPoster: true,
    durationMs: 30_000,
    ...over,
  });

  it("表紙のある動画は縮めた画像を出し、押すとその場で大きく開いて再生する。音声のタブがある", async () => {
    const source = new DemoSource(0);
    vi.spyOn(source, "listAssets").mockResolvedValue({
      items: [
        card({}),
        card({ id: "a1", mediaType: "audio", hasPoster: false, postTitle: "架空の声" }),
      ],
      hasMore: false,
      total: 2,
    });
    const thumbnail = vi.fn((id: string) =>
      Promise.resolve({ url: `blob:thumb-${id}`, release: () => {} }),
    );
    const media = vi.fn((id: string) => Promise.resolve({ url: `blob:${id}`, release: () => {} }));
    Object.assign(source, { assetThumbnail: thumbnail, assetMedia: media });
    const router = createMemoryRouter(routes, { initialEntries: ["/assets?type=all"] });
    render(
      <Ctx.Provider value={{ source, viewer: member }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    expect(await screen.findByRole("tab", { name: "音声" })).toBeTruthy();
    const play = await screen.findByRole("button", { name: "「架空の CM」の動画を再生する" });
    await waitFor(() =>
      expect(play.querySelector("img")?.getAttribute("src")).toBe("blob:thumb-v1"),
    );
    // 表紙の無い音声は縮めた画像を読まない
    expect(thumbnail).not.toHaveBeenCalledWith("a1");
    expect(within(play).getByText("0:30")).toBeTruthy();

    await userEvent.click(play);
    const dialog = await screen.findByRole("dialog", { name: "動画" });
    expect(media).toHaveBeenCalledWith("v1");
    const video = await within(dialog).findByLabelText("架空の CM");
    expect(video.tagName).toBe("VIDEO");
    expect(within(dialog).getByRole("link", { name: /保存先で開く/ })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "動画" })).toBeNull());

    await userEvent.click(screen.getByRole("button", { name: "「架空の声」の音声を再生する" }));
    const audio = await within(await screen.findByRole("dialog", { name: "音声" })).findByLabelText(
      "架空の声",
    );
    expect(audio.tagName).toBe("AUDIO");
  });
});
