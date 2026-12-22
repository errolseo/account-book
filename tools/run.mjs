#!/usr/bin/env node
// TypeScript 도구 실행기: Vite 의 모듈 실행기로 .ts 파일을 그대로 불러온다 (Node 버전과 무관).
// 사용법: node tools/run.mjs tools/write_data.ts <인자…>
import path from 'node:path';

// 데이터의 날짜는 한국 시간(src/lib/util.ts 의 DATA_TZ)이다. TZ 가 없거나 비어 있으면 서버·CI(UTC)에서도
// 브라우저와 같은 '오늘'·시각이 나오도록 Asia/Seoul 로 돌린다. 어떤 Date 보다 먼저 정해야 하므로 vite 는 그 뒤에 부른다.
process.env.TZ ||= 'Asia/Seoul';
const { runnerImport } = await import('vite');

const [file, ...args] = process.argv.slice(2);
if (!file) {
  console.error('사용법: node tools/run.mjs <스크립트.ts> [인자…]');
  process.exit(1);
}
process.argv = [process.argv[0], file, ...args];
await runnerImport(path.resolve(file), { configFile: false, logLevel: 'error' });
