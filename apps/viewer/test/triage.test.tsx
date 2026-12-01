// 振り分けの画面（デモ版の窓口で確かめる。設計書 決定記録 0021）。人物・記事はすべて架空
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import type { DraftInput } from "@aletheia/intake/draft";
import { arrangeSnippets, SNIPPET_LIMIT, snippetsOf, triageItemOf } from "../src/source/triage.ts";
import type { Viewer } from "../src/source/types.ts";

afterEach(cleanup);

const admin: Viewer = {
  name: "試験 運営者",
  isMember: true,
  isAdmin: true,
  canWork: true,
  discordUserId: null,
};

function open(viewer: Viewer = admin, source = new DemoSource(0), path = "/triage/blog") {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Ctx.Provider value={{ source, viewer }}>
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  return source;
}

const openNews = (viewer: Viewer = admin) => open(viewer, new DemoSource(0), "/triage/news");

const cards = () =>
  within(screen.getByRole("list", { name: "振り分け待ちの記事" })).queryAllByRole("listitem");

describe("本文の抜粋", () => {
  it("一致した位置の前後を切り出し、近い一致はまとめ、印の位置を抜粋の中に合わせる", () => {
    const text = `${"あ".repeat(100)}花子と花子${"い".repeat(100)}`;
    const [s] = snippetsOf(text, [
      [100, 102],
      [103, 105],
    ]);
    expect(s!.text.startsWith("…")).toBe(true);
    expect(s!.marks.map(([a, b]) => s!.text.slice(a, b))).toEqual(["花子", "花子"]);
  });
});

describe("抜粋の整え方（決定記録 0080）", () => {
  const SUBJECT = "00000000-0000-4000-8000-0000000000s1";
  const list = "出演: 見本 さくら、試験 花子、仮名 ゆい、見本 りん、試験 もも";

  function news(body: string, names: string[]) {
    const spans = names.flatMap((name) => {
      const found: [number, number][] = [];
      for (let at = body.indexOf(name); at >= 0; at = body.indexOf(name, at + 1)) {
        found.push([at, at + name.length]);
      }
      return found;
    });
    return {
      id: "i1",
      channelName: "公式サイト（架空）",
      capturedAt: "2026-11-01T10:00:00+09:00",
      draft: {
        post: { title: "見本の記事" },
        assets: [{ ref: "a1", media_type: "text", texts: [{ text_type: "body", content: body }] }],
        links: [
          {
            from: "post",
            to_type: "entity",
            to_id: SUBJECT,
            role: "mentioned",
            origin: "rule",
            confidence: 0.9,
            evidence: {
              subject: "試験 花子",
              count: spans.length,
              matches: [{ asset: "a1", text_type: "body", spans }],
            },
          },
        ],
      } as unknown as DraftInput,
    };
  }

  it("同じ文の抜粋は 1 つにして数を添え、欠席・休演の記載を先に出し、記事に印を付ける", () => {
    const pad = "。".padEnd(60, "　");
    const body = [
      list,
      pad,
      list,
      pad,
      list,
      pad,
      "※試験 花子はスケジュールの都合上、欠席いたします。",
    ].join("\n");
    const item = triageItemOf(news(body, ["試験 花子"]), new Set([SUBJECT]));
    expect(item.absence).toBe("試験 花子はスケジュールの都合上、欠席いたします");
    expect(item.snippets[0]!.absence).toBe(true);
    expect(item.snippets[0]!.text).toContain("欠席");
    const repeated = item.snippets.find((s) => s.text.includes("出演:"));
    expect(repeated?.repeat).toBe(3);
    expect(item.snippets).toHaveLength(2);
  });

  it("多い抜粋は上限までにし、残りの数を返す", () => {
    const many = Array.from({ length: SNIPPET_LIMIT + 3 }, (_, i) => ({
      text: `抜粋 ${i}`,
      marks: [] as [number, number][],
    }));
    const r = arrangeSnippets(many);
    expect(r.snippets).toHaveLength(SNIPPET_LIMIT);
    expect(r.more).toBe(3);
  });
});

describe("振り分けの画面", () => {
  it("言及の数と本文の該当箇所を見せ、写っている画像を選んで残すと承認待ちに進む", async () => {
    const user = userEvent.setup();
    const source = open();
    await screen.findByText("リハーサルの日");
    expect(cards()).toHaveLength(6);
    const first = cards()[0]!;
    expect(within(first).getByText("試験 花子 2")).toBeTruthy();
    expect(within(first).getByText("はなちゃん").tagName).toBe("MARK");

    await user.click(within(first).getByRole("button", { name: "画像 2" }));
    expect(within(first).getByText("写っている 1 / 3 枚（承認の画面で確かめます）")).toBeTruthy();
    await user.click(within(first).getByRole("button", { name: "承認待ちに残す" }));
    await waitFor(() => expect(cards()).toHaveLength(5));

    const pending = await source.listIntake("pending");
    const kept = pending.find((i) => i.title === "リハーサルの日")!;
    const detail = await source.getIntake(kept.id);
    const appears = (detail.draft.links ?? []).filter((l) => l.role === "appears");
    expect(appears.map((l) => l.accepted)).toEqual([false, true, false]);
    expect(appears[1]).toMatchObject({ origin: "human", confidence: 1 });
  });

  it("記事の画像・リンク・ボタン以外のところを押しても、言及なしにするものとして選べる", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("リハーサルの日");
    const card = cards().find((c) => c.textContent?.includes("リハーサルの日"))!;
    const box = within(card).getByRole<HTMLInputElement>("checkbox");
    // 本文を押すと選ばれ、もう一度押すと外れる
    await user.click(card.querySelector(".triage-snippet") ?? card);
    expect(box.checked).toBe(true);
    expect(screen.getByRole("button", { name: "選んだ 1 件を言及なしにする" })).toBeTruthy();
    await user.click(card.querySelector(".triage-snippet") ?? card);
    expect(box.checked).toBe(false);
    // 画像（写っているかの選択）と元の記事のリンクを押しても、選ばない
    await user.click(within(card).getAllByRole("button", { name: /^画像 1/ })[0]!);
    expect(box.checked).toBe(false);
    // チェックの箱そのものでも選べる（二重に切り替わらない）
    await user.click(box);
    expect(box.checked).toBe(true);
  });

  it("言及も写真の選択も無いものを選び、まとめて言及なしにできる", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("リハーサルの日");
    await user.click(screen.getByRole("button", { name: "言及も写真の選択も無いものを選ぶ" }));
    await user.click(screen.getByRole("button", { name: "選んだ 3 件を言及なしにする" }));
    expect(await screen.findByText("3 件を言及なしにしました")).toBeTruthy();
    expect(cards()).toHaveLength(3);
    expect(screen.getByRole("tab", { name: "言及なし 0" })).toBeTruthy();
  });

  it("選んでいる間は、画面の下の帯からもまとめて言及なしにでき、選ぶのをやめられる", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("リハーサルの日");
    expect(screen.queryByRole("region", { name: "選んだ記事の操作" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "言及も写真の選択も無いものを選ぶ" }));
    const bar = screen.getByRole("region", { name: "選んだ記事の操作" });
    expect(within(bar).getByText("3 件を選んでいます")).toBeTruthy();
    await user.click(within(bar).getByRole("button", { name: "選ぶのをやめる" }));
    expect(screen.queryByRole("region", { name: "選んだ記事の操作" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "言及も写真の選択も無いものを選ぶ" }));
    await user.click(
      within(screen.getByRole("region", { name: "選んだ記事の操作" })).getByRole("button", {
        name: "まとめて言及なしにする",
      }),
    );
    expect(await screen.findByText("3 件を言及なしにしました")).toBeTruthy();
    expect(cards()).toHaveLength(3);
  });

  it("まとめて言及なしにする途中で止まったら、終わった分を伝え、一覧を読み直して画面を合わせる", async () => {
    const user = userEvent.setup();
    const source = new DemoSource(0);
    const original = source.discardTriage.bind(source);
    // 1 回目は 1 件だけ通り、ほかは「振り分け待ちではない」で失敗する
    vi.spyOn(source, "discardTriage").mockImplementationOnce(async (ids) => {
      const r = await original(ids.slice(0, 1));
      return {
        done: r.done,
        failed: ids.slice(1).map((id) => ({ id, error: "振り分け待ちではありません" })),
      };
    });
    const list = vi.spyOn(source, "listTriage");
    open(admin, source);
    await screen.findByText("リハーサルの日");
    const calls = list.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "言及も写真の選択も無いものを選ぶ" }));
    await user.click(screen.getByRole("button", { name: "選んだ 3 件を言及なしにする" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "1 件を言及なしにしました。2 件はできませんでした（振り分け待ちではありません）。一覧を読み直しました",
    );
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(calls));
    // 一覧から消えたものは、選んだ数に入れない
    expect(await screen.findByRole("button", { name: "選んだ 2 件を言及なしにする" })).toBeTruthy();
  });

  it("言及なしにした直近のものは、開くと並び、振り分け待ちに戻せる", async () => {
    const user = userEvent.setup();
    const source = open();
    await screen.findByText("リハーサルの日");
    const list = vi.spyOn(source, "listDiscarded");
    await user.click(screen.getByRole("button", { name: "言及も写真の選択も無いものを選ぶ" }));
    await user.click(screen.getByRole("button", { name: "選んだ 3 件を言及なしにする" }));
    expect(await screen.findByText("3 件を言及なしにしました")).toBeTruthy();
    expect(cards()).toHaveLength(3);
    // 開くまでは読み込まない
    expect(list).not.toHaveBeenCalled();

    await user.click(
      screen.getByText(
        "直近に言及なし・関係なしにしたもの（ブログとニュースあわせて 10 件まで戻せます）",
      ),
    );
    const held = await screen.findByRole("list", { name: "直近に言及なし・関係なしにしたもの" });
    const rows = within(held).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    const title = rows[0]!.querySelector(".triage-discarded-title")?.textContent ?? "";
    await user.click(within(rows[0]!).getByRole("button", { name: /を振り分け待ちに戻す/ }));
    expect(await screen.findByText(`「${title}」を振り分け待ちに戻しました`)).toBeTruthy();
    await waitFor(() => expect(cards()).toHaveLength(4));
    // 読み直した一覧から消える
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("list", { name: "直近に言及なし・関係なしにしたもの" }),
        ).getAllByRole("listitem"),
      ).toHaveLength(2),
    );
    expect((await source.listDiscarded()).map((d) => d.title)).not.toContain(title);
  });

  it("本当の件数を出し、表示した分を終えたら続きを読み込める", async () => {
    const user = userEvent.setup();
    const source = new DemoSource(0);
    // 振り分け待ちが表示の上限より多い場合（画面に出ているのは 6 件）
    const original = source.listTriage.bind(source);
    const list = vi.spyOn(source, "listTriage").mockImplementation(async (options) => {
      const r = await original(options);
      return { ...r, total: r.total + 1225, counts: { ...r.counts, all: r.counts.all + 1225 } };
    });
    const count = vi
      .spyOn(source, "menuCounts")
      .mockResolvedValue({ pending: 0, triage: { blog: 1231, news: 3 } });
    open(admin, source);
    expect(
      await screen.findByText("振り分け待ちは全 1,231 件です。古い順に 6 件を表示しています。"),
    ).toBeTruthy();
    // メニューの件数は、ブログとニュースで分けて出す
    const nav = screen.getByRole("navigation", { name: "画面" });
    const blog = within(nav).getByRole("link", { name: /ブログの振り分け/ });
    expect(within(blog).getByLabelText("振り分け待ち 1231 件")).toBeTruthy();
    const news = within(nav).getByRole("link", { name: /ニュースの振り分け/ });
    expect(within(news).getByLabelText("振り分け待ち 3 件")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "言及も写真の選択も無いものを選ぶ" }));
    await user.click(screen.getByRole("button", { name: "選んだ 3 件を言及なしにする" }));
    expect(await screen.findByText(/全 1,228 件です。古い順に 3 件/)).toBeTruthy();

    list.mockRestore();
    count.mockRestore();
    for (const card of cards()) {
      await user.click(within(card).getByRole("button", { name: "承認待ちに残す" }));
    }
    await user.click(await screen.findByRole("button", { name: "続きを読み込む" }));
    expect(await screen.findByText("振り分け待ちのブログはありません。")).toBeTruthy();
  });

  it("言及ありの中を本人への言及・期への言及だけで絞り込み、言及の強い順に並べられる", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("リハーサルの日");
    await user.click(screen.getByRole("tab", { name: "言及あり 3" }));
    await waitFor(() => expect(cards()).toHaveLength(3));

    const target = screen.getByLabelText("言及の対象");
    await user.selectOptions(target, "subject");
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(screen.getByText(/このうち「本人への言及」は 2 件。/)).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("言及の対象"), "group_only");
    await waitFor(() => expect(cards()).toHaveLength(1));
    const group = cards()[0]!;
    expect(within(group).getByText("後輩たちへ")).toBeTruthy();
    expect(within(group).getByText("試験 2 期生 2").className).toContain("is-group");

    await user.click(screen.getByRole("tab", { name: "すべて 6" }));
    await user.selectOptions(screen.getByLabelText("並び"), "signal");
    await waitFor(() => expect(cards()[0]?.textContent).toContain("リハーサルの日"));
    expect(cards()[1]?.textContent).toContain("ラジオありがとうございました");
    expect(cards()[2]?.textContent).toContain("後輩たちへ");
  });

  it("ニュースの振り分けで、言及なしの中をメンバーの名前の無いもの・ほかのメンバーの名前だけのものに分け、言及の強い順に並べられる", async () => {
    const user = userEvent.setup();
    openNews();
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(screen.queryByText("リハーサルの日")).toBeNull();
    expect(within(cards()[0]!).getByText("メディア")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "言及なし 2" }));
    await user.selectOptions(screen.getByLabelText("名前の出方"), "others_only");
    await waitFor(() => expect(cards()).toHaveLength(1));
    const other = cards()[0]!;
    expect(within(other).getByText("見本 さくら")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("名前の出方"), "unnamed");
    await waitFor(() => expect(cards()[0]?.textContent).toContain("新しいシングルの発売が決定"));

    await user.click(screen.getByRole("tab", { name: "すべて 3" }));
    await user.selectOptions(screen.getByLabelText("並び"), "signal");
    await waitFor(() =>
      expect(cards()[0]?.textContent).toContain("ラジオ「仮の時間」に試験 花子が出演"),
    );
    // 言及の無いものは、メンバーの名前の無いものを先に、ほかのメンバーの名前だけのものを最後に
    expect(cards().at(-1)?.textContent).toContain("見本 さくらが出演");
  });

  it("作業者は、残すも言及なしも選べる（運営者でなくてよい）", async () => {
    open({ ...admin, isAdmin: false, canWork: true });
    const list = await screen.findByRole("list", { name: "振り分け待ちの記事" });
    expect(within(list).getAllByRole("button", { name: "承認待ちに残す" }).length).toBeGreaterThan(
      0,
    );
    expect(within(list).getAllByRole("button", { name: "言及なし" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "言及も写真の選択も無いものを選ぶ" })).toBeTruthy();
  });

  it("記事の新しい順に並べられ、言葉で探すと含む記事を先に並べる", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("リハーサルの日");
    const titles = () => cards().map((c) => c.querySelector(".triage-name")?.textContent ?? "");
    const oldest = titles();
    await user.selectOptions(screen.getByLabelText("並び"), "newest");
    await waitFor(() => expect(titles()).toEqual([...oldest].reverse()));

    // 押したときに探す。含む記事を先に、その後は選んだ並び（新しい順）
    await user.type(screen.getByLabelText("言葉"), "パン屋");
    expect(titles()).toEqual([...oldest].reverse());
    await user.click(screen.getByRole("button", { name: "探す" }));
    await waitFor(() => expect(titles()[0]).toContain("秋のお散歩"));
    expect(within(cards()[0]!).getByText("探す言葉あり")).toBeTruthy();
    expect(
      screen.getByText("「パン屋」を含む記事 1 件を先に並べ、その後は新しい順です。"),
    ).toBeTruthy();
    const rest = [...oldest].reverse().filter((t) => !t.includes("秋のお散歩"));
    expect(titles().slice(1)).toEqual(rest);

    await user.click(screen.getByRole("button", { name: "探すのをやめる" }));
    await waitFor(() => expect(titles()).toEqual([...oldest].reverse()));
    expect(screen.queryByText("探す言葉あり")).toBeNull();
  });

  it("ブログとニュースで画面を分け、画像を選ぶ意味をそれぞれに出す", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "ブログの振り分け" })).toBeTruthy();
    expect(screen.getByText("選んだ画像は、承認の画面で確かめてから保存します。")).toBeTruthy();
    await screen.findByText("リハーサルの日");
    // ブログの画面にはニュースを出さない
    expect(cards().every((c) => !c.textContent?.includes("出演！"))).toBe(true);
    cleanup();

    openNews();
    expect(await screen.findByRole("heading", { name: "ニュースの振り分け" })).toBeTruthy();
    expect(
      screen.getByText("選んだ画像だけが、そのまま保存されます（承認の画面は通りません）。"),
    ).toBeTruthy();
    const card = (await screen.findByText(/ラジオ「仮の時間」に試験 花子が出演/)).closest("li")!;
    expect(within(card).getByText("保存する画像 0 / 2 枚")).toBeTruthy();
    // ニュースは「言及なし」ではなく「関係なし」と呼ぶ
    expect(screen.getByRole("button", { name: "選んだ 0 件を関係なしにする" })).toBeTruthy();
  });

  it("/triage はブログの振り分けへ、分ける前の ?source=news はニュースの振り分けへ送る", async () => {
    open(admin, new DemoSource(0), "/triage");
    expect(await screen.findByRole("heading", { name: "ブログの振り分け" })).toBeTruthy();
    cleanup();
    open(admin, new DemoSource(0), "/triage?source=news&mention=none");
    expect(await screen.findByRole("heading", { name: "ニュースの振り分け" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /言及なし/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    cleanup();
    open(admin, new DemoSource(0), "/triage/unknown");
    expect(await screen.findByRole("heading", { name: "ブログの振り分け" })).toBeTruthy();
  });

  it("閲覧者と、登録されていない人には、振り分けの画面もメニューも出さない", async () => {
    for (const viewer of [
      { ...admin, isAdmin: false, canWork: false },
      { ...admin, isAdmin: false, canWork: false, isMember: false },
    ]) {
      open(viewer);
      expect(await screen.findByText(/振り分けの画面は、作業者と運営者が使えます。/)).toBeTruthy();
      const nav = screen.getByRole("navigation", { name: "画面" });
      expect(within(nav).queryByRole("link", { name: /振り分け/ })).toBeNull();
      cleanup();
    }
  });

  it("ニュースは関連が高そうな出来事を押して紐付け、出典として保存する", async () => {
    const user = userEvent.setup();
    const source = openNews();
    await waitFor(() => expect(cards()).toHaveLength(3));
    const card = cards().find((c) => c.textContent?.includes("ラジオ「仮の時間」に試験 花子"))!;
    expect(within(card).queryByRole("button", { name: "承認待ちに残す" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "出来事に紐付ける" }));

    const save = within(card).getByRole("button", { name: "紐付けて保存" });
    expect(save).toHaveProperty("disabled", true);
    // 題名の文字の重なりと日付の近さで、関連が高そうな出来事を先に出す（決定記録 0033）
    const suggested = await within(card).findByRole("group", { name: "関連が高そうな出来事" });
    await user.click(within(suggested).getByRole("button", { name: /ラジオ「仮の時間」第 12 回/ }));
    await waitFor(() => expect(save).toHaveProperty("disabled", false));
    await user.click(save);
    await waitFor(() => expect(cards()).toHaveLength(2));

    // ニュースは承認の一覧に回らず、出来事に出典として紐付いて保存される
    expect(
      (await source.listIntake("pending")).some((i) => i.title?.includes("に試験 花子が出演")),
    ).toBe(false);
    const approved = (await source.listIntake("approved")).find((i) =>
      i.title?.includes("ラジオ「仮の時間」に試験 花子"),
    )!;
    const links = (await source.getIntake(approved.id)).draft.links ?? [];
    expect(links.filter((l) => l.role === "about" && l.to_type === "event")).toEqual([
      expect.objectContaining({ to_id: "e1000000-0000-4000-8000-000000000004" }),
    ]);
    // 出来事の画面の「紐付いている素材」に出る
    const event = await source.getEvent("e1000000-0000-4000-8000-000000000004");
    expect(event.materials.map((m) => m.title)).toContain(approved.title);
  });

  it("回・号に依らない話は、作品の名前から作品全体の出来事を作って紐付ける（決定記録 0088）", async () => {
    const user = userEvent.setup();
    const source = openNews();
    await waitFor(() => expect(cards()).toHaveLength(3));
    const card = cards().find((c) => c.textContent?.includes("ラジオ「仮の時間」に試験 花子"))!;
    await user.click(within(card).getByRole("button", { name: "出来事に紐付ける" }));
    // 投稿の文に作品の名前があるので、作品全体の候補に出る
    const whole = await within(card).findByRole("group", { name: "作品全体に紐付ける" });
    await user.click(within(whole).getByRole("button", { name: /仮の時間/ }));
    expect(
      await within(card).findByRole("button", { name: "仮の時間（作品全体） の紐付けを外す" }),
    ).toBeTruthy();
    // 紐付けたので、もう候補に出さない
    expect(within(card).queryByRole("group", { name: "作品全体に紐付ける" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "紐付けて保存" }));
    await waitFor(() => expect(cards()).toHaveLength(2));

    const radio = (await source.listWorks({ query: "仮の時間" }))[0]!;
    const view = await source.getWork(radio.id);
    expect(view.whole).not.toBeNull();
    // 作品全体は回の一覧・出来事の一覧に出さない
    expect(view.events.map((e) => e.id)).not.toContain(view.whole!.id);
    expect((await source.listEvents({})).items.map((e) => e.id)).not.toContain(view.whole!.id);
    const approved = (await source.listIntake("approved")).find((i) =>
      i.title?.includes("ラジオ「仮の時間」に試験 花子"),
    )!;
    const links = (await source.getIntake(approved.id)).draft.links ?? [];
    expect(links.filter((l) => l.role === "about" && l.to_type === "event")).toEqual([
      expect.objectContaining({ to_id: view.whole!.id }),
    ]);
    // もう一度選んでも、同じ作品全体の出来事になる
    expect((await source.ensureWorkWhole(radio.id)).id).toBe(view.whole!.id);
  });

  it("ニュースは、選んだ画像（本人が写っている）だけを素材として残し、写っている人と出来事につなぐ", async () => {
    const user = userEvent.setup();
    const source = openNews();
    await waitFor(() => expect(cards()).toHaveLength(3));
    const card = cards().find((c) => c.textContent?.includes("ラジオ「仮の時間」に試験 花子"))!;
    // 画像 1 だけを選ぶ
    await user.click(within(card).getByRole("button", { name: "画像 1" }));
    await user.click(within(card).getByRole("button", { name: "出来事に紐付ける" }));
    const suggested = await within(card).findByRole("group", { name: "関連が高そうな出来事" });
    await user.click(within(suggested).getByRole("button", { name: /ラジオ「仮の時間」第 12 回/ }));
    expect(within(card).getByText(/選んだ画像 1 枚を保存します/)).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "紐付けて保存" }));
    await waitFor(() => expect(cards()).toHaveLength(2));

    const approved = (await source.listIntake("approved")).find((i) =>
      i.title?.includes("ラジオ「仮の時間」に試験 花子"),
    )!;
    const { draft } = await source.getIntake(approved.id);
    // 選ばなかった画像 2 は素材に残さない（設計書 決定記録 0035）
    expect((draft.assets ?? []).map((a) => a.ref)).toEqual(["body", "image-1"]);
    const fromImage = (draft.links ?? []).filter(
      (l) => typeof l.from === "object" && "asset" in l.from && l.from.asset === "image-1",
    );
    expect(fromImage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "appears", origin: "human", accepted: true }),
        expect.objectContaining({
          role: "about",
          to_type: "event",
          to_id: "e1000000-0000-4000-8000-000000000004",
        }),
      ]),
    );
    expect(
      (draft.links ?? []).some(
        (l) => typeof l.from === "object" && "asset" in l.from && l.from.asset === "image-2",
      ),
    ).toBe(false);
  });

  it("合う出来事が無ければ、ニュースの振り分けで題名・種類・日付だけ入れて作れる", async () => {
    const user = userEvent.setup();
    const source = openNews();
    await waitFor(() => expect(cards()).toHaveLength(3));
    const card = cards().find((c) => c.textContent?.includes("「ミホンの番組」に見本 さくら"))!;
    await user.click(within(card).getByRole("button", { name: "出来事に紐付ける" }));

    // 探す欄に打った言葉で作る（ニュースの題名は自動では入れない）
    const combo = within(card).getByRole("combobox", { name: "出来事を選ぶ・題名で探す" });
    await user.type(combo, "ミホンの番組 11月2日の回");
    await user.click(
      await within(card).findByRole("option", { name: /「ミホンの番組 11月2日の回」で新しく作る/ }),
    );
    const quick = within(card).getByRole("group", { name: "出来事をその場で作る" });
    expect(within(quick).getByLabelText<HTMLInputElement>("題名").value).toBe(
      "ミホンの番組 11月2日の回",
    );
    await user.click(within(quick).getByRole("button", { name: "11/02" }));
    await user.click(within(quick).getByRole("button", { name: "作って紐付ける" }));
    expect(
      await within(card).findByRole("button", { name: "ミホンの番組 11月2日の回 の紐付けを外す" }),
    ).toBeTruthy();
    expect(within(card).getByRole("link", { name: /出来事の画面で入れる/ })).toBeTruthy();

    await user.click(within(card).getByRole("button", { name: "紐付けて保存" }));
    await waitFor(() => expect(cards()).toHaveLength(2));
    const { items } = await source.listEvents({ query: "ミホンの番組 11月2日の回" });
    expect(items[0]).toMatchObject({
      kind: "episode",
      startsOn: "2026-11-02",
      hasSources: true,
      classification: "public",
    });
  });
});

describe("振り分けの画面の上の部分（Issue #131）", () => {
  it("広い画面では説明を開いたまま、狭い画面では「この画面について」に畳む", async () => {
    open();
    const wide = (await screen.findByText("この画面について")).closest("details")!;
    expect(wide.open).toBe(true);
    cleanup();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      open();
      const narrow = (await screen.findByText("この画面について")).closest("details")!;
      expect(narrow.open).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
