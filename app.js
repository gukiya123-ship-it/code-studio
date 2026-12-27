/* Code Studio v1.3.4 — 폰에서 GitHub 저장소를 읽고 고치고 커밋·Actions 로그까지 보는 AI 코딩 PWA
 * - API 키·GitHub 토큰은 브라우저 localStorage에만 저장한다 (저장소·DOM·대화 기록에 남기지 않음)
 * - LLM은 OpenAI 호환 /chat/completions (스트리밍 + tools function calling)
 * - 도구 호출 결과를 모델에 되돌려 보내는 멀티턴 에이전트 루프 (라운드 한도 기본 무제한 · 유한 한도 선택 가능 · ■ 중단)
 * - v1.3.0: 새 앱 원클릭 생성(PWA/APK 템플릿) · Pages 상태/라이브 열기 · 워크플로 추가 · 백업/복원 ·
 *   iframe 샌드박스 미리보기 · patch_file + Diff · ko-KR 음성 받아쓰기 · search_repo/read_file_range · Codespaces
 * - v1.3.1: 라운드 무제한 기본 + 유한 한도/계속하기 · 작업 중 추가 지시(스티어링) · 답변 강화(시스템 프롬프트 + 빈 답변 요약 가드) ·
 *   도구 로그 '작업 기록 (N개)' 접기 · 반복 읽기 캐시/힌트 · Auto 2라운드 승격 · patch_file 매칭 보강 · 플레이스홀더 1줄
 * - v1.3.2: 추론 강도(reasoning_effort) 모델별 UI·전송 · temperature · 생각 과정(reasoning_content) 접힘 표시 · finish_reason=length 잘림 감지+이어서 쓰기 ·
 *   429/502/503 자동 재시도(1s→2s ×2) · stream_options usage 수집(+400 폴백) · 다시 생성/질문 수정 재전송/대화 검색 ·
 *   작성 중 임시저장(cs.draft.v1) · 파일 삭제 도구(gh_delete_file) · GitHub 호출 한도(x-ratelimit) 안내 · 오프라인 배너
 * - v1.3.3: 멀티 파일 단일 커밋(gh_commit_files · Git Data API) · 작업 전 자동 체크포인트 + 1탭 복원(↩ 작업 전으로 되돌리기) ·
 *   브랜치 생성/PR 도구(gh_create_branch · gh_create_pr · gh_list_prs) · 슬래시 퀵 명령(/fix /diff /review /test /deploy /undo) ·
 *   컨텍스트 파일 핀 고정(📌 핀 파일) · 저장소별 자동 모델·추론 강도 매핑(repoProfiles) · Actions 실패 1탭 바로 고치기 배너 + 완료 진동/알림
 * - v1.3.4: 전역 메모리(기억해 줘: 자동 저장 + 설정 관리) · 대화 Markdown 내보내기/공유 · 답변 읽어주기(ko-KR TTS) ·
 *   고급 샘플링 파라미터(top_p·frequency_penalty·presence_penalty·seed) · 라이트/다크 테마 · 파일 트리 검색 + Actions 원클릭 재실행 ·
 *   코드 블록 즉시 실행 샌드박스(▶ 실행) · 프롬프트 스니펫 보관함 + 음성 받아쓰기 후 자동 전송 ·
 *   커밋 전 확인 기본 OFF(1회 마이그레이션) · 일일 비용 한도 기본 $5.00(0.5→5.0 1회 마이그레이션) */
(function () {
  'use strict';

  var CS = window.CS;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ────────────────────────────── 저장소 ────────────────────────────── */
  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* 용량 초과 등 */ }
  }

  function defaultSettings() {
    return {
      preset: 'venice',
      apiKeys: { venice: '', unorouter: '', apimaster: '', custom: '' },
      baseUrlOverrides: {},
      customBaseUrl: '',
      models: {},
      veniceNoSystemPrompt: true,
      veniceMaxTokens: 16384,
      veniceMediaBase: '',
      dailyLimitUsd: CS.DEFAULT_DAILY_LIMIT_USD, // v1.3.4: 5.0 (Venice $5 충전액과 동일 · 예전 0.5)
      maxRounds: 0, // v1.3.1: 0 = 무제한(기본)
      reasoningEffort: 'high', // v1.3.2: 추론 강도 (기본값/없음/낮음/중간/높음/최대 · 모델별 지원값으로 자동 조정)
      temperature: 'default', // v1.3.2: 'default' = 미전송, 숫자(0~2)면 전송
      theme: 'dark', // v1.3.4: 'dark' | 'light'
      sampling: { topP: '', frequencyPenalty: '', presencePenalty: '', seed: '' }, // v1.3.4: 고급 샘플링 ('' = 미전송)
      memories: [], // v1.3.4: 전역 메모리 (최대 50개 · 중복 제거)
      memoriesOn: true, // v1.3.4: 전역 메모리 사용 (기본 ON)
      snippets: [], // v1.3.4: 프롬프트 스니펫 [{ id, label, text }]
      voiceAutoSend: false, // v1.3.4: 음성 받아쓰기 후 자동 전송 (기본 OFF)
      confirmWriteAutoOffV134: true, // v1.3.4: 커밋 전 확인 기본 OFF 1회 마이그레이션 완료 표시
      dailyLimitRaisedV134: true, // v1.3.4: 일일 한도 기본 5.0 상향 1회 마이그레이션 완료 표시
      autoFix: true,
      systemPrompt: CS.DEFAULT_SYSTEM_PROMPT,
      gh: {
        pat: '',
        apiBase: 'https://api.github.com',
        repo: '',
        branch: '',
        confirmWrite: false, // v1.3.4: 확인 없이 바로 커밋/삭제/멀티커밋 (기본 OFF · 예전 true)
        repos: []
      },
      repoProfiles: {} // v1.3.3: 저장소별 자동 기본값 { 'owner/name': { preset?, model?, reasoningEffort? } }
    };
  }

  /* ── v1.3.4: 설정 값 정규화 헬퍼 (전역 메모리 · 스니펫 · 고급 샘플링) ── */
  var settingsMigrated = false; // loadSettings에서 1회 마이그레이션이 일어나면 init에서 저장한다

  function normalizeMemories(list) {
    var out = [];
    var max = (CS && CS.MEMORY_MAX) || 50;
    var itemMax = (CS && CS.MEMORY_ITEM_MAX) || 400;
    (Array.isArray(list) ? list : []).forEach(function (x) {
      var t = (typeof x === 'string') ? x.replace(/\s+/g, ' ').trim() : '';
      if (!t) return;
      if (t.length > itemMax) t = t.slice(0, itemMax);
      // 같은 내용이 있으면 맨 뒤로 옮긴다 (중복 제거)
      for (var i = out.length - 1; i >= 0; i--) if (out[i] === t) out.splice(i, 1);
      out.push(t);
    });
    if (out.length > max) out = out.slice(out.length - max);
    return out;
  }

  function normalizeSnippets(list) {
    var out = [];
    var max = (CS && CS.SNIPPETS_MAX) || 20;
    var textMax = (CS && CS.SNIPPET_TEXT_MAX) || 4000;
    (Array.isArray(list) ? list : []).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      var text = (typeof x.text === 'string') ? x.text : '';
      if (!text.trim()) return;
      if (text.length > textMax) text = text.slice(0, textMax);
      var label = (typeof x.label === 'string' && x.label.trim()) ? x.label.trim().slice(0, 60) : text.replace(/\s+/g, ' ').trim().slice(0, 24);
      var id = (typeof x.id === 'string' && x.id) ? x.id : ('snip_' + Date.now().toString(36) + '_' + out.length);
      out.push({ id: id, label: label, text: text });
    });
    if (out.length > max) out = out.slice(out.length - max);
    return out;
  }

  /* 고급 샘플링 값 파싱: 빈 칸 · 범위 밖 · 정수가 아니면 '' (미전송) */
  function parseSamplingValue(key, raw) {
    if (raw == null) return '';
    if (typeof raw === 'string' && !raw.trim()) return '';
    if (typeof raw === 'boolean') return '';
    var r = (CS.SAMPLING_RANGES || {})[key];
    if (!r) return '';
    var n = Number(raw);
    if (!isFinite(n)) return '';
    if (r.int && Math.floor(n) !== n) return '';
    if (n < r.min || n > r.max) return '';
    return n;
  }
  function normalizeSampling(src) {
    var o = { topP: '', frequencyPenalty: '', presencePenalty: '', seed: '' };
    if (!src || typeof src !== 'object') return o;
    o.topP = parseSamplingValue('top_p', src.topP);
    o.frequencyPenalty = parseSamplingValue('frequency_penalty', src.frequencyPenalty);
    o.presencePenalty = parseSamplingValue('presence_penalty', src.presencePenalty);
    o.seed = parseSamplingValue('seed', src.seed);
    return o;
  }

  function loadSettings() {
    var d = defaultSettings();
    var s = loadJSON(CS.STORAGE_KEYS.settings, null);
    if (!s || typeof s !== 'object') return d;
    var out = d;
    if (s.preset && CS.PRESETS[s.preset]) out.preset = s.preset;
    if (s.apiKeys && typeof s.apiKeys === 'object') {
      CS.PRESET_ORDER.forEach(function (k) { if (typeof s.apiKeys[k] === 'string') out.apiKeys[k] = s.apiKeys[k]; });
    }
    if (typeof s.customBaseUrl === 'string') out.customBaseUrl = s.customBaseUrl;
    if (s.baseUrlOverrides && typeof s.baseUrlOverrides === 'object') {
      CS.PRESET_ORDER.forEach(function (k) { if (typeof s.baseUrlOverrides[k] === 'string' && s.baseUrlOverrides[k].trim()) out.baseUrlOverrides[k] = s.baseUrlOverrides[k]; });
    }
    if (typeof s.veniceNoSystemPrompt === 'boolean') out.veniceNoSystemPrompt = s.veniceNoSystemPrompt;
    if (typeof s.veniceMaxTokens === 'number' && isFinite(s.veniceMaxTokens)) out.veniceMaxTokens = s.veniceMaxTokens;
    if (typeof s.veniceMediaBase === 'string') out.veniceMediaBase = s.veniceMediaBase.trim();
    if (typeof s.dailyLimitUsd === 'number' && isFinite(s.dailyLimitUsd) && s.dailyLimitUsd >= 0) out.dailyLimitUsd = s.dailyLimitUsd;
    // v1.3.4: 일일 비용 한도 기본 0.5 → 5.0 (Venice $5 충전액과 동일). 예전 기본값 0.5가 남아 있던 사용자만 1회 자동 상향, 직접 바꾼 숫자는 유지
    if (s.dailyLimitRaisedV134 !== true) {
      if (typeof s.dailyLimitUsd !== 'number' || !isFinite(s.dailyLimitUsd) || s.dailyLimitUsd < 0 || Math.abs(s.dailyLimitUsd - 0.5) < 1e-9) out.dailyLimitUsd = CS.DEFAULT_DAILY_LIMIT_USD;
      out.dailyLimitRaisedV134 = true;
      settingsMigrated = true;
    }
    // v1.3.4: 테마 · 전역 메모리 · 스니펫 · 음성 자동 전송 · 고급 샘플링
    out.theme = (s.theme === 'light') ? 'light' : 'dark';
    if (Array.isArray(s.memories)) out.memories = normalizeMemories(s.memories);
    if (typeof s.memoriesOn === 'boolean') out.memoriesOn = s.memoriesOn;
    if (Array.isArray(s.snippets)) out.snippets = normalizeSnippets(s.snippets);
    if (typeof s.voiceAutoSend === 'boolean') out.voiceAutoSend = s.voiceAutoSend;
    if (s.sampling && typeof s.sampling === 'object') out.sampling = normalizeSampling(s.sampling);
    // v1.3.1: 예전 설정에 maxRounds 필드가 없으면 0(무제한)으로 자동 간주한다
    if (typeof s.maxRounds === 'number' && isFinite(s.maxRounds) && s.maxRounds >= 0) out.maxRounds = Math.floor(s.maxRounds);
    else out.maxRounds = 0;
    if (typeof s.autoFix === 'boolean') out.autoFix = s.autoFix;
    // v1.3.2: 추론 강도 — 필드가 없으면 프리셋 기본값(high, Custom은 default)으로 보고 지원하지 않는 값이면 가까운 허용값으로 조정
    var effRaw = (typeof s.reasoningEffort === 'string' && s.reasoningEffort.trim()) ? s.reasoningEffort.trim() : CS.defaultEffortFor(out.preset);
    var effModel = String((out.models && out.models[out.preset]) || '').trim() || ((CS.PRESETS[out.preset] && CS.PRESETS[out.preset].models[0]) || '');
    out.reasoningEffort = CS.resolveEffort(out.preset, effModel, effRaw).setting;
    // v1.3.2: temperature — 숫자(0~2) 또는 'default'(미전송)
    if (typeof s.temperature === 'number' && isFinite(s.temperature)) out.temperature = CS.clampTemperature(s.temperature);
    else out.temperature = 'default';
    if (s.models && typeof s.models === 'object') {
      CS.PRESET_ORDER.forEach(function (k) { if (typeof s.models[k] === 'string') out.models[k] = s.models[k]; });
    }
    if (typeof s.systemPrompt === 'string' && s.systemPrompt.trim()) out.systemPrompt = s.systemPrompt;
    if (s.gh && typeof s.gh === 'object') {
      if (typeof s.gh.pat === 'string') out.gh.pat = s.gh.pat;
      if (typeof s.gh.apiBase === 'string' && s.gh.apiBase.trim()) out.gh.apiBase = s.gh.apiBase;
      if (typeof s.gh.repo === 'string') out.gh.repo = s.gh.repo;
      if (typeof s.gh.branch === 'string') out.gh.branch = s.gh.branch;
      if (typeof s.gh.confirmWrite === 'boolean') out.gh.confirmWrite = s.gh.confirmWrite;
      if (Array.isArray(s.gh.repos)) out.gh.repos = s.gh.repos.filter(function (r) { return r && r.full_name; });
    }
    // v1.3.4: 커밋 전 확인 기본 OFF(확인 없이 바로 커밋/삭제/멀티커밋). 예전에 true로 저장돼 있던 사용자도 1회 자동 false 전환 — 이후 설정에서 직접 켜면 그 선택 유지
    if (s.confirmWriteAutoOffV134 !== true) {
      out.gh.confirmWrite = false;
      out.confirmWriteAutoOffV134 = true;
      settingsMigrated = true;
    }
    // v1.3.3: 저장소별 자동 모델 · 추론 강도 매핑 (문자열 값만 보존)
    if (s.repoProfiles && typeof s.repoProfiles === 'object' && !Array.isArray(s.repoProfiles)) {
      Object.keys(s.repoProfiles).forEach(function (repo) {
        var p = s.repoProfiles[repo];
        if (!p || typeof p !== 'object') return;
        var prof = {};
        if (typeof p.preset === 'string' && CS.PRESETS[p.preset]) prof.preset = p.preset;
        if (typeof p.model === 'string' && p.model.trim()) prof.model = p.model.trim();
        if (typeof p.reasoningEffort === 'string' && p.reasoningEffort.trim()) prof.reasoningEffort = p.reasoningEffort.trim();
        if (prof.preset || prof.model || prof.reasoningEffort) out.repoProfiles[repo] = prof;
      });
    }
    return out;
  }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function loadUsage() {
    var u = loadJSON(CS.STORAGE_KEYS.usage, null) || {};
    var today = todayKey();
    var same = u.day === today;
    return { day: today, todayUsd: same ? (Number(u.todayUsd) || 0) : 0, totalUsd: Number(u.totalUsd) || 0, calls: Number(u.calls) || 0, warnedDay: u.warnedDay || '' };
  }
  function saveUsage() { saveJSON(CS.STORAGE_KEYS.usage, state.usage); }
  function loadProjects() {
    var p = loadJSON(CS.STORAGE_KEYS.projects, null);
    return (p && typeof p === 'object' && !Array.isArray(p)) ? p : {};
  }
  function saveProjects() { saveJSON(CS.STORAGE_KEYS.projects, state.projects); }
  function projectNotes(repo) {
    var p = state.projects[repo];
    return (p && typeof p.notes === 'string') ? p.notes : '';
  }
  function setProjectNotes(repo, notes) {
    if (!repo) return;
    if (!state.projects[repo]) state.projects[repo] = { notes: '', updatedAt: 0 };
    state.projects[repo].notes = notes;
    state.projects[repo].updatedAt = Date.now();
    saveProjects();
  }

  function fmtUsd(v) {
    v = Number(v) || 0;
    if (v === 0) return '$0.0000';
    if (v >= 1) return '$' + v.toFixed(2);
    if (v >= 0.01) return '$' + v.toFixed(4);
    return '$' + v.toFixed(5);
  }
  function priceFor(model) {
    return CS.PRICING[model] || CS.PRICING._default;
  }
  function estimateCost(model, inTok, outTok) {
    var p = priceFor(model);
    return (inTok / 1e6) * p.in + (outTok / 1e6) * p.out;
  }
  function sessionCost(session) {
    if (!session) return 0;
    var sum = 0;
    (session.messages || []).forEach(function (m) { if (m.usage && m.usage.usd) sum += m.usage.usd; });
    return sum;
  }
  /* 사용량 기록. 한도 도달/80% 경고를 함께 판단한다. */
  function recordUsage(model, inTok, outTok) {
    var usd = estimateCost(model, inTok, outTok);
    var u = state.usage;
    var today = todayKey();
    if (u.day !== today) { u.day = today; u.todayUsd = 0; }
    u.todayUsd += usd;
    u.totalUsd += usd;
    u.calls += 1;
    saveUsage();
    var limit = Number(state.settings.dailyLimitUsd) || 0;
    var result = { usd: usd, limitReached: false };
    if (limit > 0) {
      if (u.todayUsd >= limit) {
        result.limitReached = true;
      } else if (u.todayUsd >= limit * 0.8 && u.warnedDay !== today) {
        u.warnedDay = today;
        saveUsage();
        toast('오늘 예상 비용이 한도의 80%를 넘었어요 (' + fmtUsd(u.todayUsd) + ' / ' + fmtUsd(limit) + ')');
      }
    }
    updateCostFoot();
    return result;
  }

  var state = {
    settings: loadSettings(),
    sessions: [],
    activeId: null,
    busy: false,
    abortCtrl: null,
    statusText: '',
    turnRound: 0,
    pendingSteer: [], // v1.3.1: 작업 중 추가 지시 큐 (다음 라운드 요청 직전에 messages에 반영)
    turnCache: null, // v1.3.1: 한 턴 안 반복 읽기 캐시/힌트 상태 (newTurnCache)
    summaryNudged: false, // v1.3.1: 최종 답변 없이 끝났을 때 자동 요약 요청을 한 번만 보내기 위한 플래그
    turnHadTools: false,
    reg: null,
    swWaiting: null,
    attachments: [],
    autofix: { active: false, abort: false, cycle: 0, max: CS.MAX_AUTOFIX, runId: 0 },
    usage: loadUsage(),
    projects: loadProjects(),
    histFilter: 'all',
    histSearch: '', // v1.3.2: 대화 검색 (제목·메시지 본문)
    editingUserMid: '', // v1.3.2: 내 질문 수정 중인 user 메시지 mid
    rate: null, // v1.3.2: GitHub x-ratelimit 스냅샷
    media: {
      tab: 'image', imgMode: 'gen',
      imgModel: 'chroma', imgAspect: '1:1', imgRes: '1K', imgNegative: '', imgPrompt: '',
      editModel: 'qwen-edit-uncensored', editImage: null, editPrompt: '',
      vidModel: 'longcat-distilled-text-to-video', vidDuration: '5s', vidRes: '720p', vidAspect: '16:9', vidAudio: true, vidImage: null, vidPrompt: '',
      quote: null, queued: null, polling: false, abortPoll: false,
      imgBusy: false, editBusy: false, vidBusy: false
    },
    gh: { tab: 'files', path: '', files: null, workflows: null, runs: null, loading: false, filesLoading: false, actionsLoading: false, error: '', currentFile: null, editing: false, commits: null, search: '' },
    newApp: { type: 'pwa', isPrivate: false, busy: false, result: null },
    preview: { busy: false, inlined: [] },
    voice: { rec: null, active: false, base: '' },
    backupUsage: true,
    // v1.3.3
    turnCheckpoint: null, // 이번 턴 첫 쓰기 도구 직전에 기록한 HEAD 체크포인트
    cpConfirm: null, // 되돌리기 확인 박스가 열린 체크포인트 id
    pinCache: null, // { repo, files: { path: {content, fullLen} } }
    pinOpen: false, // 핀 파일 목록 펼침
    turnPinnedText: '', // 이번 턴 시스템 메시지에 첨부할 핀 파일 컨텍스트
    slashOpen: false, // / 버튼으로 연 팔레트
    actionsFail: null, // Actions 실패 배너 정보
    lastNotify: null, // 마지막 완료 알림 기록
    notifyCount: 0,
    vibrateCount: 0,
    // v1.3.4
    tts: { mid: '', speaking: false }, // 답변 읽어주기 상태
    histMenu: '', // 대화 드로어 ⋯ 메뉴가 열린 세션 id
    histExportTools: true, // Markdown 내보내기에 도구 요약 포함
    rerunBusy: false, // Actions 재실행 요청 중
    rerunPoll: null, // 재실행 상태 폴링 { repo, runId, attempt }
    rerunLast: null, // 마지막 재실행 결과 { runId, label, status, conclusion, pollCount, at }
    sandbox: { lang: '' } // 코드 실행 샌드박스
  };

  function saveSettings() {
    saveJSON(CS.STORAGE_KEYS.settings, state.settings);
  }

  /* ── v1.3.2: 작성 중 입력 자동 임시저장 (cs.draft.v1 · 세션 id 함께 기록, 키·토큰 아님) ── */
  var DRAFT_KEY = 'cs.draft.v1';
  var draftTimer = 0;
  function saveDraftNow() {
    if (!el.input) return;
    var text = el.input.value;
    try {
      if (!text || !text.trim()) { localStorage.removeItem(DRAFT_KEY); return; }
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ text: text, sessionId: state.activeId || '', updatedAt: Date.now() }));
    } catch (e) {}
  }
  function scheduleDraftSave() { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraftNow, 300); }
  function clearDraft() { clearTimeout(draftTimer); try { localStorage.removeItem(DRAFT_KEY); } catch (e) {} }
  function restoreDraft() {
    try {
      var raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      if (d && typeof d.text === 'string' && d.text.trim() && el.input && !el.input.value) { el.input.value = d.text; autoGrow(); }
    } catch (e) {}
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function findSession(id) {
    for (var i = 0; i < state.sessions.length; i++) if (state.sessions[i].id === id) return state.sessions[i];
    return null;
  }
  function currentSession() { return findSession(state.activeId); }

  function newSession(persist) {
    var s = { id: uid(), title: '새 대화', createdAt: Date.now(), updatedAt: Date.now(), messages: [], pending: null, repo: state.settings.gh.repo || '', checkpoints: [] };
    state.sessions.unshift(s);
    state.activeId = s.id;
    state.turnRound = 0;
    if (state.sessions.length > 30) state.sessions.length = 30;
    if (persist !== false) saveSessions();
    return s;
  }

  function pruneSessions() {
    // 도구 결과 본문이 아주 큰 경우 저장 전에 잘라 localStorage 용량을 지킨다
    state.sessions.forEach(function (s) {
      (s.messages || []).forEach(function (m) {
        if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 80000) {
          m.content = m.content.slice(0, 80000);
        }
      });
    });
    // 첨부 사진(data URL)까지 합쳐 3.5MB를 넘으면 오래된 세션/메시지의 사진부터 [사진 생략]으로 바꿔 저장한다
    var LIMIT = 3500000;
    var total = 0;
    try { total = JSON.stringify(state.sessions).length; } catch (e) { total = 0; }
    if (total <= LIMIT) return;
    var ordered = state.sessions.slice().sort(function (a, b) { return (a.updatedAt || 0) - (b.updatedAt || 0); });
    for (var i = 0; i < ordered.length && total > LIMIT; i++) {
      var s = ordered[i];
      if (s.id === state.activeId) continue;
      for (var j = 0; j < s.messages.length && total > LIMIT; j++) {
        var m = s.messages[j];
        if (m.images && m.images.length) {
          total -= JSON.stringify(m.images).length - 20;
          m.imagesCount = m.images.length;
          m.images = [];
          m.imagesDropped = true;
        }
      }
    }
  }

  function saveSessions() {
    pruneSessions();
    saveJSON(CS.STORAGE_KEYS.sessions, { activeId: state.activeId, sessions: state.sessions });
  }

  function loadSessions() {
    var data = loadJSON(CS.STORAGE_KEYS.sessions, null);
    if (data && Array.isArray(data.sessions) && data.sessions.length) {
      state.sessions = data.sessions.filter(function (s) { return s && s.id && Array.isArray(s.messages); });
      state.activeId = data.activeId;
      if (!findSession(state.activeId)) state.activeId = state.sessions[0].id;
    }
    if (!state.sessions.length) newSession(false);
  }

  /* ────────────────────────────── 현재 API 설정 ────────────────────────────── */
  function presetNow() { return CS.PRESETS[state.settings.preset] || CS.PRESETS.venice; }
  function stripSlash(u) { return String(u || '').trim().replace(/\/+$/, ''); }
  function baseUrlNow() {
    if (state.settings.preset === 'custom') return stripSlash(state.settings.customBaseUrl);
    var p = state.settings.preset;
    return stripSlash(state.settings.baseUrlOverrides[p] || presetNow().baseUrl);
  }
  function apiKeyNow() {
    return String(state.settings.apiKeys[state.settings.preset] || '').trim();
  }
  function modelNow() {
    var p = state.settings.preset;
    var stored = String(state.settings.models[p] || '').trim();
    if (stored) return stored;
    return (CS.PRESETS[p].models[0] || '');
  }
  function isAutoModel() {
    return state.settings.preset === 'venice' && modelNow() === 'auto';
  }
  function modelLabelText() {
    var m = modelNow();
    if (isAutoModel()) return 'Auto · deepseek ↔ obliteratus';
    return m || '모델 없음';
  }
  /* ── v1.3.2: 추론 강도 · temperature helpers ── */
  function currentEffortInfo() {
    return CS.resolveEffort(state.settings.preset, modelNow(), state.settings.reasoningEffort);
  }
  function effortDisplayText(info) {
    if (!info || !info.api) return '기본값 (미전송)';
    return CS.effortLabel(info.api) + ' (' + info.api + ')';
  }
  /* 현재 프리셋·모델이 지원하지 않는 값이면 가장 가까운 허용값으로 안전 매핑한다 */
  function normalizeEffort(silent) {
    var info = currentEffortInfo();
    if (info.setting !== state.settings.reasoningEffort) {
      state.settings.reasoningEffort = info.setting;
      saveSettings();
      if (!silent) toast('이 모델이 지원하지 않는 추론 강도라 ' + effortDisplayText(info) + '으로 자동 조정했어요');
    }
    return info;
  }
  function setEffortSetting(value) {
    state.settings.reasoningEffort = String(value || 'default');
    var info = normalizeEffort(true);
    saveSettings(); flashSaved();
    renderEffortUi(); renderTopbar();
    toast('추론 강도 · ' + effortDisplayText(info));
    return info;
  }
  function setTemperatureSetting(v) {
    if (v === 'default' || v === null || v === '' || v === undefined) state.settings.temperature = 'default';
    else state.settings.temperature = CS.clampTemperature(v);
    saveSettings(); flashSaved();
    renderTempUi();
    toast(CS.isTempSet(state.settings.temperature) ? ('temperature · ' + fmtTempNum(state.settings.temperature)) : 'temperature · 기본값 (미전송)');
    return state.settings.temperature;
  }
  /* 실제 요청에 보낼 모델 ID. Venice Auto일 때는 이번 턴의 성격으로 deepseek / obliteratus를 고른다. */
  function resolveModelForTurn(session) {
    var preset = state.settings.preset;
    var chosen = modelNow();
    if (preset !== 'venice' || chosen !== 'auto') return chosen;
    var auto = CS.PRESETS.venice.auto;
    var strong = false;
    if (state.autofix && state.autofix.active) strong = true;
    if (state.turnRound >= 2) strong = true; // v1.3.1: 도구를 2라운드 이상 쓰는 복잡한 작업이면 바로 승격
    if (state.turnCache && state.turnCache.dupDetected) strong = true; // 같은 파일·검색 반복 탐지 → 바로 승격
    var text = '';
    var lastUserIdx = -1;
    for (var i = session.messages.length - 1; i >= 0; i--) {
      if (session.messages[i].role === 'user') { text = session.messages[i].content || ''; lastUserIdx = i; break; }
    }
    if (/다시\s*(시도|해|돌려)|재시도|실패|에러|오류|버그|고쳐|해결|fix|error|fail|debug|리팩터|refactor|설계|아키텍처|architecture|여러\s*파일|멀티|전체\s*(구조|설계|수정)|다시\s*만들|rewrite|migrate|마이그레이션|design/i.test(text)) strong = true;
    for (var k = lastUserIdx + 1; k >= 0 && k < session.messages.length; k++) {
      var m = session.messages[k];
      if (m.role === 'tool' && m.meta && !m.meta.ok) { strong = true; break; }
    }
    return strong ? auto.strong : auto.fast;
  }
  function ghCfg() {
    return { pat: state.settings.gh.pat, apiBase: state.settings.gh.apiBase, repo: state.settings.gh.repo };
  }

  /* ────────────────────────────── DOM 참조 ────────────────────────────── */
  var el = {};
  function cacheEls() {
    ['chatScroll', 'welcome', 'messages', 'statusLine', 'input', 'btnSend', 'btnSteer', 'btnAttach', 'imageInput', 'attachRow', 'btnHistory', 'btnModel', 'btnGithub', 'btnNew', 'btnSettings',
      'presetLabel', 'modelLabel', 'composerFoot', 'toast',
      'settingsOverlay', 'presetChips', 'presetDesc', 'setBaseUrl', 'btnResetBaseUrl', 'setApiKey', 'modelChips', 'setModel',
      'veniceOpts', 'setVeniceNoSys', 'setVeniceMaxTokens',
      'setGhPat', 'setGhRepo', 'btnLoadRepos', 'repoLoadHint', 'setGhBranch', 'setConfirmWrite', 'setAutoFix', 'setGhApiBase',
      'costToday', 'costTotal', 'costSession', 'setDailyLimit',
      'projRepoLabel', 'projectNotes',
      'setSystemPrompt', 'btnResetPrompt', 'btnClearAll', 'clearHint', 'aboutVersion', 'btnCheckUpdate', 'updateStatus', 'saveHint',
      'githubOverlay', 'ghRepoSelect', 'ghRefreshRepos', 'ghSheetStatus', 'ghTabFiles', 'ghTabActions', 'ghFilesPanel', 'ghActionsPanel',
      'ghCrumb', 'ghFilesRefresh', 'btnGhCommits', 'ghFileList', 'ghActionsRefresh', 'ghWorkflowList', 'ghRunList',
      'commitsOverlay', 'commitsTitle', 'commitsHint', 'commitList', 'commitsStatus',
      'historyOverlay', 'btnDrawerNew', 'histFilter', 'historyList',
      'fileOverlay', 'fileTitle', 'fileMeta', 'fileView', 'fileEdit', 'btnFileEdit', 'fileMsg', 'btnFileCommit', 'fileStatus',
      'logOverlay', 'logTitle', 'logSummary', 'logView', 'logArtifacts', 'ghReleasesLink',
      'updateOverlay', 'updateTitle', 'updateText', 'btnUpdateNow', 'btnUpdateLater',
      'btnMedia', 'setVeniceMediaBase',
      'mediaOverlay', 'mediaTabImage', 'mediaTabVideo', 'mediaKeyWarn', 'mediaImagePanel', 'mediaVideoPanel',
      'imgModeChips', 'imgGenPanel', 'imgEditPanel', 'imgModel', 'imgAspect', 'imgRes', 'imgResWrap', 'imgPrompt', 'imgNegative', 'imgSafeOff',
      'btnImgGenerate', 'imgGenStatus', 'imgResult', 'editModel', 'imgEditInput', 'editPreview', 'imgEditPrompt', 'imgEditSafeOff',
      'btnImgEdit', 'imgEditStatus', 'imgEditResult',
      'vidModel', 'vidDuration', 'vidRes', 'vidAspect', 'vidAudio', 'vidAudioRow', 'vidImageWrap', 'vidImageInput', 'vidImagePreview',
      'vidPrompt', 'btnVidQuote', 'vidQuoteBox', 'btnVidQueue', 'btnVidStop', 'vidStatus', 'vidResult',
      'btnMic',
      'btnBackupExport', 'btnBackupImport', 'backupInput', 'setBackupUsage', 'backupHint',
      'btnNewApp', 'btnGhPreview', 'btnPagesCheck', 'btnGhWorkflowAdd', 'ghLiveLink', 'ghCodespacesLink', 'ghPagesStatus', 'ghWorkflowStatus',
      'newAppOverlay', 'newAppName', 'newAppTypeChips', 'newAppVisChips', 'newAppDesc', 'newAppWhat', 'newAppSteps', 'btnCreateApp', 'newAppStatus', 'newAppResult', 'newAppRepoLink', 'newAppLiveLink',
      'previewOverlay', 'previewTitle', 'previewStatus', 'previewFrame', 'btnPreviewRefresh',
      'roundChips',
      'effortLabel', 'effortChips', 'effortNow', 'effortHint', 'setTemperature', 'tempValue', 'tempChips',
      'histSearch', 'offlineBanner', 'ghRateHint',
      'pinBar', 'pinBarToggle', 'pinCount', 'pinList', 'slashPalette', 'slashList', 'slashClose', 'btnSlash',
      'actionsBanner', 'actionsBannerTitle', 'actionsBannerText', 'btnQuickFix', 'btnActionsBannerClose',
      'repoProfileBox', 'repoProfileLabel', 'repoProfileHint', 'btnRepoProfileSave', 'btnRepoProfileClear',
      'btnNotifyPerm', 'notifyPermHint', 'btnFilePin',
      // v1.3.4
      'themeChips', 'memoryCount', 'setMemoriesOn', 'memoryList', 'memoryInput', 'btnMemoryAdd',
      'snippetCount', 'snippetList', 'snippetLabel', 'snippetText', 'btnSnippetAdd',
      'setTopP', 'setFreqPenalty', 'setPresPenalty', 'setSeed', 'setVoiceAutoSend',
      'slashSnips', 'slashSnipList',
      'sandboxOverlay', 'sandboxTitle', 'sandboxLang', 'sandboxFrame',
      'ghFileSearch', 'ghSearchHint'
    ].forEach(function (id) { el[id] = document.getElementById(id); });
  }

  /* ────────────────────────────── 작은 유틸 ────────────────────────────── */
  var toastTimer = 0;
  function toast(text) {
    if (!el.toast) return;
    el.toast.textContent = text;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 2200);
  }

  function safeParse(s) {
    if (s && typeof s === 'object') return s;
    try { return JSON.parse(s); } catch (e) { return null; }
  }

  function esc(s) { return CS.escapeHtml(s); }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + 'B';
    if (n < 1048576) return (n / 1024).toFixed(1) + 'KB';
    return (n / 1048576).toFixed(1) + 'MB';
  }

  function fmtTime(ts) {
    try {
      var d = new Date(ts);
      var now = new Date();
      var same = d.toDateString() === now.toDateString();
      var hh = String(d.getHours()).padStart(2, '0');
      var mm = String(d.getMinutes()).padStart(2, '0');
      if (same) return hh + ':' + mm;
      return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hh + ':' + mm;
    } catch (e) { return ''; }
  }

  /* ────────────────────────────── 도구 정의 ────────────────────────────── */
  var TOOL_DEFS = [
    {
      type: 'function',
      function: {
        name: 'gh_list_repos',
        description: 'GitHub 계정의 저장소 목록을 최신순으로 가져온다. 저장소 이름(owner/name)을 모를 때 먼저 쓴다.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '저장소 이름·설명에 포함될 검색어 (선택)' },
            per_page: { type: 'integer', description: '최대 개수 (기본 100)' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_list_files',
        description: '저장소의 한 폴더에 있는 파일·폴더 목록을 가져온다. path를 비우면 루트다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 앱에서 선택한 저장소' },
            path: { type: 'string', description: '폴더 경로 (예: app/src). 비우면 루트' },
            ref: { type: 'string', description: '브랜치·태그·커밋 SHA (선택)' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_read_file',
        description: '저장소의 파일 하나를 읽어 전체 내용과 SHA를 돌려준다. 파일을 고치기 전에 반드시 먼저 읽는다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 선택한 저장소' },
            path: { type: 'string', description: '파일 경로 (예: README.md)' },
            ref: { type: 'string', description: '브랜치·태그·커밋 SHA (선택)' }
          },
          required: ['path']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_write_file',
        description: '파일 전체 내용(content)을 GitHub에 커밋한다. 새 파일이면 만들고, 있으면 SHA를 붙여 수정한다. 비밀값(API 키·토큰)은 절대 넣지 않는다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 선택한 저장소' },
            path: { type: 'string', description: '파일 경로' },
            content: { type: 'string', description: '커밋할 파일 전체 내용(UTF-8)' },
            message: { type: 'string', description: '커밋 메시지 한 줄' },
            branch: { type: 'string', description: '커밋할 브랜치 (생략하면 저장소 기본 브랜치)' },
            sha: { type: 'string', description: '기존 파일의 blob SHA (생략하면 앱이 자동으로 조회)' }
          },
          required: ['path', 'content', 'message']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_list_workflows',
        description: '저장소의 GitHub Actions 워크플로 목록(name, path, state)을 가져온다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 선택한 저장소' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_get_run_logs',
        description: 'GitHub Actions 실행 하나의 성공/실패와 실패 작업의 에러 로그 줄을 요약한다. run_id를 생략하면 가장 최근 실행을 본다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 선택한 저장소' },
            run_id: { type: 'integer', description: 'Actions 실행 ID (선택, 생략하면 최신 실행)' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'search_repo',
        description: '저장소 전체 파일 트리에서 파일 경로와 텍스트 내용을 검색해 줄 번호·일치 줄·스니펫을 돌려준다. 큰 저장소에서 관련 코드를 찾을 때 먼저 쓴다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 선택한 저장소' },
            query: { type: 'string', description: '찾을 단어·문자열 (파일 경로와 내용에서 대소문자 무시)' },
            max_results: { type: 'integer', description: '최대 결과 수 (기본 20, 최대 50)' },
            ref: { type: 'string', description: '브랜치·태그·커밋 SHA (선택)' }
          },
          required: ['query']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'read_file_range',
        description: '파일의 지정한 줄 범위(start_line~end_line, 1부터, 한 번에 최대 400줄)만 발췌해 읽는다. 큰 파일을 통째로 읽지 않고 필요한 부분만 볼 때 쓴다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 선택한 저장소' },
            path: { type: 'string', description: '파일 경로 (예: src/app.js)' },
            start_line: { type: 'integer', description: '시작 줄 (1부터)' },
            end_line: { type: 'integer', description: '끝 줄 (포함)' },
            ref: { type: 'string', description: '브랜치·태그·커밋 SHA (선택)' }
          },
          required: ['path', 'start_line', 'end_line']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'patch_file',
        description: '파일 일부만 부분 수정한다. old_text와 정확히 일치하는 부분이 파일 전체에서 딱 1곳일 때만 new_text로 바꿔 커밋한다(전체 덮어쓰기 없이 안전). 새 파일은 gh_write_file을 쓴다. 비밀값은 절대 넣지 않는다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 선택한 저장소' },
            path: { type: 'string', description: '수정할 파일 경로' },
            old_text: { type: 'string', description: '바꿀 부분의 현재 내용 (파일에서 정확히 1곳만 일치해야 함)' },
            new_text: { type: 'string', description: '그 부분을 대신할 새 내용' },
            message: { type: 'string', description: '커밋 메시지 한 줄 (생략하면 Update <path>)' },
            branch: { type: 'string', description: '커밋할 브랜치 (생략하면 저장소 기본 브랜치)' }
          },
          required: ['path', 'old_text', 'new_text']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_delete_file',
        description: '저장소의 파일 하나를 삭제 커밋한다(히스토리는 남음). path의 현재 SHA를 조회한 뒤 DELETE로 지운다. 정말 필요할 때만 쓴다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 앱에서 선택한 저장소' },
            path: { type: 'string', description: '삭제할 파일 경로 (예: src/old.js)' },
            message: { type: 'string', description: '커밋 메시지 한 줄 (생략하면 Delete <path>)' },
            branch: { type: 'string', description: '삭제 커밋할 브랜치 (생략하면 저장소 기본 브랜치)' }
          },
          required: ['path']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_commit_files',
        description: '여러 파일 생성·수정·삭제를 GitHub Git Data API로 단일 커밋에 묶어 푸시한다(빌드 1번). files의 각 항목은 { path, content } 또는 삭제는 { path, delete: true }. 모든 파일을 한 커밋으로 올릴 때 쓴다. 비밀값은 절대 넣지 않는다.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 앱에서 선택한 저장소' },
            branch: { type: 'string', description: '커밋할 브랜치 (생략하면 저장소 기본 브랜치)' },
            message: { type: 'string', description: '커밋 메시지 한 줄' },
            files: {
              type: 'array',
              description: '바꿀 파일 목록 (최대 50개)',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string', description: '파일 경로' },
                  content: { type: 'string', description: '파일 전체 내용(UTF-8). 삭제할 때는 생략' },
                  delete: { type: 'boolean', description: 'true면 이 파일을 삭제(트리에서 제거)' }
                },
                required: ['path']
              }
            }
          },
          required: ['message', 'files']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_create_branch',
        description: '기준 브랜치(fromBranch, 생략하면 기본 브랜치)의 HEAD SHA에서 새 브랜치를 만든다 (POST /git/refs).',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 앱에서 선택한 저장소' },
            branch: { type: 'string', description: '새 브랜치 이름 (예: feature/login)' },
            fromBranch: { type: 'string', description: '기준 브랜치 (생략하면 저장소 기본 브랜치)' }
          },
          required: ['branch']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_create_pr',
        description: 'head 브랜치에서 base 브랜치(생략하면 기본 브랜치)로 Pull Request를 만들고 번호·링크를 돌려준다 (POST /pulls).',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 앱에서 선택한 저장소' },
            title: { type: 'string', description: 'PR 제목' },
            body: { type: 'string', description: 'PR 본문 (선택)' },
            head: { type: 'string', description: '변경이 담긴 브랜치' },
            base: { type: 'string', description: '합칠 대상 브랜치 (생략하면 기본 브랜치)' }
          },
          required: ['title', 'head']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'gh_list_prs',
        description: '저장소의 Pull Request 목록을 조회한다 (기본 state=open, closed·all 가능).',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'owner/name. 생략하면 앱에서 선택한 저장소' },
            state: { type: 'string', description: 'open | closed | all (기본 open)' }
          }
        }
      }
    }
  ];

  var WRITE_TOOLS = { gh_write_file: true, patch_file: true, gh_commit_files: true };
  var DELETE_TOOLS = { gh_delete_file: true };

  function toolLabel(name) {
    switch (name) {
      case 'gh_list_repos': return '저장소 목록';
      case 'gh_list_files': return '폴더 목록';
      case 'gh_read_file': return '파일 읽기';
      case 'gh_write_file': return '파일 커밋';
      case 'gh_list_workflows': return '워크플로 목록';
      case 'gh_get_run_logs': return 'Actions 빌드 로그';
      case 'search_repo': return '저장소 검색';
      case 'read_file_range': return '줄 범위 읽기';
      case 'patch_file': return '부분 수정';
      case 'gh_delete_file': return '파일 삭제';
      case 'gh_commit_files': return '여러 파일 커밋';
      case 'gh_create_branch': return '브랜치 만들기';
      case 'gh_create_pr': return 'PR 만들기';
      case 'gh_list_prs': return 'PR 목록';
      default: return name || '도구';
    }
  }

  function targetFromArgs(name, args) {
    args = args || {};
    if (name === 'gh_list_files' || name === 'gh_read_file' || name === 'gh_write_file' || name === 'patch_file' || name === 'gh_delete_file') {
      return (args.repo ? String(args.repo).split('/').pop() + '/' : '') + (args.path || '/');
    }
    if (name === 'gh_commit_files') {
      var nf = Array.isArray(args.files) ? args.files.length : 0;
      return (args.repo ? String(args.repo).split('/').pop() + ' · ' : '') + nf + '개 파일';
    }
    if (name === 'gh_create_branch') return String(args.branch || '');
    if (name === 'gh_create_pr') return (args.head ? String(args.head) + ' → ' + String(args.base || '기본') : String(args.title || ''));
    if (name === 'gh_list_prs') return String(args.state || 'open');
    if (name === 'read_file_range') {
      return (args.repo ? String(args.repo).split('/').pop() + '/' : '') + (args.path || '/') + (args.start_line ? ' L' + args.start_line + '–' + (args.end_line || '') : '');
    }
    if (name === 'search_repo') return args.query ? '“' + args.query + '”' : '';
    if (name === 'gh_get_run_logs') return args.run_id ? '#' + args.run_id : '최신 실행';
    if (name === 'gh_list_repos') return args.query ? '“' + args.query + '”' : '';
    return args.repo || '';
  }

  function truncate(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n) + '\n… (이하 ' + (s.length - n) + '자 생략)' : s;
  }

  function toToolContent(name, result) {
    var copy = result;
    var text;
    try { text = JSON.stringify(copy); } catch (e) { text = String(copy); }
    if (text.length > 60000) {
      if (name === 'gh_read_file' && typeof result.content === 'string') {
        copy = {};
        for (var k in result) copy[k] = result[k];
        copy.content = truncate(result.content, 36000);
        copy.truncated = true;
        text = JSON.stringify(copy);
      } else if (name === 'gh_get_run_logs') {
        copy = JSON.parse(JSON.stringify(result));
        (copy.jobs || []).forEach(function (j) { if (Array.isArray(j.tail)) j.tail = j.tail.slice(-6); });
        text = JSON.stringify(copy);
        if (text.length > 60000) text = text.slice(0, 60000) + '…';
      } else if (text.length > 60000) {
        text = text.slice(0, 60000) + '…';
      }
    }
    return text;
  }

  function buildMeta(name, args, result) {
    var target = targetFromArgs(name, args);
    var detailsText = '';
    var summary = '';
    if (name === 'gh_list_repos') {
      summary = result.repos.length + '개 저장소';
      detailsText = result.repos.map(function (r) {
        return (r.private ? '🔒 ' : '📁 ') + r.full_name + ' · ' + r.default_branch + (r.description ? ' · ' + r.description : '');
      }).join('\n') || '저장소가 없어요';
    } else if (name === 'gh_list_files') {
      target = (result.repo || args.repo || '') + '/' + (result.path || '');
      summary = result.entries.length + '개 항목';
      detailsText = result.entries.map(function (e) {
        return (e.type === 'dir' ? '📁 ' : '📄 ') + e.name + (e.type === 'file' && e.size != null ? ' · ' + fmtSize(e.size) : '');
      }).join('\n') || '빈 폴더예요';
    } else if (name === 'gh_read_file') {
      target = result.path;
      summary = fmtSize(result.size != null ? result.size : result.content.length) + (result.truncated ? ' · 앞부분만' : '');
      detailsText = result.content;
    } else if (name === 'gh_write_file') {
      target = result.path;
      summary = (result.created ? '새 파일 커밋 ' : '수정 커밋 ') + (result.commit || '').slice(0, 7) + ' · ' + result.branch;
      detailsText = 'repo: ' + result.repo + '\npath: ' + result.path + '\nbranch: ' + result.branch + '\ncommit: ' + result.commit +
        (result.html_url ? '\n' + result.html_url : '') + '\nmessage: ' + (args.message || '');
    } else if (name === 'gh_list_workflows') {
      target = result.repo;
      summary = result.workflows.length + '개 워크플로';
      detailsText = result.workflows.map(function (w) { return '⚙ ' + w.name + ' · ' + w.state + ' · ' + w.path; }).join('\n') || '워크플로가 없어요';
    } else if (name === 'gh_get_run_logs') {
      if (result.found === false) {
        target = '';
        summary = result.message;
        detailsText = result.message;
      } else {
        target = '#' + (result.run.run_number || result.run.id);
        summary = result.summary;
        var lines = [];
        lines.push('결론: ' + result.conclusion + (result.run.head_branch ? ' · 브랜치 ' + result.run.head_branch : '') + (result.run.head_sha ? ' · ' + result.run.head_sha : ''));
        if (result.run.html_url) lines.push(result.run.html_url);
        if (result.artifacts && result.artifacts.length) {
          lines.push('');
          lines.push('📦 아티팩트 (' + result.artifacts.length + '개 · 앱의 GitHub › Actions 탭에서 내려받기 가능):');
          result.artifacts.forEach(function (a) {
            lines.push('  · ' + a.name + ' · ' + fmtSize(a.size_in_bytes) + (a.expired ? ' · 만료됨' : '') + ' (id ' + a.id + ')');
          });
        }
        (result.jobs || []).forEach(function (j) {
          lines.push('');
          lines.push('■ ' + j.name + ' — ' + (j.conclusion || j.status));
          (j.steps || []).forEach(function (s) {
            var mark = s.conclusion === 'success' ? '✓' : s.conclusion === 'failure' ? '✗' : s.conclusion === 'skipped' ? '–' : '·';
            lines.push('  ' + mark + ' ' + s.name + (s.conclusion ? ' (' + s.conclusion + ')' : ''));
          });
          if (j.errors && j.errors.length) {
            lines.push('  에러 로그:');
            j.errors.forEach(function (e) { lines.push('  ' + e); });
          } else if (j.logNote) {
            lines.push('  ' + j.logNote);
          }
          if (j.errors && j.errors.length && j.tail && j.tail.length) {
            lines.push('  마지막 줄:');
            j.tail.slice(-6).forEach(function (t) { lines.push('  ' + t); });
          }
        });
        detailsText = lines.join('\n');
      }
    } else if (name === 'search_repo') {
      var pm = result.path_matches || [];
      var mm = result.matches || [];
      summary = '경로 ' + pm.length + ' · 내용 ' + mm.length + '곳 (파일 ' + (result.scanned_files || 0) + '개 검색)';
      var sl = [];
      if (pm.length) {
        sl.push('경로 일치 (' + pm.length + '):');
        pm.forEach(function (e) { sl.push('  📄 ' + e.path + (e.size != null ? ' · ' + fmtSize(e.size) : '')); });
      }
      if (mm.length) {
        sl.push('내용 일치 (' + mm.length + '):');
        mm.forEach(function (e) { sl.push('  ' + e.path + ':' + e.line + '  ' + e.text); });
      }
      if (!pm.length && !mm.length) sl.push('검색 결과가 없어요');
      if (result.truncated_tree) sl.push('(트리가 커서 일부만 검색됐어요)');
      if (result.note) sl.push(result.note);
      detailsText = sl.join('\n');
    } else if (name === 'read_file_range') {
      target = (result.repo ? String(result.repo).split('/').pop() + '/' : '') + result.path + ' L' + result.start_line + '–' + result.end_line;
      summary = '총 ' + result.total_lines + '줄 중 ' + (result.end_line - result.start_line + 1) + '줄' + (result.truncated ? ' · 앞부분만' : '');
      detailsText = result.text || '';
    } else if (name === 'patch_file') {
      target = result.path;
      summary = (result.created ? '새 파일 커밋 ' : '부분 수정 커밋 ') + String(result.commit || '').slice(0, 7) + ' · ' + result.branch;
      detailsText = 'repo: ' + result.repo + '\npath: ' + result.path + '\nbranch: ' + result.branch + '\ncommit: ' + result.commit +
        (result.html_url ? '\n' + result.html_url : '') + '\nmessage: ' + (args.message || '') + '\nold_text → new_text 치환 1곳';
    } else if (name === 'gh_delete_file') {
      target = result.path;
      summary = '파일 삭제 커밋 ' + String(result.commit || '').slice(0, 7) + ' · ' + result.branch;
      detailsText = 'repo: ' + result.repo + '\npath: ' + result.path + '\nbranch: ' + result.branch + '\ncommit: ' + result.commit +
        (result.html_url ? '\n' + result.html_url : '') + '\nmessage: ' + (args.message || '') + '\n파일을 저장소에서 삭제했어요 (히스토리에는 남아요)';
    } else if (name === 'gh_commit_files') {
      var cfList = result.files || [];
      target = (result.repo ? String(result.repo).split('/').pop() + ' · ' : '') + cfList.length + '개 파일';
      summary = '단일 커밋 ' + String(result.commit || '').slice(0, 7) + ' · ' + result.branch + ' · ' + cfList.length + '개 파일' + (result.stats ? ' (+' + result.stats.added + ' −' + result.stats.removed + ')' : '');
      var cl = ['repo: ' + result.repo, 'branch: ' + result.branch, 'commit: ' + result.commit, (result.html_url || ''), 'message: ' + (result.message || args.message || ''), ''];
      cfList.forEach(function (f) {
        cl.push((f.action === 'delete' ? '🗑 삭제 ' : '📄 쓰기 ') + f.path + (f.bytes != null ? ' · ' + fmtSize(f.bytes) : '') + (f.added != null ? ' (+' + f.added + ' −' + f.removed + ')' : ''));
      });
      detailsText = cl.join('\n');
    } else if (name === 'gh_create_branch') {
      target = result.branch;
      summary = '브랜치 생성 · ' + result.branch + ' ← ' + result.from + ' (' + String(result.sha || '').slice(0, 7) + ')';
      detailsText = 'repo: ' + result.repo + '\nbranch: ' + result.branch + '\nfrom: ' + result.from + ' @ ' + result.sha + '\nref: ' + result.ref;
    } else if (name === 'gh_create_pr') {
      target = '#' + result.number;
      summary = 'PR #' + result.number + ' 생성 · ' + result.head + ' → ' + result.base;
      detailsText = 'repo: ' + result.repo + '\nPR #' + result.number + ' · ' + result.title + '\n' + result.head + ' → ' + result.base + '\n' + (result.html_url || '');
    } else if (name === 'gh_list_prs') {
      target = result.state;
      var prs = result.prs || [];
      summary = 'PR ' + prs.length + '개 (' + result.state + ')';
      detailsText = prs.map(function (p) {
        return '#' + p.number + ' [' + p.state + (p.draft ? ' · draft' : '') + '] ' + p.title + ' · ' + (p.head || '') + ' → ' + (p.base || '') + (p.user ? ' · @' + p.user : '') + (p.html_url ? '\n  ' + p.html_url : '');
      }).join('\n') || 'PR이 없어요';
    }
    var metaOut = { ok: true, blocked: false, label: toolLabel(name), target: target, summary: summary, detailsText: detailsText, diff: null };
    if (name === 'gh_get_run_logs' && result.found !== false && result.artifacts && result.artifacts.length) {
      metaOut.artifacts = result.artifacts;
    }
    return metaOut;
  }

  /* 비밀값 가드: 저장된 API 키·PAT·흔한 토큰 형태가 커밋 내용에 있으면 막는다 */
  function scanSecret(content) {
    var text = String(content == null ? '' : content);
    var secrets = [];
    CS.PRESET_ORDER.forEach(function (k) { if (state.settings.apiKeys[k]) secrets.push(state.settings.apiKeys[k]); });
    if (state.settings.gh.pat) secrets.push(state.settings.gh.pat);
    for (var i = 0; i < secrets.length; i++) {
      var s = String(secrets[i]).trim();
      if (s && s.length >= 8 && text.indexOf(s) !== -1) return '설정에 저장된 API 키/PAT';
    }
    if (/gh[pousr]_[A-Za-z0-9]{20,}/.test(text)) return 'GitHub 토큰(ghp_…)';
    if (/github_pat_[A-Za-z0-9_]{20,}/.test(text)) return 'GitHub 토큰(github_pat_…)';
    if (/sk-[A-Za-z0-9_-]{24,}/.test(text)) return 'API 키(sk-…)';
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return '개인키 블록';
    return null;
  }

  async function callTool(name, args) {
    var cfg = ghCfg();
    if (!cfg.pat) throw new Error('GitHub Personal Access Token이 없어요. 설정에서 먼저 넣어 주세요.');
    args = args || {};
    if (name === 'gh_list_repos') return CS.github.listRepos(cfg, args);
    if (name === 'gh_list_files') return CS.github.listFiles(cfg, args);
    if (name === 'gh_read_file') return CS.github.readFile(cfg, args);
    if (name === 'gh_write_file') return CS.github.writeFile(cfg, args);
    if (name === 'gh_list_workflows') return CS.github.listWorkflows(cfg, args);
    if (name === 'gh_get_run_logs') return CS.github.getRunLogs(cfg, args);
    if (name === 'search_repo') return CS.github.searchRepo(cfg, args);
    if (name === 'read_file_range') return CS.github.readFileRange(cfg, args);
    if (name === 'gh_delete_file') return CS.github.deleteFile(cfg, args);
    if (name === 'gh_commit_files') return CS.github.commitFiles(cfg, args);
    if (name === 'gh_create_branch') return CS.github.createBranch(cfg, args);
    if (name === 'gh_create_pr') return CS.github.createPr(cfg, args);
    if (name === 'gh_list_prs') return CS.github.listPrs(cfg, args);
    throw new Error('알 수 없는 도구예요: ' + name);
  }

  /* patch_file 공통 처리: 현재 파일을 읽어 정확 일치 1곳을 치환한다 */
  async function patchAndCommit(name, args) {
    var pathP = String(args.path || '').replace(/^\/+/, '').trim();
    if (!pathP) throw new Error('수정할 파일 경로(path)가 필요해요.');
    if (typeof args.old_text !== 'string' || typeof args.new_text !== 'string') throw new Error('patch_file에는 old_text와 new_text 문자열이 필요해요.');
    var cur;
    try {
      cur = await CS.github.readFile(ghCfg(), { repo: args.repo, path: pathP, ref: args.branch });
    } catch (e) {
      throw new Error('patch_file은 이미 있는 파일만 부분 수정할 수 있어요 (' + pathP + ' 읽기 실패: ' + ((e && e.message) ? e.message : e) + '). 새 파일은 gh_write_file을 써 주세요.');
    }
    var patched = CS.github.applyExactPatch(cur.content, args.old_text, args.new_text);
    if (!patched.ok) throw new Error(patched.error);
    var guard = scanSecret(patched.content);
    if (guard) {
      return {
        blocked: true,
        content: JSON.stringify({ ok: false, blocked: true, error: guard + ' 형태의 비밀값이 바뀐 내용에 들어 있어 커밋을 막았어요. 비밀값은 파일에 쓰지 마세요.' }),
        meta: { ok: false, blocked: true, label: toolLabel(name), target: pathP, summary: '커밋 차단됨 · 비밀값 포함', detailsText: '바뀐 내용에 ' + guard + '이(가) 들어 있어 커밋을 막았어요.', diff: null }
      };
    }
    var message = String(args.message || '').trim() || ('Update ' + pathP);
    var wrArgs = { repo: args.repo, path: pathP, content: patched.content, message: message, branch: args.branch, sha: cur.sha };
    var res = await CS.github.writeFile(ghCfg(), wrArgs);
    var meta = buildMeta(name, { message: message }, res);
    var st = CS.diffStats(cur.content, patched.content);
    meta.diff = { old: cur.content, new: patched.content, added: st.added, removed: st.removed };
    meta.summary = (res.created ? '새 파일 커밋 ' : '부분 수정 커밋 ') + String(res.commit || '').slice(0, 7) + ' · ' + res.branch + ' (+' + st.added + ' −' + st.removed + ')';
    return { blocked: false, content: toToolContent(name, res), meta: meta };
  }

  function pushToolMessage(session, call, name, content, meta) {
    var msg = { role: 'tool', tool_call_id: call.id, name: name, content: content, meta: meta, mid: uid(), ts: Date.now() };
    session.messages.push(msg);
    session.updatedAt = Date.now();
    return msg;
  }

  /* ────────────────────────────── v1.3.1: 안티 루프 (반복 탐색 방지) ────────────────────────────── */
  var READ_CACHE_TOOLS = { gh_read_file: true, read_file_range: true, search_repo: true, gh_list_files: true };
  var DUP_READ_NOTE = '이미 이번 턴에 읽은 내용입니다. 다시 읽지 말고 바로 수정하거나 사용자에게 답변하세요.';
  var READ_NUDGE_TEXT = '충분히 읽었습니다. 이제 더 탐색하지 말고 바로 수정(patch_file/write_file)하거나 현재 파악한 내용으로 사용자에게 한국어 답변을 하세요.';
  function newTurnCache() { return { reads: {}, readStreak: 0, nudgeActive: false, dupDetected: false }; }
  /* 같은 (tool, normalized_args) 판별용 키: 공백·앞뒤 슬래시·빈 값·repo 기본값을 정규화한다 */
  function readCacheKey(name, args) {
    args = args || {};
    var norm = {};
    Object.keys(args).sort().forEach(function (k) {
      var v = args[k];
      if (v === undefined || v === null || v === '') return;
      if (typeof v === 'string') v = v.trim();
      if (k === 'path' && typeof v === 'string') v = v.replace(/^\/+|\/+$/g, '');
      if (typeof v === 'number' || typeof v === 'boolean') v = String(v);
      if (typeof v !== 'string') return;
      norm[k] = v;
    });
    if (!norm.repo) norm.repo = state.settings.gh.repo || '';
    return name + '|' + JSON.stringify(norm);
  }
  function updateStepStatus(text) {
    state.statusText = text || '';
    if (!el.statusLine) return;
    el.statusLine.hidden = !state.statusText;
    el.statusLine.textContent = state.statusText || '';
  }
  function stepPrefix() { return state.turnRound > 1 ? state.turnRound + '라운드 · ' : ''; }

  /* ── v1.3.3: 작업 전 자동 체크포인트 (한 턴 첫 쓰기/삭제/멀티커밋 직전 HEAD SHA) ── */
  async function ensureTurnCheckpoint(name, args) {
    if (state.turnCheckpoint) return state.turnCheckpoint;
    if (!state.settings.gh.pat) return null;
    args = args || {};
    var repo = String(args.repo || state.settings.gh.repo || '').trim();
    if (!repo) return null;
    var label = toolLabel(name) + (targetFromArgs(name, args) ? ' · ' + targetFromArgs(name, args) : '');
    var cp = { id: uid(), repo: repo, branch: String(args.branch || state.settings.gh.branch || '').trim(), sha: '', at: Date.now(), label: label };
    try {
      var out = await CS.github.getHeadSha(ghCfg(), { repo: repo, branch: cp.branch || undefined });
      cp.sha = out.sha;
      cp.branch = out.branch;
    } catch (e) { return null; }
    if (!cp.sha) return null;
    state.turnCheckpoint = cp;
    var session = currentSession();
    if (session) {
      if (!Array.isArray(session.checkpoints)) session.checkpoints = [];
      session.checkpoints.push(cp);
      if (session.checkpoints.length > 10) session.checkpoints.splice(0, session.checkpoints.length - 10);
      session.updatedAt = Date.now();
    }
    return cp;
  }

  /* ── v1.3.3: Actions 완료 진동·알림 + 실패 배너 ── */
  function notifyBuildDone(ok, runRes) {
    var run = (runRes && runRes.run) || {};
    var summary = (runRes && runRes.summary) || '';
    state.lastNotify = { ok: !!ok, at: Date.now(), summary: summary, runNumber: run.run_number || run.id || 0, shown: false };
    state.notifyCount = (state.notifyCount || 0) + 1;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') { navigator.vibrate(120); state.vibrateCount = (state.vibrateCount || 0) + 1; }
    } catch (e) {}
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        var n = new Notification(ok ? '✅ 빌드 성공' : '❌ 빌드 실패', { body: summary || ((run.name || 'Actions') + ' 완료'), tag: 'code-studio-build-' + (run.id || 'run') });
        state.lastNotify.shown = true;
        try { n.onclick = function () { try { window.focus(); } catch (eN) {} try { n.close(); } catch (eN2) {} }; } catch (eN3) {}
      }
    } catch (e) {}
  }
  function renderActionsBanner() {
    if (!el.actionsBanner) return;
    var info = state.actionsFail;
    if (!info) { el.actionsBanner.hidden = true; return; }
    el.actionsBanner.hidden = false;
    el.actionsBannerTitle.textContent = '❌ 빌드 실패 · run #' + (info.runNumber || info.runId || '?') + (info.repo ? ' · ' + String(info.repo).split('/').pop() : '');
    el.actionsBannerText.textContent = info.summary || '';
  }
  function showActionsFailure(info) {
    if (!info) return;
    state.actionsFail = info;
    renderActionsBanner();
  }
  function clearActionsFailure() {
    state.actionsFail = null;
    renderActionsBanner();
  }
  function noteRunCompletion(runRes) {
    if (!runRes || runRes.found === false) return;
    var conclusion = runRes.conclusion || '';
    if (conclusion !== 'success' && conclusion !== 'failure' && conclusion !== 'timed_out' && conclusion !== 'cancelled') return;
    var ok = conclusion === 'success';
    notifyBuildDone(ok, runRes);
    if (!ok && conclusion !== 'cancelled') {
      var errs = [];
      (runRes.jobs || []).forEach(function (j) { (j.errors || []).forEach(function (e) { if (errs.length < 6) errs.push(e); }); });
      showActionsFailure({
        repo: runRes.repo || state.settings.gh.repo, runId: (runRes.run && runRes.run.id) || 0,
        runNumber: (runRes.run && (runRes.run.run_number || runRes.run.id)) || 0,
        runName: (runRes.run && runRes.run.name) || '',
        summary: (runRes.summary || '') + (errs.length ? ' · ' + errs[0] : ''), errors: errs, at: Date.now()
      });
    } else if (ok) {
      if (state.actionsFail && (!state.actionsFail.repo || state.actionsFail.repo === runRes.repo)) clearActionsFailure();
    }
  }

  async function executeToolCall(session, call) {
    var name = call.function && call.function.name;
    var args = safeParse(call.function && call.function.arguments) || {};
    if (typeof args !== 'object' || Array.isArray(args)) args = {};
    var tc = state.turnCache || (state.turnCache = newTurnCache());
    var isReadTool = !!READ_CACHE_TOOLS[name];
    var readKey = isReadTool ? readCacheKey(name, args) : '';
    if (isReadTool) {
      tc.readStreak += 1;
      if (tc.reads[readKey]) {
        // 이미 이번 턴에 같은 (도구, 인자)로 읽었다 → GitHub에 다시 요청하지 않고 짧은 메모만 돌려준다
        tc.dupDetected = true;
        if (tc.readStreak >= 4) tc.nudgeActive = true;
        var dupTarget = targetFromArgs(name, args);
        var dupMeta = { ok: true, blocked: false, cached: true, label: toolLabel(name), target: dupTarget, summary: '중복 읽기 건너뜀 · 이미 이번 턴에 읽은 내용', detailsText: DUP_READ_NOTE, diff: null };
        return pushToolMessage(session, call, name, JSON.stringify({ ok: true, duplicate: true, cached: true, message: DUP_READ_NOTE }), dupMeta);
      }
    }
    var stepTarget = targetFromArgs(name, args);
    updateStepStatus(stepPrefix() + '도구 실행 중 · ' + toolLabel(name) + (stepTarget ? ' · ' + stepTarget : '') + '…');
    var content = '', meta = null;
    try {
      if (name === 'gh_write_file') {
        var guard = scanSecret(args.content);
        if (guard) {
          content = JSON.stringify({ ok: false, blocked: true, error: guard + ' 형태의 비밀값이 내용에 들어 있어 커밋을 막았어요. 비밀값은 파일에 쓰지 마세요.' });
          meta = { ok: false, blocked: true, label: toolLabel(name), target: args.path || '', summary: '커밋 차단됨 · 비밀값 포함', detailsText: '내용에 ' + guard + '이(가) 들어 있어 커밋을 막았어요.', diff: null };
        } else {
          if (!state.settings.gh.pat) throw new Error('GitHub Personal Access Token이 없어요. 설정에서 먼저 넣어 주세요.');
          var cpW = await ensureTurnCheckpoint(name, args);
          var oldContent = null;
          if (args.path) {
            try {
              var cur = await CS.github.readFile(ghCfg(), { repo: args.repo, path: args.path, ref: args.branch });
              oldContent = cur.content;
            } catch (e) { oldContent = null; }
          }
          var res = await CS.github.writeFile(ghCfg(), args);
          content = toToolContent(name, res);
          meta = buildMeta(name, args, res);
          var st = CS.diffStats(oldContent, String(args.content));
          meta.diff = { old: oldContent, new: String(args.content), added: st.added, removed: st.removed };
          meta.summary += ' (+' + st.added + ' −' + st.removed + ')';
          if (cpW && meta && meta.ok) meta.checkpoint = cpW;
        }
      } else if (name === 'patch_file') {
        if (typeof args.old_text !== 'string' || typeof args.new_text !== 'string' || !String(args.path || '').trim()) {
          throw new Error('patch_file에는 path, old_text, new_text가 필요해요.');
        }
        if (!state.settings.gh.pat) throw new Error('GitHub Personal Access Token이 없어요. 설정에서 먼저 넣어 주세요.');
        var guardP0 = scanSecret(args.new_text);
        if (guardP0) {
          content = JSON.stringify({ ok: false, blocked: true, error: guardP0 + ' 형태의 비밀값이 내용에 들어 있어 커밋을 막았어요. 비밀값은 파일에 쓰지 마세요.' });
          meta = { ok: false, blocked: true, label: toolLabel(name), target: args.path || '', summary: '커밋 차단됨 · 비밀값 포함', detailsText: '내용에 ' + guardP0 + '이(가) 들어 있어 커밋을 막았어요.', diff: null };
        } else {
          var cpP = await ensureTurnCheckpoint(name, args);
          var patchOut = await patchAndCommit(name, args);
          content = patchOut.content; meta = patchOut.meta;
          if (cpP && meta && meta.ok) meta.checkpoint = cpP;
        }
      } else if (name === 'gh_delete_file') {
        if (!String(args.path || '').trim()) throw new Error('삭제할 파일 경로(path)가 필요해요.');
        if (!state.settings.gh.pat) throw new Error('GitHub Personal Access Token이 없어요. 설정에서 먼저 넣어 주세요.');
        var cpD = await ensureTurnCheckpoint(name, args);
        var delRes = await CS.github.deleteFile(ghCfg(), args);
        content = toToolContent(name, delRes);
        meta = buildMeta(name, args, delRes);
        if (cpD && meta && meta.ok) meta.checkpoint = cpD;
      } else if (name === 'gh_commit_files') {
        if (!Array.isArray(args.files) || !args.files.length) throw new Error('커밋할 파일 목록(files)이 필요해요.');
        if (typeof args.message !== 'string' || !args.message.trim()) throw new Error('커밋 메시지(message)가 필요해요.');
        var guardM = null;
        for (var gi = 0; gi < args.files.length && !guardM; gi++) {
          var gf = args.files[gi] || {};
          if (gf.delete === true || gf.delete === 'true') continue;
          guardM = scanSecret(gf.content);
        }
        if (guardM) {
          content = JSON.stringify({ ok: false, blocked: true, error: guardM + ' 형태의 비밀값이 내용에 들어 있어 커밋을 막았어요. 비밀값은 파일에 쓰지 마세요.' });
          meta = { ok: false, blocked: true, label: toolLabel(name), target: targetFromArgs(name, args), summary: '커밋 차단됨 · 비밀값 포함', detailsText: '내용에 ' + guardM + '이(가) 들어 있어 커밋을 막았어요.', diff: null };
        } else {
          if (!state.settings.gh.pat) throw new Error('GitHub Personal Access Token이 없어요. 설정에서 먼저 넣어 주세요.');
          var cpM = await ensureTurnCheckpoint(name, args);
          var statsM = {}, addM = 0, delM = 0;
          for (var oi = 0; oi < args.files.length; oi++) {
            var of = args.files[oi] || {};
            var opath = String(of.path || '').replace(/^\/+/, '').trim();
            if (!opath) continue;
            var oIsDel = (of.delete === true || of.delete === 'true');
            var oOld = null;
            try { oOld = (await CS.github.readFile(ghCfg(), { repo: args.repo, path: opath, ref: args.branch })).content; } catch (eO) { oOld = null; }
            var oNew = oIsDel ? '' : String(of.content == null ? '' : of.content);
            var stM = CS.diffStats(oOld, oNew);
            statsM[opath] = stM;
            addM += stM.added; delM += stM.removed;
          }
          var resM = await CS.github.commitFiles(ghCfg(), args);
          resM.stats = { added: addM, removed: delM };
          (resM.files || []).forEach(function (rf) { if (statsM[rf.path]) { rf.added = statsM[rf.path].added; rf.removed = statsM[rf.path].removed; } });
          content = toToolContent(name, resM);
          meta = buildMeta(name, args, resM);
          if (cpM && meta && meta.ok) meta.checkpoint = cpM;
        }
      } else {
        var result = await callTool(name, args);
        content = toToolContent(name, result);
        meta = buildMeta(name, args, result);
        if (name === 'gh_get_run_logs' && result && result.found !== false) noteRunCompletion(result);
      }
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      var emsg = (e && e.message) ? e.message : String(e);
      content = JSON.stringify({ ok: false, error: emsg });
      meta = { ok: false, blocked: false, label: toolLabel(name), target: targetFromArgs(name, args), summary: emsg, detailsText: emsg, diff: null };
    }
    updateStepStatus('');
    if (isReadTool && meta && meta.ok) {
      tc.reads[readKey] = true;
      if (tc.readStreak >= 4) tc.nudgeActive = true;
    }
    if ((WRITE_TOOLS[name] || DELETE_TOOLS[name]) && meta && meta.ok) {
      // 쓰기·삭제 성공 → 캐시·연속 읽기 카운트 초기화 (바꾼 뒤에는 다시 읽어 확인할 수 있게)
      tc.reads = {};
      tc.readStreak = 0;
      tc.nudgeActive = false;
      tc.dupDetected = false;
    }
    return pushToolMessage(session, call, name, content, meta);
  }

  /* 쓰기 전 확인: pending 카드를 띄우고 루프를 잠시 멈춘다 */
  async function preparePendingMulti(session, call, args) {
    if (!Array.isArray(args.files) || !args.files.length) return false;
    if (typeof args.message !== 'string' || !args.message.trim()) return false;
    var count = 0;
    for (var i = 0; i < args.files.length; i++) {
      var f = args.files[i] || {};
      var p = String(f.path || '').replace(/^\/+/, '').trim();
      if (!p) return false;
      var isDel = f.delete === true || f.delete === 'true';
      if (!isDel) {
        if (typeof f.content !== 'string') return false;
        if (scanSecret(f.content)) return false; // 차단 카드 경로로 넘긴다
      }
      count++;
    }
    updateStepStatus(stepPrefix() + '바꿀 파일 ' + count + '개를 확인하는 중…');
    var olds = {};
    for (var j = 0; j < args.files.length; j++) {
      var f2 = args.files[j] || {};
      var p2 = String(f2.path || '').replace(/^\/+/, '').trim();
      try {
        var cur = await CS.github.readFile(ghCfg(), { repo: args.repo, path: p2, ref: args.branch });
        olds[p2] = cur.content;
      } catch (e) { olds[p2] = null; }
    }
    updateStepStatus('');
    session.pending = {
      id: uid(), tool_call_id: call.id, call: call,
      args: { repo: args.repo, branch: args.branch, message: args.message, files: args.files },
      oldContents: olds, multi: true, createdAt: Date.now()
    };
    session.updatedAt = Date.now();
    return true;
  }

  async function preparePending(session, call) {
    var name = call.function && call.function.name;
    var args = safeParse(call.function && call.function.arguments);
    if (!args || typeof args !== 'object') return false;
    if (!state.settings.gh.pat) return false;
    if (name === 'gh_commit_files') return await preparePendingMulti(session, call, args);
    if (typeof args.path !== 'string' || !args.path.trim()) return false;
    if (name === 'patch_file') {
      if (typeof args.old_text !== 'string' || typeof args.new_text !== 'string') return false;
      // 비밀값이 들어 있으면 승인 카드 없이 executeToolCall의 차단 카드로 보낸다
      if (scanSecret(args.new_text)) return false;
      updateStepStatus(stepPrefix() + '바뀐 내용을 준비하는 중…');
      var oldP = null, shaP = '';
      try {
        var curP = await CS.github.readFile(ghCfg(), { repo: args.repo, path: args.path, ref: args.branch });
        oldP = curP.content; shaP = curP.sha || '';
      } catch (e) { oldP = null; }
      updateStepStatus('');
      if (oldP == null) return false; // executeToolCall이 오류 카드로 안내한다
      var patchedP = CS.github.applyExactPatch(oldP, args.old_text, args.new_text);
      if (!patchedP.ok) return false; // 오류 카드로 모델에 되돌려 준다
      if (scanSecret(patchedP.content)) return false;
      var norm = {
        repo: args.repo, path: args.path, branch: args.branch, sha: shaP, content: patchedP.content,
        message: String(args.message || '').trim() || ('Update ' + args.path), _patch: true,
        old_text: args.old_text, new_text: args.new_text
      };
      session.pending = { id: uid(), tool_call_id: call.id, call: call, args: norm, oldContent: oldP, exists: true, createdAt: Date.now() };
      session.updatedAt = Date.now();
      return true;
    }
    if (name === 'gh_delete_file') {
      updateStepStatus(stepPrefix() + '삭제할 파일을 확인하는 중…');
      var oldD = null, shaD = '';
      try {
        var curD = await CS.github.readFile(ghCfg(), { repo: args.repo, path: args.path, ref: args.branch });
        oldD = curD.content; shaD = curD.sha || '';
      } catch (e) { oldD = null; }
      updateStepStatus('');
      if (oldD == null) return false; // 없는 파일이면 executeToolCall이 오류 카드로 안내한다
      var delArgs = { repo: args.repo, path: args.path, branch: args.branch, message: String(args.message || '').trim() || ('Delete ' + args.path), sha: shaD };
      session.pending = { id: uid(), tool_call_id: call.id, call: call, args: delArgs, oldContent: oldD, exists: true, deleteFile: true, createdAt: Date.now() };
      session.updatedAt = Date.now();
      return true;
    }
    if (typeof args.content !== 'string') return false;
    // 비밀값이 들어 있으면 승인 카드도 띄우지 않고 바로 차단 경로로 보낸다
    if (scanSecret(args.content)) return false;
    updateStepStatus(stepPrefix() + '변경 내용을 준비하는 중…');
    var oldContent = null, exists = false;
    try {
      var cur = await CS.github.readFile(ghCfg(), { repo: args.repo, path: args.path, ref: args.branch });
      oldContent = cur.content; exists = true;
    } catch (e) { oldContent = null; }
    updateStepStatus('');
    session.pending = { id: uid(), tool_call_id: call.id, call: call, args: args, oldContent: oldContent, exists: exists, createdAt: Date.now() };
    session.updatedAt = Date.now();
    return true;
  }

  /* ────────────────────────────── LLM 스트리밍 ────────────────────────────── */
  function apiMessages(session) {
    var out = [];
    var sys = String(state.settings.systemPrompt || '').trim() || CS.DEFAULT_SYSTEM_PROMPT;
    // 저장소별 프로젝트 메모를 시스템 프롬프트에 붙인다
    var sessRepo = (session && session.repo) || state.settings.gh.repo || '';
    var notes = sessRepo ? projectNotes(sessRepo).trim() : '';
    if (notes) sys += '\n\n[프로젝트 메모 · ' + sessRepo + ']\n' + notes;
    // v1.3.1: 쓰기 없이 읽기/검색 도구만 4회 이상 연속 호출되면 다음 요청 시스템 메시지에 1줄 힌트를 덧붙인다
    if (state.turnCache && state.turnCache.nudgeActive) sys += '\n\n[진행 힌트]\n' + READ_NUDGE_TEXT;
    // v1.3.3: 핀 파일 컨텍스트 (핀된 파일이 있을 때만 · 없으면 예전과 동일하게 미첨부)
    if (state.turnPinnedText) sys += '\n\n' + state.turnPinnedText;
    // v1.3.4: 전역 메모리 — 토글이 ON이고 메모리가 1개 이상일 때만 자동 첨부 (0개면 미첨부)
    var mems = Array.isArray(state.settings.memories) ? state.settings.memories : [];
    if (state.settings.memoriesOn !== false && mems.length) {
      sys += '\n\n[전역 메모리 · ' + mems.length + '개]\n' + mems.map(function (x, i) { return (i + 1) + '. ' + x; }).join('\n') + '\n[/전역 메모리]';
    }
    out.push({ role: 'system', content: sys });
    session.messages.forEach(function (m) {
      if (m.streaming) return;
      if (m.hidden) return; // v1.3.1: 빈 assistant 메시지(요약 요청으로 대체됨)는 요청에서 제외
      if (m.role === 'user') {
        if (m.internal === 'summary') {
          out.push({ role: 'user', content: m.content });
        } else if (m.images && m.images.length) {
          var parts = [{ type: 'text', text: m.content || '이 이미지를 보고 설명해 줘.' }];
          m.images.forEach(function (u) { parts.push({ type: 'image_url', image_url: { url: u } }); });
          out.push({ role: 'user', content: parts });
        } else {
          out.push({ role: 'user', content: m.content });
        }
      } else if (m.role === 'assistant') {
        var o = { role: 'assistant', content: m.content || '' };
        if (m.tool_calls && m.tool_calls.length) o.tool_calls = m.tool_calls.map(function (c) {
          return { id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments || '{}' } };
        });
        out.push(o);
      } else if (m.role === 'tool') {
        out.push({ role: 'tool', tool_call_id: m.tool_call_id, name: m.name, content: m.content });
      }
    });
    return out;
  }

  var streamRaf = 0;
  var streamingMsg = null;
  function scheduleStreamRender(msg) {
    streamingMsg = msg;
    if (streamRaf) return;
    streamRaf = requestAnimationFrame(function () {
      streamRaf = 0;
      paintStreaming(streamingMsg);
    });
  }
  function paintStreaming(msg) {
    if (!msg || !msg.mid) return;
    var root = el.messages.querySelector('.msg[data-mid="' + msg.mid + '"]');
    if (!root) { renderMessages(); return; }
    var thinkingOpen = !!(msg.streaming && !msg.content);
    if (msg.reasoning) {
      var det = root.querySelector('details.thinking');
      if (!det) { renderMessages(); return; }
      var tb = det.querySelector('.thinking-body');
      if (tb && tb.textContent !== msg.reasoning) tb.textContent = msg.reasoning;
      var sm = det.querySelector('summary');
      var label = thinkingOpen ? '생각 중…' : '생각 과정';
      if (sm && sm.textContent !== label) sm.textContent = label;
      if (det.open !== thinkingOpen) det.open = thinkingOpen;
    }
    if (msg.content) {
      var node = root.querySelector('.md');
      if (!node) { renderMessages(); return; }
      node.innerHTML = CS.renderMarkdown(msg.content) + '<span class="cursor"></span>';
    }
    scrollToBottomIfNeeded();
  }

  /* v1.3.2: 중단(AbortController) 가능한 대기 — 429/502/503 재시도 백오프용 */
  function sleepAbortable(ms, signal) {
    return new Promise(function (resolve) {
      if (signal && signal.aborted) { resolve(true); return; }
      var done = false;
      var t = setTimeout(function () { finish(false); }, ms);
      function finish(aborted) {
        if (done) return; done = true;
        clearTimeout(t);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(aborted);
      }
      function onAbort() { finish(true); }
      if (signal) signal.addEventListener('abort', onAbort);
    });
  }

  async function streamCompletion(session, msg) {
    var base = baseUrlNow();
    var model = resolveModelForTurn(session);
    if (!base) throw new Error('API Base URL이 비어 있어요. 설정에서 Custom 프리셋의 Base URL을 입력해 주세요.');
    if (!model) throw new Error('모델 ID가 비어 있어요. 설정에서 모델을 고르거나 입력해 주세요.');
    // 일일 비용 상한: 이미 도달했으면 요청 자체를 막는다 (추가 과금 방지)
    var limitBefore = Number(state.settings.dailyLimitUsd) || 0;
    if (limitBefore > 0 && state.usage.todayUsd >= limitBefore) {
      throw new Error('오늘 비용 상한(' + fmtUsd(limitBefore) + ' · 지금 ' + fmtUsd(state.usage.todayUsd) + ')에 도달해서 요청을 막았어요. 설정 › 비용 추정에서 일일 한도를 올리면 계속할 수 있어요.');
    }
    var key = apiKeyNow();
    var headers = { 'Content-Type': 'application/json' };
    if (key) headers['Authorization'] = 'Bearer ' + key;
    var body = {
      model: model,
      messages: apiMessages(session),
      stream: true,
      tools: TOOL_DEFS,
      tool_choice: 'auto'
    };
    // Venice: 기본으로 붙는 약 1,500토큰 시스템 프롬프트를 끄고(기본값), 추론 토큰까지 감안해 max_tokens를 넉넉히 잡는다
    if (state.settings.preset === 'venice') {
      if (state.settings.veniceNoSystemPrompt !== false) {
        body.venice_parameters = { include_venice_system_prompt: false };
      }
      var mt = parseInt(state.settings.veniceMaxTokens, 10);
      if (mt > 0) body.max_tokens = mt;
    }
    // v1.3.2: 추론 강도(reasoning_effort) — 현재 모델이 지원하는 값일 때만 전송, 'default'면 파라미터 생략
    var effortForReq = CS.resolveEffort(state.settings.preset, model, state.settings.reasoningEffort);
    if (effortForReq.api) body.reasoning_effort = effortForReq.api;
    // v1.3.2: temperature — 기본값('default'/null/'')이 아니면 숫자로 전송
    if (CS.isTempSet(state.settings.temperature)) body.temperature = CS.clampTemperature(state.settings.temperature);
    // v1.3.4: 고급 샘플링 파라미터 — 기본값/빈 칸이면 미전송, 입력된 값만 body에 포함
    var smp = normalizeSampling(state.settings.sampling);
    if (typeof smp.topP === 'number') body.top_p = smp.topP;
    if (typeof smp.frequencyPenalty === 'number') body.frequency_penalty = smp.frequencyPenalty;
    if (typeof smp.presencePenalty === 'number') body.presence_penalty = smp.presencePenalty;
    if (typeof smp.seed === 'number') body.seed = smp.seed;
    // v1.3.2: 스트리밍 사용량 수집(마지막 빈 choices 청크의 usage) — 미지원 서버가 400을 주면 이 파라미터만 빼고 1회 폴백
    body.stream_options = { include_usage: true };
    var signal = state.abortCtrl ? state.abortCtrl.signal : undefined;
    var res = null;
    var retry = 0, maxRetry = 2, droppedStreamOpts = false;
    while (true) {
      try {
        res = await fetch(base + '/chat/completions', { method: 'POST', headers: headers, body: JSON.stringify(body), signal: signal });
      } catch (e) {
        if (e && (e.name === 'AbortError' || (signal && signal.aborted))) return { aborted: true };
        throw new Error('API 서버에 연결하지 못했어요: ' + base);
      }
      if (res.ok) break;
      var raw = '';
      try { raw = await res.text(); } catch (e) {}
      var m = '';
      try { var j = JSON.parse(raw); m = (j && j.error && (j.error.message || j.error)) || (j && j.message) || ''; } catch (e) {}
      if (!m) m = raw.slice(0, 300) || res.statusText;
      if (typeof m !== 'string') m = JSON.stringify(m);
      // stream_options 미지원 400 → stream_options만 빼고 1회 재시도
      if (res.status === 400 && body.stream_options && !droppedStreamOpts && /stream_options|include_usage/i.test(m + ' ' + raw)) {
        droppedStreamOpts = true;
        delete body.stream_options;
        continue;
      }
      // 일시 오류(429/502/503) → 지수 백오프 1s → 2s, 최대 2회 자동 재시도 (■ 중단 시 즉시 취소)
      if ((res.status === 429 || res.status === 502 || res.status === 503) && retry < maxRetry) {
        retry++;
        var waitMs = retry === 1 ? 1000 : 2000;
        updateStepStatus(stepPrefix() + '일시 오류 재시도 중 (' + retry + '/' + maxRetry + ')… HTTP ' + res.status);
        var abortedWait = await sleepAbortable(waitMs, signal);
        if (abortedWait) { updateStepStatus(''); return { aborted: true }; }
        continue;
      }
      var hint = res.status === 401 ? ' (API 키를 확인해 주세요)' : (res.status === 404 ? ' (Base URL과 모델 ID를 확인해 주세요)' : '');
      throw new Error('HTTP ' + res.status + ': ' + m + hint);
    }
    updateStepStatus(stepPrefix() + '응답 작성 중…');

    var callsByIndex = {};
    var sawAny = false;
    var usageRaw = null;
    var finishReason = '';
    function handleLine(line) {
      line = line.trim();
      if (!line || line.charAt(0) === ':') return;
      if (line.indexOf('data:') !== 0) return;
      var payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      var json;
      try { json = JSON.parse(payload); } catch (e) { return; }
      if (json.usage && typeof json.usage === 'object') {
        usageRaw = { in: Number(json.usage.prompt_tokens) || 0, out: Number(json.usage.completion_tokens) || 0 };
      }
      var choice = json.choices && json.choices[0];
      if (!choice) return;
      sawAny = true;
      if (choice.finish_reason) finishReason = String(choice.finish_reason);
      var delta = choice.delta || choice.message || {};
      // v1.3.2: 생각 과정(reasoning_content)은 본문과 분리해 msg.reasoning에 모은다 (API 히스토리에는 보내지 않음)
      var rcDelta = (typeof delta.reasoning_content === 'string' && delta.reasoning_content) ? delta.reasoning_content : ((typeof delta.reasoning === 'string' && delta.reasoning) ? delta.reasoning : '');
      if (rcDelta) {
        if (!msg.reasoning) { msg.reasoning = ''; renderMessages(); scrollToBottomIfNeeded(true); }
        msg.reasoning += rcDelta;
        scheduleStreamRender(msg);
      }
      if (typeof delta.content === 'string' && delta.content) {
        msg.content += delta.content;
        scheduleStreamRender(msg);
      }
      if (Array.isArray(delta.tool_calls)) {
        delta.tool_calls.forEach(function (tc, pos) {
          var idx = (tc.index != null) ? tc.index : pos;
          var entry = callsByIndex[idx];
          if (!entry) entry = callsByIndex[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
          if (tc.id) entry.id = tc.id;
          if (tc.function) {
            if (tc.function.name) entry.function.name += tc.function.name;
            if (tc.function.arguments) entry.function.arguments += tc.function.arguments;
          }
        });
      }
    }

    var ct = (res.headers.get('content-type') || '').toLowerCase();
    try {
      if (ct.indexOf('text/event-stream') !== -1 || ct.indexOf('stream') !== -1 || !res.body) {
        if (!res.body) throw new Error('응답 본문이 비어 있어요');
        var reader = res.body.getReader();
        var dec = new TextDecoder();
        var buf = '';
        while (true) {
          if (signal && signal.aborted) { try { reader.cancel(); } catch (e) {} return { aborted: true }; }
          var chunk = await reader.read();
          if (chunk.done) break;
          buf += dec.decode(chunk.value, { stream: true });
          var lines = buf.split(/\r?\n/);
          buf = lines.pop();
          for (var i = 0; i < lines.length; i++) handleLine(lines[i]);
        }
        if (buf) handleLine(buf);
        if (!sawAny) {
          // 일부 서버는 content-type을 stream으로 주고도 JSON 한 덩어리를 보낸다
          try {
            var j2 = JSON.parse(buf || '');
            if (j2 && j2.choices) applyNonStream(j2);
          } catch (e) {}
        }
      } else {
        var text = await res.text();
        var j = JSON.parse(text);
        applyNonStream(j);
      }
    } catch (e) {
      if (e && (e.name === 'AbortError' || (signal && signal.aborted))) return { aborted: true };
      throw e;
    }

    function applyNonStream(j) {
      if (j && j.usage && typeof j.usage === 'object') {
        usageRaw = { in: Number(j.usage.prompt_tokens) || 0, out: Number(j.usage.completion_tokens) || 0 };
      }
      var choice = j && j.choices && j.choices[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = String(choice.finish_reason);
      var m0 = choice.message || {};
      var rc0 = (typeof m0.reasoning_content === 'string' && m0.reasoning_content) ? m0.reasoning_content : ((typeof m0.reasoning === 'string' && m0.reasoning) ? m0.reasoning : '');
      if (rc0) msg.reasoning = (msg.reasoning || '') + rc0;
      if (typeof m0.content === 'string') { msg.content += m0.content; scheduleStreamRender(msg); }
      if (Array.isArray(m0.tool_calls)) {
        m0.tool_calls.forEach(function (tc, idx) {
          callsByIndex[idx] = {
            id: tc.id || '', type: 'function',
            function: { name: (tc.function && tc.function.name) || '', arguments: (tc.function && tc.function.arguments) || '{}' }
          };
        });
      }
    }

    var calls = Object.keys(callsByIndex).map(function (k) { return callsByIndex[k]; })
      .filter(function (c) { return c.function && c.function.name; })
      .map(function (c, i) {
        if (!c.id) c.id = 'call_' + i + '_' + Date.now().toString(36);
        if (!c.function.arguments) c.function.arguments = '{}';
        return c;
      });

    // usage 토큰 × 추정 단가 → 세션/오늘/누적 비용 기록 (usage가 없으면 글자 수로 추정)
    var uIn = usageRaw ? usageRaw.in : Math.ceil(JSON.stringify(body.messages || []).length / 4);
    var uOut = usageRaw ? usageRaw.out : Math.ceil(String(msg.content || '').length / 4);
    msg.model = model;
    msg.usage = { in: uIn, out: uOut, usd: 0, estimated: !usageRaw };
    var rec = recordUsage(model, uIn, uOut);
    msg.usage.usd = rec.usd;
    if (rec.limitReached) msg.usage.limitReached = true;

    return { aborted: false, tool_calls: calls, finish_reason: finishReason };
  }

  /* ────────────────────────────── 에이전트 루프 ────────────────────────────── */
  var agentIdleWaiters = [];
  function notifyAgentIdle() {
    var ws = agentIdleWaiters.splice(0);
    ws.forEach(function (fn) { try { fn(); } catch (e) {} });
  }
  function waitAgentIdle() {
    return new Promise(function (resolve) { agentIdleWaiters.push(resolve); });
  }
  function pushNote(text, isError) {
    var session = currentSession();
    if (!session) return;
    session.messages.push({ role: 'note', error: !!isError, content: text, mid: uid(), ts: Date.now() });
    session.updatedAt = Date.now();
    saveSessions();
    renderMessages();
    scrollToBottomIfNeeded(true);
  }

  function startBusy() {
    state.busy = true;
    state.abortCtrl = new AbortController();
    renderComposer();
  }
  function endBusy() {
    state.busy = false;
    state.abortCtrl = null;
    state.statusText = '';
    el.statusLine.hidden = true;
    saveSessions();
    renderComposer();
    renderMessages();
    scrollToBottomIfNeeded();
    notifyAgentIdle();
  }
  function stopGeneration() {
    // ■ 중단: 추가 지시 큐와 실행 중인 스트림을 함께 깔끔하게 정지한다
    var hadQueued = state.pendingSteer.length > 0;
    state.pendingSteer = [];
    if (state.autofix && state.autofix.active) {
      state.autofix.abort = true;
      if (state.abortCtrl) state.abortCtrl.abort();
      if (hadQueued) renderMessages();
      notifyAgentIdle();
      return;
    }
    if (!state.busy) { if (hadQueued) renderMessages(); return; }
    if (state.abortCtrl) state.abortCtrl.abort();
    if (hadQueued) renderMessages();
  }

  function handleRunError(session, e) {
    if (e && (e.name === 'AbortError')) return;
    var text = '오류: ' + ((e && e.message) ? e.message : String(e));
    session.messages.push({ role: 'note', error: true, content: text, mid: uid(), ts: Date.now() });
    session.updatedAt = Date.now();
  }

  /* 라운드 한도: 0 = 무제한(기본). 설정에 값이 없어도 무제한으로 본다. */
  function roundLimit() {
    var n = Number(state.settings.maxRounds);
    if (!isFinite(n) || n < 0) return 0;
    return Math.floor(n);
  }

  /* 추가 지시 큐(state.pendingSteer)를 다음 라운드 API 호출 직전에 messages에 반영한다. */
  function flushPendingSteer(session) {
    if (!state.pendingSteer || !state.pendingSteer.length) return false;
    var items = state.pendingSteer.splice(0);
    items.forEach(function (it) {
      var m = { role: 'user', content: it.content, mid: uid(), ts: Date.now(), steer: true };
      if (it.images && it.images.length) m.images = it.images;
      if (it.videoNote) m.videoNote = it.videoNote;
      session.messages.push(m);
    });
    session.updatedAt = Date.now();
    saveSessions();
    return true;
  }

  async function driveAgent(session) {
    var limit = roundLimit();
    // v1.3.3: 핀 파일이 있으면 이번 턴 시스템 메시지에 첨부할 내용을 준비한다 (캐시가 있으면 네트워크 없음)
    try { await preparePinnedContext(session); } catch (e) { state.turnPinnedText = ''; }
    while (true) {
      if (limit > 0 && state.turnRound >= limit) {
        // 유한 한도에 닿음: 큐에 남은 추가 지시가 있으면 먼저 반영해 두고 안내 + 계속하기 버튼
        if (flushPendingSteer(session)) renderMessages();
        session.messages.push({
          role: 'note',
          content: '도구 호출 ' + limit + '라운드 한도에 도달해서 멈췄어요. “계속하기”를 누르거나 “계속”이라고 보내면 이어서 진행해요.',
          action: 'continue-rounds',
          mid: uid(), ts: Date.now()
        });
        session.updatedAt = Date.now();
        saveSessions();
        renderMessages();
        scrollToBottomIfNeeded(true);
        return;
      }
      // 다음 라운드 API를 호출하기 직전에 작업 중 들어온 추가 지시를 messages에 반영한다
      if (flushPendingSteer(session)) {
        session.updatedAt = Date.now();
        saveSessions();
        renderMessages();
        scrollToBottomIfNeeded();
      }
      state.turnRound++;
      updateStepStatus(state.turnRound > 1 ? (state.turnRound + '라운드 · 응답 작성 중…') : '응답 작성 중…');
      var msg = { role: 'assistant', content: '', streaming: true, mid: uid(), ts: Date.now() };
      session.messages.push(msg);
      session.updatedAt = Date.now();
      renderMessages();
      scrollToBottomIfNeeded(true);
      var res;
      try {
        res = await streamCompletion(session, msg);
      } catch (e) {
        msg.streaming = false;
        if (!msg.content && !(msg.tool_calls && msg.tool_calls.length)) {
          var idx = session.messages.indexOf(msg);
          if (idx !== -1) session.messages.splice(idx, 1);
          session.updatedAt = Date.now();
          saveSessions();
          throw e;
        }
        msg.error = (e && e.message) ? e.message : String(e);
        session.updatedAt = Date.now();
        saveSessions();
        renderMessages();
        return;
      }
      msg.streaming = false;
      if (res && res.finish_reason) msg.finish_reason = res.finish_reason;
      if (res && res.tool_calls && res.tool_calls.length) msg.tool_calls = res.tool_calls;
      if (res && res.aborted) {
        msg.aborted = true;
        state.pendingSteer = [];
        updateStepStatus('');
        session.updatedAt = Date.now();
        saveSessions();
        renderMessages();
        return;
      }
      var hadText = !!(msg.content && msg.content.trim());
      if (!hadText && !(msg.tool_calls && msg.tool_calls.length)) msg.content = '(빈 응답)';
      session.updatedAt = Date.now();
      saveSessions();
      renderMessages();
      scrollToBottomIfNeeded();

      // 오늘 비용 상한에 도달했으면 도구 루프를 더 굴리지 않고 멈춘다
      if (msg.usage && msg.usage.limitReached) {
        state.pendingSteer = [];
        session.messages.push({
          role: 'note', content: '오늘 비용 상한(' + fmtUsd(Number(state.settings.dailyLimitUsd) || 0) + ' · 지금 ' + fmtUsd(state.usage.todayUsd) + ')에 도달해 여기서 멈췄어요. 한도를 올리면 계속할 수 있어요.',
          mid: uid(), ts: Date.now()
        });
        session.updatedAt = Date.now();
        saveSessions();
        renderMessages();
        scrollToBottomIfNeeded();
        return;
      }

      if (!msg.tool_calls || !msg.tool_calls.length) {
        // (1) 마지막 라운드에서 멈추기 직전에 추가 지시가 들어왔으면 끊지 않고 다음 라운드로 이어서 처리
        if (state.pendingSteer.length) continue;
        // (2) 도구만 호출하다 최종 답변 없이 끝난 경우, 한 번만 요약을 요청해 반드시 말로 끝내게 한다 (추가 라운드 1회 · 비용 상한은 streamCompletion이 검사)
        if (state.turnHadTools && !hadText && !state.summaryNudged) {
          state.summaryNudged = true;
          msg.content = '';
          msg.hidden = true;
          session.messages.push({ role: 'user', content: '지금까지 한 작업과 결과를 한국어 3줄 내로 요약해 줘.', internal: 'summary', mid: uid(), ts: Date.now() });
          session.updatedAt = Date.now();
          saveSessions();
          renderMessages();
          scrollToBottomIfNeeded(true);
          continue;
        }
        return;
      }
      state.turnHadTools = true;

      // 쓰기 전 확인 옵션: gh_write_file · patch_file 호출이 있으면 승인 대기
      var writeCall = null;
      for (var w = 0; w < msg.tool_calls.length; w++) {
        var wname = msg.tool_calls[w].function && msg.tool_calls[w].function.name;
        if (WRITE_TOOLS[wname] || DELETE_TOOLS[wname]) { writeCall = msg.tool_calls[w]; break; }
      }
      if (state.settings.gh.confirmWrite && writeCall) {
        var paused = await preparePending(session, writeCall);
        if (paused) {
          updateStepStatus('');
          saveSessions();
          renderMessages();
          scrollToBottomIfNeeded(true);
          return; // 승인/취소를 기다림
        }
      }

      for (var i = 0; i < msg.tool_calls.length; i++) {
        if (state.abortCtrl && state.abortCtrl.signal.aborted) break;
        await executeToolCall(session, msg.tool_calls[i]);
        renderMessages();
        scrollToBottomIfNeeded();
      }
    }
  }

  /* 사용자 메시지를 밀어 넣고 에이전트 루프를 한 턴 돌린다 (입력창·첨부 정리는 호출한 쪽에서) */
  async function runAgentPrompt(session, text, images, videoNote) {
    var m = { role: 'user', content: text, mid: uid(), ts: Date.now() };
    if (images && images.length) m.images = images;
    if (videoNote) m.videoNote = videoNote;
    session.messages.push(m);
    if (session.title === '새 대화') session.title = (text || (videoNote ? '🎬 ' + videoNote : '사진 첨부')).replace(/\s+/g, ' ').slice(0, 32);
    if (!session.repo && state.settings.gh.repo) session.repo = state.settings.gh.repo;
    session.updatedAt = Date.now();
    state.turnRound = 0;
    state.summaryNudged = false;
    state.turnHadTools = false;
    state.turnCache = newTurnCache();
    state.turnCheckpoint = null;
    state.pendingSteer = [];
    saveSessions();
    renderAll();
    scrollToBottom(true);
    startBusy();
    try {
      await driveAgent(session);
      // 마지막 라운드가 끝난 직후에 들어온 추가 지시도 끊지 않고 이어서 처리
      while (state.pendingSteer.length && state.abortCtrl && !state.abortCtrl.signal.aborted) {
        await driveAgent(session);
      }
    } catch (e) {
      handleRunError(session, e);
      renderMessages();
    } finally {
      endBusy();
    }
  }

  /* v1.3.1: 작업 중(■ 중단 옆 ↑) 보낸 추가 지시 — 말풍선은 바로 띄우고 큐에 쌓아 다음 라운드 직전에 반영 */
  function queueSteer(text, images, videoNote) {
    var session = currentSession();
    if (!session || !state.busy) return;
    if (session.pending) { toast('커밋 승인 또는 취소를 먼저 눌러 주세요'); return; }
    var hasAtt = !!(images && images.length);
    if (!text && !hasAtt) return;
    state.pendingSteer.push({
      content: text || (videoNote ? '🎬 ' + videoNote : '첨부한 이미지를 확인해 줘.'),
      images: hasAtt ? images : null,
      videoNote: videoNote || '',
      at: Date.now()
    });
    if (state.attachments.length) { state.attachments = []; renderAttachRow(); }
    el.input.value = '';
    autoGrow();
    closeSlashPalette();
    clearDraft();
    renderMessages();
    scrollToBottom(true);
    toast('추가 지시를 보냈어요 · 지금 단계가 끝나면 바로 반영돼요');
  }

  async function sendMessage(raw) {
    var text = String(raw == null ? '' : raw).trim();
    var images = state.attachments.map(function (a) { return a.dataUrl; });
    var frameCounts = {};
    state.attachments.forEach(function (a) { if (a.kind === 'frame') frameCounts[a.videoName || 'video'] = (frameCounts[a.videoName || 'video'] || 0) + 1; });
    var videoNote = Object.keys(frameCounts).map(function (n) { return n + ' (' + frameCounts[n] + '프레임)'; }).join(', ');
    if (!text && !images.length) return;
    // v1.3.4: “기억해 줘: …” / “기억해줘: …” → 전역 메모리에 자동 저장 + 짧은 토스트
    var memCmd = extractMemoryCommand(text);
    if (memCmd) {
      addMemory(memCmd);
      toast('메모리에 저장했어요');
    }
    // v1.3.1: 작업 중에도 입력창·전송(↑)을 잠그지 않는다 — 추가 지시는 큐에 쌓아 다음 라운드에 반영
    if (state.busy) { queueSteer(text, images.length ? images : null, videoNote); return; }
    var session = currentSession();
    if (!session) session = newSession();
    if (session.pending) { toast('커밋 승인 또는 취소를 먼저 눌러 주세요'); return; }
    if (images.length) { state.attachments = []; renderAttachRow(); }
    el.input.value = '';
    autoGrow();
    closeSlashPalette();
    clearDraft();
    await runAgentPrompt(session, text, images.length ? images : null, videoNote);
  }

  /* 유한 라운드 한도에 멈췄을 때 “계속하기” 버튼 — 턴을 새로 세어 이어서 진행한다 */
  async function continueRounds() {
    var session = currentSession();
    if (!session || state.busy || (state.autofix && state.autofix.active)) return;
    if (session.pending) { toast('커밋 승인 또는 취소를 먼저 눌러 주세요'); return; }
    for (var i = session.messages.length - 1; i >= 0; i--) {
      var m = session.messages[i];
      if (m.role === 'note' && m.action === 'continue-rounds' && !m.actionDone) { m.actionDone = true; break; }
    }
    state.turnRound = 0;
    saveSessions();
    renderMessages();
    startBusy();
    try {
      state.turnCheckpoint = null;
      await driveAgent(session);
      while (state.pendingSteer.length && state.abortCtrl && !state.abortCtrl.signal.aborted) {
        await driveAgent(session);
      }
    } catch (e) {
      handleRunError(session, e);
      renderMessages();
    } finally {
      endBusy();
    }
  }

  /* v1.3.2: 다시 생성 — 마지막 user 요청은 그대로 두고 그 뒤 응답(도구 흐름 포함)을 지운 뒤 같은 요청으로 다시 돌린다 */
  async function regenerateLast() {
    var session = currentSession();
    if (!session || state.busy || (state.autofix && state.autofix.active)) return;
    if (session.pending) { toast('커밋 승인 또는 취소를 먼저 눌러 주세요'); return; }
    var msgs = session.messages;
    var li = -1;
    for (var i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user' && !msgs[i].internal) { li = i; break; }
    }
    if (li === -1) { toast('다시 생성할 질문이 없어요'); return; }
    msgs.length = li + 1;
    state.editingUserMid = '';
    state.turnRound = 0;
    state.summaryNudged = false;
    state.turnHadTools = false;
    state.turnCache = newTurnCache();
    state.turnCheckpoint = null;
    state.pendingSteer = [];
    session.updatedAt = Date.now();
    saveSessions();
    renderAll();
    scrollToBottom(true);
    startBusy();
    try {
      await driveAgent(session);
      while (state.pendingSteer.length && state.abortCtrl && !state.abortCtrl.signal.aborted) await driveAgent(session);
    } catch (e) {
      handleRunError(session, e);
      renderMessages();
    } finally {
      endBusy();
    }
  }

  /* v1.3.2: 내 질문 수정 — 말풍선을 편집 상자로 바꾼다 */
  function startEditUser(mid) {
    if (state.busy) { toast('작업이 끝난 뒤에 수정할 수 있어요'); return; }
    if (!mid) return;
    state.editingUserMid = mid;
    renderMessages();
    var ta = document.getElementById('editUserInput');
    if (ta) { ta.focus(); try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {} }
  }
  async function editUserAndResend(mid) {
    var session = currentSession();
    if (!session || state.busy || (state.autofix && state.autofix.active)) return;
    if (session.pending) { toast('커밋 승인 또는 취소를 먼저 눌러 주세요'); return; }
    var ta = document.getElementById('editUserInput');
    var text = ta ? String(ta.value || '').trim() : '';
    if (!text) { toast('수정할 내용을 입력해 주세요'); return; }
    var idx = -1;
    for (var i = 0; i < session.messages.length; i++) if (session.messages[i].mid === mid && session.messages[i].role === 'user') { idx = i; break; }
    if (idx === -1) { state.editingUserMid = ''; renderMessages(); return; }
    var old = session.messages[idx];
    // 해당 질문과 그 이후 메시지를 정리하고 수정된 내용으로 다시 보낸다
    session.messages.length = idx;
    state.editingUserMid = '';
    session.updatedAt = Date.now();
    saveSessions();
    renderAll();
    await runAgentPrompt(session, text, (old.images && old.images.length) ? old.images : null, old.videoNote || '');
  }

  /* v1.3.2: max_tokens 잘림(finish_reason=length) 응답 이어서 쓰기 */
  async function continueWriting(mid) {
    var session = currentSession();
    if (!session || state.busy || (state.autofix && state.autofix.active)) return;
    if (session.pending) { toast('커밋 승인 또는 취소를 먼저 눌러 주세요'); return; }
    var target = null;
    for (var i = 0; i < session.messages.length; i++) {
      var m = session.messages[i];
      if (m.role === 'assistant' && m.mid === mid) { target = m; break; }
    }
    if (!target) {
      for (var j = session.messages.length - 1; j >= 0; j--) {
        var m2 = session.messages[j];
        if (m2.role === 'assistant' && m2.finish_reason === 'length' && !m2.continued) { target = m2; break; }
      }
    }
    if (!target || target.continued) return;
    target.continued = true;
    session.updatedAt = Date.now();
    saveSessions();
    renderMessages();
    await runAgentPrompt(session, '이전 응답이 중간에 잘렸어. 마지막 문장 바로 다음부터 중복 없이 이어서 써 줘.', null);
  }

  async function confirmWrite() {
    var session = currentSession();
    if (!session || !session.pending || state.busy) return;
    var p = session.pending;
    session.pending = null;
    saveSessions();
    renderMessages();
    startBusy();
    try {
      await executeToolCall(session, p.call);
      renderMessages();
      scrollToBottomIfNeeded();
      await driveAgent(session);
    } catch (e) {
      handleRunError(session, e);
      renderMessages();
    } finally {
      endBusy();
    }
  }

  async function cancelWrite() {
    var session = currentSession();
    if (!session || !session.pending || state.busy) return;
    var p = session.pending;
    session.pending = null;
    var pname = (p.call && p.call.function && p.call.function.name) || 'gh_write_file';
    var ptarget = p.multi ? ((p.args.files || []).length + '개 파일') : (p.args.path || '');
    pushToolMessage(session, p.call, pname,
      JSON.stringify({ ok: false, cancelled: true, error: '사용자가 커밋을 취소했어요.' }),
      { ok: false, blocked: false, label: toolLabel(pname), target: ptarget, summary: '사용자가 커밋을 취소했어요', detailsText: '사용자가 커밋을 취소했어요.', diff: null });
    saveSessions();
    renderMessages();
    scrollToBottomIfNeeded();
    startBusy();
    try {
      await driveAgent(session);
    } catch (e) {
      handleRunError(session, e);
      renderMessages();
    } finally {
      endBusy();
    }
  }

  /* ────────────────────────────── 자동 오류 수정 루프 ────────────────────────────── */
  async function pollForNewRun(repo, prevRunId) {
    var maxPolls = 60; // 3초 × 60 = 최대 3분
    for (var i = 0; i < maxPolls; i++) {
      if (state.autofix.abort) return { aborted: true };
      el.statusLine.textContent = '자동 오류 수정 · 새 빌드 기다리는 중 (' + (i + 1) + '/' + maxPolls + ') · 시도 ' + state.autofix.cycle + '/' + state.autofix.max;
      el.statusLine.hidden = false;
      var out = null;
      try { out = await CS.github.listRuns(ghCfg(), { repo: repo, per_page: 5 }); } catch (e) { out = null; }
      if (out && out.runs && out.runs.length) {
        var newer = out.runs.filter(function (r) { return Number(r.id) > Number(prevRunId); })
          .sort(function (a, b) { return Number(b.id) - Number(a.id); })[0];
        if (newer) {
          var stateTxt = newer.status === 'completed' ? ('완료 (' + (newer.conclusion || '?') + ')') : (newer.status || '대기');
          el.statusLine.textContent = '자동 오류 수정 · run #' + (newer.run_number || newer.id) + ' ' + stateTxt + ' · 시도 ' + state.autofix.cycle + '/' + state.autofix.max;
          if (newer.status === 'completed' && newer.conclusion) {
            noteRunCompletion({ found: true, repo: repo, conclusion: newer.conclusion, run: newer, jobs: [],
              summary: '빌드 ' + (newer.conclusion === 'success' ? '성공' : '실패') + ' (run #' + (newer.run_number || newer.id) + ' · ' + newer.name + ')' });
            return { run: newer };
          }
        }
      }
      await new Promise(function (r) { setTimeout(r, 3000); });
    }
    return { timeout: true };
  }

  /* 실패한 Actions 실행을 로그 읽기 → 수정 커밋 → 재빌드 폴링까지 최대 3회 자동으로 돈다 */
  async function startAutoFix(runId, label) {
    if (state.busy || state.autofix.active) { toast('지금 작업 중이에요'); return; }
    if (!state.settings.autoFix) { toast('설정에서 자동 오류 수정이 꺼져 있어요'); return; }
    if (!state.settings.gh.pat || !state.settings.gh.repo) { toast('GitHub 토큰과 저장소를 먼저 설정해 주세요'); return; }
    var session = currentSession() || newSession();
    // 자동 수정 진행 상황(승인 카드·상태)을 채팅에서 바로 보도록 시트를 닫는다
    closeOverlay('logOverlay');
    closeOverlay('githubOverlay');
    closeOverlay('commitsOverlay');
    state.autofix = { active: true, abort: false, cycle: 0, max: CS.MAX_AUTOFIX, runId: Number(runId) || 0 };
    renderComposer();
    var repo = state.settings.gh.repo;
    var prevRunId = state.autofix.runId;
    var curLabel = label || String(prevRunId);
    try {
      while (state.autofix.cycle < state.autofix.max) {
        if (state.autofix.abort) break;
        state.autofix.cycle++;
        var prompt = 'AGENT: autofix — GitHub Actions 실행 #' + curLabel + '이(가) 실패했어요. gh_get_run_logs로 실패 로그를 읽고 원인을 찾아서 파일을 고친 뒤 커밋해 주세요. 고친 다음 다시 빌드 결과도 확인해 주세요. (자동 오류 수정 ' + state.autofix.cycle + '/' + state.autofix.max + ')';
        await runAgentPrompt(session, prompt, null);
        // 커밋 확인 대기 중이거나 다른 작업이 이어지면 끝날 때까지 기다린다 (중단 버튼 누르면 빠져나옴)
        while (state.busy || (currentSession() && currentSession().pending)) {
          if (state.autofix.abort) break;
          await waitAgentIdle();
        }
        if (state.autofix.abort) break;
        var poll = await pollForNewRun(repo, prevRunId);
        if (poll.aborted) break;
        if (poll.timeout) {
          pushNote('새 빌드가 시작되지 않아 자동 오류 수정 루프를 멈췄어요.');
          break;
        }
        var run = poll.run;
        prevRunId = run.id;
        if (run.conclusion === 'success') {
          pushNote('✅ 자동 수정 완료: 새 빌드 #' + (run.run_number || run.id) + ' 성공 (' + state.autofix.cycle + '회 시도)');
          break;
        }
        if (state.autofix.cycle >= state.autofix.max) {
          pushNote('자동 수정 ' + state.autofix.max + '회 시도 후에도 빌드가 실패했어요. 최근 로그를 확인해 주세요.');
          break;
        }
        curLabel = String(run.run_number || run.id);
      }
      if (state.autofix.abort) pushNote('자동 오류 수정 루프를 중단했어요.');
    } catch (e) {
      pushNote('자동 오류 수정 중 오류: ' + ((e && e.message) ? e.message : String(e)), true);
    } finally {
      state.autofix.active = false;
      state.autofix.abort = false;
      el.statusLine.hidden = true;
      saveSessions();
      renderComposer();
      renderMessages();
    }
  }

  /* ────────────────────────────── 사진 첨부 (비전) ────────────────────────────── */
  function fileToResizedDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, h = img.naturalHeight;
          var maxSide = CS.IMAGE_MAX_SIDE;
          var scale = Math.min(1, maxSide / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
          var canvas = document.createElement('canvas');
          canvas.width = cw; canvas.height = ch;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cw, ch);
          ctx.drawImage(img, 0, 0, cw, ch);
          URL.revokeObjectURL(url);
          resolve({ dataUrl: canvas.toDataURL('image/jpeg', 0.85), width: cw, height: ch });
        } catch (e) { URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('이미지를 읽지 못했어요')); };
      img.src = url;
    });
  }

  async function addAttachmentFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var dropped = 0, rejected = 0;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var isVideo = (f.type && f.type.indexOf('video/') === 0) || /\.(mp4|mov|webm|m4v)$/i.test(f.name || '');
      if (isVideo) {
        // 영상 → <video>+<canvas>로 핵심 프레임 4~8장 추출
        var room = CS.MAX_TOTAL_IMAGES - state.attachments.length;
        if (room < 4) { toast('이미지는 최대 ' + CS.MAX_TOTAL_IMAGES + '장까지 보낼 수 있어요 (' + Math.max(0, room) + '자리 남음)'); rejected++; continue; }
        try {
          toast('영상에서 핵심 프레임을 뽑는 중…');
          var vf = await CS.veniceMedia.extractVideoFrames(f, Math.min(CS.VIDEO_FRAMES, 8, room), CS.FRAME_MAX_SIDE);
          vf.frames.forEach(function (fr, k) {
            state.attachments.push({ id: uid(), dataUrl: fr.dataUrl, width: fr.width, height: fr.height, kind: 'frame', videoName: f.name || 'video', t: fr.t, frameIndex: k });
          });
          toast('영상 ' + (f.name || '') + ' → 핵심 프레임 ' + vf.frames.length + '장 추출 (' + (Math.round(vf.duration * 10) / 10) + '초)');
        } catch (e) { dropped++; toast(e.message || '영상을 읽지 못했어요'); }
        continue;
      }
      if (f.type && f.type.indexOf('image/') !== 0) { rejected++; continue; }
      var photoCount = state.attachments.filter(function (a) { return a.kind !== 'frame'; }).length;
      if (photoCount >= CS.MAX_IMAGES) { toast('사진은 최대 ' + CS.MAX_IMAGES + '장까지 첨부돼요'); rejected++; continue; }
      if (state.attachments.length >= CS.MAX_TOTAL_IMAGES) { toast('이미지는 최대 ' + CS.MAX_TOTAL_IMAGES + '장까지 보낼 수 있어요'); rejected++; continue; }
      try {
        var r = await fileToResizedDataUrl(f);
        state.attachments.push({ id: uid(), dataUrl: r.dataUrl, width: r.width, height: r.height, name: f.name || 'image.jpg', kind: 'image' });
      } catch (e) { dropped++; }
    }
    if (dropped) toast(dropped + '장을 읽지 못했어요');
    renderAttachRow();
  }

  function renderAttachRow() {
    if (!el.attachRow) return;
    var list = state.attachments;
    var frames = list.filter(function (a) { return a.kind === 'frame'; });
    var photoCount = list.length - frames.length;
    el.attachRow.hidden = !list.length;
    el.attachRow.innerHTML = list.map(function (a) {
      var isFrame = a.kind === 'frame';
      var badge = isFrame ? '<span class="attach-badge">▶ ' + esc(String(Math.round((a.t || 0) * 10) / 10)) + 's</span>' : '';
      return '<div class="attach-item' + (isFrame ? ' frame' : '') + '" data-attach-id="' + esc(a.id) + '" title="' + esc(isFrame ? (a.videoName || 'video') : (a.name || '사진')) + '">' +
        '<img src="' + esc(a.dataUrl) + '" alt="' + (isFrame ? '영상 프레임' : '첨부 사진') + '">' + badge +
        '<button type="button" class="attach-x" data-action="remove-attach" data-id="' + esc(a.id) + '" aria-label="첨부 삭제">✕</button>' +
        '</div>';
    }).join('') +
      '<span class="attach-count">사진 ' + photoCount + '/' + CS.MAX_IMAGES + (frames.length ? ' · 영상 프레임 ' + frames.length + '장' : '') + ' · 최대 ' + CS.MAX_TOTAL_IMAGES + '장 · ' + CS.IMAGE_MAX_SIDE + 'px</span>';
  }

  /* ────────────────────────────── v1.3.3: 저장소별 자동 모델 · 추론 강도 매핑 ────────────────────────────── */
  function repoProfileRaw(repo) {
    var p = repo && state.settings.repoProfiles ? state.settings.repoProfiles[repo] : null;
    return (p && typeof p === 'object') ? p : null;
  }
  function repoProfileSummary(prof) {
    if (!prof) return '';
    var parts = [];
    if (prof.preset && CS.PRESETS[prof.preset]) parts.push(CS.PRESETS[prof.preset].name);
    if (prof.model) parts.push(prof.model);
    if (prof.reasoningEffort) parts.push('추론 ' + (prof.reasoningEffort === 'default' ? '기본값' : CS.effortLabel(prof.reasoningEffort)));
    return parts.join(' · ') || '기본값';
  }
  function currentModelProfileSnapshot() {
    return { preset: state.settings.preset, model: modelNow(), reasoningEffort: state.settings.reasoningEffort };
  }
  function renderRepoProfileUi() {
    if (!el.repoProfileLabel) return;
    var repo = state.settings.gh.repo || '';
    var prof = repoProfileRaw(repo);
    el.repoProfileLabel.textContent = !repo ? '저장소를 선택하세요' : (prof ? repoProfileSummary(prof) : '저장 안 됨');
    if (el.btnRepoProfileSave) el.btnRepoProfileSave.disabled = !repo;
    if (el.btnRepoProfileClear) el.btnRepoProfileClear.disabled = !prof;
    if (el.repoProfileHint) el.repoProfileHint.textContent = prof ? ('지금 저장됨: ' + repoProfileSummary(prof) + ' — 이 저장소를 고를 때마다 자동 적용해요.') : '저장소를 바꾸면 이 기본값(프리셋 · 모델 · 추론 강도)을 자동으로 적용해요.';
  }
  function saveRepoProfileFor(repo) {
    if (!repo) { toast('저장소를 먼저 선택해 주세요'); return null; }
    var prof = currentModelProfileSnapshot();
    state.settings.repoProfiles[repo] = prof;
    saveSettings(); flashSaved();
    renderRepoProfileUi();
    toast('저장소 기본 저장 · ' + repo.split('/').pop() + ' → ' + repoProfileSummary(prof));
    return prof;
  }
  function clearRepoProfileFor(repo) {
    if (!repo || !state.settings.repoProfiles[repo]) return;
    delete state.settings.repoProfiles[repo];
    saveSettings(); flashSaved();
    renderRepoProfileUi();
    toast('저장소 기본 해제 · ' + repo.split('/').pop());
  }
  function applyRepoProfile(repo) {
    var prof = repoProfileRaw(repo);
    if (!prof) { renderRepoProfileUi(); return false; }
    if (prof.preset && CS.PRESETS[prof.preset]) {
      state.settings.preset = prof.preset;
      if (prof.model) state.settings.models[prof.preset] = prof.model;
    } else if (prof.model) {
      state.settings.models[state.settings.preset] = prof.model;
    }
    state.settings.reasoningEffort = prof.reasoningEffort || CS.defaultEffortFor(state.settings.preset);
    normalizeEffort(true);
    saveSettings();
    renderTopbar();
    if (el.settingsOverlay && !el.settingsOverlay.hidden) renderSettings();
    renderRepoProfileUi();
    toast('저장소 기본: ' + repoProfileSummary(currentModelProfileSnapshot()) + ' 적용');
    return true;
  }

  /* ────────────────────────────── v1.3.3: 컨텍스트 파일 핀 고정 ────────────────────────────── */
  function pinsFor(repo) {
    var p = repo && state.projects ? state.projects[repo] : null;
    if (!p || !Array.isArray(p.pins)) return [];
    return p.pins.filter(function (x) { return typeof x === 'string' && x; }).slice(0, CS.MAX_PINS);
  }
  function savePins(repo, pins) {
    if (!repo) return;
    if (!state.projects[repo]) state.projects[repo] = { notes: '', updatedAt: 0 };
    state.projects[repo].pins = pins.slice(0, CS.MAX_PINS);
    state.projects[repo].updatedAt = Date.now();
    saveProjects();
    state.pinCache = null;
  }
  function togglePin(path) {
    var repo = state.settings.gh.repo;
    if (!repo || !path) { toast('저장소를 먼저 선택해 주세요'); return; }
    var pins = pinsFor(repo);
    var i = pins.indexOf(path);
    if (i !== -1) {
      pins.splice(i, 1);
      savePins(repo, pins);
      toast('핀 해제 · ' + path);
    } else {
      if (pins.length >= CS.MAX_PINS) { toast('핀은 최대 ' + CS.MAX_PINS + '개까지 고정할 수 있어요'); return; }
      pins.push(path);
      savePins(repo, pins);
      toast('📌 핀 고정 · ' + path + ' (' + pins.length + '/' + CS.MAX_PINS + ')');
    }
    renderPinBar();
    if (state.gh.tab === 'files') renderGhFiles();
    updateFilePinButton();
  }
  function renderPinBar() {
    if (!el.pinBar) return;
    var repo = state.settings.gh.repo || '';
    var pins = pinsFor(repo);
    if (!pins.length) { el.pinBar.hidden = true; return; }
    el.pinBar.hidden = false;
    el.pinCount.textContent = String(pins.length);
    el.pinList.hidden = !state.pinOpen;
    el.pinBarToggle.classList.toggle('open', !!state.pinOpen);
    el.pinBarToggle.setAttribute('aria-expanded', state.pinOpen ? 'true' : 'false');
    el.pinList.innerHTML = pins.map(function (p) {
      return '<div class="pin-item"><button type="button" class="pin-open" data-action="pin-open" data-path="' + esc(p) + '">📄 ' + esc(p) + '</button>' +
        '<button type="button" class="pin-x" data-action="pin-remove" data-path="' + esc(p) + '" aria-label="핀 해제">✕</button></div>';
    }).join('') + '<div class="hint pin-hint">채팅을 보내면 이 파일들의 내용을 AI 컨텍스트에 자동으로 첨부해요 (최대 ' + CS.MAX_PINS + '개 · 각 파일 앞부분 ' + CS.PIN_FILE_MAX.toLocaleString() + '자 · 총합 ' + CS.PIN_TOTAL_MAX.toLocaleString() + '자 상한).</div>';
  }
  function updateFilePinButton() {
    if (!el.btnFilePin) return;
    var f = state.gh.currentFile;
    if (!f || !f.path) { el.btnFilePin.hidden = true; return; }
    el.btnFilePin.hidden = false;
    var on = pinsFor(state.settings.gh.repo).indexOf(f.path) !== -1;
    el.btnFilePin.textContent = on ? '📍 핀 해제' : '📌 핀 고정';
  }
  async function refreshPinCache(repo) {
    repo = repo || state.settings.gh.repo || '';
    var pins = pinsFor(repo);
    if (!repo || !pins.length) { state.pinCache = null; return null; }
    var files = {};
    for (var i = 0; i < pins.length; i++) {
      try {
        var r = await CS.github.readFile(ghCfg(), { repo: repo, path: pins[i], ref: state.settings.gh.branch || undefined });
        files[pins[i]] = { content: String(r.content || ''), fullLen: String(r.content || '').length, sha: r.sha || '' };
      } catch (e) { files[pins[i]] = null; }
    }
    state.pinCache = { repo: repo, files: files, at: Date.now() };
    return state.pinCache;
  }
  /* 핀 파일 내용을 시스템 메시지에 붙일 문자열로 만든다. 각 파일 앞부분 안전 절단 + 총합 상한 안내 */
  function buildPinnedContextText(repo) {
    var pins = pinsFor(repo);
    if (!pins.length) return '';
    var cache = state.pinCache;
    if (!cache || cache.repo !== repo) return '';
    var lines = ['[핀 파일 · ' + repo + ' · ' + pins.length + '개 · 파일당 최대 ' + CS.PIN_FILE_MAX + '자 / 총합 ' + CS.PIN_TOTAL_MAX + '자]'];
    var total = 0, included = 0, cutAll = false;
    pins.forEach(function (p) {
      var entry = cache.files ? cache.files[p] : null;
      if (!entry) { lines.push('--- ' + p + ' (불러오지 못했어요) ---'); return; }
      if (cutAll) { lines.push('--- ' + p + ' (총합 상한 ' + CS.PIN_TOTAL_MAX + '자 초과로 생략) ---'); return; }
      var content = entry.content || '';
      var room = CS.PIN_TOTAL_MAX - total;
      var per = Math.min(CS.PIN_FILE_MAX, room);
      if (per <= 0) { lines.push('--- ' + p + ' (총합 상한 ' + CS.PIN_TOTAL_MAX + '자 초과로 생략) ---'); cutAll = true; return; }
      var cut = false;
      if (content.length > per) { content = content.slice(0, per); cut = true; }
      total += content.length; included++;
      if (content.length >= room) cutAll = true;
      lines.push('--- ' + p + (cut ? ' (앞부분 ' + content.length + '자만 · 원문 ' + entry.fullLen + '자)' : '') + ' ---');
      lines.push(content);
    });
    lines.push('[/핀 파일] 위 핀 파일을 참고해서 답해 줘. (첨부 ' + included + '개 · ' + total + '자' + (cutAll ? ' · 총합 상한 ' + CS.PIN_TOTAL_MAX + '자' : '') + ')');
    return lines.join('\n');
  }
  async function preparePinnedContext(session) {
    var repo = state.settings.gh.repo || (session && session.repo) || '';
    var pins = pinsFor(repo);
    if (!repo || !pins.length) { state.turnPinnedText = ''; return; }
    var cache = state.pinCache;
    var missing = !cache || cache.repo !== repo || pins.some(function (p) { return !(cache.files && p in cache.files); });
    if (missing) {
      if (!state.settings.gh.pat) state.pinCache = { repo: repo, files: {}, at: Date.now() };
      else await refreshPinCache(repo);
    }
    state.turnPinnedText = buildPinnedContextText(repo);
  }

  /* ────────────────────────────── v1.3.3: 체크포인트 1탭 복원 ────────────────────────────── */
  function findCheckpointById(session, id) {
    if (!session || !id) return null;
    var arr = Array.isArray(session.checkpoints) ? session.checkpoints : [];
    for (var i = arr.length - 1; i >= 0; i--) if (arr[i] && arr[i].id === id) return arr[i];
    var msgs = session.messages || [];
    for (var j = msgs.length - 1; j >= 0; j--) {
      var m = msgs[j];
      if (m.role === 'tool' && m.meta && m.meta.checkpoint && m.meta.checkpoint.id === id) return m.meta.checkpoint;
    }
    return null;
  }
  function syncCheckpoint(session, cp) {
    if (!session || !cp) return;
    (session.checkpoints || []).forEach(function (x) { if (x && x.id === cp.id) { x.restored = !!cp.restored; x.restoreCommit = cp.restoreCommit || ''; x.restoredAt = cp.restoredAt || 0; } });
    (session.messages || []).forEach(function (m) {
      if (m.role === 'tool' && m.meta && m.meta.checkpoint && m.meta.checkpoint.id === cp.id) {
        m.meta.checkpoint.restored = !!cp.restored; m.meta.checkpoint.restoreCommit = cp.restoreCommit || ''; m.meta.checkpoint.restoredAt = cp.restoredAt || 0;
      }
    });
  }
  function latestCheckpoint(session) {
    if (!session) return null;
    var arr = Array.isArray(session.checkpoints) ? session.checkpoints : [];
    for (var i = arr.length - 1; i >= 0; i--) if (arr[i] && !arr[i].restored) return arr[i];
    return null;
  }
  async function doCheckpointRestore(cpId) {
    if (state.busy || (state.autofix && state.autofix.active)) { toast('지금 작업 중이에요 — 끝난 뒤에 누르면 돼요'); return; }
    var session = currentSession();
    var cp = findCheckpointById(session, cpId);
    if (!cp) { toast('체크포인트를 찾지 못했어요'); return; }
    if (cp.restored) { toast('이미 작업 전으로 되돌렸어요'); return; }
    state.cpConfirm = null;
    if (!state.settings.gh.pat) { toast('GitHub 토큰이 없어요'); return; }
    try {
      var res = await CS.github.restoreCommit(ghCfg(), { repo: cp.repo, branch: cp.branch || undefined, sha: cp.sha, message: cp.label || '' });
      cp.restored = true;
      cp.restoreCommit = res.commit || '';
      cp.restoredAt = Date.now();
      syncCheckpoint(session, cp);
      state.gh.files = null;
      renderMessages();
      toast('작업 전으로 되돌렸어요 · 복원 커밋 ' + String(res.commit || '').slice(0, 7));
      pushNote('↩ 작업 전(' + String(cp.sha || '').slice(0, 7) + ' · ' + (cp.branch || 'main') + ')으로 되돌리는 복원 커밋 ' + String(res.commit || '').slice(0, 7) + '을 만들었어요.');
    } catch (e) {
      toast('되돌리기 실패 · ' + ((e && e.message) ? e.message : e));
    }
  }

  /* ────────────────────────────── v1.3.3: 슬래시 퀵 명령 팔레트 ────────────────────────────── */
  function slashCommands() { return CS.SLASH_COMMANDS || []; }
  function renderSlashList(filter) {
    if (!el.slashList) return;
    var q = String(filter || '').toLowerCase();
    var list = slashCommands().filter(function (c) {
      if (!q) return true;
      return c.cmd.slice(1).indexOf(q) === 0;
    });
    el.slashList.innerHTML = list.map(function (c) {
      return '<button type="button" class="slash-item" role="option" data-slash="' + esc(c.cmd) + '">' +
        '<span class="slash-cmd">' + esc(c.cmd) + '</span>' +
        '<span class="slash-text"><b>' + esc(c.label) + '</b><small>' + esc(c.desc) + '</small></span></button>';
    }).join('') || '<div class="hint">일치하는 명령이 없어요</div>';
    // v1.3.4: 팔레트 하단 “내 스니펫”
    renderSlashSnips(filter);
  }
  function openSlashPalette(filter) {
    if (!el.slashPalette) return;
    renderSlashList(filter || '');
    el.slashPalette.hidden = false;
    if (el.btnSlash) { el.btnSlash.classList.add('on'); el.btnSlash.setAttribute('aria-expanded', 'true'); }
  }
  function closeSlashPalette() {
    if (!el.slashPalette) return;
    el.slashPalette.hidden = true;
    state.slashOpen = false;
    if (el.btnSlash) { el.btnSlash.classList.remove('on'); el.btnSlash.setAttribute('aria-expanded', 'false'); }
  }
  function updateSlashFromInput() {
    var v = el.input ? (el.input.value || '') : '';
    if (v.charAt(0) === '/' && !/\s/.test(v)) { openSlashPalette(v.slice(1)); return; }
    if (el.slashPalette && !el.slashPalette.hidden) closeSlashPalette();
  }
  function pickSlashCommand(cmd) {
    var item = null;
    slashCommands().forEach(function (c) { if (c.cmd === cmd) item = c; });
    if (!item) return;
    if (item.undo) { closeSlashPalette(); quickUndo(); return; }
    el.input.value = item.prompt;
    autoGrow();
    scheduleDraftSave();
    closeSlashPalette();
    el.input.focus();
    try { el.input.setSelectionRange(el.input.value.length, el.input.value.length); } catch (e) {}
    toast(item.cmd + ' 프롬프트를 입력창에 채웠어요 — 확인하고 보내세요');
  }
  function quickUndo() {
    var session = currentSession();
    var cp = latestCheckpoint(session);
    if (!cp) { toast('되돌릴 체크포인트가 없어요 (쓰기 작업 뒤에 자동으로 생겨요)'); return; }
    state.cpConfirm = { id: cp.id };
    renderMessages();
    var box = document.querySelector('.cp-confirm[data-cp-confirm="' + cp.id + '"]');
    if (box) {
      try { box.scrollIntoView({ block: 'center' }); } catch (e) {}
      toast('최근 체크포인트 ' + String(cp.sha || '').slice(0, 7) + ' · “복원 실행”을 누르면 되돌려요');
    } else {
      toast('최근 체크포인트 ' + String(cp.sha || '').slice(0, 7) + ' · 답변 카드의 “↩ 작업 전으로 되돌리기”를 누르세요');
    }
  }

  /* ────────────────────────────── v1.3.4: 전역 메모리 · TTS · 스니펫 · 내보내기 · 샌드박스 · 재실행 · 테마 ────────────────────────────── */
  var MEMORY_TRIGGER_RE = /^\s*기억\s*해\s*줘\s*[:：]\s*([\s\S]+)$/;
  function extractMemoryCommand(text) {
    var m = MEMORY_TRIGGER_RE.exec(String(text == null ? '' : text));
    if (!m) return '';
    return String(m[1] || '').replace(/\s+/g, ' ').trim();
  }
  function addMemory(text) {
    var t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!t) return false;
    var itemMax = CS.MEMORY_ITEM_MAX || 400;
    if (t.length > itemMax) t = t.slice(0, itemMax);
    state.settings.memories = normalizeMemories((state.settings.memories || []).concat([t]));
    saveSettings();
    renderMemoryUi();
    return true;
  }
  function removeMemory(index) {
    var arr = Array.isArray(state.settings.memories) ? state.settings.memories.slice() : [];
    var i = parseInt(index, 10);
    if (!isFinite(i) || i < 0 || i >= arr.length) return;
    arr.splice(i, 1);
    state.settings.memories = arr;
    saveSettings();
    renderMemoryUi();
    toast('메모리를 삭제했어요');
  }
  function renderMemoryUi() {
    if (!el.memoryList) return;
    var arr = Array.isArray(state.settings.memories) ? state.settings.memories : [];
    if (el.setMemoriesOn) el.setMemoriesOn.checked = state.settings.memoriesOn !== false;
    if (el.memoryCount) el.memoryCount.textContent = arr.length + '/' + (CS.MEMORY_MAX || 50);
    el.memoryList.innerHTML = arr.length ? arr.map(function (m, i) {
      return '<div class="mem-item"><span class="mem-text">' + esc(m) + '</span>' +
        '<button type="button" class="mem-del" data-memory-del="' + i + '" aria-label="메모리 삭제" title="삭제">✕</button></div>';
    }).join('') : '<div class="hint">저장된 메모리가 없어요. 채팅에 “기억해 줘: 내용” 이라고 보내거나 아래에서 추가해 보세요.</div>';
  }

  /* ── 답변 읽어주기 (ko-KR TTS) ── */
  function ttsSynth() { return (typeof window !== 'undefined' && window.speechSynthesis) ? window.speechSynthesis : null; }
  function ttsCleanText(md) {
    var s = String(md || '');
    s = s.replace(/```[\s\S]*?```/g, ' 코드 블록 생략. ');
    s = s.replace(/`([^`]*)`/g, '$1');
    s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
    s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    s = s.replace(/https?:\/\/\S+/g, ' 링크 ');
    s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
    s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
    s = s.replace(/^\s*[-*+]\s+/gm, '');
    s = s.replace(/^\s*\d+[.)]\s+/gm, '');
    s = s.replace(/^\s*>\s?/gm, '');
    s = s.replace(/\n{2,}/g, '\n');
    return s.replace(/[ \t]+/g, ' ').trim().slice(0, 4000);
  }
  function updateTtsButtons() {
    $$('[data-action="speak-answer"]').forEach(function (b) {
      var on = !!(state.tts && state.tts.speaking && state.tts.mid === b.getAttribute('data-mid'));
      b.classList.toggle('on', on);
      b.textContent = on ? '⏹ 멈춤' : '🔊 듣기';
    });
  }
  function stopTts() {
    var syn = ttsSynth();
    if (syn) { try { syn.cancel(); } catch (e) {} }
    if (state.tts && (state.tts.speaking || state.tts.mid)) {
      state.tts = { mid: '', speaking: false };
      updateTtsButtons();
    }
  }
  function toggleTts(mid) {
    var session = currentSession();
    var msg = null;
    ((session && session.messages) || []).forEach(function (m) { if (m && m.mid === mid) msg = m; });
    if (!msg) return;
    if (state.tts && state.tts.speaking && state.tts.mid === mid) {
      stopTts();
      toast('읽어주기를 멈췄어요');
      return;
    }
    var syn = ttsSynth();
    var U = (typeof window !== 'undefined') ? window.SpeechSynthesisUtterance : null;
    if (!syn || !U) { toast('이 브라우저는 읽어주기를 지원하지 않아요'); return; }
    var text = ttsCleanText(msg.content);
    if (!text) { toast('읽을 내용이 없어요'); return; }
    try { syn.cancel(); } catch (e) {}
    try {
      var u = new U(text);
      u.lang = 'ko-KR';
      u.rate = 1;
      u.onend = function () { if (state.tts && state.tts.mid === mid) { state.tts = { mid: '', speaking: false }; updateTtsButtons(); } };
      u.onerror = function () { if (state.tts && state.tts.mid === mid) { state.tts = { mid: '', speaking: false }; updateTtsButtons(); } };
      state.tts = { mid: mid, speaking: true };
      state.ttsLastText = text;
      updateTtsButtons();
      syn.speak(u);
      toast('답변을 읽어줄게요 (ko-KR)');
    } catch (e) {
      state.tts = { mid: '', speaking: false };
      updateTtsButtons();
      toast('읽어주기를 시작하지 못했어요');
    }
  }

  /* ── 프롬프트 스니펫 ── */
  function renderSnippetUi() {
    var arr = Array.isArray(state.settings.snippets) ? state.settings.snippets : [];
    if (el.snippetCount) el.snippetCount.textContent = arr.length + '/' + (CS.SNIPPETS_MAX || 20);
    if (el.snippetList) {
      el.snippetList.innerHTML = arr.length ? arr.map(function (s) {
        return '<div class="snip-item"><div class="snip-body"><b>' + esc(s.label) + '</b><small>' + esc(String(s.text).replace(/\s+/g, ' ').slice(0, 80)) + '</small></div>' +
          '<button type="button" class="btn-ghost sm snip-insert" data-snippet-insert="' + esc(s.id) + '">넣기</button>' +
          '<button type="button" class="snip-del" data-snippet-del="' + esc(s.id) + '" aria-label="스니펫 삭제" title="삭제">✕</button></div>';
      }).join('') : '<div class="hint">저장된 스니펫이 없어요.</div>';
    }
  }
  function addSnippet() {
    var text = (el.snippetText && el.snippetText.value) ? el.snippetText.value : '';
    if (!text.trim()) { toast('스니펫 내용을 입력해 주세요'); return; }
    var label = (el.snippetLabel && el.snippetLabel.value) ? el.snippetLabel.value.trim() : '';
    var arr = normalizeSnippets((state.settings.snippets || []).concat([{ id: 'snip_' + uid(), label: label, text: text }]));
    state.settings.snippets = arr;
    saveSettings();
    if (el.snippetLabel) el.snippetLabel.value = '';
    if (el.snippetText) el.snippetText.value = '';
    renderSnippetUi();
    if (el.slashPalette && !el.slashPalette.hidden) renderSlashList('');
    flashSaved();
    toast('스니펫을 저장했어요');
  }
  function removeSnippet(id) {
    state.settings.snippets = (state.settings.snippets || []).filter(function (s) { return s.id !== id; });
    saveSettings();
    renderSnippetUi();
    if (el.slashPalette && !el.slashPalette.hidden) renderSlashList('');
    toast('스니펫을 삭제했어요');
  }
  function insertSnippet(id) {
    var hit = null;
    (state.settings.snippets || []).forEach(function (s) { if (s.id === id) hit = s; });
    if (!hit) return;
    el.input.value = hit.text;
    autoGrow();
    scheduleDraftSave();
    closeSlashPalette();
    el.input.focus();
    try { el.input.setSelectionRange(el.input.value.length, el.input.value.length); } catch (e) {}
    toast('스니펫 “' + hit.label + '”을 입력창에 넣었어요');
  }
  function renderSlashSnips(filter) {
    if (!el.slashSnips || !el.slashSnipList) return;
    var q = String(filter || '').toLowerCase();
    var list = (state.settings.snippets || []).filter(function (s) {
      if (!q) return true;
      return String(s.label || '').toLowerCase().indexOf(q) !== -1;
    });
    if (!list.length) { el.slashSnips.hidden = true; el.slashSnipList.innerHTML = ''; return; }
    el.slashSnips.hidden = false;
    el.slashSnipList.innerHTML = list.map(function (s) {
      return '<button type="button" class="slash-item snippet-item" role="option" data-snippet-insert="' + esc(s.id) + '">' +
        '<span class="slash-cmd">✎</span>' +
        '<span class="slash-text"><b>' + esc(s.label) + '</b><small>' + esc(String(s.text).replace(/\s+/g, ' ').slice(0, 60)) + '</small></span></button>';
    }).join('');
  }

  /* ── 대화 Markdown 내보내기 / 공유 ── */
  function exportStamp() {
    var d = new Date();
    return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '-' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
  }
  function sessionMarkdown(s, includeTools) {
    var out = [];
    var msgs = (s && s.messages) || [];
    out.push('# ' + ((s && s.title) || '새 대화'));
    out.push('');
    out.push('- 저장소: ' + ((s && s.repo) || '(없음)'));
    out.push('- 내보낸 시각: ' + new Date().toLocaleString('ko-KR'));
    var asks = msgs.filter(function (m) { return m.role === 'user' && m.internal !== 'summary'; }).length;
    out.push('- 질문 ' + asks + '개 · 메시지 ' + msgs.length + '개');
    out.push('');
    out.push('---');
    var toolById = {};
    msgs.forEach(function (m) { if (m.role === 'tool' && m.tool_call_id) toolById[m.tool_call_id] = m; });
    msgs.forEach(function (m) {
      if (m.role === 'user') {
        if (m.internal === 'summary') return;
        out.push('');
        out.push('## 👤 사용자');
        out.push('');
        out.push(String(m.content || ''));
        if (m.images && m.images.length) out.push('', '_사진 ' + m.images.length + '장 첨부_');
        return;
      }
      if (m.role === 'assistant') {
        if (m.hidden) return;
        if (isToolStepMsg(m)) {
          if (includeTools === false) return;
          out.push('');
          out.push('### 🔧 도구');
          (m.tool_calls || []).forEach(function (c) {
            var name = (c.function && c.function.name) || '';
            var t = toolById[c.id];
            var st = !t ? '실행 중' : ((t.meta && t.meta.blocked) ? '차단' : ((t.meta && t.meta.ok) ? '완료' : '실패'));
            var sum = (t && t.meta && t.meta.summary) ? ' — ' + String(t.meta.summary).split('\n')[0] : '';
            out.push('- `' + name + '` · ' + st + sum);
          });
          return;
        }
        if (!m.content) return;
        out.push('');
        out.push('## 🤖 어시스턴트');
        out.push('');
        out.push(String(m.content));
        return;
      }
      if (m.role === 'note' && m.content) {
        out.push('');
        out.push('> ' + String(m.content).replace(/\n/g, ' '));
      }
    });
    out.push('');
    return out.join('\n');
  }
  function exportSessionMarkdown(sessionId, mode) {
    var s = findSession(sessionId);
    if (!s) return '';
    var md = sessionMarkdown(s, state.histExportTools !== false);
    var fname = 'code-studio-chat-' + exportStamp() + '.md';
    if (mode === 'share' && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        var file = null;
        try { file = new File([md], fname, { type: 'text/markdown' }); } catch (e) { file = null; }
        var payload = { title: s.title || 'Code Studio 대화', text: (file && navigator.canShare && navigator.canShare({ files: [file] })) ? undefined : md };
        if (file && navigator.canShare && navigator.canShare({ files: [file] })) payload = { files: [file], title: s.title || 'Code Studio 대화' };
        Promise.resolve(navigator.share(payload)).then(function () { toast('대화를 공유했어요'); }).catch(function () {});
        return md;
      } catch (e) { /* 공유 미지원 → 다운로드로 대체 */ }
    }
    var blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 2000);
    state.lastExport = { filename: fname, chars: md.length, sessionId: sessionId, at: Date.now() };
    toast('Markdown으로 내보냈어요 · ' + fname);
    return md;
  }

  /* ── 채팅 코드 블록 즉시 실행 샌드박스 (srcdoc · sandbox="allow-scripts") ── */
  function sandboxSrcdoc(lang, code) {
    var l = String(lang || '').toLowerCase();
    var src = String(code || '');
    if (l === 'svg') {
      return '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;min-height:100%;display:flex;align-items:center;justify-content:center;background:#fff}svg{max-width:100%;height:auto}</style></head><body>' + src + '</body></html>';
    }
    if (l === 'css') {
      return '<!doctype html><html><head><meta charset="utf-8"><style>' + src + '</style></head><body style="font-family:system-ui,sans-serif;padding:12px"><h1>CSS 미리보기</h1><p>이 문단과 버튼에 스타일이 적용돼요.</p><button>버튼</button><ul><li>항목 1</li><li>항목 2</li></ul></body></html>';
    }
    if (l === 'js') {
      return '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:12px;font-family:system-ui,sans-serif;background:#fff;color:#111}pre{white-space:pre-wrap;font-size:12px;margin:6px 0 0}</style></head><body><b>JS 실행 결과</b><pre id="__out"></pre>' +
        '<scr' + 'ipt>(function(){var o=document.getElementById("__out");var log=console.log;console.log=function(){try{o.textContent+=Array.prototype.slice.call(arguments).map(String).join(" ")+"\\n";}catch(e){}log.apply(console,arguments);};window.onerror=function(m){o.textContent+="⚠ "+m+"\\n";};})();</scr' + 'ipt>' +
        '<scr' + 'ipt>' + src + '</scr' + 'ipt></body></html>';
    }
    // html · htm (원문 그대로)
    return src;
  }
  function runCodeBlock(btn) {
    if (!btn || !el.sandboxOverlay || !el.sandboxFrame) return;
    var block = btn.closest('.codeblock');
    if (!block) return;
    var codeEl = block.querySelector('pre code');
    var lang = (block.getAttribute('data-lang') || '').toLowerCase();
    var code = codeEl ? (codeEl.textContent || '') : '';
    state.sandbox = { lang: lang };
    var title = lang === 'svg' ? 'SVG' : (lang === 'css' ? 'CSS' : (lang === 'js' ? 'JavaScript' : 'HTML'));
    if (el.sandboxTitle) el.sandboxTitle.textContent = '▶ 코드 실행 · ' + title;
    if (el.sandboxLang) el.sandboxLang.textContent = 'sandbox="allow-scripts" · ' + code.length + '자';
    el.sandboxFrame.setAttribute('sandbox', 'allow-scripts');
    el.sandboxFrame.srcdoc = sandboxSrcdoc(lang, code);
    openOverlay('sandboxOverlay');
    state.lastSandbox = { lang: lang, chars: code.length, at: Date.now() };
  }

  /* ── Actions 원클릭 재실행 → 실행 상태 폴링 ── */
  async function rerunWorkflowRun(runId, label) {
    if (!state.settings.gh.repo || !state.settings.gh.pat) { toast('저장소와 토큰을 먼저 설정해 주세요'); return; }
    if (state.rerunBusy) return;
    state.rerunBusy = true;
    var repo = state.settings.gh.repo;
    try {
      await CS.github.rerunRun(ghCfg(), { repo: repo, run_id: runId });
      state.rerunLast = { runId: runId, label: label || '', status: 'requested', conclusion: null, pollCount: 0, at: Date.now() };
      toast('↻ 재실행 요청을 보냈어요 · ' + (label || ('run #' + runId)));
      startRerunPoll(repo, runId);
    } catch (e) {
      toast('재실행 실패: ' + ((e && e.message) ? e.message : e));
    }
    state.rerunBusy = false;
  }
  function startRerunPoll(repo, runId) {
    state.rerunPoll = { repo: repo, runId: String(runId), attempt: 0 };
    scheduleRerunPoll(state.rerunPoll, 1500);
  }
  function scheduleRerunPoll(token, delay) {
    setTimeout(async function () {
      if (!state.rerunPoll || state.rerunPoll !== token) return;
      if (!state.settings.gh.pat || !state.settings.gh.repo) { state.rerunPoll = null; return; }
      token.attempt++;
      state.rerunLast = state.rerunLast || { runId: token.runId };
      state.rerunLast.pollCount = token.attempt;
      try {
        var out = await CS.github.listRuns(ghCfg(), { repo: token.repo, per_page: 10 });
        if (state.rerunPoll !== token) return;
        if (state.gh.tab === 'actions' && state.gh.workflows) { state.gh.runs = out; renderGhActions(); }
        var hit = null;
        (out.runs || []).forEach(function (r) { if (String(r.id) === token.runId) hit = r; });
        if (hit) {
          state.rerunLast.status = hit.status || '';
          state.rerunLast.conclusion = hit.conclusion || null;
          state.rerunLast.updatedAt = Date.now();
          if (hit.status === 'completed' && hit.conclusion) {
            state.rerunPoll = null;
            state.rerunLast.done = true;
            state.rerunLast.at = Date.now();
            toast('재실행 완료 · ' + (hit.conclusion === 'success' ? '성공' : hit.conclusion));
            noteRunCompletion({ found: true, repo: token.repo, conclusion: hit.conclusion, run: hit, jobs: [],
              summary: '빌드 ' + (hit.conclusion === 'success' ? '성공' : '실패') + ' (run #' + (hit.run_number || hit.id) + ' · ' + hit.name + ')' });
            return;
          }
        }
      } catch (e) { /* 일시 오류는 다음 폴링에서 다시 */ }
      if (state.rerunPoll === token && token.attempt < 80) scheduleRerunPoll(token, 1500);
      else if (state.rerunPoll === token) state.rerunPoll = null;
    }, delay);
  }

  /* ── 화면 테마 (다크 기본 · 라이트) ── */
  function applyTheme() {
    var t = state.settings.theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'light' ? '#ffffff' : '#000000');
    var cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.setAttribute('content', t === 'light' ? 'light' : 'dark');
  }
  function setTheme(t) {
    state.settings.theme = (t === 'light') ? 'light' : 'dark';
    saveSettings();
    applyTheme();
    renderThemeUi();
    flashSaved();
  }
  function renderThemeUi() {
    if (!el.themeChips) return;
    $$('#themeChips [data-theme]').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-theme') === (state.settings.theme === 'light' ? 'light' : 'dark'));
    });
  }

  /* ────────────────────────────── v1.3.3: 완료 알림 권한 UI (사용자 버튼을 눌렀을 때만 권한 요청) ────────────────────────────── */
  function renderNotifyPermUi() {
    if (!el.notifyPermHint) return;
    if (typeof Notification === 'undefined') { el.notifyPermHint.textContent = '이 브라우저는 웹 알림을 지원하지 않아요 (진동만)'; return; }
    var p = Notification.permission;
    if (p === 'granted') el.notifyPermHint.textContent = '알림 허용됨 · 빌드가 끝나면 진동 + 웹 알림';
    else if (p === 'denied') el.notifyPermHint.textContent = '브라우저에서 알림이 차단돼 있어요 (사이트 설정에서 허용)';
    else el.notifyPermHint.textContent = '아직 알림 권한 없음 — 이 버튼을 눌러야만 브라우저가 물어봐요';
  }
  function askNotifyPermission() {
    if (typeof Notification === 'undefined') { toast('이 브라우저는 웹 알림을 지원하지 않아요'); return; }
    if (Notification.permission === 'granted') { toast('이미 알림이 허용돼 있어요'); renderNotifyPermUi(); return; }
    if (Notification.permission === 'denied') { toast('브라우저 사이트 설정에서 알림을 허용으로 바꿔 주세요'); renderNotifyPermUi(); return; }
    try {
      var p = Notification.requestPermission(function (res) { renderNotifyPermUi(); toast(res === 'granted' ? '빌드 완료 알림을 켰어요' : '알림 권한이 허용되지 않았어요'); });
      if (p && typeof p.then === 'function') p.then(function (res) { renderNotifyPermUi(); toast(res === 'granted' ? '빌드 완료 알림을 켰어요' : '알림 권한이 허용되지 않았어요'); });
    } catch (e) { toast('알림 권한을 요청하지 못했어요'); }
  }

  /* ────────────────────────────── v1.3.3: Actions 실패 1탭 바로 고치기 ────────────────────────────── */
  async function quickFixFromBanner() {
    if (state.busy || (state.autofix && state.autofix.active)) { toast('지금 작업 중이에요 — 끝난 뒤에 다시 눌러 주세요'); return; }
    var info = state.actionsFail;
    if (!info) { toast('실패한 빌드 정보가 없어요'); return; }
    var repo = info.repo || state.settings.gh.repo;
    if (!repo || !state.settings.gh.pat) { toast('GitHub 토큰과 저장소를 먼저 설정해 주세요'); return; }
    var summaryLine = '';
    var errLines = [];
    el.btnQuickFix.disabled = true;
    var oldLabel = el.btnQuickFix.textContent;
    el.btnQuickFix.textContent = '로그 가져오는 중…';
    try {
      var logs = await CS.github.getRunLogs(ghCfg(), { repo: repo, run_id: info.runId || undefined });
      if (logs && logs.found !== false) {
        summaryLine = logs.summary || '';
        (logs.jobs || []).forEach(function (j) {
          if (j.conclusion && j.conclusion !== 'success' && j.conclusion !== 'skipped') {
            (j.errors || []).slice(0, 6).forEach(function (e) { if (errLines.length < 8) errLines.push(e); });
          }
        });
        if (!errLines.length) {
          (logs.jobs || []).forEach(function (j) { (j.tail || []).slice(-6).forEach(function (t) { if (errLines.length < 8) errLines.push(t); }); });
        }
      }
    } catch (e) { summaryLine = info.summary || ''; }
    el.btnQuickFix.disabled = false;
    el.btnQuickFix.textContent = oldLabel;
    var prompt = '🔧 바로 고치기 요청 — Actions 실행 #' + (info.runNumber || info.runId) + '이(가) 실패했어요.';
    if (summaryLine) prompt += '\n실패 요약: ' + summaryLine;
    if (errLines.length) prompt += '\n실패 로그:\n' + errLines.map(function (l) { return '- ' + l; }).join('\n');
    prompt += '\n원인을 찾아 파일을 고치고 커밋해 주세요. 고친 뒤 빌드 결과도 확인해 주세요.';
    clearActionsFailure();
    closeOverlay('logOverlay');
    closeOverlay('githubOverlay');
    closeOverlay('commitsOverlay');
    var session = currentSession() || newSession();
    if (session.pending) { toast('커밋 승인 또는 취소를 먼저 눌러 주세요'); return; }
    el.input.value = '';
    autoGrow(); clearDraft();
    await runAgentPrompt(session, prompt, null);
  }

  /* ────────────────────────────── 렌더: 메시지 ────────────────────────────── */
  var TRASH_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

  function pendingCardHtml(p) {
    var args = p.args || {};
    var isDelete = !!p.deleteFile;
    var oldText = p.oldContent;
    var newText = isDelete ? '' : String(args.content == null ? '' : args.content);
    var stats = CS.diffStats(oldText, newText);
    var diffHtml = CS.diffLines(oldText, newText, 140);
    var sizeTxt = isDelete ? (fmtSize(new TextEncoder().encode(String(oldText || '')).length) + ' 삭제') : fmtSize(new TextEncoder().encode(String(args.content || '')).length);
    if (p.multi) {
      var files = Array.isArray(args.files) ? args.files : [];
      var olds = p.oldContents || {};
      var totalAdd = 0, totalDel = 0, totalBytes = 0;
      var rowsHtml = files.map(function (f) {
        f = f || {};
        var fDel = (f.delete === true || f.delete === 'true');
        var fOld = olds[f.path];
        var fNew = fDel ? '' : String(f.content == null ? '' : f.content);
        var fst = CS.diffStats(fOld, fNew);
        totalAdd += fst.added; totalDel += fst.removed;
        var bytes = fDel ? 0 : new TextEncoder().encode(fNew).length;
        totalBytes += bytes;
        var kind = fDel ? '<span class="pill pill-del">삭제</span>' : (fOld == null ? '<span class="pill">새 파일</span>' : '<span class="pill">수정</span>');
        return '<div class="mf-row"><span class="mf-path">' + esc(f.path) + '</span>' + kind +
          '<span class="mf-stat"><span class="add">+' + fst.added + '</span> <span class="del">−' + fst.removed + '</span>' + (fDel ? '' : ' · ' + fmtSize(bytes)) + '</span></div>';
      }).join('');
      var mdHtml = '';
      files.slice(0, 4).forEach(function (f) {
        f = f || {};
        var fDel = (f.delete === true || f.delete === 'true');
        var fOld = olds[f.path];
        if (fOld == null && !fDel && !(f.content && String(f.content).length)) return;
        mdHtml += '<div class="mf-diff-title">' + esc(f.path) + (fDel ? ' · 삭제' : '') + '</div>' + CS.diffLines(fOld, fDel ? '' : String(f.content || ''), 40);
      });
      return '<div class="pending-box multi">' +
        '<div class="pending-title">커밋 전 확인 · 단일 커밋 ' + files.length + '개 파일</div>' +
        '<div class="pending-meta">' +
        '<div><span class="k">repo</span> <b>' + esc(args.repo || state.settings.gh.repo || '') + '</b></div>' +
        '<div><span class="k">branch</span> <b>' + esc(args.branch || state.settings.gh.branch || '기본 브랜치') + '</b></div>' +
        '<div><span class="k">message</span> ' + esc(args.message || '(메시지 없음)') + '</div>' +
        '<div class="diff-stats"><span class="add">+' + totalAdd + '</span> <span class="del">−' + totalDel + '</span> · 파일 ' + files.length + '개 · ' + fmtSize(totalBytes) + ' · 한 커밋으로 묶여 푸시돼요</div>' +
        '</div>' +
        '<div class="mf-list">' + rowsHtml + '</div>' +
        (mdHtml ? '<div class="diff-wrap">' + mdHtml + '</div>' : '') +
        '<div class="pending-actions">' +
        '<button type="button" class="btn-primary" data-action="confirm-write">커밋하기 (' + files.length + '개 파일)</button>' +
        '<button type="button" class="btn-ghost" data-action="cancel-write">취소</button>' +
        '</div></div>';
    }
    return '<div class="pending-box' + (isDelete ? ' delete' : '') + '">' +
      '<div class="pending-title">' + (isDelete ? '⚠ 삭제 전 확인' : '커밋 전 확인') + '</div>' +
      '<div class="pending-meta">' +
      '<div><span class="k">repo</span> <b>' + esc(args.repo || state.settings.gh.repo || '') + '</b></div>' +
      '<div><span class="k">path</span> <b>' + esc(args.path || '') + '</b>' + (isDelete ? ' <span class="pill pill-del">삭제</span>' : (args._patch ? ' <span class="pill">부분 수정</span>' : (p.exists ? '' : ' <span class="pill">새 파일</span>'))) + '</div>' +
      '<div><span class="k">branch</span> <b>' + esc(args.branch || state.settings.gh.branch || '기본 브랜치') + '</b></div>' +
      '<div><span class="k">message</span> ' + esc(args.message || '(메시지 없음)') + '</div>' +
      '<div class="diff-stats"><span class="add">+' + stats.added + '</span> <span class="del">−' + stats.removed + '</span> · ' + sizeTxt + '</div>' +
      (isDelete ? '<div class="hint">이 파일을 저장소에서 삭제하는 커밋이 만들어져요. 기록은 커밋 히스토리에 남아요.</div>' : '') +
      '</div>' +
      '<div class="diff-wrap">' + diffHtml + '</div>' +
      '<div class="pending-actions">' +
      '<button type="button" class="btn-primary' + (isDelete ? ' btn-danger' : '') + '" data-action="confirm-write">' + (isDelete ? '삭제하기' : '커밋하기') + '</button>' +
      '<button type="button" class="btn-ghost" data-action="cancel-write">취소</button>' +
      '</div></div>';
  }

  /* 아티팩트 다운로드 버튼 + Release 페이지 링크 (도구 카드 · 빌드 로그 모달 공용) */
  function artifactsHtml(artifacts, repo) {
    if (!artifacts || !artifacts.length) return '';
    var relRepo = repo || state.settings.gh.repo || '';
    var html = '<div class="artifact-box"><div class="artifact-head">📦 아티팩트</div>';
    artifacts.forEach(function (a) {
      var url = a.archive_download_url || '';
      html += '<button type="button" class="artifact-btn" data-action="download-artifact" data-art-id="' + esc(a.id) + '" data-art-name="' + esc(a.name) + '" data-art-url="' + esc(url) + '" data-art-repo="' + esc(relRepo) + '"' + (a.expired ? ' disabled' : '') + '>' +
        '⬇ ' + esc(a.name) + '.zip <small>' + fmtSize(a.size_in_bytes) + (a.expired ? ' · 만료됨' : '') + '</small></button>';
    });
    if (relRepo) {
      html += '<a class="link-inline" href="https://github.com/' + esc(relRepo) + '/releases" target="_blank" rel="noopener noreferrer">Release 페이지 바로가기 ↗</a>';
    }
    html += '</div>';
    return html;
  }

  function toolCardHtml(call, toolMsg, pending) {
    var name = call.function && call.function.name;
    var args = safeParse(call.function && call.function.arguments) || {};
    var label = toolLabel(name);
    var target = targetFromArgs(name, args);
    var cls = 'running', stateText = '실행 중…', summary = '';
    if (pending) {
      cls = 'pending'; stateText = '승인 대기';
    } else if (toolMsg) {
      var meta = toolMsg.meta || {};
      if (meta.blocked) { cls = 'blocked'; stateText = '차단됨'; }
      else if (meta.ok) { cls = 'ok'; stateText = '완료'; }
      else { cls = 'err'; stateText = '실패'; }
      summary = meta.summary || '';
    }
    var html = '<div class="toolcard ' + cls + '" data-call-id="' + esc(call.id || '') + '">' +
      '<div class="tool-head">' +
      '<span class="tool-dot"></span>' +
      '<span class="tool-name">' + esc(label) + '</span>' +
      (target ? '<span class="tool-target">' + esc(target) + '</span>' : '') +
      '<span class="tool-state">' + esc(stateText) + '</span>' +
      '</div>' +
      (summary && !pending ? '<div class="tool-summary">' + esc(summary) + '</div>' : '');
    if (pending) {
      html += pendingCardHtml(pending);
    } else if (toolMsg && toolMsg.meta) {
      var meta2 = toolMsg.meta;
      var hasDiff = meta2.diff && (meta2.diff.old !== undefined);
      var hasDetails = (meta2.detailsText != null && meta2.detailsText !== '') || hasDiff;
      if (meta2.artifacts && meta2.artifacts.length) html += artifactsHtml(meta2.artifacts, null);
      if (hasDetails) {
        var togLabel = name === 'gh_read_file' ? '파일 내용 보기' : ((name === 'gh_write_file' || name === 'patch_file' || name === 'gh_delete_file') && hasDiff ? 'diff · 자세히' : '자세히');
        html += '<button type="button" class="tool-toggle" data-action="toggle-details" data-label="' + esc(togLabel) + '">' + esc(togLabel) + '</button>' +
          '<div class="tool-details" hidden>';
        if (hasDiff) html += '<div class="diff-wrap">' + CS.diffLines(meta2.diff.old, meta2.diff.new, 140) + '</div>';
        if (meta2.detailsText) html += '<pre class="tool-pre">' + esc(truncate(meta2.detailsText, 30000)) + '</pre>';
        html += '</div>';
      }
    }
    html += '</div>';
    return html;
  }

  function noteHtml(m) {
    var btn = '';
    if (m.action === 'continue-rounds') {
      btn = ' <button type="button" class="note-btn" data-action="continue-rounds"' + (m.actionDone ? ' disabled' : '') + '>계속하기</button>';
    }
    return '<div class="note' + (m.error ? ' error' : '') + '">' + esc(m.content) + btn + '</div>';
  }

  /* v1.3.1: 아직 messages에 합치지 않은 추가 지시(큐)를 사용자 말풍선으로 바로 보여 준다 */
  function pendingSteerHtml(it) {
    var imgs = '';
    if (it.images && it.images.length) imgs = '<div class="msg-images">' + it.images.map(function (u) { return '<img src="' + esc(u) + '" alt="첨부 사진">'; }).join('') + '</div>';
    var vnote = it.videoNote ? '<div class="video-note">🎬 ' + esc(it.videoNote) + '</div>' : '';
    return '<div class="msg user steer pending" data-steer-pending="1"><div class="user-wrap">' + vnote + imgs +
      '<div class="bubble"><span class="steer-badge">추가 지시</span>' + esc(it.content).replace(/\n/g, '<br>') + '</div></div></div>';
  }

  function messageHtml(m, opts) {
    opts = opts || {};
    if (m.role === 'user') {
      if (m.internal === 'summary') {
        return '<div class="note auto" data-internal="summary">자동 요약 요청 · ' + esc(m.content) + '</div>';
      }
      // v1.3.2: 내 질문 수정 모드 (해당 지점 이후 메시지를 정리하고 수정된 내용으로 재전송)
      if (state.editingUserMid && m.mid && m.mid === state.editingUserMid) {
        return '<div class="msg user editing" data-mid="' + esc(m.mid) + '"><div class="user-wrap"><div class="edit-user-box">' +
          '<textarea class="field" id="editUserInput" rows="3" aria-label="질문 수정">' + esc(m.content || '') + '</textarea>' +
          '<div class="row"><button type="button" class="btn-ghost sm" data-action="edit-cancel">취소</button>' +
          '<button type="button" class="btn-primary sm" data-action="edit-send" data-mid="' + esc(m.mid) + '">수정 후 재전송</button></div></div></div></div>';
      }
      var imgs = '';
      if (m.images && m.images.length) {
        imgs = '<div class="msg-images">' + m.images.map(function (u) { return '<img src="' + esc(u) + '" alt="첨부 사진">'; }).join('') + '</div>';
      } else if (m.imagesDropped) {
        imgs = '<div class="msg-images dropped">오래된 첨부 사진' + (m.imagesCount ? ' ' + m.imagesCount + '장' : '') + '은 저장 공간을 위해 생략됐어요</div>';
      }
      var vnote = m.videoNote ? '<div class="video-note">🎬 ' + esc(m.videoNote) + '</div>' : '';
      var steerBadge = m.steer ? '<span class="steer-badge">추가 지시</span>' : '';
      var editAct = m.mid ? '<div class="user-actions"><button type="button" class="msg-action-btn" data-action="edit-user" data-mid="' + esc(m.mid) + '">✎ 질문 수정</button></div>' : '';
      return '<div class="msg user' + (m.steer ? ' steer' : '') + '" data-mid="' + esc(m.mid || '') + '"><div class="user-wrap">' + vnote + steerBadge + imgs +
        (m.content ? '<div class="bubble">' + esc(m.content).replace(/\n/g, '<br>') + '</div>' : '') + editAct + '</div></div>';
    }
    if (m.role === 'assistant') {
      var html = '<div class="msg assistant" data-mid="' + esc(m.mid || '') + '"><div class="avatar" aria-hidden="true">CS</div><div class="body">';
      // v1.3.2: 생각 과정(reasoning_content) — 진행 중엔 펼쳐 '생각 중…', 완료되면 '생각 과정'으로 자동 접힘
      if (m.reasoning) {
        var thinkingOpen = !!(m.streaming && !m.content);
        html += '<details class="thinking"' + (thinkingOpen ? ' open' : '') + '><summary>' + (thinkingOpen ? '생각 중…' : '생각 과정') + '</summary><div class="thinking-body">' + esc(m.reasoning) + '</div></details>';
      }
      if (m.streaming && !m.content && !(m.tool_calls && m.tool_calls.length)) {
        html += '<div class="md"><span class="typing"><i></i><i></i><i></i></span></div>';
      } else {
        if (m.content) html += '<div class="md">' + CS.renderMarkdown(m.content) + (m.streaming ? '<span class="cursor"></span>' : '') + '</div>';
        if (m.tool_calls && m.tool_calls.length) {
          html += '<div class="toolcards">';
          m.tool_calls.forEach(function (call) {
            var toolMsg = null;
            for (var i = 0; i < currentMessages().length; i++) {
              var x = currentMessages()[i];
              if (x.role === 'tool' && x.tool_call_id === call.id) { toolMsg = x; break; }
            }
            var session = currentSession();
            var pending = (session && session.pending && session.pending.tool_call_id === call.id) ? session.pending : null;
            html += toolCardHtml(call, toolMsg, pending);
          });
          html += '</div>';
        }
        if (m.model) html += '<div class="msg-model">' + esc(m.model) + (m.usage && m.usage.usd ? ' · ' + fmtUsd(m.usage.usd) : '') + '</div>';
        if (m.finish_reason === 'length') {
          html += '<div class="trunc-note">응답이 max_tokens 한도에서 잘렸어요.' + (m.continued
            ? ' <span class="hint">이어서 씀</span>'
            : ' <button type="button" class="note-btn" data-action="continue-writing" data-mid="' + esc(m.mid || '') + '">이어서 쓰기</button>') + '</div>';
        }
        // v1.3.4: 답변 카드 액션 줄 — 🔊 듣기(TTS) · 마지막 답변엔 ↻ 다시 생성
        if (!m.streaming && !m.aborted) {
          var ttsOn = !!(state.tts && state.tts.speaking && state.tts.mid === m.mid);
          var actionsHtml = '';
          if (m.mid && m.content) {
            actionsHtml += '<button type="button" class="msg-action-btn tts-btn' + (ttsOn ? ' on' : '') + '" data-action="speak-answer" data-mid="' + esc(m.mid) + '">' + (ttsOn ? '⏹ 멈춤' : '🔊 듣기') + '</button>';
          }
          if (opts.isLastAnswer) actionsHtml += '<button type="button" class="msg-action-btn" data-action="regenerate">↻ 다시 생성</button>';
          if (actionsHtml) html += '<div class="msg-actions">' + actionsHtml + '</div>';
        }
        // v1.3.3: 작업 전 자동 체크포인트가 있는 답변 카드 하단에 1탭 복원 버튼
        if (opts.checkpoint && !m.streaming && !m.aborted) {
          var cp = opts.checkpoint;
          var cpDone = !!cp.restored;
          var cpOpen = !!(state.cpConfirm && state.cpConfirm.id === cp.id);
          html += '<div class="cp-restore" data-cp-id="' + esc(cp.id) + '">' +
            '<button type="button" class="cp-btn" data-action="checkpoint-toggle" data-cp-id="' + esc(cp.id) + '"' + (cpDone ? ' disabled' : '') + '>' + (cpDone ? '↩ 작업 전으로 되돌림' : '↩ 작업 전으로 되돌리기') + '</button>' +
            (cpDone ? '<span class="cp-done">복원 커밋 ' + esc(String(cp.restoreCommit || '').slice(0, 7)) + ' · ' + esc(String(cp.sha || '').slice(0, 7)) + ' 시점</span>' : '') +
            (cpDone ? '' : '<div class="cp-confirm" data-cp-confirm="' + esc(cp.id) + '"' + (cpOpen ? '' : ' hidden') + '>' +
              '<div class="hint">작업 전(' + esc(String(cp.sha || '').slice(0, 7)) + ' · ' + esc(cp.branch || 'main') + ')으로 되돌리는 복원 커밋을 만들어요. ' + esc(cp.label || '') + '에서 바뀐 내용이 모두 취소돼요. 기록은 남아요.</div>' +
              '<div class="row"><button type="button" class="btn-ghost sm" data-action="checkpoint-cancel" data-cp-id="' + esc(cp.id) + '">취소</button>' +
              '<button type="button" class="btn-primary sm" data-action="checkpoint-confirm" data-cp-id="' + esc(cp.id) + '">복원 실행</button></div>' +
            '</div>') +
            '</div>';
        }
        if (m.aborted) html += '<div class="msg-note">■ 중단됨</div>';
        if (m.error) html += '<div class="msg-error">' + esc(m.error) + '</div>';
      }
      html += '</div></div>';
      return html;
    }
    if (m.role === 'note') return noteHtml(m);
    return '';
  }

  var renderingMessages = [];
  function currentMessages() {
    var s = currentSession();
    return (s && s.messages) || renderingMessages;
  }

  function isToolStepMsg(m) { return m.role === 'assistant' && m.tool_calls && m.tool_calls.length; }

  /* v1.3.1: 연속된 도구 호출(assistant tool_calls 묶음)을 <details> “작업 기록 (N개)” 한 줄로 접는다.
     진행 중이거나 커밋 확인 대기 중인 묶음은 펼쳐서 보여 주고, 끝난 묶음은 접어서 AI 답변 말풍선을 눈에 띄게 한다. */
  function worklogHtml(session, msgs) {
    var total = 0, running = 0, pendingCount = 0, liveStep = '';
    var byId = {};
    (session.messages || []).forEach(function (x) { if (x.role === 'tool') byId[x.tool_call_id] = x; });
    msgs.forEach(function (m) {
      m.tool_calls.forEach(function (call) {
        total++;
        var name = call.function && call.function.name;
        var args = safeParse(call.function && call.function.arguments) || {};
        var target = targetFromArgs(name, args);
        if (session.pending && session.pending.tool_call_id === call.id) {
          pendingCount++;
          liveStep = toolLabel(name) + (target ? ' · ' + target : '') + ' 승인 대기';
          return;
        }
        if (!byId[call.id]) {
          running++;
          liveStep = toolLabel(name) + (target ? ' · ' + target : '');
        }
      });
    });
    var live = running > 0 || pendingCount > 0;
    var stateTxt = running > 0 ? '진행 중' : (pendingCount > 0 ? '확인 대기' : '완료');
    var ico = running > 0 ? '⏳' : (pendingCount > 0 ? '✋' : '✓');
    var html = '<details class="worklog ' + (live ? 'live' : 'done') + '"' + (live ? ' open' : '') + ' data-worklog="' + total + '">' +
      '<summary class="worklog-summary"><span class="worklog-ico" aria-hidden="true">' + ico + '</span>' +
      '<span class="worklog-title">작업 기록 (' + total + '개)</span><span class="worklog-state">' + stateTxt + '</span></summary>';
    if (live && liveStep) html += '<div class="worklog-step">지금 · ' + esc(liveStep) + '…</div>';
    html += '<div class="worklog-body">' + msgs.map(messageHtml).join('') + '</div></details>';
    return html;
  }

  function renderMessages() {
    var s = currentSession();
    if (!s) { el.messages.innerHTML = ''; return; }
    // 같은 tool_call_id를 가진 tool 메시지는 카드 안에서만 보여 준다
    var toolIds = {};
    s.messages.forEach(function (m) {
      if (m.role === 'assistant' && m.tool_calls) m.tool_calls.forEach(function (c) { toolIds[c.id] = true; });
    });
    var html = '';
    var group = [];
    function flushGroup() {
      if (!group.length) return;
      html += worklogHtml(s, group);
      group = [];
    }
    // v1.3.2: 마지막 assistant 답변(도구 흐름 이전의 최종 응답 포함)에만 '다시 생성' 버튼을 붙인다
    var lastRealUserIdx = -1;
    for (var iu = s.messages.length - 1; iu >= 0; iu--) {
      var mu = s.messages[iu];
      if (mu.role === 'user' && !mu.internal) { lastRealUserIdx = iu; break; }
    }
    var regenMid = '';
    for (var ia = s.messages.length - 1; ia > lastRealUserIdx; ia--) {
      var ma = s.messages[ia];
      if (ma.role === 'assistant' && !ma.hidden && !isToolStepMsg(ma)) { regenMid = ma.mid || ''; break; }
    }
    // v1.3.3: 도구 메타의 checkpoint를 그 턴의 답변 카드에 연결한다 (턴의 첫 쓰기 도구 1개만)
    var cpForMid = {};
    var pendingCp = null;
    s.messages.forEach(function (m) {
      if (m.role === 'user') { pendingCp = null; return; }
      if (m.role === 'tool') { if (m.meta && m.meta.checkpoint && !pendingCp) pendingCp = m.meta.checkpoint; return; }
      if (m.role === 'assistant' && !isToolStepMsg(m) && !m.hidden && pendingCp) { cpForMid[m.mid || ''] = pendingCp; pendingCp = null; }
    });
    s.messages.forEach(function (m) {
      if (m.role === 'tool') return;
      if (m.hidden) return;
      if (isToolStepMsg(m)) { group.push(m); return; }
      flushGroup();
      html += messageHtml(m, { isLastAnswer: !!(regenMid && m.mid === regenMid), checkpoint: cpForMid[m.mid || ''] || null });
    });
    flushGroup();
    (state.pendingSteer || []).forEach(function (it) { html += pendingSteerHtml(it); });
    el.messages.innerHTML = html;
    el.welcome.hidden = s.messages.length > 0;
    el.statusLine.hidden = !state.statusText;
    el.statusLine.textContent = state.statusText || '';
  }

  function scrollToBottom(force) {
    el.chatScroll.scrollTop = el.chatScroll.scrollHeight;
  }
  function scrollToBottomIfNeeded(force) {
    var sc = el.chatScroll;
    var near = (sc.scrollHeight - sc.scrollTop - sc.clientHeight) < 140;
    if (force || near) sc.scrollTop = sc.scrollHeight;
  }

  function updateCostFoot() {
    if (!el.composerFoot) return;
    var limit = Number(state.settings.dailyLimitUsd) || 0;
    var sess = currentSession();
    el.composerFoot.textContent = '오늘 ' + fmtUsd(state.usage.todayUsd) + ' · 이 대화 ' + fmtUsd(sessionCost(sess)) +
      ' · 한도 ' + (limit > 0 ? fmtUsd(limit) : '없음') + ' · v' + CS.APP_VERSION;
  }

  function updateEffortHeader() {
    if (!el.effortLabel) return;
    var info = currentEffortInfo();
    el.effortLabel.className = 'model-btn-effort eff-' + (info.api || 'default');
    el.effortLabel.textContent = info.api ? ('추론 · ' + CS.effortLabel(info.api) + ' (' + info.api + ')') : '추론 · 기본값';
    el.effortLabel.title = '추론 강도 · ' + effortDisplayText(info) + ' (탭해서 모델 시트에서 변경)';
  }
  function renderTopbar() {
    var p = presetNow();
    el.presetLabel.textContent = p.name;
    el.modelLabel.textContent = modelLabelText();
    updateEffortHeader();
    updateCostFoot();
  }

  function renderComposer() {
    var stopping = state.busy || (state.autofix && state.autofix.active);
    // v1.3.1: 작업 중에는 ■ 중단 옆에 ↑ 추가 지시 버튼을 함께 보여 준다 (입력창은 잠그지 않음)
    if (el.btnSteer) el.btnSteer.hidden = !state.busy;
    if (stopping) {
      el.btnSend.classList.add('stop');
      el.btnSend.setAttribute('aria-label', '중단');
      el.btnSend.setAttribute('title', '중단');
      el.btnSend.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>';
    } else {
      el.btnSend.classList.remove('stop');
      el.btnSend.setAttribute('aria-label', '보내기');
      el.btnSend.setAttribute('title', '보내기');
      el.btnSend.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
    }
  }

  function renderAll() {
    renderTopbar();
    renderMessages();
    renderComposer();
    renderPinBar();
    renderActionsBanner();
    renderNotifyPermUi();
    renderRepoProfileUi();
  }

  function autoGrow() {
    var t = el.input;
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 132) + 'px';
  }

  /* ────────────────────────────── 렌더: 설정 시트 ────────────────────────────── */
  function renderPresetChips() {
    el.presetChips.innerHTML = CS.PRESET_ORDER.map(function (id) {
      var p = CS.PRESETS[id];
      return '<button type="button" class="chip' + (state.settings.preset === id ? ' on' : '') + '" data-preset="' + id + '">' + esc(p.name) + '</button>';
    }).join('');
  }
  function renderModelChips() {
    var p = presetNow();
    var cur = modelNow();
    if (!p.models.length) {
      el.modelChips.innerHTML = '<span class="hint">Custom 프리셋은 모델 ID를 직접 입력해요</span>';
      return;
    }
    var html = '';
    if (p.auto) {
      html += '<button type="button" class="chip model-chip auto-chip' + (cur === 'auto' ? ' on' : '') + '" data-model="auto">Auto<span class="chip-badge">자동 전환</span></button>';
    }
    html += p.models.map(function (m, i) {
      var badge = i === 0 ? '<span class="chip-badge">기본 1순위</span>' : (i === 1 ? '<span class="chip-badge">추천 2순위</span>' : '');
      return '<button type="button" class="chip model-chip' + (cur === m ? ' on' : '') + '" data-model="' + esc(m) + '">' + esc(m) + badge + '</button>';
    }).join('');
    el.modelChips.innerHTML = html;
  }
  function renderRepoSelects() {
    var repos = state.settings.gh.repos || [];
    var cur = state.settings.gh.repo || '';
    var opts = '<option value="">저장소를 선택하세요</option>' + repos.map(function (r) {
      return '<option value="' + esc(r.full_name) + '"' + (r.full_name === cur ? ' selected' : '') + '>' + esc(r.full_name) + (r.private ? ' (비공개)' : '') + '</option>';
    }).join('');
    if (cur && !repos.some(function (r) { return r.full_name === cur; })) {
      opts += '<option value="' + esc(cur) + '" selected>' + esc(cur) + '</option>';
    }
    el.setGhRepo.innerHTML = opts;
    el.ghRepoSelect.innerHTML = opts;
  }

  function renderRoundChips() {
    if (!el.roundChips) return;
    var cur = roundLimit();
    var opts = CS.ROUND_OPTIONS || [{ value: 0, label: '무제한' }];
    el.roundChips.innerHTML = opts.map(function (o) {
      return '<button type="button" class="chip' + (cur === o.value ? ' on' : '') + '" data-rounds="' + o.value + '">' + esc(o.label) + '</button>';
    }).join('');
  }

  /* v1.3.2: 추론 강도 칩 · temperature 칩/슬라이더 · GitHub 한도 표시 */
  function renderEffortUi() {
    if (!el.effortChips) return;
    var info = currentEffortInfo();
    var sup = CS.effortSupport(state.settings.preset, modelNow());
    var order = ['default'].concat(CS.EFFORT_OPTIONS.filter(function (o) { return o.value !== 'default' && sup.indexOf(o.value) !== -1; }).map(function (o) { return o.value; }));
    el.effortChips.innerHTML = order.map(function (v) {
      var o = null;
      for (var i = 0; i < CS.EFFORT_OPTIONS.length; i++) if (CS.EFFORT_OPTIONS[i].value === v) o = CS.EFFORT_OPTIONS[i];
      if (!o) return '';
      return '<button type="button" class="chip effort-chip' + (info.setting === v ? ' on' : '') + '" data-effort="' + esc(v) + '">' + esc(o.label) + '<span class="chip-tag">' + esc(o.tag) + '</span></button>';
    }).join('');
    if (el.effortNow) el.effortNow.textContent = effortDisplayText(info);
    if (el.effortHint) el.effortHint.innerHTML = '이 모델 지원값: <b>' + esc(sup.join(' · ')) + '</b>. 지원하지 않는 값(예: glm의 none, UnoRouter의 light)은 표시하지 않아요. <b>기본값</b>은 파라미터를 보내지 않고, 모델을 바꿔 지원하지 않는 값이 되면 가장 가까운 허용값으로 자동 조정돼요.';
  }
  function fmtTempNum(t) {
    return (Math.abs(t - Math.round(t)) < 1e-9) ? Number(t).toFixed(1) : String(t);
  }
  function renderTempUi() {
    if (!el.tempChips) return;
    var t = state.settings.temperature;
    var set = CS.isTempSet(t);
    if (el.setTemperature) {
      el.setTemperature.value = set ? String(Math.max(0, Math.min(1.5, t))) : '0.7';
      el.setTemperature.classList.toggle('off', !set);
    }
    if (el.tempValue) el.tempValue.textContent = set ? ('temperature ' + fmtTempNum(t)) : '기본값 (미전송)';
    $$('#tempChips [data-temp]').forEach(function (b) {
      var v = b.getAttribute('data-temp');
      var on = (!set && v === 'default') || (set && Math.abs(Number(v) - t) < 0.001);
      b.classList.toggle('on', on);
    });
  }
  function fmtRateClock(sec) {
    try {
      var d = new Date(sec * 1000);
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    } catch (e) { return ''; }
  }
  function renderRateHint() {
    var r = state.rate || (CS.github && CS.github.getRate ? CS.github.getRate() : null);
    if (!el.ghRateHint) return;
    if (!r || !r.updatedAt) {
      el.ghRateHint.className = 'hint gh-rate-hint';
      el.ghRateHint.textContent = 'GitHub API 호출 한도: 아직 호출 기록이 없어요 (시간당 5,000회 · 남은 양은 요청마다 갱신)';
      return;
    }
    var low = r.remaining <= 100;
    el.ghRateHint.className = 'hint gh-rate-hint' + (low || r.exceeded ? ' warn' : '');
    el.ghRateHint.textContent = (low || r.exceeded ? '⚠ ' : '') + 'GitHub API 호출 한도: 남음 ' + r.remaining + '/' + r.limit + (r.reset ? ' · 리셋 ' + fmtRateClock(r.reset) : '') + (r.exceeded ? ' · 한도 초과' : '');
  }
  function rateSheetSuffix() {
    var r = state.rate;
    if (!r || !r.updatedAt) return '';
    if (r.remaining <= 100) return ' · GitHub 한도 남음 ' + r.remaining + (r.reset ? ' (' + fmtRateClock(r.reset) + ' 리셋)' : '');
    return '';
  }

  function renderSettings() {
    var s = state.settings;
    var p = presetNow();
    renderPresetChips();
    el.presetDesc.textContent = p.desc;
    el.setBaseUrl.readOnly = false;
    el.setBaseUrl.value = baseUrlNow();
    el.setBaseUrl.placeholder = s.preset === 'custom' ? 'https://…/v1' : p.baseUrl;
    el.btnResetBaseUrl.hidden = s.preset === 'custom';
    el.veniceOpts.hidden = s.preset !== 'venice';
    el.setVeniceNoSys.checked = s.veniceNoSystemPrompt !== false;
    el.setVeniceMaxTokens.value = String(s.veniceMaxTokens || 0);
    el.setApiKey.value = s.apiKeys[s.preset] || '';
    el.setApiKey.placeholder = p.keyHint;
    renderModelChips();
    el.setModel.value = modelNow();
    el.setGhPat.value = s.gh.pat || '';
    renderRepoSelects();
    el.setGhBranch.value = s.gh.branch || '';
    el.setConfirmWrite.checked = !!s.gh.confirmWrite;
    el.setAutoFix.checked = s.autoFix !== false;
    el.setGhApiBase.value = s.gh.apiBase || 'https://api.github.com';
    if (el.setVeniceMediaBase) el.setVeniceMediaBase.value = s.veniceMediaBase || '';
    el.setSystemPrompt.value = s.systemPrompt || CS.DEFAULT_SYSTEM_PROMPT;
    el.costToday.textContent = fmtUsd(state.usage.todayUsd);
    el.costTotal.textContent = fmtUsd(state.usage.totalUsd);
    el.costSession.textContent = fmtUsd(sessionCost(currentSession()));
    if (el.setDailyLimit) el.setDailyLimit.value = String(Number(s.dailyLimitUsd) || 0);
    el.aboutVersion.textContent = 'v' + CS.APP_VERSION;
    renderRoundChips();
    renderEffortUi();
    renderTempUi();
    renderRateHint();
    renderNotifyPermUi();
    // v1.3.4: 테마 · 전역 메모리 · 스니펫 · 고급 샘플링 · 음성 자동 전송
    renderThemeUi();
    renderMemoryUi();
    renderSnippetUi();
    var smpNow = normalizeSampling(s.sampling);
    if (el.setTopP) el.setTopP.value = (typeof smpNow.topP === 'number') ? String(smpNow.topP) : '';
    if (el.setFreqPenalty) el.setFreqPenalty.value = (typeof smpNow.frequencyPenalty === 'number') ? String(smpNow.frequencyPenalty) : '';
    if (el.setPresPenalty) el.setPresPenalty.value = (typeof smpNow.presencePenalty === 'number') ? String(smpNow.presencePenalty) : '';
    if (el.setSeed) el.setSeed.value = (typeof smpNow.seed === 'number') ? String(smpNow.seed) : '';
    if (el.setVoiceAutoSend) el.setVoiceAutoSend.checked = s.voiceAutoSend === true;
    if (el.setBackupUsage) el.setBackupUsage.checked = state.backupUsage !== false;
  }

  function flashSaved() {
    if (!el.saveHint) return;
    el.saveHint.textContent = '저장됨 · 이 브라우저에만';
    el.saveHint.classList.add('on');
    clearTimeout(flashSaved._t);
    flashSaved._t = setTimeout(function () {
      el.saveHint.textContent = '이 브라우저에만 저장됨';
      el.saveHint.classList.remove('on');
    }, 1500);
  }

  async function loadReposForSettings() {
    var hintEls = [el.repoLoadHint, el.ghSheetStatus];
    hintEls.forEach(function (h) { if (h) { h.textContent = '저장소를 불러오는 중…'; } });
    try {
      if (!state.settings.gh.pat) throw new Error('먼저 GitHub Personal Access Token을 넣어 주세요');
      var res = await CS.github.listRepos(ghCfg(), { per_page: 100 });
      state.settings.gh.repos = res.repos.map(function (r) { return { full_name: r.full_name, private: r.private, default_branch: r.default_branch }; });
      var autoPickedRepo = '';
      if (!state.settings.gh.repo && res.repos.length) { state.settings.gh.repo = res.repos[0].full_name; autoPickedRepo = state.settings.gh.repo; }
      saveSettings();
      renderRepoSelects();
      if (autoPickedRepo) { applyRepoProfile(autoPickedRepo); renderPinBar(); }
      hintEls.forEach(function (h) { if (h) h.textContent = res.repos.length + '개 저장소를 불러왔어요'; });
      if (state.settings.gh.repo) {
        el.setGhRepo.value = state.settings.gh.repo;
        el.ghRepoSelect.value = state.settings.gh.repo;
      }
    } catch (e) {
      hintEls.forEach(function (h) { if (h) h.textContent = e.message || String(e); });
    }
  }

  /* ────────────────────────────── 렌더: GitHub 시트 ────────────────────────────── */
  function ghStatusText() {
    if (!state.settings.gh.pat) return 'GitHub 토큰이 없어요. 설정에서 Personal Access Token을 넣어 주세요.';
    if (!state.settings.gh.repo) return '저장소를 선택해 주세요.';
    return '연결됨 · ' + state.settings.gh.repo + (state.settings.gh.branch ? ' · ' + state.settings.gh.branch : '');
  }

  function renderGithubSheet() {
    renderRepoSelects();
    el.ghSheetStatus.textContent = ghStatusText() + rateSheetSuffix();
    renderRepoProfileUi();
    var repo = state.settings.gh.repo || '';
    if (el.ghCodespacesLink) {
      el.ghCodespacesLink.href = repo ? ('https://codespaces.new/' + repo) : '#';
      el.ghCodespacesLink.hidden = !repo;
    }
    el.projRepoLabel.textContent = repo || '저장소를 선택하세요';
    if (el.projectNotes) {
      if (document.activeElement !== el.projectNotes) el.projectNotes.value = repo ? projectNotes(repo) : '';
      el.projectNotes.disabled = !repo;
    }
    var tab = state.gh.tab;
    el.ghTabFiles.classList.toggle('on', tab === 'files');
    el.ghTabActions.classList.toggle('on', tab === 'actions');
    el.ghFilesPanel.hidden = tab !== 'files';
    el.ghActionsPanel.hidden = tab !== 'actions';
    if (tab === 'files') renderGhFiles();
    else renderGhActions();
  }

  function renderGhFiles() {
    var g = state.gh;
    el.ghCrumb.textContent = '/' + (g.path || '');
    if (el.ghFileSearch && document.activeElement !== el.ghFileSearch) el.ghFileSearch.value = g.search || '';
    if (el.ghSearchHint) el.ghSearchHint.textContent = '';
    if (g.filesLoading) { el.ghFileList.innerHTML = '<div class="gh-empty">불러오는 중…</div>'; return; }
    if (g.error) { el.ghFileList.innerHTML = '<div class="gh-empty err">' + esc(g.error) + '</div>'; return; }
    if (!g.files) {
      el.ghFileList.innerHTML = '<div class="gh-empty">' + (state.settings.gh.repo && state.settings.gh.pat ? '폴더를 불러오려면 새로고침을 누르세요.' : '저장소와 토큰을 먼저 설정해 주세요.') + '</div>';
      return;
    }
    if (!g.files.entries.length) { el.ghFileList.innerHTML = '<div class="gh-empty">빈 폴더예요</div>'; return; }
    // v1.3.4: 실시간 파일명 필터 (이름·경로 부분일치 · 대소문자 무시)
    var q = String(g.search || '').trim().toLowerCase();
    var entries = g.files.entries;
    if (q) {
      entries = entries.filter(function (e) {
        return String(e.name || '').toLowerCase().indexOf(q) !== -1 || String(e.path || '').toLowerCase().indexOf(q) !== -1;
      });
      if (el.ghSearchHint) el.ghSearchHint.textContent = q ? ('검색 ' + entries.length + ' / ' + g.files.entries.length + '개') : '';
    }
    if (!entries.length) { el.ghFileList.innerHTML = '<div class="gh-empty">“' + esc(g.search.trim()) + '”와 일치하는 파일이 없어요</div>'; return; }
    el.ghFileList.innerHTML = entries.map(function (e) {
      var pins = pinsFor(state.settings.gh.repo);
      var row = '<button type="button" class="gh-row" data-ghfile="' + esc(e.path) + '" data-ghtype="' + esc(e.type) + '">' +
        '<span class="gh-ico">' + (e.type === 'dir' ? '📁' : '📄') + '</span>' +
        '<span class="gh-row-name">' + esc(e.name) + '</span>' +
        '<span class="gh-row-meta">' + (e.type === 'dir' ? '폴더' : fmtSize(e.size)) + '</span>' +
        '</button>';
      if (e.type !== 'file') return '<div class="gh-row-wrap">' + row + '</div>';
      var on = pins.indexOf(e.path) !== -1;
      return '<div class="gh-row-wrap">' + row +
        '<button type="button" class="gh-pin-btn' + (on ? ' on' : '') + '" data-pin-path="' + esc(e.path) + '" aria-label="' + (on ? '핀 해제' : '핀 고정') + '" title="' + (on ? '핀 해제' : '핀 고정 (채팅 컨텍스트에 자동 첨부)') + '">' + (on ? '📍' : '📌') + '</button></div>';
    }).join('');
  }

  function renderGhActions() {
    var g = state.gh;
    if (el.ghReleasesLink) {
      el.ghReleasesLink.href = state.settings.gh.repo ? ('https://github.com/' + state.settings.gh.repo + '/releases') : '#';
      el.ghReleasesLink.hidden = !state.settings.gh.repo;
    }
    if (g.actionsLoading) {
      el.ghWorkflowList.innerHTML = '<div class="gh-empty">불러오는 중…</div>';
      el.ghRunList.innerHTML = '';
      return;
    }
    if (g.error) {
      el.ghWorkflowList.innerHTML = '<div class="gh-empty err">' + esc(g.error) + '</div>';
      el.ghRunList.innerHTML = '';
      return;
    }
    if (!g.workflows) {
      el.ghWorkflowList.innerHTML = '<div class="gh-empty">' + (state.settings.gh.repo && state.settings.gh.pat ? 'Actions를 불러오려면 새로고침을 누르세요.' : '저장소와 토큰을 먼저 설정해 주세요.') + '</div>';
      el.ghRunList.innerHTML = '';
      return;
    }
    el.ghWorkflowList.innerHTML = (g.workflows.workflows.length ? g.workflows.workflows.map(function (w) {
      return '<div class="gh-row static"><span class="gh-ico">⚙</span><span class="gh-row-name">' + esc(w.name) + '</span><span class="gh-row-meta">' + esc(w.state) + '</span></div>';
    }).join('') : '<div class="gh-empty">워크플로가 없어요</div>');
    var runs = g.runs ? g.runs.runs : [];
    el.ghRunList.innerHTML = runs.length ? runs.map(function (r) {
      var cls = r.conclusion === 'success' ? 'ok' : (r.conclusion && r.conclusion !== 'success' && r.status === 'completed' ? 'fail' : (r.status === 'in_progress' || r.status === 'queued' ? 'run' : ''));
      var mark = r.conclusion === 'success' ? '✓' : (cls === 'fail' ? '✗' : (cls === 'run' ? '…' : '·'));
      var main = '<button type="button" class="gh-row-main" data-run-id="' + esc(r.id) + '">' +
        '<span class="gh-ico">' + mark + '</span>' +
        '<span class="gh-row-name">' + esc(r.name) + ' <small>#' + esc(r.run_number || r.id) + '</small><small class="gh-run-sub">' + esc(r.head_branch || '') + ' · ' + esc(r.conclusion || r.status) + ' · ' + esc(fmtTime(r.updated_at || r.created_at)) + '</small></span>' +
        '<span class="gh-row-meta">로그</span></button>';
      var fix = '';
      if (cls === 'fail' && state.settings.autoFix !== false) {
        fix = '<button type="button" class="autofix-btn" data-autofix-run="' + esc(r.id) + '" data-autofix-label="' + esc((r.run_number || r.id) + ' ' + r.name) + '">실패 로그 읽고 자동 수정</button>';
      }
      // v1.3.4: ↻ 재실행 (POST actions/runs/{id}/rerun → 실행 상태 폴링)
      var rerunBtn = '<button type="button" class="rerun-btn" data-rerun-run="' + esc(r.id) + '" data-rerun-label="' + esc('#' + (r.run_number || r.id) + ' ' + r.name) + '" aria-label="재실행" title="이 실행을 다시 돌려요">↻ 재실행</button>';
      return '<div class="gh-row run ' + cls + '" data-run-id="' + esc(r.id) + '"><div class="gh-run-top">' + main + rerunBtn + '</div>' + fix + '</div>';
    }).join('') : '<div class="gh-empty">실행 기록이 없어요</div>';
  }

  async function ghLoadFiles(path) {
    if (!state.settings.gh.repo || !state.settings.gh.pat) { renderGhFiles(); return; }
    var nextPath = path || '';
    if (nextPath !== (state.gh.path || '')) {
      state.gh.search = '';
      if (el.ghFileSearch) el.ghFileSearch.value = '';
    }
    state.gh.path = nextPath;
    state.gh.filesLoading = true; state.gh.error = ''; state.gh.files = null;
    renderGithubSheet();
    try {
      var res = await CS.github.listFiles(ghCfg(), { repo: state.settings.gh.repo, path: state.gh.path, ref: state.settings.gh.branch || undefined });
      state.gh.files = res;
    } catch (e) {
      state.gh.error = e.message || String(e);
    }
    state.gh.filesLoading = false;
    renderGithubSheet();
  }

  async function ghLoadActions() {
    if (!state.settings.gh.repo || !state.settings.gh.pat) { renderGhActions(); return; }
    state.gh.actionsLoading = true; state.gh.error = '';
    renderGithubSheet();
    try {
      var out = await Promise.all([
        CS.github.listWorkflows(ghCfg(), { repo: state.settings.gh.repo }),
        CS.github.listRuns(ghCfg(), { repo: state.settings.gh.repo, per_page: 10 })
      ]);
      state.gh.workflows = out[0];
      state.gh.runs = out[1];
    } catch (e) {
      state.gh.error = e.message || String(e);
    }
    state.gh.actionsLoading = false;
    renderGithubSheet();
  }

  /* ────────────────────────────── 파일 모달 ────────────────────────────── */
  async function openFileModal(path) {
    state.gh.currentFile = { path: path, sha: '', content: '' };
    state.gh.editing = false;
    el.fileTitle.textContent = path;
    el.fileMeta.textContent = '불러오는 중…';
    el.fileView.textContent = '';
    el.fileView.hidden = false;
    el.fileEdit.hidden = true;
    el.fileEdit.value = '';
    el.fileMsg.hidden = true;
    el.btnFileCommit.hidden = true;
    el.btnFileEdit.hidden = false;
    el.btnFileEdit.textContent = '편집';
    el.btnFileEdit.disabled = true;
    el.fileStatus.textContent = '';
    updateFilePinButton();
    openOverlay('fileOverlay');
    try {
      var res = await CS.github.readFile(ghCfg(), { repo: state.settings.gh.repo, path: path, ref: state.settings.gh.branch || undefined });
      state.gh.currentFile = { path: res.path, sha: res.sha, content: res.content };
      el.fileMeta.textContent = fmtSize(res.size) + ' · sha ' + String(res.sha || '').slice(0, 7) + (res.truncated ? ' · 앞부분만 표시' : '');
      el.fileView.textContent = res.content || '(빈 파일)';
      el.btnFileEdit.disabled = false;
      updateFilePinButton();
    } catch (e) {
      el.fileMeta.textContent = '';
      el.fileView.textContent = '불러오지 못했어요: ' + (e.message || e);
    }
  }

  function toggleFileEdit(on) {
    var f = state.gh.currentFile;
    if (!f) return;
    state.gh.editing = !!on;
    if (on) {
      el.fileEdit.value = el.fileView.textContent === '(빈 파일)' ? '' : (f.content || '');
      el.fileEdit.hidden = false;
      el.fileView.hidden = true;
      el.fileMsg.hidden = false;
      el.fileMsg.value = 'Update ' + f.path;
      el.btnFileCommit.hidden = false;
      el.btnFileEdit.textContent = '취소';
    } else {
      el.fileEdit.hidden = true;
      el.fileView.hidden = false;
      el.fileMsg.hidden = true;
      el.btnFileCommit.hidden = true;
      el.btnFileEdit.textContent = '편집';
    }
  }

  async function commitManualFile() {
    var f = state.gh.currentFile;
    if (!f) return;
    var content = el.fileEdit.value;
    var msg = el.fileMsg.value.trim() || ('Update ' + f.path);
    var guard = scanSecret(content);
    if (guard) { el.fileStatus.textContent = '커밋 차단됨: 내용에 ' + guard + '이(가) 들어 있어요.'; return; }
    el.btnFileCommit.disabled = true;
    el.fileStatus.textContent = '커밋하는 중…';
    try {
      var res = await CS.github.writeFile(ghCfg(), {
        repo: state.settings.gh.repo, path: f.path, content: content, message: msg,
        branch: state.settings.gh.branch || undefined, sha: f.sha || undefined
      });
      f.sha = ''; f.content = content;
      try {
        var again = await CS.github.readFile(ghCfg(), { repo: state.settings.gh.repo, path: f.path, ref: state.settings.gh.branch || undefined });
        f.sha = again.sha; f.content = again.content;
      } catch (e2) { /* 다음 커밋 때 writeFile이 SHA를 다시 조회한다 */ }
      el.fileStatus.textContent = '커밋 완료 · ' + String(res.commit || '').slice(0, 7) + ' · ' + res.branch;
      toast('커밋했어요 · ' + String(res.commit || '').slice(0, 7));
      toggleFileEdit(false);
      el.fileView.textContent = content || '(빈 파일)';
      el.fileMeta.textContent = fmtSize(new TextEncoder().encode(content).length) + ' · 새 커밋 ' + String(res.commit || '').slice(0, 7);
      if (state.gh.tab === 'files') ghLoadFiles(state.gh.path);
    } catch (e) {
      el.fileStatus.textContent = e.message || String(e);
    }
    el.btnFileCommit.disabled = false;
  }

  /* ────────────────────────────── 로그 모달 ────────────────────────────── */
  async function openRunLogs(runId) {
    el.logTitle.textContent = '빌드 로그' + (runId ? ' · #' + runId : ' · 최신 실행');
    el.logSummary.innerHTML = '<div class="gh-empty">로그를 불러오는 중…</div>';
    el.logView.textContent = '';
    el.logArtifacts.innerHTML = '';
    openOverlay('logOverlay');
    try {
      var res = await CS.github.getRunLogs(ghCfg(), { repo: state.settings.gh.repo, run_id: runId || undefined });
      if (res.found === false) {
        el.logSummary.innerHTML = '<div class="gh-empty">' + esc(res.message) + '</div>';
        return;
      }
      changeLogTitle('빌드 로그 · #' + (res.run.run_number || res.run.id) + ' · ' + res.conclusion);
      var meta = buildMeta('gh_get_run_logs', {}, res);
      var fixBtn = '';
      if (!res.success && state.settings.autoFix !== false) {
        fixBtn = '<button type="button" class="btn-primary autofix-btn" data-autofix-run="' + esc(res.run.id) + '" data-autofix-label="' + esc((res.run.run_number || res.run.id) + ' ' + res.run.name) + '">실패 로그 읽고 자동 수정</button>';
      }
      el.logSummary.innerHTML = '<div class="log-head ' + (res.success ? 'ok' : 'fail') + '">' + esc(res.summary) + '</div>' + fixBtn;
      el.logArtifacts.innerHTML = artifactsHtml(res.artifacts, res.repo);
      el.logView.textContent = meta.detailsText;
      noteRunCompletion(res);
    } catch (e) {
      el.logSummary.innerHTML = '<div class="gh-empty err">' + esc(e.message || String(e)) + '</div>';
    }
  }
  function changeLogTitle(t) { el.logTitle.textContent = t; }

  /* ────────────────────────────── 커밋 기록 · 복원 모달 ────────────────────────────── */
  async function openCommitsModal() {
    if (!state.settings.gh.repo || !state.settings.gh.pat) { toast('저장소와 토큰을 먼저 설정해 주세요'); return; }
    el.commitsTitle.textContent = '커밋 기록 · 복원';
    el.commitsStatus.textContent = '';
    el.commitList.innerHTML = '<div class="gh-empty">커밋 목록을 불러오는 중…</div>';
    openOverlay('commitsOverlay');
    try {
      var res = await CS.github.listCommits(ghCfg(), { repo: state.settings.gh.repo, branch: state.settings.gh.branch || undefined, per_page: 15 });
      state.gh.commits = res.commits;
      if (!res.commits.length) { el.commitList.innerHTML = '<div class="gh-empty">커밋이 없어요</div>'; return; }
      el.commitList.innerHTML = res.commits.map(function (c, i) {
        var first = String(c.message || '').split('\n')[0];
        return '<div class="commit-item" data-commit-sha="' + esc(c.sha) + '" data-commit-msg="' + esc(first) + '">' +
          '<div class="commit-info">' +
          '<div class="commit-msg">' + (i === 0 ? '<span class="pill">최신</span> ' : '') + esc(first || '(메시지 없음)') + '</div>' +
          '<div class="commit-sub"><code>' + esc(String(c.sha).slice(0, 7)) + '</code> · ' + esc(c.author || '') + ' · ' + esc(fmtTime(c.date)) + '</div>' +
          '</div>' +
          '<button type="button" class="btn-ghost restore-btn" data-action="restore-commit" data-sha="' + esc(c.sha) + '" data-msg="' + esc(first) + '">이 시점으로 복원</button>' +
          '<div class="restore-confirm" data-confirm-for="' + esc(c.sha) + '" hidden>' +
          '<div class="hint">현재 파일 전체가 이 커밋(' + esc(String(c.sha).slice(0, 7)) + ') 시점으로 돌아가고, 새 복원 커밋이 생겨요. 기록은 지워지지 않아요. 실행할까요?</div>' +
          '<div class="row end"><button type="button" class="btn-ghost" data-action="cancel-restore" data-sha="' + esc(c.sha) + '">취소</button>' +
          '<button type="button" class="btn-primary" data-action="confirm-restore" data-sha="' + esc(c.sha) + '" data-msg="' + esc(first) + '">복원 실행</button></div></div>' +
          '</div>';
      }).join('');
    } catch (e) {
      el.commitList.innerHTML = '<div class="gh-empty err">' + esc(e.message || String(e)) + '</div>';
    }
  }

  async function runRestoreCommit(sha, msg) {
    if (state.busy) { toast('지금 작업 중이에요'); return; }
    el.commitsStatus.textContent = '복원 커밋을 만드는 중…';
    try {
      var res = await CS.github.restoreCommit(ghCfg(), { repo: state.settings.gh.repo, branch: state.settings.gh.branch || undefined, sha: sha, message: msg || '' });
      el.commitsStatus.textContent = '복원 완료 · 새 커밋 ' + String(res.commit || '').slice(0, 7) + ' → ' + String(res.restoredTo || '').slice(0, 7) + ' 시점의 트리';
      toast('복원 커밋 생성됨 · ' + String(res.commit || '').slice(0, 7));
      state.gh.files = null;
      if (state.gh.tab === 'files') ghLoadFiles(state.gh.path);
      var keep = el.commitsStatus.textContent;
      var res2 = await CS.github.listCommits(ghCfg(), { repo: state.settings.gh.repo, branch: state.settings.gh.branch || undefined, per_page: 15 });
      if (res2 && res2.commits) {
        var cur = el.commitList.innerHTML;
        // 목록만 새로 다시 그린다 (안내 문구 유지)
        var html = res2.commits.map(function (c, i) {
          var first = String(c.message || '').split('\n')[0];
          return '<div class="commit-item" data-commit-sha="' + esc(c.sha) + '">' +
            '<div class="commit-info"><div class="commit-msg">' + (i === 0 ? '<span class="pill">최신</span> ' : '') + esc(first || '(메시지 없음)') + '</div>' +
            '<div class="commit-sub"><code>' + esc(String(c.sha).slice(0, 7)) + '</code> · ' + esc(c.author || '') + ' · ' + esc(fmtTime(c.date)) + '</div></div>' +
            '<button type="button" class="btn-ghost restore-btn" data-action="restore-commit" data-sha="' + esc(c.sha) + '" data-msg="' + esc(first) + '">이 시점으로 복원</button>' +
            '<div class="restore-confirm" data-confirm-for="' + esc(c.sha) + '" hidden>' +
            '<div class="hint">현재 파일 전체가 이 커밋(' + esc(String(c.sha).slice(0, 7)) + ') 시점으로 돌아가고, 새 복원 커밋이 생겨요. 기록은 지워지지 않아요. 실행할까요?</div>' +
            '<div class="row end"><button type="button" class="btn-ghost" data-action="cancel-restore" data-sha="' + esc(c.sha) + '">취소</button>' +
            '<button type="button" class="btn-primary" data-action="confirm-restore" data-sha="' + esc(c.sha) + '" data-msg="' + esc(first) + '">복원 실행</button></div></div></div>';
        }).join('');
        el.commitList.innerHTML = html;
        el.commitsStatus.textContent = keep;
      }
    } catch (e) {
      el.commitsStatus.textContent = '복원 실패: ' + (e.message || String(e));
    }
  }

  /* ────────────────────────────── 시트 열기/닫기 ────────────────────────────── */
  function openOverlay(id) {
    var node = document.getElementById(id);
    if (!node) return;
    node.hidden = false;
    // 다음 프레임에 open 클래스 (전환 애니메이션)
    requestAnimationFrame(function () { node.classList.add('open'); });
    document.body.classList.add('no-scroll');
  }
  function closeOverlay(id) {
    var node = document.getElementById(id);
    if (!node) return;
    node.classList.remove('open');
    node.hidden = true;
    // v1.3.4: 샌드박스 닫을 때 srcdoc을 비워 스크립트를 안전하게 종료
    if (id === 'sandboxOverlay' && el.sandboxFrame) {
      try { el.sandboxFrame.srcdoc = ''; el.sandboxFrame.removeAttribute('srcdoc'); } catch (e) {}
    }
    if (!$$('.overlay:not([hidden])').length) document.body.classList.remove('no-scroll');
  }
  function closeAllOverlays() {
    ['settingsOverlay', 'githubOverlay', 'historyOverlay', 'fileOverlay', 'logOverlay', 'commitsOverlay', 'mediaOverlay', 'updateOverlay', 'newAppOverlay', 'previewOverlay', 'sandboxOverlay'].forEach(closeOverlay);
  }

  function resetPagesUi() {
    if (el.ghPagesStatus) el.ghPagesStatus.textContent = '';
    if (el.ghWorkflowStatus) el.ghWorkflowStatus.textContent = '';
    if (el.ghLiveLink) { el.ghLiveLink.hidden = true; el.ghLiveLink.href = '#'; }
  }

  function openSettings() {
    renderSettings();
    clearHintReset();
    el.repoLoadHint.textContent = '';
    if (el.backupHint) el.backupHint.textContent = 'API 키와 GitHub 토큰(PAT)은 백업 파일에 절대 들어가지 않고, 불러와도 기존 키를 그대로 보존해요.';
    openOverlay('settingsOverlay');
  }
  function openGithub() {
    renderGithubSheet();
    openOverlay('githubOverlay');
    if (state.settings.gh.pat && state.settings.gh.repo) {
      if (state.gh.tab === 'files' && !state.gh.files && !state.gh.filesLoading) ghLoadFiles(state.gh.path);
      if (state.gh.tab === 'actions' && !state.gh.workflows && !state.gh.actionsLoading) ghLoadActions();
    }
  }
  function openHistory() {
    state.histSearch = '';
    if (el.histSearch) el.histSearch.value = '';
    renderHistoryList();
    openOverlay('historyOverlay');
  }

  function renderHistoryList() {
    var curRepo = state.settings.gh.repo || '';
    var list = state.sessions.slice().sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    if (state.histFilter === 'repo' && curRepo) {
      list = list.filter(function (s) { return (s.repo || '') === curRepo; });
    }
    // v1.3.2: 대화 검색 — 제목과 메시지 본문(질문·답변)을 대소문자 무시로 실시간 필터
    var hq = String(state.histSearch || '').trim().toLowerCase();
    if (hq) {
      list = list.filter(function (s) {
        if (String(s.title || '').toLowerCase().indexOf(hq) !== -1) return true;
        return (s.messages || []).some(function (m) {
          return (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.toLowerCase().indexOf(hq) !== -1;
        });
      });
    }
    if (el.histFilter) {
      $$('#histFilter [data-histfilter]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-histfilter') === state.histFilter); });
    }
    el.historyList.innerHTML = list.map(function (s) {
      var count = (s.messages || []).filter(function (m) { return m.role === 'user'; }).length;
      var repo = s.repo || '';
      var menuOpen = state.histMenu === s.id;
      var shareBtn = (typeof navigator !== 'undefined' && typeof navigator.share === 'function') ? '<button type="button" class="btn-ghost sm" data-share-md="' + esc(s.id) + '">공유</button>' : '';
      return '<div class="hist-wrap' + (menuOpen ? ' menu-open' : '') + '">' +
        '<div class="hist-item' + (s.id === state.activeId ? ' on' : '') + '" data-sid="' + esc(s.id) + '">' +
        '<button type="button" class="hist-main" data-switch="' + esc(s.id) + '">' +
        '<span class="hist-title">' + esc(s.title || '새 대화') + '</span>' +
        '<span class="hist-sub">' + (repo ? '<span class="hist-repo">' + esc(repo) + '</span> · ' : '') + esc(fmtTime(s.updatedAt)) + ' · ' + count + '개 질문</span></button>' +
        '<button type="button" class="hist-more" data-hist-more="' + esc(s.id) + '" aria-label="더보기" aria-expanded="' + (menuOpen ? 'true' : 'false') + '" title="Markdown 내보내기">⋯</button>' +
        '<button type="button" class="hist-del" data-del="' + esc(s.id) + '" aria-label="삭제">' + TRASH_SVG + '</button>' +
        '</div>' +
        (menuOpen ? '<div class="hist-menu" data-hist-menu="' + esc(s.id) + '">' +
          '<button type="button" class="btn-primary sm" data-export-md="' + esc(s.id) + '">⬇ Markdown 내보내기</button>' + shareBtn +
          '<label class="hist-menu-tools"><input type="checkbox" id="exportToolsChk"' + (state.histExportTools !== false ? ' checked' : '') + '> 도구 요약 포함</label>' +
          '</div>' : '') +
        '</div>';
    }).join('') || ('<div class="gh-empty">' + (hq ? '검색 결과가 없어요' : '대화가 없어요') + '</div>');
  }

  function switchSession(id) {
    if (state.busy) stopGeneration();
    if (!findSession(id)) return;
    state.activeId = id;
    state.turnRound = 0;
    state.histMenu = '';
    stopTts();
    saveSessions();
    closeOverlay('historyOverlay');
    renderAll();
    scrollToBottom(true);
  }
  function deleteSession(id) {
    var idx = -1;
    for (var i = 0; i < state.sessions.length; i++) if (state.sessions[i].id === id) { idx = i; break; }
    if (idx === -1) return;
    state.sessions.splice(idx, 1);
    if (!state.sessions.length) newSession(false);
    if (state.activeId === id) { state.activeId = state.sessions[0].id; state.turnRound = 0; }
    saveSessions();
    renderHistoryList();
    renderAll();
  }

  function clearAllSessions() {
    state.sessions = [];
    newSession(false);
    state.turnCheckpoint = null;
    state.cpConfirm = null;
    saveSessions();
    renderAll();
    renderHistoryList();
  }

  /* ────────────────────────────── 업데이트 / 서비스 워커 ────────────────────────────── */
  function initSW() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).then(function (reg) {
      state.reg = reg;
      if (reg.waiting) showUpdateSheet(reg.waiting);
      reg.addEventListener('updatefound', function () {
        var sw = reg.installing;
        if (!sw) return;
        sw.addEventListener('statechange', function () {
          if (sw.state === 'installed' && navigator.serviceWorker.controller) showUpdateSheet(sw);
        });
      });
      reg.update().catch(function () {});
      setInterval(function () { if (!document.hidden) reg.update().catch(function () {}); }, 60000);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) reg.update().catch(function () {}); });
    }).catch(function () {});
    var refreshing = false;
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      // 첫 설치(clients.claim)는 새로고침하지 않는다. 업데이트로 제어자가 바뀔 때만 다시 연다.
      if (!hadController) { hadController = true; return; }
      if (refreshing) return;
      refreshing = true;
      location.reload();
    });
  }

  function askSwVersion(sw) {
    return new Promise(function (resolve) {
      try {
        var mc = new MessageChannel();
        var t = setTimeout(function () { resolve(''); }, 900);
        mc.port1.onmessage = function (ev) { clearTimeout(t); resolve((ev.data && ev.data.version) || ''); };
        sw.postMessage({ type: 'GET_VERSION' }, [mc.port2]);
      } catch (e) { resolve(''); }
    });
  }

  async function showUpdateSheet(sw) {
    state.swWaiting = sw;
    var v = await askSwVersion(sw);
    el.updateTitle.textContent = '새 버전 준비됨' + (v ? ' · v' + v : '');
    el.updateText.textContent = '업데이트하면 새 코드로 다시 열려요. 대화와 설정은 그대로 남아요.';
    el.btnUpdateNow.textContent = '지금 업데이트';
    el.btnUpdateLater.hidden = false;
    el.btnUpdateNow.onclick = function () {
      try { localStorage.setItem(CS.STORAGE_KEYS.updatedTo, v || 'new'); } catch (e) {}
      if (sw) sw.postMessage({ type: 'SKIP_WAITING' });
      closeOverlay('updateOverlay');
    };
    el.btnUpdateLater.onclick = function () { closeOverlay('updateOverlay'); };
    openOverlay('updateOverlay');
  }

  function showUpdatedToast() {
    var v = '';
    try { v = localStorage.getItem(CS.STORAGE_KEYS.updatedTo) || ''; localStorage.removeItem(CS.STORAGE_KEYS.updatedTo); } catch (e) {}
    if (!v) return;
    el.updateTitle.textContent = '업데이트 완료' + (v && v !== 'new' ? ' · v' + v : '');
    el.updateText.textContent = '최신 버전으로 열었어요. 대화와 설정은 그대로예요.';
    el.btnUpdateNow.textContent = '확인';
    el.btnUpdateLater.hidden = true;
    el.btnUpdateNow.onclick = function () { closeOverlay('updateOverlay'); };
    openOverlay('updateOverlay');
  }

  async function checkUpdateNow() {
    if (!state.reg) { el.updateStatus.textContent = '이 브라우저는 서비스 워커를 지원하지 않아요'; return; }
    el.updateStatus.textContent = '확인 중…';
    try {
      await state.reg.update();
      await new Promise(function (r) { setTimeout(r, 1500); });
      var reg = state.reg;
      if (reg.waiting) { showUpdateSheet(reg.waiting); el.updateStatus.textContent = '새 버전이 준비됐어요'; }
      else if (reg.installing) { el.updateStatus.textContent = '새 버전을 내려받는 중이에요'; }
      else { el.updateStatus.textContent = '지금이 최신 버전이에요 (v' + CS.APP_VERSION + ')'; }
    } catch (e) { el.updateStatus.textContent = '업데이트 확인에 실패했어요'; }
  }

  /* ────────────────────────────── 아티팩트 다운로드 ────────────────────────────── */
  async function downloadArtifactFromButton(btn) {
    if (!btn || btn.disabled) return;
    var name = btn.getAttribute('data-art-name') || 'artifact';
    var url = btn.getAttribute('data-art-url') || '';
    var id = btn.getAttribute('data-art-id') || '';
    var repo = btn.getAttribute('data-art-repo') || state.settings.gh.repo;
    btn.disabled = true;
    var old = btn.textContent;
    btn.textContent = '내려받는 중…';
    try {
      var res = await CS.github.downloadArtifact(ghCfg(), { archive_download_url: url, id: id, name: name, repo: repo });
      toast('다운로드 시작 · ' + res.filename + ' (' + fmtSize(res.size) + ')');
    } catch (e) {
      toast('다운로드 실패 · ' + (e.message || e));
    }
    btn.disabled = false;
    btn.textContent = old;
  }

  /* ────────────────────────────── 복사 ────────────────────────────── */
  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  /* ────────────────────────────── 이벤트 연결 ────────────────────────────── */
  var clearAllArmed = 0;
  function clearHintReset() {
    clearAllArmed = 0;
    el.btnClearAll.textContent = '대화 히스토리 모두 지우기';
    el.btnClearAll.classList.remove('armed');
    el.clearHint.textContent = '';
  }

  /* ────────────────────────────── Venice 미디어 (이미지 · 영상) ────────────────────────────── */
  function mediaCfg() {
    return { key: state.settings.apiKeys.venice || '', base: state.settings.veniceMediaBase || '' };
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function recordMediaCost(usd, label) {
    usd = Number(usd) || 0;
    if (usd <= 0) return;
    state.usage.todayUsd = Math.round((state.usage.todayUsd + usd) * 1000000) / 1000000;
    state.usage.totalUsd = Math.round((state.usage.totalUsd + usd) * 1000000) / 1000000;
    state.usage.calls = (state.usage.calls || 0) + 1;
    var lim = Number(state.settings.dailyLimitUsd) || 0;
    var msg = label + ' ' + fmtUsd(usd) + ' 사용 · 오늘 ' + fmtUsd(state.usage.todayUsd);
    if (lim > 0 && state.usage.warnedDay !== state.usage.day && state.usage.todayUsd >= lim * 0.8) {
      state.usage.warnedDay = state.usage.day;
      toast('비용 한도의 80%를 넘었어요 · ' + msg);
    }
    saveUsage();
    updateCostFoot();
    if (el.costToday) { el.costToday.textContent = fmtUsd(state.usage.todayUsd); el.costTotal.textContent = fmtUsd(state.usage.totalUsd); }
  }

  function mediaLimitBlocked() {
    var lim = Number(state.settings.dailyLimitUsd) || 0;
    if (lim > 0 && state.usage.todayUsd >= lim) {
      var msg = '오늘 비용 상한(' + fmtUsd(lim) + ')에 도달해서 실행을 막았어요. 설정에서 한도를 올리면 쓸 수 있어요.';
      toast(msg);
      return msg;
    }
    return '';
  }

  function openMedia() {
    renderMedia();
    openOverlay('mediaOverlay');
  }

  function renderImgSizing() {
    var m = CS.veniceMedia.findImageModel(state.media.imgModel);
    var aspects;
    if (m.sizing === 'pixels') aspects = Object.keys(CS.veniceMedia.PIXEL_SIZES);
    else aspects = (m.aspectRatios || []).slice();
    if (aspects.indexOf(state.media.imgAspect) === -1) state.media.imgAspect = aspects[0] || '1:1';
    el.imgAspect.innerHTML = aspects.map(function (a) { return '<option value="' + esc(a) + '">' + esc(a) + '</option>'; }).join('');
    el.imgAspect.value = state.media.imgAspect;
    var hasRes = m.sizing === 'aspect_res' && m.resolutions && m.resolutions.length;
    el.imgResWrap.hidden = !hasRes;
    if (hasRes) {
      if (m.resolutions.indexOf(state.media.imgRes) === -1) state.media.imgRes = m.resolutions[0];
      el.imgRes.innerHTML = m.resolutions.map(function (r) { return '<option value="' + esc(r) + '">' + esc(r) + '</option>'; }).join('');
      el.imgRes.value = state.media.imgRes;
    }
  }

  function renderVidControls() {
    var m = CS.veniceMedia.findVideoModel(state.media.vidModel);
    function fill(sel, list, cur, emptyLabel) {
      var wrap = sel.closest('.col') || sel;
      if (!list || !list.length) { sel.innerHTML = '<option value="">' + emptyLabel + '</option>'; sel.disabled = true; if (wrap !== sel) wrap.hidden = true; return ''; }
      if (wrap !== sel) wrap.hidden = false;
      sel.disabled = false;
      if (list.indexOf(cur) === -1) cur = list[0];
      sel.innerHTML = list.map(function (v) { return '<option value="' + esc(v) + '">' + esc(v) + '</option>'; }).join('');
      sel.value = cur;
      return cur;
    }
    state.media.vidDuration = fill(el.vidDuration, m.durations, state.media.vidDuration, '없음') || m.durations[0];
    state.media.vidRes = fill(el.vidRes, m.resolutions, state.media.vidRes, '자동(원본 비율)');
    state.media.vidAspect = fill(el.vidAspect, m.aspectRatios, state.media.vidAspect, '이미지 비율');
    el.vidAudioRow.hidden = !m.audio;
    if (m.audio) el.vidAudio.checked = state.media.vidAudio !== false;
    el.vidImageWrap.hidden = m.kind !== 'image-to-video';
    el.vidImagePreview.innerHTML = state.media.vidImage ? '<img src="' + esc(state.media.vidImage) + '" alt="시작 이미지">' : '';
  }

  function invalidateVidQuote() {
    state.media.quote = null;
    if (el.vidQuoteBox) { el.vidQuoteBox.hidden = true; el.vidQuoteBox.innerHTML = ''; }
    if (el.btnVidQueue) { el.btnVidQueue.hidden = true; el.btnVidQueue.textContent = '생성 시작'; }
    if (el.vidStatus && !state.media.polling && !state.media.vidBusy) el.vidStatus.textContent = '';
  }

  function renderMedia() {
    var md = state.media;
    el.mediaKeyWarn.hidden = !!(state.settings.apiKeys.venice || '').trim();
    el.mediaTabImage.classList.toggle('on', md.tab === 'image');
    el.mediaTabVideo.classList.toggle('on', md.tab === 'video');
    el.mediaImagePanel.hidden = md.tab !== 'image';
    el.mediaVideoPanel.hidden = md.tab !== 'video';
    // 이미지 탭
    el.imgModeChips.querySelectorAll('[data-imgmode]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-imgmode') === md.imgMode); });
    el.imgGenPanel.hidden = md.imgMode !== 'gen';
    el.imgEditPanel.hidden = md.imgMode !== 'edit';
    if (!el.imgModel.options.length) {
      el.imgModel.innerHTML = CS.veniceMedia.IMAGE_MODELS.map(function (m) {
        return '<option value="' + esc(m.id) + '">' + esc(m.name + ' · Private' + (m.uncensored ? ' · 무검열' : '') + (m.badge && m.badge !== '무검열' ? ' · ' + m.badge : '') + ' · ' + m.pricingNote) + '</option>';
      }).join('');
    }
    el.imgModel.value = md.imgModel;
    renderImgSizing();
    if (document.activeElement !== el.imgPrompt) el.imgPrompt.value = md.imgPrompt || '';
    if (document.activeElement !== el.imgNegative) el.imgNegative.value = md.imgNegative || '';
    el.imgSafeOff.checked = state.media.imgSafeOff !== false;
    el.editModel.innerHTML = CS.veniceMedia.EDIT_MODELS.map(function (m) {
      return '<option value="' + esc(m.id) + '">' + esc(m.name + ' · Private' + (m.uncensored ? ' · 무검열' : '') + ' · ' + m.pricingNote) + '</option>';
    }).join('');
    el.editModel.value = md.editModel;
    el.editPreview.innerHTML = md.editImage ? '<img src="' + esc(md.editImage) + '" alt="편집할 사진"><div class="hint">' + esc(md.editImageName || '사진 1장') + '</div>' : '<div class="hint">사진을 고르면 여기에 보여요</div>';
    if (document.activeElement !== el.imgEditPrompt) el.imgEditPrompt.value = md.editPrompt || '';
    el.btnImgGenerate.disabled = !!md.imgBusy;
    el.btnImgEdit.disabled = !!md.editBusy;
    el.btnImgGenerate.textContent = md.imgBusy ? '생성 중…' : '이미지 생성';
    el.btnImgEdit.textContent = md.editBusy ? '편집 중…' : '편집하기';
    // 영상 탭
    if (!el.vidModel.options.length) {
      var groups = [['text-to-video', '텍스트 → 영상'], ['image-to-video', '이미지 → 영상']];
      el.vidModel.innerHTML = groups.map(function (g) {
        return '<optgroup label="' + g[1] + '">' + CS.veniceMedia.VIDEO_MODELS.filter(function (m) { return m.kind === g[0]; }).map(function (m) {
          var badge = String(m.badge || '').split(' · ').filter(function (b) { return b && !(m.uncensored && b === '무검열'); }).join(' · ');
          return '<option value="' + esc(m.id) + '">' + esc(m.name + ' · Private' + (m.uncensored ? ' · 무검열' : '') + (badge ? ' · ' + badge : '') + ' · ' + m.priceLabel) + '</option>';
        }).join('') + '</optgroup>';
      }).join('');
    }
    el.vidModel.value = md.vidModel;
    renderVidControls();
    if (document.activeElement !== el.vidPrompt) el.vidPrompt.value = md.vidPrompt || '';
    el.btnVidQuote.disabled = !!md.vidBusy || !!md.polling;
    el.btnVidQueue.disabled = !!md.vidBusy || !!md.polling;
      if (md.quote && !md.polling) {
        var q = md.quote;
        el.vidQuoteBox.hidden = false;
        el.vidQuoteBox.innerHTML = '예상 비용 <b>' + esc(fmtUsd(q.quote)) + '</b><div>' + esc(q.model.name + ' · ' + (q.model.kind === 'image-to-video' ? '이미지→영상' : '텍스트→영상') + ' · Private' + (q.model.uncensored ? ' · 무검열' : '')) + '</div><div>' + esc([q.payload.duration, q.payload.resolution, q.payload.aspect_ratio, q.model.audio ? ('audio ' + (q.payload.audio ? 'ON' : 'OFF')) : ''].filter(Boolean).join(' · ')) + '</div><div class="hint">견적은 무료이고 지금 시점 기준이에요. “이 가격으로 생성”을 누르면 차감돼요.</div>';
        el.btnVidQueue.hidden = false;
        el.btnVidQueue.textContent = '이 가격으로 생성 (' + fmtUsd(q.quote) + ')';
      } else {
        el.btnVidQueue.hidden = true;
      }
  }

  async function doImageGenerate() {
    var md = state.media;
    if (md.imgBusy) return;
    var args = { model: md.imgModel, prompt: md.imgPrompt, negative: md.imgNegative, aspect: md.imgAspect, resolution: md.imgRes, safeModeOff: md.imgSafeOff !== false };
    if (!String(args.prompt || '').trim()) { toast('프롬프트를 입력해 주세요'); el.imgPrompt.focus(); return; }
    if (!(state.settings.apiKeys.venice || '').trim()) { toast('Venice API 키를 설정에 넣어 주세요'); return; }
    var blocked = mediaLimitBlocked();
    if (blocked) { el.imgGenStatus.textContent = blocked; return; }
    md.imgBusy = true; renderMedia(); el.imgGenStatus.textContent = '생성 중…'; el.imgResult.innerHTML = '';
    try {
      var res = await CS.veniceMedia.generateImage(mediaCfg(), args);
      var ts = Date.now().toString(36);
      var ext = (res.images[0].indexOf('image/png') > 0) ? 'png' : (res.images[0].indexOf('image/jpeg') > 0 ? 'jpg' : 'webp');
      var html = res.images.map(function (u, i) {
        return '<div class="media-item"><img src="' + esc(u) + '" alt="생성 이미지 ' + (i + 1) + '"><div class="media-actions">' +
          '<a class="btn-ghost sm" href="' + esc(u) + '" download="venice-' + esc(res.model.id) + '-' + ts + '-' + i + '.' + ext + '">⬇ 저장</a>' +
          '<button class="btn-ghost sm" type="button" data-action="img-to-edit" data-idx="' + i + '">편집으로 보내기</button></div></div>';
      }).join('');
      md.imgResults = res.images;
      el.imgResult.innerHTML = html;
      var ms = res.timing && res.timing.total ? ' · ' + (res.timing.total / 1000).toFixed(1) + 's' : '';
      el.imgGenStatus.textContent = '완료 · ' + res.model.name + ' (' + res.model.id + ') · ' + fmtUsd(res.priceUsd) + ms + (res.contentPolicyDropped ? ' · 정책 거부로 ' + res.contentPolicyDropped + '장 생략' : '');
      recordMediaCost(res.priceUsd, '이미지 생성');
    } catch (e) {
      el.imgGenStatus.textContent = '실패: ' + (e.message || e);
    }
    md.imgBusy = false; renderMedia();
  }

  async function doImageEdit() {
    var md = state.media;
    if (md.editBusy) return;
    if (!md.editImage) { toast('편집할 사진 1장을 골라 주세요'); return; }
    if (!String(md.editPrompt || '').trim()) { toast('수정 지시문을 입력해 주세요'); el.imgEditPrompt.focus(); return; }
    if (!(state.settings.apiKeys.venice || '').trim()) { toast('Venice API 키를 설정에 넣어 주세요'); return; }
    var blockedE = mediaLimitBlocked();
    if (blockedE) { el.imgEditStatus.textContent = blockedE; return; }
    md.editBusy = true; renderMedia(); el.imgEditStatus.textContent = '편집 중…'; el.imgEditResult.innerHTML = '';
    try {
      var res = await CS.veniceMedia.editImage(mediaCfg(), { model: md.editModel, prompt: md.editPrompt, imageDataUrl: md.editImage, safeModeOff: md.imgEditSafeOff !== false });
      var ts = Date.now().toString(36);
      var ext = (res.mime || '').indexOf('jpeg') !== -1 ? 'jpg' : ((res.mime || '').indexOf('webp') !== -1 ? 'webp' : 'png');
      el.imgEditResult.innerHTML = res.images.map(function (u, i) {
        return '<div class="media-item"><img src="' + esc(u) + '" alt="편집 결과 ' + (i + 1) + '"><div class="media-actions">' +
          '<a class="btn-ghost sm" href="' + esc(u) + '" download="venice-edit-' + esc(res.model.id) + '-' + ts + '-' + i + '.' + ext + '">⬇ 저장</a></div></div>';
      }).join('');
      el.imgEditStatus.textContent = '완료 · ' + res.model.name + ' (' + res.model.id + ') · ' + fmtUsd(res.priceUsd);
      recordMediaCost(res.priceUsd, '이미지 편집');
    } catch (e) {
      el.imgEditStatus.textContent = '실패: ' + (e.message || e);
    }
    md.editBusy = false; renderMedia();
  }

  function vidArgs() {
    var md = state.media;
    var m = CS.veniceMedia.findVideoModel(md.vidModel);
    return { model: md.vidModel, prompt: md.vidPrompt, duration: md.vidDuration, resolution: md.vidRes || undefined, aspect: md.vidAspect || undefined, audio: md.vidAudio !== false, imageDataUrl: md.vidImage || undefined, kind: m.kind };
  }

  async function doVideoQuote() {
    var md = state.media;
    if (md.vidBusy || md.polling) return;
    var args = vidArgs();
    var m = CS.veniceMedia.findVideoModel(args.model);
    if (!String(args.prompt || '').trim()) { toast('프롬프트를 입력해 주세요'); el.vidPrompt.focus(); return; }
    if (m.kind === 'image-to-video' && !args.imageDataUrl) { toast('이미지→영상 모델은 시작 이미지 1장이 필요해요'); return; }
    el.btnVidQuote.disabled = true; el.vidStatus.textContent = '견적 받는 중…';
    try {
      var q = await CS.veniceMedia.quoteVideo(mediaCfg(), args);
      md.quote = q;
      el.vidStatus.textContent = '견적 완료 · 아직 차감되지 않았어요';
    } catch (e) {
      md.quote = null; el.vidStatus.textContent = '견적 실패: ' + (e.message || e);
    }
    renderMedia();
  }

  async function doVideoQueue() {
    var md = state.media;
    if (!md.quote || md.vidBusy || md.polling) return;
    if (!(state.settings.apiKeys.venice || '').trim()) { toast('Venice API 키를 설정에 넣어 주세요'); return; }
    var blockedV = mediaLimitBlocked();
    if (blockedV) { el.vidStatus.textContent = blockedV; return; }
    var args = vidArgs();
    var quote = md.quote.quote;
    md.vidBusy = true; md.abortPoll = false; renderMedia();
    el.vidStatus.textContent = '큐에 넣는 중…';
    try {
      var job = await CS.veniceMedia.queueVideo(mediaCfg(), args);
      md.queued = job;
      md.polling = true; md.vidBusy = false; renderMedia();
      el.btnVidStop.hidden = false;
      el.vidStatus.textContent = '생성 중… (' + job.model.name + ' · ' + fmtUsd(quote) + ' 차감)';
      el.vidResult.innerHTML = '';
      recordMediaCost(quote, '영상 생성');
      pollVideoJob(job, quote);
    } catch (e) {
      md.vidBusy = false; renderMedia();
      el.vidStatus.textContent = '큐 실패: ' + (e.message || e);
    }
  }

  async function pollVideoJob(job, quote) {
    var md = state.media;
    var started = Date.now();
    try {
      while (true) {
        if (md.abortPoll) { el.vidStatus.textContent = '폴링 중단됨 · 결과는 다시 받을 수 없어요 (브라우저를 열어 둔 동안만)'; break; }
        var r = await CS.veniceMedia.retrieveVideo(mediaCfg(), job.queueId);
        if (r.done) {
          if (r.blob) {
            var url = URL.createObjectURL(r.blob);
            var ext = (r.mime || '').indexOf('webm') !== -1 ? 'webm' : ((r.mime || '').indexOf('quicktime') !== -1 ? 'mov' : 'mp4');
            md.videoResult = { url: url, filename: 'venice-' + job.model.id + '-' + Date.now().toString(36) + '.' + ext, mime: r.mime };
            el.vidResult.innerHTML = '<div class="media-item video-item"><video controls playsinline src="' + esc(url) + '"></video><div class="media-actions"><button class="btn-primary sm" type="button" data-action="save-video">⬇ ' + ext.toUpperCase() + ' 저장</button></div></div>';
            el.vidStatus.textContent = '완료 · ' + job.model.name + ' · ' + fmtUsd(quote) + ' · ' + Math.round((Date.now() - started) / 1000) + 's';
          } else if (r.url) {
            md.videoResult = { url: r.url, filename: 'venice-' + job.model.id + '.mp4', mime: r.mime };
            el.vidResult.innerHTML = '<div class="media-item video-item"><video controls playsinline src="' + esc(r.url) + '"></video><div class="media-actions"><button class="btn-primary sm" type="button" data-action="save-video">⬇ MP4 저장</button></div></div>';
            el.vidStatus.textContent = '완료 · ' + job.model.name + ' · ' + fmtUsd(quote);
          } else {
            el.vidStatus.textContent = '완료됐지만 영상 주소를 받지 못했어요'; 
          }
          break;
        }
        var parts = ['생성 중… (' + (r.status || 'PROCESSING') + ')', Math.round((Date.now() - started) / 1000) + 's'];
        if (r.avgMs) parts.push('평균 ' + Math.round(r.avgMs / 1000) + 's');
        el.vidStatus.textContent = parts.join(' · ');
        await sleep(2000);
      }
    } catch (e) {
      el.vidStatus.textContent = '영상 실패: ' + (e.message || e);
    }
    md.polling = false;
    el.btnVidStop.hidden = true;
    renderMedia();
  }

  function saveVideoResult() {
    var vr = state.media.videoResult;
    if (!vr || !vr.url) { toast('저장할 영상이 없어요'); return; }
    var a = document.createElement('a');
    a.href = vr.url; a.download = vr.filename || 'venice-video.mp4';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }

  /* ────────────────────────────── v1.3.0: 새 앱 만들기 · Pages · 워크플로 · 미리보기 · 백업 · 음성 ────────────────────────────── */
  function newAppWhatText() {
    if (state.newApp.type === 'apk') {
      return '만들어지는 파일: README.md · .gitignore · .github/workflows/build-apk-drive.yml(고정 서명키 + Google Drive 업로드 템플릿) · Android WebView 시작 프로젝트(app/ · settings.gradle.kts · build.gradle.kts · gradle.properties)';
    }
    return '만들어지는 파일: index.html · styles.css · app.js(열면 자동 업데이트 포함) · manifest.webmanifest · sw.js(skipWaiting · clients.claim) · icon.svg · README.md · .gitignore — GitHub Pages 자동 활성화를 시도해요';
  }

  function renderNewAppUi() {
    $$('#newAppTypeChips [data-apptype]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-apptype') === state.newApp.type); });
    $$('#newAppVisChips [data-appvis]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-appvis') === (state.newApp.isPrivate ? 'private' : 'public')); });
    if (el.newAppWhat) el.newAppWhat.textContent = newAppWhatText();
  }

  function renderNewAppSteps() {
    if (!el.newAppSteps) return;
    var steps = state.newApp.steps || [];
    el.newAppSteps.hidden = !steps.length;
    el.newAppSteps.innerHTML = steps.map(function (s) {
      var mark = s.state === 'ok' ? '✓' : (s.state === 'warn' ? '!' : '…');
      return '<div class="newapp-step ' + esc(s.state) + '"><span class="st">' + mark + '</span><span>' + esc(s.text) + '</span></div>';
    }).join('');
  }
  function newAppStep(text, st) {
    if (!state.newApp.steps) state.newApp.steps = [];
    state.newApp.steps.push({ text: text, state: st || 'run' });
    renderNewAppSteps();
    return state.newApp.steps.length - 1;
  }
  function setNewAppStep(idx, st) {
    if (state.newApp.steps && state.newApp.steps[idx]) { state.newApp.steps[idx].state = st; renderNewAppSteps(); }
  }

  function openNewApp() {
    state.newApp = { type: 'pwa', isPrivate: false, busy: false, result: null, steps: [] };
    el.newAppName.value = '';
    el.newAppDesc.value = '';
    el.newAppStatus.textContent = '';
    el.newAppResult.hidden = true;
    el.newAppLiveLink.hidden = true;
    el.newAppRepoLink.href = '#';
    el.btnCreateApp.disabled = false;
    renderNewAppUi();
    renderNewAppSteps();
    openOverlay('newAppOverlay');
  }

  async function createNewApp() {
    if (state.newApp.busy) return;
    var name = String(el.newAppName.value || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) {
      el.newAppStatus.textContent = '앱 이름은 영문·숫자로 시작하고 영문·숫자·- _ . 만 쓸 수 있어요 (100자 이내).';
      return;
    }
    if (!state.settings.gh.pat) {
      el.newAppStatus.textContent = 'GitHub 토큰이 없어요. 설정에서 Personal Access Token을 먼저 넣어 주세요.';
      return;
    }
    var type = state.newApp.type;
    var isPrivate = !!state.newApp.isPrivate;
    var desc = String(el.newAppDesc.value || '').trim();
    state.newApp.busy = true; state.newApp.steps = []; state.newApp.result = null;
    el.btnCreateApp.disabled = true; el.newAppResult.hidden = true; el.newAppLiveLink.hidden = true;
    el.newAppStatus.textContent = '만드는 중…';
    renderNewAppSteps();
    try {
      var iRepo = newAppStep('저장소 만들기 (POST /user/repos) · ' + name);
      var repo = await CS.github.createRepo(ghCfg(), { name: name, isPrivate: isPrivate, description: desc });
      setNewAppStep(iRepo, 'ok');

      var files = CS.templates.build(type, repo.full_name, desc);
      for (var i = 0; i < files.length; i++) {
        var iFile = newAppStep('파일 커밋 ' + (i + 1) + '/' + files.length + ' · ' + files[i].path);
        await CS.github.writeFile(ghCfg(), {
          repo: repo.full_name, path: files[i].path, content: files[i].content,
          message: 'init: ' + files[i].path + ' (Code Studio v1.3.0 ' + (type === 'apk' ? 'APK' : 'PWA') + ' 템플릿)'
        });
        setNewAppStep(iFile, 'ok');
      }

      // 목록에 추가하고 이 저장소를 선택한다
      var exists = (state.settings.gh.repos || []).some(function (r) { return r.full_name === repo.full_name; });
      if (!exists) (state.settings.gh.repos = state.settings.gh.repos || []).unshift({ full_name: repo.full_name, private: !!repo.private, default_branch: repo.default_branch || 'main' });
      state.settings.gh.repo = repo.full_name;
      saveSettings();
      renderRepoSelects();
      resetPagesUi();
      state.gh.files = null; state.gh.workflows = null; state.gh.runs = null; state.gh.path = '';
      var s0 = currentSession();
      if (s0 && !s0.messages.length) s0.repo = repo.full_name;

      state.newApp.result = { repo: repo.full_name, html_url: repo.html_url || ('https://github.com/' + repo.full_name), type: type, liveUrl: '' };
      el.newAppRepoLink.href = state.newApp.result.html_url;
      el.newAppResult.hidden = false;
      applyRepoProfile(repo.full_name);
      renderPinBar();
      var summary = '저장소 완성 · ' + repo.full_name + ' · 파일 ' + files.length + '개 커밋';

      if (type === 'pwa') {
        var iPages = newAppStep('GitHub Pages 활성화 시도 (POST /repos/' + repo.full_name + '/pages)');
        try {
          var pg = await CS.github.enablePages(ghCfg(), { repo: repo.full_name, branch: repo.default_branch || 'main' });
          setNewAppStep(iPages, 'ok');
          var live = pg.url || ('https://' + repo.full_name.split('/')[0] + '.github.io/' + name + '/');
          state.newApp.result.liveUrl = live;
          el.newAppLiveLink.href = live;
          el.newAppLiveLink.hidden = false;
          el.newAppStatus.textContent = summary + ' · Pages 활성화됨. 첫 배포는 1~2분 걸려요 — GitHub 시트의 “Pages 상태 확인”을 눌러 보세요.';
        } catch (e2) {
          setNewAppStep(iPages, 'warn');
          el.newAppStatus.textContent = summary + ' · Pages 자동 활성화는 실패했어요(' + ((e2 && e2.message) ? e2.message : e2) + '). 저장소 Settings › Pages에서 Branch를 main / (root)로 직접 켜 주세요. 앱은 그대로 만들어졌어요.';
        }
      } else {
        el.newAppStatus.textContent = summary + ' · APK 고정 서명키 + Google Drive 업로드 워크플로(.github/workflows/build-apk-drive.yml)와 Android 시작 프로젝트가 들어 있어요. 저장소 Secrets에 RELEASE_* / GDRIVE_SA_JSON, Variables에 GDRIVE_FOLDER_ID를 넣으면 돼요.';
      }
      renderGithubSheet();
      if (state.gh.tab === 'files') ghLoadFiles('');
    } catch (e) {
      el.newAppStatus.textContent = '실패: ' + ((e && e.message) ? e.message : e);
    }
    state.newApp.busy = false;
    el.btnCreateApp.disabled = false;
  }

  async function checkPagesStatus() {
    var repo = state.settings.gh.repo;
    if (!repo || !state.settings.gh.pat) {
      el.ghPagesStatus.textContent = '저장소와 GitHub 토큰을 먼저 설정해 주세요.';
      return;
    }
    el.ghPagesStatus.textContent = 'Pages 상태 확인 중…';
    el.ghLiveLink.hidden = true;
    try {
      var res = await CS.github.getPages(ghCfg(), { repo: repo });
      if (!res.enabled) {
        el.ghPagesStatus.textContent = 'Pages가 아직 활성화되지 않았어요. 저장소 Settings › Pages에서 Branch를 main / (root)로 켜거나, PWA로 “새 앱 만들기”를 해 보세요.';
        return;
      }
      var url = res.url || '';
      if (url) { el.ghLiveLink.href = url; el.ghLiveLink.hidden = false; }
      var httpInfo = '';
      if (url) {
        try {
          var r = await fetch(url, { method: 'GET', cache: 'no-store' });
          httpInfo = r.ok ? (' · 라이브 응답 HTTP ' + r.status) : (' · 라이브 응답 HTTP ' + r.status + ' (아직 배포 중일 수 있어요)');
        } catch (e) {
          httpInfo = ' · 라이브 URL 응답 확인 실패 (배포 중이거나 네트워크 문제)';
        }
      }
      el.ghPagesStatus.textContent = 'Pages 활성화됨' + (res.status ? ' · 상태 ' + res.status : '') + httpInfo + ' · ' + url;
    } catch (e) {
      el.ghPagesStatus.textContent = 'Pages 상태 확인 실패: ' + ((e && e.message) ? e.message : e);
    }
  }

  async function addWorkflowToRepo() {
    var repo = state.settings.gh.repo;
    if (!repo || !state.settings.gh.pat) {
      el.ghWorkflowStatus.textContent = '저장소와 GitHub 토큰을 먼저 설정해 주세요.';
      return;
    }
    var appName = repo.split('/').pop();
    el.ghWorkflowStatus.textContent = '워크플로 커밋 중… (.github/workflows/build-apk-drive.yml)';
    try {
      var res = await CS.github.writeFile(ghCfg(), {
        repo: repo, path: '.github/workflows/build-apk-drive.yml', content: CS.templates.workflow(appName),
        message: 'ci: add APK build + Drive upload workflow (fixed signing key)', branch: state.settings.gh.branch || undefined
      });
      el.ghWorkflowStatus.textContent = '워크플로 추가 완료 · .github/workflows/build-apk-drive.yml · 커밋 ' + String(res.commit || '').slice(0, 7) + ' · ' + res.branch;
      toast('워크플로 추가 완료 · ' + appName);
      state.gh.files = null;
      if (state.gh.tab === 'files' && !state.gh.filesLoading) ghLoadFiles(state.gh.path);
    } catch (e) {
      el.ghWorkflowStatus.textContent = '워크플로 추가 실패: ' + ((e && e.message) ? e.message : e);
    }
  }

  /* ── 인앱 즉시 미리보기 (iframe 샌드박스) ── */
  var PREVIEW_GUARD = '<script>(function(){try{if(navigator.serviceWorker&&navigator.serviceWorker.register){navigator.serviceWorker.register=function(){return Promise.resolve({update:function(){return Promise.resolve();}});};}}catch(e){}})();<\/script>';

  function previewPathOf(ref) {
    return String(ref || '').split('#')[0].split('?')[0].replace(/^\.\//, '').replace(/^\//, '');
  }

  async function buildPreviewSrcdoc(repo, html) {
    var out = String(html == null ? '' : html);
    var inlined = [];
    // 매니페스트·아이콘 링크는 불투명(opaque) 출처의 srcdoc 안에서 의미가 없고 오류만 내므로 뺀다
    out = out.replace(/<link\b[^>]*\brel=["']?(?:manifest|icon|apple-touch-icon|mask-icon)["']?[^>]*>/gi, '');
    // 상대경로 CSS를 <style>로 합치기
    var linkTags = out.match(/<link\b[^>]*>/gi) || [];
    for (var i = 0; i < linkTags.length; i++) {
      var tag = linkTags[i];
      if (!/\brel=["']?stylesheet/i.test(tag)) continue;
      var hm = /\bhref=["']([^"']+)["']/i.exec(tag);
      if (!hm) continue;
      var href = hm[1];
      if (/^(https?:)?\/\//i.test(href) || /^data:/i.test(href)) continue;
      var cssPath = previewPathOf(href);
      if (!cssPath) continue;
      try {
        var cr = await CS.github.readFile(ghCfg(), { repo: repo, path: cssPath, ref: state.settings.gh.branch || undefined });
        var cssText = String(cr.content || '').replace(/<\/style/gi, '<\\/style');
        var styleTag = '<style data-src="' + esc(cssPath) + '">\n' + cssText + '\n</style>';
        out = out.replace(tag, function () { return styleTag; });
        inlined.push(cssPath);
      } catch (e) {
        var missCss = '<!-- 미리보기: ' + cssPath + ' 불러오기 실패 -->';
        out = out.replace(tag, function () { return missCss; });
      }
    }
    // 상대경로 JS를 인라인 <script>로 합치기
    var scriptRe = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi;
    var scriptTags = [];
    var sm;
    while ((sm = scriptRe.exec(out)) !== null) scriptTags.push({ tag: sm[0], src: sm[1] });
    for (var j = 0; j < scriptTags.length; j++) {
      var src = scriptTags[j].src;
      if (/^(https?:)?\/\//i.test(src) || /^data:/i.test(src)) continue;
      var jsPath = previewPathOf(src);
      if (!jsPath) continue;
      try {
        var jr = await CS.github.readFile(ghCfg(), { repo: repo, path: jsPath, ref: state.settings.gh.branch || undefined });
        var jsText = String(jr.content || '').replace(/<\/script/gi, '<\\/script');
        var scriptTag = '<script data-src="' + esc(jsPath) + '">\n' + jsText + '\n<' + '/script>';
        out = out.replace(scriptTags[j].tag, function () { return scriptTag; });
        inlined.push(jsPath);
      } catch (e2) {
        var missJs = '<!-- 미리보기: ' + jsPath + ' 불러오기 실패 -->';
        out = out.replace(scriptTags[j].tag, function () { return missJs; });
      }
    }
    // 서비스 워커 등록은 불투명 출처에서 실패하므로 미리보기에서는 조용한 스텁으로 막는다
    if (/<head[^>]*>/i.test(out)) out = out.replace(/<head([^>]*)>/i, function (m, a) { return '<head' + a + '>' + PREVIEW_GUARD; });
    else out = PREVIEW_GUARD + out;
    return { srcdoc: out, inlined: inlined };
  }

  async function openPreview() {
    var repo = state.settings.gh.repo || '';
    el.previewTitle.textContent = '미리보기' + (repo ? ' · ' + repo.split('/').pop() : '');
    el.previewStatus.textContent = '불러오는 중…';
    el.previewFrame.removeAttribute('srcdoc');
    state.preview.inlined = [];
    openOverlay('previewOverlay');
    if (!repo || !state.settings.gh.pat) {
      el.previewStatus.textContent = '저장소와 GitHub 토큰을 먼저 설정해 주세요.';
      return;
    }
    try {
      var idx = null;
      try {
        idx = await CS.github.readFile(ghCfg(), { repo: repo, path: 'index.html', ref: state.settings.gh.branch || undefined });
      } catch (e) { idx = null; }
      if (!idx) {
        el.previewStatus.textContent = '이 저장소 루트에 index.html이 없어요. 미리볼 페이지가 없습니다.';
        return;
      }
      var built = await buildPreviewSrcdoc(repo, idx.content);
      state.preview.inlined = built.inlined;
      el.previewFrame.setAttribute('sandbox', 'allow-scripts');
      el.previewFrame.srcdoc = built.srcdoc;
      el.previewStatus.textContent = 'index.html 즉시 미리보기 (sandbox=allow-scripts · 배포 불필요)' + (built.inlined.length ? ' · 합친 파일: ' + built.inlined.join(', ') : ' · 인라인 CSS/JS만 사용');
    } catch (e) {
      el.previewStatus.textContent = '미리보기 실패: ' + ((e && e.message) ? e.message : e);
    }
  }

  /* ── 백업 / 복원 (JSON · 키·토큰 제외) ── */
  var BACKUP_KIND = 'code-studio-backup';
  var TOKEN_PATTERNS = [/gh[pousr]_[A-Za-z0-9]{20,}/g, /github_pat_[A-Za-z0-9_]{20,}/g, /sk-[A-Za-z0-9_-]{24,}/g, /vapi-[A-Za-z0-9_-]{12,}/g];

  function redactString(s) {
    var out = String(s == null ? '' : s);
    var secrets = [];
    CS.PRESET_ORDER.forEach(function (k) { var v = String(state.settings.apiKeys[k] || '').trim(); if (v.length >= 8) secrets.push(v); });
    var pat = String(state.settings.gh.pat || '').trim();
    if (pat.length >= 8) secrets.push(pat);
    secrets.forEach(function (sec) { if (out.indexOf(sec) !== -1) out = out.split(sec).join('[REDACTED]'); });
    TOKEN_PATTERNS.forEach(function (re) { out = out.replace(re, '[REDACTED]'); });
    return out;
  }
  function redactDeep(v) {
    if (typeof v === 'string') return redactString(v);
    if (Array.isArray(v)) return v.map(redactDeep);
    if (v && typeof v === 'object') {
      var o = {};
      Object.keys(v).forEach(function (k) { o[k] = redactDeep(v[k]); });
      return o;
    }
    return v;
  }

  function buildBackup() {
    var s = state.settings;
    var backup = {
      app: 'Code Studio',
      kind: BACKUP_KIND,
      version: CS.APP_VERSION,
      exportedAt: new Date().toISOString(),
      settings: {
        preset: s.preset,
        models: JSON.parse(JSON.stringify(s.models || {})),
        baseUrlOverrides: JSON.parse(JSON.stringify(s.baseUrlOverrides || {})),
        customBaseUrl: s.customBaseUrl || '',
        systemPrompt: s.systemPrompt,
        veniceNoSystemPrompt: s.veniceNoSystemPrompt !== false,
        veniceMaxTokens: s.veniceMaxTokens,
        dailyLimitUsd: s.dailyLimitUsd,
        maxRounds: (typeof s.maxRounds === 'number' && isFinite(s.maxRounds) && s.maxRounds >= 0) ? Math.floor(s.maxRounds) : 0,
        reasoningEffort: s.reasoningEffort || 'default',
        temperature: CS.isTempSet(s.temperature) ? s.temperature : 'default',
        // v1.3.4: 테마 · 고급 샘플링 · 전역 메모리 · 스니펫 · 음성 자동 전송
        theme: s.theme === 'light' ? 'light' : 'dark',
        sampling: normalizeSampling(s.sampling),
        memories: JSON.parse(JSON.stringify(s.memories || [])),
        memoriesOn: s.memoriesOn !== false,
        snippets: JSON.parse(JSON.stringify(s.snippets || [])),
        voiceAutoSend: s.voiceAutoSend === true,
        autoFix: s.autoFix !== false,
        repoProfiles: JSON.parse(JSON.stringify(s.repoProfiles || {})),
        gh: { repo: s.gh.repo || '', branch: s.gh.branch || '', confirmWrite: !!s.gh.confirmWrite, apiBase: s.gh.apiBase || 'https://api.github.com' }
      },
      projects: JSON.parse(JSON.stringify(state.projects || {})),
      sessions: JSON.parse(JSON.stringify(state.sessions || []))
    };
    if (state.backupUsage !== false) backup.usage = JSON.parse(JSON.stringify(state.usage || {}));
    return redactDeep(backup);
  }

  function exportBackup() {
    var backup = buildBackup();
    var json = JSON.stringify(backup, null, 2);
    var blob = new Blob([json], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var d = new Date();
    var stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '-' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
    a.href = url;
    a.download = 'code-studio-backup-' + stamp + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 2000);
    el.backupHint.textContent = '백업 파일 저장 완료 · 대화 ' + backup.sessions.length + '개 · 프로젝트 메모 ' + Object.keys(backup.projects || {}).length + '개 · API 키/PAT는 포함되지 않았어요';
    toast('백업 내보내기 완료');
    return backup;
  }

    var IMPORT_MSG_KEYS = ['role', 'content', 'mid', 'ts', 'tool_calls', 'tool_call_id', 'name', 'meta', 'model', 'usage', 'images', 'imagesCount', 'imagesDropped', 'videoNote', 'aborted', 'error', 'steer', 'internal', 'reasoning', 'finish_reason', 'continued'];
  function normalizeImportedSessions(list) {
    var out = [];
    var now = Date.now();
    (list || []).forEach(function (s, si) {
      if (!s || typeof s !== 'object' || Array.isArray(s) || !Array.isArray(s.messages)) return;
      var msgs = [];
      s.messages.forEach(function (m) {
        if (!m || typeof m !== 'object' || typeof m.role !== 'string') return;
        if (['user', 'assistant', 'tool', 'note'].indexOf(m.role) === -1) return;
        var n = {};
        IMPORT_MSG_KEYS.forEach(function (k) { if (m[k] !== undefined) n[k] = JSON.parse(JSON.stringify(m[k])); });
        if (typeof n.content !== 'string' && n.content != null) n.content = String(n.content);
        if (n.role === 'user' || n.role === 'assistant' || n.role === 'note') n.content = n.content || '';
        msgs.push(n);
      });
      out.push({
        id: (typeof s.id === 'string' && s.id) ? s.id : ('imp_' + now.toString(36) + '_' + si),
        title: String(s.title || '가져온 대화').replace(/\s+/g, ' ').slice(0, 60),
        createdAt: Number(s.createdAt) || now,
        updatedAt: Number(s.updatedAt) || now,
        repo: typeof s.repo === 'string' ? s.repo : '',
        messages: msgs,
        checkpoints: Array.isArray(s.checkpoints) ? JSON.parse(JSON.stringify(s.checkpoints)) : [],
        pending: null
      });
    });
    return out;
  }

  function importBackupObject(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || (obj.kind !== BACKUP_KIND && !obj.settings && !obj.sessions)) {
      throw new Error('Code Studio 백업 파일이 아니에요 (kind: ' + BACKUP_KIND + ')');
    }
    var s = (obj.settings && typeof obj.settings === 'object') ? obj.settings : {};
    var cur = state.settings;
    // 키·PAT는 절대 읽지도 쓰지도 않는다 — 기존 값 보존
    if (s.preset && CS.PRESETS[s.preset]) cur.preset = s.preset;
    if (s.models && typeof s.models === 'object') {
      CS.PRESET_ORDER.forEach(function (k) { if (typeof s.models[k] === 'string') cur.models[k] = s.models[k]; });
    }
    if (s.baseUrlOverrides && typeof s.baseUrlOverrides === 'object') {
      cur.baseUrlOverrides = {};
      CS.PRESET_ORDER.forEach(function (k) { if (typeof s.baseUrlOverrides[k] === 'string' && s.baseUrlOverrides[k].trim()) cur.baseUrlOverrides[k] = s.baseUrlOverrides[k]; });
    }
    if (typeof s.customBaseUrl === 'string') cur.customBaseUrl = s.customBaseUrl;
    if (typeof s.systemPrompt === 'string' && s.systemPrompt.trim()) cur.systemPrompt = s.systemPrompt;
    if (typeof s.veniceNoSystemPrompt === 'boolean') cur.veniceNoSystemPrompt = s.veniceNoSystemPrompt;
    if (typeof s.veniceMaxTokens === 'number' && isFinite(s.veniceMaxTokens) && s.veniceMaxTokens > 0) cur.veniceMaxTokens = s.veniceMaxTokens;
    if (typeof s.dailyLimitUsd === 'number' && isFinite(s.dailyLimitUsd) && s.dailyLimitUsd >= 0) cur.dailyLimitUsd = s.dailyLimitUsd;
    if (typeof s.maxRounds === 'number' && isFinite(s.maxRounds) && s.maxRounds >= 0) cur.maxRounds = Math.floor(s.maxRounds);
    // v1.3.2: 추론 강도 · temperature 백업 복원
    if (typeof s.reasoningEffort === 'string' && s.reasoningEffort.trim()) cur.reasoningEffort = s.reasoningEffort.trim();
    if (typeof s.temperature === 'number' && isFinite(s.temperature)) cur.temperature = CS.clampTemperature(s.temperature);
    else if ('temperature' in s) cur.temperature = 'default';
    if (typeof s.autoFix === 'boolean') cur.autoFix = s.autoFix;
    // v1.3.4: 테마 · 고급 샘플링 · 전역 메모리 · 스니펫 · 음성 자동 전송 복원
    if (s.theme === 'light' || s.theme === 'dark') cur.theme = s.theme;
    if (s.sampling && typeof s.sampling === 'object') cur.sampling = normalizeSampling(s.sampling);
    if (Array.isArray(s.memories)) cur.memories = normalizeMemories(s.memories);
    if (typeof s.memoriesOn === 'boolean') cur.memoriesOn = s.memoriesOn;
    if (Array.isArray(s.snippets)) cur.snippets = normalizeSnippets(s.snippets);
    if (typeof s.voiceAutoSend === 'boolean') cur.voiceAutoSend = s.voiceAutoSend;
    // v1.3.4: 1회 마이그레이션 플래그는 복원 뒤에도 유지 (다시 자동으로 덮어쓰지 않음)
    cur.confirmWriteAutoOffV134 = true;
    cur.dailyLimitRaisedV134 = true;
    if (s.repoProfiles && typeof s.repoProfiles === 'object' && !Array.isArray(s.repoProfiles)) {
      var rps = {};
      Object.keys(s.repoProfiles).forEach(function (rk) {
        var rp = s.repoProfiles[rk];
        if (!rp || typeof rp !== 'object') return;
        var one = {};
        if (typeof rp.preset === 'string' && CS.PRESETS[rp.preset]) one.preset = rp.preset;
        if (typeof rp.model === 'string' && rp.model.trim()) one.model = rp.model.trim();
        if (typeof rp.reasoningEffort === 'string' && rp.reasoningEffort.trim()) one.reasoningEffort = rp.reasoningEffort.trim();
        if (one.preset || one.model || one.reasoningEffort) rps[rk] = one;
      });
      cur.repoProfiles = rps;
    }
    if (s.gh && typeof s.gh === 'object') {
      if (typeof s.gh.repo === 'string') cur.gh.repo = s.gh.repo;
      if (typeof s.gh.branch === 'string') cur.gh.branch = s.gh.branch;
      if (typeof s.gh.confirmWrite === 'boolean') cur.gh.confirmWrite = s.gh.confirmWrite;
      if (typeof s.gh.apiBase === 'string' && s.gh.apiBase.trim()) cur.gh.apiBase = s.gh.apiBase.trim();
    }
    if (obj.projects && typeof obj.projects === 'object' && !Array.isArray(obj.projects)) {
      var projs = {};
      Object.keys(obj.projects).forEach(function (k) {
        var p = obj.projects[k];
        if (p && typeof p === 'object' && typeof p.notes === 'string') {
          var one = { notes: p.notes, updatedAt: Number(p.updatedAt) || Date.now() };
          if (Array.isArray(p.pins)) one.pins = p.pins.filter(function (x) { return typeof x === 'string' && x; }).slice(0, CS.MAX_PINS);
          projs[k] = one;
        }
      });
      state.projects = projs;
    }
    var imported = null;
    if (Array.isArray(obj.sessions)) {
      imported = normalizeImportedSessions(obj.sessions);
      if (imported.length) {
        state.sessions = imported.slice(0, 30);
        state.activeId = state.sessions[0].id;
        state.turnRound = 0;
      }
    }
    if (obj.usage && typeof obj.usage === 'object' && !Array.isArray(obj.usage)) {
      var u = obj.usage;
      state.usage = {
        day: typeof u.day === 'string' ? u.day : todayKey(),
        todayUsd: Number(u.todayUsd) || 0,
        totalUsd: Number(u.totalUsd) || 0,
        calls: Number(u.calls) || 0,
        warnedDay: typeof u.warnedDay === 'string' ? u.warnedDay : ''
      };
    }
    // 복원한 추론 강도가 현재 프리셋·모델에 맞지 않으면 가장 가까운 허용값으로 조정
    var impModel = String((cur.models && cur.models[cur.preset]) || '').trim() || ((CS.PRESETS[cur.preset] && CS.PRESETS[cur.preset].models[0]) || '');
    cur.reasoningEffort = CS.resolveEffort(cur.preset, impModel, cur.reasoningEffort || CS.defaultEffortFor(cur.preset)).setting;
    saveSettings(); saveSessions(); saveProjects(); saveUsage();
    applyTheme();
    renderSettings(); renderAll();
    return { sessions: state.sessions.length, projects: Object.keys(state.projects).length };
  }

  function handleBackupFile(file) {
    if (!file) return;
    el.backupHint.textContent = '백업 파일 읽는 중…';
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var obj = JSON.parse(String(reader.result || ''));
        var info = importBackupObject(obj);
        el.backupHint.textContent = '백업 복원 완료 · 대화 ' + info.sessions + '개 · 프로젝트 메모 ' + info.projects + '개 · API 키/PAT는 기존 값 그대로예요';
        toast('백업 복원 완료');
      } catch (e) {
        el.backupHint.textContent = '백업 불러오기 실패: ' + ((e && e.message) ? e.message : e);
        toast('백업 파일을 읽지 못했어요');
      }
      el.backupInput.value = '';
    };
    reader.onerror = function () { el.backupHint.textContent = '백업 파일을 읽지 못했어요'; };
    reader.readAsText(file);
  }

  /* ── 음성 받아쓰기 (ko-KR) ── */
  function srCtor() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }
  function setVoiceUi() {
    if (!el.btnMic) return;
    el.btnMic.classList.toggle('listening', !!state.voice.active);
    el.btnMic.setAttribute('aria-pressed', state.voice.active ? 'true' : 'false');
    el.btnMic.title = state.voice.active ? '음성 받아쓰기 중지' : '음성 받아쓰기 (ko-KR)';
  }
  function toggleVoice() {
    var SR = srCtor();
    if (!SR) {
      toast('이 브라우저는 음성 받아쓰기를 지원하지 않아요. Chrome이나 Edge에서 써 보세요.');
      return;
    }
    if (state.voice.active && state.voice.rec) {
      var curRec = state.voice.rec;
      state.voice.active = false;
      state.voice.autoSentNow = false;
      try { curRec.stop(); } catch (e) {}
      setVoiceUi();
      if (state.voice.autoSentNow) { state.voice.autoSentNow = false; }
      else toast('음성 받아쓰기를 멈췄어요');
      return;
    }
    var rec;
    try { rec = new SR(); } catch (e) { toast('음성 받아쓰기를 시작하지 못했어요'); return; }
    rec.lang = 'ko-KR';
    rec.interimResults = true;
    rec.continuous = true;
    var recErrored = false;
    var base = el.input.value;
    var prefix = base && !/\s$/.test(base) ? base + ' ' : base;
    state.voice.rec = rec;
    state.voice.active = true;
    state.voice.base = base;
    setVoiceUi();
    rec.onresult = function (ev) {
      var finalText = '', interim = '';
      var res = (ev && ev.results) || [];
      for (var i = 0; i < res.length; i++) {
        var r = res[i];
        if (!r) continue;
        var t = (r[0] && r[0].transcript) || '';
        if (r.isFinal) finalText += t; else interim += t;
      }
      var sep = (finalText && interim && !/\s$/.test(finalText)) ? ' ' : '';
      el.input.value = prefix + finalText + sep + interim;
      autoGrow();
    };
    rec.onerror = function (ev) {
      recErrored = true;
      var code = ev && ev.error ? ev.error : 'unknown';
      var msg = (code === 'not-allowed' || code === 'service-not-allowed') ? '마이크 권한이 필요해요' : (code === 'no-speech' ? '말소리가 들리지 않았어요' : '음성 인식 오류: ' + code);
      toast(msg);
      state.voice.active = false;
      state.voice.rec = null;
      setVoiceUi();
    };
    rec.onend = function () {
      if (state.voice.rec === rec) { state.voice.rec = null; state.voice.active = false; setVoiceUi(); }
      // v1.3.4: “음성 받아쓰기 후 자동 전송” 토글이 ON이면 인식이 끝났을 때 바로 전송한다 (빈 값·오류 종료는 제외)
      if (state.settings.voiceAutoSend === true && !recErrored) {
        var sayText = String(el.input.value || '').trim();
        if (sayText) {
          state.voice.autoSentNow = true;
          sendMessage(el.input.value);
          toast('음성 받아쓰기를 마치고 자동 전송했어요');
        }
      }
    };
    try {
      rec.start();
      toast('음성 받아쓰기 시작 (ko-KR) — 다시 누르면 멈춰요');
    } catch (e) {
      state.voice.active = false;
      state.voice.rec = null;
      setVoiceUi();
      toast('음성 받아쓰기를 시작하지 못했어요');
    }
  }

  /* v1.3.2: 오프라인 상태 배너 (navigator.onLine + online/offline 이벤트) */
  function updateOnlineUi() {
    if (!el.offlineBanner) return;
    var off = (typeof navigator !== 'undefined' && navigator.onLine === false);
    el.offlineBanner.hidden = !off;
  }

  function bindEvents() {
    // 상단바
    el.btnHistory.addEventListener('click', openHistory);
    el.btnModel.addEventListener('click', openSettings);
    el.btnSettings.addEventListener('click', openSettings);
    el.btnGithub.addEventListener('click', openGithub);
    el.btnNew.addEventListener('click', function () {
      if (state.busy) stopGeneration();
      closeOverlay('historyOverlay');
      newSession(true);
      state.gh.files = null; state.gh.workflows = null; state.gh.runs = null; state.gh.path = '';
      renderAll();
      el.input.focus();
    });

    // 오버레이 닫기 (백드롭 · [data-close] · ✕) + 아티팩트 다운로드 + 커밋 복원 + 자동 오류 수정
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      var rmAtt = t.closest && t.closest('[data-action="remove-attach"]');
      if (rmAtt) {
        var rid = rmAtt.getAttribute('data-id');
        state.attachments = state.attachments.filter(function (a) { return a.id !== rid; });
        renderAttachRow();
        return;
      }
      var dl = t.closest && t.closest('[data-action="download-artifact"]');
      if (dl) { downloadArtifactFromButton(dl); return; }
      var af = t.closest && t.closest('[data-autofix-run]');
      if (af) {
        if (el.logOverlay && !el.logOverlay.hidden) closeOverlay('logOverlay');
        startAutoFix(af.getAttribute('data-autofix-run'), af.getAttribute('data-autofix-label') || '');
        return;
      }
      var rc = t.closest && t.closest('[data-action="restore-commit"]');
      if (rc) {
        var sha = rc.getAttribute('data-sha');
        $$('.restore-confirm', el.commitList).forEach(function (x) { x.hidden = (x.getAttribute('data-confirm-for') !== sha); });
        return;
      }
      var cr = t.closest && t.closest('[data-action="cancel-restore"]');
      if (cr) {
        $$('.restore-confirm', el.commitList).forEach(function (x) { x.hidden = true; });
        return;
      }
      var cf = t.closest && t.closest('[data-action="confirm-restore"]');
      if (cf) { runRestoreCommit(cf.getAttribute('data-sha'), cf.getAttribute('data-msg') || ''); return; }
      var sv = t.closest && t.closest('[data-action="save-video"]');
      if (sv) { saveVideoResult(); return; }
      var ie = t.closest && t.closest('[data-action="img-to-edit"]');
      if (ie) {
        var idx = parseInt(ie.getAttribute('data-idx'), 10) || 0;
        if (state.media.imgResults && state.media.imgResults[idx]) {
          state.media.editImage = state.media.imgResults[idx];
          state.media.editImageName = '방금 생성한 이미지';
          state.media.imgMode = 'edit';
          renderMedia();
        }
        return;
      }
      var closer = t.closest && t.closest('[data-close]');
      if (closer) {
        var key = closer.getAttribute('data-close');
        var map = { settings: 'settingsOverlay', github: 'githubOverlay', history: 'historyOverlay', file: 'fileOverlay', log: 'logOverlay', commits: 'commitsOverlay', media: 'mediaOverlay', update: 'updateOverlay', newapp: 'newAppOverlay', preview: 'previewOverlay', sandbox: 'sandboxOverlay' };
        if (map[key]) closeOverlay(map[key]);
      }
    });

    // 메시지 영역 이벤트 위임
    el.messages.addEventListener('click', function (ev) {
      var t = ev.target;
      // v1.3.4: 코드 블록 ▶ 실행 샌드박스 · 답변 🔊 듣기
      var runBtn = t.closest && t.closest('[data-action="run-code"]');
      if (runBtn) { runCodeBlock(runBtn); return; }
      var ttsBtn = t.closest && t.closest('[data-action="speak-answer"]');
      if (ttsBtn) { toggleTts(ttsBtn.getAttribute('data-mid')); return; }
      var copyBtn = t.closest && t.closest('[data-action="copy-code"]');
      if (copyBtn) {
        var block = copyBtn.closest('.codeblock');
        var code = block ? block.querySelector('pre code') : null;
        if (code) {
          copyText(code.textContent || '').then(function (ok) {
            copyBtn.textContent = ok ? '복사됨' : '복사 실패';
            setTimeout(function () { copyBtn.textContent = '복사'; }, 1200);
          });
        }
        return;
      }
      if (t.closest && t.closest('[data-action="confirm-write"]')) { confirmWrite(); return; }
      if (t.closest && t.closest('[data-action="cancel-write"]')) { cancelWrite(); return; }
      if (t.closest && t.closest('[data-action="continue-rounds"]')) { continueRounds(); return; }
      // v1.3.3: 체크포인트 1탭 복원
      var cpTog = t.closest && t.closest('[data-action="checkpoint-toggle"]');
      if (cpTog) {
        var cpIdT = cpTog.getAttribute('data-cp-id');
        state.cpConfirm = (state.cpConfirm && state.cpConfirm.id === cpIdT) ? null : { id: cpIdT };
        renderMessages();
        return;
      }
      var cpCan = t.closest && t.closest('[data-action="checkpoint-cancel"]');
      if (cpCan) { state.cpConfirm = null; renderMessages(); return; }
      var cpOk = t.closest && t.closest('[data-action="checkpoint-confirm"]');
      if (cpOk) { doCheckpointRestore(cpOk.getAttribute('data-cp-id')); return; }
      // v1.3.2: 다시 생성 · 이어서 쓰기 · 내 질문 수정
      if (t.closest && t.closest('[data-action="regenerate"]')) { regenerateLast(); return; }
      var cwBtn = t.closest && t.closest('[data-action="continue-writing"]');
      if (cwBtn) { continueWriting(cwBtn.getAttribute('data-mid')); return; }
      var euBtn = t.closest && t.closest('[data-action="edit-user"]');
      if (euBtn) { startEditUser(euBtn.getAttribute('data-mid')); return; }
      if (t.closest && t.closest('[data-action="edit-cancel"]')) { state.editingUserMid = ''; renderMessages(); return; }
      var esBtn = t.closest && t.closest('[data-action="edit-send"]');
      if (esBtn) { editUserAndResend(esBtn.getAttribute('data-mid')); return; }
      var tog = t.closest && t.closest('[data-action="toggle-details"]');
      if (tog) {
        var card = tog.closest('.toolcard');
        var det = card ? card.querySelector('.tool-details') : null;
        if (det) {
          det.hidden = !det.hidden;
          var label = tog.getAttribute('data-label') || '자세히';
          tog.textContent = det.hidden ? label : (label + ' · 접기');
        }
      }
    });

    // 제안 칩
    $('#suggestChips').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-suggest]');
      if (b) sendMessage(b.getAttribute('data-suggest'));
    });

    // 입력창 (v1.3.2: 입력 시 임시저장 디바운스 · v1.3.3: / 로 시작하면 슬래시 팔레트)
    el.input.addEventListener('input', function () { autoGrow(); scheduleDraftSave(); updateSlashFromInput(); });
    el.input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        sendMessage(el.input.value);
      }
    });
    el.btnSend.addEventListener('click', function () {
      if (state.busy || (state.autofix && state.autofix.active)) stopGeneration();
      else sendMessage(el.input.value);
    });
    if (el.btnSteer) el.btnSteer.addEventListener('click', function () { sendMessage(el.input.value); });
    el.btnAttach.addEventListener('click', function () {
      if (state.attachments.length >= CS.MAX_TOTAL_IMAGES) { toast('이미지는 최대 ' + CS.MAX_TOTAL_IMAGES + '장까지 붙일 수 있어요'); return; }
      el.imageInput.value = '';
      el.imageInput.click();
    });
    el.btnMedia.addEventListener('click', openMedia);
    el.btnMic.addEventListener('click', toggleVoice);
    // ── v1.3.3: 슬래시 퀵 명령 · 실패 배너 · 핀 파일 · 저장소 기본 · 알림 권한
    if (el.btnSlash) el.btnSlash.addEventListener('click', function () {
      if (el.slashPalette && !el.slashPalette.hidden) { closeSlashPalette(); return; }
      openSlashPalette('');
    });
    if (el.slashClose) el.slashClose.addEventListener('click', closeSlashPalette);
    if (el.slashList) el.slashList.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-slash]');
      if (b) pickSlashCommand(b.getAttribute('data-slash'));
    });
    // v1.3.4: 슬래시 팔레트 하단 스니펫 탭 → 입력창에 삽입
    if (el.slashSnipList) el.slashSnipList.addEventListener('click', function (ev) {
      var sb = ev.target.closest('[data-snippet-insert]');
      if (sb) insertSnippet(sb.getAttribute('data-snippet-insert'));
    });
    if (el.btnQuickFix) el.btnQuickFix.addEventListener('click', quickFixFromBanner);
    if (el.btnActionsBannerClose) el.btnActionsBannerClose.addEventListener('click', clearActionsFailure);
    if (el.pinBarToggle) el.pinBarToggle.addEventListener('click', function () { state.pinOpen = !state.pinOpen; renderPinBar(); });
    if (el.pinList) el.pinList.addEventListener('click', function (ev) {
      var rm = ev.target.closest('[data-action="pin-remove"]');
      if (rm) { togglePin(rm.getAttribute('data-path')); return; }
      var op = ev.target.closest('[data-action="pin-open"]');
      if (op) { openFileModal(op.getAttribute('data-path')); return; }
    });
    if (el.btnFilePin) el.btnFilePin.addEventListener('click', function () {
      var f = state.gh.currentFile;
      if (f && f.path) togglePin(f.path);
    });
    if (el.btnRepoProfileSave) el.btnRepoProfileSave.addEventListener('click', function () { saveRepoProfileFor(state.settings.gh.repo); });
    if (el.btnRepoProfileClear) el.btnRepoProfileClear.addEventListener('click', function () { clearRepoProfileFor(state.settings.gh.repo); });
    if (el.btnNotifyPerm) el.btnNotifyPerm.addEventListener('click', askNotifyPermission);
    el.imageInput.addEventListener('change', function () {
      addAttachmentFiles(el.imageInput.files);
    });

    // ── v1.3.0: 백업 · 복원
    el.btnBackupExport.addEventListener('click', exportBackup);
    el.btnBackupImport.addEventListener('click', function () { el.backupInput.value = ''; el.backupInput.click(); });
    el.backupInput.addEventListener('change', function () {
      var f = el.backupInput.files && el.backupInput.files[0];
      handleBackupFile(f);
    });
    el.setBackupUsage.addEventListener('change', function () { state.backupUsage = !!el.setBackupUsage.checked; });

    // ── v1.3.4: 화면 테마 · 전역 메모리 · 스니펫 · 고급 샘플링 · 음성 자동 전송
    if (el.themeChips) el.themeChips.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-theme]');
      if (!b) return;
      setTheme(b.getAttribute('data-theme'));
      toast(state.settings.theme === 'light' ? '라이트 테마로 바꿨어요' : '다크 테마로 바꿨어요');
    });
    if (el.setMemoriesOn) el.setMemoriesOn.addEventListener('change', function () {
      state.settings.memoriesOn = !!el.setMemoriesOn.checked;
      saveSettings(); flashSaved();
      toast(state.settings.memoriesOn ? '전역 메모리를 켰어요' : '전역 메모리를 껐어요 (첨부 안 함)');
    });
    function addMemoryFromInput() {
      var v = el.memoryInput ? el.memoryInput.value : '';
      if (!v.trim()) { toast('저장할 메모리를 입력해 주세요'); return; }
      addMemory(v);
      if (el.memoryInput) el.memoryInput.value = '';
      flashSaved();
      toast('메모리에 저장했어요');
    }
    if (el.btnMemoryAdd) el.btnMemoryAdd.addEventListener('click', addMemoryFromInput);
    if (el.memoryInput) el.memoryInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); addMemoryFromInput(); }
    });
    if (el.memoryList) el.memoryList.addEventListener('click', function (ev) {
      var d = ev.target.closest('[data-memory-del]');
      if (d) removeMemory(d.getAttribute('data-memory-del'));
    });
    if (el.btnSnippetAdd) el.btnSnippetAdd.addEventListener('click', addSnippet);
    if (el.snippetList) el.snippetList.addEventListener('click', function (ev) {
      var ins = ev.target.closest('[data-snippet-insert]');
      if (ins) { insertSnippet(ins.getAttribute('data-snippet-insert')); return; }
      var del = ev.target.closest('[data-snippet-del]');
      if (del) removeSnippet(del.getAttribute('data-snippet-del'));
    });
    function bindSamplingInput(inputEl, prop, rangeKey) {
      if (!inputEl) return;
      inputEl.addEventListener('input', function () {
        if (!state.settings.sampling) state.settings.sampling = { topP: '', frequencyPenalty: '', presencePenalty: '', seed: '' };
        state.settings.sampling[prop] = parseSamplingValue(rangeKey, inputEl.value);
        saveSettings(); flashSaved();
      });
    }
    bindSamplingInput(el.setTopP, 'topP', 'top_p');
    bindSamplingInput(el.setFreqPenalty, 'frequencyPenalty', 'frequency_penalty');
    bindSamplingInput(el.setPresPenalty, 'presencePenalty', 'presence_penalty');
    bindSamplingInput(el.setSeed, 'seed', 'seed');
    if (el.setVoiceAutoSend) el.setVoiceAutoSend.addEventListener('change', function () {
      state.settings.voiceAutoSend = !!el.setVoiceAutoSend.checked;
      saveSettings(); flashSaved();
      toast(state.settings.voiceAutoSend ? '음성 받아쓰기 후 자동 전송을 켰어요' : '음성 받아쓰기 후 자동 전송을 껐어요');
    });

    // ── 설정 시트
    el.presetChips.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-preset]');
      if (!b) return;
      var id = b.getAttribute('data-preset');
      if (!CS.PRESETS[id]) return;
      state.settings.preset = id;
      var prevEffP = state.settings.reasoningEffort;
      var effP = normalizeEffort(true);
      if (effP.setting !== prevEffP) toast('이 프리셋 모델은 이전 추론 강도를 지원하지 않아 ' + effortDisplayText(effP) + '으로 자동 조정했어요');
      saveSettings(); flashSaved();
      renderSettings(); renderTopbar();
    });
    if (el.roundChips) el.roundChips.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-rounds]');
      if (!b) return;
      var v = parseInt(b.getAttribute('data-rounds'), 10);
      if (!isFinite(v) || v < 0) v = 0;
      state.settings.maxRounds = v;
      saveSettings(); flashSaved();
      renderRoundChips();
      toast(v === 0 ? '도구 호출 라운드 한도 · 무제한' : '도구 호출 라운드 한도 · ' + v + '라운드');
    });
    el.setBaseUrl.addEventListener('input', function () {
      var v = el.setBaseUrl.value.trim();
      if (state.settings.preset === 'custom') {
        state.settings.customBaseUrl = el.setBaseUrl.value;
      } else if (!v || stripSlash(v).toLowerCase() === stripSlash(presetNow().baseUrl).toLowerCase()) {
        delete state.settings.baseUrlOverrides[state.settings.preset];
      } else {
        state.settings.baseUrlOverrides[state.settings.preset] = v;
      }
      saveSettings(); flashSaved(); renderTopbar();
    });
    el.btnResetBaseUrl.addEventListener('click', function () {
      delete state.settings.baseUrlOverrides[state.settings.preset];
      saveSettings(); flashSaved();
      el.setBaseUrl.value = baseUrlNow();
      renderTopbar();
    });
    el.setVeniceNoSys.addEventListener('change', function () {
      state.settings.veniceNoSystemPrompt = !!el.setVeniceNoSys.checked;
      saveSettings(); flashSaved();
    });
    el.setVeniceMaxTokens.addEventListener('input', function () {
      var n = parseInt(el.setVeniceMaxTokens.value, 10);
      state.settings.veniceMaxTokens = (isFinite(n) && n > 0) ? n : 0;
      saveSettings(); flashSaved();
    });
    el.setApiKey.addEventListener('input', function () {
      state.settings.apiKeys[state.settings.preset] = el.setApiKey.value;
      saveSettings(); flashSaved();
    });
    el.modelChips.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-model]');
      if (!b) return;
      state.settings.models[state.settings.preset] = b.getAttribute('data-model');
      // v1.3.2: 모델이 바뀌면 지원하지 않는 추론 강도를 가장 가까운 허용값으로 자동 매핑
      var prevEffM = state.settings.reasoningEffort;
      var effM = normalizeEffort(true);
      if (effM.setting !== prevEffM) toast('이 모델은 이전 추론 강도를 지원하지 않아 ' + effortDisplayText(effM) + '으로 자동 조정했어요');
      saveSettings(); flashSaved();
      renderModelChips();
      el.setModel.value = modelNow();
      renderEffortUi();
      renderTopbar();
    });
    el.setModel.addEventListener('input', function () {
      state.settings.models[state.settings.preset] = el.setModel.value.trim();
      normalizeEffort(true);
      saveSettings(); flashSaved(); renderTopbar();
      renderEffortUi();
      var cur = el.setModel.value.trim();
      $$('.model-chip', el.modelChips).forEach(function (c) { c.classList.toggle('on', c.getAttribute('data-model') === cur); });
    });
    // v1.3.2: 추론 강도 칩 · temperature 칩/슬라이더 · 대화 검색 · 오프라인 배너
    if (el.effortChips) el.effortChips.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-effort]');
      if (!b) return;
      setEffortSetting(b.getAttribute('data-effort'));
    });
    if (el.tempChips) el.tempChips.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-temp]');
      if (!b) return;
      var tv = b.getAttribute('data-temp');
      setTemperatureSetting(tv === 'default' ? 'default' : parseFloat(tv));
    });
    if (el.setTemperature) el.setTemperature.addEventListener('input', function () {
      var v = parseFloat(el.setTemperature.value);
      state.settings.temperature = CS.clampTemperature(isFinite(v) ? v : 0.7);
      saveSettings(); flashSaved(); renderTempUi();
    });
    if (el.histSearch) el.histSearch.addEventListener('input', function () {
      state.histSearch = el.histSearch.value || '';
      renderHistoryList();
    });
    window.addEventListener('online', function () { updateOnlineUi(); toast('다시 연결됐어요'); });
    window.addEventListener('offline', function () { updateOnlineUi(); });
    el.setGhPat.addEventListener('input', function () {
      state.settings.gh.pat = el.setGhPat.value.trim();
      saveSettings(); flashSaved();
    });
    el.setGhRepo.addEventListener('change', function () {
      state.settings.gh.repo = el.setGhRepo.value;
      saveSettings(); flashSaved();
      state.gh.files = null; state.gh.workflows = null; state.gh.runs = null; state.gh.path = '';
      el.ghRepoSelect.value = state.settings.gh.repo;
      resetPagesUi();
      var s0 = currentSession();
      if (s0 && !s0.messages.length) s0.repo = state.settings.gh.repo;
      applyRepoProfile(state.settings.gh.repo);
      renderPinBar();
    });
    el.btnLoadRepos.addEventListener('click', loadReposForSettings);
    el.setGhBranch.addEventListener('input', function () {
      state.settings.gh.branch = el.setGhBranch.value.trim();
      saveSettings(); flashSaved();
    });
    el.setConfirmWrite.addEventListener('change', function () {
      state.settings.gh.confirmWrite = !!el.setConfirmWrite.checked;
      saveSettings(); flashSaved();
    });
    el.setAutoFix.addEventListener('change', function () {
      state.settings.autoFix = !!el.setAutoFix.checked;
      saveSettings(); flashSaved();
      if (state.gh.runs) renderGhActions();
    });
    el.setDailyLimit.addEventListener('input', function () {
      var v = parseFloat(el.setDailyLimit.value);
      state.settings.dailyLimitUsd = (isFinite(v) && v >= 0) ? v : 0;
      saveSettings(); flashSaved(); updateCostFoot();
    });
    el.setGhApiBase.addEventListener('change', function () {
      state.settings.gh.apiBase = stripSlash(el.setGhApiBase.value) || 'https://api.github.com';
      el.setGhApiBase.value = state.settings.gh.apiBase;
      saveSettings(); flashSaved();
    });
    el.setSystemPrompt.addEventListener('input', function () {
      state.settings.systemPrompt = el.setSystemPrompt.value;
      saveSettings(); flashSaved();
    });
    el.btnResetPrompt.addEventListener('click', function () {
      state.settings.systemPrompt = CS.DEFAULT_SYSTEM_PROMPT;
      el.setSystemPrompt.value = CS.DEFAULT_SYSTEM_PROMPT;
      saveSettings(); flashSaved();
    });
    el.btnClearAll.addEventListener('click', function () {
      if (!clearAllArmed) {
        clearAllArmed = 1;
        el.btnClearAll.textContent = '한 번 더 누르면 모두 지워져요';
        el.btnClearAll.classList.add('armed');
        el.clearHint.textContent = '되돌릴 수 없어요';
        clearTimeout(clearHintReset._t);
        clearHintReset._t = setTimeout(clearHintReset, 4000);
        return;
      }
      clearHintReset();
      clearAllSessions();
      flashSaved();
      el.clearHint.textContent = '모두 지웠어요';
    });
    el.btnCheckUpdate.addEventListener('click', checkUpdateNow);

    // ── GitHub 시트
    el.ghTabFiles.addEventListener('click', function () { state.gh.tab = 'files'; renderGithubSheet(); if (!state.gh.files && !state.gh.filesLoading) ghLoadFiles(state.gh.path); });
    el.ghTabActions.addEventListener('click', function () { state.gh.tab = 'actions'; renderGithubSheet(); if (!state.gh.workflows && !state.gh.actionsLoading) ghLoadActions(); });
    el.ghFilesRefresh.addEventListener('click', function () { ghLoadFiles(state.gh.path); });
    el.ghActionsRefresh.addEventListener('click', ghLoadActions);
    el.ghRefreshRepos.addEventListener('click', loadReposForSettings);
    // ── v1.3.0: 새 앱 만들기 · 미리보기 · Pages · 워크플로 추가
    el.btnNewApp.addEventListener('click', openNewApp);
    el.btnGhPreview.addEventListener('click', openPreview);
    el.btnPreviewRefresh.addEventListener('click', openPreview);
    el.btnPagesCheck.addEventListener('click', checkPagesStatus);
    el.btnGhWorkflowAdd.addEventListener('click', addWorkflowToRepo);
    el.btnCreateApp.addEventListener('click', createNewApp);
    el.newAppTypeChips.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-apptype]');
      if (!b || state.newApp.busy) return;
      state.newApp.type = b.getAttribute('data-apptype') === 'apk' ? 'apk' : 'pwa';
      state.newApp.isPrivate = state.newApp.type === 'apk';
      renderNewAppUi();
    });
    el.newAppVisChips.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-appvis]');
      if (!b || state.newApp.busy) return;
      state.newApp.isPrivate = b.getAttribute('data-appvis') === 'private';
      renderNewAppUi();
    });
    el.ghRepoSelect.addEventListener('change', function () {
      state.settings.gh.repo = el.ghRepoSelect.value;
      saveSettings();
      state.gh.files = null; state.gh.workflows = null; state.gh.runs = null; state.gh.path = '';
      el.setGhRepo.value = state.settings.gh.repo;
      var s0 = currentSession();
      if (s0 && !s0.messages.length) s0.repo = state.settings.gh.repo;
      resetPagesUi();
      applyRepoProfile(state.settings.gh.repo);
      renderPinBar();
      renderGithubSheet();
      if (state.settings.gh.repo && state.settings.gh.pat) {
        if (state.gh.tab === 'files') ghLoadFiles('');
        else ghLoadActions();
      }
    });
    el.ghCrumb.addEventListener('click', function () {
      var p = state.gh.path || '';
      var parent = p.indexOf('/') === -1 ? '' : p.slice(0, p.lastIndexOf('/'));
      if (p) ghLoadFiles(parent);
    });
    el.ghFileList.addEventListener('click', function (ev) {
      var pinBtn = ev.target.closest('[data-pin-path]');
      if (pinBtn) { togglePin(pinBtn.getAttribute('data-pin-path')); return; }
      var b = ev.target.closest('[data-ghfile]');
      if (!b) return;
      var path = b.getAttribute('data-ghfile');
      if (b.getAttribute('data-ghtype') === 'dir') ghLoadFiles(path);
      else openFileModal(path);
    });
    el.ghRunList.addEventListener('click', function (ev) {
      var rr = ev.target.closest('[data-rerun-run]');
      if (rr) { rerunWorkflowRun(rr.getAttribute('data-rerun-run'), rr.getAttribute('data-rerun-label') || ''); return; }
      var af = ev.target.closest('[data-autofix-run]');
      if (af) { startAutoFix(af.getAttribute('data-autofix-run'), af.getAttribute('data-autofix-label') || ''); return; }
      var b = ev.target.closest('[data-run-id]');
      if (b) openRunLogs(b.getAttribute('data-run-id'));
    });
    // v1.3.4: GitHub 파일 탐색 시트 파일명 실시간 필터
    if (el.ghFileSearch) el.ghFileSearch.addEventListener('input', function () {
      state.gh.search = el.ghFileSearch.value || '';
      renderGhFiles();
    });
    el.btnGhCommits.addEventListener('click', openCommitsModal);
    el.projectNotes.addEventListener('input', function () {
      var repo = state.settings.gh.repo;
      if (repo) setProjectNotes(repo, el.projectNotes.value);
    });
    if (el.histFilter) {
      el.histFilter.addEventListener('click', function (ev) {
        var b = ev.target.closest('[data-histfilter]');
        if (!b) return;
        state.histFilter = b.getAttribute('data-histfilter');
        renderHistoryList();
      });
    }

    // ── 파일 모달
    el.btnFileEdit.addEventListener('click', function () {
      if (!state.gh.currentFile) return;
      toggleFileEdit(!state.gh.editing);
    });
    el.btnFileCommit.addEventListener('click', commitManualFile);

    // ── 히스토리 드로어
    el.btnDrawerNew.addEventListener('click', function () {
      if (state.busy) stopGeneration();
      newSession(true);
      closeOverlay('historyOverlay');
      renderAll();
    });
    el.historyList.addEventListener('click', function (ev) {
      // v1.3.4: 대화 ⋯ 메뉴 — Markdown 내보내기 / 공유
      var hm = ev.target.closest('[data-hist-more]');
      if (hm) {
        var hid = hm.getAttribute('data-hist-more');
        state.histMenu = (state.histMenu === hid) ? '' : hid;
        renderHistoryList();
        return;
      }
      var ex = ev.target.closest('[data-export-md]');
      if (ex) { exportSessionMarkdown(ex.getAttribute('data-export-md'), 'download'); return; }
      var sh = ev.target.closest('[data-share-md]');
      if (sh) { exportSessionMarkdown(sh.getAttribute('data-share-md'), 'share'); return; }
      var del = ev.target.closest('[data-del]');
      if (del) { deleteSession(del.getAttribute('data-del')); return; }
      var sw = ev.target.closest('[data-switch]');
      if (sw) switchSession(sw.getAttribute('data-switch'));
    });
    el.historyList.addEventListener('change', function (ev) {
      if (ev.target && ev.target.id === 'exportToolsChk') state.histExportTools = !!ev.target.checked;
    });

    // ── Venice 미디어 시트
    el.mediaOverlay.addEventListener('click', function (ev) {
      var tb = ev.target.closest('[data-mtab]');
      if (tb) { state.media.tab = tb.getAttribute('data-mtab'); renderMedia(); return; }
      var im = ev.target.closest('[data-imgmode]');
      if (im) { state.media.imgMode = im.getAttribute('data-imgmode'); renderMedia(); return; }
    });
    el.imgModel.addEventListener('change', function () {
      state.media.imgModel = el.imgModel.value;
      renderImgSizing();
    });
    el.imgAspect.addEventListener('change', function () { state.media.imgAspect = el.imgAspect.value; });
    el.imgRes.addEventListener('change', function () { state.media.imgRes = el.imgRes.value; });
    el.imgPrompt.addEventListener('input', function () { state.media.imgPrompt = el.imgPrompt.value; });
    el.imgNegative.addEventListener('input', function () { state.media.imgNegative = el.imgNegative.value; });
    el.imgSafeOff.addEventListener('change', function () { state.media.imgSafeOff = !!el.imgSafeOff.checked; });
    el.imgEditSafeOff.addEventListener('change', function () { state.media.imgEditSafeOff = !!el.imgEditSafeOff.checked; });
    el.btnImgGenerate.addEventListener('click', doImageGenerate);
    el.editModel.addEventListener('change', function () { state.media.editModel = el.editModel.value; });
    el.imgEditPrompt.addEventListener('input', function () { state.media.editPrompt = el.imgEditPrompt.value; });
    el.btnImgEdit.addEventListener('click', doImageEdit);
    el.imgEditInput.addEventListener('change', async function () {
      var f = el.imgEditInput.files && el.imgEditInput.files[0];
      if (!f) return;
      try {
        var r = await fileToResizedDataUrl(f);
        state.media.editImage = r.dataUrl;
        state.media.editImageName = f.name || '사진 1장';
        el.imgEditInput.value = '';
        renderMedia();
      } catch (e) { toast('사진을 읽지 못했어요'); }
    });
    el.vidModel.addEventListener('change', function () {
      state.media.vidModel = el.vidModel.value;
      invalidateVidQuote();
      renderMedia();
    });
    el.vidDuration.addEventListener('change', function () { state.media.vidDuration = el.vidDuration.value; invalidateVidQuote(); });
    el.vidRes.addEventListener('change', function () { state.media.vidRes = el.vidRes.value; invalidateVidQuote(); });
    el.vidAspect.addEventListener('change', function () { state.media.vidAspect = el.vidAspect.value; invalidateVidQuote(); });
    el.vidAudio.addEventListener('change', function () { state.media.vidAudio = !!el.vidAudio.checked; invalidateVidQuote(); });
    el.vidPrompt.addEventListener('input', function () { state.media.vidPrompt = el.vidPrompt.value; });
    el.vidImageInput.addEventListener('change', async function () {
      var f = el.vidImageInput.files && el.vidImageInput.files[0];
      if (!f) return;
      try {
        var r = await fileToResizedDataUrl(f);
        state.media.vidImage = r.dataUrl;
        el.vidImageInput.value = '';
        invalidateVidQuote();
        renderVidControls();
      } catch (e) { toast('사진을 읽지 못했어요'); }
    });
    el.btnVidQuote.addEventListener('click', doVideoQuote);
    el.btnVidQueue.addEventListener('click', doVideoQueue);
    el.btnVidStop.addEventListener('click', function () { state.media.abortPoll = true; });
    el.setVeniceMediaBase.addEventListener('change', function () {
      state.settings.veniceMediaBase = el.setVeniceMediaBase.value.trim().replace(/\/+$/, '');
      el.setVeniceMediaBase.value = state.settings.veniceMediaBase;
      saveSettings(); flashSaved();
    });

    // 키보드: Esc로 가장 위 오버레이 닫기 (또는 슬래시 팔레트 닫기)
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      if (el.slashPalette && !el.slashPalette.hidden) { closeSlashPalette(); return; }
      var open = $$('.overlay:not([hidden])');
      if (open.length) closeOverlay(open[open.length - 1].id);
    });

    window.addEventListener('beforeunload', function () { saveSessions(); saveSettings(); });
  }

  /* ────────────────────────────── 시작 ────────────────────────────── */
  function init() {
    cacheEls();
    // v1.3.4: 1회 마이그레이션(confirmWrite 기본 OFF · 일일 한도 5.0)을 바로 저장하고 테마 적용
    if (settingsMigrated) { saveSettings(); settingsMigrated = false; }
    applyTheme();
    loadSessions();
    restoreDraft();
    updateOnlineUi();
    if (CS.github && CS.github.setRateListener) {
      CS.github.setRateListener(function (rate) {
        state.rate = rate;
        renderRateHint();
        if (el.githubOverlay && !el.githubOverlay.hidden) renderGithubSheet();
      });
    }
    if (CS.github && CS.github.getRate) state.rate = CS.github.getRate();
    renderAll();
    bindEvents();
    autoGrow();
    renderSlashList('');
    initSW();
    showUpdatedToast();
    // 테스트/디버그용 읽기 전용 핸들 (키 값은 노출하지 않음)
    window.CS_APP = {
      version: CS.APP_VERSION,
      getState: function () {
        var s = currentSession();
        var cp = s && Array.isArray(s.checkpoints) ? s.checkpoints : [];
        var lastCp = cp.length ? cp[cp.length - 1] : null;
        return { preset: state.settings.preset, model: modelNow(), resolvedModel: s ? resolveModelForTurn(s) : modelNow(), baseUrl: baseUrlNow(), busy: state.busy, activeId: state.activeId,
          veniceNoSystemPrompt: state.settings.veniceNoSystemPrompt !== false,
          veniceMaxTokens: state.settings.veniceMaxTokens,
          ghRepo: state.settings.gh.repo, confirmWrite: state.settings.gh.confirmWrite, sessionCount: state.sessions.length,
          attachments: state.attachments.length, autofixActive: !!(state.autofix && state.autofix.active), autofixCycle: state.autofix ? state.autofix.cycle : 0,
          todayUsd: state.usage.todayUsd, totalUsd: state.usage.totalUsd, sessionUsd: sessionCost(s), dailyLimitUsd: state.settings.dailyLimitUsd, sessionRepo: s ? (s.repo || '') : '',
          maxRounds: roundLimit(), pendingSteer: state.pendingSteer.length, turnRound: state.turnRound, turnHadTools: !!state.turnHadTools,
          summaryNudged: !!state.summaryNudged, readNudge: !!(state.turnCache && state.turnCache.nudgeActive), dupDetected: !!(state.turnCache && state.turnCache.dupDetected),
          reasoningEffort: state.settings.reasoningEffort, effortApi: currentEffortInfo().api, temperature: state.settings.temperature,
          draft: (function () { try { return localStorage.getItem('cs.draft.v1') || ''; } catch (e) { return ''; } })(),
          online: (typeof navigator === 'undefined') ? true : navigator.onLine !== false,
          rate: state.rate || null,
          // v1.3.3
          repoProfiles: JSON.parse(JSON.stringify(state.settings.repoProfiles || {})),
          pins: pinsFor(state.settings.gh.repo), pinCacheRepo: state.pinCache ? state.pinCache.repo : '',
          pinnedChars: (state.turnPinnedText || '').length, pinnedTruncated: /앞부분 \d+자만/.test(state.turnPinnedText || ''), pinnedCapped: /총합 상한/.test(state.turnPinnedText || ''), pinnedHead: (state.turnPinnedText || '').slice(0, 500), checkpointCount: cp.length, lastCheckpoint: lastCp,
          actionsFail: state.actionsFail ? { runId: state.actionsFail.runId, runNumber: state.actionsFail.runNumber, summary: state.actionsFail.summary } : null,
          lastNotify: state.lastNotify || null, notifyCount: state.notifyCount || 0, vibrateCount: state.vibrateCount || 0,
          slashOpen: !!(el.slashPalette && !el.slashPalette.hidden),
          // v1.3.4
          theme: state.settings.theme === 'light' ? 'light' : 'dark',
          confirmWriteAutoOffV134: state.settings.confirmWriteAutoOffV134 === true,
          dailyLimitRaisedV134: state.settings.dailyLimitRaisedV134 === true,
          memories: JSON.parse(JSON.stringify(state.settings.memories || [])),
          memoriesOn: state.settings.memoriesOn !== false,
          snippets: (state.settings.snippets || []).map(function (x) { return { id: x.id, label: x.label, text: x.text }; }),
          sampling: normalizeSampling(state.settings.sampling),
          voiceAutoSend: state.settings.voiceAutoSend === true,
          tts: { mid: state.tts.mid, speaking: !!state.tts.speaking, lastText: state.ttsLastText || '' },
          lastExport: state.lastExport || null,
          lastSandbox: state.lastSandbox || null,
          rerunLast: state.rerunLast || null,
          histMenu: state.histMenu || '',
          ghSearch: state.gh.search || ''
        };
      }
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
