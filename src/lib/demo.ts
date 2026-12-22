// 데모 데이터: 오늘 기준 최근 5개월치 가상의 가계부 (실제 데이터 아님)
// 감춘 내역 데모 암호: 1234

import { defaultConfig } from './model.ts';
import { createVault, seal } from './vault.ts';
import { addDays, pad, nowStr, monthAdd, lastDay } from './util.ts';
import type { Dataset, Tx } from './types.ts';

export const DEMO_PASSWORD = '1234';

const GROCERIES: ReadonlyArray<[string, number]> = [
  ['우유 2.3L', 5980], ['계란 30구', 7980], ['두부', 1580], ['양파 1.5kg', 3980], ['닭가슴살 1kg', 12900], ['바나나', 4480],
  ['방울토마토', 6980], ['즉석밥 12개', 13900], ['라면 5입', 4580], ['그릭요거트', 5480], ['삼겹살 600g', 15900], ['사과 6입', 12900],
];

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** now: 기준 시각 'YYYY-MM-DD HH:MM' (기본: 지금). 그 전 5개월치를 만들고 그 뒤의 기록은 뺀다 */
export async function makeDemo(now = nowStr()): Promise<Dataset & { key: CryptoKey }> {
  const r = rng(20261221);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(r() * a.length)];
  const between = (a: number, b: number, step = 100) => Math.round((a + r() * (b - a)) / step) * step;
  const config = defaultConfig();
  config.accounts = [
    { id: 'main', name: '주거래 통장', kind: 'bank' },
    { id: 'living', name: '생활비 통장', kind: 'bank' },
    { id: 'cash', name: '현금', kind: 'cash' },
    { id: 'paymoney', name: '페이머니', kind: 'wallet' },
    { id: 'savings', name: '자유적금', kind: 'saving' },
    { id: 'cvs-pt', name: '편의점 멤버십', kind: 'point', unit: 'P', rate: 1, stores: ['CU', 'GS25'], storeRate: 0.01 },
    { id: 'pay-pt', name: '페이 포인트', kind: 'point', unit: 'P', rate: 1 },
    { id: 'card-pt', name: '카드 포인트', kind: 'point', unit: 'P', rate: 1 },
    { id: 'miles', name: '항공 마일리지', kind: 'point', unit: '마일', rate: 15, memo: '1마일 ≈ 15원으로 환산' },
  ];
  config.cards = [
    { id: 'card-a', name: '신용카드 A', kind: 'credit', account: 'main', payDay: 14, closeDay: 31, payMonthOffset: 1, earn: { 'card-pt': 0.005 } },
    { id: 'card-b', name: '신용카드 B', kind: 'credit', account: 'living', payDay: 25, closeDay: 11, payMonthOffset: 0, earn: { miles: 0.001 } },
    { id: 'check', name: '체크카드', kind: 'debit', account: 'living' },
    { id: 'pay-a', name: '간편결제 (카드 A)', kind: 'pay', via: 'card-a', earn: { 'pay-pt': 0.01 } },
    { id: 'pay-money', name: '간편결제 (페이머니)', kind: 'pay', via: 'paymoney', earn: { 'pay-pt': 0.02 } },
  ];
  const today = now.slice(0, 10);
  const startYm = monthAdd(today.slice(0, 7), -4);
  const start = `${startYm}-01`;
  const txs: Tx[] = [];
  let n = 0;
  const id = () => 'demo' + String(++n).padStart(4, '0');
  const t = (d: string, hh: number, mm: number, o: Omit<Tx, 'id' | 'date'>) => txs.push({ id: id(), date: `${d} ${pad(hh)}:${pad(mm)}`, ...o });

  // 시작 잔액
  for (const [acc, bal] of [['main', 3200000], ['living', 850000], ['cash', 150000], ['paymoney', 30000], ['savings', 4000000], ['cvs-pt', 6800], ['pay-pt', 3400], ['card-pt', 8200], ['miles', 12400]] as Array<[string, number]>) {
    t(addDays(start, -1), 23, 0, { type: 'balance', account: acc, balance: bal });
  }
  const earnCvs = (amt: number) => ({ 'cvs-pt': Math.floor(amt * 0.01) });
  let cvsBal = 6800; // 편의점 포인트는 모인 만큼만 쓰도록
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const day = +d.slice(8, 10);
    const wd = new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, day).getDay();
    const work = wd >= 1 && wd <= 5;
    if (work && r() < 0.75) {
      const amt = pick([1700, 1900, 2200, 2500]);
      const usePt = r() < 0.12 && cvsBal >= amt - 100;
      cvsBal += usePt ? -(amt - 100) : Math.floor(amt * 0.01);
      t(d, 8, Math.floor(r() * 50), {
        cat: '아침', amount: amt, store: pick(['CU', 'GS25']), item: pick(['삼각김밥 (참치마요)', '삼각김밥 (스팸마요)', '바나나우유', '샌드위치']),
        pay: usePt ? [{ method: 'cvs-pt', amount: amt - 100 }, { method: 'check', amount: 100 }] : 'check',
        ...(usePt ? {} : { earn: earnCvs(amt) }),
      });
    }
    if (work && r() < 0.8) {
      const amt = between(9000, 16000, 500);
      t(d, 12, 10 + Math.floor(r() * 40), { cat: '회사', amount: amt, store: pick(['한식뷔페', '돈까스집', '국밥집', '쌀국수', '샐러드']), item: '점심', pay: 'card-a', earn: { 'card-pt': Math.floor(amt * 0.005) } });
    }
    if (r() < 0.22) {
      const amt = between(4500, 9000, 500);
      t(d, 15, Math.floor(r() * 59), { cat: '음료', amount: amt, store: pick(['스타벅스', '메가커피', '동네카페']), item: pick(['아메리카노', '라떼', '아이스티']), pay: 'pay-money', earn: { 'pay-pt': Math.floor(amt * 0.02) } });
    }
    if (wd === 6 && r() < 0.85) {
      // 장보기: 한 건에 여러 내역 (items). amount 는 합계, item 은 이름 요약
      const shelf = [...GROCERIES];
      const items = Array.from({ length: 3 + Math.floor(r() * 4) }, () => {
        const [item, price] = shelf.splice(Math.floor(r() * shelf.length), 1)[0];
        const qty = r() < 0.25 ? 2 : 1;
        return { item: qty > 1 ? `${item} ×${qty}` : item, amount: price * qty };
      });
      const amt = items.reduce((s, x) => s + x.amount, 0);
      t(d, 11, 20, {
        cat: '식품', amount: amt, store: pick(['이마트', '홈플러스', '쿠팡']), item: items.map((x) => x.item).join(', '), items,
        pay: 'pay-a', earn: { 'pay-pt': Math.floor(amt * 0.01) },
      });
    }
    if ((wd === 5 || wd === 6) && r() < 0.5) {
      const amt = between(28000, 75000, 1000);
      t(d, 19, 30, { cat: pick(['외식', '식사']), amount: amt, store: pick(['이자카야', '파스타집', '고깃집', '초밥집']), item: '저녁', pay: 'card-b' });
    }
    if (r() < 0.07) {
      const amt = between(8000, 45000, 100);
      const [store, item, cat] = pick([['다이소', '수납함', '생활잡화'], ['쿠팡', '세탁세제', '세탁용품'], ['올리브영', '샴푸', '샤워용품'], ['다이소', '칫솔', '생활용품']]);
      t(d, 20, 5, { cat, amount: amt, store, item, pay: 'pay-a', earn: { 'pay-pt': Math.floor(amt * 0.01) } });
    }
    if (r() < 0.035) {
      const amt = between(39000, 189000, 1000);
      const [store, item, cat] = pick([['무신사', '니트', '의류'], ['29CM', '운동화', '신발'], ['올리브영', '스킨케어 세트', '화장품']]);
      t(d, 21, 0, { cat, amount: amt, store, item, pay: 'card-a', ...(amt > 100000 ? { installments: 3 } : {}) });
    }
    if (day === 25) t(d, 9, 0, { type: 'income', cat: '급여', amount: 3450000, to: 'main', item: '월급' });
    if (day === 26) {
      t(d, 9, 30, { type: 'transfer', amount: 900000, from: 'main', to: 'living', memo: '생활비' });
      t(d, 9, 31, { type: 'transfer', amount: 500000, from: 'main', to: 'savings', memo: '적금' });
    }
    if (day === 3) t(d, 10, 0, { cat: '통신', amount: 33000, store: '통신사', item: '휴대폰 요금', pay: 'card-a' });
    if (day === 10) t(d, 10, 0, { cat: '보험', amount: 66570, store: '보험사', item: '실손보험', pay: 'main' });
    if (day === 1) t(d, 8, 30, { cat: '구독', amount: 14900, store: '동영상', item: '스트리밍 구독', pay: 'card-b' });
    if (day === 5) t(d, 7, 0, { cat: '대중교통', amount: between(52000, 68000, 100), store: '교통카드', item: '지난달 교통비', pay: 'card-a' });
    if (day === 15) t(d, 12, 0, { type: 'transfer', amount: 50000, from: 'living', to: 'paymoney', memo: '페이머니 충전' });
    if (day === 20 && r() < 0.6) t(d, 18, 0, { type: 'point', account: 'pay-pt', amount: pick([100, 300, 500]), memo: '출석 이벤트' });
  }
  // 여행 (두 달 전)
  const trip = `${monthAdd(today.slice(0, 7), -2)}-12`;
  t(trip, 9, 0, { cat: '항공', amount: 412000, store: '항공사', item: '왕복 항공권', pay: 'card-b', tags: ['여행'] });
  t(addDays(trip, 1), 15, 0, { cat: '호텔', amount: 286000, store: '호텔', item: '2박', pay: 'card-a', tags: ['여행'] });
  t(addDays(trip, 2), 12, 0, { cat: '해외 식음료', amount: 38500, store: '라멘집', item: '점심', pay: 'cash', tags: ['여행'] });
  t(addDays(trip, 2), 19, 0, { cat: '해외 식음료', amount: 64000, store: '이자카야', item: '저녁', pay: 'card-b', tags: ['여행'] });
  t(addDays(trip, 3), 10, 0, { cat: '해외교통', amount: 25000, store: '지하철', item: '교통패스', pay: 'cash', tags: ['여행'] });
  // 오늘 아직 오지 않은 시각의 기록은 빼서 '지금까지'만 보여 준다
  for (let i = txs.length - 1; i >= 0; i--) if (txs[i].date! > now) txs.splice(i, 1);
  // 감춘 내역 데모
  const { vault, key } = await createVault(DEMO_PASSWORD, { iterations: 50000 });
  config.vault = vault;
  const hidden: Tx[] = [
    { id: id(), date: `${monthAdd(today.slice(0, 7), -1)}-07 22:10`, hidden: true, cat: '온라인', amount: 49000, store: '게임', item: '시즌 패스', pay: 'card-a' },
    { id: id(), date: `${today.slice(0, 7)}-0${Math.min(3, lastDay(+today.slice(0, 4), +today.slice(5, 7)))} 21:40`, hidden: true, cat: '선물', amount: 129000, store: '주얼리', item: '깜짝 선물', pay: 'card-b' },
  ];
  for (const h of hidden) if (h.date!.slice(0, 10) <= today) txs.push(await seal(key, h, vault));
  return { config, txs, key };
}
