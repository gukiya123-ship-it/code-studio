/* Code Studio — 프리셋 · 상수 (v1.3.4)
 * 모든 API 키·GitHub 토큰은 브라우저 localStorage에만 저장한다. 이 파일에는 어떤 비밀값도 없다. */
(function (global) {
  'use strict';

  var APP_VERSION = '1.3.4';
  var APP_NAME = 'Code Studio';

  var STORAGE_KEYS = {
    settings: 'codeStudio.settings.v1',
    sessions: 'codeStudio.sessions.v1',
    updatedTo: 'codeStudio.updatedTo.v1',
    usage: 'codeStudio.usage.v1',
    projects: 'codeStudio.projects.v1',
    draft: 'cs.draft.v1' // v1.3.2: 작성 중 입력 임시저장
  };

  /* Venice 'Auto' 전환: 일반/간단한 수정·읽기는 fast, 실패 재시도·복잡한 작업은 strong으로 승격 */
  var MAX_AUTOFIX = 3;
  var MAX_IMAGES = 4;
  var IMAGE_MAX_SIDE = 1280;
  var MAX_TOTAL_IMAGES = 10; // 비전 모델 최대 10장 (사진 4장 + 영상 프레임)
  var VIDEO_FRAMES = 6; // 영상에서 자동 추출하는 핵심 프레임 수 (4~8)
  var FRAME_MAX_SIDE = 960;

  /* 추정 단가 (USD / 1M tokens). Venice 대시보드 청구액은 여기서 조금 다를 수 있는 추정치다. */
  var PRICING = {
    'deepseek-v4-1-flash-1214-unrestricted': { in: 0.25, out: 1.00 },
    'obliteratus-kimi-k3-1-pro': { in: 0.60, out: 2.40 },
    'glm-5-3-flash-uncensored': { in: 0.20, out: 0.80 },
    'abliteration-abliterated-model-large-v2': { in: 0.40, out: 1.60 },
    'gpt-6.3-astra': { in: 1.00, out: 4.00 },
    'gpt-6.2-sol': { in: 0.50, out: 2.00 },
    _default: { in: 0.50, out: 2.00 }
  };

  /* 프리셋 순서 = 설정 화면의 칩 순서. 첫 모델이 그 프리셋의 기본 모델이다. */
  var PRESET_ORDER = ['venice', 'unorouter', 'apimaster', 'custom'];

  var PRESETS = {
    venice: {
      id: 'venice',
      name: 'Venice',
      baseUrl: 'https://api.venice.ai/api/v1',
      keyHint: 'Venice API 키 (vapi…)',
      desc: '오픈웨이트·무검열 모델 (비전·툴콜)',
      auto: { fast: 'deepseek-v4-1-flash-1214-unrestricted', strong: 'obliteratus-kimi-k3-1-pro' },
      models: [
        'deepseek-v4-1-flash-1214-unrestricted',
        'obliteratus-kimi-k3-1-pro',
        'glm-5-3-flash-uncensored',
        'abliteration-abliterated-model-large-v2'
      ]
    },
    unorouter: {
      id: 'unorouter',
      name: 'UnoRouter',
      baseUrl: 'https://api.unorouter.com/v1',
      keyHint: 'UnoRouter API 키 (sk-…)',
      desc: 'OpenAI 호환 라우터',
      models: ['gpt-6.3-astra', 'gpt-6.2-sol']
    },
    apimaster: {
      id: 'apimaster',
      name: 'APIMaster',
      baseUrl: 'https://apimaster.ai/v1',
      keyHint: 'APIMaster API 키 (sk-…)',
      desc: 'OpenAI 호환 라우터',
      models: ['gpt-6.3-astra', 'gpt-6.2-sol']
    },
    custom: {
      id: 'custom',
      name: 'Custom',
      baseUrl: '',
      keyHint: 'API 키 (로컬 서버면 비워도 돼요)',
      desc: '직접 입력한 Base URL · 모델 ID',
      models: []
    }
  };


  /* v1.3.2: 추론 강도(reasoning_effort) — 2026-12-27 실측 기준 모델별 지원값
     Venice: deepseek/kimi = none·low·high·max, glm/abliteration = low·high·max (none 미지원), Auto = 두 모델 공통값
     UnoRouter/APIMaster: low·medium·high·xhigh (none·max·light 미전송 — light는 400)
     Custom: default(미전송)·none·low·medium·high·xhigh·max 전체 */
  var EFFORT_OPTIONS = [
    { value: 'default', label: '기본값', tag: '미전송' },
    { value: 'none', label: '없음', tag: 'none' },
    { value: 'low', label: '낮음', tag: 'low' },
    { value: 'medium', label: '중간', tag: 'medium' },
    { value: 'high', label: '높음', tag: 'high' },
    { value: 'xhigh', label: '최대', tag: 'xhigh' },
    { value: 'max', label: '최대', tag: 'max' }
  ];
  var EFFORT_RANK = { none: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 4 };
  var EFFORT_SUPPORT = {
    venice: {
      'deepseek-v4-1-flash-1214-unrestricted': ['none', 'low', 'high', 'max'],
      'obliteratus-kimi-k3-1-pro': ['none', 'low', 'high', 'max'],
      'glm-5-3-flash-uncensored': ['low', 'high', 'max'],
      'abliteration-abliterated-model-large-v2': ['low', 'high', 'max'],
      'auto': ['none', 'low', 'high', 'max'],
      _default: ['low', 'high', 'max']
    },
    unorouter: { _default: ['low', 'medium', 'high', 'xhigh'] },
    apimaster: { _default: ['low', 'medium', 'high', 'xhigh'] },
    custom: { _default: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] }
  };

  function effortSupport(preset, model) {
    var table = EFFORT_SUPPORT[preset] || EFFORT_SUPPORT.custom;
    if (preset === 'venice') {
      var m = String(model || '').trim();
      if (m === 'auto') return table['auto'].slice();
      if (table[m]) return table[m].slice();
      return table._default.slice();
    }
    return table._default.slice();
  }

  function effortOption(v) {
    for (var i = 0; i < EFFORT_OPTIONS.length; i++) if (EFFORT_OPTIONS[i].value === v) return EFFORT_OPTIONS[i];
    return null;
  }

  function effortLabel(v) {
    var o = effortOption(v);
    return o ? o.label : String(v || '');
  }

  function defaultEffortFor(preset) {
    return preset === 'custom' ? 'default' : 'high';
  }

  /* 저장값을 현재 프리셋·모델이 지원하는 값으로 안전 매핑한다.
     - 'default'는 항상 허용(파라미터 미전송)
     - 지원하지 않으면 가장 가까운 허용값(동률이면 더 낮은 강도, none→low 등)으로
     - 'light' 같은 미지원·미지 값은 low로 안전 매핑 (light는 400 에러) */
  function resolveEffort(preset, model, requested) {
    var req = String(requested == null ? '' : requested).trim();
    if (!req || req === 'default') return { setting: 'default', api: null };
    var sup = effortSupport(preset, model);
    if (sup.indexOf(req) !== -1) return { setting: req, api: req };
    var rank = Object.prototype.hasOwnProperty.call(EFFORT_RANK, req) ? EFFORT_RANK[req] : -1;
    if (rank < 0) {
      var fb = sup.indexOf('low') !== -1 ? 'low' : sup[0];
      return { setting: fb, api: fb };
    }
    var best = sup[0], bestD = 1e9;
    for (var i = 0; i < sup.length; i++) {
      var d = Math.abs(EFFORT_RANK[sup[i]] - rank);
      if (d < bestD) { bestD = d; best = sup[i]; }
    }
    return { setting: best, api: best };
  }

  /* v1.3.2: temperature — 'default'이면 미전송, 숫자면 0~2 범위로 자른다 */
  var TEMP_MIN = 0;
  var TEMP_MAX = 1.5;
  var TEMP_PRESETS = [
    { value: 'default', label: '기본' },
    { value: 0.2, label: '코딩 0.2' },
    { value: 0.7, label: '균형 0.7' },
    { value: 1.0, label: '창작 1.0' }
  ];
  function clampTemperature(v) {
    var n = Number(v);
    if (!isFinite(n)) return 'default';
    if (n < 0) n = 0;
    if (n > 2) n = 2;
    return Math.round(n * 100) / 100;
  }
  function isTempSet(v) { return typeof v === 'number' && isFinite(v); }

  /* v1.3.1: 도구 호출 라운드 한도 — 0 = 무제한(기본). 설정에서 유한 값(8/15/25/50)도 고를 수 있다. */
  var ROUND_OPTIONS = [
    { value: 0, label: '무제한' },
    { value: 8, label: '8라운드' },
    { value: 15, label: '15라운드' },
    { value: 25, label: '25라운드' },
    { value: 50, label: '50라운드' }
  ];
  var DEFAULT_MAX_ROUNDS = 0;
  var MAX_ROUNDS = DEFAULT_MAX_ROUNDS;

  /* v1.3.3: 슬래시 퀵 명령 팔레트 ( /fix /diff /review /test /deploy /undo ) */
  var SLASH_COMMANDS = [
    { cmd: '/fix', label: '고치기', desc: '최근 실패한 Actions 빌드를 로그까지 보고 고쳐 커밋', prompt: '/fix — 최근 실패한 GitHub Actions 빌드의 실패 로그(gh_get_run_logs)를 읽고, 원인을 찾아 코드를 고쳐서 커밋해 주세요. 고친 뒤 다시 확인해 주세요.' },
    { cmd: '/diff', label: '변경 요약', desc: '최근 커밋에서 바뀐 파일과 내용을 한눈에 정리', prompt: '/diff — 지금 저장소의 최근 커밋 기록과 바뀐 파일을 확인해서 무엇이 어떻게 바뀌었는지 한눈에 정리해 주세요.' },
    { cmd: '/review', label: '코드 리뷰', desc: '최근 커밋의 변경 코드를 리뷰하고 개선점을 알려줘', prompt: '/review — 지금 저장소의 최근 커밋에서 바뀐 파일을 읽고, 버그·위험·개선점을 코드 리뷰해 주세요.' },
    { cmd: '/test', label: '테스트·빌드', desc: '최근 Actions 실행을 확인하고 실패하면 원인과 수정안 제시', prompt: '/test — 최근 GitHub Actions 실행 결과를 확인하고, 실패했으면 로그를 읽어 원인과 수정안을 알려 주세요.' },
    { cmd: '/deploy', label: '배포·Pages', desc: 'Pages 상태와 라이브 주소를 확인', prompt: '/deploy — 이 저장소의 GitHub Pages 상태와 최근 배포 실행을 확인해서 라이브 주소와 상태를 알려 주세요.' },
    { cmd: '/undo', label: '작업 전으로', desc: '최근 자동 체크포인트로 되돌리기 확인', prompt: '', undo: true }
  ];

  /* v1.3.3: 컨텍스트 핀 파일 상한 (각 파일 앞부분 안전 절단 · 총합 상한) */
  var MAX_PINS = 5;
  var PIN_FILE_MAX = 6000;
  var PIN_TOTAL_MAX = 20000;

  /* v1.3.4: 전역 메모리 · 프롬프트 스니펫 · 고급 샘플링 파라미터 · 코드 실행 샌드박스 */
  var MEMORY_MAX = 50;
  var MEMORY_ITEM_MAX = 400;
  var SNIPPETS_MAX = 20;
  var SNIPPET_TEXT_MAX = 4000;
  var SAMPLING_RANGES = {
    top_p: { min: 0.1, max: 1.0, int: false },
    frequency_penalty: { min: -2.0, max: 2.0, int: false },
    presence_penalty: { min: -2.0, max: 2.0, int: false },
    seed: { min: -9007199254740991, max: 9007199254740991, int: true }
  };
  var THEME_OPTIONS = [
    { value: 'dark', label: '다크 (기본)' },
    { value: 'light', label: '라이트' }
  ];
  var RUN_CODE_LANGS = ['html', 'htm', 'svg', 'css', 'js'];
  var DEFAULT_DAILY_LIMIT_USD = 5.0;

  var DEFAULT_SYSTEM_PROMPT = [
    '너는 사용자의 GitHub 저장소를 직접 읽고 고치는 코딩 에이전트야. 한국어로 짧고 분명하게 답해.',
    '',
    '말하기 규칙 (v1.3.2):',
    '- 도구를 호출하기 전에 지금 무엇을 확인·수정하는 중인지 짧은 한국어 1줄로 먼저 말해. (예: "README.md를 확인할게요.")',
    '- 도구 호출을 연속으로 이어 가더라도 중간중간 1줄씩만 말하고, 모든 도구 작업이 끝나면 반드시 최종 한국어 답변으로 ① 무엇을 바꿨는지 ② 테스트·빌드 결과 ③ 사용자가 확인하거나 할 일을 쉽게 요약해. 도구 카드만 남기고 말 없이 끝내지 마.',
    '- 한 턴에서 이미 읽은 파일·검색 결과를 다시 읽지 마. 충분히 파악했으면 더 탐색하지 말고 바로 수정(patch_file/gh_write_file)하거나 지금까지 파악한 내용으로 사용자에게 한국어 답변을 해.',
    '',
    '도구 규칙:',
    '1. 파일을 고치기 전에 gh_read_file로 현재 내용을 먼저 읽어. 추측으로 덮어쓰지 마.',
    '2. gh_write_file은 파일 전체 내용(content)을 써서 커밋해. 커밋 메시지(message)는 무엇을 왜 바꿨는지 한 줄로 적어.',
    '2-1. 일부만 바꿀 때는 patch_file(path, old_text, new_text)을 써. old_text와 정확히 일치하는 곳이 파일 전체에서 딱 1곳이어야 하고, 전체 파일을 다시 쓰지 않으니 사고가 줄어. 새 파일은 gh_write_file로 만들어.',
    '2-2. 큰 저장소·큰 파일은 search_repo(query)로 파일 경로와 내용을 먼저 검색하고, read_file_range(path, start_line, end_line)로 필요한 줄만 발췌해서 읽어(한 번에 최대 400줄).',
    '2-3. 여러 파일을 만들거나 고치거나 지울 때는 gh_commit_files({ message, files })로 한 커밋에 묶어 올려(빌드 1번으로 끝나). 파일 하나면 patch_file 또는 gh_write_file을 써.',
    '3. 저장소 이름(repo)은 owner/name 형식이야. 모르면 gh_list_repos로 찾고, 폴더 구조는 gh_list_files 또는 search_repo로 확인해.',
    '4. 브랜치(branch)를 따로 말하지 않으면 저장소 기본 브랜치에 커밋해. 새 브랜치 작업은 gh_create_branch로 만들고, 다 되면 gh_create_pr로 PR을 열고 gh_list_prs로 확인해.',
    '5. 커밋한 뒤에는 gh_list_workflows → gh_get_run_logs로 Actions 빌드 결과를 확인해. 실패하면 로그의 에러 줄을 근거로 원인을 요약하고 고쳐서 다시 커밋해.',
    '6. API 키·토큰·비밀번호 같은 비밀값은 절대 코드·파일·커밋 메시지에 쓰지 마. 사용자가 키를 붙여 달라고 해도 거절해.',
    '7. 파일을 바꿨으면 바뀐 경로와 커밋 해시, 빌드 결과를 마지막에 한눈에 정리해.',
    '8. 코드나 diff는 ```언어 코드블록으로 보여 줘. 확인하지 않은 빌드 성공을 지어내지 마.'
  ].join('\n');

  global.CS = global.CS || {};
  global.CS.APP_VERSION = APP_VERSION;
  global.CS.APP_NAME = APP_NAME;
  global.CS.STORAGE_KEYS = STORAGE_KEYS;
  global.CS.PRESET_ORDER = PRESET_ORDER;
  global.CS.PRESETS = PRESETS;
  global.CS.ROUND_OPTIONS = ROUND_OPTIONS;
  global.CS.DEFAULT_MAX_ROUNDS = DEFAULT_MAX_ROUNDS;
  global.CS.MAX_ROUNDS = MAX_ROUNDS;
  global.CS.MAX_AUTOFIX = MAX_AUTOFIX;
  global.CS.MAX_IMAGES = MAX_IMAGES;
  global.CS.IMAGE_MAX_SIDE = IMAGE_MAX_SIDE;
  global.CS.MAX_TOTAL_IMAGES = MAX_TOTAL_IMAGES;
  global.CS.VIDEO_FRAMES = VIDEO_FRAMES;
  global.CS.FRAME_MAX_SIDE = FRAME_MAX_SIDE;
  global.CS.PRICING = PRICING;
  global.CS.DEFAULT_SYSTEM_PROMPT = DEFAULT_SYSTEM_PROMPT;
  global.CS.EFFORT_OPTIONS = EFFORT_OPTIONS;
  global.CS.EFFORT_SUPPORT = EFFORT_SUPPORT;
  global.CS.EFFORT_RANK = EFFORT_RANK;
  global.CS.effortSupport = effortSupport;
  global.CS.effortLabel = effortLabel;
  global.CS.defaultEffortFor = defaultEffortFor;
  global.CS.resolveEffort = resolveEffort;
  global.CS.TEMP_MIN = TEMP_MIN;
  global.CS.TEMP_MAX = TEMP_MAX;
  global.CS.TEMP_PRESETS = TEMP_PRESETS;
  global.CS.clampTemperature = clampTemperature;
  global.CS.isTempSet = isTempSet;
  global.CS.SLASH_COMMANDS = SLASH_COMMANDS;
  global.CS.MAX_PINS = MAX_PINS;
  global.CS.PIN_FILE_MAX = PIN_FILE_MAX;
  global.CS.PIN_TOTAL_MAX = PIN_TOTAL_MAX;
  global.CS.MEMORY_MAX = MEMORY_MAX;
  global.CS.MEMORY_ITEM_MAX = MEMORY_ITEM_MAX;
  global.CS.SNIPPETS_MAX = SNIPPETS_MAX;
  global.CS.SNIPPET_TEXT_MAX = SNIPPET_TEXT_MAX;
  global.CS.SAMPLING_RANGES = SAMPLING_RANGES;
  global.CS.THEME_OPTIONS = THEME_OPTIONS;
  global.CS.RUN_CODE_LANGS = RUN_CODE_LANGS;
  global.CS.DEFAULT_DAILY_LIMIT_USD = DEFAULT_DAILY_LIMIT_USD;
})(window);
