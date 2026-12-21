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

export interface Tx {
  id: string;
  date?: string;
  type?: TxType | string;
  hidden?: boolean;
  cat?: string;
  amount?: number;
  expr?: string;
  store?: string;
  item?: string;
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
  enc?: string;
  [k: string]: unknown;
}

/** id 가 아직 없을 수 있는 거래 (새로 만드는 중) */
export type TxDraft = Omit<Tx, 'id'> & { id?: string };

export interface Category {
  name: string;
  icon?: string;
  color?: number;
  subs: string[];
  budget?: number;
  fixed?: boolean;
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
