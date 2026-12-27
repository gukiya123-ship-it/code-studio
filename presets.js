/* Code Studio — 프리셋 · 상수 (v1.3.0)
 * 모든 API 키·GitHub 토큰은 브라우저 localStorage에만 저장한다. 이 파일에는 어떤 비밀값도 없다. */
(function (global) {
  'use strict';

  var APP_VERSION = '1.3.0';
  var APP_NAME = 'Code Studio';

  var STORAGE_KEYS = {
    settings: 'codeStudio.settings.v1',
    sessions: 'codeStudio.sessions.v1',
    updatedTo: 'codeStudio.updatedTo.v1',
    usage: 'codeStudio.usage.v1',
    projects: 'codeStudio.projects.v1'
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

  var MAX_ROUNDS = 8;

  var DEFAULT_SYSTEM_PROMPT = [
    '너는 사용자의 GitHub 저장소를 직접 읽고 고치는 코딩 에이전트야. 한국어로 짧고 분명하게 답해.',
    '',
    '규칙:',
    '1. 파일을 고치기 전에 gh_read_file로 현재 내용을 먼저 읽어. 추측으로 덮어쓰지 마.',
    '2. gh_write_file은 파일 전체 내용(content)을 써서 커밋해. 커밋 메시지(message)는 무엇을 왜 바꿨는지 한 줄로 적어.',
    '2-1. 일부만 바꿀 때는 patch_file(path, old_text, new_text)을 써. old_text와 정확히 일치하는 곳이 파일 전체에서 딱 1곳이어야 하고, 전체 파일을 다시 쓰지 않으니 사고가 줄어. 새 파일은 gh_write_file로 만들어.',
    '2-2. 큰 저장소·큰 파일은 search_repo(query)로 파일 경로와 내용을 먼저 검색하고, read_file_range(path, start_line, end_line)로 필요한 줄만 발췌해서 읽어(한 번에 최대 400줄).',
    '3. 저장소 이름(repo)은 owner/name 형식이야. 모르면 gh_list_repos로 찾고, 폴더 구조는 gh_list_files 또는 search_repo로 확인해.',
    '4. 브랜치(branch)를 따로 말하지 않으면 저장소 기본 브랜치에 커밋해.',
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
  global.CS.MAX_ROUNDS = MAX_ROUNDS;
  global.CS.MAX_AUTOFIX = MAX_AUTOFIX;
  global.CS.MAX_IMAGES = MAX_IMAGES;
  global.CS.IMAGE_MAX_SIDE = IMAGE_MAX_SIDE;
  global.CS.MAX_TOTAL_IMAGES = MAX_TOTAL_IMAGES;
  global.CS.VIDEO_FRAMES = VIDEO_FRAMES;
  global.CS.FRAME_MAX_SIDE = FRAME_MAX_SIDE;
  global.CS.PRICING = PRICING;
  global.CS.DEFAULT_SYSTEM_PROMPT = DEFAULT_SYSTEM_PROMPT;
})(window);
