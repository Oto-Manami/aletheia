import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { config as zodConfig } from "zod";
import { captureInvite } from "./invite.ts";
import { DemoRoot, LiveRoot } from "./root.tsx";
import "./styles.css";
import { applyTheme, loadTheme } from "./theme.ts";

// zod が速く検査するための eval（new Function）を使わせない。閲覧サイトは Content-Security-Policy で eval を
// 禁じており、使えるかを確かめるだけで違反の記録が残るため（Issue #75）
zodConfig({ jitless: true });

applyTheme(loadTheme());

const container = document.getElementById("root");
if (!container) throw new Error("#root がありません");

// mode = demo（npm run dev:demo / build:demo）のときは、架空のデータで動かす
const demo = import.meta.env.MODE === "demo";

// 招待リンク（/invite#…）で開かれたら、値を預けて URL から消す
if (!demo) captureInvite();

createRoot(container).render(<StrictMode>{demo ? <DemoRoot /> : <LiveRoot />}</StrictMode>);
