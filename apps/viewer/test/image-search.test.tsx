// 画像で探す（逆引き 段階 1。Issue #226）。デモ版の窓口に探す関数を足して確かめる。投稿・出来事はすべて架空
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import type { ImageLookupMatch, Viewer } from "../src/source/types.ts";

afterEach(cleanup);
beforeEach(() => {
  // jsdom には画像の URL を作る関数が無い
  URL.createObjectURL = vi.fn(() => "blob:picked");
  URL.revokeObjectURL = vi.fn();
});

const viewer: Viewer = {
  name: "試験 閲覧者",
  isMember: true,
  isAdmin: false,
  canWork: false,
  discordUserId: null,
};

const match = (over: Partial<ImageLookupMatch>): ImageLookupMatch => ({
  assetId: "c1000000-0000-4000-8000-000000000002",
  distance: 0,
  postId: "b1000000-0000-4000-8000-000000000001",
  postTitle: "はじめての公演",
  channelName: "公式ブログ（架空）",
  publishedAt: "2026-09-02T20:15:00+09:00",
  publishedDate: null,
  events: [
    {
      id: "e1000000-0000-4000-8000-000000000003",
      title: "冬の試験公演",
      parentTitle: null,
      startsOn: "2026-12-01",
    },
  ],
  ...over,
});

function open(source: DemoSource, who: Viewer = viewer, path = "/search/image") {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Ctx.Provider value={{ source, viewer: who }}>
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  return router;
}

const image = () => new File([new Uint8Array([1, 2, 3])], "seen.jpg", { type: "image/jpeg" });

describe("画像で探す", () => {
  it("画像を選ぶと、見た目が似た画像を近い順に、投稿・日付・出来事への行き先と並べる", async () => {
    const user = userEvent.setup();
    const source = new DemoSource(0);
    const lookup = vi.fn(() =>
      Promise.resolve([
        match({}),
        match({
          assetId: "c1000000-0000-4000-8000-000000000003",
          distance: 7,
          postTitle: "『月刊ミホン』2026 年 11 月号",
          postId: "b1000000-0000-4000-8000-000000000002",
          events: [],
        }),
      ]),
    );
    Object.assign(source, { lookupImage: lookup });
    open(source);

    await user.upload(await screen.findByLabelText("探す画像を選ぶ"), image());
    const found = await screen.findByRole("region", { name: "見た目が似た画像" });
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ name: "seen.jpg" }));
    expect(within(found).getByText("見た目が似た画像 2 件")).toBeTruthy();
    const rows = within(found).getAllByRole("listitem");
    expect(
      within(rows[0]!).getByRole("link", { name: "はじめての公演" }).getAttribute("href"),
    ).toBe("/posts/b1000000-0000-4000-8000-000000000001");
    expect(
      within(rows[0]!)
        .getByRole("link", { name: /冬の試験公演/ })
        .getAttribute("href"),
    ).toBe("/events/e1000000-0000-4000-8000-000000000003");
    expect(rows[0]!.textContent).toContain("同じ見た目");
    expect(rows[1]!.textContent).toContain("似ている");
    expect(screen.getByRole("img", { name: "渡した画像" }).getAttribute("src")).toBe("blob:picked");
  });

  it("似た画像が無ければ、入っていないと分かるように出す。失敗したら理由を出す", async () => {
    const user = userEvent.setup();
    const source = new DemoSource(0);
    const lookup = vi
      .fn<(image: Blob) => Promise<ImageLookupMatch[]>>()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("画像として読めませんでした"));
    Object.assign(source, { lookupImage: lookup });
    open(source);

    await user.upload(await screen.findByLabelText("探す画像を選ぶ"), image());
    expect(await screen.findByText(/アーカイブには入っていません/)).toBeTruthy();
    await user.upload(screen.getByLabelText("探す画像を選ぶ"), image());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "探せませんでした: 画像として読めませんでした",
    );
  });

  it("貼り付けた画像でも探せる", async () => {
    const source = new DemoSource(0);
    const lookup = vi.fn(() => Promise.resolve([match({})]));
    Object.assign(source, { lookupImage: lookup });
    open(source);
    await screen.findByLabelText("探す画像を選ぶ");

    const file = image();
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { items: [{ kind: "file", type: "image/jpeg", getAsFile: () => file }] },
    });
    fireEvent(window, paste);
    await waitFor(() => expect(lookup).toHaveBeenCalledWith(file));
    expect(await screen.findByText("貼り付けた画像")).toBeTruthy();
  });

  it("デモ版では使えないと出し、検索の画面から開ける。参加者でない人には出さない", async () => {
    const user = userEvent.setup();
    const router = open(new DemoSource(0), viewer, "/search");
    await user.click(await screen.findByRole("link", { name: "画像を渡して探す" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/search/image"));
    expect(await screen.findByText("この版（デモ版）では、画像で探せません。")).toBeTruthy();
    cleanup();

    open(new DemoSource(0), { ...viewer, isMember: false });
    expect(
      await screen.findByText("画像で探す画面は、参加者として登録された人だけが使えます。"),
    ).toBeTruthy();
  });
});
