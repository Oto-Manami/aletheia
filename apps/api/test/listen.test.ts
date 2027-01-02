// 受け口の時間の上限（大きいファイルの受け取りが 5 分で切れないこと。設計書 決定記録 0091）
import type { Server } from "node:http";
import { Hono } from "hono";
import { expect, it } from "vitest";
import { listen, REQUEST_TIMEOUT_MS } from "../src/listen.ts";

it("本文は 3 時間まで待ち、ヘッダーは既定の 1 分のままにする", async () => {
  const app = new Hono().get("/", (c) => c.text("ok"));
  let opened: (port: number) => void;
  const port = new Promise<number>((resolve) => (opened = resolve));
  const server = listen(app, { port: 0, hostname: "127.0.0.1" }, (info) =>
    opened(info.port),
  ) as Server;
  try {
    const res = await fetch(`http://127.0.0.1:${await port}/`);
    expect(await res.text()).toBe("ok");
    expect(server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
    expect(server.headersTimeout).toBe(60_000);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
