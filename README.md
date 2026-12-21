# 가계부

GitHub Pages에서 돌아가는 개인 가계부입니다. 데이터는 **비공개 GitHub 저장소**에 JSON 파일로 저장되고, 이 저장소에는 앱 코드만 있습니다. Vite + React + TypeScript로 만들고(스타일은 Tailwind CSS, 기본 컴포넌트는 Base UI), GitHub Actions가 빌드해서 Pages에 올립니다.

- **결제수단 → 출금처**: 카드·간편결제·체크카드가 어느 계좌에서 언제 빠져나가는지 연결해 두면, 결제할 때 출금처와 결제일 후 예상 잔액을 미리 보여 줍니다.
- **신용카드 청구**: 이용기간(마감일)과 결제일로 청구서를 자동으로 묶고, 할부·선결제·실제 청구액 입력을 반영합니다.
- **자산 한눈에**: 계좌·현금과 포인트를 한 화면에 나란히 보여 주고, 순자산(계좌 + 포인트 가치 − 카드 미결제)과 구성 비율을 맨 위에 요약합니다. 포인트별 잔액, 적립 규칙(결제수단별 적립률, 특정 가게 적립), 이달 적립·사용 내역도 같은 화면에 있습니다.
- **감춘 내역**: 암호를 입력해야만 보이는 내역입니다. 내용은 브라우저에서 암호화된 뒤 저장됩니다.
- **자유 형식 JSON**: 앱이 모르는 키도 그대로 보존합니다. GitHub에서 파일을 직접 고쳐도 됩니다.
- **엑셀처럼 입력**: 내역 → *시트*에서 칸에 바로 적고 Enter로 추가합니다. 엑셀에서 여러 줄을 복사해 붙여넣을 수도 있습니다. 표 안에 따로 스크롤이 생기지 않고 페이지와 함께 내려가며, 머리글은 위에 붙어 있습니다.
- 대시보드(월 지출, 분류별·일별·월별 추이), 내역 검색, 통계(분류×월 표), 분류는 언제든 수정할 수 있습니다.

## 구조

```
공개 저장소 (이 저장소)              비공개 저장소 (예: account-book-data)
└─ 앱 코드 → GitHub Pages            ├─ config.json      분류·계좌·카드·포인트·감춘 내역 설정
                                      └─ tx/2026.json     거래 (한 줄에 한 건, 연도별 파일)
        브라우저 ── 토큰 ──▶ api.github.com
```

무료 계정의 GitHub Pages는 공개 저장소에서만 동작하므로 코드와 데이터를 나눴습니다. 앱은 브라우저에 저장된 토큰으로 GitHub API를 직접 호출해 비공개 저장소를 읽고 씁니다. 여러 파일을 한 커밋으로 저장하고, 다른 기기와 동시에 고친 경우에는 거래 id 단위로 자동 병합합니다.

## 처음 설정하기

1. **앱 배포**: 이 저장소의 Settings → Pages → Build and deployment → Source를 **GitHub Actions**로 바꿉니다. 이후 `main`에 푸시할 때마다 `.github/workflows/deploy.yml`이 테스트·빌드한 뒤 배포합니다 (Actions 탭에서 수동 실행도 가능).
2. **데이터 저장소 만들기**: 새 저장소를 **Private**으로 만듭니다 (예: `account-book-data`). 비어 있어도 됩니다.
3. **토큰 만들기**: <https://github.com/settings/personal-access-tokens/new> (Fine-grained token)
   - Repository access: *Only select repositories* → 데이터 저장소 하나만 선택
   - Permissions → Repository → **Contents: Read and write** (다른 권한은 필요 없음)
   - 만료일은 짧게 두고 만료되면 새로 만들어 앱에 다시 입력하세요.
4. **연결**: Pages 주소를 열고 설정 → *데이터 저장소*에 소유자·저장소 이름·토큰을 입력합니다. 공개 저장소를 고르면 경고합니다.

토큰은 그 브라우저의 localStorage에만 저장되고 `api.github.com` 외에는 보내지 않습니다. 페이지는 빌드에 포함된 스크립트만 쓰고(외부 CDN 없음), 배포본에는 CSP를 넣어 다른 곳과의 통신을 막아 둡니다. 공용 PC에서는 사용 후 *연결 해제*를 누르세요.

연결하지 않으면 그 브라우저에만 저장되는 로컬 모드로 동작합니다. 설정의 *데모 데이터로 둘러보기*로 가상의 데이터를 볼 수 있습니다 (데모의 감춘 내역 암호: `1234`).

## 기록하기

- **＋ 기록** (오른쪽 위, 단축키 `N`): 한 건씩 자세히 적는 창입니다. 수입·이체·포인트, 할부, 결제수단 나누기(포인트 일부 사용 등), 적립, 감추기를 여기서 정합니다.
- **내역 → 시트**: 엑셀처럼 칸에 바로 입력합니다.
  - 맨 위 줄에 적고 `Enter`를 누르면 추가되고, 다음 건을 적도록 날짜 칸으로 돌아갑니다. `Tab`은 다음 칸입니다.
  - 날짜는 비우면 지금입니다. `17`(보고 있는 달의 17일), `12-17 12:30`, `어제`, `2026. 12. 17. 오후 12:47`처럼 써도 됩니다.
  - 금액에는 `=1900-1800` 같은 식을 쓸 수 있고, 식은 그대로 보관됩니다.
  - 내역에 `[가게] 내용`으로 쓰면 가게와 내용으로 나눕니다. 가게를 적으면 그 가게의 지난 분류·결제수단을 채워 줍니다.
  - 기존 칸을 고치고 칸을 떠나면 저장됩니다. `Esc`는 되돌리기, `Shift+Enter`는 위 칸입니다. 삭제한 뒤에는 알림의 *되돌리기*로 살릴 수 있습니다.
  - 적립은 결제수단·가게 규칙으로 자동 계산됩니다. 할부·나눠 결제처럼 칸에 다 담기지 않는 내용은 줄 끝의 연필(자세히 편집)로 고칩니다.
- **엑셀에서 붙여넣기**: 엑셀·구글 시트에서 여러 줄을 복사해 시트 칸에 붙여넣거나 *붙여넣기* 버튼을 누릅니다. 열마다 무엇인지 추측해 보여 주고, 고칠 수 있습니다. 이미 있는 내역과 날짜·금액·분류·가게·내역이 모두 같은 줄은 건너뜁니다.
- **표 복사**: 지금 보이는 내역을 엑셀에 붙여넣을 수 있는 형식으로 복사합니다.

## 엑셀 가계부 옮기기

`분류`(1행에 대분류, 아래로 소분류), `데이터`(날짜·비용·분류·정렬·내역·상세 내역), `비밀`(날짜·비용·내역·상세 내역) 시트가 있는 엑셀 파일을 변환합니다.

```sh
pip install openpyxl
python3 tools/xlsx_to_json.py "가계부.xlsx"        # → import/bundle.json, import/hidden.json
```

- `내역` → 소분류(`cat`), `상세 내역`의 `[가게] 내용` → `store`·`item`. `=1900-1800` 같은 수식은 계산값을 `amount`에, 원래 식을 `expr`에 남깁니다.
- `비밀` 시트는 `hidden: true` 내역으로 바뀌어 **평문 상태로** `import/hidden.json`에 따로 저장됩니다 (`--hidden-cat`으로 소분류 지정, 기본 `온라인`).
- `import/`, `data/`, `*.xlsx`는 `.gitignore`에 있어 이 공개 저장소에 올라가지 않습니다.

그다음 둘 중 하나를 고릅니다.

- **앱에서 가져오기 (권장)**: 데이터 저장소에 연결 → 설정 → 데이터 → *가져오기*로 `bundle.json`을 넣습니다. 이어서 `hidden.json`을 가져오면 감춘 내역 암호를 정하라는 창이 뜨고, 브라우저에서 암호화한 뒤 저장합니다. 끝나면 `import/hidden.json`을 지우세요.
- **파일로 만들어 올리기**: `npm run data:write -- import/bundle.json data`로 앱과 같은 형식의 `config.json`, `tx/연도.json`을 만들어 데이터 저장소에 커밋합니다 (이미 있으면 `--force`). 평문 감춘 내역이 들어 있으면 이 도구는 파일을 쓰지 않으니, 감춘 내역은 앱에서 가져오세요.

## 감춘 내역과 암호

> GitHub Secrets에 복호화 키를 넣으면 되지 않을까? — Secrets는 GitHub Actions가 실행될 때만 쓸 수 있고, 정적 페이지로 내보낸 값은 누구나 볼 수 있습니다. 그래서 키를 어디에도 저장하지 않고, **암호에서 매번 키를 만들어** 씁니다.

- 암호 → PBKDF2-SHA256(600,000회, 무작위 salt) → AES-256-GCM 키. 저장되는 것은 salt와 암호 확인용 값(`config.json`의 `vault`)뿐이고, 암호와 키는 저장되지 않습니다.
- 감춘 내역은 분류·가게·내용·메모·태그를 하나의 암호문(`enc`)으로 바꿔 저장합니다. 복호화된 내용은 잠금 해제 중에만 메모리에 있고, 브라우저 캐시와 저장소에는 항상 암호문만 남습니다.
- 기본값에서는 잔액 계산을 위해 **날짜·금액·결제수단은 평문**입니다. 설정 → 감춘 내역 → *금액까지 암호화*를 켜면 날짜만 남기고 모두 암호화합니다. 대신 잠긴 상태에서는 그 금액이 잔액·카드 청구액에 반영되지 않습니다.
- 잠긴 상태에서는 목록·통계에서 빠지고, 상단 눈 아이콘으로 암호를 입력하면 보입니다.
- **암호를 잊으면 감춘 내역은 복구할 수 없습니다.** 저장소가 유출되더라도 감춘 내역을 보려면 암호를 추측해야 하므로, 짧은 숫자보다 긴 문장형 암호를 권합니다.
- 암호를 바꿀 때는 다른 기기에서 저장하지 않은 감춘 내역이 없도록 먼저 동기화하세요. 서로 다른 기기에서 각각 만든 금고(암호)는 합치지 않고 동기화를 멈춥니다.

## 데이터 형식

### `tx/*.json` — 거래

배열 하나에 문서를 한 줄씩 씁니다. `tx/` 아래의 `*.json`은 이름과 관계없이 모두 읽습니다. 새 거래는 `tx/연도.json`에 들어가고, 기존 거래는 원래 파일에 그대로 둡니다. 아래 키만 앱이 해석하며, 나머지 키는 보존하고 상세 화면에 표시합니다.

| 키 | 뜻 |
|---|---|
| `id` | 고유값. 없으면 내용으로 만든 고정 id를 씁니다 |
| `date` | `"2026-12-17 12:47"` (시각 생략 가능, `2026.12.17`도 인식) |
| `type` | `expense`(기본) · `income` · `transfer` · `point` · `balance` · `bill` |
| `cat` | 소분류 이름 (`"1. Food/회사"`처럼 대분류를 붙여도 됨) |
| `amount` | 금액(원). `"=1900-1800"` 같은 식도 되며, 저장할 때 계산값과 `expr`로 나뉩니다 |
| `store`, `item`, `memo`, `tags` | 가게, 내용, 메모, 태그 배열 |
| `pay` | 결제수단 id 또는 이름. 나눠 낼 때는 배열 또는 `{수단: 금액}` 맵을 쓰고, 금액이 빈 항목은 나머지 금액을 냅니다 |
| `installments` | 할부 개월 수 |
| `earn` | 적립 포인트 `{포인트 id: 적립량}` |
| `from`, `to`, `toAmount` | 이체 출금처·입금처, 입금되는 금액이 다를 때 입금액 |
| `account`, `balance` | `balance`: 그 시점 계좌 잔액 설정 / `point`: 포인트 계좌 |
| `card` | `bill`: 해당 결제일의 실제 카드 청구액 |
| `hidden`, `enc` | 감춘 내역 표시와 암호문 (앱이 관리) |

```jsonc
{"id":"a1","date":"2026-12-17 12:47","cat":"회사","amount":10000,"store":"식당","item":"점심","pay":"card-a","earn":{"card-pt":50}}
{"id":"a2","date":"2026-12-18 08:10","cat":"아침","amount":1900,"store":"CU","pay":[{"method":"cvs-pt","amount":1800},{"method":"check"}]}
{"id":"a3","date":"2026-12-20 21:00","cat":"신발","amount":129000,"pay":"card-a","installments":3}
{"id":"a4","date":"2026-12-25 09:00","type":"income","cat":"급여","amount":3000000,"to":"main"}
{"id":"a5","date":"2026-12-26 09:30","type":"transfer","amount":500000,"from":"main","to":"card-a","memo":"선결제"}
{"id":"a6","date":"2026-12-01 00:00","type":"balance","account":"main","balance":1520000}
{"id":"a7","date":"2026-12-05 18:00","type":"point","account":"pay-pt","amount":300,"memo":"이벤트 적립"}
{"id":"a8","date":"2027-01-14","type":"bill","card":"card-a","amount":472100}
```

잔액은 마지막 `balance` 이후의 거래를 더해 계산합니다. 실제 잔액과 다르면 자산 화면에서 *잔액 설정*을 하면 됩니다.

### `config.json` — 설정

```jsonc
{
  "categories": [{"name": "1. Food", "icon": "🍚", "color": 1, "budget": 500000, "subs": ["회사", "아침", "외식"]}],
  "incomeCategories": [{"name": "수입", "subs": ["급여"]}],
  "accounts": [
    {"id": "main", "name": "주거래 통장", "kind": "bank"},
    {"id": "cvs-pt", "name": "편의점 포인트", "kind": "point", "unit": "P", "rate": 1, "stores": ["CU", "GS25"], "storeRate": 0.01}
  ],
  "cards": [
    {"id": "card-a", "name": "신용카드 A", "kind": "credit", "account": "main", "closeDay": 31, "payDay": 14, "payMonthOffset": 1, "earn": {"card-pt": 0.005}},
    {"id": "check", "name": "체크카드", "kind": "debit", "account": "main"},
    {"id": "pay-a", "name": "간편결제", "kind": "pay", "via": "card-a"}
  ]
}
```

- `categories`: 대분류 순서대로 표시합니다. `color`는 1~8(분류별 고정 색), 0은 회색이고, `fixed: true`이면 고정 지출로 집계합니다. 소분류 이름은 대분류끼리 겹칠 수 없습니다.
- `accounts.kind`: `bank` `cash` `wallet` `saving` `invest` `point` `other`. 포인트는 `unit`(단위)과 `rate`(1단위의 원화 가치)를 가지며, `stores`와 `storeRate`는 해당 가게에서 결제할 때 자동으로 적립을 제안하는 규칙입니다.
- `cards.kind`
  - `credit`: `closeDay`일에 마감한 이용분을 `payMonthOffset`개월 뒤 `payDay`일에 `account`에서 출금합니다. 마감일 31은 말일을 뜻합니다.
  - `debit`: 결제 즉시 `account`에서 출금합니다.
  - `pay`: 간편결제처럼 `via`의 카드나 계좌로 이어지는 결제수단입니다.
- 결제일이 주말·공휴일이어도 날짜를 미루지 않습니다. 실제 청구액이 다르면 청구서 화면에서 입력하세요.

GitHub에서 JSON을 직접 고치다 형식이 깨지면, 앱은 덮어쓰지 않고 동기화를 멈춘 뒤 어느 파일이 문제인지 알려 줍니다.

## 개발

Node 20.19 이상이 필요합니다.

```sh
npm ci              # 의존성 설치 (package-lock.json 그대로)
npm run dev         # 개발 서버 http://localhost:5174
npm test            # Vitest (계산·시트·동기화 로직)
npm run typecheck   # TypeScript 검사
npm run build       # dist/ 에 배포본 생성 (CSP 포함)
npm run preview     # 배포본 미리 보기
```

`.npmrc`는 설치 스크립트 실행을 막고(`ignore-scripts`) 버전을 고정해서 저장(`save-exact`)합니다. 의존성을 올릴 때는 `package-lock.json` 변경을 함께 확인하세요.

```
src/
├─ lib/          화면과 무관한 로직 (순수 TypeScript, 테스트 대상)
│  ├─ model.ts     데이터 형식·정규화       ├─ ledger.ts   잔액·청구서·적립 규칙
│  ├─ analytics.ts 집계·검색                ├─ paste.ts    엑셀 붙여넣기 해석
│  ├─ sheet.ts     시트 칸 편집             ├─ format.ts   표시용 문구
│  ├─ store.ts     상태·저장·동기화         ├─ github.ts   GitHub API
│  ├─ merge.ts     3-way 병합               └─ vault.ts    감춘 내역 암호화
├─ state/        React 연결: 스토어 구독, 화면 설정(ab:ui), 해시 라우팅
├─ components/   공용 화면 조각
│  ├─ ui/          Base UI 위에 만든 기본 컴포넌트 (Button, Modal, Select, Field, Toast, Tip …)
│  ├─ charts.tsx   차트 (막대·달력·순위·잔액 추이)
│  └─ tx.tsx       거래 한 줄·결제 칩
├─ features/     화면별: dashboard, tx(목록·시트·붙여넣기), assets(자산·포인트·카드), stats, settings, editor
├─ actions.ts    어디서나 쓰는 동작 (새 기록, 잠금 해제, 계좌 열기 …)
└─ index.css     디자인 토큰(CSS 변수) → Tailwind 테마
tools/           엑셀 변환(xlsx_to_json.py), 데이터 파일 만들기(write_data.ts)
```

색·간격 같은 디자인 값은 `src/index.css`의 CSS 변수에 있고, `@theme inline`으로 Tailwind 클래스(`bg-surface`, `text-ink-2`, `border-line` …)에 연결됩니다. 다크 모드는 같은 변수의 값만 바꿉니다.
