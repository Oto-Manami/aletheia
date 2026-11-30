// 原文の保存の欄。保存したページは押したときに読む（承認の画面で、大きなページを開いたときに読まない）
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageCapture } from "../src/components/PageCapture.tsx";

afterEach(cleanup);

describe("原文の保存の欄", () => {
  it("保存したページは、押したときに読み、閉じると捨てる", async () => {
    const user = userEvent.setup();
    const load = vi.fn(() => Promise.resolve("blob:page"));
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    render(
      <PageCapture
        rows={[
          {
            key: "original",
            label: "ページそのもの",
            purpose: "元の見た目",
            ok: true,
            required: true,
            detail: "保存済み",
            asset: {
              key: "page",
              mediaType: "webpage",
              textLength: 0,
              stored: true,
              byteSize: null,
              openUrl: null,
              inlineHtml: null,
              loadUrl: load,
            },
          },
        ]}
      />,
    );
    expect(load).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "保存した原文を見る" }));
    const frame = await screen.findByTitle("保存した原文");
    expect(frame.getAttribute("src")).toBe("blob:page");
    expect(frame.getAttribute("sandbox")).toBe("");
    await user.click(screen.getByRole("button", { name: "閉じる" }));
    expect(revoke).toHaveBeenCalledWith("blob:page");
  });
});
