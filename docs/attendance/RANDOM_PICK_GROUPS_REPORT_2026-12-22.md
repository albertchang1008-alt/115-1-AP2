# 點名：隨機抽點與分組（第一階段）實作報告

## 給 Claude 的摘要
- 分支 `feature/attendance-random-pick`，基準 `bae04c95`（正式版 1.18.0）。未升版號、未 push、未部署。
- 新檔：`shared/attendanceGroups.ts`、`src/AttendancePick.tsx`、`src/AttendanceGroups.tsx`、`tests/attendance-groups.test.ts`。
- 修改：`functions/src/attendance.ts`（3 個 callable）、`functions/src/index.ts`、`firestore.rules`、`src/AttendanceAdmin.tsx`、`src/attendance.css`、點名測試與畫面檢查。
- Mac 自檢：前端 422/422、後端 179/179、TypeScript 與建置 PASS、點名畫面檢查 PASS（含 1280 與 390 寬全流程）。
- 閱讀規範動態 17/17 PASS；靜態 4 項修正後單獨重跑 0 項（尚未在同一次 `npm run check` 內全過）。學生畫面沒有改動。
- 未做：非 root Ubuntu 重播、Firestore Emulator、真實資料、教師實機操作。
- 抽查 1｜`attendanceGroupsSave` 的版本檢查（兩個分頁同時改，舊的那個被拒絕）。
- 抽查 2｜「今天已到」取今天最近一筆已結束的點名；沒有時改用全班。
- 抽查 3｜學生身分呼叫三個新 callable 都被拒絕。
- 抽查 4｜已離開班級的學生在開啟分組時移除，下次儲存才寫回。
- 抽查 5｜作業上傳（#94）同樣會改 `functions/src/index.ts` 與 `firestore.rules`，合併時留意衝突。

## 依據
教師 2026-12-22 要求在點名加入隨機抽點與隨機分組，並核可分組方案第一階段；預設分今天已到的學生。

## 行為
- 抽點入口在點名明細與分組頁。只抽已到的學生；可抽學生（一次 1–10 人）、抽一組、每組抽一人。
- 預設「抽過的不再抽」，可取消。抽點結果只在目前瀏覽器分頁，不寫入資料庫，重新整理後清空。
- 分組入口在班級的點名頁。隨機分組先預覽，按「儲存」才寫入；有未儲存修改時，離開前會詢問。
- 每組人數是上限，各組最多差 1 人（35 人、每組 4 人＝8 組 4 人＋1 組 3 人）。
- 可換組、移到未分組、改組名、刪除一組、全部解散、把已到但未分組的學生補進人數最少的組。換組用勾選加按鈕。
- 一個班最多存 30 份分組。投影只顯示組名與姓名；Excel 含組別、學號、姓名與未分組名單。
- 舊的合班點名紀錄只提供抽學生。

## 資料與部署
- 新路徑 `courses/{courseId}/attendanceGroups/{id}`，rules 全拒，只經由教師 callable 讀寫。不需要新索引。
- 部署時需包含 Functions 與 firestore.rules，並先由教師決定版號。

## 第二階段（未做）
學生手機看組別、避免和上次同組、小組共同交作業。

## 驗證
- 前端 422/422、後端 179/179（0 失敗）；`npm run build` 通過。
- `scripts/attendance-ui-check.mjs`：學生 36、教師 10 個畫面及全部操作流程通過；13 組、52 人的投影在 1280×844 一頁放完。
- 閱讀規範動態量測：17 份教材 17 PASS、4,864 個畫面、0 問題、0 錯誤。
- 閱讀規範靜態檢查：第一次有 4 項未過，都是本次新增的字級寫法；改成標準寫法後單獨重跑為 0 項。動態量測未再重跑，因為之後只改了 `src/attendance.css` 與畫面檢查腳本，教材畫面不使用這兩個檔。
- `grep` 自查：新增與修改的檔案沒有寫死 /private/tmp 或 /Users 路徑；測試全用合成資料。
