#!/usr/bin/env node
// TypeScript 도구 실행기: Vite 의 모듈 실행기로 .ts 파일을 그대로 불러온다 (Node 버전과 무관).
// 사용법: node tools/run.mjs tools/write_data.ts <인자…>
import path from 'node:path';
import { runnerImport } from 'vite';

const [file, ...args] = process.argv.slice(2);
if (!file) {
  console.error('사용법: node tools/run.mjs <스크립트.ts> [인자…]');
  process.exit(1);
}
process.argv = [process.argv[0], file, ...args];
await runnerImport(path.resolve(file), { configFile: false, logLevel: 'error' });
