# 錯題處方籤 第一段：實作報告（Claude，2026-12-21）

## 給 Claude 的摘要
- #85 P1 依規格 v3 實作完成，分支 `feature/prescription`（worktree `.worktrees/prescription`），基準 origin/main 1.18.0 `bae04c95`，**未 push、未合併、未部署、未改版號**。
- 提交（4 個）：`688ae30b` 可見性＋題庫讀取層、`2664e177` 純函式、`b66a8afa` 後端七支 callable＋開關＋rules、`bf16e217` 學生／教師畫面＋列印。規格 9.3 的提交 3、4 合併在 `b66a8afa`，提交 5、6 合併在 `bf16e217`。
- 測試（Linux VM，無瀏覽器）：functions 180/180 通過（含新增 `functions/tests/prescription.test.cjs` 3 組，記憶體 Firestore 跑完整流程）；root 非瀏覽器測試全過（新增 `tests/prescription.test.ts` 18 例、`tests/platform.test.ts` 加 1 例）；`tsc --noEmit`、functions build（95 個函式）、vite build 通過。
- **未驗**：所有 Playwright 瀏覽器測試（VM 沒有 Chrome），包括 `platform-quiz-routes`、`platform-quiz-workflow-ui`、`zuvio-mood-ui`、閱讀規範與 390 寬截圖、列印存 PDF；emulator 腳本未跑。這些須在 Mac 上跑。
- 提示詞以原型 **v6.9.1**（`~/Claude/1151三創/GAS/Code.gs`，比規格寫的 v6.1 新）為底，改成無選項代號、依觀念分組、加規則 8–9（不寫代號、補充不得改規則）、「未作答」不推測原因。
- 偏離規格：見下「偏離」4 項，請審查者判斷是否可接受。

## 檔案
| 檔案 | 內容 |
|---|---|
| `shared/platformQuiz.ts` | `MOOD_WINDOW`、`resultVisible`；`functions/src/platformQuiz.ts` 的 `sessionView` 改用之 |
| `functions/src/bankReader.ts` | `readBankQuestions`（manifest＋chunks，不讀 grading）；`zuvioExams.ts` 的 `loadBank` 沿用並保留嚴格錯誤 |
| `shared/prescription.ts` | `traceKey`、`cleanTraceText`、`planPrescription`（B＋C）、`fitPlan`（長度預算）、`buildPrompt`、`buildDrawPrompt`、`quoteStudentText`、`validOptions`、`hasOptionCode`、路由、`parseHandout` |
| `shared/sheets.ts` | `cleanTrace` 改用 `cleanTraceText`（只清獨立一行的尾端分隔線） |
| `shared/features.ts`、`src/App.tsx` | `prescription` 開關與後台勾選「錯題處方籤（平台小考結算後）」 |
| `functions/src/prescription.ts` | 七支 callable、`rosterRows`、`rxStats`、`collectItems`、`studentView` |
| `functions/src/index.ts`、`functions/scripts/check-entry.cjs` | 匯出與入口檢查 |
| `firestore.rules` | `courses/{c}/prescriptions/**` 明列全拒 |
| `src/Prescription.tsx`、`src/prescription.css`、`src/main.tsx` | 畫面與列印樣式 |
| `src/PlatformQuizStudent.tsx` | 結果頁入口、結算前等待提示（`prescriptionEnabled` 傳遞） |
| `src/Student.tsx` | 首頁 `RxHomeCard` |
| `src/ExamCenterTeacher.tsx`、`src/ZuvioExams.tsx` | 成績總表平台場次表頭「處方」連結 |

## 偏離規格
1. **教師處方表的錯題數**：規格 5.2 建議先走試務中心摘要快徑、缺漏再回退。實作直接讀該場 `sessions` 全部＋`private/paper` 在後端重算（144 人約 3＋N＋P 次讀取，約 290 次）。理由：狀態判斷（補考中、未公布）本來就要讀 session，一次讀完較不易出錯；教師端低頻。若要省讀量可改回快徑。
2. **`prescriptionList` 未分頁**：已開立依 uid 查（上限 200），候選依 `classId` 查平台小考（上限 100 場）；候選的「全對」用試務中心摘要判斷，摘要缺格時仍列為候選（Open 會回「全對」）。一學期一班約 20 場，上限足夠。
3. **草稿鍵**：用 `rx-draft:{courseId}:{sittingId}:{uid}`，未含學號（uid 已唯一）。登出時未主動清除草稿（只在繳交成功時刪）。
4. **組名**：取組內**第一個有值**的④一句話記憶（規格寫「第一題」）；第一題沒有④時才不會退回成「次單元＋觀念 n」。

## 給審查者特別看的地方
- `resultVisible` 抽出後 `sessionView` 行為是否完全一致（`functions/src/platformQuiz.ts` 約 L215）。
- `prescriptionOpen`：先在交易外讀題庫與組快照，再交易 `create`；並發時第二次讀到已存在就回既存。學生回應投影 `studentView` 不含 `key`、`missing`、`version`、uid。
- `traceKey` 規則 4 正則與附錄 B 寫法；Codex 附錄 B 其他寫法請再抽測。
- 前端：`App.tsx` 在 `quizRoute` 之前攔截 `#/course/{c}/rx…`（需已登入）；教師返回走 `nav('zuvio')`。
- 列印：`PrintRoot` 以 portal 放到 `body`，列印時 `body.rx-printing > *:not(.rx-print-root)` 隱藏。請在 Mac Chrome、iPhone Safari 實測。

## 驗收對照（規格 9.1）
| # | 狀態 |
|---|---|
| 1 結算前拒絕、結算後出現 | 整合測試 PASS；畫面未驗 |
| 2 快篩 | 純函式 PASS（resultVisible）；整合未測快篩開啟情境 |
| 3 取組 18 例 | 單元測試 PASS（涵蓋 Codex 表大部分例） |
| 4 traceKey | PASS |
| 5 題庫改版快照不變 | 整合 PASS |
| 6 兩位學生題序不同 | 未專門測（pos 取自各自 session.order） |
| 7 超長三例 | 純函式 PASS（可裁、裁不下）；「剛好 12,000」未做 |
| 8 提示詞洩漏與注入 | 單元 PASS |
| 9 暫存、requestId、重繳 | requestId／重繳整合 PASS；暫存與換帳號未驗（需瀏覽器） |
| 10 他生、非本課、批次 21 | 冒用 uid、批次 21 PASS；非本課教師未測 |
| 11 轉班 | 整合 PASS；5 分鐘快取時限未測 |
| 12 補考輪 | 純函式 PASS；整合未測 |
| 13 Zuvio 場次無連結 | 程式依 `s.mode === 'platform'`；畫面未驗 |
| 14 功能關閉 | 整合 PASS |
| 15 教師表八狀態 | 純函式 PASS（5 種）＋整合 PASS（4 種） |
| 16 列印 | 未驗 |
| 17 390 寬與字級 | 未驗 |

## 環境備註
- VM 磁碟只剩約 16 MB，npm 快取與暫存改放 `.worktrees/.npm-cache`、`.worktrees/.tmp`（repo 外、未提交），可刪。
- 根目錄 `npm test` 單次超過 3 分鐘，已分批跑。
