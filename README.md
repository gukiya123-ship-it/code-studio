# Code Studio (v1.3.0)

폰에서 GitHub 저장소를 읽고, 고치고, 커밋하고, GitHub Actions 빌드·에러 로그·아티팩트(APK) 다운로드까지 하는 AI 코딩 PWA(설치형 웹앱)예요. v1.2.0부터 Venice **이미지 생성·편집**과 **영상 생성(견적 → 확인 → 폴링)**·**영상 업로드 프레임 인식**이, v1.3.0부터 **새 앱 원클릭 생성(PWA·APK)·인앱 미리보기·부분 수정(patch_file)·백업/복원·음성 받아쓰기·저장소 검색·Codespaces**가 들어 있어요.

- 라이브: https://gukiya123-ship-it.github.io/code-studio/
- 순수 검정/다크 모드 · 390×844 모바일 기준 · 오프라인 캐시(PWA) · 자동 업데이트(버전 시트)

## v1.3.0 추가 기능

- **새 앱 만들기 (PWA / 안드로이드 APK 템플릿)** — GitHub 시트 › `＋ 새 앱 만들기`: 이름·공개/비공개·유형(PWA 웹앱 / 안드로이드 APK). `POST /user/repos`로 저장소를 만들고 기본 파일을 한 번에 커밋해요.
  - **PWA 템플릿**: `index.html` · `styles.css` · `app.js` · `manifest.webmanifest`(상대경로 `./`) · `sw.js`(`skipWaiting()` + `clients.claim()`) · `icon.svg` · `README.md` · `.gitignore`. `app.js`에 **열면 자동 업데이트**(`load`·`visibilitychange` 때 `registration.update()`, `controllerchange` 때 1회 새로고침) 스니펫 기본 포함. 저장소를 만든 뒤 GitHub Pages 활성화(`POST /repos/{owner}/{repo}/pages`)를 시도하고, 실패해도 안내만 띄우고 계속해요.
  - **APK 템플릿**: 최소 Android WebView 프로젝트(`app/` · `settings.gradle.kts` · `build.gradle.kts` · `gradle.properties`) + `.github/workflows/build-apk-drive.yml`.
- **APK 고정 서명키 + Google Drive 자동 업로드 워크플로** — OpenPhoneUse와 같은 시크릿 이름 규약(`RELEASE_KEYSTORE_BASE64`, `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD`)을 재사용해요. 시크릿이 없으면 **debug 빌드로 대체**해서 빌드가 깨지지 않고, Google Drive 업로드(`google-github-actions/auth@v2` + Drive v3 multipart upload)는 시크릿 `GDRIVE_SA_JSON` + 변수 `GDRIVE_FOLDER_ID`가 둘 다 있을 때만 실행(`if: env.HAS_GDRIVE == 'true'`)하고 없으면 안내만 남기고 건너뛰어요. 기존 저장소에는 GitHub 시트 › `워크플로 추가`로 같은 템플릿을 커밋해요.
- **Pages 상태 확인 + 라이브 열기** — GitHub 시트 › `Pages 상태 확인`: `GET /repos/{owner}/{repo}/pages`로 상태를 읽고 라이브 URL에 실제로 요청해 HTTP 응답까지 보여 준 뒤 **`라이브 열기 ↗`** 링크를 띄워요. **`Codespaces 열기 ↗`** 버튼은 `https://codespaces.new/{owner}/{repo}`로 연결돼요.
- **인앱 즉시 미리보기 (iframe 샌드박스)** — GitHub 시트 › `▶ 미리보기`: 현재 저장소의 `index.html`을 불러와 상대경로 `styles.css`·`app.js`를 합친 `srcdoc`을 **`sandbox="allow-scripts"`** iframe에 바로 띄워요. 배포 전에도 즉시 확인 가능(닫기·새로고침 버튼). 매니페스트·아이콘 링크는 빼고 서비스 워커 등록은 조용한 스텁으로 막아 오류 없이 돌아가요.
- **부분 수정 `patch_file(path, old_text, new_text)` + Diff** — 파일 전체를 덮어쓰지 않고 `old_text`와 정확히 일치하는 곳이 파일 전체에서 딱 1곳일 때만 `new_text`로 치환해 커밋해요(0곳·여러 곳이면 오류 카드로 모델에 되돌려 줌). `gh_write_file`·`patch_file` 승인 카드와 커밋 전 확인, 도구 카드 모두 빨강(`−`)/초록(`+`) 라인 Diff를 보여 줘요.
- **대형 코드베이스 도구** — `search_repo(query)`: 저장소 파일 트리(`git/trees?recursive=1`)에서 경로·내용을 검색해 줄 번호와 앞뒤 1줄 스니펫을 돌려줌. `read_file_range(path, start_line, end_line)`: 줄 범위만 발췌(한 번에 최대 400줄, 줄 번호 붙임).
- **대화·메모·프롬프트 백업 / 복원 (JSON)** — 설정 › `백업 · 복원`: `sessions` · `projects` · `systemPrompt` · `preset/model` · (옵션) `usage`만 JSON으로 내보내고 불러와요. **API 키·GitHub PAT는 내보낼 때도 빠지고(설정 키·토큰 패턴은 `[REDACTED]`), 불러올 때도 읽지 않아 기존 키를 그대로 보존**해요.
- **음성 받아쓰기 (ko-KR)** — 입력창 마이크 버튼(`SpeechRecognition`/`webkitSpeechRecognition`, `lang='ko-KR'`, 중간 결과 반영). 미지원 브라우저에서는 안내 토스트만 띄워요.
- **기존 기능·저장 구조 유지** — `localStorage` 키(`codeStudio.settings.v1`, `sessions.v1`, `usage.v1`, `projects.v1`) 구조는 v1.2.0과 하위호환이라 업데이트해도 키가 날아가지 않아요.

## v1.2.0 추가 기능 — Venice 미디어 (Private 모델만)

- **모델 목록**: `GET /models?type=image`(55개 중 `privacy:"private"` 11개), `?type=inpaint`(편집, private 4개), `?type=video`(199개 중 private 23개 → 텍스트→영상/이미지→영상 15개 큐레이션)만 고정. `flux-3-1-image-fast`·`pixverse-v7`·`muse-video-2`·`kling-v4-5-preview` 같은 Anonymized(외부 중계) 모델은 목록에서 제외.
- **이미지 생성** (`POST /image/generate`): 모델·비율(픽셀 모델이면 16:9 → 1280×720 등 1280 이내)·해상도 티어(1K/2K)·네거티브 프롬프트·`safe_mode:false`(블러 해제, 기본 ON). 결과 저장/다운로드 + “편집으로 보내기”. 비용은 모델별 실측 단가($0.01~$0.09)로 오늘 비용에 누적.
- **이미지 편집** (`POST /image/edit`): 사진 1장 + 수정 지시문 → 원본 이미지 바이트(png/jpeg/webp). Private 편집 모델 4개(기본 `qwen-edit-uncensored`, $0.04/편집).
- **영상 생성** (`POST /video/quote` → 확인 → `POST /video/queue` → `POST /video/retrieve` 폴링): 1) 무료 견적으로 예상 비용 표시(차감 없음) → 2) “이 가격으로 생성 ($x)” 버튼을 눌러야만 큐에 넣고 비용 누적 → 3) 2초 간격 폴링(중단 버튼) → MP4/WebM 미리보기·저장. 조건을 바꿔면 견적은 자동으로 무효화됨. 일일 비용 한도에 도달하면 미디어 생성도 차단됨.
- **영상 업로드 인식**: 채팅 첨부(📎)에서 MP4/MOV/WebM을 고르면 `<video>`+`<canvas>`로 핵심 프레임 4~8장(기본 6장, 960px JPEG)을 추출해 `image_url` 다중 이미지로 비전 모델에 전송. 사진 최대 4장 + 영상 프레임 합쳐 최대 10장.
- **API 키**: Venice 프리셋의 API 키 칸(`localStorage`)을 그대로 써요. 고급 설정에서 미디어 API 주소만 바꿀 수 있어요(기본 `https://api.venice.ai/api/v1`).

### v1.2.0 모델 표 (2026-12-27 실측)

| 종류 | 모델 ID | 이름 | privacy | 가격(API 값) |
|---|---|---|---|---|
| 이미지 | `chroma` | Chroma | private · 무검열 | $0.01 |
| 이미지 | `wai-Illustrious` | Anime (WAI) | private · 무검열 | $0.01 |
| 이미지 | `lustify-v8` | Lustify v8 | private · 가장 무검열 | $0.01 |
| 이미지 | `lustify-v7` / `lustify-sdxl` | Lustify v7 / SDXL | private · 무검열 | $0.01 |
| 이미지 | `z-image-turbo` | Z-Image Turbo | private · 빠름 | $0.01 |
| 이미지 | `venice-sd35` | Venice SD35 | private | $0.01 |
| 이미지 | `krea-2-turbo` | Krea 2 Turbo | private · 무검열 | $0.04(1K) |
| 이미지 | `grok-imagine-image` | Grok Imagine | private | $0.03(1K) |
| 이미지 | `hunyuan-image-v3` | Hunyuan Image 3.0 | private · 무검열 | $0.09 |
| 이미지 | `grok-imagine-image-2-0` | Grok Imagine 2.0 | private | $0.07(1K) |
| 편집 | `qwen-edit-uncensored` | Qwen Edit Uncensored | private · 무검열 | $0.04/편집 |
| 편집 | `firered-image-edit` | FireRed | private | $0.04/편집 |
| 편집 | `grok-imagine-edit` / `grok-imagine-image-2-0-edit` | Grok Imagine / 2.0 | private | $0.03 / $0.07(1K) |
| 영상 | `longcat-distilled-text-to-video` / `-image-to-video` | Longcat Distilled | private · 무검열 | $0.09 / 5s·720p |
| 영상 | `minimax-h3-max-turbo-text-to-video` / `-image-to-video` | MiniMax H3 Max Turbo | private · 무검열 | $0.15 / 5s·480P·audio |
| 영상 | `minimax-h3-max-text-to-video` / `-image-to-video` | MiniMax H3 Max | private · 무검열 | $0.30 / 5s·480P·audio |
| 영상 | `longcat-text-to-video` / `longcat-image-to-video` | Longcat | private · 무검열 | $0.25 / 5s·720p |
| 영상 | `grok-imagine-1-5-lite-text-to-video` / `-image-to-video` | Grok Imagine 1.5 Lite | private | $0.02 / $0.04 (1s·480p) |
| 영상 | `grok-imagine-1-5-*-private` | Grok Imagine 1.5 | private | $0.09 / $0.10 (1s·480p) |
| 영상 | `ovi-image-to-video` | Ovi | private · 무검열 | $0.22 / 5s·audio |
| 영상 | `flux-3-max-text-to-video` / `-image-to-video` | Flux 3 Max | private | $1.28 / 5s·720p·audio |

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
   - AI 도구(function calling): `gh_list_repos`, `gh_list_files`, `gh_read_file`, `gh_write_file`, `gh_list_workflows`, `gh_get_run_logs`, `search_repo`, `read_file_range`, `patch_file`
     - 커밋 전 확인(diff) 토글 · 승인/취소 · 최대 8라운드 에이전트 루프 · 중간 중단
     - API 키·PAT·`sk-…`·개인키가 파일 내용에 있으면 커밋 차단(`patch_file`은 바뀐 최종 내용 기준)
   - 직접 버튼: GitHub 시트의 파일 보기/편집 커밋, Actions 워크플로·실행 목록, 빌드 로그 요약, **아티팩트(APK 등) 다운로드**, **Release 페이지 바로가기**, **새 앱 만들기·미리보기·Pages 상태 확인·워크플로 추가·Codespaces 열기**
3. **채팅** — 스트리밍 응답(SSE), Markdown/코드블록 복사, tool/diff 카드, 대화 히스토리 저장, 커스텀 시스템 프롬프트

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 마크업 |
| `styles.css` | 검정/다크 테마 |
| `presets.js` | 프리셋·기본 시스템 프롬프트·버전 |
| `markdown.js` | Markdown 렌더 + 줄 diff |
| `templates.js` | v1.3.0 새 앱 템플릿(PWA · APK · APK+Drive 워크플로) |
| `github.js` | GitHub REST API 클라이언트(저장소 생성 · Pages · 트리 검색 · 줄 범위 · 부분 수정 치환) |
| `app.js` | UI·저장소·스트리밍·에이전트 루프 |
| `sw.js` / `manifest.webmanifest` | PWA 캐시·오프라인·업데이트 |
| `icon-*.png` / `icon.svg` | 아이콘 |
| `tests/` | Playwright E2E + 로컬 목 LLM·GitHub 서버 (`python3 tests/e2e.py`) |

## 보안 원칙

- API 키·GitHub 토큰은 브라우저 `localStorage`의 `codeStudio.settings.v1`에만 저장되고 URL·DOM·히스토리 저장본·저장소 파일에는 남지 않아요.
- `gh_write_file`과 편집 커밋은 저장된 키/PAT, `ghp_…`·`github_pat_…`·`sk-…`·개인키 형태가 내용에 있으면 GitHub에 보내기 전에 차단해요.
- 공개 저장소에는 어떤 비밀값도 커밋하지 않아요.
