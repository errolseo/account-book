// 데이터 형식. 거래와 설정은 자유 형식 JSON 이라 앱이 모르는 키도 그대로 보존한다.

export type TxType = 'expense' | 'income' | 'transfer' | 'point' | 'balance' | 'bill';

/** pay 필드: 결제수단 id/이름 하나, 나눠 낸 목록, 또는 {수단: 금액} 맵 */
export type PayField = string | Array<string | PayEntry> | Record<string, number | string | null | PayEntry>;
export interface PayEntry {
  method?: string;
  m?: string;
  by?: string;
  amount?: number | string | null;
  amt?: number | string | null;
  units?: number;
  [k: string]: unknown;
}
/** earn 필드: {포인트: 적립량} 맵 또는 목록 */
export type EarnField = Record<string, number> | Array<{ point?: string; to?: string; method?: string; amount?: number; units?: number }>;
/**
 * discount 필드 (내역 줄·거래 전체): 할인 하나의 금액, 이름 붙인 할인 {이름: 금액}, 또는 [{name, amount}] 목록
 * (이름이 없거나 겹치는 할인이 여럿일 때). 금액은 양수이고 낸 금액에서 뺀다
 */
export type DiscountField = number | Record<string, number> | Array<{ name?: string; amount: number }>;

/** 한 거래 안의 내역 한 줄 (영수증의 품목처럼) */
export interface TxLine {
  /** 이 줄의 분류 (소분류). 없으면 거래의 분류(cat) */
  cat?: string;
  item?: string;
  /** 할인 전 가격 (할인이 없으면 낸 금액) */
  amount: number;
  /** 이 줄의 할인들. 줄에서 낸 금액 = amount - 할인 합계 */
  discount?: DiscountField;
  /** 이 줄로 받은 적립 {포인트: 적립량}. 거래 전체의 earn 과 따로 적고, 포인트 잔액에는 둘을 합한다 */
  earn?: EarnField;
  [k: string]: unknown;
}

export interface Tx {
  id: string;
  /** 'YYYY-MM-DD' 또는 'YYYY-MM-DD HH:MM' (한국 시간) */
  date?: string;
  type?: TxType | string;
  hidden?: boolean;
  cat?: string;
  /** 실제 낸 금액 (기준). items 합계 - 거래 전체 할인과 다르면 차액 줄이 붙는다. 없으면 그 값 */
  amount?: number;
  expr?: string;
  store?: string;
  /** 내역. items 가 있으면 내역 이름을 이어 붙인 요약 */
  item?: string;
  /** 여러 내역 (2줄 이상이거나, 할인·적립이 있는 줄이나 거래 전체 할인이 있을 때만 저장) */
  items?: TxLine[];
  /** 거래(결제) 전체에 붙은 할인들. 내역 줄이 없으면 할인 전 가격 = amount + 할인 합계 */
  discount?: DiscountField;
  pay?: PayField;
  installments?: number;
  earn?: EarnField;
  account?: string;
  point?: string;
  from?: string;
  to?: string;
  toAmount?: number;
  card?: string;
  balance?: number;
  units?: number;
  tags?: string[];
  memo?: string;
  /** 환불·취소일 때 원래 결제의 id (금액은 음수인 지출) */
  refundOf?: string;
  enc?: string;
  [k: string]: unknown;
}

/** id 가 아직 없을 수 있는 거래 (새로 만드는 중) */
export type TxDraft = Omit<Tx, 'id'> & { id?: string };

export interface Category {
  name: string;
  icon?: string;
  /** 팔레트 번호(0~17) 또는 '#rrggbb' */
  color?: number | string;
  subs: string[];
  [k: string]: unknown;
}

export type AccountKind = 'bank' | 'cash' | 'wallet' | 'saving' | 'invest' | 'point' | 'other';
export type CardKind = 'credit' | 'debit' | 'pay';

export interface Account {
  id: string;
  name: string;
  kind: AccountKind | string;
  unit?: string;
  rate?: number;
  stores?: string[];
  storeRate?: number;
  memo?: string;
  aliases?: string[];
  earn?: Record<string, number>;
  [k: string]: unknown;
}

export interface Card {
  id: string;
  name: string;
  kind?: CardKind | string;
  account?: string;
  via?: string;
  closeDay?: number;
  payDay?: number;
  payMonthOffset?: number;
  earn?: Record<string, number>;
  memo?: string;
  aliases?: string[];
  [k: string]: unknown;
}

export type Entity = Account | Card;

export interface Vault {
  v: number;
  kdf: string;
  iter: number;
  salt: string;
  check: string;
  sealAmounts?: boolean;
}

export interface Config {
  version: number;
  categories: Category[];
  incomeCategories: Category[];
  accounts: Account[];
  cards: Card[];
  catAliases?: Record<string, string>;
  vault?: Vault;
  [k: string]: unknown;
}

export interface Dataset {
  config: Config;
  txs: Tx[];
}
