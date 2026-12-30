// いま行っている作業（API への書き込み 1 回）の情報（設計書 決定記録 0100）
//
// 誰が（人・AI・仕組み）どの作業で変えたかを変更履歴（app.history）に残すため、作業の間だけ覚えておき、
// トランザクションの始めにデータベースへ伝える。

import { AsyncLocalStorage } from "node:async_hooks";
import { sql, type Transaction } from "kysely";
import type { DB } from "./database.ts";

export interface Work {
  /** app.work_log と app.history をつなぐ番号 */
  requestId: string;
  /** ログインした人（AI の作業なら頼んだ人）。鍵で呼ぶ仕組みなら null */
  userId: string | null;
  /** AI の作業なら、AI の名前 */
  agent: string | null;
}

const current = new AsyncLocalStorage<Work>();

export function runWork<T>(work: Work, fn: () => Promise<T>): Promise<T> {
  return current.run(work, fn);
}

export function currentWork(): Work | undefined {
  return current.getStore();
}

/** このトランザクションの変更履歴に、直した人・AI の名前・作業の番号を残す */
export async function markWork(trx: Transaction<DB>, userId?: string | null): Promise<void> {
  const work = current.getStore();
  const sub = userId ?? work?.userId;
  if (!sub && !work) return;
  const claims = {
    ...(sub ? { sub } : {}),
    ...(work ? { request_id: work.requestId } : {}),
    ...(work?.agent ? { agent: work.agent } : {}),
  };
  await sql`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`.execute(trx);
}
