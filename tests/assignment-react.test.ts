import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyAssignment } from '../scripts/assignment-verify.mjs';
test('作業上傳 React＋實際 callable：未交選檔刪換、送出已交、遲交、特大字級、教師收件總表（390）、交一次就不能改（含只送部分檔案的提示）、名單總覽、作品牆、ZIP', async () => {
  assert.equal((await verifyAssignment()).length, 10);
});
