// 承認の画面の「有料かどうか」。有料の情報源の投稿に経路が「無料」を付けていたら確かめる。データはすべて架空
import type { DraftInput } from "@aletheia/intake/draft";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { DraftEditor } from "../src/components/DraftEditor.tsx";
import { DemoSource } from "../src/source/demo.ts";

afterEach(cleanup);

function Editor({ initial, channel }: { initial: DraftInput; channel: string | null }) {
  const [draft, setDraft] = useState(initial);
  return (
    <>
      <DraftEditor
        draft={draft}
        onChange={setDraft}
        labels={new Map()}
        issues={[]}
        warnings={[]}
        source={new DemoSource(0)}
        readOnly={false}
        onLabel={() => {}}
        channelAvailability={channel}
      />
      <output data-testid="post">{JSON.stringify(draft.post)}</output>
    </>
  );
}

const draftOf = (post: Partial<DraftInput["post"]>): DraftInput => ({
  version: 1,
  post: { title: "試験の記事", classification: "public", ...post },
  assets: [],
  links: [],
  statements: [],
});
const post = () => JSON.parse(screen.getByTestId("post").textContent ?? "{}") as object;

describe("有料かどうか", () => {
  it("有料の情報源の投稿に経路が無料を付けていたら知らせ、押すと人が選んだ印を付ける", async () => {
    const user = userEvent.setup();
    render(<Editor initial={draftOf({ availability: "free" })} channel="paid" />);
    expect(screen.getByText(/情報源は有料です/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "無料として残す" }));
    expect(post()).toMatchObject({ availability: "free", availability_confirmed: true });
    expect(screen.queryByText(/情報源は有料です/)).toBeNull();
  });

  it("欄で選んだときも人が選んだ印を付け、未設定に戻すと外す", async () => {
    const user = userEvent.setup();
    render(<Editor initial={draftOf({})} channel="mixed" />);
    const select = screen.getByLabelText("有料かどうか");
    await user.selectOptions(select, "free");
    expect(post()).toMatchObject({ availability: "free", availability_confirmed: true });
    await user.selectOptions(select, "");
    expect(post()).not.toHaveProperty("availability");
    expect(post()).not.toHaveProperty("availability_confirmed");
  });

  it("無料の情報源では知らせない", () => {
    render(<Editor initial={draftOf({ availability: "free" })} channel="free" />);
    expect(screen.queryByRole("button", { name: "無料として残す" })).toBeNull();
  });
});
