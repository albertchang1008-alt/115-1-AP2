import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ALL_MATERIAL_CATALOG, MATERIAL_CATALOG, MATERIALS_BASE_URL, materialPageUrl } from '../shared/materials';
import { siteId } from '../shared/site';

const externalMaterials = [
  ['gi-wall-overview', 'ag2', '消化系統總覽與消化管壁', 24, 39],
  ['oral-cavity', 'ag2', '口腔、唾液腺與牙齒', 21, 36],
  ['swallowing-esophagus', 'ag2', '咽、吞嚥與食道', 20, 34],
  ['stomach', 'ag2', '胃：構造、胃液分泌與排空', 32, 37],
  ['intestines', 'ag1', '小腸與大腸：構造與運動', 33, 35],
  ['liver-biliary', 'ag1', '肝臟與膽汁路徑', 37, 44],
  ['pancreas-gi-hormones', 'ag1', '胰臟與胃腸激素', 19, 33],
  ['nutrient-absorption', 'ag1', '營養素的消化與吸收', 18, 29],
] as const;
const externalVersions = externalMaterials.map(([slug, tag]) => `${slug}-${tag}`);

test('D1–D8：目錄順序、分母、README、獨立站網址與 MI 可見性一致', () => {
  const readme = fs.readFileSync('public/materials/README.md', 'utf8');
  const catalogVersions = Object.keys(ALL_MATERIAL_CATALOG);
  const start = catalogVersions.indexOf(externalVersions[0]);
  assert.deepEqual(catalogVersions.slice(start, start + externalVersions.length), externalVersions);
  for (const [slug, tag, label, nodeTotal, questionTotal] of externalMaterials) {
    const version = `${slug}-${tag}`;
    assert.deepEqual(ALL_MATERIAL_CATALOG[version], { label, tracking: 'interactive', nodeTotal, questionTotal });
    assert.equal(materialPageUrl(version), `https://albertchang1008-alt.github.io/ap2-materials/${slug}/index.html`);
    assert(readme.includes(`| \`${version}\` | ${label} | ${nodeTotal} 個學習節點；${questionTotal} 題 |`));
    assert.equal(Boolean(MATERIAL_CATALOG[version]), siteId() !== 'mi');
  }
});

test('其他教材及未知版本仍沿用原本站 materials 網址', () => {
  for (const version of [...Object.keys(ALL_MATERIAL_CATALOG), 'unknown-ag2', 'stomach-ag1', 'stomach-ag3', 'toString', '__proto__']) {
    if (!externalVersions.includes(version)) assert.equal(materialPageUrl(version), `${MATERIALS_BASE_URL}${version}/index.html`, version);
  }
});
