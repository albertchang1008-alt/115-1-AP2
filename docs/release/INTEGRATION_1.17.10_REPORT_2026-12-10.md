# 1.17.10 整合報告（#79＋#80，2026-12-10）

## 給 Claude 的摘要

- **狀態**：已整合並通過本機 `npm run check`，待執行完整 Ubuntu 非 root 重播（含每步 `core` 偵測）與合併內容審查。
- **分支 / 工作樹**：`feature/1.17.10`（`.worktrees/release-1.17.10`），基準 `origin/main` `314f638d`。
- **來源合併**：依序合併 `#79`（`fdaaf484`，fast-forward）與 `#80`（`afbc93de`，merge `b97f4ce0`）。
- **衝突與處理**：僅 `src/App.tsx:195–204` 1 處衝突，合併保留 `#80` 的 `hashTab` 輔助函式與 `#79` 的 `App({ initialApi = cloud, signals = firestoreSignals })` 簽名，未另寫新邏輯。
- **共用檔確認**：① 學生端 `liveSignals`（`course`／`mood`／`assessments`）與 `quizSignals` 並存且無重複訂閱 ② `firestore.rules` 保留兩邊規則（`quizSignals`、`platformQuizzes`、`liveSignals`）③ `functions/src/index.ts` 與 `functions/scripts/check-entry.cjs` 含 `zuvioIssueBatchToken`（82 入口）④ `version:sync`／`version:check` 全部版本檔一致為 `1.17.10`。
- **本機驗證**：`npm run check` **PASS**（前端 `397/397`、後端 `172/172`、可讀性 `17/17` 份共 `4,864` 畫面、`issues=0`、`errors=0`，均 0 fail、0 skipped）。
- **抽查建議**：① `src/App.tsx:195–205` ② `firestore.rules:32–95` ③ `functions/src/index.ts:1585–1620` ④ `src/PlatformQuizStudent.tsx` 與 `src/App.tsx` 訂閱路徑 ⑤ `integration-1.17.10/npm-check.log`。

## 一、合併與版號明細

- `git merge fdaaf484`：fast-forward 納入 `#79` 學生端即時信號（`liveSignals`、`useVisibleInterval`、`firestore.rules` 學生信號規則與測試）。
- `git merge afbc93de`：納入 `#80` 平台小考流程改版（批次建場與 HMAC 憑證、追加班級、撤回公告、清理未使用、舊 Zuvio 重整修復）。
  - 唯一衝突 `src/App.tsx`：保留 `const hashTab = (hash = location.hash) => (hash.slice(1).split('?')[0] || 'overview');` 與 `export default function App({ initialApi = cloud, signals = firestoreSignals }: { initialApi?: API; signals?: LiveSignalTransport } = {})`。
- `VERSION` 更新為 `1.17.10` 並執行 `npm run version:sync` 與 `npm run version:check`，確認 `VERSION`、雙端 `package.json`/`package-lock.json`、`tools/platform-mcp/package*.json`、`shared/version.ts`、`apps-script/version.gs`、`public/version.json` 及三份文件版本行一致。

## 二、本機驗證與證據

- `npm run check`（證據 `/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-10/integration-1.17.10/npm-check.log`，保存至 **2026-12-17**）：
  - `check-entry.cjs`：82 個後端函式通過。
  - `version:check`：`1.17.10` 一致。
  - 前端測試：`397/397` PASS（0 fail、0 skipped）。
  - 後端測試：`172/172` PASS（0 fail、0 skipped）。
  - 可讀性檢查：`17/17` 份、`4,864` 畫面 PASS（0 fail、0 skipped、0 issues、0 staticIssues、0 errors）。
