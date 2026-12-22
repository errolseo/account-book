// 선택 상자 옵션: 분류, 결제수단, 계좌
import { isCreditCard } from '../lib/ledger.ts';
import type { Config } from '../lib/types.ts';
import type { Option, OptionGroup } from './ui/Select.tsx';

export const NEW_CAT = '__new';

export function catGroups(cfg: Config, kind: 'expense' | 'income' = 'expense', { allowNew = true } = {}): OptionGroup[] {
  const cats = kind === 'income' ? cfg.incomeCategories : cfg.categories;
  const groups: OptionGroup[] = cats.map((c) => ({ label: `${c.icon && c.icon !== '·' ? c.icon + ' ' : ''}${c.name}`, options: c.subs.map((s) => ({ value: s, label: s })) }));
  if (allowNew) groups.push({ label: '　', options: [{ value: NEW_CAT, label: '＋ 새 분류 추가…' }] });
  return groups;
}

/**
 * 내역의 분류 조건 (#/tx?cat=): 지출·수입 대분류마다 그 대분류 전체, 이어서 소분류.
 * 홈·통계의 소분류 링크(#/tx?cat=관리)도 목록에 있는 값이 된다. 같은 값·같은 묶음 이름은 한 번만 (선택 상자의 열쇠)
 */
export function catFilterGroups(cfg: Config): OptionGroup[] {
  const values = new Set<string>(), labels = new Set<string>();
  const groups: OptionGroup[] = [];
  for (const [kind, cats] of [['지출', cfg.categories], ['수입', cfg.incomeCategories]] as const) {
    for (const c of cats) {
      const icon = c.icon && c.icon !== '·' ? c.icon + ' ' : '';
      let label = `${icon}${c.name}`;
      if (labels.has(label)) label = `${label} (${kind})`;
      labels.add(label);
      const options: Option[] = [];
      for (const [value, text] of [[c.name, `${icon}${c.name} 전체`], ...c.subs.map((s) => [s, s])]) {
        if (values.has(value)) continue;
        values.add(value);
        options.push({ value, label: text });
      }
      if (options.length) groups.push({ label, options });
    }
  }
  return groups;
}

/**
 * 결제/출금에 쓸 수 있는 수단 (카드·간편결제·계좌·포인트).
 * creditOnly: 신용카드만 (카드 청구액. 체크카드·간편결제는 쓸 때 이미 빠져나가서 청구액이 없다)
 */
export function methodGroups(cfg: Config, { points = true, cards = true, accounts = true, creditOnly = false } = {}): OptionGroup[] {
  const groups: OptionGroup[] = [];
  const opt = (e: { id: string; name: string }): Option => ({ value: e.id, label: e.name });
  if (cards) {
    groups.push({ label: '신용카드', options: cfg.cards.filter(isCreditCard).map(opt) });
    if (!creditOnly) {
      groups.push({ label: '체크카드', options: cfg.cards.filter((c) => c.kind === 'debit').map(opt) });
      groups.push({ label: '간편결제', options: cfg.cards.filter((c) => c.kind === 'pay').map(opt) });
    }
  }
  if (accounts && !creditOnly) groups.push({ label: '계좌·현금', options: cfg.accounts.filter((a) => a.kind !== 'point').map(opt) });
  if (points && !creditOnly) groups.push({ label: '포인트', options: cfg.accounts.filter((a) => a.kind === 'point').map(opt) });
  return groups.filter((g) => g.options.length);
}

export function accountOptions(cfg: Config, { kind = null as string | null, includePoints = false } = {}): Option[] {
  return cfg.accounts
    .filter((a) => (kind ? a.kind === kind : includePoints || a.kind !== 'point'))
    .map((a) => ({ value: a.id, label: a.name }));
}
