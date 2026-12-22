import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 배포본에만 CSP 를 넣는다. 개발 서버는 HMR 때문에 인라인 스크립트와 웹소켓이 필요하다.
// 토큰이 있는 페이지라 외부 스크립트를 막고, 통신은 api.github.com (데이터 저장소)으로만 허용한다.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' https://api.github.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "manifest-src 'self'",
].join('; ');

function csp(): Plugin {
  return {
    name: 'csp-meta',
    apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
  };
}

export default defineConfig({
  // GitHub Pages 의 프로젝트 주소(/저장소이름/)에서도 열리도록 상대 경로로 빌드
  base: './',
  plugins: [react(), tailwindcss(), csp()],
  server: { port: 5174, strictPort: false },
  build: {
    rolldownOptions: {
      output: {
        // 자주 안 바뀌는 라이브러리는 따로 묶어 배포 후에도 브라우저 캐시를 쓰게
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 20 },
            { name: 'base-ui', test: /node_modules[\\/]@(base-ui|floating-ui)[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
