// 切り抜きの画面（設計書 決定記録 0097）。動画・人物は見本の架空のもの
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import type { Viewer } from "../src/source/types.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const worker: Viewer = {
  name: "試験 作業者",
  isMember: true,
  isAdmin: false,
  canWork: true,
  discordUserId: null,
};

function open(path: string, viewer: Viewer = worker, source = new DemoSource(0)) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Ctx.Provider value={{ source, viewer }}>
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  return { source, router };
}

const PROGRAM = "1".repeat(64);
const row = (name: string) => screen.findByRole("listitem", { name });

describe("切り抜きの一覧", () => {
  it("これから・対象外・調べ待ちに分かれ、メニューに残りの本数が出る", async () => {
    const user = userEvent.setup();
    open("/clips");
    expect(await row("見本の番組 第12回")).toBeTruthy();
    expect(screen.queryByRole("listitem", { name: "見本のあいさつ" })).toBeNull();
    const nav = screen.getByRole("navigation", { name: "画面" });
    expect(
      await within(nav).findByRole("link", { name: /切り抜き.*出番を決めていない動画 2 本/ }),
    ).toBeTruthy();

    // 短い動画は、自動で対象外
    await user.click(screen.getByRole("tab", { name: /対象外/ }));
    expect(within(await row("見本のあいさつ")).getByText("短いので自動で対象外")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: /調べ待ち/ }));
    expect(
      within(await row("見本の古い映像")).getByText("読めませんでした（映像がありません）"),
    ).toBeTruthy();
  });

  it("選んだ動画をまとめて対象外にし、対象外から戻せる", async () => {
    const user = userEvent.setup();
    const { source } = open("/clips");
    await row("見本の番組 第12回");
    await user.click(screen.getByRole("checkbox", { name: "出ているものを全部選ぶ" }));
    await user.click(screen.getByRole("button", { name: "選んだ 2 本を対象外にする" }));
    expect(await screen.findByText("決める動画はありません。")).toBeTruthy();
    expect((await source.listVideos("todo")).counts).toMatchObject({ todo: 0, excluded: 4 });

    await user.click(screen.getByRole("tab", { name: /対象外/ }));
    const program = await row("見本の番組 第12回");
    expect(within(program).getByText(/デモの運営者が対象外にした/)).toBeTruthy();
    await user.click(within(program).getByRole("button", { name: "切り抜く方に戻す" }));
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: "見本の番組 第12回" })).toBeNull(),
    );
    // 自動で対象外になった短い動画も、人が戻せる
    await user.click(
      within(await row("見本のあいさつ")).getByRole("button", { name: "切り抜く方に戻す" }),
    );
    await waitFor(async () => expect((await source.listVideos("todo")).counts.todo).toBe(2));
  });

  it("作業者でなければ使えない", async () => {
    open("/clips", { ...worker, canWork: false });
    expect(await screen.findByText(/作業者と運営者が使えます/)).toBeTruthy();
  });
});

describe("切り抜きを決める画面", () => {
  it("範囲を場面で直して残すと、次の出番に進み、切り抜きの一覧に出る", async () => {
    const user = userEvent.setup();
    const { source, router } = open(`/clips/${PROGRAM}`);
    expect(await screen.findByRole("heading", { name: "出番 1 / 3" })).toBeTruthy();
    const before = await source.getVideo(PROGRAM);
    const first = before.appearanceList[0]!;

    // 範囲の 1 つ前の場面を押すと、そこまで広がる
    const scenes = within(screen.getByRole("group", { name: "場面" })).getAllByRole("button");
    const start = before.scenes.findIndex((s) => s.startMs === first.startMs);
    await user.click(scenes[start - 1]!);
    await user.type(screen.getByRole("textbox", { name: /メモ/ }), "見本のメモ");
    await user.click(screen.getByRole("button", { name: /^残す/ }));

    expect(await screen.findByRole("heading", { name: "出番 2 / 3" })).toBeTruthy();
    const after = await source.getVideo(PROGRAM);
    expect(after.clipList).toMatchObject([
      {
        appearanceId: first.id,
        startMs: before.scenes[start - 1]!.startMs,
        endMs: first.endMs,
        memo: "見本のメモ",
      },
    ]);
    expect(after.appearanceList[0]!.state).toBe("kept");

    await router.navigate("/clips?tab=clips");
    await user.click(await screen.findByRole("button", { name: /見本のメモ/ }));
    const dialog = await screen.findByRole("dialog", { name: "見本のメモ" });
    expect(
      within(dialog).getByRole("link", { name: "元の動画で開く・直す" }).getAttribute("href"),
    ).toBe(`/clips/${PROGRAM}?clip=${after.clipList[0]!.id}`);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("キーで、続けて残す・見送る・本人ではないを決められる", async () => {
    const { source } = open(`/clips/${PROGRAM}`);
    await screen.findByRole("heading", { name: "出番 1 / 3" });
    // 残して続きも選ぶ: 出番はそのまま、始まりが残した所の終わりに移る
    const key = (k: string) => fireEvent.keyDown(window, { key: k });
    fireEvent.click(screen.getByRole("button", { name: "終わりを 1 場面前へ" }));
    key("c");
    expect(await screen.findByText(/続きの範囲を選んでください/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "出番 1 / 3" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /本人ではない/ })).toBeNull();
    key("r");
    await screen.findByRole("heading", { name: "出番 2 / 3" });
    key("n");
    await screen.findByRole("heading", { name: "出番 3 / 3" });
    key("r");
    expect(await screen.findByText("この動画の出番は、すべて決めました。")).toBeTruthy();
    const video = await source.getVideo(PROGRAM);
    expect(video.appearanceList.map((a) => a.state)).toEqual(["kept", "rejected", "dismissed"]);
    expect(video.view).toBe("finished");
    expect(screen.getByRole("link", { name: "次の動画へ" }).getAttribute("href")).toBe(
      `/clips/${"2".repeat(64)}`,
    );
  });

  it("出番の最後まで残したら、同じ範囲を続けて残せない", async () => {
    const { source } = open(`/clips/${PROGRAM}`);
    await screen.findByRole("heading", { name: "出番 1 / 3" });
    fireEvent.keyDown(window, { key: "c" });
    expect(await screen.findByText(/続きの範囲を選んでください/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^残す/ }).hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(window, { key: "a" });
    fireEvent.keyDown(window, { key: "r" });
    await screen.findByRole("heading", { name: "出番 2 / 3" });
    expect((await source.getVideo(PROGRAM)).clipList).toHaveLength(1);
  });

  it("決めた出番を決め直すと、残した切り抜きも消える（確かめてから）", async () => {
    const user = userEvent.setup();
    const { source } = open(`/clips/${PROGRAM}`);
    await screen.findByRole("heading", { name: "出番 1 / 3" });
    fireEvent.keyDown(window, { key: "a" });
    await screen.findByRole("heading", { name: "出番 2 / 3" });
    fireEvent.keyDown(window, { key: "k" });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    await user.click(await screen.findByRole("button", { name: "決め直す" }));
    expect((await source.getVideo(PROGRAM)).clipList).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "決め直す" }));
    await waitFor(async () => expect((await source.getVideo(PROGRAM)).clipList).toHaveLength(0));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect((await source.getVideo(PROGRAM)).appearanceList[0]!.state).toBe("pending");
  });

  it("機械が見落とした所を自分で選んで残し、後から直して消せる", async () => {
    const user = userEvent.setup();
    const { source } = open(`/clips/${PROGRAM}`);
    await screen.findByRole("heading", { name: "出番 1 / 3" });
    await user.click(screen.getByRole("button", { name: "自分で範囲を選ぶ" }));
    const keep = screen.getByRole("button", { name: /^残す/ });
    expect(keep.hasAttribute("disabled")).toBe(true);
    const scenes = within(screen.getByRole("group", { name: "場面" })).getAllByRole("button");
    await user.click(scenes[0]!);
    await user.click(scenes[1]!);
    await user.click(keep);
    await waitFor(async () => expect((await source.getVideo(PROGRAM)).clipList).toHaveLength(1));
    const made = (await source.getVideo(PROGRAM)).clipList[0]!;
    expect(made).toMatchObject({ appearanceId: null, startMs: 0 });

    await user.click(await screen.findByRole("button", { name: /の切り抜きを開く/ }));
    await user.click(screen.getByRole("button", { name: "終わりを 1 場面後へ" }));
    await user.click(screen.getByRole("button", { name: /この範囲に直す/ }));
    expect(await screen.findByText("切り抜きを直しました")).toBeTruthy();
    expect((await source.getVideo(PROGRAM)).clipList[0]!.endMs).toBeGreaterThan(made.endMs);

    vi.spyOn(window, "confirm").mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "消す" }));
    expect(await screen.findByText("切り抜きを消しました")).toBeTruthy();
    expect((await source.getVideo(PROGRAM)).clipList).toEqual([]);
  });

  it("この動画を対象外にすると、次の動画に進む", async () => {
    const { source, router } = open(`/clips/${PROGRAM}`);
    await screen.findByRole("heading", { name: "出番 1 / 3" });
    fireEvent.keyDown(window, { key: "o" });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/clips/${"2".repeat(64)}`));
    expect(await screen.findByRole("heading", { name: "見本の撮影メイキング" })).toBeTruthy();
    expect((await source.getVideo(PROGRAM)).excludedBy).toBe("human");
  });

  it("対象外の動画を開くと、わけと戻す操作が出る", async () => {
    const user = userEvent.setup();
    const { source } = open(`/clips/${"3".repeat(64)}`);
    expect(await screen.findByText(/自動で切り抜き対象外になっています/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "切り抜く方に戻す" }));
    expect(await screen.findByText("切り抜く方に戻しました")).toBeTruthy();
    expect((await source.getVideo("3".repeat(64))).view).toBe("todo");
  });
});
