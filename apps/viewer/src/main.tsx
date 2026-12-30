// zod の設定は、型を作るほかのモジュールより先に効かせる
import "./zod-config.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { captureAgent } from "./agent.ts";
import { captureInvite } from "./invite.ts";
import { DemoRoot, LiveRoot } from "./root.tsx";
import "./styles.css";
import { applyTheme, loadTheme } from "./theme.ts";

applyTheme(loadTheme());

const container = document.getElementById("root");
if (!container) throw new Error("#root がありません");

// mode = demo（npm run dev:demo / build:demo）のときは、架空のデータで動かす
const demo = import.meta.env.MODE === "demo";

// 招待リンク（/invite#…）で開かれたら、値を預けて URL から消す
if (!demo) captureInvite();

// AI が ?agent=… を付けて開いたら、このタブの作業を AI の作業として残す（決定記録 0101）
captureAgent();

createRoot(container).render(<StrictMode>{demo ? <DemoRoot /> : <LiveRoot />}</StrictMode>);
