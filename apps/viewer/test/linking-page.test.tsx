// 紐付けの画面（設計書 決定記録 0092）。記事・画像・出来事は見本の架空のもの
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import type { Viewer } from "../src/source/types.ts";

afterEach(cleanup);

const worker: Viewer = {
  name: "試験 作業者",
  isMember: true,
  isAdmin: false,
  canWork: true,
  discordUserId: null,
};

function open(path: string, viewer: Viewer = worker) {
  const source = new DemoSource(0);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Ctx.Provider value={{ source, viewer }}>
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  return { source, router };
}

const POST = "d0920000-0000-4000-8000-000000000001";
const images = () => within(screen.getByRole("list", { name: "画像" }));

describe("紐付けの画面", () => {
  it("メニューに出来事の付いていない画像の数を出し、記事の一覧を出す", async () => {
    open("/linking");
    expect(
      await screen.findByRole("link", { name: /紐付け.*出来事の付いていない画像 7 枚/ }),
    ).toBeTruthy();
    const list = await screen.findByRole("region", { name: "記事の一覧" });
    expect(await within(list).findByText("冬の公演、ありがとうございました")).toBeTruthy();
    expect(within(list).getByText("今日のごはん")).toBeTruthy();
    expect(within(list).getByRole("tab", { name: "まだ 3" })).toBeTruthy();
  });

  it("混ざった記事は、画像を選び直して出来事を付けていき、全部答えると次の記事へ進む", async () => {
    const user = userEvent.setup();
    const { source, router } = open(`/linking/${POST}`);
    const candidates = await screen.findByRole("region", { name: "出来事の候補" });
    // 本文の題名の一部（「冬の試験公演」）から、公演のまとまりが 1 行で候補に出て、行の中に日程が並ぶ
    const first = (await within(candidates).findAllByRole("listitem"))[0]!;
    expect(
      within(first).getByRole("button", { name: /^(?!「).*冬の試験公演（架空ホール）/ }),
    ).toBeTruthy();
    const winter = within(
      within(first).getByRole("group", { name: /冬の試験公演（架空ホール）.*の日程/ }),
    ).getByRole("button", { name: /^12\/1 1 日目/ });
    expect(within(candidates).getAllByText("本文に「冬の試験公演」").length).toBeGreaterThan(0);

    // 4 枚とも選ばれている。後ろの 2 枚を外して、前の 2 枚を公演の 1 日目に付ける
    expect(images().getAllByRole("button", { pressed: true })).toHaveLength(4);
    await user.click(images().getByRole("button", { name: "画像 3（選んでいます）" }));
    await user.click(images().getByRole("button", { name: "画像 4（選んでいます）" }));
    await user.click(winter);
    expect(
      await screen.findByText("2 枚を「冬の試験公演 1 日目（2026年12月1日）」に付けました"),
    ).toBeTruthy();
    expect(
      within(await screen.findByRole("list", { name: "画像 1 の出来事" })).getByText(
        /冬の試験公演/,
      ),
    ).toBeTruthy();

    // 残りの 2 枚が選ばれ直している。キーの 2 で 2 番目の候補（月刊ミホン）に付ける
    await waitFor(() => expect(images().getAllByRole("button", { pressed: true })).toHaveLength(2));
    const second = within(candidates).getAllByRole("listitem")[1]!;
    expect(within(second).getByRole("button", { name: /^(?!「).*月刊ミホン/ })).toBeTruthy();
    await user.keyboard("2");
    await waitFor(() => expect(router.state.location.pathname).not.toBe(`/linking/${POST}`));
    expect(source.linking.count()).toBe(3);
  });

  it("1 枚に複数の出来事を付けられ、× で外せる", async () => {
    const user = userEvent.setup();
    open(`/linking/${POST}`);
    const candidates = await screen.findByRole("region", { name: "出来事の候補" });
    await within(candidates).findAllByRole("listitem");
    // 画像 1 だけを選んで、1 番目と 2 番目に付ける
    for (const n of [2, 3, 4]) {
      await user.click(images().getByRole("button", { name: `画像 ${n}（選んでいます）` }));
    }
    await user.keyboard("1");
    await screen.findByText(/1 枚を「.+」に付けました/);
    await user.click(images().getByRole("button", { name: "画像 2（選んでいます）" }));
    await user.click(images().getByRole("button", { name: "画像 3（選んでいます）" }));
    await user.click(images().getByRole("button", { name: "画像 4（選んでいます）" }));
    await user.click(images().getByRole("button", { name: "画像 1" }));
    await user.keyboard("2");
    const chips = await screen.findByRole("list", { name: "画像 1 の出来事" });
    await waitFor(() => expect(within(chips).getAllByRole("listitem")).toHaveLength(2));

    await user.click(within(chips).getAllByRole("button", { name: /から「.+」を外す/ })[0]!);
    await screen.findByText(/画像 1 から「.+」を外しました/);
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "画像 1 の出来事" })).getAllByRole("listitem"),
      ).toHaveLength(1),
    );
  });

  it("「関係ない」にした記事は済みに移り、取り消すと戻る", async () => {
    const user = userEvent.setup();
    const { router } = open("/linking/d0920000-0000-4000-8000-000000000003");
    await screen.findByRole("region", { name: "出来事の候補" });
    await user.keyboard("0");
    await waitFor(() =>
      expect(router.state.location.pathname).not.toBe(
        "/linking/d0920000-0000-4000-8000-000000000003",
      ),
    );
    await router.navigate("/linking/d0920000-0000-4000-8000-000000000003?tab=done");
    const list = await screen.findByRole("region", { name: "記事の一覧" });
    expect(await within(list).findByRole("tab", { name: "済み 1" })).toBeTruthy();
    await user.click(
      await screen.findByRole("button", { name: "画像 1 の「関係ない」を取り消す" }),
    );
    expect(await within(list).findByRole("tab", { name: "済み 0" })).toBeTruthy();
  });

  it("候補の出来事に代表の写真を添え、押すと大きく見られる", async () => {
    const user = userEvent.setup();
    open(`/linking/${POST}`);
    const candidates = await screen.findByRole("region", { name: "出来事の候補" });
    // まとまり（冬の試験公演）の行に、まとまりに付いている写真を出す
    const cover = await within(candidates).findByRole("button", {
      name: /^「冬の試験公演（架空ホール）.*」の写真を大きく見る$/,
    });
    await user.click(cover);
    expect(await screen.findByRole("dialog", { name: "元の画像" })).toBeTruthy();
  });

  it("まとまりの行を選ぶと、どの日か分からない写真をまとまり全体に付けられる", async () => {
    const user = userEvent.setup();
    open(`/linking/${POST}`);
    const candidates = await screen.findByRole("region", { name: "出来事の候補" });
    const first = (await within(candidates).findAllByRole("listitem"))[0]!;
    await user.click(images().getByRole("button", { name: "画像 2（選んでいます）" }));
    await user.click(images().getByRole("button", { name: "画像 3（選んでいます）" }));
    await user.click(images().getByRole("button", { name: "画像 4（選んでいます）" }));
    await user.keyboard("1");
    expect(
      await screen.findByText(/^1 枚を「冬の試験公演（架空ホール）（.+）」に付けました$/),
    ).toBeTruthy();
    // 行の中の日程ではなく、まとまりが付いている
    expect(
      within(await screen.findByRole("list", { name: "画像 1 の出来事" })).getByRole("link", {
        name: /^冬の試験公演（架空ホール）/,
      }),
    ).toBeTruthy();
    expect(within(first).getByRole("group", { name: /の日程$/ })).toBeTruthy();
  });

  it("出来事の画面の「写真の候補」から、その出来事の候補で絞り込んだ紐付けの画面を開く", async () => {
    const user = userEvent.setup();
    const { router } = open("/events/e1000000-0000-4000-8000-000000000003");
    await user.click(await screen.findByRole("link", { name: "写真の候補" }));
    await waitFor(() =>
      expect(router.state.location.search).toBe("?event=e1000000-0000-4000-8000-000000000003"),
    );
    const list = await screen.findByRole("region", { name: "記事の一覧" });
    // まとまり（冬の試験公演）を選ぶと、日程が候補の記事が出る
    expect(await within(list).findByText("冬の公演、ありがとうございました")).toBeTruthy();
    expect(within(list).queryByText("今日のごはん")).toBeNull();
    const select = within(list).getByRole("combobox", { name: "候補の出来事" });
    expect((select as HTMLSelectElement).value).toBe("e1000000-0000-4000-8000-000000000003");
  });

  it("直近の操作から、付けた紐付けと「関係ない」を戻せる", async () => {
    const user = userEvent.setup();
    const { source } = open(`/linking/${POST}`);
    const candidates = await screen.findByRole("region", { name: "出来事の候補" });
    const first = (await within(candidates).findAllByRole("listitem"))[0]!;
    // 画像 1・2 を公演の 1 日目に付ける
    await user.click(images().getByRole("button", { name: "画像 3（選んでいます）" }));
    await user.click(images().getByRole("button", { name: "画像 4（選んでいます）" }));
    await user.click(within(first).getByRole("button", { name: /^12\/1 1 日目/ }));
    await screen.findByText(/^2 枚を「冬の試験公演 1 日目（.+）」に付けました$/);
    expect(source.linking.count()).toBe(5);

    // 直近の操作に出ていて、戻すと付ける前に戻る
    await user.click(await screen.findByText(/^直近の操作を戻す（1 件/));
    const recent = screen.getByRole("list", { name: "直近の操作" });
    expect(
      within(recent).getByText(/の 2 枚を「冬の試験公演 1 日目（.+）」に付けた$/),
    ).toBeTruthy();
    await user.click(within(recent).getByRole("button", { name: "戻す" }));
    await screen.findByText(/^戻しました: /);
    expect(source.linking.count()).toBe(7);
    // 画像 1 の出来事の欄が空に戻る
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "画像 1 の出来事" })).queryAllByRole("listitem"),
      ).toHaveLength(0),
    );
    expect(screen.queryByText(/^直近の操作を戻す/)).toBeNull();

    // 「関係ない」も戻せる
    await user.keyboard("0");
    await waitFor(() => expect(source.linking.count()).toBe(3));
    await user.click(await screen.findByText(/^直近の操作を戻す（1 件/));
    await user.click(
      within(screen.getByRole("list", { name: "直近の操作" })).getByRole("button", {
        name: "戻す",
      }),
    );
    await waitFor(() => expect(source.linking.count()).toBe(7));
  });

  it("カードから一覧に戻れる（幅の狭い画面のため。絞り込みは残す）", async () => {
    const user = userEvent.setup();
    const { router } = open(`/linking/${POST}?target=own`);
    await user.click(await screen.findByRole("link", { name: "一覧に戻る" }));
    expect(router.state.location.pathname).toBe("/linking");
    expect(router.state.location.search).toBe("?target=own");
  });

  it("閲覧者には使えない", async () => {
    open("/linking", { ...worker, canWork: false });
    expect(await screen.findByText("紐付けの画面は、作業者と運営者が使えます。")).toBeTruthy();
  });
});
