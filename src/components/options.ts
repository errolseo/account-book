// 선택 상자 옵션: 분류, 결제수단, 계좌
import type { Config } from '../lib/types.ts';
import type { Option, OptionGroup } from './ui/Select.tsx';

export const NEW_CAT = '__new';

export function catGroups(cfg: Config, kind: 'expense' | 'income' = 'expense', { allowNew = true } = {}): OptionGroup[] {
  const cats = kind === 'income' ? cfg.incomeCategories : cfg.categories;
  const groups: OptionGroup[] = cats.map((c) => ({ label: `${c.icon && c.icon !== '·' ? c.icon + ' ' : ''}${c.name}`, options: c.subs.map((s) => ({ value: s, label: s })) }));
  if (allowNew) groups.push({ label: '　', options: [{ value: NEW_CAT, label: '＋ 새 분류 추가…' }] });
  return groups;
}

/** 결제/출금에 쓸 수 있는 수단 (카드·간편결제·계좌·포인트) */
export function methodGroups(cfg: Config, { points = true, cards = true, accounts = true } = {}): OptionGroup[] {
  const groups: OptionGroup[] = [];
  const opt = (e: { id: string; name: string }): Option => ({ value: e.id, label: e.name });
  if (cards) {
    groups.push({ label: '신용카드', options: cfg.cards.filter((c) => (c.kind || 'credit') === 'credit').map(opt) });
    groups.push({ label: '체크카드', options: cfg.cards.filter((c) => c.kind === 'debit').map(opt) });
    groups.push({ label: '간편결제', options: cfg.cards.filter((c) => c.kind === 'pay').map(opt) });
  }
  if (accounts) groups.push({ label: '계좌·현금', options: cfg.accounts.filter((a) => a.kind !== 'point').map(opt) });
  if (points) groups.push({ label: '포인트', options: cfg.accounts.filter((a) => a.kind === 'point').map(opt) });
  return groups.filter((g) => g.options.length);
}

export function accountOptions(cfg: Config, { kind = null as string | null, includePoints = false } = {}): Option[] {
  return cfg.accounts
    .filter((a) => (kind ? a.kind === kind : includePoints || a.kind !== 'point'))
    .map((a) => ({ value: a.id, label: a.name }));
}
