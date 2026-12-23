# 學生作業上傳 P1 收件版（#94）實作報告 — Claude，2026-12-16

## 給 Codex 的摘要
- 分支 feature/assignment-upload（worktree .worktrees/assignment-upload，自 origin/main edd24def），未 push、未部署、版號未動、features.assignments 預設關。
- 新檔：shared/assignment.ts、functions/src/assignments.ts、src/AssignmentPage.tsx、AssignmentResults.tsx、AssignmentEditor.tsx、assignmentUpload.ts、scripts/assignment-verify.mjs、assignment-storage-emulator.mjs、tests/assignment*.ts、tests/fixtures/assignment.tsx、functions/tests/assignment.test.cjs＋helpers/assignment-memory.cjs。
- 改檔：storage.rules、shared/model.ts／features.ts／courseValidation.ts／courseDraft.ts、functions/src/index.ts、check-entry.cjs、src/App.tsx／Student.tsx／service.ts／activityEditing.ts／style.css、package.json（assignment:emulator）。
- 自檢：`npm run check` PASS（前端 405、functions 179、閱讀檢查 17/17）；functions 測試 7 項 PASS；shared 單元 6 項 PASS；storage.rules emulator 實跑 23 項 PASS（Java 26、firebase-tools 15.36）；390 畫面自動檢查 5 項 PASS。
- 偏離交辦：①檔案在按「送出」時才上傳（選檔只在本機預覽，刪換不碰 Storage）；②完成度不論必做選做都寫（同反思）；③retainUntil＝作業截止＋6 個月（尚無學期結束日欄位）；④只支援 rosterVersion 2 課程；⑤「說明」沿用活動的「學習說明」欄。
- 請 Codex 重點檢查：
  1. storage.rules：create 限 resource==null、本人 uid、Google 已驗證、名冊 enabled＋classId∈published.classIds、features.assignments、類型與大小；已送出檔不可刪；update 一律拒。
  2. 遲交判定 shared/assignment.ts assignmentWindow：台北時間字串、截止那一分鐘起算遲交、無最後收件＝截止即關。
  3. 重交刪檔：submitAssignment 交易成功後刪除 uid 資料夾內不在新清單的檔案（含未送出暫存）；交易失敗不刪。
  4. 名冊比對：交易內重讀 enrollments 與課程（停用、轉班、關功能同時發生時拒收）；總表依名冊每人一列，以 uid 或學號對應。
  5. 個資：繳交紀錄不存信箱；簽章網址 15 分鐘；正式環境 getSignedUrl 需 Functions 服務帳號有 signBlob（Service Account Token Creator）權限，部署前請確認。

## 一、功能
- 活動類型 `assignment`：教師在單元活動編輯器選「作業上傳」，設定開放（選填）、截止（必填）、最後收件（選填）、最多檔數 1–5（預設 5）。課程設定新增「作業上傳」開關，預設關。
- 學生端：拍照或選 JPG／PNG／PDF；照片前端轉 JPEG、長邊 ≤2000px、q 0.8；送出前可刪換；狀態顯示未交／已交（時間、檔數、送出次數）／遲交；截止後到最後收件前送出有遲交提示；已交可「查看」（後端簽章網址）與「重新繳交（取代全部檔案）」。
- Storage 路徑 `courses/{courseId}/assignments/{chapter:<單元>_<活動ID>}/{uid}/{fileId}`；fileId 為隨機 24 字元。不使用 getDownloadURL。
- callable：`submitAssignment`、`getMyAssignment`、`getAssignmentSubmissions`（教師）、`assignmentFileUrl`（教師任一已繳檔；學生只限自己的已繳檔）。
- 繳交紀錄 `courses/{c}/assignmentSubmissions/{key}/responses/{uid}`：uid、classCode、studentId、name、files、fileIds、submittedAt、firstSubmittedAt、submitHistory（最多 50 筆）、late、retainUntil。Firestore 規則該路徑沿用全域 false。
- 教師「報表」頁（開關開啟時）：作業收件總表，依單元／作業／班級讀取，已交／遲交／未交篩選鈕，名冊每人一列，檔案鈕開 15 分鐘網址，匯出 xlsx（學號、姓名、班級、狀態、繳交時間、遲交、檔數）。
- saveActivity 拒絕把作業直接標完成。

## 二、伺服器判定（submitAssignment）
1. 身分：access() 名冊比對＋教師預覽拒絕＋features.assignments。
2. 以 Storage 中繼資料核對每個檔案存在、類型（jpeg／png／pdf）、單檔（照片 5MB、PDF 10MB）、合計 20MB、數量 ≤ 設定上限。
3. 交易內重讀課程與名冊、以伺服器時間判 開放前／準時／遲交／關閉，開放前與關閉拒收；同交易寫繳交紀錄與完成度。
4. 交易後刪除舊版與暫存檔。

## 三、測試
- functions/tests/assignment.test.cjs（7）：準時（交易兩筆、retainUntil、不存信箱）、遲交／最後收件後關閉／截止即關／開放前、重交只留最新與送出歷史、數量／總量／類型／單檔／未上傳／路徑字元、非名冊／停用／他人檔案／教師預覽／功能關閉、教師總表與簽章網址期限與他課教師、saveActivity 防呆。記憶體 Firestore 替身遇 undefined 寫入即失敗。
- tests/assignment.test.ts（6）：設定驗證、時間判定、檔案驗證、繳交紀錄、總表與 xlsx 欄位、壓縮尺寸＋開關預設關＋草稿驗證。
- tests/assignment-react.test.ts：React 元件＋實際 callable（記憶體 Storage），390 寬：未交選檔刪換、已交、遲交、特大字級、教師總表；量字級（內文 ≥18px、eyebrow ≥14px）、點擊高 ≥44px、水平溢出。
- `npm run assignment:emulator`（不在 npm run check 內，需 Java）：storage.rules 23 項，結果：
  ALLOW 本人合法上傳照片／PDF 9MB／讀自己檔案／刪未送出暫存／本課教師讀取；DENY 他人資料夾寫與讀、照片 >5MB、PDF >10MB、Word、不在名冊、停用名冊、班級未發布、未驗證信箱、刪除已送出檔、覆寫既有檔、檔名不合格、本課教師寫入、他課教師讀與寫、未登入讀、其他路徑、功能未開。
- 寫死路徑自查：`grep -nE "/Users|/private/tmp"` 新增腳本與測試，無命中；截圖目錄以環境變數 ASSIGNMENT_SHOTS_DIR 指定。

## 四、自檢結果
- `npm run check`（Mac、Node 22.23.2）：EXIT 0。npm test 405 PASS／0 FAIL（含 assignment 與 assignment-react）、build PASS、functions 179 PASS、readability:check 17 份 PASS（4864 畫面、0 issue）。
- 因 src/style.css 有改，閱讀檢查全部重量（約 25 分鐘）；未跑 `npm run readability:record`、未更新 scripts/readability-cache.json，Codex 驗收時可一併 record 後提交。
- 非 root Ubuntu 未跑，由 Codex 完整驗收時做。

## 五、截圖（存證，不進 git；保存至 2026-12-23）
課程平台-驗收證據/2026-12-16/assignment-upload/：01-student-missing-390、02-student-submitted-390、03-student-late-390、04-teacher-table-390、05-student-submitted-390-xl。全為 emulator 假資料（測試甲／乙、示意圖形），無真實學生個資。

## 六、已知限制（P2／P3 或實機）
- 未送出就離開的暫存檔，要到下次成功送出才清；學生可在未送出時反覆上傳（每檔仍受大小限制）。P3 排程可一併清。
- 兩個裝置同時送出可能互刪對方剛上傳的暫存；以最後成功的一次為準。
- 實機：iPhone／Android 拍照、HEIC 轉檔、弱網上傳需教師或 Antigravity 手機實點。
- 給分、評語、發還、ZIP 下載為 P2；保存期到期刪檔為 P3。
