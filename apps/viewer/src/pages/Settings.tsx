// 設定: 表示（ダークモード）と、管理者だけの利用者管理

import { NavLink, Outlet } from "react-router";
import { currentAgent, setAgent, subscribeAgent } from "../agent.ts";
import { useApp } from "../context.tsx";
import { PageLoading } from "./Layout.tsx";
import { Suspense, useState, useSyncExternalStore } from "react";
import { applyTheme, loadTheme, type Theme } from "../theme.ts";

export function SettingsPage() {
  const { viewer } = useApp();
  return (
    <section className="page narrow">
      <div className="page-head">
        <h1 className="page-title">設定</h1>
      </div>
      <nav className="tabs settings-tabs" aria-label="設定の項目">
        <NavLink to="/settings" end className="tab">
          表示
        </NavLink>
        {viewer.isAdmin && (
          <NavLink to="/settings/members" className="tab">
            利用者管理
          </NavLink>
        )}
      </nav>
      <Suspense fallback={<PageLoading />}>
        <Outlet />
      </Suspense>
    </section>
  );
}

export function DisplaySettings() {
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const dark = theme === "dark";
  const { viewer } = useApp();
  const agent = useSyncExternalStore(subscribeAgent, currentAgent);
  return (
    <div className="panel panel-pad">
      <div className="setting-row">
        <div className="setting-text">
          <span className="setting-name" id="dark-mode-label">
            ダークモード
          </span>
          <span className="field-hint">
            暗い背景で表示します。このブラウザにだけ覚えておきます。
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={dark}
          aria-labelledby="dark-mode-label"
          className="switch"
          onClick={() => {
            const next = dark ? "light" : "dark";
            applyTheme(next);
            setTheme(next);
          }}
        >
          <span className="switch-knob" aria-hidden="true" />
        </button>
      </div>
      {viewer.canWork && (
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-name" id="agent-label">
              AI の作業として記録する
            </span>
            <span className="field-hint">
              Claude などの AI
              に、このタブで作業させるときに入れます。承認・削除など、人だけの操作はできなくなります。タブを閉じると外れます。
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={agent !== null}
            aria-labelledby="agent-label"
            className="switch"
            onClick={() => setAgent(agent === null ? "claude" : null)}
          >
            <span className="switch-knob" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
