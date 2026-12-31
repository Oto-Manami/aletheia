// 顔認識の画面（設計書 決定記録 0085・0087・0100）: 承認済みの画像の、写っている人の候補（AI）を確かめる。
// 作業者・運営者が使う。承認待ちの下書きの候補は、承認の画面で扱う
//
// - 確かめる: 顔を 1 つずつ。「この人」「違う」「別の人」。確かめると精度に効く顔から並ぶ
// - 人ごと: 人を 1 人選び、その人が候補の 1 位の顔をまとめて並べる。違うものだけ外して、まとめて決める
// - 判定済み: 決めた顔を、誰がいつ・どう決めたかと一緒に新しい順に。取り消せる
// - 精度: 確かめた結果でどれだけ良くなったか、人ごとの確かめた結果と、取り違えた組

import { ImageOff } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { BackLink } from "../components/BackLink.tsx";
import { FaceLearning } from "../components/FaceLearning.tsx";
import { useApp } from "../context.tsx";
import { formatInstant } from "../format.ts";
import type {
  FaceDecidedItem,
  FaceDecision,
  FaceReviewItem,
  FaceReviewReason,
  FaceStats,
  PersonSummary,
} from "../source/types.ts";
import { useLoad } from "../use-load.ts";

type Tab = "review" | "person" | "decided" | "stats";
const TABS: { key: Tab; label: string }[] = [
  { key: "review", label: "確かめる" },
  { key: "person", label: "人ごと" },
  { key: "decided", label: "判定済み" },
  { key: "stats", label: "精度" },
];

const PAGE = 60;

/** 先に出している理由 */
const REASON_LABELS: Record<FaceReviewReason, string> = {
  close: "取り違えやすい",
  few: "お手本が少ない人",
  random: "無作為",
};

function percent(score: number): string {
  return `${Math.round(score * 100)}%`;
}

/**
 * 素材の画像の URL（読めなければ null、読み込み中は undefined）。thumbnail は縮めた画像、original は原本
 * （原本を読めない版・読めなかったときは縮めた画像）
 */
function useImage(
  assetId: string | undefined,
  kind: "thumbnail" | "original" = "thumbnail",
): string | null | undefined {
  const { source } = useApp();
  const [url, setUrl] = useState<{ id: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!assetId) return;
    let stopped = false;
    let release: (() => void) | undefined;
    const load = async () => {
      if (kind === "original") {
        const original = await source.assetOriginal?.(assetId).catch(() => null);
        if (original) return original;
      }
      return (await source.assetThumbnail?.(assetId)) ?? null;
    };
    void load().then((loaded) => {
      if (stopped) return loaded?.release();
      release = loaded?.release;
      setUrl({ id: assetId, url: loaded?.url ?? null });
    });
    return () => {
      stopped = true;
      release?.();
    };
  }, [source, assetId, kind]);
  if (!assetId) return null;
  return url?.id === assetId ? url.url : undefined;
}

function NoImage({ loading }: { loading: boolean }) {
  return (
    <span className="face-noimage">
      {loading ? "読み込み中" : <ImageOff size={16} aria-label="表示できません" />}
    </span>
  );
}

/** 画像全体に、顔の枠を重ねて見せる。onOpen を渡すと、押して拡大できる */
export function FaceOnImage({
  face,
  onOpen,
  kind = "thumbnail",
}: {
  face: FaceReviewItem;
  onOpen?: () => void;
  kind?: "thumbnail" | "original";
}) {
  const url = useImage(face.assets[0]?.assetId, kind);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const w = face.width ?? natural?.w;
  const h = face.height ?? natural?.h;
  const [l, t, r, b] = face.bbox;
  const body = (
    <div className="face-image">
      {url ? (
        <img
          src={url}
          alt=""
          onLoad={(e) =>
            setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
          }
        />
      ) : (
        <NoImage loading={url === undefined} />
      )}
      {url && w && h && (
        <span
          className="face-box"
          aria-hidden="true"
          style={{
            left: `${(l / w) * 100}%`,
            top: `${(t / h) * 100}%`,
            width: `${((r - l) / w) * 100}%`,
            height: `${((b - t) / h) * 100}%`,
          }}
        />
      )}
    </div>
  );
  if (!onOpen) return body;
  return (
    <button type="button" className="face-image-button" aria-label="拡大する" onClick={onOpen}>
      {body}
    </button>
  );
}

/** 画像を大きく見せる（原本を読めればそれ）。外側か「閉じる」・Esc で閉じる */
export function FaceZoom({ face, onClose }: { face: FaceReviewItem; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const top = face.candidates[0];
  return (
    <div
      className="face-zoom"
      role="dialog"
      aria-modal="true"
      aria-label="拡大した画像"
      onClick={onClose}
    >
      <div className="face-zoom-body" onClick={(e) => e.stopPropagation()}>
        <FaceOnImage face={face} kind="original" />
        <div className="face-zoom-foot">
          <span>
            {top ? `${top.label} ${percent(top.score)}` : ""}
            {face.assets[0]?.postTitle ? ` ・ ${face.assets[0].postTitle}` : ""}
          </span>
          <button type="button" className="button small" onClick={onClose}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}

/** 顔のところだけを切り抜いて見せる（周りを少し広めに） */
export function FaceCrop({ face }: { face: FaceReviewItem }) {
  const url = useImage(face.assets[0]?.assetId);
  const [l, t, r, b] = face.bbox;
  if (!url || !face.width || !face.height) {
    return url ? <FaceOnImage face={face} /> : <NoImage loading={url === undefined} />;
  }
  const pad = Math.max(r - l, b - t) * 0.35;
  const left = Math.max(0, l - pad);
  const top = Math.max(0, t - pad);
  const right = Math.min(face.width, r + pad);
  const bottom = Math.min(face.height, b + pad);
  const bw = right - left;
  const bh = bottom - top;
  return (
    <div className="face-crop" style={{ aspectRatio: `${bw} / ${bh}` }}>
      <img
        src={url}
        alt=""
        style={{
          width: `${(face.width / bw) * 100}%`,
          left: `-${(left / bw) * 100}%`,
          top: `-${(top / bh) * 100}%`,
        }}
      />
    </div>
  );
}

/** 別の人を選ぶ欄 */
function PersonPicker({
  people,
  onPick,
  disabled,
}: {
  people: PersonSummary[];
  onPick: (id: string) => void;
  disabled: boolean;
}) {
  return (
    <select
      aria-label="別の人を選ぶ"
      value=""
      disabled={disabled}
      onChange={(e) => e.target.value && onPick(e.target.value)}
    >
      <option value="">別の人…</option>
      {people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}

function ReviewTab({ people, onDecided }: { people: PersonSummary[]; onDecided: () => void }) {
  const { source } = useApp();
  const [version, setVersion] = useState(0);
  const [list] = useLoad(() => source.listFaceReview!(), [source], [version]);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [zoom, setZoom] = useState<FaceReviewItem | null>(null);
  const names = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);

  const decide = async (decision: FaceDecision) => {
    setBusy(true);
    setFailure(null);
    try {
      await source.decideFaces!([decision]);
      setDone((prev) => new Set(prev).add(decision.id));
      onDecided();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (list.status === "loading") return <p className="quiet">読み込んでいます</p>;
  if (list.status === "error") {
    return (
      <p className="error" role="alert">
        読めませんでした: {list.error.message}
      </p>
    );
  }
  const open = list.data.items.filter((f) => !done.has(f.id));
  return (
    <>
      {zoom && <FaceZoom face={zoom} onClose={() => setZoom(null)} />}
      <p className="quiet">
        残り {Math.max(list.data.totalPending - done.size, 0)}{" "}
        顔。枠で囲んだ顔が誰かを選んでください。確かめると精度に効く顔から並べ、無作為に選んだ顔も少し混ぜています。違う人のときは、分かれば「別の人」で選ぶと、その人のお手本になります。
      </p>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {open.length === 0 && (
        <p className="empty">
          確かめる顔はありません。
          {list.data.totalPending > done.size && (
            <button type="button" className="link-button" onClick={() => setVersion((v) => v + 1)}>
              続きを読む
            </button>
          )}
        </p>
      )}
      <ol className="face-list">
        {open.map((face) => {
          const top = face.candidates[0];
          return (
            <li
              key={face.id}
              className="panel panel-pad face-card"
              aria-label={`顔 ${top?.label ?? ""}`}
            >
              <FaceOnImage face={face} onOpen={() => setZoom(face)} />
              <div className="face-info">
                <div className="face-closeup" aria-hidden="true">
                  <FaceCrop face={face} />
                </div>
                <ol className="face-candidates" aria-label="候補">
                  {face.candidates.slice(0, 3).map((c, i) => (
                    <li key={`${c.label}-${i}`}>
                      {c.label} <span className="quiet">{percent(c.score)}</span>
                      {!c.entityId && <span className="quiet">（人物がありません）</span>}
                    </li>
                  ))}
                </ol>
                {face.reasons.length > 0 && (
                  <ul className="face-reasons" aria-label="先に出している理由">
                    {face.reasons.map((r) => (
                      <li key={r} className="tag">
                        {REASON_LABELS[r]}
                      </li>
                    ))}
                  </ul>
                )}
                {face.tagged.length > 0 && (
                  <p className="quiet">
                    この画像に付いている人:{" "}
                    {face.tagged.map((id) => names.get(id) ?? "…").join("・")}
                  </p>
                )}
                {face.assets[0]?.postTitle && <p className="quiet">{face.assets[0].postTitle}</p>}
                <div className="face-actions">
                  <button
                    type="button"
                    className="button small"
                    disabled={busy || !top?.entityId}
                    onClick={() => void decide({ id: face.id, decision: "accept" })}
                  >
                    この人（{top?.label ?? "?"}）
                  </button>
                  <button
                    type="button"
                    className="button small"
                    disabled={busy}
                    onClick={() => void decide({ id: face.id, decision: "reject" })}
                  >
                    違う
                  </button>
                  <PersonPicker
                    people={people}
                    disabled={busy}
                    onPick={(entityId) =>
                      void decide({ id: face.id, decision: "accept", entityId })
                    }
                  />
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function PersonTab({
  people,
  stats,
  onDecided,
}: {
  people: PersonSummary[];
  stats: FaceStats | null;
  onDecided: () => void;
}) {
  const { source } = useApp();
  const [params, setParams] = useSearchParams();
  const person = params.get("person") ?? "";
  const [version, setVersion] = useState(0);
  const [list] = useLoad(
    () =>
      person
        ? source.listFaceReview!(person)
        : Promise.resolve({ totalPending: 0, items: [] as FaceReviewItem[] }),
    [source, person],
    [version],
  );
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [zoom, setZoom] = useState<FaceReviewItem | null>(null);

  // 確かめていない顔のある人を、多い順に先に並べる
  const pendingOf = new Map(stats?.people.map((p) => [p.entityId, p.pending]) ?? []);
  const choices = [...people].sort(
    (a, b) => (pendingOf.get(b.id) ?? 0) - (pendingOf.get(a.id) ?? 0),
  );
  const items = list.status === "ready" ? list.data.items : [];
  const name = people.find((p) => p.id === person)?.name ?? "";

  const submit = async () => {
    setBusy(true);
    setFailure(null);
    setMessage(null);
    try {
      const result = await source.decideFaces!(
        items.map((f) => ({ id: f.id, decision: excluded.has(f.id) ? "reject" : "accept" })),
      );
      setMessage(`${result.decided} 顔を決めました`);
      setExcluded(new Set());
      setVersion((v) => v + 1);
      onDecided();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {zoom && <FaceZoom face={zoom} onClose={() => setZoom(null)} />}
      <p className="quiet">
        選んだ人が候補の 1
        位になっている顔を並べます。違う顔だけ印を外し、まとめて決めてください。外した顔は「違う」になります。
      </p>
      <label className="face-person-select">
        人
        <select
          value={person}
          onChange={(e) => {
            setExcluded(new Set());
            setMessage(null);
            setParams({ tab: "person", ...(e.target.value ? { person: e.target.value } : {}) });
          }}
        >
          <option value="">選んでください</option>
          {choices.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {pendingOf.get(p.id) ? `（${pendingOf.get(p.id)}）` : ""}
            </option>
          ))}
        </select>
      </label>
      {message && <p role="status">{message}</p>}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {person && list.status === "loading" && <p className="quiet">読み込んでいます</p>}
      {person && list.status === "error" && (
        <p className="error" role="alert">
          読めませんでした: {list.error.message}
        </p>
      )}
      {person && list.status === "ready" && items.length === 0 && (
        <p className="empty">{name} が候補の顔は、もうありません。</p>
      )}
      {items.length > 0 && (
        <>
          <ul className="face-grid" aria-label={`${name} が候補の顔`}>
            {items.map((face) => {
              const on = !excluded.has(face.id);
              return (
                <li key={face.id} className={on ? "face-tile" : "face-tile off"}>
                  <label>
                    <FaceCrop face={face} />
                    <span className="face-tile-foot">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() =>
                          setExcluded((prev) => {
                            const next = new Set(prev);
                            if (next.has(face.id)) next.delete(face.id);
                            else next.add(face.id);
                            return next;
                          })
                        }
                      />
                      {percent(face.candidates[0]?.score ?? 0)}
                    </span>
                  </label>
                  <button
                    type="button"
                    className="link-button face-tile-zoom"
                    onClick={() => setZoom(face)}
                  >
                    拡大
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" className="button" disabled={busy} onClick={() => void submit()}>
            {items.length - excluded.size} 顔を {name} にし、{excluded.size} 顔を「違う」にする
          </button>
        </>
      )}
    </>
  );
}

function DecidedTab({ people, onChanged }: { people: PersonSummary[]; onChanged: () => void }) {
  const [params, setParams] = useSearchParams();
  const person = params.get("person") ?? "";
  const rawState = params.get("state") ?? "";
  const state = rawState === "accepted" || rawState === "rejected" ? rawState : "";

  const setFilter = (key: "person" | "state", value: string) => {
    const next = new URLSearchParams(params);
    next.set("tab", "decided");
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  };

  return (
    <>
      <p className="quiet">
        決めた顔を、新しい順に並べます。間違えたときは「取り消す」で、確かめていない顔に戻せます（その判定で付けた「写っている人」も外れます）。
      </p>
      <div className="face-filters">
        <label>
          人
          <select value={person} onChange={(e) => setFilter("person", e.target.value)}>
            <option value="">すべて</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          結果
          <select value={state} onChange={(e) => setFilter("state", e.target.value)}>
            <option value="">すべて</option>
            <option value="accepted">人を決めた</option>
            <option value="rejected">違う</option>
          </select>
        </label>
      </div>
      {/* 絞り込みを変えたら、読み込んだ続き・取り消した顔の覚えを捨てて作り直す */}
      <DecidedList key={`${person}/${state}`} person={person} state={state} onChanged={onChanged} />
    </>
  );
}

function DecidedList({
  person,
  state,
  onChanged,
}: {
  person: string;
  state: "accepted" | "rejected" | "";
  onChanged: () => void;
}) {
  const { source } = useApp();
  const filter = useMemo(() => {
    const f: { entityId?: string; state?: "accepted" | "rejected" } = {};
    if (person) f.entityId = person;
    if (state) f.state = state;
    return f;
  }, [person, state]);
  const [first] = useLoad(() => source.listFaceDecided!(filter), [source, filter]);
  const [extra, setExtra] = useState<FaceDecidedItem[]>([]);
  const [more, setMore] = useState<boolean | null>(null);
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [zoom, setZoom] = useState<FaceReviewItem | null>(null);

  if (first.status === "loading") return <p className="quiet">読み込んでいます</p>;
  if (first.status === "error") {
    return (
      <p className="error" role="alert">
        読めませんでした: {first.error.message}
      </p>
    );
  }
  const all = [...first.data, ...extra.filter((e) => !first.data.some((f) => f.id === e.id))];
  const items = all.filter((f) => !removed.has(f.id));
  const hasMore = more ?? first.data.length >= PAGE;

  const loadMore = async () => {
    const last = all.at(-1)?.reviewedAt;
    if (!last) return;
    setBusy(true);
    try {
      const next = await source.listFaceDecided!({ ...filter, before: last });
      setExtra((prev) => [...prev, ...next]);
      setMore(next.length >= PAGE);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const undo = async (id: string) => {
    setBusy(true);
    setFailure(null);
    try {
      await source.undoFace!(id);
      setRemoved((prev) => new Set(prev).add(id));
      onChanged();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {zoom && <FaceZoom face={zoom} onClose={() => setZoom(null)} />}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {items.length === 0 && <p className="empty">判定済みの顔はありません。</p>}
      <ol className="face-list" aria-label="判定済みの顔">
        {items.map((face) => {
          const top = face.candidates[0];
          const result =
            face.state === "accepted"
              ? face.chosen && face.chosen.entityId !== top?.entityId
                ? `${face.chosen.name}（候補は ${top?.label ?? "?"}）`
                : (face.chosen?.name ?? "?")
              : `違う（候補は ${top?.label ?? "?"}）`;
          return (
            <li key={face.id} className="panel panel-pad face-card" aria-label={`判定 ${result}`}>
              <FaceOnImage face={face} onOpen={() => setZoom(face)} />
              <div className="face-info">
                <div className="face-closeup" aria-hidden="true">
                  <FaceCrop face={face} />
                </div>
                <p className={face.state === "accepted" ? "face-result" : "face-result rejected"}>
                  {face.state === "accepted" ? "この人: " : ""}
                  {result}
                </p>
                <ol className="face-candidates" aria-label="候補">
                  {face.candidates.slice(0, 3).map((c, i) => (
                    <li key={`${c.label}-${i}`}>
                      {c.label} <span className="quiet">{percent(c.score)}</span>
                    </li>
                  ))}
                </ol>
                <p className="quiet">
                  {face.reviewedByName ?? "（名前なし）"}
                  {face.reviewedAt && ` ・ ${formatInstant(face.reviewedAt)}`}
                </p>
                {face.assets[0]?.postTitle && <p className="quiet">{face.assets[0].postTitle}</p>}
                <div className="face-actions">
                  <button
                    type="button"
                    className="button small"
                    disabled={busy}
                    onClick={() => void undo(face.id)}
                  >
                    取り消す
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {hasMore && (
        <button type="button" className="button" disabled={busy} onClick={() => void loadMore()}>
          もっと見る
        </button>
      )}
    </>
  );
}

function StatsTab({ stats }: { stats: FaceStats | null }) {
  return (
    <>
      <FaceLearning />
      <StatsTables stats={stats} />
    </>
  );
}

function StatsTables({ stats }: { stats: FaceStats | null }) {
  if (!stats) return <p className="quiet">読み込んでいます</p>;
  if (stats.people.length === 0) return <p className="empty">まだ候補がありません。</p>;
  return (
    <>
      <h2 className="section-title">これまでの判定</h2>
      <table className="works-table face-stats" aria-label="これまでの判定">
        <caption className="quiet">
          候補の 1
          位として出た顔の、これまでの合計。取り違えやすい顔から先に確かめるので、割合は実際より低めに出ます
        </caption>
        <thead>
          <tr>
            <th scope="col">人</th>
            <th scope="col">未確認</th>
            <th scope="col">合っていた</th>
            <th scope="col">違う</th>
            <th scope="col">別の人だった</th>
            <th scope="col">合っていた割合</th>
          </tr>
        </thead>
        <tbody>
          {stats.people.map((p) => {
            const decided = p.accepted + p.rejected + p.replaced;
            return (
              <tr key={p.entityId}>
                <th scope="row">{p.name}</th>
                <td>{p.pending}</td>
                <td>{p.accepted}</td>
                <td>{p.rejected}</td>
                <td>{p.replaced}</td>
                <td>{decided ? percent(p.accepted / decided) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <h2 className="section-title">取り違えた組</h2>
      {stats.confusions.length === 0 ? (
        <p className="empty">まだありません。</p>
      ) : (
        <table className="works-table face-stats" aria-label="取り違えた組">
          <thead>
            <tr>
              <th scope="col">候補にした人</th>
              <th scope="col">本当は</th>
              <th scope="col">回数</th>
            </tr>
          </thead>
          <tbody>
            {stats.confusions.map((c) => (
              <tr key={`${c.top.entityId}/${c.chosen.entityId}`}>
                <td>{c.top.name}</td>
                <td>{c.chosen.name}</td>
                <td>{c.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

export function FacesPage() {
  const { source, viewer } = useApp();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((t) => t.key === params.get("tab"))?.key ?? "review";
  const [statsVersion, setStatsVersion] = useState(0);
  const supported =
    "listFaceReview" in source &&
    "decideFaces" in source &&
    "faceStats" in source &&
    "listFaceDecided" in source &&
    "undoFace" in source;
  const [people] = useLoad(() => source.listPeople(), [source]);
  const [stats] = useLoad(
    () => (supported ? source.faceStats!() : Promise.resolve(null)),
    [source, supported],
    [statsVersion],
  );

  if (!viewer.canWork) {
    return (
      <section className="page narrow">
        <h1 className="page-title">顔認識</h1>
        <p>顔認識の画面は、作業者と運営者が使えます。</p>
      </section>
    );
  }
  if (!supported) {
    return (
      <section className="page narrow">
        <h1 className="page-title">顔認識</h1>
        <p>この版では使えません。</p>
      </section>
    );
  }
  const list = people.status === "ready" ? people.data : [];
  const statsData = stats.status === "ready" ? stats.data : null;
  const changed = () => setStatsVersion((v) => v + 1);

  return (
    <section className="page">
      <div className="page-head">
        <BackLink to="/dashboard">ダッシュボード</BackLink>
        <h1 className="page-title">顔認識</h1>
        <p className="page-sub">承認済みの画像に写っている人の候補（AI）を確かめる</p>
      </div>
      <p className="quiet faces-intro">
        候補は顔認識（AI）が出したものです。「この人」を選ぶと、その画像に写っている人として残ります。承認待ちの下書きの候補は、承認の画面で確かめてください。
      </p>
      <div className="tabs" role="tablist" aria-label="画面">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className="tab"
            onClick={() => setParams({ tab: t.key })}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="face-body">
        {tab === "review" && <ReviewTab people={list} onDecided={changed} />}
        {tab === "person" && <PersonTab people={list} stats={statsData} onDecided={changed} />}
        {tab === "decided" && <DecidedTab people={list} onChanged={changed} />}
        {tab === "stats" && <StatsTab stats={statsData} />}
      </div>
    </section>
  );
}
