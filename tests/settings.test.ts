// 설정 화면의 판단 (src/features/settings/Settings.tsx): 연결할 때 이 기기 데이터를 어떻게 할지, 문제 파일의 GitHub 주소
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { connectPlan, fileUrl, repoLabel, applyConfigEdit, configLoss, backupNote, importNote } from '../src/features/settings/Settings.tsx';
import { defaultConfig, normalizeConfig } from '../src/lib/model.ts';

const plan = (o: Partial<Parameters<typeof connectPlan>[0]> = {}) =>
  connectPlan({ known: false, remoteHasData: true, localTxs: 3, hadRepo: false, ...o });

test('settings: 같은 저장소에 다시 연결하면 묻지 않고 기억해 둔 기준으로 합친다', () => {
  assert.equal(plan({ known: true }), 'merge');
  assert.equal(plan({ known: true, hadRepo: true }), 'merge');
  assert.equal(plan({ known: true, localTxs: 0 }), 'merge', '이 기기에서 지운 것도 기준과 비교해 반영');
});

test('settings: 빈 저장소에는 이 기기 데이터를 올리고, 이 기기가 비었으면 저장소 데이터만', () => {
  assert.equal(plan({ remoteHasData: false }), 'merge');
  assert.equal(plan({ remoteHasData: false, localTxs: 0 }), 'merge');
  // shell-1: 다른 저장소에서 온 데이터는 빈 저장소에도 묻고 올린다 (예전에는 묻지 않고 올렸다)
  assert.equal(plan({ remoteHasData: false, hadRepo: true }), 'ask-upload', '새 저장소로 옮길지 묻는다');
  assert.equal(plan({ localTxs: 0 }), 'remote');
  assert.equal(plan({ localTxs: 0, hadRepo: true }), 'remote');
});

test('settings: 둘 다 데이터가 있으면 묻는다. 이 브라우저에서만 쓴 데이터면 합치기, 전에 연결한 저장소의 데이터면 저장소 데이터만이 기본', () => {
  assert.equal(plan(), 'ask-merge');
  assert.equal(plan({ hadRepo: true }), 'ask-remote');
});

test('settings: 문제 파일 주소는 브랜치·경로의 / 를 살리고 나머지는 인코딩', () => {
  const c = { owner: 'me', repo: 'account-book-data', branch: 'main' };
  assert.equal(fileUrl(c, 'tx/2026.json'), 'https://github.com/me/account-book-data/blob/main/tx/2026.json');
  assert.equal(fileUrl(c, 'data/config.json'), 'https://github.com/me/account-book-data/blob/main/data/config.json');
  assert.equal(fileUrl({ ...c, branch: 'feature/agent' }, 'tx/2026.json'), 'https://github.com/me/account-book-data/blob/feature/agent/tx/2026.json');
  assert.equal(fileUrl(c, '가계부 데이터/tx/2026#1.json'), 'https://github.com/me/account-book-data/blob/main/%EA%B0%80%EA%B3%84%EB%B6%80%20%EB%8D%B0%EC%9D%B4%ED%84%B0/tx/2026%231.json');
  assert.equal(fileUrl({ owner: 'me', repo: 'r' }, 'config.json'), 'https://github.com/me/r/blob/main/config.json', '브랜치가 없으면 main');
});

/* ---------- 다른 저장소에 연결 (shell-1, shell-3) ---------- */
test('settings: 다른 저장소에서 온 데이터는 빈 저장소에 올리기 전에 묻는다. 처음 연결(이 브라우저의 데이터)은 묻지 않고 올린다', () => {
  assert.equal(plan({ remoteHasData: false, hadRepo: true }), 'ask-upload');
  assert.equal(plan({ remoteHasData: false, hadRepo: true, unsynced: 2 }), 'ask-upload');
  assert.equal(plan({ remoteHasData: false, hadRepo: true, localTxs: 0 }), 'merge', '올릴 기록이 없으면 묻지 않는다');
  assert.equal(plan({ remoteHasData: false, hadRepo: true, known: true }), 'merge', '같은 저장소');
  assert.equal(plan({ remoteHasData: false }), 'merge');
});

test('settings: 올리지 못한 변경이 있으면 다른 저장소의 데이터만 쓰는 것이 기본이 아니다 (합치기가 기본)', () => {
  assert.equal(connectPlan({ known: false, remoteHasData: true, localTxs: 2, hadRepo: true, unsynced: 1 }), 'ask-merge');
  assert.equal(plan({ hadRepo: true, unsynced: 0 }), 'ask-remote');
  assert.equal(plan({ hadRepo: true }), 'ask-remote');
  assert.equal(plan({ unsynced: 3 }), 'ask-merge');
  assert.equal(plan({ known: true, hadRepo: true, unsynced: 3 }), 'merge');
});

test('settings: 저장소 이름은 브랜치·폴더가 다를 때만 함께 보인다', () => {
  const a = { owner: 'me', repo: 'data', branch: 'main', prefix: '' };
  assert.equal(repoLabel(a), 'me/data');
  assert.equal(repoLabel(a, { ...a, repo: 'other' }), 'me/data');
  assert.equal(repoLabel(a, { ...a, branch: 'dev' }), 'me/data (브랜치 main)');
  assert.equal(repoLabel({ ...a, prefix: 'ledger/' }, a), 'me/data (폴더 ledger)');
  assert.equal(repoLabel(a, { ...a, prefix: 'ledger/' }), 'me/data (저장소 루트)');
  assert.equal(repoLabel({ ...a, branch: 'dev', prefix: 'x/' }, a), 'me/data (브랜치 dev, 폴더 x)');
});

/* ---------- config.json 직접 편집 (shell-4) ---------- */
test('applyConfigEdit: 연 뒤에 받은 계좌·분류 별칭은 살리고, 편집한 곳만 바꾼다', () => {
  const base = normalizeConfig({ ...defaultConfig(), accounts: [{ id: 'main', name: '주거래', kind: 'bank' }], catAliases: { 점심: '외식' } });
  const current = normalizeConfig({ ...base, accounts: [...base.accounts, { id: 'phone-acc', name: '폰에서 추가', kind: 'bank' }], catAliases: { 점심: '외식', 야식: '간식' } });
  const edited = normalizeConfig(JSON.parse(JSON.stringify(base)));
  edited.categories[0].icon = '🍙';
  const out = applyConfigEdit(base, edited, current);
  assert.deepEqual(out.accounts.map((a) => a.id), ['main', 'phone-acc']);
  assert.deepEqual(out.catAliases, { 점심: '외식', 야식: '간식' });
  assert.equal(out.categories[0].icon, '🍙');
  // 그사이 바뀐 것이 없으면 편집한 그대로
  assert.equal(applyConfigEdit(base, edited, base), edited);
  // 편집에서 지운 계좌는 지운다 (받은 계좌는 남긴다)
  const removed = applyConfigEdit(base, normalizeConfig({ ...base, accounts: [] }), current);
  assert.deepEqual(removed.accounts.map((a) => a.id), ['phone-acc']);
});

test('configLoss: 저장하면 기본값으로 바뀌거나 빠지는 것을 미리 알린다', () => {
  const ok = JSON.parse(JSON.stringify(defaultConfig()));
  assert.deepEqual(configLoss(ok), []);
  const { accounts: _a, ...noAccounts } = ok;
  assert.deepEqual(configLoss(noAccounts), ['계좌(accounts)가 없어서 모두 지워져요']);
  assert.deepEqual(configLoss({ ...ok, cards: { a: { id: 'a' } } }), ['카드(cards)가 목록이 아니어서 모두 지워져요']);
  assert.deepEqual(configLoss({ ...ok, categories: 'x' }), ['지출 분류(categories)가 목록이 아니어서 기본 분류로 바뀌어요']);
  assert.deepEqual(configLoss({ ...ok, accounts: [{ id: 'a', name: 'A' }, { name: 'id 없음' }, 3] }), ['계좌(accounts)의 2개는 id가 없어서 빠져요']);
  assert.deepEqual(configLoss({ ...ok, incomeCategories: [...ok.incomeCategories, 'x'] }), ['수입 분류(incomeCategories)의 1개는 객체가 아니어서 빠져요']);
});

/* ---------- 백업·가져오기 알림 (shell-8, core-7) ---------- */
test('backupNote: 암호화되지 않은 감춘 내역이 들어 있으면 그렇다고 알린다', () => {
  assert.match(backupNote([{ id: 'p', date: '2026-12-03', amount: 1, hidden: true }]), /1건.*암호화되지 않/);
  assert.equal(backupNote([{ id: 's', date: '2026-12-03', hidden: true, enc: 'x' }]), '백업 파일을 내려받았습니다 (감춘 내역은 암호화된 상태)');
  assert.equal(backupNote([{ id: 'n', date: '2026-12-03', amount: 1 }]), '백업 파일을 내려받았습니다');
});

test('importNote: 가져온 수, 암호화한 감춘 내역, 뺀 감춘 내역', () => {
  assert.equal(importNote({ count: 1200, hidden: 0 }), '1,200건을 가져왔습니다');
  assert.equal(importNote({ count: 5, hidden: 2 }), '5건을 가져왔습니다 (감춘 내역 2건 암호화)');
  assert.equal(importNote({ count: 5, hidden: 0, skippedHidden: 2 }), '5건을 가져왔습니다 · 감춘 내역 2건은 뺐어요');
});
