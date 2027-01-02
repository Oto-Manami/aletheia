// HTTP の受け口の設定。大きいファイルの受け取り（数 GB の動画。設計書 決定記録 0091）が途中で切れないようにする
import { type ServerType, serve } from "@hono/node-server";

/**
 * 1 回の呼び出しの本文を受け取り終えるまでの時間の上限（3 時間）。
 * Node.js の既定は 5 分で、保存先へ送りながら受け取る数 GB のファイルは途中で切られる（408）。
 * ヘッダーを受け取る時間の上限（既定の 1 分）は変えない
 */
export const REQUEST_TIMEOUT_MS = 3 * 60 * 60 * 1000;

export function listen(
  app: { fetch: Parameters<typeof serve>[0]["fetch"] },
  options: { port: number; hostname: string },
  onListening?: (info: { port: number }) => void,
): ServerType {
  return serve(
    { fetch: app.fetch, ...options, serverOptions: { requestTimeout: REQUEST_TIMEOUT_MS } },
    onListening,
  );
}
