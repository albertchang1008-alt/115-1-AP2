import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyCompletionBoard } from '../scripts/completion-board-verify.mjs';
test('完成度看板 V2 畫面：打開即有數字、部分失敗、學生明細、作答提醒、單一活動、三種 CSV、1280 與 390 不溢出', async () => {
  const results = await verifyCompletionBoard();
  assert.equal(results.length, 2);
});
