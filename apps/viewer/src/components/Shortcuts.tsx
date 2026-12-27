// キーで操作する画面の共通の部品（承認・振り分け。#223）
//
// - 文字を入力している欄（input・textarea・select・編集できる要素）では効かない
// - Ctrl・⌘・Alt を押しているときは効かない（ブラウザの操作を邪魔しない）
// - 「?」でキーの一覧を開く。Esc か「?」でもう一度閉じる
import { Keyboard, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** キー 1 つの説明（キーの一覧に出す） */
export interface ShortcutHelpItem {
  keys: string[];
  label: string;
}

/** 文字を入力している欄か（キーを横取りしない） */
export function isTyping(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null;
  if (!t || typeof t.tagName !== "string") return false;
  return (
    t.tagName === "INPUT" ||
    t.tagName === "TEXTAREA" ||
    t.tagName === "SELECT" ||
    t.isContentEditable
  );
}

/**
 * キーを受け取る。handler は押されたキー（e.key。Shift を押していれば大文字など）を受け取り、
 * 扱ったら true を返す（ブラウザの既定の動きを止める）。「?」はキーの一覧の開け閉めに使う
 */
export function useShortcuts(
  handler: (key: string, event: KeyboardEvent) => boolean,
  enabled = true,
): { helpOpen: boolean; setHelpOpen: (open: boolean) => void } {
  const [helpOpen, setHelpOpen] = useState(false);
  // 押すたびに新しい handler を使う（画面の状態が変わっても、登録し直さない）
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "?") {
        e.preventDefault();
        setHelpOpen((open) => !open);
        return;
      }
      if (e.key === "Escape") {
        setHelpOpen(false);
        return;
      }
      if (latest.current(e.key, e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
  return { helpOpen, setHelpOpen };
}

/** キーの一覧（「?」で開く） */
export function ShortcutHelp({
  items,
  open,
  onClose,
}: {
  items: ShortcutHelpItem[];
  open: boolean;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);
  if (!open) return null;
  return (
    <div className="shortcut-help" role="dialog" aria-modal="false" aria-label="キーの一覧">
      <div className="shortcut-help-head">
        <Keyboard size={16} aria-hidden="true" />
        <span>キーの一覧</span>
        <button
          ref={closeRef}
          type="button"
          className="icon-button"
          aria-label="キーの一覧を閉じる"
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <dl>
        {items.map((item) => (
          <div key={item.label} className="shortcut-help-row">
            <dt>
              {item.keys.map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}
            </dt>
            <dd>{item.label}</dd>
          </div>
        ))}
        <div className="shortcut-help-row">
          <dt>
            <kbd>?</kbd>
          </dt>
          <dd>この一覧を開く・閉じる</dd>
        </div>
      </dl>
      <p className="quiet">文字を入力している欄では、キーは効きません。</p>
    </div>
  );
}

/** 画面の隅に出す「? でキーの一覧」の案内 */
export function ShortcutHint({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="link-button shortcut-hint" onClick={onOpen}>
      <Keyboard size={14} aria-hidden="true" />
      キーで操作できます（<kbd>?</kbd> で一覧）
    </button>
  );
}
