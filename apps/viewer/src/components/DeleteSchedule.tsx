// 日程を消す（まとまりの画面の日程の欄・編集の画面の日程の一覧）
//
// 押すとその場で確かめてから消す。消せるのは運営者と日程を作った人で、中身（セットリスト・紐付いた素材）が
// あるものは消せない（API が断り、理由を出す）。消す前の状態は変更履歴に残る（設計書 決定記録 0030・0032）。

import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useApp } from "../context.tsx";

export function DeleteSchedule({
  schedule,
  disabledReason = null,
  onDeleted,
}: {
  schedule: { id: string; title: string; part?: string | null; startsOn: string | null };
  /** 消せない理由が先に分かっていれば（セットリストがあるなど）、押せなくしてその理由を出す */
  disabledReason?: string | null;
  onDeleted: (label: string) => void;
}) {
  const { source, viewer } = useApp();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!viewer.canWork) return null;
  const label = schedule.title || [schedule.startsOn, schedule.part].filter(Boolean).join(" ");

  if (disabledReason) {
    return <span className="quiet schedule-delete-note">{disabledReason}</span>;
  }
  if (!asking) {
    return (
      <button
        type="button"
        className="link-button danger schedule-delete"
        onClick={() => setAsking(true)}
        aria-label={`日程「${label}」を消す`}
      >
        <Trash2 size={14} aria-hidden="true" />
        この日程を消す
      </button>
    );
  }
  return (
    <span className="schedule-delete-confirm" role="group" aria-label="日程を消すかの確認">
      <span>「{label}」を消しますか？</span>
      <button type="button" className="button" disabled={busy} onClick={() => setAsking(false)}>
        やめる
      </button>
      <button
        type="button"
        className="button danger"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          source
            .deleteEvent(schedule.id)
            .then(() => onDeleted(label))
            .catch((e: unknown) => {
              setBusy(false);
              setError(e instanceof Error ? e.message : String(e));
            });
        }}
      >
        消す
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
