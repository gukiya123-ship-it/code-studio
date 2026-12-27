# Code Studio

폰에서 GitHub 저장소를 읽고, 고치고, 커밋하고, GitHub Actions 빌드·에러 로그·아티팩트(APK) 다운로드까지 하는 AI 코딩 PWA(설치형 웹앱)예요.

- 라이브: https://gukiya123-ship-it.github.io/code-studio/
- 순수 검정/다크 모드 · 390×844 모바일 기준 · 오프라인 캐시(PWA) · 자동 업데이트(버전 시트)

## 기능

1. **API 프리셋** (키는 브라우저 `localStorage`에만 저장, 저장소에 비밀값 0)
   - `Venice` — `https://api.venice.ai/api/v1`
     - 1순위(기본): `deepseek-v4-1-flash-1214-unrestricted`
     - 추천 2순위: `obliteratus-kimi-k3-1-pro`
     - 그 외: `glm-5-3-flash-uncensored`, `abliteration-abliterated-model-large-v2`
     - Venice 요청 옵션: `venice_parameters.include_venice_system_prompt: false`(기본 켜짐 — 매 요청 약 1,500토큰 기본 시스템 프롬프트 끄기), `max_tokens: 16384`(추론 토큰 포함, 수정 가능)
   - `UnoRouter` — `https://api.unorouter.com/v1` (`gpt-6.3-astra`, `gpt-6.2-sol`)
   - `APIMaster` — `https://apimaster.ai/v1` (`gpt-6.3-astra`, `gpt-6.2-sol`)
   - `Custom` — Base URL·모델 ID 직접 입력
2. **GitHub 연동** (Personal Access Token은 `localStorage`에만 저장)
   - 토큰 발급 바로가기: `https://github.com/settings/tokens/new?scopes=repo,workflow&description=code-studio`
   - AI 도구(function calling): `gh_list_repos`, `gh_list_files`, `gh_read_file`, `gh_write_file`, `gh_list_workflows`, `gh_get_run_logs`
     - 커밋 전 확인(diff) 토글 · 승인/취소 · 최대 8라운드 에이전트 루프 · 중간 중단
     - API 키·PAT·`sk-…`·개인키가 파일 내용에 있으면 커밋 차단
   - 직접 버튼: GitHub 시트의 파일 보기/편집 커밋, Actions 워크플로·실행 목록, 빌드 로그 요약, **아티팩트(APK 등) 다운로드**, **Release 페이지 바로가기**
3. **채팅** — 스트리밍 응답(SSE), Markdown/코드블록 복사, tool/diff 카드, 대화 히스토리 저장, 커스텀 시스템 프롬프트

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 마크업 |
| `styles.css` | 검정/다크 테마 |
| `presets.js` | 프리셋·기본 시스템 프롬프트·버전 |
| `markdown.js` | Markdown 렌더 + 줄 diff |
| `github.js` | GitHub REST API 클라이언트 |
| `app.js` | UI·저장소·스트리밍·에이전트 루프 |
| `sw.js` / `manifest.webmanifest` | PWA 캐시·오프라인·업데이트 |
| `icon-*.png` / `icon.svg` | 아이콘 |
| `tests/` | Playwright E2E + 로컬 목 LLM·GitHub 서버 (`python3 tests/e2e.py`) |

## 보안 원칙

- API 키·GitHub 토큰은 브라우저 `localStorage`의 `codeStudio.settings.v1`에만 저장되고 URL·DOM·히스토리 저장본·저장소 파일에는 남지 않아요.
- `gh_write_file`과 편집 커밋은 저장된 키/PAT, `ghp_…`·`github_pat_…`·`sk-…`·개인키 형태가 내용에 있으면 GitHub에 보내기 전에 차단해요.
- 공개 저장소에는 어떤 비밀값도 커밋하지 않아요.
