#!/usr/bin/env node
// bundle.json({config, txs}) → 데이터 저장소 파일(config.json, tx/연도.json)을 앱과 똑같은 형식으로 쓴다.
// 사용법: npm run data:write -- import/bundle.json data [--force]
// 감춘 내역이 평문으로 들어 있으면 쓰지 않는다 (앱에서 암호화해 가져와야 함).
import fs from 'node:fs';
import path from 'node:path';
import { parseFiles, buildFiles, canonicalTx, normalizeConfig } from '../src/lib/model.ts';

const [src, outDir = 'data', ...rest] = process.argv.slice(2);
if (!src) {
  console.error('사용법: npm run data:write -- <bundle.json> [출력 폴더] [--force]');
  process.exit(1);
}
const force = rest.includes('--force');
const bundle = JSON.parse(fs.readFileSync(src, 'utf8'));
const list: Array<Record<string, unknown>> = Array.isArray(bundle) ? bundle : bundle.txs || [];
const plainHidden = list.filter((t) => t && t.hidden && !t.enc);
if (plainHidden.length) {
  console.error(`평문 감춘 내역 ${plainHidden.length}건이 있어 중단합니다. 앱에서 암호를 설정한 뒤 가져오기로 넣으세요.`);
  process.exit(2);
}
const { txs } = parseFiles({ 'tx/import.json': JSON.stringify(list) });
const files = buildFiles({ config: normalizeConfig(bundle.config || {}), txs: txs.map(canonicalTx) });

if (!force && fs.existsSync(path.join(outDir, 'config.json'))) {
  console.error(`${outDir}/config.json 이 이미 있습니다. 덮어쓰려면 --force`);
  process.exit(3);
}
for (const [p, text] of Object.entries(files)) {
  const full = path.join(outDir, p);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  console.log('✓', full, text.length.toLocaleString(), 'bytes');
}
console.log(`일반 내역 ${txs.length}건을 썼습니다.`);
