// 作業履歴（設計書 決定記録 0100）: 誰が（人・AI・仕組み）、いつ、何をしたか。作業者・運営者が見る

import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useApp } from "../context.tsx";
import { formatInstant } from "../format.ts";
import type { WorkerKind, WorkLogItem, WorkLogWorker } from "../source/types.ts";
import { useLoad } from "../use-load.ts";

const KINDS: { value: WorkerKind | ""; label: string }[] = [
  { value: "", label: "すべて" },
  { value: "human", label: "人" },
  { value: "ai", label: "AI" },
  { value: "system", label: "仕組み" },
];

const TABLE_LABELS: Record<string, string> = {
  events: "出来事",
  event_participants: "出演",
  event_items: "セットリスト",
  event_item_participants: "曲ごとの参加",
  links: "紐付け",
  posts: "投稿",
  assets: "素材",
  asset_texts: "文章",
  entities: "作品・人物など",
  statements: "言明",
  articles: "記事",
  intake_items: "下書き",
};

function workerName(w: Pick<WorkLogWorker, "kind" | "userName" | "agent">): string {
  if (w.kind === "system") return "Bot・収集の処理";
  const person = w.userName ?? "名前の無い利用者";
  return w.kind === "ai" ? `${w.agent ?? "AI"}（${person}が依頼）` : person;
}

function targetPath(item: WorkLogItem): string | null {
  if (!item.targetId || item.action === "event_delete") return null;
  if (item.targetType === "event") return `/events/${item.targetId}`;
  if (item.targetType === "post") return `/posts/${item.targetId}`;
  if (item.targetType === "intake") return `/intake/${item.targetId}`;
  return item.action.startsWith("work_") || item.action === "episodes_create"
    ? `/works/${item.targetId}`
    : null;
}

export function WorkLogPage() {
  const { viewer } = useApp();
  const [params, setParams] = useSearchParams();
  const kind = KINDS.find((k) => k.value === params.get("kind"))?.value ?? "";
  const userId = params.get("user") ?? "";

  if (!viewer.canWork) {
    return (
      <section className="page narrow">
        <h1 className="page-title">作業履歴</h1>
        <p>作業履歴は、作業者と運営者が見られます。</p>
      </section>
    );
  }

  const choose = (nextKind: string, nextUser: string) => {
    const next = new URLSearchParams();
    if (nextKind) next.set("kind", nextKind);
    if (nextUser) next.set("user", nextUser);
    setParams(next, { replace: true });
  };

  return (
    <section className="page">
      <div className="page-head">
        <h1 className="page-title">作業履歴</h1>
        <p className="page-sub">誰が・いつ・何をしたか（記録を始める前の作業は出ません）</p>
      </div>
      <div className="tabs work-log-kinds" role="group" aria-label="作業した種類">
        {KINDS.map((k) => (
          <button
            key={k.value}
            type="button"
            className="tab"
            aria-pressed={kind === k.value && !userId}
            onClick={() => choose(k.value, "")}
          >
            {k.label}
          </button>
        ))}
      </div>
      {/* 絞り込みを変えたら、読み足した分を捨てて始めから読む */}
      <LogList key={`${kind}:${userId}`} kind={kind} userId={userId} choose={choose} />
    </section>
  );
}

function LogList({
  kind,
  userId,
  choose,
}: {
  kind: WorkerKind | "";
  userId: string;
  choose: (kind: string, user: string) => void;
}) {
  const { source } = useApp();
  const filter = { ...(kind ? { kind } : {}), ...(userId ? { userId } : {}) };
  const [first] = useLoad(() => source.workLog(filter), [source, kind, userId]);
  const [more, setMore] = useState<{ items: WorkLogItem[]; next: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  if (first.status === "loading") return <p className="quiet">読み込んでいます</p>;
  if (first.status === "error") {
    return (
      <p className="error" role="alert">
        読めませんでした: {first.error.message}
      </p>
    );
  }
  const items = [...first.data.items, ...(more?.items ?? [])];
  const next = more ? more.next : first.data.next;

  const readMore = async (before: number) => {
    setBusy(true);
    setFailure(null);
    try {
      const page = await source.workLog({ ...filter, before });
      setMore({ items: [...(more?.items ?? []), ...page.items], next: page.next });
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="panel panel-pad" aria-label="作業した人">
        <ul className="check-list work-log-workers">
          {first.data.workers.map((w) => (
            <li key={`${w.kind}:${w.userId}:${w.agent}`} className="check-row">
              <WorkerTag kind={w.kind} />
              <span className="check-title">
                <button
                  type="button"
                  className="link-button"
                  aria-pressed={kind === w.kind && userId === (w.userId ?? "")}
                  onClick={() => choose(w.kind, w.userId ?? "")}
                >
                  {workerName(w)}
                </button>
              </span>
              <span className="quiet">
                直近 7 日 {w.week} 回 ・ 合計 {w.total} 回 ・ 最後 {formatInstant(w.lastAt)}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {items.length === 0 ? (
        <p className="empty">作業の記録はまだありません。</p>
      ) : (
        <ol className="check-list" aria-label="作業">
          {items.map((item) => (
            <LogRow key={item.id} item={item} />
          ))}
        </ol>
      )}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {next !== null && (
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => void readMore(next)}
        >
          {busy ? "読み込んでいます" : "続きを読む"}
        </button>
      )}
    </>
  );
}

function WorkerTag({ kind }: { kind: WorkerKind }) {
  const label = KINDS.find((k) => k.value === kind)?.label;
  return <span className={`tag worker-${kind}`}>{label}</span>;
}

function LogRow({ item }: { item: WorkLogItem }) {
  const [open, setOpen] = useState(false);
  const path = targetPath(item);
  const label = item.targetLabel ?? (item.targetId ? "題名なし" : null);
  return (
    <li className="check-row work-log-row">
      <span className="work-log-date">{formatInstant(item.workedAt)}</span>
      <WorkerTag kind={item.kind} />
      <span className="work-log-worker">{workerName(item)}</span>
      <span className="check-title">
        {item.label}
        {item.itemCount > 1 && `（${item.itemCount} 件）`}
        {label && <>: {path ? <Link to={path}>{label}</Link> : label}</>}
      </span>
      <button
        type="button"
        className="link-button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        変わったところ
      </button>
      {open && <Changes id={item.id} />}
    </li>
  );
}

function Changes({ id }: { id: number }) {
  const { source } = useApp();
  const [detail] = useLoad(() => source.workChanges(id), [source, id]);
  if (detail.status === "loading")
    return <p className="work-log-changes quiet">読み込んでいます</p>;
  if (detail.status === "error") {
    return (
      <p className="error" role="alert">
        読めませんでした: {detail.error.message}
      </p>
    );
  }
  const { changes, total } = detail.data;
  if (changes.length === 0) {
    return (
      <p className="work-log-changes quiet">
        書き換え・削除はありません（新しく足しただけの作業など）。
      </p>
    );
  }
  return (
    <ul className="work-log-changes">
      {changes.map((c, i) => (
        <li key={i}>
          <strong>
            {TABLE_LABELS[c.table] ?? c.table}を{c.operation === "DELETE" ? "外した" : "直した"}
          </strong>
          {c.fields.map((f) => (
            <div key={f.column}>
              <code>{f.column}</code>: {f.from ?? "（なし）"}
              {c.operation === "UPDATE" && <> → {f.to ?? "（なし）"}</>}
            </div>
          ))}
        </li>
      ))}
      {total > changes.length && <li className="quiet">ほか {total - changes.length} 件</li>}
    </ul>
  );
}
