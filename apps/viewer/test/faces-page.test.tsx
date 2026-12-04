// 顔認識の画面（設計書 決定記録 0087）。人物・画像は見本の架空のもの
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
  render(
    <Ctx.Provider value={{ source, viewer }}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </Ctx.Provider>,
  );
  return source;
}

describe("顔認識の画面", () => {
  it("顔ごとに「この人」「違う」「別の人」を決められ、精度に数えられる", async () => {
    const user = userEvent.setup();
    const source = open("/faces");
    const [hanako, sakura, yui] = source.faces.map((f) => f.candidates[0]!);
    const card = (label: string) => screen.findByRole("listitem", { name: `顔 ${label}` });

    await user.click(
      within(await card(hanako!.label)).getByRole("button", { name: `この人（${hanako!.label}）` }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: `顔 ${hanako!.label}` })).toBeNull(),
    );

    await user.click(within(await card(sakura!.label)).getByRole("button", { name: "違う" }));

    // 候補の 1 位（yui）ではなく、別の人（hanako）を選ぶ
    await user.selectOptions(
      within(await card(yui!.label)).getByRole("combobox", { name: "別の人を選ぶ" }),
      hanako!.entityId!,
    );
    expect(await screen.findByText("確かめる顔はありません。")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "精度" }));
    const table = await screen.findByRole("table", { name: "取り違えた組" });
    expect(within(table).getByText(yui!.label)).toBeTruthy();
    const stats = await source.faceStats();
    expect(stats.people.find((p) => p.entityId === hanako!.entityId)).toMatchObject({
      accepted: 1,
    });
    expect(stats.people.find((p) => p.entityId === sakura!.entityId)).toMatchObject({
      rejected: 1,
    });
  });

  it("人ごとに並べ、印を外した顔だけ「違う」にしてまとめて決める", async () => {
    const user = userEvent.setup();
    const source = new DemoSource(0);
    const first = source.faces[0]!;
    const person = first.candidates[0]!;
    // 同じ人が 1 位の顔をもう 1 つ足す
    source.faces.push({ ...structuredClone(first), id: "f1000000-0000-4000-8000-000000000099" });
    render(
      <Ctx.Provider value={{ source, viewer: worker }}>
        <RouterProvider
          router={createMemoryRouter(routes, {
            initialEntries: [`/faces?tab=person&person=${person.entityId}`],
          })}
        />
      </Ctx.Provider>,
    );
    const grid = await screen.findByRole("list", { name: `${person.label} が候補の顔` });
    const boxes = within(grid).getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    await user.click(boxes[1]!);
    await user.click(
      screen.getByRole("button", { name: `1 顔を ${person.label} にし、1 顔を「違う」にする` }),
    );
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "2 顔を決めました");
    const stats = await source.faceStats();
    expect(stats.people.find((p) => p.entityId === person.entityId)).toMatchObject({
      accepted: 1,
      rejected: 1,
      pending: 0,
    });
  });

  it("判定済みのタブで、決めた結果と決めた人を見られ、取り消すと確かめる顔に戻る", async () => {
    const user = userEvent.setup();
    const source = open("/faces");
    const [hanako, sakura] = source.faces.map((f) => f.candidates[0]!);
    const card = (label: string) => screen.findByRole("listitem", { name: `顔 ${label}` });

    await user.click(
      within(await card(hanako!.label)).getByRole("button", { name: `この人（${hanako!.label}）` }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: `顔 ${hanako!.label}` })).toBeNull(),
    );
    await user.click(within(await card(sakura!.label)).getByRole("button", { name: "違う" }));
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: `顔 ${sakura!.label}` })).toBeNull(),
    );

    await user.click(screen.getByRole("tab", { name: "判定済み" }));
    const list = await screen.findByRole("list", { name: "判定済みの顔" });
    const accepted = within(list).getByRole("listitem", { name: `判定 ${hanako!.label}` });
    expect(within(accepted).getByText(/デモの運営者/)).toBeTruthy();
    expect(
      within(list).getByRole("listitem", { name: `判定 違う（候補は ${sakura!.label}）` }),
    ).toBeTruthy();

    // 結果で絞る
    await user.selectOptions(screen.getByRole("combobox", { name: "結果" }), "rejected");
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: `判定 ${hanako!.label}` })).toBeNull(),
    );
    await user.selectOptions(screen.getByRole("combobox", { name: "結果" }), "");

    await user.click(
      within(await screen.findByRole("listitem", { name: `判定 ${hanako!.label}` })).getByRole(
        "button",
        { name: "取り消す" },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("listitem", { name: `判定 ${hanako!.label}` })).toBeNull(),
    );
    expect(source.faces.some((f) => f.candidates[0]!.label === hanako!.label)).toBe(true);
    await user.click(screen.getByRole("tab", { name: "確かめる" }));
    expect(await card(hanako!.label)).toBeTruthy();
  });

  it("画像を押すと拡大して見られ、閉じられる", async () => {
    const user = userEvent.setup();
    const source = open("/faces");
    const first = source.faces[0]!.candidates[0]!;
    const card = await screen.findByRole("listitem", { name: `顔 ${first.label}` });
    await user.click(within(card).getByRole("button", { name: "拡大する" }));
    const dialog = await screen.findByRole("dialog", { name: "拡大した画像" });
    expect(within(dialog).getByText(new RegExp(first.label))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // Esc でも閉じる
    await user.click(within(card).getByRole("button", { name: "拡大する" }));
    await screen.findByRole("dialog", { name: "拡大した画像" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("閲覧者には使えない", async () => {
    open("/faces", { ...worker, canWork: false });
    expect(await screen.findByText("顔認識の画面は、作業者と運営者が使えます。")).toBeTruthy();
  });
});
