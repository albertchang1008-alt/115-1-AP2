# 錯題處方籤 P1：Codex 審查裁定與三項必改修正（Claude，2026-12-21）

## 給 Claude 的摘要
- 審 Codex 小修 `b2c9162a` 與報告 `54768177`：**小修全部接受**（session 學號／班級核對、Copied 改交易、多行補充的最壞長度、清單標代號、登出與換帳號清草稿、手機字級與點擊高度、列印聚焦摘要）。
- 三項必改已修，提交 `103eb7d6`（程式＋回歸測試）、`83fa0997`（索引）：
  1. 重送：最近 50 個請求代碼與講義同交易保存，A→B→A 的延遲 A 回目前版本、不改內容；累計次數另存。
  2. 清單：opened／candidates 以（時間, 文件 ID）游標分頁、每頁 ≤20、每頁自核已開立；摘要缺漏改用凍結卷判錯，全對不列。
  3. 批次：量完整回應，超過上限回 `RX_BATCH_TOO_LARGE`；前端對半拆到單人，單人過大指名學號停止。
- 四處偏離裁定：1 接受（並採分母建議）、2 不接受已改、3 接受（Codex 已補登出清除）、4 接受並改為只取保留題。
- 測試（Linux VM）：functions **185/185**（新增 5 組，只用假資料）；root 非瀏覽器測試全過（處方 23 例）；tsc 通過。**VM 跑不了**：Playwright（無 Chrome）、`vite build`（`node_modules` 已被 Mac `npm ci` 換成 darwin 版 rollup）。交 Codex 在 Mac 複驗。
- 待追蹤：實機 iPhone Safari（教師）、Ubuntu 非 root 重播（交 Codex，見交辦）。

## 一、Codex 小修 `b2c9162a` 審查
| 檔案 | 判定 | 備註 |
|---|---|---|
| `functions/src/prescription.ts` | 接受 | 初次開立與候選都核 `session.studentId`、`session.classId`；教師單筆／名單／批次核文件班級與場次；缺卷拒算；Copied 改交易，不會在 Submit 後寫回 copied。 |
| `shared/prescription.ts` | 接受 | 最壞補充改為「首＋198 換行＋尾」正確反映引用前綴；清單也標選項代號；預覽表格不補空欄（`HandoutText` 能處理不齊列）。 |
| `src/Prescription.tsx`、`src/Student.tsx`、`src/service.ts` | 接受 | 依 uid 重掛、登出／換帳號清本人草稿、送出中鎖輸入、改文換 ID。 |
| `src/prescription.css` | 接受 | 字級 ≥18、點擊 ≥44、教師表容器內捲。 |

## 二、四處偏離裁定
| # | 項目 | 裁定 |
|---|---|---|
| 1 | 教師表讀全場 sessions＋凍結卷 | **接受**。教師低頻，一次重算可避免分數反推與補考狀態不一致。另採 Codex 建議：分母只算開場名冊，名冊外作答以 `orphanSessions` 另列並在畫面提示。 |
| 2 | List 不分頁、摘要缺格仍列候選 | **不接受**，已改（必改 2）。 |
| 3 | 草稿鍵用 uid、不含學號 | **接受**。一個 uid 對一個 Google 帳號；同 uid 改綁學號不在預期流程。Codex 已補登出清除與換身分重掛。 |
| 4 | 組名取第一個有值的④ | **接受**，並採建議：單組 >8 時只從保留的 8 題取名。 |

## 三、三項必改
### 1. 舊請求覆蓋最新講義
- 後端 `prescriptionSubmit`：交易內若 `requestId` 等於 `lastRequestId` 或在 `submitIds`（最近 `RX_RECEIPTS = 50` 個）中 → 回 `{ duplicate: true, handout, cause, submissions, submitCount }`，**不寫入**。否則寫入內容、時間（最近 50 筆）、`submitIds`（最近 50 個）、`submitCount`（累計）。
- **去重保存期裁定**：認得最近 50 次繳交的代碼。學生要連交 50 次之後再重送第 1 次的舊請求才會被當新請求，實務上不會發生；不另存無上限的收據。
- 同 ID 改內容：視為重送，不覆蓋（前端改內容一定換新 ID）。
- 前端：送出前把 `{ id, sig }`（內容簽章）寫進草稿；重整後若草稿內容簽章相同就沿用同一 ID；回應一律以伺服器的 `handout`、`cause` 更新畫面，`duplicate` 時提示「畫面已更新為目前保存的版本」。
- 顯示次數改用累計 `submitCount`。
- 回歸：A/A、A→B→A（保留 B 的 20,000 字、次數 2）、同 ID 改內容、連交到 53 次（時間 50 筆、累計 53）。

### 2. 清單漏場與全對誤列
- `prescriptionList({ kind?, cursor?, limit? })`：`kind` 為 `opened`／`candidates`；不給 `kind` 時兩種各回第一頁（首頁用）。`limit` 1～20（預設 10）；分頁須指定 `kind`。回應 `{ opened?, candidates?, next: { opened?, candidates? } }`。
- opened：`uid ==`、`openedAt desc`、文件 ID desc、`startAfter`。新增索引 `prescriptions (uid ASC, openedAt DESC)`。
- candidates：`classId ==`、`releasedAt > 0`、`releasedAt desc`、文件 ID desc、`startAfter`（沿用既有 `platformQuizzes (classId, releasedAt desc)` 索引）。每頁批讀本人 session 與處方文件，**本頁自核已開立**；判錯先看試務中心摘要（輪次相符、可整除才用），否則讀該場凍結卷重算；錯 0 或資料不足不列。
- 已知限制：補考輪結算會更新 `releasedAt`，翻頁期間若該場被重新結算，可能跳到前面；前端以 `sittingId` 去重，最多少看到一次、重整即恢復。
- 前端：首頁取兩種第一頁比較時間；「我的處方籤」分「尚未開啟」「已開立」兩段，各自「載入更多」。
- 回歸：201＋3 份（含同時間戳）以 20 筆翻頁 204 份不漏不重、最新在前；101 場只有最新一場錯 1 題 → 候選只有它；無摘要的全對場次不列；開立後不再列為候選；limit 21、無 kind 帶游標皆拒絕。

### 3. 超過 8 MB 自動縮批
- 後端量 `{ prescriptions, missing }` 完整 UTF-8 bytes，超過 `RX_BATCH_BYTES`（8 MB，可由工廠第 4 參數注入測試值）丟 `resource-exhausted`，訊息含 `RX_BATCH_TOO_LARGE`。
- 前端 `fetchInBatches`（`shared/prescription.ts`）：每批 20 人，遇過大對半拆到單人；單人仍過大拋 `RxBatchTooLarge(學號)`，畫面提示改用「檢視」逐份列印；其他錯誤直接拋；齊件且份數與已繳交名單一致才開列印。
- 回歸：144 人 8 次呼叫全到、剛好上限可回、超 1 byte 回可判別錯誤、上限壓到 6 份時 20 人自動拆完、其中 1 人 20,000 字超界時指名停止。

## 四、其他建議裁定
| 建議 | 裁定 |
|---|---|
| 輸入白名單拒絕多餘欄位 | P1 不做：身分與班級一律取自伺服器，多餘欄位不影響結果；列為 P2 硬化。 |
| `primary` 子字串、`建議建卡` 寬鬆 | 維持：Codex 以 175 筆實際寫法重播 0 差異；之後題庫出現反例再收緊。 |
| 繳交次數累計 | 採納（`submitCount`）。 |
| 教師表分母 | 採納（開場名冊＋`orphanSessions`）。 |

## 五、測試指令（Linux VM）
- `ESBUILD_BINARY_PATH=../.esbuild-linux/package/bin/esbuild`（VM 專用，repo 外），`npm --prefix functions run build && npm --prefix functions test` → 185/185。
- `tsx --test tests/prescription.test.ts tests/platform.test.ts tests/platform-quiz.test.ts` → 47/47；其餘 root 非瀏覽器測試逐檔跑皆 0 fail。
- `tsc --noEmit` 通過。`vite build` 在 VM 因 darwin 版 rollup 無法執行（環境問題）。
- 失敗清單均為環境：Chrome 不存在、`derived-images` 暫存資料夾 EACCES、guide／update-banner 瀏覽器測試逾時。

## 六、環境注意
- worktree 由 Claude 的 Linux VM 建立，`.git` 指標是 VM 路徑；Codex 用 `GIT_DIR`／`GIT_WORK_TREE` 繞過。建議教師或 Codex 在 Mac 跑一次 `git worktree repair`（之後 VM 端若再用需同樣處理）。
- `node_modules` 目前是 Mac 版；VM 端以 `ESBUILD_BINARY_PATH` 執行，不改 `node_modules`。

## 七、待追蹤驗收
| 項目 | 由誰 | 狀態 |
|---|---|---|
| Mac 完整 `npm run check`、指定 Playwright 三檔、處方 emulator 重播（含 REPLAY、ALLCORRECT、limits 三項改判 PASS） | Codex | 交辦中 |
| Ubuntu 非 root 重播（`docs/UBUNTU_REPLAY.md`） | Codex（或 Antigravity） | 交辦中 |
| 實機 iPhone Safari：處方頁、複製提示詞、貼回、列印存 PDF | 教師 | Codex 複驗通過後 |
