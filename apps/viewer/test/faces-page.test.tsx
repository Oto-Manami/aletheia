// 顔認識の画面（設計書 決定記録 0087）。人物・画像は見本の架空のもの
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { learningNext, learningSummary } from "../src/components/FaceLearning.tsx";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import type { FaceLearningRun, Viewer } from "../src/source/types.ts";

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

  it("人ごとの一覧を読めなかったときは、理由を出す", async () => {
    const source = new DemoSource(0);
    const person = source.faces[0]!.candidates[0]!.entityId!;
    source.listFaceReview = () => Promise.reject(new Error("API に届きません"));
    render(
      <Ctx.Provider value={{ source, viewer: worker }}>
        <RouterProvider
          router={createMemoryRouter(routes, {
            initialEntries: [`/faces?tab=person&person=${person}`],
          })}
        />
      </Ctx.Provider>,
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "読めませんでした: API に届きません",
    );
  });

  it("先に出している理由を顔に添える（決定記録 0100）", async () => {
    const source = open("/faces");
    const [first, second] = source.faces.map((f) => f.candidates[0]!.label);
    const card = await screen.findByRole("listitem", { name: `顔 ${second}` });
    const reasons = within(card).getByRole("list", { name: "先に出している理由" });
    expect(
      within(reasons)
        .getAllByRole("listitem")
        .map((r) => r.textContent),
    ).toEqual(["取り違えやすい", "お手本が少ない人"]);
    // 理由が無ければ出さない
    const plain = screen.getByRole("listitem", { name: `顔 ${first}` });
    expect(within(plain).queryByRole("list", { name: "先に出している理由" })).toBeNull();
  });

  it("精度に、公式の写真だけのときと比べた結果と、次に試すまでの件数を出す（決定記録 0100）", async () => {
    open("/faces?tab=stats");
    const section = await screen.findByRole("region", {
      name: "確かめた結果で、どれだけ良くなったか",
    });
    expect(
      within(section).getByText("写っていると分かっている人を候補に出せた割合: 80% → 93%"),
    ).toBeTruthy();
    expect(within(section).getByText("候補に出した人が間違っていた顔: 11 件 → 4 件")).toBeTruthy();
    // 試した時点で 200 件、今は 212 件。30 件たまると試す
    expect(within(section).getByText(/あと 18 件確かめると/)).toBeTruthy();
    const rows = within(within(section).getByRole("table", { name: "試した結果" })).getAllByRole(
      "row",
    );
    expect(rows.slice(1).map((r) => within(r).getAllByRole("cell").at(-1)!.textContent)).toEqual([
      "切り替えた",
      "そのまま",
    ]);
    const people = within(section).getByRole("table", { name: "人ごとのお手本と結果" });
    expect(within(people).getByText("68 → 76")).toBeTruthy();
  });

  it("まだ試していなければそう伝え、API が古ければ欄を出さない", async () => {
    const show = (source: DemoSource) =>
      render(
        <Ctx.Provider value={{ source, viewer: worker }}>
          <RouterProvider
            router={createMemoryRouter(routes, { initialEntries: ["/faces?tab=stats"] })}
          />
        </Ctx.Provider>,
      );
    const none = new DemoSource(0);
    none.faceRuns = [];
    show(none);
    expect(await screen.findByText(/まだ試していません/)).toBeTruthy();
    cleanup();

    const old = new DemoSource(0);
    old.faceLearning = () => Promise.resolve(null) as never;
    show(old);
    await screen.findByRole("table", { name: "これまでの判定" });
    expect(screen.queryByRole("heading", { name: /どれだけ良くなったか/ })).toBeNull();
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

describe("確かめた結果の比べ方（決定記録 0100）", () => {
  const run = (adopted: boolean, taggedPeople = 50): FaceLearningRun => {
    const score = (wrong: number, found: number) => ({ hits: 0, missed: 0, wrong, found });
    return {
      id: "r1",
      triedAt: "2026-10-12T05:41:00+09:00",
      adopted,
      judged: 100,
      nextAfter: 30,
      holdoutFaces: 30,
      taggedPeople,
      results: { official: score(5, 40), current: score(4, 42), candidate: score(1, 47) },
      people: [],
    };
  };

  it("公式の写真だけのときと、今使っているお手本を比べる", () => {
    expect(learningSummary(run(true))).toEqual([
      "写っていると分かっている人を候補に出せた割合: 80% → 94%",
      "候補に出した人が間違っていた顔: 5 件 → 1 件",
    ]);
    // 切り替えなければ、使っているのは試す前のもの
    expect(learningSummary(run(false))).toEqual([
      "写っていると分かっている人を候補に出せた割合: 80% → 84%",
      "候補に出した人が間違っていた顔: 5 件 → 4 件",
    ]);
    // 見落としを測っていなければ、割合は出さない
    expect(learningSummary(run(true, 0))).toEqual(["候補に出した人が間違っていた顔: 5 件 → 1 件"]);
  });

  it("次に試すまでの件数は、取り消して減ったときも数え直す", () => {
    expect(learningNext(run(true), 100)).toContain("あと 30 件");
    expect(learningNext(run(true), 95)).toContain("あと 35 件");
    expect(learningNext(run(true), 130)).toBe("次の朝にまた試します。");
  });
});
