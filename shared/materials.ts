import { SITE, siteId, miMaterialSlugs } from './site';
// 教材目錄的唯一資料來源（single source of truth）。
//
// public/materials/README.md 的「正式教材版本」表格、教師後台活動表單的「教材版本」
// 下拉選單，兩邊都從這裡讀，不要再各自維護一份容易兜不起來的數字。新增一份教材時：
// 1. 用 `npm run materials:audit` 核對節點數／題目數（有些教材的節點 id 是用變數或
//    陣列組出來的，腳本偵測不到，那種情況需要自己讀程式碼核對，見各筆條目的註解）。
// 2. 在下面加一筆，數字以核對過的為準，不要用猜的。
// 3. 跑 `npm run materials:sync` 讓 README 的表格自動跟上。
//
// scripts/materials.mjs 是用 Node 的 --experimental-strip-types 直接 import 這個檔案
// 拿到真正的 MATERIAL_CATALOG 物件（不是逐行規則讀取的簡易解析），所以排版不是重點，
// 但仍建議一筆一行，方便人眼比對與之後的 git diff。
export interface MaterialCatalogEntry {
  /** 對應 README「正式教材位置」欄；教師後台下拉選單也會顯示這個說明。 */
  label: string;
  tracking: 'interactive';
  nodeTotal: number;
  questionTotal: number;
  /**
   * 選填，補充「驗收設定」欄的完成規則說明。不是每份教材都是「questionTotal 題全對
   * 才完成」——有些教材是 foundation 題（先備知識，答對才能解鎖）＋case 題（限時
   * 連勝才算通關）兩層，這種情況完成條件跟 questionTotal（診斷分母）不是同一件事，
   * 不要自動假設兩者相等，留空就好，不要硬套「全對才完成」這句話。
   */
  note?: string;
}
export const ALL_MATERIAL_CATALOG: Record<string, MaterialCatalogEntry> = {
  'course-orientation-v1': { label: '課程介紹、規範、評量與參訪圖卡', tracking: 'interactive', nodeTotal: 8, questionTotal: 10, note: '10 題全對才送出完成' },
  // questionTotal=11 是「先備知識 6 題＋病例限時連勝 5 題」兩層的總和，用於診斷分母；
  // 實際「通關」判定是病例 5 題要在限時內全對（見 index.html 的 score === 5），
  // 不是 11 題全對，所以這裡不加 note，避免暗示兩者是同一件事。
  'hemostasis-mechanisms-v1': { label: '止血機制與凝血病理圖卡', tracking: 'interactive', nodeTotal: 6, questionTotal: 11 },
  // v2：2026-09-25 教師決定入門化，移除病理與藥理內容（v1 已發布，保留不動）。
  'hemostasis-mechanisms-v2': { label: '止血機制與凝血圖卡', tracking: 'interactive', nodeTotal: 6, questionTotal: 11 },
  // 跟 hemostasis-mechanisms-v1 同樣的先備知識＋限時連勝兩層結構，通關判定是
  // 病例 5 題限時全對，不是 11 題全對。
  'blood-gas-transport-v1': { label: '血液氣體運送圖卡', tracking: 'interactive', nodeTotal: 6, questionTotal: 11 },
  // v2：2026-09-25 教師決定入門化，節點 5、6 改為紅血球回收與造血原料（v1 已發布，保留不動）。
  'blood-gas-transport-v2': { label: '血液氣體運送圖卡', tracking: 'interactive', nodeTotal: 6, questionTotal: 11 },
  // 這份教材有兩層題目：foundationQuestions（6 題「先備知識」，要先全部答對才解鎖）
  // ＋ caseQuestions（5 題情境／陷阱題的限時連勝挑戰），兩層都會呼叫 CL.answer()，
  // 所以題目總數是 6+5=11，不是只算連勝挑戰的 5 題——這是這次用 audit 腳本重新核對
  // 才發現的，README 先前完全沒填實際數字（寫「既有正式版本」），不算修正錯誤數字。
  // 通關判定是 5 題限時連勝全對（見 index.html 的 finish(passed) 呼叫點），不是 11
  // 題全對，所以不加 note。
  'blood-composition-v1': { label: '血液的組成圖卡', tracking: 'interactive', nodeTotal: 6, questionTotal: 11 },
  // node 數是人工核對出來的：CARDS(12，每張卡用「card:索引:id」各自算一個節點，不會
  // 因為卡片共用同一個 id 而合併)＋TREE(5)＋SEQS(4)＋測驗過關(1) = 22，跟教材自己內部
  // 的 `var TOTAL = CARDS.length + TREE.length + SEQS.length + 1;` 進度條常數一致，
  // 可以互相對照。`npm run materials:audit` 偵測不到這份（節點 id 是變數組出來的），
  // 這裡的數字不是腳本自動產生的，之後改教材內容要記得回來同步這個數字。
  'blood-pre-v1': { label: '血液單元前測（血液組成、造血、止血、淋巴總複習）', tracking: 'interactive', nodeTotal: 22, questionTotal: 10, note: '10 題全對才送出完成' },
  // node 數同樣是人工核對：N 物件 32 個主題 key＋FLOWS 3 條裡只有 rbc-homeostasis
  // 不在 N 裡（另外 2 條 id 跟 N 的 key 重複，不會多算）＋PAIRS 10 組 = 43。
  // `npm run materials:audit` 一樣偵測不到（節點 id 來自物件 key 與陣列索引，不是
  // 固定 data-node-id 屬性），這裡的數字不是腳本自動產生的。
  'blood-post-v1': { label: '血液單元後測（全景地圖、機轉流程、易混淆配對、闖關）', tracking: 'interactive', nodeTotal: 43, questionTotal: 15, note: '5 關（每關 3 題）全部過關才送出完成' },
  // v1 為教材元件庫樣板，保留但不發布；正式版使用圖像強化的 v2。
  'heart-structure-v1': { label: "心臟構造與解剖生理圖卡", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'heart-structure-v2': { label: '心臟構造與解剖生理圖卡（圖像強化版）', tracking: 'interactive', nodeTotal: 6, questionTotal: 11 },
  'ecg-basics-v1': { label: "心電圖基礎", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'cardiac-conduction-v1': { label: "心臟的傳導系統", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'cardiac-cycle-v1': { label: "心動週期", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'cardiac-conduction-v2': { label: "心臟的傳導系統（圖像強化版）", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'cardiac-cycle-v2': { label: "心動週期（圖像強化版）", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'coronary-circulation-v1': { label: "心臟血液供應（圖像強化版）", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'blood-vessels-v1': { label: "血管構造解析｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'circulation-routes-v1': { label: "循環路線｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'blood-pressure-regulation-v1': { label: "血壓的調控｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'lymphatic-system-v1': { label: "淋巴系統｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'hemodynamics-v1': { label: "血液動力學｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'cardiac-output-v1': { label: "心輸出量的調節｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'blood-pressure-measurement-v1': { label: "血壓測量｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'capillary-exchange-v1': { label: "微血管物質交換與組織液｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'major-vessels-v1': { label: "全身主要動脈與靜脈｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'blood-types-v1': { label: "血型與輸血｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'lymphoid-organs-v1': { label: "淋巴器官｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'cardiac-electrical-v1': { label: "心臟的電性活動｜互動資訊圖表", tracking: 'interactive', nodeTotal: 9, questionTotal: 11, note: "9 個知識節點；6 先備＋5 情境" },
  'rbc-homeostasis-v1': { label: "紅血球的恆定機制｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "6 個知識節點；6 先備＋5 情境" },
  'micro-bacteria-review-v1': { label: "細菌怎麼害人，我們怎麼對付它｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'immuno-concepts-review-v1': { label: "從小安的第一年認識免疫｜互動資訊圖表", tracking: 'interactive', nodeTotal: 8, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'airway-structure-v1': { label: "呼吸道的構造｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'lungs-pleura-v1': { label: "肺與胸膜｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'breathing-mechanics-v1': { label: "肺通氣與呼吸力學｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'lung-function-v1': { label: "肺容積與肺功能｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'gas-exchange-v1': { label: "氣體交換｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'o2-co2-transport-v1': { label: "氧與二氧化碳的運輸｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'respiratory-control-v1': { label: "呼吸調節｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  'kidney-anatomy-v1': { label: "腎臟位置、構造與功能｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 15, note: "診斷含節點確認題及先備6＋病例5；獨立題庫僅收兩階段11題；教師核可v3.2腳本" },
  'nephron-circulation-v1': { label: "腎元、腎血流與近腎絲球器｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 14, note: "診斷含節點確認題及先備6＋病例5；獨立題庫僅收兩階段11題；教師核可v3.2腳本" },
  'filtration-clearance-v1': { label: "腎絲球過濾與清除率｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 15, note: "診斷含節點確認題及先備6＋病例5；獨立題庫僅收兩階段11題；教師核可v3.2腳本" },
  'tubular-handling-v1': { label: "腎小管再吸收、分泌與排泄｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 16, note: "診斷含節點確認題及先備6＋病例5；獨立題庫僅收兩階段11題；教師核可v3.2腳本" },
  'urine-concentration-v1': { label: "逆流機制與尿液濃縮｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 17, note: "診斷含節點確認題及先備6＋病例5；獨立題庫僅收兩階段11題；教師核可v3.2腳本" },
  'urinary-route-micturition-v2': { label: "尿液通路與排尿控制｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 16, note: "診斷含節點確認題及先備6＋病例5；獨立題庫僅收兩階段11題；教師核可v3.2腳本" },
  'fluid-compartments-v1': { label: "體液分布與細胞內外液｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 14, note: "診斷含節點確認題及先備6＋病例5；獨立題庫僅收兩階段11題；教師核可v3.2腳本" },
  'water-sodium-regulation-v1': { label: "水分收支與鈉水調節｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 15, note: "診斷含節點確認題及先備6＋病例5；獨立題庫僅收兩階段11題；教師核可v3.2腳本" },
  'electrolyte-balance-v1': { label: "電解質、滲透與離子平衡｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 15, note: "診斷含節點確認題及先備6＋病例5；獨立題庫僅收兩階段11題；教師核可v3.2腳本" },
  'acid-base-homeostasis-v1': { label: "酸鹼緩衝與肺腎調節｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 15, note: "診斷含5確認題（ID為n1-micro至n4-micro及n6-micro）＋10題配對池；每輪5組兩層考核；獨立題庫另採核可6＋5題" },
  'blood-flow-routes-v1': { label: "血流路徑動畫｜互動資訊圖表", tracking: 'interactive', nodeTotal: 6, questionTotal: 11, note: "先備 6 題逐題解鎖；病例 5 題全對才通關" },
  // Antigravity 17 單元（2026-11-04）；完成規則依各教材完整流程。
  'nephron-circulation-ag1': { label: '腎元、腎血流與近腎絲球器｜互動資訊圖表', tracking: 'interactive', nodeTotal: 17, questionTotal: 30, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'filtration-clearance-ag1': { label: '腎絲球過濾與清除率｜互動資訊圖表', tracking: 'interactive', nodeTotal: 11, questionTotal: 29, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'tubular-handling-ag1': { label: '腎小管再吸收、分泌與排泄｜互動資訊圖表', tracking: 'interactive', nodeTotal: 13, questionTotal: 30, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'urine-concentration-ag1': { label: '逆流機制與尿液濃縮｜互動資訊圖表', tracking: 'interactive', nodeTotal: 12, questionTotal: 29, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'fluid-compartments-ag1': { label: '體液分布與細胞內外液｜互動資訊圖表', tracking: 'interactive', nodeTotal: 6, questionTotal: 29, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'electrolyte-balance-ag1': { label: '電解質、滲透與離子平衡｜互動資訊圖表', tracking: 'interactive', nodeTotal: 11, questionTotal: 30, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'water-sodium-regulation-ag1': { label: '水分收支與鈉水調節｜互動資訊圖表', tracking: 'interactive', nodeTotal: 14, questionTotal: 29, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'acid-base-homeostasis-ag1': { label: '酸鹼緩衝與肺腎調節｜互動資訊圖表', tracking: 'interactive', nodeTotal: 10, questionTotal: 31, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'airway-structure-ag1': { label: '呼吸道的構造｜互動資訊圖表', tracking: 'interactive', nodeTotal: 9, questionTotal: 21, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'lungs-pleura-ag1': { label: '肺與胸膜｜互動資訊圖表', tracking: 'interactive', nodeTotal: 9, questionTotal: 21, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'breathing-mechanics-ag1': { label: '肺通氣與呼吸力學｜互動資訊圖表', tracking: 'interactive', nodeTotal: 16, questionTotal: 21, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'lung-function-ag1': { label: '肺容積與肺功能｜互動資訊圖表', tracking: 'interactive', nodeTotal: 9, questionTotal: 21, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'gas-exchange-ag1': { label: '氣體交換｜互動資訊圖表', tracking: 'interactive', nodeTotal: 9, questionTotal: 21, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'o2-co2-transport-ag1': { label: '氧與二氧化碳的運輸｜互動資訊圖表', tracking: 'interactive', nodeTotal: 18, questionTotal: 21, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'respiratory-control-ag1': { label: '呼吸調節｜互動資訊圖表', tracking: 'interactive', nodeTotal: 9, questionTotal: 21, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'kidney-anatomy-ag1': { label: '腎臟位置、構造與功能｜互動資訊圖表', tracking: 'interactive', nodeTotal: 20, questionTotal: 30, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  'urinary-route-micturition-ag1': { label: '尿液通路與排尿控制｜互動資訊圖表', tracking: 'interactive', nodeTotal: 17, questionTotal: 32, note: 'Antigravity 版；全部關卡、統整、是非與考核完成才送出完成' },
  // D1–D4 ag2：教師 2026-11-23 指定分母，教材由 ap2-materials 發布。
  'gi-wall-overview-ag2': { label: '消化系統總覽與消化管壁', tracking: 'interactive', nodeTotal: 24, questionTotal: 39 },
  'oral-cavity-ag2': { label: '口腔、唾液腺與牙齒', tracking: 'interactive', nodeTotal: 21, questionTotal: 36 },
  'swallowing-esophagus-ag2': { label: '咽、吞嚥與食道', tracking: 'interactive', nodeTotal: 20, questionTotal: 34 },
  'stomach-ag2': { label: '胃：構造、胃液分泌與排空', tracking: 'interactive', nodeTotal: 32, questionTotal: 37 },
  // D5–D8 ag1：分母取自 ap2-materials 的 materials.json。
  'intestines-ag1': { label: '小腸與大腸：構造與運動', tracking: 'interactive', nodeTotal: 33, questionTotal: 35 },
  'liver-biliary-ag1': { label: '肝臟與膽汁路徑', tracking: 'interactive', nodeTotal: 37, questionTotal: 44 },
  'pancreas-gi-hormones-ag1': { label: '胰臟與胃腸激素', tracking: 'interactive', nodeTotal: 19, questionTotal: 33 },
  'nutrient-absorption-ag1': { label: '營養素的消化與吸收', tracking: 'interactive', nodeTotal: 18, questionTotal: 29 },

};

// 教師選教材版本時自動帶入網址；D1–D8 位於獨立 ap2-materials 站，其餘沿用本站網址。
export const MATERIAL_CATALOG = siteId() === 'mi' ? Object.fromEntries(Object.entries(ALL_MATERIAL_CATALOG).filter(([slug]) => miMaterialSlugs.includes(slug))) : ALL_MATERIAL_CATALOG;
export const MATERIALS_BASE_URL = SITE.materials;
const AP2_MATERIAL_SLUGS: Record<string, string> = {
  'gi-wall-overview-ag2': 'gi-wall-overview',
  'oral-cavity-ag2': 'oral-cavity',
  'swallowing-esophagus-ag2': 'swallowing-esophagus',
  'stomach-ag2': 'stomach',
  'intestines-ag1': 'intestines',
  'liver-biliary-ag1': 'liver-biliary',
  'pancreas-gi-hormones-ag1': 'pancreas-gi-hormones',
  'nutrient-absorption-ag1': 'nutrient-absorption',
};
export function materialPageUrl(slug: string) {
  if (Object.hasOwn(AP2_MATERIAL_SLUGS, slug)) {
    return `https://albertchang1008-alt.github.io/ap2-materials/${AP2_MATERIAL_SLUGS[slug]}/index.html`;
  }
  return `${MATERIALS_BASE_URL}${slug}/index.html`;
}
