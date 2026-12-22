// @ts-nocheck — 여러 계좌·카드가 같이 쓰는 이름(id·이름·별칭): 이름으로 적은 기록이 엉뚱한 쪽으로 간다 (shell-2)
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultConfig, normalizeConfig, buildFiles } from '../src/lib/model.ts';
import { ambiguousKeys, buildLedger, findEntity } from '../src/lib/ledger.ts';
import { validateFiles } from '../src/lib/validate.ts';
import { checkItems } from '../src/lib/checks.ts';

// 주거래 통장을 '옛 주거래 통장'으로 바꾸고(예전 이름은 별칭으로 남는다) 새 '주거래 통장'을 만든 설정
const cfg = normalizeConfig({
  ...defaultConfig(),
  accounts: [
    { id: 'main', name: '옛 주거래 통장', kind: 'bank', aliases: ['주거래 통장'] },
    { id: 'anew1', name: '주거래 통장', kind: 'bank' },
    { id: 'cash', name: '현금', kind: 'cash' },
  ],
  cards: [
    { id: 'cc', name: '신용카드', kind: 'credit', account: 'main', aliases: ['현금'] },
    { id: 'self', name: 'self', kind: 'credit', account: 'main', aliases: ['self', '신용'] },
  ],
});

test('ambiguousKeys: 둘 이상의 계좌·카드를 가리키는 id·이름·별칭 → 그 계좌·카드 id', () => {
  assert.equal(findEntity(cfg, '주거래 통장').v.id, 'main', '지금은 예전 계좌가 이름을 가져간다');
  assert.deepEqual([...ambiguousKeys(cfg)], [['주거래 통장', ['main', 'anew1']], ['현금', ['cash', 'cc']]]);
  assert.equal(ambiguousKeys(normalizeConfig(defaultConfig())).size, 0);
  // id 가 다른 계좌의 이름인 경우도
  const c2 = normalizeConfig({ ...defaultConfig(), accounts: [{ id: 'cash', name: '지갑', kind: 'cash' }, { id: 'w', name: 'cash', kind: 'bank' }] });
  assert.deepEqual([...ambiguousKeys(c2)], [['cash', ['cash', 'w']]]);
});

test('validateFiles: 겹치는 이름마다 config.json 주의 한 줄', () => {
  const r = validateFiles(buildFiles({ config: cfg, txs: [] }));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings.map((i) => `${i.path}|${i.message}`), [
    'config.json|이름 "주거래 통장"이 여러 계좌·카드에 쓰였습니다: main, anew1',
    'config.json|이름 "현금"이 여러 계좌·카드에 쓰였습니다: cash, cc',
  ]);
});

test('checkItems: 겹치는 이름은 이름을 가져가는 계좌·카드 한 줄 (확인 필요)', () => {
  const L = buildLedger(cfg, [], '2026-12-21 09:00');
  assert.deepEqual(checkItems(cfg, [], L).map((c) => `${c.level}|${c.message}|${c.accountId ?? ''}|${c.cardId ?? ''}`), [
    'warn|이름 "주거래 통장"이 여러 계좌·카드에 쓰였습니다: 옛 주거래 통장, 주거래 통장|main|',
    'warn|이름 "현금"이 여러 계좌·카드에 쓰였습니다: 현금, 신용카드|cash|',
  ]);
});
