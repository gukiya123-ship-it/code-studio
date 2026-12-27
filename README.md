# Code Studio (v1.3.4)

폰에서 GitHub 저장소를 읽고, 고치고, 커밋하고, GitHub Actions 빌드·에러 로그·아티팩트(APK) 다운로드까지 하는 AI 코딩 PWA(설치형 웹앱)예요. v1.2.0부터 Venice **이미지 생성·편집**과 **영상 생성(견적 → 확인 → 폴링)**·**영상 업로드 프레임 인식**이, v1.3.0부터 **새 앱 원클릭 생성(PWA·APK)·인앱 미리보기·부분 수정(patch_file)·백업/복원·음성 받아쓰기·저장소 검색·Codespaces**가, v1.3.1부터 **라운드 무제한(기본)·작업 중 추가 지시(스티어링)·답변 강화·작업 기록 접기·반복 탐색 방지·patch_file 매칭 보강**이, v1.3.2부터 **추론 강도(reasoning_effort) 조절·temperature·생각 과정 접힘 표시·잘림 감지+이어서 쓰기·일시 오류 자동 재시도·stream_options usage 수집·다시 생성/질문 수정/대화 검색·입력 임시저장·파일 삭제 도구·GitHub 호출 한도 안내·오프라인 배너**가 들어 있어요. v1.3.3부터 **여러 파일 단일 커밋(gh_commit_files)·작업 전 자동 체크포인트 + 1탭 복원·브랜치/PR 도구(gh_create_branch·gh_create_pr·gh_list_prs)·슬래시 퀵 명령(/fix /diff /review /test /deploy /undo)·컨텍스트 파일 핀 고정(📌)·저장소별 자동 모델/추론 강도 매핑·Actions 실패 1탭 바로 고치기 배너 + 완료 진동/알림·평문 URL 자동 링크화**가 들어 있어요. v1.3.4부터 **전역 메모리(기억해 줘: 자동 저장)·대화 Markdown 내보내기/공유·답변 읽어주기(ko-KR TTS)·고급 샘플링 파라미터(top_p·penalty·seed)·라이트/다크 테마·GitHub 파일명 검색 + Actions ↻ 재실행·코드 블록 ▶ 실행 샌드박스·프롬프트 스니펫 보관함 + 음성 받아쓰기 후 자동 전송**이 들어 있고, **커밋 전 확인 기본 OFF(확인 없이 바로 커밋·1회 자동 전환)**·**일일 비용 한도 기본 $5.00(0.5→5.0 1회 자동 상향)**로 바뀌었어요.

- 라이브: https://gukiya123-ship-it.github.io/code-studio/
- 다크(순수 검정 #000000 기본) / 라이트 테마 전환 · 390×844 모바일 기준 · 오프라인 캐시(PWA) · 자동 업데이트(버전 시트)

## v1.3.4 추가 기능

- **전역 메모리 (`기억해 줘: …` / `기억해줘: …`)** — 채팅에서 `기억해 줘: 내용` 으로 보내면 짧은 토스트(`메모리에 저장했어요`)와 함께 `settings.memories`에 저장돼요(최대 **50개** · 같은 내용은 **중복 제거** · `기억해 줘:` 콜론이 없으면 저장 안 함). 설정 › **전역 메모리**에서 `메모리 사용` 토글(기본 ON) · 목록 보기 · 개별 삭제(✕) · 수동 추가를 할 수 있어요. 토글이 ON이고 메모리가 **1개 이상일 때만** 전송 시 시스템 프롬프트에 `[전역 메모리 · N개]` 블록으로 자동 첨부돼요(0개면 미첨부). 백업/복원 포함.
- **대화 Markdown 내보내기 / 공유** — 대화 목록 드로어의 각 세션 **`⋯`** 메뉴 → **`⬇ Markdown 내보내기`** 로 사용자/어시스턴트 대화를 깔끔한 `.md` 파일(`code-studio-chat-YYYYMMDD-HHMM.md`, `Blob` + `<a download>`)로 저장해요. `도구 요약 포함` 체크(기본 ON)로 `gh_read_file`·`gh_write_file` 같은 도구 호출/결과 요약(`### 🔧 도구`)을 넣거나 뺄 수 있고, `navigator.share`를 지원하는 모바일 브라우저에서는 **`공유`** 버튼도 함께 보여요.
- **답변 읽어주기 (ko-KR TTS)** — 어시스턴트 답변 카드 액션 줄의 **`🔊 듣기`** / **`⏹ 멈춤`** 버튼으로 `window.speechSynthesis`(`ko-KR`)로 답변을 읽어줘요. 마크다운 기호·백틱·링크·코드 블록은 간략히 정리(`코드 블록 생략`)한 뒤 낭독하고, 낭독이 끝나면 버튼이 자동으로 `🔊 듣기`로 돌아와요. 미지원 환경에서는 안내 토스트를 띄워요.
- **고급 샘플링 파라미터 (접힘 `<details>고급 파라미터</details>`)** — 설정 › `temperature` 아래 접힌 섹션에서 `top_p`(0.1~1.0) · `frequency_penalty`(-2.0~2.0) · `presence_penalty`(-2.0~2.0) · `seed`(정수)를 입력해요. **기본값/빈 칸이면 요청 바디에 미전송**하고 입력된 값만 `body`에 포함하며, 범위 밖/정수가 아닌 값은 무시(미전송)돼요. 백업/복원 포함.
- **라이트 / 다크 테마** — 설정 › **화면 테마**에서 `다크 (기본)` / `라이트` 칩으로 전환해요(`document.documentElement.dataset.theme = 'light'|'dark'`, `theme-color`·`color-scheme` 메타도 함께 변경). 기본은 기존 순수 블랙 `#000000` 다크를 그대로 유지하고, 라이트 모드에서도 텍스트·배경·버튼·코드·diff 대비를 4.5:1 이상으로 유지해요. 선택은 저장돼 새로고침 후에도 유지돼요.
- **GitHub 파일 트리 빠른 검색 + Actions 원클릭 재실행** — GitHub 파일 탐색 시트 상단 **`파일 이름 검색`** 입력창에 입력하면 파일명·경로를 실시간(대소문자 무시)으로 필터하고 `검색 N / M개` 카운트를 보여줘요(폴더 이동 시 검색어 초기화). Actions 실행 카드마다 **`↻ 재실행`** 버튼이 있어 탭하면 `POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun`을 보내고, 이어서 `listRuns`로 실행 상태를 폴링(완료 시 토스트·목록 갱신)해요.
- **채팅 코드 블록 즉시 실행 샌드박스 (`▶ 실행`)** — `html`/`htm`/`svg`(및 단독 `css`/`js` 참고) 코드 블록 헤더의 복사 버튼 옆 **`▶ 실행`** 버튼을 탭하면 인앱 모달의 `sandbox="allow-scripts"` `iframe`(`srcdoc`)으로 즉시 미리보기 렌더돼요. 이 페이지와 격리(allow-same-origin 없음)되고, 닫기 버튼을 누르면 `srcdoc`을 비워 스크립트를 안전하게 종료해요.
- **프롬프트 스니펫 보관함 + 음성 받아쓰기 후 자동 전송** — 설정 › **프롬프트 스니펫**에서 자주 쓰는 긴 지시문을 이름과 함께 저장/삭제(최대 20개)하고, 슬래시 **`/`** 팔레트 하단 **`내 스니펫`**에서 한 탭으로 입력창에 넣어요. 설정 › **음성 받아쓰기 후 자동 전송** 토글(기본 OFF)을 켜면 기존 `ko-KR` 마이크 인식이 끝났을 때 받아쓴 내용을 바로 전송해요(빈 값·오류 종료는 제외).
- **커밋 전 확인 기본 OFF (1회 자동 전환)** — 이제 처음부터 `커밋 전 확인`이 **꺼진 상태(확인 없이 바로 커밋/삭제/멀티커밋)**예요. 예전에 `confirmWrite: true`로 저장돼 있던 사용자도 **한 번 자동으로 false로 전환**되고(`confirmWriteAutoOffV134: true`), 이후 설정에서 직접 다시 켜면 그 선택은 유지돼요. 토글을 켜면 기존 확인 카드(diff·승인/취소)가 그대로 동작해요.
- **일일 비용 한도 기본 $5.00 (0.5 → 5.0 1회 자동 상향)** — 기본 `dailyLimitUsd`가 `0.5` → **`5.0`**(Venice $5 충전액과 동일)으로 올라갔어요. 예전 기본값 `0.5`가 남아 있던 저장본은 **한 번 자동으로 5.0**으로 올라가고(`dailyLimitRaisedV134: true`), 사용자가 직접 다른 숫자를 넣은 경우는 그대로 유지돼요.
- **하위호환** — `localStorage` 키(`codeStudio.settings.v1`·`sessions.v1`·`usage.v1`·`projects.v1`)와 기존 API 키·PAT 유지. 새 값(`theme`, `sampling`, `memories`, `memoriesOn`, `snippets`, `voiceAutoSend`)은 `settings` 안의 선택 필드로만 들어가요.

## v1.3.3 추가 기능

- **멀티 파일 단일 커밋 `gh_commit_files({ repo?, branch?, message, files: [{ path, content?, delete? }] })`** — GitHub Git Data API(`GET ref → GET commit → POST blobs → POST tree → POST commit → PATCH ref`)로 여러 파일 생성·수정·삭제를 **단일 커밋**으로 묶어 푸시해요(Actions 빌드 여러 번 낭비 제거). `커밋 전 확인`이 켜져 있으면 변경 파일 목록(경로·수정/새 파일/삭제 pill·파일별 `+N −M`·미리보기 diff)을 한눈에 보여 주는 **단일 확인 카드**를 띄우고, 꺼져 있으면 바로 커밋해요. 비밀값이 든 파일이 하나라도 있으면 커밋을 막고, 실행 뒤 `turnCache` 초기화.
- **작업 전 자동 체크포인트 + 1탭 복원** — 한 턴에서 첫 쓰기/삭제/멀티 커밋 도구가 실행되기 직전에 현재 브랜치 HEAD SHA를 자동 기록해요(`checkpoint`: `{ id, repo, branch, sha, at, label }`, 도구 메타 `meta.checkpoint` + `session.checkpoints`). 해당 답변 카드 하단에 작은 **`↩ 작업 전으로 되돌리기`** 버튼을 띄우고, 탭 → 확인 박스 → `복원 실행` 시 기존 rollback 로직(`restoreCommit`: 대상 커밋 tree로 새 복원 커밋 + ref PATCH)으로 되돌려요(기록 보존). 한 번 되돌리면 버튼이 `↩ 작업 전으로 되돌림`으로 비활성.
- **브랜치 · PR 도구** — `gh_create_branch({ branch, fromBranch? })`(기준 브랜치 HEAD SHA에서 `POST /git/refs`), `gh_create_pr({ title, body?, head, base? })`(`POST /pulls` → 번호·링크), `gh_list_prs({ state? })`(open/closed/all 목록).
- **슬래시 퀵 명령 팔레트** — 입력창에 `/`로 시작하거나 입력창 옆 작은 **`/`** 버튼을 탭하면 6개 퀵 명령(**`/fix` · `/diff` · `/review` · `/test` · `/deploy` · `/undo`**) 팔레트가 떠요. 탭하면 입력창에 프롬프트가 깔끔히 채워지고 커서 포커스(자동 전송 안 함 — 확인 후 전송). 입력한 `/` 뒤 글자로 필터되고, **`/undo`**는 최근 체크포인트가 있으면 확인 박스를 바로 열어 주고 없으면 안내 토스트만 띄워요.
- **컨텍스트 파일 핀 고정 (📌 핀 파일 바구니)** — GitHub 파일 목록/미리보기의 각 파일 옆 **📌** 버튼으로 현재 저장소의 자주 보는 파일을 최대 **5개**까지 핀 고정해요(`projects[repo].pins`). 채팅 상단 접힘 바 **`📌 핀 파일 N개`**에서 경로·✕ 해제를 보고, 채팅을 보내면 핀된 파일 내용이 시스템 메시지에 자동 첨부돼요(각 파일 **앞부분 6,000자** 안전 절단 + **총합 20,000자** 상한, 초과 시 생략 안내 · 빈 핀이면 예전처럼 미첨부).
- **저장소별 자동 모델 · 추론 강도 매핑 (`repoProfiles`)** — GitHub 시트 › `저장소 기본 모델`에서 현재 프리셋·모델·추론 강도를 저장/해제해요. 저장소를 바꾸면 저장해 둔 기본값을 자동 적용하고 짧은 토스트(`저장소 기본: … 적용`)를 띄워요.
- **Actions 실패 1탭 `🔧 바로 고치기` 배너 + 완료 진동/알림** — Actions 실행이 `failure`로 확인되면 입력창 위에 실패 요약 배너(`❌ 빌드 실패 · run #N`)와 **`🔧 바로 고치기`** 버튼을 띄워요. 탭하면 실패 로그 요약을 가져와 AI에 수정 요청으로 자동 전송해요(배너 닫기 ✕). 완료(`success`/`failure`) 시 `navigator.vibrate(120)`을 호출하고, 브라우저 Notification 권한을 이미 허용한 경우에만 웹 알림을 보여요 — **권한 팝업은 설정 › `빌드 완료 알림 켜기` 버튼을 눌렀을 때만** 요청해요(강제 팝업 없음).
- **평문 URL 자동 링크화** — 모델 답변에 마크다운 링크 없이 나온 `https://…` 평문 URL도 폰에서 바로 탭할 수 있게 `<a href="…" target="_blank" rel="noopener noreferrer">`로 자동 변환해요(코드 블록·인라인 코드 안은 제외, `https?://`만 · 끝 문장부호는 링크 밖 · HTML 이스케이프로 XSS 방지).
- **입력창 플레이스홀더 세로 정렬 보정** — Android Chrome에서 `요청을 입력하세요`가 아래에서 잘려 보이지 않게 `#input`을 `box-sizing: border-box` · 고정 `24px` 줄높이 · `8px` 위아래 패딩 · `min-height: 40px`로 정렬했어요.
- **하위호환** — `localStorage` 키(`codeStudio.settings.v1`·`sessions.v1`·`usage.v1`·`projects.v1`)와 기존 API 키·PAT 유지. 새 값(`repoProfiles`, `pins`, `session.checkpoints`)은 기존 키 안에 선택 필드로만 들어가요.

## v1.3.2 추가 기능

- **추론 강도(`reasoning_effort`) 조절** — 설정 › 모델 아래와 상단 모델 시트(모델 이름 아래 `추론 · 높음 (high)`)에서 칩 한 탭으로 바꿔요. `settings.reasoningEffort`에 저장되고, 현재 프리셋·모델이 지원하는 값만 칩으로 보여 줘요(2026-12-27 실측).
  - `Venice` — `deepseek-v4-1-flash-1214-unrestricted`·`obliteratus-kimi-k3-1-pro`: `none`·`low`·`high`·`max` (기본 `high`) / `glm-5-3-flash-uncensored`·`abliteration-abliterated-model-large-v2`: `low`·`high`·`max` (`none` 미지원) / `Auto`: 두 모델 공통값 `none`·`low`·`high`·`max`
  - `UnoRouter`·`APIMaster` (`gpt-6.3-astra`·`gpt-6.2-sol`): `low`·`medium`·`high`·`xhigh` (`none`·`max`·`light` 미전송 — `light`는 400)
  - `Custom`: `기본값(미전송)`·`none`·`low`·`medium`·`high`·`xhigh`·`max` 전체
  - 선택값이 `default`(기본값)면 `body.reasoning_effort`를 보내지 않고, 모델을 바꿔 지원하지 않는 값이 되면 가장 가까운 허용값으로 자동 매핑해 화면에도 실제 적용값을 표시해요(예: deepseek `none` → glm `low`, Venice `max` → UnoRouter `xhigh`, 저장본의 `light` → `low`).
- **`temperature` 조절** — 설정 › `temperature`: 슬라이더(0.0~1.5) + 빠른 칩(`기본`, `코딩 0.2`, `균형 0.7`, `창작 1.0`). `기본값`이면 `body.temperature`를 보내지 않고, 숫자면 그대로 전송해요. 백업 내보내기/복원에 포함.
- **생각 과정 접힘 표시(`reasoning_content`)** — SSE `delta.reasoning_content`(비스트리밍 `message.reasoning_content`)를 본문과 분리해 답변 위 `<details class="thinking">`에 실시간 표시해요. 스트리밍 중엔 펼쳐 `생각 중…`, 완료되면 `생각 과정`으로 자동 접혀요. API 히스토리 재전송에는 `reasoning_content`를 넣지 않고(`role`·`content`·`tool_calls`만), 세션 저장·새로고침·백업/복원에도 안전하게 유지돼요.
- **`finish_reason === 'length'` 잘림 감지 + `이어서 쓰기`** — 응답이 max_tokens에서 잘리면 `응답이 max_tokens 한도에서 잘렸어요.` 안내와 `이어서 쓰기` 버튼을 띄워요. 누르면 `이전 응답이 중간에 잘렸어. 마지막 문장 바로 다음부터 중복 없이 이어서 써 줘.` 요청으로 이어 받아요.
- **일시 오류 자동 재시도** — 첫 본문/도구 호출 전 `HTTP 429 / 502 / 503`이면 지수 백오프(1초 → 2초)로 최대 2회 자동 재시도해요. 상태줄에 `일시 오류 재시도 중 (1/2)…` 표시, `■ 중단`을 누르면 즉시 취소.
- **스트리밍 사용량 수집(`stream_options`)** — 요청에 `stream_options: { include_usage: true }`를 넣고 마지막 빈 `choices: []` 청크의 `usage`까지 파싱해 비용·토큰 집계에 반영해요. 서버가 `stream_options` 미지원 `400`을 주면 그 파라미터만 빼고 1회 폴백 재시도해요.
- **채팅 편의 3종** — ① 마지막 assistant 답변(도구 흐름 이전 최종 답변 포함) 아래 `↻ 다시 생성`(같은 직전 질문으로 재생성) ② user 말풍선 `✎ 질문 수정`(편집 → 해당 지점 이후 메시지를 정리하고 수정된 내용으로 재전송) ③ 대화 목록 드로어 상단 `대화 검색`(제목·메시지 본문 실시간 필터).
- **작성 중 입력 자동 임시저장** — `#input` 입력을 디바운스(300ms)로 `localStorage` `cs.draft.v1`(`text`·`sessionId`·`updatedAt`)에 저장해요. 새로고침·재실행 시 자동 복원, 전송하면 삭제, 입력창을 비워도 삭제돼요(키·토큰 아님).
- **파일 삭제 도구 `gh_delete_file`** — `DELETE /repos/{owner}/{repo}/contents/{path}`(현재 SHA 조회 후 삭제, 히스토리 유지). `커밋 전 확인`이 켜져 있으면 빨간 `⚠ 삭제 전 확인` 카드(`삭제하기`/`취소`)를 띄우고, 꺼져 있으면 바로 삭제해요. 실행 뒤 `turnCache` 초기화.
- **GitHub API 호출 한도(`x-ratelimit`) 안내** — 응답 헤더 `x-ratelimit-limit/remaining/reset`을 읽어 추적하고, 설정 GitHub 섹션·GitHub 시트 상태줄에 남은 양·리셋 시각을 표시해요. 잔여 `≤ 100`이면 ⚠ 경고. `403/429` 한도 초과 시 “GitHub API 호출 한도 초과 — 약 N분 뒤 (리셋 시각 HH:MM)에 풀려요…”로 한국어 안내해요.
- **오프라인 상태 배너** — `online`/`offline` 이벤트를 감지해 상단 얇은 배너(`오프라인 상태예요. 연결되면 다시 보낼 수 있어요.`)를 띄우고 연결이 돌아오면 자동으로 숨겨요.
- **하위호환** — `localStorage` 키(`codeStudio.settings.v1`·`sessions.v1`·`usage.v1`·`projects.v1`)와 기존 API 키·PAT는 그대로 유지돼요. `settings.reasoningEffort`가 없는 예전 저장본은 프리셋 기본값(Venice·UnoRouter·APIMaster `high`, Custom `default`), `temperature`는 `default`(미전송)로 자동 처리해요.

## v1.3.1 추가 기능

- **도구 호출 라운드 한도 기본 ‘무제한’** — 기존 `MAX_ROUNDS = 8` 하드코딩을 제거하고 설정 › `도구 호출 라운드 한도`에 **무제한(기본·`0`)** · 8 · 15 · 25 · 50 칩을 추가했어요. 예전 설정(`settings.maxRounds` 필드 없음)은 자동으로 무제한으로 간주해 하위호환돼요. 폭주는 **일일 비용 한도**와 **■ 중단** 버튼이 그대로 막고, 유한 한도에 닿으면 안내 노트에 **계속하기** 버튼이 떠요(누르면 이어서, `"계속"` 메시지로도 가능).
- **작업 중 추가 지시 보내기 (스티어링)** — AI가 도구 호출·스트리밍 중이어도 입력창은 잠기지 않고, **■ 중단 옆 ↑ 버튼**으로 계속 보낼 수 있어요. 보낸 지시는 `추가 지시` 말풍선으로 바로 보이고 내부 큐(`state.pendingSteer`)에 쌓였다가 **현재 라운드/도구 호출이 끝나고 다음 라운드 API를 호출하기 직전** `messages`에 합쳐져 즉시 방향을 틀어요. 마무리(`finish_reason: stop`) 직전에 들어온 지시도 끊지 않고 다음 라운드로 이어서 처리하고, **■ 중단**을 누르면 큐와 실행이 함께 깔끔하게 멈춰요.
- **답변 강화 (말로 끝내기)** — 기본 시스템 프롬프트에 “도구 호출 전에 무엇을 확인·수정 중인지 한국어 1줄 먼저 말하기 · 모든 도구 작업 뒤 ① 바꾼 것 ② 테스트·빌드 결과 ③ 사용자가 확인·할 일을 최종 한국어 답변으로 요약 · 같은 파일 재탐색 금지”를 명시했어요. 기존 사용자의 저장된 시스템 프롬프트는 덮어쓰지 않고(`기본값으로` 버튼으로 새 기본값 적용), 도구 호출만 하다 최종 답변 없이 끝나면 **한 번만** “지금까지 한 작업과 결과를 한국어 3줄 내로 요약해 줘”를 자동으로 덧붙여 요약 답변을 받아와요(추가 라운드 1회 · 비용 상한 준수).
- **작업 기록 묶음 접기** — 연속된 도구 호출 카드는 `<details>` **`작업 기록 (N개)`** 한 줄 토글로 자동 정리되고(누르면 전부 펼침), 진행 중인 묶음만 펼쳐 **지금 단계 1줄**(`지금 · 파일 읽기 · README.md…`)과 상태 표시를 보여 줘 AI 답변 말풍선이 눈에 띄어요.
- **안티 루프 (반복 탐색 방지)** — 한 턴 안에서 같은 `(도구, 정규화 인자)`(파일 읽기·줄 범위·검색·폴더 목록)를 쓰기 없이 다시 호출하면 GitHub에 재요청하지 않고 “이미 이번 턴에 읽은 내용입니다…” 메모를 돌려줘요. 쓰기 없이 읽기/검색 도구만 **4회 이상 연속**이면 다음 요청 시스템 메시지에 “충분히 읽었습니다…” 힌트를 붙이고, 쓰기가 성공하면 캐시·카운트를 초기화해요. Venice `Auto`는 도구 라운드 **2회 이상**(기존 3회) 또는 중복 읽기 감지 시 바로 `obliteratus-kimi-k3-1-pro`로 승격해요.
- **`patch_file` 매칭 보강** — `\r\n`/`\r` → `\n` 정규화 후 정확 일치 → 0건이면 줄 끝 공백 제거·들여쓰기 정규화(`trim()`) 기준으로 **유일한 1곳**에만 매칭해 원본 개행·들여쓰기를 살려 치환(여러 곳이면 거부) → 그래도 0건이면 `read_file_range`/`write_file` 힌트를 오류 문구에 붙여 무한 재시도를 막아요.
- **입력창 플레이스홀더 1줄** — `요청을 입력하세요`로 줄이고 버튼 폭·간격을 다듬어 390×844에서도 한 줄로 표시돼요.
- **하위호환** — `localStorage` 키(`codeStudio.settings.v1`, `sessions.v1`, `usage.v1`, `projects.v1`)와 저장된 API 키·PAT는 그대로 유지돼요.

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
- **Venice `Auto` 모델 자동 전환** — 일반/간단한 수정·파일 읽기는 `deepseek-v4-1-flash-1214-unrestricted`, 실패 재시도·복잡한 다중 파일 설계(또는 2라운드 이상·중복 읽기·도구 오류)는 `obliteratus-kimi-k3-1-pro`로 자동 승격. 수동 전환 항상 가능.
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
   - AI 도구(function calling, 14종): `gh_list_repos`, `gh_list_files`, `gh_read_file`, `gh_write_file`, `gh_list_workflows`, `gh_get_run_logs`, `search_repo`, `read_file_range`, `patch_file`, `gh_delete_file`, `gh_commit_files`, `gh_create_branch`, `gh_create_pr`, `gh_list_prs`
     - 커밋 전 확인(diff) 토글 · 승인/취소 · 에이전트 루프(라운드 한도 기본 무제한, 설정에서 8/15/25/50 선택) · 중간 중단 · 작업 중 추가 지시(스티어링) · 작업 기록 접기 · 반복 읽기 캐시/힌트
     - API 키·PAT·`sk-…`·개인키가 파일 내용에 있으면 커밋 차단(`patch_file`은 바뀐 최종 내용 기준)
   - 직접 버튼: GitHub 시트의 파일 보기/편집 커밋, Actions 워크플로·실행 목록, 빌드 로그 요약, **아티팩트(APK 등) 다운로드**, **Release 페이지 바로가기**, **새 앱 만들기·미리보기·Pages 상태 확인·워크플로 추가·Codespaces 열기**
3. **채팅** — 스트리밍 응답(SSE), Markdown/코드블록 복사(평문 URL 자동 링크화), tool/diff 카드, 대화 히스토리 저장, 커스텀 시스템 프롬프트, 추론 강도·temperature, 생각 과정 접힘, 잘림 이어쓰기, 자동 재시도, 다시 생성·질문 수정·대화 검색, 입력 임시저장, 슬래시 퀵 명령 팔레트, 📌 핀 파일 바구니, ↩ 작업 전으로 되돌리기

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 마크업 |
| `styles.css` | 다크(기본)/라이트 테마 · 컴포넌트 스타일 |
| `presets.js` | 프리셋·기본 시스템 프롬프트·슬래시 명령·핀 상한·메모리/스니펫/샘플링 상수·버전 |
| `markdown.js` | Markdown 렌더 + 줄 diff |
| `templates.js` | v1.3.4 새 앱 템플릿(PWA · APK · APK+Drive 워크플로) |
| `github.js` | GitHub REST API 클라이언트(저장소 생성 · Pages · 트리 검색 · 줄 범위 · 부분 수정 치환 · 멀티 파일 단일 커밋 · 브랜치 · PR) |
| `app.js` | UI·저장소·스트리밍·에이전트 루프 |
| `sw.js` / `manifest.webmanifest` | PWA 캐시·오프라인·업데이트 |
| `icon-*.png` / `icon.svg` | 아이콘 |
| `tests/` | Playwright E2E + 로컬 목 LLM·GitHub 서버 (`python3 tests/e2e.py`) |

## 보안 원칙

- API 키·GitHub 토큰은 브라우저 `localStorage`의 `codeStudio.settings.v1`에만 저장되고 URL·DOM·히스토리 저장본·저장소 파일에는 남지 않아요.
- `gh_write_file`과 편집 커밋은 저장된 키/PAT, `ghp_…`·`github_pat_…`·`sk-…`·개인키 형태가 내용에 있으면 GitHub에 보내기 전에 차단해요.
- 공개 저장소에는 어떤 비밀값도 커밋하지 않아요.
