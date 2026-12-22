// 検索の画面（デモ版の窓口で確かめる）。人物・投稿はすべて架空
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import type { SearchHit, Viewer } from "../src/source/types.ts";

afterEach(cleanup);

const member: Viewer = {
  name: "試験 参加者",
  isMember: true,
  isAdmin: false,
  canWork: false,
  discordUserId: null,
};

function open(path: string, source = new DemoSource(0)) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Ctx.Provider value={{ source, viewer: member }}>
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  return { source, router };
}

/** 本文などの結果の投稿の題名（画面の順） */
async function textTitles(): Promise<string[]> {
  const region = await screen.findByRole("region", { name: "本文などに当てはまるもの" });
  await within(region).findByText(/本文などに \d+ 件/);
  return within(region)
    .queryAllByRole("listitem")
    .map((li) => li.querySelector(".hit-meta a")?.textContent ?? "");
}

describe("検索", () => {
  it("投稿の題名でも探せ、題名が当てはまる投稿を先に出す（Issue #66）", async () => {
    const { source } = open(`/search?q=${encodeURIComponent("はじめての")}`);
    const titles = await screen.findByRole("region", { name: "題名が当てはまる投稿" });
    const link = within(titles).getByRole("link", { name: "はじめての公演" });
    const [hit] = await source.searchPostTitles("はじめての");
    expect(link.getAttribute("href")).toBe(`/posts/${hit!.postId}`);
  });

  it("全角・半角や大文字・小文字の違いを区別しない", async () => {
    const source = new DemoSource(0);
    const [a] = await source.searchPostTitles("はじめての");
    expect(a).toBeTruthy();
    expect(await source.searchPostTitles("ＨＡＪＩＭＥ")).toEqual(
      await source.searchPostTitles("hajime"),
    );
  });
});

describe("検索の名前・絞り込み・並べ方・続き（Issue #220）", () => {
  it("出来事・人物の名前で探すと、名前が当てはまるものに出る", async () => {
    open(`/search?q=${encodeURIComponent("冬の試験公演")}`);
    const names = await screen.findByRole("region", { name: "名前が当てはまるもの" });
    const events = within(names).getByRole("group", { name: "出来事" });
    const link = within(events).getByRole("link", { name: "冬の試験公演（架空ホール）" });
    expect(link.getAttribute("href")).toBe("/events/e1000000-0000-4000-8000-000000000003");
    cleanup();

    open(`/search?q=${encodeURIComponent("花子")}`);
    const people = within(
      await screen.findByRole("region", { name: "名前が当てはまるもの" }),
    ).getByRole("group", { name: "人物" });
    expect(within(people).getByRole("link", { name: "試験 花子" })).toBeTruthy();
  });

  it("本文などを新しい順・古い順に並べ、書いた人・情報源の種類・期間で絞れ、条件は URL に残る", async () => {
    const user = userEvent.setup();
    const { router } = open(`/search?q=${encodeURIComponent("公演")}`);
    expect(await textTitles()).toHaveLength(2);

    await user.selectOptions(screen.getByLabelText("並び"), "新しい順");
    await waitFor(async () =>
      expect(await textTitles()).toEqual(["冬の試験公演 2 日目（配信の映像）", "はじめての公演"]),
    );
    await user.selectOptions(screen.getByLabelText("並び"), "古い順");
    await waitFor(async () =>
      expect(await textTitles()).toEqual(["はじめての公演", "冬の試験公演 2 日目（配信の映像）"]),
    );
    expect(router.state.location.search).toContain("sort=oldest");

    const author = screen.getByLabelText<HTMLSelectElement>("書いた人");
    await waitFor(() => expect(author.options.length).toBeGreaterThan(1));
    await user.selectOptions(author, "試験 花子");
    await waitFor(async () => expect(await textTitles()).toEqual(["はじめての公演"]));
    expect(screen.getByText(/本文などに 1 件（絞り込んでいます）/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "絞り込みを外す" }));
    await user.selectOptions(screen.getByLabelText("情報源の種類"), "テレビ・配信");
    await waitFor(async () =>
      expect(await textTitles()).toEqual(["冬の試験公演 2 日目（配信の映像）"]),
    );

    await user.click(screen.getByRole("button", { name: "絞り込みを外す" }));
    await user.type(screen.getByLabelText("期間の終わり"), "2026-09-30");
    await waitFor(async () => expect(await textTitles()).toEqual(["はじめての公演"]));
    expect(router.state.location.search).toContain("to=2026-09-30");
  });

  it("全部を一度に出せないときは、続きを読める", async () => {
    const user = userEvent.setup();
    const source = new DemoSource(0);
    const hit = (n: number): SearchHit => ({
      assetId: `a${n}`,
      postId: `p${n}`,
      postTitle: `架空の投稿 ${n}`,
      channelName: "架空の情報源",
      date: "2026-10-01",
      textType: "body",
      snippetHtml: `本文 ${n}`,
    });
    const search = vi
      .spyOn(source, "search")
      .mockImplementation((_q, _o, page) =>
        Promise.resolve(
          page?.offset ? { items: [hit(2)], total: 2 } : { items: [hit(1)], total: 2 },
        ),
      );
    open(`/search?q=${encodeURIComponent("本文")}`, source);
    expect(await textTitles()).toEqual(["架空の投稿 1"]);
    await user.click(screen.getByRole("button", { name: "続きを読む（残り 1 件）" }));
    await waitFor(async () => expect(await textTitles()).toEqual(["架空の投稿 1", "架空の投稿 2"]));
    expect(screen.queryByRole("button", { name: /続きを読む/ })).toBeNull();
    expect(search).toHaveBeenLastCalledWith("本文", { sort: "score" }, { offset: 1, limit: 50 });
  });
});
