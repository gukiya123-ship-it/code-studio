# Code Studio (v1.1.0)

폰에서 GitHub 저장소를 읽고, 고치고, 커밋하고, GitHub Actions 빌드·에러 로그·아티팩트(APK) 다운로드까지 하는 AI 코딩 PWA(설치형 웹앱)예요.

- 라이브: https://gukiya123-ship-it.github.io/code-studio/
- 순수 검정/다크 모드 · 390×844 모바일 기준 · 오프라인 캐시(PWA) · 자동 업데이트(버전 시트)

## v1.1.0 추가 기능

- **사진 첨부 (비전)** — 입력창 왼쪽 📎 버튼: 최대 4장, 1280px 이내로 리사이즈(JPEG)해 `image_url` data URL로 전송. `deepseek-v4-1-flash-1214-unrestricted` / `obliteratus-kimi-k3-1-pro`(둘 다 비전)로 UI 캡처를 보내 “여기 버튼 고쳐줘” 가능.
- **이전 버전 원클릭 복원(롤백)** — GitHub 시트 › 파일 › `커밋 기록 · 복원`: 최근 커밋 목록에서 “이 시점으로 복원” → 확인 1회 → 예전 커밋과 같은 tree로 새 복원 커밋을 만들고 브랜치를 옮김(기록 보존).
- **자동 오류 수정 루프** — Actions 탭/로그 모달의 실패 실행에 “실패 로그 읽고 자동 수정” 버튼(설정 토글, 기본 ON): 실패 로그 요약 → 수정안 커밋(커밋 전 확인 토글을 따름) → 새 빌드 폴링(최대 3회 시도, ■ 중단 버튼).
- **Venice `Auto` 모델 자동 전환** — 일반/간단한 수정·파일 읽기는 `deepseek-v4-1-flash-1214-unrestricted`, 실패 재시도·복잡한 다중 파일 설계(또는 3라운드 이상·도구 오류)는 `obliteratus-kimi-k3-1-pro`로 자동 승격. 수동 전환 항상 가능.
- **비용 추정 표시 + 일일 상한** — 응답 `usage` 토큰 × 모델별 추정 단가로 오늘/누적/이 대화 비용을 표시(하단바·설정). 일일 한도(기본 `$0.50`)의 80%에서 경고, 100% 도달 시 새 요청 차단.
- **프로젝트별 대화/맥락 기억** — 저장소별로 대화에 `repo`를 붙여 히스토리에 라벨·필터(“이 저장소”), GitHub 시트의 `프로젝트 메모`는 저장소별로 localStorage에 저장돼 시스템 프롬프트에 함께 들어감.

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
