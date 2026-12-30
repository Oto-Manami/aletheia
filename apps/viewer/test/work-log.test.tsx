// 作業履歴と AI の名乗り（設計書 決定記録 0101）。人・出来事はすべて架空
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureAgent, currentAgent, setAgent } from "../src/agent.ts";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import type { WorkLog } from "../src/source/types.ts";

afterEach(() => {
  cleanup();
  setAgent(null);
});

function open(path: string, canWork = true) {
  const source = new DemoSource(0);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Ctx.Provider
      value={{
        source,
        viewer: { name: "試験", isMember: true, isAdmin: false, canWork, discordUserId: null },
      }}
    >
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  return source;
}

describe("作業履歴の画面", () => {
  it("人と AI を見分けて並べ、AI だけに絞れる", async () => {
    open("/work-log");
    const list = await screen.findByRole("list", { name: "作業" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText("claude（見本 運営が依頼）")).toBeTruthy();
    expect(within(list).getByText(/承認した/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "AI" }));
    await vi.waitFor(() => expect(screen.queryByText(/承認した/)).toBeNull());
    expect(await screen.findByText(/出来事を直した/)).toBeTruthy();
  });

  it("変わったところの、前と後を見せる", async () => {
    open("/work-log?kind=ai");
    fireEvent.click(await screen.findByRole("button", { name: "変わったところ" }));
    expect(await screen.findByText(/架空のライフ → 架空のライブ/)).toBeTruthy();
  });

  it("続きを読むと、前の作業を後ろに足す", async () => {
    const source = open("/search");
    cleanup();
    const [first, second] = source.workItems;
    const workLog = vi.fn((filter: { before?: number }) =>
      Promise.resolve<WorkLog>(
        filter.before
          ? { items: [second!], next: null, workers: [] }
          : { items: [first!], next: 2, workers: [] },
      ),
    );
    source.workLog = workLog;
    const router = createMemoryRouter(routes, { initialEntries: ["/work-log"] });
    render(
      <Ctx.Provider
        value={{
          source,
          viewer: {
            name: "試験",
            isMember: true,
            isAdmin: false,
            canWork: true,
            discordUserId: null,
          },
        }}
      >
        <RouterProvider router={router} />
      </Ctx.Provider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "続きを読む" }));
    expect(await screen.findByText(/承認した/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "続きを読む" })).toBeNull();
    expect(workLog).toHaveBeenLastCalledWith({ before: 2 });
  });

  it("閲覧者には出さない", async () => {
    open("/work-log", false);
    expect(await screen.findByText("作業履歴は、作業者と運営者が見られます。")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "作業履歴" })).toBeNull();
  });
});

describe("AI の名乗り", () => {
  it("URL の ?agent= で名乗り、URL からは消す", () => {
    window.history.replaceState(null, "", "/events?agent=claude&q=x");
    captureAgent();
    expect(currentAgent()).toBe("claude");
    expect(window.location.search).toBe("?q=x");
  });

  it("形の違う名前では名乗らない", () => {
    window.history.replaceState(null, "", "/events?agent=Bad%20Name");
    captureAgent();
    expect(currentAgent()).toBeNull();
  });

  it("名乗っている間は知らせを出し、その場で外せる", async () => {
    setAgent("claude");
    open("/work-log");
    fireEvent.click(await screen.findByRole("button", { name: "名乗りを外してください" }));
    expect(currentAgent()).toBeNull();
    expect(screen.queryByText(/AI（claude）の作業として/)).toBeNull();
  });
});
