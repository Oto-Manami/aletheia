// 承認の画面の操作（デモ版の窓口で、画面を通して確かめる）

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import { mentionParagraphs } from "../src/source/mention-view.ts";
import type { Viewer } from "../src/source/types.ts";
import type { DraftInput } from "@aletheia/intake/draft";
import { RecordPanel } from "../src/components/RecordPanel.tsx";
import { authorsOf } from "../src/source/tags.ts";

afterEach(cleanup);

const admin: Viewer = {
  name: "試験 運営者",
  isMember: true,
  isAdmin: true,
  canWork: true,
  discordUserId: null,
};

function open(path: string, viewer: Viewer = admin) {
  const source = new DemoSource(0);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Ctx.Provider value={{ source, viewer }}>
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  return { source, router };
}

/** 列に入れた判断を送り終わるまで待つ */
async function sentAll() {
  const progress = await screen.findByRole("region", { name: "判断の進み具合" });
  await within(progress).findByText("送り終わりました");
}

describe("承認の画面", () => {
  it("運営者は人物の候補を付け直せる。作業者にはボタンを出さない", async () => {
    const user = userEvent.setup();
    open("/intake");
    await user.click(await screen.findByRole("button", { name: "人物の候補を付け直す" }));
    expect((await screen.findByRole("status")).textContent).toMatch(
      /件を見て、0 件の人物の候補を付け直しました/,
    );
    cleanup();
    open("/intake", { ...admin, isAdmin: false });
    await screen.findByRole("heading", { name: "承認" });
    expect(screen.queryByRole("button", { name: "人物の候補を付け直す" })).toBeNull();
  });

  it("確信度の低い提案に答えると承認でき、答えが記録されて次の下書きへ進む", async () => {
    const user = userEvent.setup();
    const { source, router } = open("/intake");
    const pending = await source.listIntake("pending");
    const blog = pending.find((i) => i.title === "セットログはじめました")!;
    await user.click(await screen.findByRole("link", { name: /セットログはじめました/ }));

    // 写真の人物の候補は写真の欄で付け外しし、確認することには言明だけが残る
    const checklist = await screen.findByRole("region", { name: "確認すること" });
    expect(within(checklist).getByText("残り 1 件")).toBeTruthy();
    expect(screen.getByRole("button", { name: "承認する" })).toHaveProperty("disabled", true);
    expect(screen.getByText("上の「確認すること」があと 1 件あります")).toBeTruthy();

    // 写真 2 の人物の候補は違う、言明は合っている
    await user.click(await screen.findByRole("button", { name: "仮名 ゆい を写真 2 から外す" }));
    await user.click(within(checklist).getByRole("button", { name: "合っている" }));
    expect(within(checklist).getByText("すべて確認済み")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "承認する" }));

    expect(await screen.findByText("前の下書きを承認に回しました")).toBeTruthy();
    await sentAll();
    await waitFor(() => expect(router.state.location.pathname).not.toBe(`/intake/${blog.id}`));
    const approved = await source.getIntake(blog.id);
    expect(approved.state).toBe("approved");
    expect(approved.draft.links?.at(-1)).toMatchObject({ accepted: false });
    expect(approved.draft.statements?.[0]?.evidence?.["reviewed"]).toBe(true);
  });

  it("日付が無い下書きは、その場で入れると承認できる。出来事に紐付いたニュースは人物を選ばなくてよい", async () => {
    const user = userEvent.setup();
    open("/intake");
    await user.click(await screen.findByRole("link", { name: /2 日目のレポート/ }));
    const checklist = await screen.findByRole("region", { name: "確認すること" });
    // 出来事に紐付いているので、誰・何についての投稿かは聞かない
    expect(within(checklist).queryByText("誰・何についての投稿かを選ぶ")).toBeNull();

    await user.type(within(checklist).getByLabelText("日付"), "2026-10-11");

    expect(within(checklist).getByText("すべて確認済み")).toBeTruthy();
    expect(screen.getByRole("button", { name: "承認する" })).toHaveProperty("disabled", false);
  });

  it("直すところがある下書きは承認できない", async () => {
    const user = userEvent.setup();
    open("/intake");
    await user.click(await screen.findByRole("link", { name: /^『月刊ミホン』2026 年 12 月号/ }));
    const checklist = await screen.findByRole("region", { name: "確認すること" });
    await user.click(within(checklist).getByRole("button", { name: "合っている" }));

    // 2 枚目の素材のページを、開始より前にする
    const to = (await screen.findAllByLabelText("ページ（まで）"))[1]!;
    await user.clear(to);
    await user.type(to, "3");

    expect(await screen.findByText(/承認する前に、次のところを直してください/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "承認する" })).toHaveProperty("disabled", true);
  });

  it("第三者の投稿は、公開してよいかを決めるまで承認できない", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake");
    const fan = (await source.listIntake("pending")).find((i) => i.channelKey === "x:third_party")!;
    await user.click(
      await screen.findByRole("link", { name: new RegExp(fan.title!.slice(0, 10)) }),
    );
    const checklist = await screen.findByRole("region", { name: "確認すること" });
    await user.click(within(checklist).getByRole("button", { name: "非公開のまま" }));
    expect(within(checklist).getByText("すべて確認済み")).toBeTruthy();
  });

  it("閲覧者と、登録されていない人には、承認の画面もメニューも出さない", async () => {
    for (const viewer of [
      { ...admin, isAdmin: false, canWork: false },
      { ...admin, isAdmin: false, canWork: false, isMember: false },
    ]) {
      open("/intake", viewer);
      expect(await screen.findByText(/承認の画面は、作業者と運営者が使えます。/)).toBeTruthy();
      const nav = screen.getByRole("navigation", { name: "画面" });
      expect(within(nav).queryByRole("link", { name: /承認/ })).toBeNull();
      cleanup();
    }
  });

  it("作業者は承認の画面を使え、承認済みの一覧に判断した日時と人が出る", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake", { ...admin, isAdmin: false });
    const nav = await screen.findByRole("navigation", { name: "画面" });
    expect(within(nav).getByRole("link", { name: /承認/ })).toBeTruthy();
    const pending = await source.listIntake("pending");
    const target = pending.find((i) => i.reviewReasons.length === 0)!;
    await source.decide(target.id, "approve");
    await user.click(await screen.findByRole("tab", { name: "承認済み" }));
    const row = await screen.findByRole("link", { name: new RegExp(target.title ?? "") });
    expect(within(row).getByText(/承認 .* ・ デモの運営者/)).toBeTruthy();
  });
});

/** 判断を送ると、gate を開けるまで返さないデモ版の窓口（承認に時間がかかる場合） */
class SlowDemoSource extends DemoSource {
  private gates: (() => void)[] = [];
  running = 0;
  maxRunning = 0;
  sent: string[] = [];
  /** いちばん古い送信を終わらせる */
  open() {
    this.gates.shift()?.();
  }
  get waiting() {
    return this.gates.length;
  }
  override async decide(...args: Parameters<DemoSource["decide"]>) {
    this.sent.push(args[0]);
    this.running++;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    await new Promise<void>((resolve) => this.gates.push(resolve));
    try {
      return await super.decide(...args);
    } finally {
      this.running--;
    }
  }
}

describe("承認の順番待ち", () => {
  it("承認を押すとすぐ次の下書きへ進み、送っている間に直したものは、送り終わっても消えない", async () => {
    const user = userEvent.setup();
    const source = new SlowDemoSource(0);
    const router = createMemoryRouter(routes, { initialEntries: ["/intake"] });
    render(
      <Ctx.Provider value={{ source, viewer: admin }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    const ready = (await source.listIntake("pending")).filter((i) => i.reviewReasons.length === 0);
    expect(ready.length).toBeGreaterThanOrEqual(2);
    const first = ready[0]!;
    await user.click(await screen.findByRole("link", { name: new RegExp(first.title ?? "") }));
    await user.click(await screen.findByRole("button", { name: "承認する" }));

    // 承認が終わるのを待たずに、次の下書きへ進む
    expect(await screen.findByText("前の下書きを承認に回しました")).toBeTruthy();
    const second = router.state.location.pathname;
    expect(second).not.toBe(`/intake/${first.id}`);
    const progress = screen.getByRole("region", { name: "判断の進み具合" });
    expect(await within(progress).findByText("承認しています")).toBeTruthy();

    // 次の下書きで作業を進める
    await user.click(screen.getByText("判断のメモを付ける"));
    await user.type(screen.getByPlaceholderText("判断のメモ（任意）"), "作業の途中");

    // 前の承認が終わっても、開いている下書きは読み直さず、移りもしない
    source.open();
    expect(await within(progress).findByText("送り終わりました")).toBeTruthy();
    expect(router.state.location.pathname).toBe(second);
    expect(screen.getByPlaceholderText("判断のメモ（任意）")).toHaveProperty("value", "作業の途中");
    expect(screen.queryByText("読み込んでいます")).toBeNull();
    expect((await source.getIntake(first.id)).state).toBe("approved");
  });

  it("続けて押しても、1 件ずつ順に送り、同じ下書きは二重に送らない", async () => {
    const user = userEvent.setup();
    const source = new SlowDemoSource(0);
    const router = createMemoryRouter(routes, { initialEntries: ["/intake"] });
    render(
      <Ctx.Provider value={{ source, viewer: admin }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    const ready = (await source.listIntake("pending")).filter((i) => i.reviewReasons.length === 0);
    const [a, b] = [ready[0]!, ready[1]!];

    // a を承認し、b を開いて保留にする（a はまだ送っている途中）
    await user.click(await screen.findByRole("link", { name: new RegExp(a.title ?? "") }));
    await user.click(await screen.findByRole("button", { name: "承認する" }));
    await screen.findByText("前の下書きを承認に回しました");
    await user.click(screen.getByRole("link", { name: new RegExp(b.title ?? "") }));
    await user.click(await screen.findByRole("button", { name: "保留" }));

    // 送っている a をもう一度開いても、もう押せない
    await user.click(
      within(screen.getByRole("region", { name: "判断の進み具合" })).getByRole("link", {
        name: new RegExp(a.title ?? ""),
      }),
    );
    expect(await screen.findByText(/承認しています。ほかの下書きを開いて/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "承認する" })).toBeNull();

    await waitFor(() => expect(source.waiting).toBe(1));
    source.open();
    await waitFor(() => expect(source.waiting).toBe(1));
    source.open();
    await within(screen.getByRole("region", { name: "判断の進み具合" })).findByText(
      "送り終わりました",
    );

    expect(source.sent).toEqual([a.id, b.id]);
    expect(source.maxRunning).toBe(1);
    expect((await source.getIntake(a.id)).state).toBe("approved");
    expect((await source.getIntake(b.id)).state).toBe("on_hold");
  });
});

describe("承認の一覧の並べ方と、置き換わった下書き", () => {
  it("並べ方を選ぶと、その順に並び、URL に残る", async () => {
    const user = userEvent.setup();
    const { source, router } = open("/intake");
    const newest = (await source.listIntake("pending", "captured_desc"))[0]!;
    const oldest = (await source.listIntake("pending", "captured_asc"))[0]!;
    expect(newest.id).not.toBe(oldest.id);
    const list = await screen.findByRole("region", { name: "下書きの一覧" });
    // 承認待ちの既定は、取り込んだ新しい順（URL には書かない）
    await waitFor(() =>
      expect(within(list).getAllByRole("link")[0]!.getAttribute("href")).toContain(newest.id),
    );
    expect(router.state.location.search).not.toContain("sort=");

    await user.selectOptions(within(list).getByLabelText("並べ方"), "captured_asc");
    await waitFor(() =>
      expect(within(list).getAllByRole("link")[0]!.getAttribute("href")).toContain(oldest.id),
    );
    expect(router.state.location.search).toContain("sort=captured_asc");
    // 投稿の日時で並べると、行には投稿の日時を出す
    await user.selectOptions(within(list).getByLabelText("並べ方"), "published_desc");
    await waitFor(() =>
      expect(
        [...list.querySelectorAll(".intake-row .intake-meta")].every((m) =>
          m.textContent?.includes("投稿 "),
        ),
      ).toBe(true),
    );
    await user.selectOptions(within(list).getByLabelText("並べ方"), "captured_asc");
    // タブを変えても並べ方は残る
    await user.click(within(list).getByRole("tab", { name: "保留" }));
    expect(router.state.location.search).toContain("sort=captured_asc");
    // 承認済みの既定は、判断の新しい順
    await user.click(within(list).getByRole("tab", { name: "承認済み" }));
    await user.selectOptions(within(list).getByLabelText("並べ方"), "default");
    expect(router.state.location.search).not.toContain("sort=");
    expect(
      within(list).getByRole<HTMLSelectElement>("combobox", { name: "並べ方" }).selectedOptions[0]
        ?.textContent,
    ).toBe("判断の新しい順（既定）");
  });

  it("開いている間に貼り直しで置き換わった下書きは、承認できずに理由が出る", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake?state=pending");
    const target = (await source.listIntake("pending")).find((i) => i.reviewReasons.length === 0)!;
    await user.click(await screen.findByRole("link", { name: new RegExp(target.title ?? "") }));
    await screen.findByRole("button", { name: "承認する" });
    // 開いている間に、Discord から貼り直されて取り込んだ日時が変わった
    const store = (source as unknown as { intakes: { id: string; capturedAt: string }[] }).intakes;
    store.find((i) => i.id === target.id)!.capturedAt = "2099-01-01T00:00:00.000Z";

    await user.click(screen.getByRole("button", { name: "承認する" }));
    const progress = await screen.findByRole("region", { name: "判断の進み具合" });
    expect(await within(progress).findByText("承認できませんでした")).toBeTruthy();
    expect(within(progress).getByText(/開いている間に新しい内容に置き換わりました/)).toBeTruthy();
    expect((await source.getIntake(target.id)).state).toBe("pending");
  });
});

describe("言及している箇所の印", () => {
  it("言及の段落を押すと「関係あり」の印が付き、承認すると言及の根拠に残る。付けなくても承認できる", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake");
    // 言及の段落があり、確認することが無い下書き（架空のデータ）
    // 本人の記事では言及の段落を出さないので、ほかの人の記事から選ぶ
    const subjects = new Set((await source.listArchiveSubjects()).map((s) => s.id));
    let target: { id: string; title: string | null } | null = null;
    for (const item of await source.listIntake("pending")) {
      if (item.reviewReasons.length > 0) continue;
      const detail = await source.getIntake(item.id);
      const own = (detail.draft.links ?? []).some(
        (l) => l.role === "author" && subjects.has(l.to_id),
      );
      if (
        !own &&
        mentionParagraphs(detail.draft, (l) => l.evidence?.["purpose"] !== "tag").length > 0
      ) {
        target = item;
        break;
      }
    }
    expect(target).not.toBeNull();
    await user.click(await screen.findByRole("link", { name: new RegExp(target!.title ?? "") }));
    const tickets = await screen.findByRole("list", { name: "言及している段落" });
    const first = within(tickets).getAllByRole("button")[0]!;
    expect(first.getAttribute("aria-pressed")).toBe("false");
    await user.click(first);
    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(within(first).getByText("関係あり")).toBeTruthy();
    expect(screen.getByText(/印を付けた段落 1 件/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "承認する" }));
    await within(await screen.findByRole("region", { name: "判断の進み具合" })).findByText(
      "送り終わりました",
    );
    const approved = await source.getIntake(target!.id);
    const excerpts = (approved.draft.links ?? []).flatMap((l) =>
      Array.isArray(l.evidence?.["excerpts"]) ? (l.evidence["excerpts"] as { text: string }[]) : [],
    );
    expect(excerpts.length).toBeGreaterThan(0);
    expect(excerpts[0]!.text.length).toBeGreaterThan(0);
  });
});

describe("探す・投稿", () => {
  it("言葉で探し、投稿を開くと、素材を元の順番で見られる", async () => {
    const user = userEvent.setup();
    open("/search");
    await user.type(await screen.findByRole("searchbox"), "深呼吸");
    await user.click(screen.getByRole("button", { name: "検索" }));
    await user.click(await screen.findByRole("link", { name: "はじめての公演" }));
    expect(await screen.findByRole("heading", { name: "はじめての公演" })).toBeTruthy();
    expect(screen.getByText("終演後、楽屋で")).toBeTruthy();
    // 非公開の素材には印を付ける
    expect(screen.getAllByText("非公開").length).toBeGreaterThan(0);
  });
});

describe("動画", () => {
  it("動画は再生せず、サムネイルと視聴リンクで見せる（有料は保存先、無料は元の動画）", async () => {
    open("/posts/b1000000-0000-4000-8000-000000000004");
    const paid = await screen.findByRole("link", { name: "保存先で視聴する" });
    expect(paid.getAttribute("href")).toBe("https://example.com/drive/live-day2.mp4");
    expect(document.querySelector("video")).toBeNull();
    cleanup();

    open("/posts/b1000000-0000-4000-8000-000000000005");
    const free = await screen.findByRole("link", { name: "元の動画で視聴する" });
    expect(free.getAttribute("href")).toBe("https://example.com/watch/mihon-digest");
  });
});

describe("承認の画面のタグ付け", () => {
  it("写真を押すと本人の印が付き、一緒に写っている人と本文に出てくる人を足して承認すると、下書きに記録される", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake/d2000000-0000-4000-8000-000000000002");
    const photos = await screen.findByRole("region", { name: /写真 4 枚/ });
    expect(await within(photos).findByText("1 / 4 枚")).toBeTruthy();

    // 写真 3 を押して本人の印を付け、写真 3 に一緒に写っている人を選ぶ
    await user.click(
      await within(photos).findByRole("button", {
        name: /^写真 3（押すと 試験 花子 の印を付ける）/,
      }),
    );
    expect(within(photos).getByText("2 / 4 枚")).toBeTruthy();
    expect(
      within(photos).getByRole("button", { name: /^写真 3（試験 花子 の印あり/, pressed: true }),
    ).toBeTruthy();
    const together = within(photos).getByLabelText("写真 3 に一緒に写っている人を足す");
    await user.selectOptions(
      together,
      await within(together).findByRole("option", { name: "仮名 ゆい" }),
    );

    // 本人のブログでないので、言及しているところを見せる。タグ付けの候補の段落は見せない
    const article = screen.getByRole("region", { name: "言及しているところ" });
    expect(within(article).getAllByText("はなちゃん").length).toBeGreaterThan(0);
    expect(within(article).queryByText("ゆいちゃん")).toBeNull();

    const record = screen.getByRole("region", { name: "この記事で記録すること" });
    expect(
      within(record).getByText(/試験 花子/, { selector: ".record-appears span" }),
    ).toBeTruthy();
    await user.click(within(record).getByRole("button", { name: /仮名 ゆい/, pressed: true }));
    expect(within(record).getByRole("button", { name: /仮名 ゆい/, pressed: false })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "承認する" }));
    await screen.findByText("前の下書きを承認に回しました");
    await sentAll();

    const approved = await source.getIntake("d2000000-0000-4000-8000-000000000002");
    const links = approved.draft.links ?? [];
    const photo3 = links.filter(
      (l) => l.role === "appears" && typeof l.from === "object" && l.from.asset === "photo-3",
    );
    expect(photo3.filter((l) => l.accepted !== false).map((l) => l.origin)).toEqual([
      "human",
      "human",
    ]);
    // 画面で見せたまま承認した言及は、人が確かめたものとして残る。外したものは外したまま
    const mentions = links.filter((l) => l.role === "mentioned");
    expect(mentions.every((l) => l.evidence?.["reviewed"] === true || l.origin === "human")).toBe(
      true,
    );
    expect(mentions.some((l) => l.accepted === false)).toBe(true);
  });

  it("本人のブログでは言及の段落を出さず、本文は畳んでおく", async () => {
    open("/intake/d2000000-0000-4000-8000-000000000001");
    const article = await screen.findByRole("region", { name: "本文" });
    expect(within(article).queryByRole("figure")).toBeNull();
    expect(within(article).getByText("本文をすべて読む")).toBeTruthy();
  });

  it("候補のプルダウンから選ぶか、題名で探して紐付ける。合う出来事が無ければその場で作れる", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake/d2000000-0000-4000-8000-000000000001");
    const events = await screen.findByRole("region", { name: /出来事/ });
    const combo = within(events).getByRole("combobox", { name: "出来事を選ぶ・題名で探す" });
    // 押すと、日付の近い出来事が関連の高い順に開く
    await user.click(combo);
    const list = await within(events).findByRole("listbox", { name: "出来事の候補" });
    await user.click(
      await within(list).findByRole("option", { name: /ラジオ「仮の時間」第 12 回/ }),
    );
    expect(
      within(events).getByRole("button", { name: "ラジオ「仮の時間」第 12 回 の紐付けを外す" }),
    ).toBeTruthy();

    // 打つと絞り込める。キーボードでも選べる
    await user.type(combo, "冬の");
    await within(events).findByRole("option", { name: /冬の試験公演 1 日目/ });
    while (
      within(events).getByRole("option", { selected: true }).textContent?.includes("1 日目") !==
      true
    ) {
      await user.keyboard("{ArrowDown}");
    }
    await user.keyboard("{Enter}");
    expect(
      within(events).getByRole("button", { name: "冬の試験公演 1 日目 の紐付けを外す" }),
    ).toBeTruthy();
    // 合う出来事が無ければ、承認の画面でもその場で作って紐付けられる（設計書 決定記録 0051）
    await user.type(combo, "まだ無い出来事");
    await user.click(
      await within(events).findByRole("option", { name: /「まだ無い出来事」で新しく作る/ }),
    );
    const create = within(events).getByRole("group", { name: "出来事をその場で作る" });
    expect(within(create).getByText(/この投稿に紐付けます/)).toBeTruthy();
    await user.click(within(create).getByRole("button", { name: "作って紐付ける" }));
    await within(events).findByRole("button", { name: "まだ無い出来事 の紐付けを外す" });
    expect(await within(events).findByText(/「まだ無い出来事」を作って紐付けました/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "承認する" }));
    await screen.findByText("前の下書きを承認に回しました");
    await sentAll();
    const approved = await source.getIntake("d2000000-0000-4000-8000-000000000001");
    const about = (approved.draft.links ?? []).filter((l) => l.role === "about");
    expect(about).toHaveLength(3);
  });
});

describe("レギュラーの作品の回をその場で作る（決定記録 0071）", () => {
  it("レギュラーの作品を選ぶと、その作品の回として本人の出演を付けて作る", async () => {
    const user = userEvent.setup();
    const source = Object.assign(new DemoSource(0), {
      listWorks: vi.fn(() =>
        Promise.resolve([
          {
            id: "00000000-0000-4000-8000-0000000000r1",
            name: "架空のレギュラー番組",
            subtype: "radio_program",
            regular: true,
            events: 0,
            latest: null,
            materials: 0,
          },
          {
            id: "00000000-0000-4000-8000-0000000000r2",
            name: "架空の単発の番組",
            subtype: "tv_program",
            regular: false,
            events: 0,
            latest: null,
            materials: 0,
          },
        ]),
      ),
    });
    vi.spyOn(source, "listArchiveSubjects").mockResolvedValue([
      { id: "m1", type: "entity", label: "試験 花子" },
    ]);
    const saveEvent = vi.spyOn(source, "saveEvent");
    const router = createMemoryRouter(routes, {
      initialEntries: ["/intake/d2000000-0000-4000-8000-000000000001"],
    });
    render(
      <Ctx.Provider value={{ source, viewer: admin }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    const events = await screen.findByRole("region", { name: /出来事/ });
    await user.click(within(events).getByRole("button", { name: /合う出来事が無ければ/ }));
    const create = within(events).getByRole("group", { name: "出来事をその場で作る" });
    const works = await within(create).findByLabelText(/レギュラーの作品/);
    // レギュラーの印の作品だけを出す
    expect(
      within(works)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["選ばない", "架空のレギュラー番組"]);
    await user.selectOptions(works, "00000000-0000-4000-8000-0000000000r1");
    await user.type(within(create).getByLabelText("回の番号（任意）"), "7");
    await user.type(within(create).getByLabelText("日付（任意）"), "2026-10-01");
    await user.click(within(create).getByRole("button", { name: "作って紐付ける" }));
    await within(events).findByRole("button", { name: "架空のレギュラー番組 #7 の紐付けを外す" });
    expect(saveEvent.mock.calls[0]![1]).toEqual(
      expect.objectContaining({
        kind: "episode",
        title: "架空のレギュラー番組 #7",
        workId: "00000000-0000-4000-8000-0000000000r1",
        episodeNumber: 7,
        startsOn: "2026-10-01",
        participants: [
          { entityId: "m1", role: "regular", status: "appeared", characterName: null },
        ],
      }),
    );
  });
});

describe("情報源の種類（決定記録 0068）", () => {
  it("一覧と下書きの画面に出典の種類を出し、種類で絞り込める", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake");
    const talk = (await source.listIntake("pending", "default", "message"))[0]!;
    expect(talk.channelKind).toBe("message");
    const all = await source.listIntake("pending");
    expect(all.length).toBeGreaterThan(1);

    const select = await screen.findByRole("combobox", { name: "情報源の種類" });
    await within(select).findByRole("option", { name: "トーク（1）" });
    await user.selectOptions(select, "message");
    const list = await screen.findByRole("list");
    await waitFor(() => expect(within(list).getAllByRole("link")).toHaveLength(1));

    await user.click(within(list).getByRole("link"));
    const source_ = await screen.findByText("出典の種類");
    expect(within(source_).getByText("トーク")).toBeTruthy();
    // 書いた人は持ち主なので、警告は出ない
    expect(screen.queryByText(/トークの書いた人は/)).toBeNull();
  });

  it("トークの書いた人が持ち主と違えば警告し、持ち主に直せる。違うままは承認できない", async () => {
    const user = userEvent.setup();
    const source = new DemoSource(0);
    const talk = (await source.listIntake("pending", "default", "message"))[0]!;
    const detail = await source.getIntake(talk.id);
    const owner = detail.channelOwnerId!;
    const other = "00000000-0000-4000-8000-0000000000aa";
    // 書いた人を別の人にした下書き（人の手の誤り）
    const wrong = {
      ...detail.draft,
      links: [
        ...(detail.draft.links ?? []).filter((l) => l.role !== "author"),
        {
          from: "post" as const,
          to_type: "entity" as const,
          to_id: other,
          role: "author",
          origin: "human" as const,
          confidence: 1,
        },
      ],
    };
    await expect(source.decide(talk.id, "approve", { draft: wrong })).rejects.toThrow(/持ち主/);

    let changed: DraftInput | null = null;
    render(
      <RecordPanel
        draft={wrong}
        onChange={(d) => (changed = d)}
        candidates={[]}
        name={(id) => (id === owner ? "架空 花子" : "別の人")}
        channelAvailability="paid"
        fixedAuthor={owner}
        readOnly={false}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("架空 花子");
    await user.click(screen.getByRole("button", { name: "持ち主を書いた人にする" }));
    expect(authorsOf(changed!)).toEqual([owner]);
    expect((await source.decide(talk.id, "approve", { draft: changed! })).postId).toBeTruthy();
  });

  it("持ち主の無いトークの情報源は、承認できないことを知らせる", () => {
    render(
      <RecordPanel
        draft={{ version: 1, post: { classification: "public" }, assets: [], links: [] }}
        onChange={() => {}}
        candidates={[]}
        name={() => ""}
        channelAvailability="paid"
        fixedAuthor={null}
        readOnly={false}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("持ち主");
  });
});

describe("その場で作る出来事に本人の出演を付ける（決定記録 0080）", () => {
  it("出演を選ぶと、種類ごとの役割の初めの値で本人の出演を付けて作る", async () => {
    const user = userEvent.setup();
    const source = new DemoSource(0);
    vi.spyOn(source, "listArchiveSubjects").mockResolvedValue([
      { id: "m1", type: "entity", label: "試験 花子" },
    ]);
    const saveEvent = vi.spyOn(source, "saveEvent");
    const router = createMemoryRouter(routes, {
      initialEntries: ["/intake/d2000000-0000-4000-8000-000000000001"],
    });
    render(
      <Ctx.Provider value={{ source, viewer: admin }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    const events = await screen.findByRole("region", { name: /出来事/ });
    await user.click(within(events).getByRole("button", { name: /合う出来事が無ければ/ }));
    const create = within(events).getByRole("group", { name: "出来事をその場で作る" });
    await user.type(within(create).getByLabelText("題名"), "架空の握手会");
    await user.selectOptions(within(create).getByLabelText("種類"), "meet_greet");
    await user.selectOptions(await within(create).findByLabelText("試験 花子の出演"), "scheduled");
    // ミーグリなどの役割の初めの値は「主体」
    expect(within(create).getByLabelText<HTMLSelectElement>("役割").value).toBe("host");
    await user.click(within(create).getByRole("button", { name: "作って紐付ける" }));
    await within(events).findByRole("button", { name: "架空の握手会 の紐付けを外す" });
    expect(saveEvent.mock.calls[0]![1]).toEqual(
      expect.objectContaining({
        kind: "meet_greet",
        participants: [{ entityId: "m1", role: "host", status: "scheduled", characterName: null }],
      }),
    );
  });

  it("番組の回を作るとき、番組の作品をその場で作って付け、題名の回の番号を入れる", async () => {
    const user = userEvent.setup();
    const source = new DemoSource(0);
    const createEntity = vi.spyOn(source, "createEntity");
    const saveEvent = vi.spyOn(source, "saveEvent");
    const router = createMemoryRouter(routes, {
      initialEntries: ["/intake/d2000000-0000-4000-8000-000000000001"],
    });
    render(
      <Ctx.Provider value={{ source, viewer: admin }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    const events = await screen.findByRole("region", { name: /出来事/ });
    await user.click(within(events).getByRole("button", { name: /合う出来事が無ければ/ }));
    const create = within(events).getByRole("group", { name: "出来事をその場で作る" });
    await user.type(within(create).getByLabelText("題名"), "架空の歌番組 #12");
    await user.selectOptions(within(create).getByLabelText("種類"), "episode");
    await user.selectOptions(await within(create).findByLabelText("番組（任意）"), "__new__");
    // 名前は題名から回の印を外したもの
    expect(within(create).getByLabelText<HTMLInputElement>("作品の名前").value).toBe(
      "架空の歌番組",
    );
    await user.selectOptions(within(create).getByLabelText("作品の種類"), "tv_program");
    await user.click(within(create).getByRole("radio", { name: "公開" }));
    await user.click(within(create).getByRole("button", { name: "作って紐付ける" }));
    await within(events).findByRole("button", { name: "架空の歌番組 #12 の紐付けを外す" });
    expect(createEntity).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "work",
        subtype: "tv_program",
        name: "架空の歌番組",
        classification: "public",
      }),
    );
    const workId = ((await createEntity.mock.results[0]!.value) as { id: string }).id;
    expect(saveEvent.mock.calls[0]![1]).toEqual(
      expect.objectContaining({ kind: "episode", workId, episodeNumber: 12 }),
    );
  });
});

describe("そのまま承認できる下書きをまとめて承認（決定記録 0081）", () => {
  it("運営者は題名を見て、外したもの以外をまとめて承認できる", async () => {
    const user = userEvent.setup();
    const { source } = open("/intake");
    await user.click(
      await screen.findByRole("button", {
        name: /そのまま承認できる下書きをまとめて承認する（2 件）/,
      }),
    );
    const panel = screen.getByRole("region", { name: "そのまま承認できる下書きをまとめて承認" });
    const boxes = within(panel).getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    // 写っている人を確かめていない画像のある下書きは出さない
    expect(within(panel).queryByText("ツアーの思い出")).toBeNull();
    await user.click(within(panel).getByRole("checkbox", { name: /同期とおでかけ/ }));
    await user.click(within(panel).getByRole("button", { name: "選んだ 1 件を承認する" }));
    await sentAll();
    const approved = (await source.listIntake("approved")).map((i) => i.title);
    expect(approved.some((t) => t?.startsWith("今日は自主練のあと"))).toBe(true);
    expect((await source.listIntake("pending")).map((i) => i.title)).toContain("同期とおでかけ");
  });

  it("作業者にはまとめて承認を出さない", async () => {
    open("/intake", { ...admin, isAdmin: false });
    await screen.findByRole("heading", { name: "承認" });
    await screen.findAllByRole("link", { name: /同期とおでかけ/ });
    expect(screen.queryByRole("button", { name: /まとめて承認する/ })).toBeNull();
  });
});

describe("振り分けで残したものの写真（決定記録 0084）", () => {
  it("本人の印が無い写真に「素材になりません」と出し、承認で保存する枚数も本人の写真だけで数える", async () => {
    const source = new DemoSource(0);
    const { items } = await source.listTriage({ source: "blog" });
    const item = items.find((i) => i.images.length > 0)!;
    await source.keepTriage(item.id, item.draft);
    const router = createMemoryRouter(routes, { initialEntries: [`/intake/${item.id}`] });
    render(
      <Ctx.Provider value={{ source, viewer: admin }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    const marks = await screen.findAllByText("素材になりません");
    const picked = item.images.filter((i) => i.appears).length;
    expect(marks).toHaveLength(item.images.length - picked);
  });
  it("撮影した人に本人を付けた写真は、写っていなくても素材にし、写真に「が撮影」と出す（決定記録 0089）", async () => {
    const source = new DemoSource(0);
    const { items } = await source.listTriage({ source: "blog" });
    const item = items.find((i) => i.images.some((img) => !img.appears))!;
    const [subject] = await source.listArchiveSubjects();
    const shot = item.images.find((img) => !img.appears)!;
    await source.keepTriage(item.id, {
      ...item.draft,
      links: [
        ...(item.draft.links ?? []),
        {
          from: { asset: shot.ref },
          to_type: "entity",
          to_id: subject!.id,
          role: "photographer",
          origin: "human",
        },
      ],
    });
    const router = createMemoryRouter(routes, { initialEntries: [`/intake/${item.id}`] });
    render(
      <Ctx.Provider value={{ source, viewer: admin }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    expect(await screen.findByText(`${subject!.label} が撮影`)).toBeTruthy();
    const picked = item.images.filter((i) => i.appears).length;
    expect(screen.queryAllByText("素材になりません")).toHaveLength(item.images.length - picked - 1);

    // 承認すると、撮影した写真も素材になる
    await userEvent.click(await screen.findByRole("button", { name: "承認する" }));
    await waitFor(async () =>
      expect((await source.listIntake("approved")).some((i) => i.id === item.id)).toBe(true),
    );
    const { draft } = await source.getIntake(item.id);
    expect((draft.assets ?? []).map((a) => a.ref)).toContain(shot.ref);
  });
});

describe("承認で素材にしなかった画像を戻す（決定記録 0089）", () => {
  it("外れた画像がある下書きに戻すボタンを出し、押すと戻して結果を知らせる", async () => {
    const id = "d2000000-0000-4000-8000-000000000001";
    const source = new DemoSource(0);
    const getIntake = source.getIntake.bind(source);
    let dropped = 2;
    vi.spyOn(source, "getIntake").mockImplementation(async (i) => ({
      ...(await getIntake(i)),
      droppedImages: dropped,
    }));
    const restore = vi.fn(() => {
      dropped = 0;
      return Promise.resolve({ restored: 2, missing: 0 });
    });
    Object.assign(source, { restoreIntakeImages: restore });
    const router = createMemoryRouter(routes, { initialEntries: [`/intake/${id}`] });
    render(
      <Ctx.Provider value={{ source, viewer: admin }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    const panel = await screen.findByRole("region", { name: "素材にしなかった画像" });
    expect(panel.textContent).toMatch(/2\s*枚/);
    await userEvent.click(within(panel).getByRole("button", { name: "画像を下書きに戻す" }));
    expect(restore).toHaveBeenCalledWith(id);
    expect(await screen.findByText(/画像 2 枚を下書きに戻しました/)).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "素材にしなかった画像" })).toBeNull(),
    );
  });
});
