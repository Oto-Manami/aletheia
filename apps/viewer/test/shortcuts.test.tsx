// キーで操作する（承認・振り分け。#223）。デモ版の窓口で、画面を通して確かめる。人物・記事はすべて架空

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import type { Viewer } from "../src/source/types.ts";

afterEach(cleanup);

const admin: Viewer = {
  name: "試験 運営者",
  isMember: true,
  isAdmin: true,
  canWork: true,
  discordUserId: null,
};

function open(path: string) {
  const source = new DemoSource(0);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Ctx.Provider value={{ source, viewer: admin }}>
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  return { source, router };
}

/** 承認の一覧に並んでいる下書き（画面の順） */
async function listed(): Promise<{ id: string; link: HTMLElement }[]> {
  const list = await screen.findByRole("region", { name: "下書きの一覧" });
  await within(list).findAllByRole("link");
  return within(list)
    .getAllByRole("link")
    .map((link) => ({
      link,
      id: new URL(link.getAttribute("href") ?? "", "http://localhost").pathname.split("/")[2] ?? "",
    }))
    .filter((x) => x.id);
}

/** 列に入れた判断を送り終わるまで待つ */
async function sentAll() {
  const progress = await screen.findByRole("region", { name: "判断の進み具合" });
  await within(progress).findByText("送り終わりました");
}

describe("承認の画面のキー", () => {
  it("? でキーの一覧を開き、Esc かもう一度 ? で閉じる。案内のボタンからも開ける", async () => {
    const user = userEvent.setup();
    open("/intake");
    const [first] = await listed();
    await user.click(first!.link);
    await screen.findByRole("button", { name: "承認する" });

    await user.keyboard("?");
    const help = screen.getByRole("dialog", { name: "キーの一覧" });
    expect(within(help).getByText("承認する（確認することが残っていないとき）")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "キーの一覧" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /キーで操作できます/ }));
    expect(screen.getByRole("dialog", { name: "キーの一覧" })).toBeTruthy();
    await user.keyboard("?");
    expect(screen.queryByRole("dialog", { name: "キーの一覧" })).toBeNull();
  });

  it("J・K で一覧の次と前の下書きを開く。端では動かない", async () => {
    const user = userEvent.setup();
    const { router } = open("/intake");
    const rows = await listed();
    expect(rows.length).toBeGreaterThanOrEqual(2);
    await user.click(rows[0]!.link);
    await screen.findByRole("button", { name: "承認する" });

    await user.keyboard("j");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/intake/${rows[1]!.id}`));
    await user.keyboard("k");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/intake/${rows[0]!.id}`));
    await user.keyboard("k");
    expect(router.state.location.pathname).toBe(`/intake/${rows[0]!.id}`);
  });

  it("Y で確認することの提案に答え、A で承認して次の下書きへ進む", async () => {
    const user = userEvent.setup();
    const { source, router } = open("/intake");
    const blog = (await source.listIntake("pending")).find(
      (i) => i.title === "セットログはじめました",
    )!;
    await user.click(await screen.findByRole("link", { name: /セットログはじめました/ }));
    const checklist = await screen.findByRole("region", { name: "確認すること" });
    expect(within(checklist).getByText("残り 1 件")).toBeTruthy();
    // 確認することが残っている間は、A を押しても承認しない
    await user.keyboard("a");
    expect(screen.queryByText("前の下書きを承認に回しました")).toBeNull();
    expect(
      within(checklist)
        .getByRole("button", { name: "合っている" })
        .getAttribute("aria-keyshortcuts"),
    ).toBe("Y");

    await user.keyboard("y");
    expect(within(checklist).getByText("すべて確認済み")).toBeTruthy();
    await user.keyboard("a");
    expect(await screen.findByText("前の下書きを承認に回しました")).toBeTruthy();
    await sentAll();
    expect(router.state.location.pathname).not.toBe(`/intake/${blog.id}`);
    const approved = await source.getIntake(blog.id);
    expect(approved.state).toBe("approved");
    expect(approved.draft.statements?.[0]?.evidence?.["reviewed"]).toBe(true);
  });

  it("N で提案を「違う」にする", async () => {
    const user = userEvent.setup();
    open("/intake");
    await user.click(await screen.findByRole("link", { name: /セットログはじめました/ }));
    const checklist = await screen.findByRole("region", { name: "確認すること" });
    await user.keyboard("n");
    expect(within(checklist).getByText("違う（採用しない）")).toBeTruthy();
  });

  it("文字を入力している欄ではキーが効かず、欄を離れて H を押すと保留にして次へ進む", async () => {
    const user = userEvent.setup();
    const { source, router } = open("/intake");
    const ready = (await source.listIntake("pending")).filter((i) => i.reviewReasons.length === 0);
    const first = ready[0]!;
    await user.click(await screen.findByRole("link", { name: new RegExp(first.title ?? "") }));
    await screen.findByRole("button", { name: "承認する" });

    await user.click(screen.getByText("判断のメモを付ける"));
    const note = screen.getByPlaceholderText("判断のメモ（任意）");
    await user.type(note, "ahr");
    expect(note).toHaveProperty("value", "ahr");
    expect(router.state.location.pathname).toBe(`/intake/${first.id}`);
    expect(screen.queryByRole("region", { name: "判断の進み具合" })).toBeNull();

    note.blur();
    await user.keyboard("h");
    expect(await screen.findByText("前の下書きを保留に回しました")).toBeTruthy();
    await sentAll();
    const held = await source.getIntake(first.id);
    expect(held.state).toBe("on_hold");
  });

  it("R で却下し、一覧の上の「戻す」で承認待ちに戻すと、もう一度判断できる", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake");
    const ready = (await source.listIntake("pending")).filter((i) => i.reviewReasons.length === 0);
    const first = ready[0]!;
    const title = first.title ?? "（題名なし）";
    await user.click(await screen.findByRole("link", { name: new RegExp(title) }));
    await screen.findByRole("button", { name: "承認する" });

    await user.keyboard("r");
    expect(await screen.findByText("前の下書きを却下に回しました")).toBeTruthy();
    await sentAll();
    expect((await source.getIntake(first.id)).state).toBe("rejected");

    const progress = screen.getByRole("region", { name: "判断の進み具合" });
    await user.click(within(progress).getByRole("button", { name: `${title} の却下を戻す` }));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "判断の進み具合" })).toBeNull(),
    );
    expect((await source.getIntake(first.id)).state).toBe("pending");

    // 戻した下書きを開くと、また承認・保留・却下を押せる
    const list = screen.getByRole("region", { name: "下書きの一覧" });
    await user.click(await within(list).findByRole("link", { name: new RegExp(title) }));
    expect(await screen.findByRole("button", { name: "承認する" })).toBeTruthy();
  });

  it("却下した下書きを開いて「承認待ちに戻す」を押しても、もう一度判断できる", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake");
    const ready = (await source.listIntake("pending")).filter((i) => i.reviewReasons.length === 0);
    const first = ready[0]!;
    const title = first.title ?? "（題名なし）";
    await user.click(await screen.findByRole("link", { name: new RegExp(title) }));
    await screen.findByRole("button", { name: "承認する" });
    await user.keyboard("r");
    await sentAll();

    const progress = screen.getByRole("region", { name: "判断の進み具合" });
    await user.click(within(progress).getByRole("link", { name: new RegExp(title) }));
    await user.click(await screen.findByRole("button", { name: "承認待ちに戻す" }));
    expect(await screen.findByRole("button", { name: "承認する" })).toBeTruthy();
    expect((await source.getIntake(first.id)).state).toBe("pending");
  });
});

describe("振り分けの画面のキー", () => {
  const cards = () =>
    within(screen.getByRole("list", { name: "振り分け待ちの記事" })).queryAllByRole("listitem");
  const current = () => cards().findIndex((c) => c.getAttribute("aria-current") === "true");

  it("J・K で記事を移り、X で選び、数字で画像を選び、S で承認待ちに残す", async () => {
    const user = userEvent.setup();
    const { source } = open("/triage/blog");
    await screen.findByText("リハーサルの日");
    expect(current()).toBe(-1);

    await user.keyboard("j");
    expect(current()).toBe(0);
    await user.keyboard("jj");
    expect(current()).toBe(2);
    await user.keyboard("kkk");
    expect(current()).toBe(0);

    const first = cards()[0]!;
    const box = within(first).getByRole<HTMLInputElement>("checkbox");
    await user.keyboard("x");
    expect(box.checked).toBe(true);
    await user.keyboard("x");
    expect(box.checked).toBe(false);

    await user.keyboard("2");
    expect(within(first).getByText("写っている 1 / 3 枚（承認の画面で確かめます）")).toBeTruthy();
    await user.keyboard("s");
    await waitFor(() => expect(cards()).toHaveLength(5));
    // 残した記事の次の記事が、そのまま選ばれている
    expect(current()).toBe(0);

    const kept = (await source.listIntake("pending")).find((i) => i.title === "リハーサルの日")!;
    const detail = await source.getIntake(kept.id);
    const appears = (detail.draft.links ?? []).filter((l) => l.role === "appears");
    expect(appears.map((l) => l.accepted)).toEqual([false, true, false]);
  });

  it("D で言及なしにし、X で選んだものは Shift+D でまとめて言及なしにする", async () => {
    const user = userEvent.setup();
    open("/triage/blog");
    await screen.findByText("リハーサルの日");
    const titleOf = (i: number) => cards()[i]!.querySelector(".triage-title")?.textContent ?? "";

    await user.keyboard("j");
    const firstTitle = titleOf(0);
    await user.keyboard("d");
    await waitFor(() => expect(cards()).toHaveLength(5));
    expect(screen.queryByText(firstTitle)).toBeNull();

    // 2 件を選んで、まとめて言及なしにする
    await user.keyboard("xjx");
    expect(screen.getByRole("button", { name: "選んだ 2 件を言及なしにする" })).toBeTruthy();
    await user.keyboard("{Shift>}D{/Shift}");
    expect(await screen.findByText("2 件を言及なしにしました")).toBeTruthy();
    expect(cards()).toHaveLength(3);
  });

  it("? でキーの一覧を開く（ニュースは「出来事に紐付ける」を出す）", async () => {
    const user = userEvent.setup();
    open("/triage/news");
    await screen.findAllByRole("button", { name: "出来事に紐付ける" });
    await user.keyboard("?");
    const help = screen.getByRole("dialog", { name: "キーの一覧" });
    expect(within(help).getByText("出来事に紐付ける")).toBeTruthy();
    expect(within(help).queryByText("承認待ちに残す")).toBeNull();

    // E で、選んでいる記事の出来事を選ぶ欄を開く
    await user.keyboard("{Escape}");
    expect(
      within(cards()[0]!).queryByRole("group", { name: "このニュースを出来事に紐付ける" }),
    ).toBeNull();
    await user.keyboard("je");
    expect(
      within(cards()[0]!).getByRole("group", { name: "このニュースを出来事に紐付ける" }),
    ).toBeTruthy();
  });
});
