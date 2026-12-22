// 画面の横のメニュー（作業と見る。件数。Issue #222）。デモ版の窓口で確かめる
import { cleanup, render, screen, within } from "@testing-library/react";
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

describe("メニュー", () => {
  it("メニューは「作業」と「見る」に分かれ、作業には件数が出る（顔認識も）", async () => {
    const router = createMemoryRouter(routes, { initialEntries: ["/linking"] });
    render(
      <Ctx.Provider value={{ source: new DemoSource(0), viewer: worker }}>
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    const nav = await screen.findByRole("navigation", { name: "画面" });
    const work = within(nav).getByRole("group", { name: "作業" });
    expect(
      await within(work).findByRole("link", { name: /顔認識.*確かめていない顔 \d+ 件/ }),
    ).toBeTruthy();
    expect(within(work).getByRole("link", { name: /紐付け/ })).toBeTruthy();
    const browse = within(nav).getByRole("group", { name: "見る" });
    expect(within(browse).getByRole("link", { name: "素材" })).toBeTruthy();
    expect(within(browse).getByRole("link", { name: "検索" })).toBeTruthy();
  });
});
