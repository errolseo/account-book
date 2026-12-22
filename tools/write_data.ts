#!/usr/bin/env node
// bundle.json({config, txs}) → 데이터 저장소 파일(config.json, tx/연도.json)을 앱과 같은 형식으로 쓴다.
// 사용법: npm run data:write -- import/bundle.json --out data [--force] [--allow-unignored]
// - 지우거나 바꾸지 않는다: config.json 은 앱의 가져오기처럼 합치고(model.ts unionConfig: 없는 분류·소분류·계좌·카드만 추가, 금고·설정 유지),
//   내역은 폴더에 없는 id 만 더한다. 이미 데이터가 있는 폴더에는 --force 가 있어야 쓴다.
// - 이 공개 저장소 안에서는 .gitignore 된 곳(data/, import/ 등)에만 쓴다.
// - 감춘 내역이 평문으로 들어 있으면 쓰지 않는다 (앱에서 암호화해 가져와야 함).
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseFiles, buildFiles, canonicalTx, normalizeConfig, serializeConfig, unionConfig, txType, CONFIG_FILE } from '../src/lib/model.ts';
import { clone, isObj, same, won } from '../src/lib/util.ts';
import type { Config, Tx, Vault } from '../src/lib/types.ts';
import { readDataFiles, writeAtomic, repoRootOfTool, unignored, isEntry, argError } from './files.ts';

const USAGE = `사용법: npm run data:write -- <bundle.json> --out <폴더> [--force] [--allow-unignored]
  --out <폴더>         데이터 저장소 폴더 (예: data). 두 번째 인자로 적어도 됩니다.
  --force              이미 데이터가 있는 폴더에도 씁니다. 이때도 지우거나 바꾸지 않고 새 내역만 더합니다.
  --allow-unignored    이 저장소 안의 .gitignore 되지 않은 폴더에도 씁니다 (커밋하면 개인 데이터가 공개됨).`;

export interface Env {
  cwd: string;
  /** 이 공개 저장소의 루트. null 이면 git 밖이라 검사하지 않는다 */
  repoRoot: string | null;
  log: (msg: string) => void;
  error: (msg: string) => void;
}
interface Cli { src: string; out: string; force: boolean; allowUnignored: boolean }

/** 종료 코드: 0 성공, 1 사용법·bundle 오류, 2 평문 감춘 내역, 3 안전을 위해 쓰지 않음 */
export function main(argv: string[], env: Partial<Env> = {}): number {
  const { cwd = process.cwd(), log = console.log, error = console.error } = env;
  let cli: Cli | null;
  try {
    cli = parseCli(argv);
  } catch (e) {
    error(`${(e as Error).message}\n\n${USAGE}`);
    return 1;
  }
  if (!cli) {
    log(USAGE);
    return 0;
  }
  const outDir = path.resolve(cwd, cli.out);
  const shown = (p: string) => path.join(cli.out, p);

  let list: unknown[], inCfg: Record<string, unknown> | null;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.resolve(cwd, cli.src), 'utf8'));
    const txs = Array.isArray(raw) ? raw : isObj(raw) ? raw.txs ?? raw.transactions : null;
    if (!Array.isArray(txs)) throw new Error('거래 목록(txs)이 없습니다');
    list = txs;
    inCfg = isObj(raw) && isObj(raw.config) ? raw.config : null;
  } catch (e) {
    error(`bundle 파일을 읽을 수 없습니다: ${cli.src} (${(e as Error).message})`);
    return 1;
  }
  const plainHidden = list.filter((t) => isObj(t) && t.hidden && !t.enc);
  if (plainHidden.length) {
    error(`평문 감춘 내역 ${plainHidden.length}건이 있어 중단합니다. 앱에서 암호를 설정한 뒤 가져오기로 넣으세요.`);
    return 2;
  }

  // 출력 폴더에 이미 있는 데이터: 읽지 못하는 파일이 있으면 덮어쓰지 않는다
  let existing: Record<string, string>;
  try {
    existing = readDataFiles(outDir);
  } catch (e) {
    error(`출력 폴더를 읽을 수 없습니다: ${cli.out} (${(e as Error).message})`);
    return 1;
  }
  const cur = parseFiles(existing);
  if (cur.errors.length) {
    error(`출력 폴더의 파일을 읽을 수 없어 쓰지 않습니다:\n${cur.errors.map((x) => `  ${shown(x.path)}: ${x.message}`).join('\n')}`);
    return 3;
  }

  // 설정: 폴더에 없으면 bundle 것, 있으면 합친다 (있는 값은 그대로)
  const hadConfig = CONFIG_FILE in existing;
  const merged = hadConfig && inCfg ? unionConfig(cur.config, inCfg) : null;
  const config: Config = merged ? merged.config : hadConfig ? clone(cur.config) : normalizeConfig(inCfg);
  const cfgAdded = merged?.added ?? [];
  const writeConfig = hadConfig ? cfgAdded.length > 0 : inCfg != null;

  // 내역: 폴더에 없는 id 만 더한다. 이미 있는 것은 폴더 쪽(앱에서 고친 내용)을 그대로 둔다
  const incoming = parseFiles({ 'tx/import.json': JSON.stringify(list) }).txs.map(canonicalTx);
  const have = new Map(cur.txs.map((t) => [t.id, t]));
  const added = incoming.filter((t) => !have.has(t.id));
  const differ = incoming.filter((t) => have.has(t.id) && !same(canonicalTx(have.get(t.id)!), t)).length;

  if (added.some((t) => t.hidden && t.enc)) {
    const mine = hadConfig ? cur.config.vault : undefined, theirs = inCfg?.vault as Vault | undefined;
    if (mine && theirs && mine.salt !== theirs.salt) {
      error('다른 암호로 암호화된 감춘 내역이 들어 있어 쓰지 않습니다 (bundle 과 config.json 의 vault 가 다름).');
      return 3;
    }
    if (!config.vault) {
      error('암호화된 감춘 내역을 풀 vault 설정이 bundle 에도 config.json 에도 없어 쓰지 않습니다.');
      return 3;
    }
  }

  // 앱과 같은 방법(buildFiles)으로 파일을 만들고, 새 내역이 들어가는 파일만 쓴다 (다른 파일은 손대지 않음)
  const built = buildFiles({ config, txs: [...cur.txs, ...added] }, existing);
  const addedById = new Map(added.map((t) => [t.id, t]));
  const writes = new Map<string, string>(), fresh = new Map<string, Tx[]>();
  if (writeConfig) writes.set(CONFIG_FILE, serializeConfig(config));
  for (const [p, text] of Object.entries(built)) {
    const docs = p === CONFIG_FILE ? [] : parseFiles({ [p]: text }).txs.flatMap((t) => addedById.get(t.id) ?? []);
    if (docs.length) {
      writes.set(p, text);
      fresh.set(p, docs);
    }
  }
  if (!writes.size) {
    log(`새로 쓸 내용이 없습니다 (bundle 의 ${incoming.length}건은 모두 이미 있습니다).`);
    return 0;
  }
  // 쓴 뒤의 폴더에 기존 내역과 새 내역이 빠짐없이 한 번씩 있어야 한다
  const after = parseFiles({ ...existing, ...Object.fromEntries(writes) });
  const expected = new Set([...cur.txs, ...added].map((t) => t.id));
  if (after.errors.length || after.txs.length !== expected.size || after.txs.some((t) => !expected.has(t.id)) ||
    after.warnings.length > cur.warnings.length) {
    error('확인해 보니 기존 내역이 빠지거나 겹치게 되어 쓰지 않습니다. 출력 폴더의 파일을 살펴봐 주세요.');
    return 3;
  }

  const exposed = unignored(env.repoRoot !== undefined ? env.repoRoot : repoRootOfTool(), [...writes.keys()].map((p) => path.join(outDir, p)));
  if (exposed.length && !cli.allowUnignored) {
    error(`이 공개 저장소 안의 .gitignore 되지 않은 곳이라 쓰지 않습니다 (커밋하면 개인 데이터가 공개됩니다):\n${exposed.map((p) => '  ' + p).join('\n')}\n` +
      '데이터 저장소 폴더(예: data/)에 쓰거나, 정말 여기에 쓰려면 --allow-unignored 를 붙이세요.');
    return 3;
  }
  const present = Object.keys(existing);
  if (present.length && !cli.force) {
    const txFiles = present.filter((p) => p !== CONFIG_FILE).length;
    error(`출력 폴더에 이미 데이터가 있습니다: ${cli.out} (${[hadConfig && CONFIG_FILE, txFiles && `tx 파일 ${txFiles}개`].filter(Boolean).join(', ')})\n` +
      '기존 내역과 설정은 그대로 두고 새 내역만 더하려면 --force 를 붙이세요.');
    return 3;
  }

  for (const [p, text] of writes) {
    try {
      writeAtomic(path.join(outDir, p), text);
    } catch (e) {
      error(`쓰지 못했습니다: ${shown(p)} (${(e as Error).message}). 다시 실행하면 이미 쓴 내역은 건너뜁니다.`);
      return 1;
    }
    if (p === CONFIG_FILE) {
      log(`✓ ${shown(p)}  ${hadConfig ? `추가: ${brief(cfgAdded)}` : '새로 만듦'}`);
      continue;
    }
    const docs = fresh.get(p)!;
    const spent = docs.filter((t) => txType(t) === 'expense').reduce((s, t) => s + (Number(t.amount) || 0), 0);
    log(`✓ ${shown(p)}  새 내역 ${docs.length}건 · 지출 ${won(spent)}`);
  }
  const kept = incoming.length - added.length;
  log(`새 내역 ${added.length}건을 썼습니다.` +
    (kept ? ` 이미 있던 ${kept}건은 그대로 두었습니다${differ ? ` (그중 ${differ}건은 bundle 과 내용이 다름)` : ''}.` : ''));
  return 0;
}

function parseCli(argv: string[]): Cli | null {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        out: { type: 'string', short: 'o' },
        force: { type: 'boolean' },
        'allow-unignored': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    throw argError(e, { out: '--out 다음에 출력 폴더를 적어 주세요' });
  }
  const { values: v, positionals: pos } = parsed;
  if (v.help) return null;
  const dash = pos.find((p) => p.startsWith('-'));
  if (dash) throw new Error(`'-' 로 시작하는 인자는 쓸 수 없습니다: ${dash}`);
  if (pos.length > 2) throw new Error(`인자가 너무 많습니다: ${pos.slice(2).join(' ')}`);
  const [src, outPos] = pos;
  if (!src) throw new Error('bundle.json 경로를 적어 주세요');
  if (outPos && v.out != null) throw new Error(`출력 폴더를 두 번 적었습니다: ${outPos}, --out ${v.out}`);
  const out = v.out ?? outPos;
  if (!out) throw new Error('출력 폴더를 적어 주세요 (예: --out data)');
  return { src, out, force: !!v.force, allowUnignored: !!v['allow-unignored'] };
}

const brief = (items: string[]) => (items.length > 8 ? `${items.slice(0, 8).join(', ')} 외 ${items.length - 8}개` : items.join(', '));

// npm run data:write (tools/run.mjs) 로 실행할 때만 돈다. 테스트에서 불러올 때는 돌지 않는다.
if (isEntry(import.meta.filename)) process.exitCode = main(process.argv.slice(2));
