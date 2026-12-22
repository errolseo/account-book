// 도구 공통: 데이터 폴더 읽기·쓰기와 공개 저장소 보호 (write_data.ts, check_data.ts)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDataPath, CONFIG_FILE } from '../src/lib/model.ts';

/** 폴더 안의 데이터 파일 { 'config.json' | 'tx/….json': 텍스트 } (앱이 읽는 파일만) */
export function readDataFiles(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const cfg = path.join(dir, CONFIG_FILE), txDir = path.join(dir, 'tx');
  if (fs.existsSync(cfg)) files[CONFIG_FILE] = fs.readFileSync(cfg, 'utf8');
  if (!fs.existsSync(txDir)) return files;
  for (const rel of fs.readdirSync(txDir, { recursive: true, encoding: 'utf8' })) {
    const p = 'tx/' + rel.split(path.sep).join('/'), full = path.join(txDir, rel);
    if (isDataPath(p) && fs.statSync(full).isFile()) files[p] = fs.readFileSync(full, 'utf8');
  }
  return files;
}

/** 임시 파일에 쓴 뒤 바꿔 끼운다: 도중에 멈춰도 반쯤 쓴 파일이 남지 않는다 (파일마다 온전함) */
export function writeAtomic(full: string, text: string) {
  const tmp = `${full}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, full);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 임시 파일을 만들지도 못했다 */ }
    throw e;
  }
}

/** 이 도구가 들어 있는 (공개) 저장소의 루트. git 밖이면 null */
export function repoRootOfTool(): string | null {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: import.meta.dirname, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** files 중 root 저장소 안에 있으면서 .gitignore 되지 않은 것 (저장소 기준 경로). 확인하지 못하면 모두 */
export function unignored(root: string | null, files: string[]): string[] {
  if (!root) return [];
  const base = fs.realpathSync(root);
  const rel = files.map((f) => path.relative(base, realPath(f)))
    .filter((r) => r && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r))
    .map((r) => r.split(path.sep).join('/'));
  if (!rel.length) return [];
  const r = spawnSync('git', ['check-ignore', '-z', '--stdin'], { cwd: base, input: rel.join('\0'), encoding: 'utf8' });
  if (r.status !== 0 && r.status !== 1) return rel;
  const ignored = new Set(r.stdout.split('\0'));
  return rel.filter((p) => !ignored.has(p));
}

/** 아직 없는 경로도 있는 조상 폴더까지는 심볼릭 링크를 풀어 실제 위치로 */
function realPath(p: string): string {
  const rest: string[] = [];
  let dir = path.resolve(p);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) {
    rest.unshift(path.basename(dir));
    dir = path.dirname(dir);
  }
  return path.join(fs.realpathSync(dir), ...rest);
}

/** 이 파일이 실행 진입점인지 (npm run … → tools/run.mjs 로 실행할 때만 true, 테스트에서 불러올 때는 false) */
export function isEntry(file: string) {
  try {
    return fs.realpathSync(process.argv[1] ?? '') === fs.realpathSync(file);
  } catch {
    return false;
  }
}

/** parseArgs 오류 → 한국어. missing: 값이 필요한 옵션 이름 → 값을 빠뜨렸을 때 보일 말 */
export function argError(e: unknown, missing: Record<string, string>): Error {
  const { code, message } = e as Error & { code?: string };
  const opt = /'([^']+)'/.exec(message)?.[1] ?? '';
  if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') return new Error(`알 수 없는 옵션입니다: ${opt}`);
  const name = Object.keys(missing).find((o) => new RegExp(`--${o}\\b`).test(opt));
  if (name) return new Error(missing[name]);
  if (/does not take an argument/.test(message)) return new Error(`${opt} 에는 값을 붙이지 않습니다`);
  return new Error(`옵션을 읽을 수 없습니다: ${message}`);
}
