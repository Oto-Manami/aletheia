// zod の設定。ほかのモジュールより先に読み込む（main.tsx の最初の import）
//
// zod は型（z.object など）を作るときに、速く検査するための eval（new Function）が使えるかを確かめる。
// 閲覧サイトは Content-Security-Policy で eval を禁じているので、確かめるだけで違反が記録される（Issue #75）。
// 型は各モジュールを読み込んだ時点で作られるため、設定は main.tsx の本文ではなく、最初に読み込むここで行う
import { config } from "zod";

config({ jitless: true });
