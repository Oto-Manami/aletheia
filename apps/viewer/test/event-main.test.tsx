// 出来事の画面の本編と、動画・音声（決定記録 0083）
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Ctx } from "../src/context.tsx";
import { routes } from "../src/routes.tsx";
import { DemoSource } from "../src/source/demo.ts";
import { type EventMaterial, SourceError } from "../src/source/types.ts";

afterEach(cleanup);

const viewer = {
  name: "試験",
  isMember: true,
  isAdmin: false,
  canWork: false,
  discordUserId: null,
};

function material(over: Partial<EventMaterial>): EventMaterial {
  return {
    postId: "p1",
    title: "架空の投稿",
    url: null,
    publishedAt: null,
    publishedDate: "2026-10-01",
    channelName: "架空の情報源",
    channelKind: "sns",
    role: "about",
    images: [],
    media: [],
    ...over,
  };
}

async function open(
  materials: EventMaterial[],
  media?: (assetId: string) => Promise<{ url: string; release: () => void }>,
) {
  const source = new DemoSource(0);
  const { items } = await source.listEvents({});
  const id = items[0]!.id;
  const base = await source.getEvent(id);
  vi.spyOn(source, "getEvent").mockResolvedValue({ ...base, materials });
  if (media) Object.assign(source, { assetMedia: media });
  const router = createMemoryRouter(routes, { initialEntries: [`/events/${id}`] });
  render(
    <Ctx.Provider value={{ source, viewer }}>
      <RouterProvider router={router} />
    </Ctx.Provider>,
  );
  await screen.findByRole("heading", { level: 3, name: /出典の記事/ });
}

describe("出来事の本編", () => {
  it("本編の素材をいちばん上に出し、動画をその場で再生する。出典の記事にも本編と出す", async () => {
    const media = vi.fn((assetId: string) =>
      Promise.resolve({ url: `blob:${assetId}`, release: () => {} }),
    );
    await open(
      [
        material({
          postId: "main",
          title: "架空の CM の映像",
          role: "part_of",
          media: [
            {
              assetId: "v1",
              mediaType: "video",
              durationMs: 30_000,
              byteSize: 2_000_000,
              hasPoster: false,
              openUrl: null,
            },
          ],
        }),
        material({ postId: "news", title: "架空の告知の記事" }),
      ],
      media,
    );
    const main = screen.getByRole("region", { name: "本編" });
    expect(within(main).getByRole("link", { name: "架空の CM の映像" })).toBeTruthy();
    expect(within(main).getByText(/0:30/)).toBeTruthy();
    expect(within(main).queryByText("架空の告知の記事")).toBeNull();
    await userEvent.click(
      within(main).getByRole("button", { name: "「架空の CM の映像」の動画を再生する" }),
    );
    expect(media).toHaveBeenCalledWith("v1");
    const video = await within(main).findByLabelText("架空の CM の映像");
    expect(video.tagName).toBe("VIDEO");
    // 出典の記事では、本編に印を付ける
    const sources = screen.getByRole("region", { name: /出典の記事/ });
    expect(within(sources).getAllByText("本編")).toHaveLength(1);
    // 本編だけで、ほかに画像が無ければ「画像」の欄は出さない
    expect(screen.queryByRole("heading", { name: /^画像/ })).toBeNull();
  });

  it("本編が無ければ本編の欄を出さない。告知・記録の素材の音声は「動画・音声」に出す。大きいものは保存先で開くよう知らせる", async () => {
    const media = vi.fn(() => Promise.reject(new SourceError("大きい", 413)));
    await open(
      [
        material({
          title: "架空のラジオの記録",
          media: [
            {
              assetId: "a1",
              mediaType: "audio",
              durationMs: null,
              byteSize: null,
              hasPoster: false,
              openUrl: "https://drive.example/a1",
            },
          ],
        }),
      ],
      media,
    );
    expect(screen.queryByRole("region", { name: "本編" })).toBeNull();
    const list = screen.getByRole("region", { name: /動画・音声（1 件）/ });
    await userEvent.click(
      within(list).getByRole("button", { name: "「架空のラジオの記録」の音声を再生する" }),
    );
    await waitFor(() =>
      expect(within(list).getByRole("alert").textContent).toBe(
        "大きい音声なので、ここでは再生しません",
      ),
    );
    expect(
      within(list)
        .getByRole("link", { name: /保存先で開く/ })
        .getAttribute("href"),
    ).toBe("https://drive.example/a1");
    expect(screen.getByRole("heading", { name: "画像（0 枚）" })).toBeTruthy();
  });
});
