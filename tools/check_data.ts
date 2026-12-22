#!/usr/bin/env node
// 데이터 검사: 데이터 폴더(config.json, tx/*.json)를 앱과 같은 규칙(src/lib/validate.ts)으로 검사해 한국어로 알려 준다.
// 사용법: npm run data:check -- [--data <폴더>] [--json] [--fix]  (JSON 을 읽을 때는 npm run -s)
// 오류가 있으면 종료 코드 1 (데이터 저장소의 GitHub Actions 검사가 실패한다). 주의만 있으면 0.
// --fix 는 한 가지만 고친다: 예전 엑셀 변환(tools/xlsx_to_json.py)이 모든 줄에 붙인 가짜 시각 00:00 을 지운다.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { validateFiles, type FilesReport, type Issue } from '../src/lib/validate.ts';
import { parseFiles, buildFiles, txType, CONFIG_FILE } from '../src/lib/model.ts';
import { num, won, same } from '../src/lib/util.ts';
import type { Tx } from '../src/lib/types.ts';
import { readDataFiles, writeAtomic, repoRootOfTool, unignored, isEntry, argError } from './files.ts';

const USAGE = `사용법: npm run data:check -- [--data <폴더>] [--json] [--fix]
  --data <폴더>   데이터 저장소 폴더 (config.json 과 tx/ 가 있는 곳, 기본 data)
  --json          검사 결과를 JSON 으로 출력합니다 ({ errors, warnings, summary, fix })
  --fix           엑셀에서 가져온 내역의 가짜 시각 00:00 을 지우고(날짜만 남김) 검사합니다
JSON 을 읽을 때는 npm 머리글이 섞이지 않게 -s 를 붙입니다: npm run -s data:check -- --data <폴더> --json
종료 코드: 0 오류 없음 (주의는 있을 수 있음) · 1 오류 있음 · 2 사용법 오류·폴더를 읽을 수 없음·고치지 못함`;

export interface Env {
  cwd: string;
  /** 이 공개 저장소의 루트 (--fix 가 .gitignore 되지 않은 곳에 쓰지 않도록). null 이면 검사하지 않는다 */
  repoRoot: string | null;
  log: (msg: string) => void;
  error: (msg: string) => void;
}

/* ---------- --fix: 엑셀 변환의 가짜 시각 ---------- */
/** tools/xlsx_to_json.py 가 만든 id (x: 내역, h: 비밀 시트 → 감춘 내역, 16진수 10자리, 겹치면 -2…) */
const XLSX_ID = /^[xh][0-9a-f]{10}(-\d+)?$/;
/** 예전 xlsx_to_json.py 는 시각이 없는 날짜에도 00:00 을 붙였다 (엑셀 날짜 칸은 00:00 으로 읽힌다) */
const FAKE_TIME = /^\d{4}-\d{2}-\d{2} 00:00$/;
const hasFakeTime = (t: Tx) => XLSX_ID.test(t.id) && typeof t.date === 'string' && FAKE_TIME.test(t.date);

export interface FixPlan {
  /** 읽을 수 없는 파일이 있어 고치지 않음 */
  blocked: boolean;
  /** 고친 내역 수 */
  count: number;
  /** 쓸 파일 { 'tx/연도.json': 새 텍스트 } — 고친 내역이 든 파일만 */
  writes: Record<string, string>;
}

/**
 * 엑셀에서 가져온 내역(id 가 x·h + 16진수 10자리)의 'YYYY-MM-DD 00:00' → 'YYYY-MM-DD'. 날짜는 감춘 내역도 평문이라 같이 고친다.
 * 다른 문서·config.json 은 그대로 두고, 앱처럼 고친 줄이 든 파일만 다시 쓴다. 읽을 수 없는 파일이 있으면 고치지 않는다.
 */
export function planFix(files: Record<string, string>): FixPlan {
  const P = parseFiles(files);
  if (P.errors.length) return { blocked: true, count: 0, writes: {} };
  const fixed = new Set<string>();
  const txs = P.txs.map((t) => {
    if (!hasFakeTime(t)) return t;
    fixed.add(t.id);
    return { ...t, date: t.date!.slice(0, 10) };
  });
  if (!fixed.size) return { blocked: false, count: 0, writes: {} };
  const built = buildFiles({ config: P.config, txs }, files);
  const writes: Record<string, string> = {};
  for (const [p, text] of Object.entries(built)) if (p !== CONFIG_FILE && text !== files[p]) writes[p] = text;
  // 확인: 고친 내역은 날짜만, 나머지는 한 건도 바뀌거나 빠지지 않는다
  const after = parseFiles({ ...files, ...writes });
  const now = new Map(after.txs.map((t) => [t.id, t]));
  const ok = !after.errors.length && after.txs.length === P.txs.length && built[CONFIG_FILE] === files[CONFIG_FILE] &&
    P.txs.every((t) => same(now.get(t.id), fixed.has(t.id) ? { ...t, date: t.date!.slice(0, 10) } : t));
  if (!ok) throw new Error('고치면 다른 내역이 바뀌게 되어 고치지 않았습니다');
  return { blocked: false, count: fixed.size, writes };
}

/** 화면에 보일 최대 줄 수 (주의). 전부는 --json */
const MAX_WARN_LINES = 40;
/** 달별 합계를 보일 최근 달 수 */
const MONTHS = 6;

/** 같은 파일·같은 말의 문제를 한 줄로 묶는다: '파일 · 말 · id, id 외 N건' */
function grouped(list: Issue[]): string[] {
  const groups = new Map<string, { path: string; message: string; ids: string[] }>();
  for (const i of list) {
    const key = `${i.path ?? ''}\n${i.message}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { path: i.path ?? '', message: i.message, ids: [] }));
    if (i.id) g.ids.push(i.id);
  }
  return [...groups.values()].map((g) => {
    const ids = g.ids.length ? ` · ${g.ids.slice(0, 3).join(', ')}${g.ids.length > 3 ? ` 외 ${g.ids.length - 3}건` : ''}` : '';
    return `  ${g.path ? `${g.path} · ` : ''}${g.message}${ids}`;
  });
}

export interface FixInfo {
  /** --fix 로 실행했는지 */
  asked: boolean;
  /** 읽을 수 없는 파일이 있어 고치지 않았는지 */
  blocked: boolean;
  /** 가짜 시각 00:00 이 남은 내역 수 (--fix 로 고칠 수 있음) */
  fakeTime: number;
  /** --fix 로 고친 내역 수와 쓴 파일 */
  fixed: number;
  files: string[];
}

/** 금액이 평문이라 달별 합계에 들어간 감춘 내역의 달 'YYYY-MM' (금액까지 암호화한 감춘 내역은 금액이 없어 합계에 없다) */
export function hiddenMonths(txs: readonly Tx[]): Set<string> {
  return new Set(txs
    .filter((t) => t.hidden && typeof t.amount === 'number' && typeof t.date === 'string' && ['expense', 'income'].includes(txType(t)))
    .map((t) => String(t.date).slice(0, 7)));
}

/** 사람이 읽는 검사 결과 (한국어). hidden: 달별 합계에 감춘 내역이 들어간 달 (hiddenMonths) */
export function report(r: FilesReport, dataName: string, fix?: FixInfo, hidden?: ReadonlySet<string>): string {
  const s = r.summary, L: string[] = [];
  L.push(`데이터 검사: ${dataName}`);
  if (fix?.fixed) L.push(`고침: 엑셀에서 가져온 내역 ${num(fix.fixed)}건의 시각 00:00 을 지웠습니다 (${fix.files.join(', ')})`);
  else if (fix?.blocked) L.push('읽을 수 없는 파일이 있어 고치지 않았습니다 (--fix). 아래 오류를 먼저 고치세요');
  else if (fix?.asked) L.push('고칠 것이 없습니다 (--fix)');
  L.push(`  파일 ${s.files}개 · 내역 ${num(s.txs)}건${s.from ? ` (${s.from} ~ ${s.to})` : ''}${s.hidden ? ` · 감춘 내역 ${num(s.hidden)}건` : ''}`);
  if (r.errors.length) {
    L.push(`오류 ${r.errors.length}건 — 앱이 잘못 읽거나 계산에서 뺍니다. 고쳐 주세요:`);
    L.push(...grouped(r.errors));
  }
  if (r.warnings.length) {
    const lines = grouped(r.warnings);
    L.push(`주의 ${r.warnings.length}건:`);
    L.push(...lines.slice(0, MAX_WARN_LINES));
    if (lines.length > MAX_WARN_LINES) L.push(`  … 외 ${lines.length - MAX_WARN_LINES}가지 (전체는 --json)`);
  }
  if (fix?.fakeTime) L.push(`고칠 수 있음: 엑셀에서 가져온 내역 ${num(fix.fakeTime)}건에 가짜 시각 00:00 이 있습니다 (npm run data:check -- --fix 로 지웁니다)`);
  const months = s.months.slice(-MONTHS);
  if (months.length) {
    const withHidden = !!hidden && months.some((m) => hidden.has(m.ym));
    L.push(`최근 ${months.length}개월${withHidden ? ' (감춘 내역 포함)' : ''}:`);
    for (const m of months) L.push(`  ${m.ym}  지출 ${won(m.expense)} (${m.expenseCount}건) · 수입 ${won(m.income)} (${m.incomeCount}건)`);
  }
  L.push(r.errors.length ? `결과: 오류 ${r.errors.length}건, 주의 ${r.warnings.length}건` : `결과: 오류 없음${r.warnings.length ? ` (주의 ${r.warnings.length}건)` : ''}`);
  return L.join('\n');
}

/** 종료 코드: 0 오류 없음, 1 오류 있음, 2 사용법 오류·폴더를 읽을 수 없음·고치지 못함 */
export function main(argv: string[], env: Partial<Env> = {}): number {
  const { cwd = process.cwd(), log = console.log, error = console.error } = env;
  let values;
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: { data: { type: 'string', short: 'd' }, json: { type: 'boolean' }, fix: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
    values = parsed.values;
  } catch (e) {
    const { code } = e as { code?: string };
    const err = code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL'
      ? new Error('폴더는 --data 로 적어 주세요 (예: --data ../account-book-data)')
      : argError(e, { data: '--data 다음에 데이터 폴더를 적어 주세요' });
    error(`${err.message}\n\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    log(USAGE);
    return 0;
  }
  const name = values.data ?? 'data', dir = path.resolve(cwd, name);
  let files: Record<string, string>;
  try {
    if (!fs.statSync(dir).isDirectory()) throw new Error('폴더가 아닙니다');
    files = readDataFiles(dir);
  } catch (e) {
    error(`데이터 폴더를 읽을 수 없습니다: ${name} (${(e as Error).message})`);
    return 2;
  }
  if (!Object.keys(files).length) {
    error(`데이터 파일이 없습니다: ${name} (config.json 이나 tx/*.json 이 있는 폴더를 가리켜 주세요)`);
    return 2;
  }
  const fix: FixInfo = { asked: !!values.fix, blocked: false, fakeTime: 0, fixed: 0, files: [] };
  if (values.fix) {
    let plan: FixPlan;
    try {
      plan = planFix(files);
    } catch (e) {
      error((e as Error).message);
      return 2;
    }
    const paths = Object.keys(plan.writes);
    const exposed = unignored(env.repoRoot !== undefined ? env.repoRoot : repoRootOfTool(), paths.map((p) => path.join(dir, p)));
    if (exposed.length) {
      error(`이 공개 저장소 안의 .gitignore 되지 않은 곳이라 고치지 않습니다:\n${exposed.map((p) => '  ' + p).join('\n')}`);
      return 2;
    }
    for (const p of paths) {
      try {
        writeAtomic(path.join(dir, p), plan.writes[p]);
      } catch (e) {
        error(`쓰지 못했습니다: ${path.join(name, p)} (${(e as Error).message}). 다시 실행하면 남은 것을 고칩니다.`);
        return 2;
      }
    }
    files = { ...files, ...plan.writes };
    Object.assign(fix, { blocked: plan.blocked, fixed: plan.count, files: paths });
  }
  const P = parseFiles(files);
  fix.fakeTime = P.txs.filter(hasFakeTime).length;
  const r = validateFiles(files);
  log(values.json ? JSON.stringify({ ...r, fix }, null, 2) : report(r, name, fix, hiddenMonths(P.txs)));
  return r.errors.length ? 1 : 0;
}

// npm run data:check (tools/run.mjs) 로 실행할 때만 돈다. 테스트에서 불러올 때는 돌지 않는다.
if (isEntry(import.meta.filename)) process.exitCode = main(process.argv.slice(2));
