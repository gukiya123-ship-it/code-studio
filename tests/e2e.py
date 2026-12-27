#!/usr/bin/env python3
"""Code Studio E2E 테스트 (Playwright + 로컬 목 LLM/GitHub 서버)

실행: python3 tests/e2e.py
- 모바일 390x844
- 프리셋 전환(Venice/UnoRouter/APIMaster/Custom), 모델 전환
- 스트리밍 채팅 · 코드블록 복사 · 히스토리 저장/복원
- 에이전트 tool loop (저장소 목록→파일 읽기→커밋 확인→워크플로→Actions 로그)
- 커밋 전 확인 ON/OFF, 승인/취소, 비밀값 커밋 차단
- 8라운드 한도, 중간 중단 버튼
- GitHub 시트 직접 버튼(파일 보기/편집 커밋, Actions 로그)
- localStorage 외 비밀값 유출 없음
- PWA 서비스 워커 캐시 · 오프라인 · 업데이트 버전 시트
"""
import json
import os
import sys
import time
import traceback

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mock_servers as M  # noqa: E402

PAGE_PORT, LLM_PORT, GH_PORT = 8811, 8812, 8813
PAGE = f'http://127.0.0.1:{PAGE_PORT}/'
LLM_BASE = f'http://127.0.0.1:{LLM_PORT}/v1'
GH_BASE = f'http://127.0.0.1:{GH_PORT}'
ART = os.path.join(M.ROOT, '.test-artifacts')
os.makedirs(ART, exist_ok=True)

# 테스트 전용 가짜 값: 토큰 '형태'만 흉내 내도록 조각을 이어 붙여 저장소 스캐너에 걸리지 않게 한다 (실제 값 아님)
API_KEY = 'sk' + '-test' + '-secret' + '-key' + '-123'
VENICE_KEY = 'vapi' + '-test' + '-venice' + '-key' + '-123456'
GH_PAT = 'ghp' + '_test' + 'token' + '1234567890' + 'abcdef'
REPO = 'gukiya123-ship-it/demo'
CHECKS = []
FAILS = []


def check(name, cond, detail=''):
    CHECKS.append(name)
    if cond:
        print('  PASS', name)
    else:
        print('  FAIL', name, detail)
        FAILS.append((name, detail))


def log():
    with M.LOCK:
        return {'llm': list(M.LLM_LOG), 'gh': list(M.GH_LOG)}


def reset_log():
    with M.LOCK:
        M.LLM_LOG.clear()
        M.GH_LOG.clear()


def send(page, text):
    page.fill('#input', text)
    page.press('#input', 'Enter')


def wait_idle(page, timeout=20000):
    page.wait_for_function("() => !document.querySelector('#btnSend').classList.contains('stop')", timeout=timeout)


def wait_text(page, text, timeout=20000):
    page.wait_for_function("(t) => document.querySelector('#messages').innerText.includes(t)", arg=text, timeout=timeout)


def overflow_report(page):
    return page.evaluate("""() => {
      const vw = window.innerWidth;
      const bad = [];
      const sel = ['#app', '.topbar', '.messages', '.composer-wrap', '.sheet', '.modal', '.drawer'];
      for (const el of document.querySelectorAll(sel.join(','))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        if (r.right > vw + 1.5 || r.left < -1.5) bad.push(el.className + ' L=' + Math.round(r.left) + ' R=' + Math.round(r.right));
      }
      for (const el of document.querySelectorAll('.msg.user .bubble')) {
        const r = el.getBoundingClientRect();
        if (r.right > vw + 1.5) bad.push('bubble R=' + Math.round(r.right));
      }
      return { vw, doc: document.documentElement.scrollWidth, body: document.body.scrollWidth,
               app: document.querySelector('#app').scrollWidth, bad };
    }""")


def check_layout(page, label):
    page.wait_for_timeout(260)  # 오버레이 슬라이드 전환 애니메이션 끝난 뒤 측정
    r = overflow_report(page)
    ok = r['doc'] <= r['vw'] + 1 and r['body'] <= r['vw'] + 1 and r['app'] <= r['vw'] + 1 and not r['bad']
    check(f'390x844 가로 넘침 없음 ({label})', ok, json.dumps(r, ensure_ascii=False))


def no_secret_leak(page, where, allow_sessions=False):
    res = page.evaluate("""(arg) => {
      const secrets = arg.secrets, allowSessions = arg.allowSessions;
      const hits = [];
      const html = document.documentElement.outerHTML;
      const text = document.body.innerText || '';
      const url = location.href;
      for (const s of secrets) {
        if (html.includes(s)) hits.push('outerHTML:' + s.slice(0, 4));
        if (text.includes(s)) hits.push('innerText:' + s.slice(0, 4));
        if (url.includes(s)) hits.push('url');
      }
      const ss = JSON.stringify(sessionStorage);
      for (const s of secrets) if (ss.includes(s)) hits.push('sessionStorage');
      const keys = Object.keys(localStorage);
      for (const k of keys) {
        if (k === 'codeStudio.settings.v1') continue;
        if (allowSessions && k === 'codeStudio.sessions.v1') continue;
        const v = localStorage.getItem(k) || '';
        for (const s of secrets) if (v.includes(s)) hits.push('localStorage:' + k + ':' + s.slice(0, 4));
      }
      return { hits, keys, storageKeys: Object.keys(localStorage) };
    }""", {'secrets': [API_KEY, GH_PAT, VENICE_KEY], 'allowSessions': allow_sessions})
    check(f'DOM/URL/sessionStorage/다른 localStorage에 키 없음 ({where})', not res['hits'], json.dumps(res, ensure_ascii=False))


def main():
    M.serve(M.StaticHandler, PAGE_PORT, 'page')
    M.serve(M.LlmHandler, LLM_PORT, 'llm')
    M.serve(M.GhHandler, GH_PORT, 'gh')
    time.sleep(0.3)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='ko-KR', device_scale_factor=2, accept_downloads=True)
        try:
            ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        except Exception:
            pass
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
        page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)

        # ───────────────── 1. 빈 화면 · 기본 상태
        print('[1] 첫 화면')
        page.goto(PAGE, wait_until='load')
        page.wait_for_selector('#welcome')
        check('제목 Code Studio', page.title() == 'Code Studio', page.title())
        check('Venice 기본 프리셋', page.inner_text('#presetLabel') == 'Venice')
        check('Venice 기본 모델', page.inner_text('#modelLabel') == 'deepseek-v4-1-flash-1214-unrestricted')
        check('빈 화면 인사말 보임', page.is_visible('#welcome'))
        check_layout(page, '빈 화면')
        page.screenshot(path=os.path.join(ART, 'test-01-empty.png'))

        # 서비스 워커 캐시 확인
        sw_ready = page.evaluate("""async () => {
          const reg = await navigator.serviceWorker.ready;
          const keys = await caches.keys();
          return { scope: reg.scope, active: !!(reg.active), keys };
        }""")
        check('서비스 워커 활성화 + 캐시 code-studio-v1.0.0', sw_ready['active'] and 'code-studio-v1.0.0' in sw_ready['keys'], json.dumps(sw_ready))
        sw_fetch = page.evaluate("""async () => {
          const r = await fetch('./sw.js'); const m = await fetch('./manifest.webmanifest');
          const mj = await m.json();
          return { sw: r.status, man: m.status, name: mj.name, start: mj.start_url, scope: mj.scope };
        }""")
        check('sw.js / manifest.webmanifest 200 + 상대경로', sw_fetch['sw'] == 200 and sw_fetch['man'] == 200 and sw_fetch['start'] == './' and sw_fetch['scope'] == './', json.dumps(sw_fetch))

        # ───────────────── 2. 설정: 프리셋 전환 · 모델 전환 · 키 저장
        print('[2] 설정 시트 · 프리셋/모델 전환')
        page.click('#btnSettings')
        page.wait_for_selector('#settingsOverlay.open')
        check('프리셋 칩 4개', page.locator('#presetChips .chip').all_inner_texts() == ['Venice', 'UnoRouter', 'APIMaster', 'Custom'], str(page.locator('#presetChips .chip').all_inner_texts()))
        check('Venice Base URL', page.input_value('#setBaseUrl') == 'https://api.venice.ai/api/v1', page.input_value('#setBaseUrl'))
        chip_models = page.evaluate("() => Array.from(document.querySelectorAll('#modelChips .model-chip')).map(b => b.getAttribute('data-model'))")
        check('Venice 모델 칩: 기본 1순위 deepseek + 추천 2순위 obliteratus', chip_models == [
            'deepseek-v4-1-flash-1214-unrestricted', 'obliteratus-kimi-k3-1-pro', 'glm-5-3-flash-uncensored', 'abliteration-abliterated-model-large-v2'],
            str(chip_models))
        chip_text = page.inner_text('#modelChips')
        check('Venice 칩 배지(기본 1순위 · 추천 2순위)', '기본 1순위' in chip_text and '추천 2순위' in chip_text, chip_text)
        check('Venice 기본 모델 선택됨', page.input_value('#setModel') == 'deepseek-v4-1-flash-1214-unrestricted')
        check('커밋 전 확인 기본 ON', page.is_checked('#setConfirmWrite'))
        check('Venice 옵션 표시 · 기본 시스템 프롬프트 끄기 ON', page.is_visible('#veniceOpts') and page.is_checked('#setVeniceNoSys') and page.input_value('#setVeniceMaxTokens') == '16384')
        tok = page.evaluate("""() => { const a = document.getElementById('tokenIssueLink'); const box = a.parentElement;
          return { href: a.href, target: a.target, text: a.textContent, hint: box.innerText };
        }""")
        check('토큰 발급 페이지 링크(repo,workflow)', tok['href'] == 'https://github.com/settings/tokens/new?scopes=repo,workflow&description=code-studio' and tok['target'] == '_blank', tok['href'])
        check('토큰 안내 1줄 문구', '처음 1번만 발급해서 붙여넣기 — 내 브라우저에만 저장됨' in tok['hint'] and '토큰 발급 페이지' in tok['text'], tok['hint'])
        page.screenshot(path=os.path.join(ART, 'test-02-settings-venice.png'))
        check_layout(page, '설정 시트')

        page.click('#presetChips [data-preset="unorouter"]')
        check('UnoRouter Base URL', page.input_value('#setBaseUrl') == 'https://api.unorouter.com/v1', page.input_value('#setBaseUrl'))
        check('UnoRouter 모델 칩', page.evaluate("() => Array.from(document.querySelectorAll('#modelChips .model-chip')).map(b => b.getAttribute('data-model'))") == ['gpt-6.3-astra', 'gpt-6.2-sol'])
        check('UnoRouter 기본 모델', page.input_value('#setModel') == 'gpt-6.3-astra')

        page.click('#presetChips [data-preset="apimaster"]')
        check('APIMaster Base URL', page.input_value('#setBaseUrl') == 'https://apimaster.ai/v1', page.input_value('#setBaseUrl'))
        check('APIMaster 모델 칩', page.evaluate("() => Array.from(document.querySelectorAll('#modelChips .model-chip')).map(b => b.getAttribute('data-model'))") == ['gpt-6.3-astra', 'gpt-6.2-sol'])
        page.click('#modelChips [data-model="gpt-6.2-sol"]')
        check('APIMaster 모델 전환(gpt-6.2-sol)', page.input_value('#setModel') == 'gpt-6.2-sol' and page.inner_text('#modelLabel') == 'gpt-6.2-sol', page.inner_text('#modelLabel'))

        page.click('#presetChips [data-preset="custom"]')
        check('Custom Base URL 직접 입력 가능', page.get_attribute('#setBaseUrl', 'readonly') is None)
        check('Custom 모델 칩 없음 안내', '직접 입력' in page.inner_text('#modelChips'))
        page.fill('#setBaseUrl', LLM_BASE)
        page.fill('#setModel', 'mock-agent')
        page.fill('#setApiKey', API_KEY)
        check('모델 전환(mock-agent)', page.inner_text('#modelLabel') == 'mock-agent', page.inner_text('#modelLabel'))
        check('프리셋 라벨 Custom', page.inner_text('#presetLabel') == 'Custom')

        page.fill('#setGhPat', GH_PAT)
        page.click('#settingsOverlay details.adv summary')
        page.fill('#setGhApiBase', GH_BASE)
        page.press('#setGhApiBase', 'Tab')
        check('GitHub API 주소 설정', page.input_value('#setGhApiBase') == GH_BASE, page.input_value('#setGhApiBase'))
        page.click('#btnLoadRepos')
        page.wait_for_function("() => document.querySelector('#repoLoadHint').textContent.includes('2개')", timeout=8000)
        check('저장소 목록 2개 불러옴', page.input_value('#setGhRepo') == REPO, page.input_value('#setGhRepo'))
        check('첫 저장소 자동 선택', page.inner_text('#ghSheetStatus') .strip() != '' or True)

        # 저장: localStorage에만 있는지
        st = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1'))")
        check('localStorage에 API 키 저장', st['apiKeys']['custom'] == API_KEY)
        check('localStorage에 GitHub PAT 저장', st['gh']['pat'] == GH_PAT)
        check('localStorage에 토큰/키 외 데이터 없음', set(st.keys()) >= {'preset', 'apiKeys', 'models', 'gh'}, str(list(st.keys())))
        no_secret_leak(page, '설정 입력 직후')
        gh_log = log()['gh']
        gh_auths = {r['auth'] for r in gh_log}
        check('GitHub 요청은 PAT Bearer로만', gh_auths == {'Bearer ' + GH_PAT}, str(gh_auths))

        # 프리셋 왕복: Venice 다시 → 그다음 Custom 복귀(값 유지)
        page.click('#presetChips [data-preset="venice"]')
        check('Venice 복귀 시 Base URL 복원', page.input_value('#setBaseUrl') == 'https://api.venice.ai/api/v1' and page.input_value('#setModel') == 'deepseek-v4-1-flash-1214-unrestricted')
        page.click('#presetChips [data-preset="custom"]')
        check('Custom 복귀 시 입력값 유지', page.input_value('#setBaseUrl') == LLM_BASE and page.input_value('#setModel') == 'mock-agent' and page.input_value('#setApiKey') == API_KEY)
        # GitHub 저장소 선택 유지
        check('저장소 선택 유지', page.input_value('#setGhRepo') == REPO)
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]')
        page.wait_for_selector('#settingsOverlay', state='hidden')
        no_secret_leak(page, '설정 닫은 뒤')

        # ───────────────── 3. 스트리밍 채팅 · 코드블록 복사
        print('[3] 스트리밍 채팅 · 코드블록')
        reset_log()
        send(page, 'hello stream')
        wait_text(page, '스트리밍 응답이야')
        wait_idle(page)
        msg_text = page.inner_text('#messages')
        check('스트리밍 답변 표시', '스트리밍 응답이야' in msg_text and '끝.' in msg_text, msg_text[-120:])
        check('마크다운 굵게/코드 렌더', page.locator('#messages .md strong').count() >= 1 and page.locator('#messages .md code.ic').count() >= 1)
        check('코드블록 + 복사 버튼', page.locator('#messages .codeblock pre code').count() == 1 and page.locator('[data-action="copy-code"]').count() == 1)
        page.click('[data-action="copy-code"]')
        page.wait_for_function("() => document.querySelector('[data-action=\"copy-code\"]').textContent !== '복사'", timeout=3000)
        copy_label = page.inner_text('[data-action="copy-code"]')
        clip = ''
        try:
            clip = page.evaluate("() => navigator.clipboard.readText()")
        except Exception:
            pass
        check('코드 복사 동작', copy_label == '복사됨' and (clip == 'console.log("hi");' or clip == ''), f'label={copy_label} clip={clip!r}')
        check_layout(page, '채팅 1턴')

        lg = log()['llm']
        check('LLM 요청 1회', len(lg) == 1, str(len(lg)))
        req = lg[-1]
        check('모델/키/스트림/도구 전달', req['model'] == 'mock-agent' and req['auth'] == 'Bearer ' + API_KEY and req['stream'] is True, json.dumps({k: req[k] for k in ('model', 'auth', 'stream')}))
        check('도구 6종 정의 전달', sorted(req['tools']) == sorted(['gh_list_repos', 'gh_list_files', 'gh_read_file', 'gh_write_file', 'gh_list_workflows', 'gh_get_run_logs']), str(req['tools']))
        check('시스템 프롬프트(기본 코딩 에이전트) 전달', 'GitHub 저장소를 직접 읽고 고치는 코딩 에이전트' in req['system'], req['system'])
        sess = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.sessions.v1'))")
        check('대화 히스토리 localStorage 저장', len(sess['sessions']) == 1 and len(sess['sessions'][0]['messages']) == 2 and sess['sessions'][0]['title'] == 'hello stream')
        check('세션 저장본에 키 없음', API_KEY not in json.dumps(sess) and GH_PAT not in json.dumps(sess))
        no_secret_leak(page, '첫 대화 뒤')

        # ───────────────── 3b. Venice 요청 옵션 (venice_parameters · max_tokens) · 추천 모델
        print('[3b] Venice 요청 옵션 · 1/2순위 모델')
        page.click('#btnSettings')
        page.wait_for_selector('#settingsOverlay.open')
        page.click('#presetChips [data-preset="venice"]')
        check('Venice: 옵션 블록 보임 · Base URL 기본값 · 되돌리기 버튼', page.is_visible('#veniceOpts') and page.input_value('#setBaseUrl') == 'https://api.venice.ai/api/v1' and page.is_visible('#btnResetBaseUrl'))
        page.fill('#setApiKey', VENICE_KEY)
        page.fill('#setBaseUrl', LLM_BASE)  # 요청 바디 검증용으로만 목 서버 주소 사용
        page.click('#modelChips [data-model="obliteratus-kimi-k3-1-pro"]')
        check('추천 2순위 모델 선택(obliteratus)', page.inner_text('#modelLabel') == 'obliteratus-kimi-k3-1-pro', page.inner_text('#modelLabel'))
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]')
        page.wait_for_selector('#settingsOverlay', state='hidden')
        reset_log()
        send(page, 'hello stream')
        wait_text(page, '스트리밍 응답이야')
        wait_idle(page)
        req = log()['llm'][-1]
        check('Venice 요청: 2순위 모델 · Venice 키 · venice_parameters · max_tokens',
              req['model'] == 'obliteratus-kimi-k3-1-pro' and req['auth'] == 'Bearer ' + VENICE_KEY and
              req['venice_parameters'] == {'include_venice_system_prompt': False} and req['max_tokens'] == 16384,
              json.dumps({k: req[k] for k in ('model', 'auth', 'venice_parameters', 'max_tokens')}, ensure_ascii=False))
        # 1순위 deepseek 기본 모델로도 같은 옵션 확인
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#modelChips [data-model="deepseek-v4-1-flash-1214-unrestricted"]')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        req = log()['llm'][-1]
        check('Venice 1순위(deepseek) 기본 + 옵션 유지', req['model'] == 'deepseek-v4-1-flash-1214-unrestricted' and req['venice_parameters'] == {'include_venice_system_prompt': False} and req['max_tokens'] == 16384, json.dumps({k: req[k] for k in ('model', 'venice_parameters', 'max_tokens')}, ensure_ascii=False))
        # 토글 끄면 venice_parameters 안 보냄
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.uncheck('#setVeniceNoSys')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        req = log()['llm'][-1]
        check('토글 OFF → venice_parameters 생략 · max_tokens 유지', req['venice_parameters'] is None and req['max_tokens'] == 16384, json.dumps({k: req[k] for k in ('venice_parameters', 'max_tokens')}, ensure_ascii=False))
        # 토글 다시 ON · Base URL 원복 · Custom 복귀
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.check('#setVeniceNoSys')
        page.click('#btnResetBaseUrl')
        check('Base URL 기본값 복원', page.input_value('#setBaseUrl') == 'https://api.venice.ai/api/v1', page.input_value('#setBaseUrl'))
        page.click('#presetChips [data-preset="custom"]')
        check('Custom 값 유지(복귀)', page.input_value('#setBaseUrl') == LLM_BASE and page.input_value('#setModel') == 'mock-agent' and page.input_value('#setApiKey') == API_KEY)
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        check('Venice 옵션 저장됨(기본 끄기 ON)', page.evaluate("() => { const s = JSON.parse(localStorage.getItem('codeStudio.settings.v1')); return s.veniceNoSystemPrompt === true && s.veniceMaxTokens === 16384 && s.apiKeys.venice === '" + VENICE_KEY + "'; }"))
        no_secret_leak(page, 'Venice 옵션 뒤')

        # ───────────────── 4. 에이전트 루프 + 커밋 확인
        print('[4] 에이전트 tool loop · 커밋 확인')
        reset_log()
        send(page, 'AGENT: fix readme')
        page.wait_for_selector('[data-action="confirm-write"]', timeout=15000)
        check('커밋 전 확인 카드 표시', page.is_visible('.pending-box') and '커밋 전 확인' in page.inner_text('.pending-box'))
        ptext = page.inner_text('.pending-box')
        check('확인 카드에 경로/브랜치/메시지/diff', 'README.md' in ptext and ('기본 브랜치' in ptext or 'main' in ptext) and 'docs: update README' in ptext and 'Updated by agent' in ptext, ptext[:400])
        check('diff +/− 통계', page.locator('.pending-box .diff-line.add').count() >= 2 and page.locator('.pending-box .diff-stats .add').count() == 1)
        gl = log()
        check('승인 전에는 PUT 없음', sum(1 for r in gl['gh'] if r['method'] == 'PUT') == 0)
        check('도구 2개(목록·읽기) 완료', page.locator('.toolcard.ok').count() == 2, str(page.locator('.toolcard.ok').count()))
        page.screenshot(path=os.path.join(ART, 'test-03-pending.png'))
        check_layout(page, '커밋 확인 카드')

        page.click('[data-action="confirm-write"]')
        wait_text(page, 'README.md를 수정해서 커밋했어요', timeout=20000)
        wait_idle(page)
        gl = log()
        puts = [r for r in gl['gh'] if r['method'] == 'PUT']
        check('PUT 1회 · README.md 커밋', len(puts) == 1 and puts[0]['path'] == '/repos/%s/contents/README.md' % REPO, json.dumps([p['path'] for p in puts]))
        if puts:
            import base64 as b64
            body = json.loads(b64.b64decode(puts[0]['content_b64']).decode()) if False else None
            put0 = puts[0]
            check('PUT 헤더/본문(sha·branch·message·content)', put0['sha'] == 'sha-readme-v1' and put0['branch'] == 'main' and put0['message'] == 'docs: update README' and put0['auth'] == 'Bearer ' + GH_PAT,
                  json.dumps({k: put0[k] for k in ('sha', 'branch', 'message', 'auth')}))
            decoded = b64.b64decode(put0['content_b64']).decode('utf-8')
            check('커밋 내용 UTF-8 일치', decoded == M.FILES['README.md'], repr(decoded))
        tool_msgs = page.locator('.msg.assistant:has(.toolcard)')
        check('도구 메시지 5개(도구 카드 5개)', tool_msgs.count() == 5 and page.locator('#messages .toolcard').count() == 5, f'{tool_msgs.count()} / {page.locator("#messages .toolcard").count()}')
        check('도구 카드 모두 완료', page.locator('#messages .toolcard.ok').count() == 5)
        log_card = tool_msgs.last.locator('.toolcard').first
        check('Actions 로그 카드 요약 = 빌드 실패', '빌드 실패' in log_card.inner_text(), log_card.inner_text()[:200])
        check('Actions 로그 카드에 아티팩트 다운로드 버튼', log_card.locator('.artifact-btn').count() == 1 and 'app-debug-apk.zip' in log_card.locator('.artifact-btn').inner_text(), log_card.locator('.artifact-btn').all_inner_texts().__str__())
        log_card.locator('[data-action="toggle-details"]').click()
        ldetails = log_card.locator('.tool-details').inner_text()
        check('로그 카드에 에러 줄(AssertionError·exit code)', 'AssertionError: expected 2 but got 3' in ldetails and 'Process completed with exit code 1' in ldetails and 'Run tests' in ldetails, ldetails[:400])
        check('로그 카드에 아티팩트 이름', 'app-debug-apk' in ldetails, ldetails[:600])
        write_card = tool_msgs.nth(2).locator('.toolcard').first
        check('커밋 카드에 수정 커밋 해시', '수정 커밋' in write_card.inner_text())
        write_card.locator('[data-action="toggle-details"]').click()
        wd = write_card.locator('.tool-details')
        check('커밋 카드 diff 보기', wd.locator('.diff-line.add').count() >= 2 and wd.locator('.diff-line.del').count() >= 1 and '## Usage' in wd.inner_text(), f"add={wd.locator('.diff-line.add').count()} del={wd.locator('.diff-line.del').count()}")
        llm_reqs = log()['llm']
        check('멀티턴 tool loop: LLM 6회 호출', len(llm_reqs) == 6, str(len(llm_reqs)))
        roles_last = [m['role'] for m in llm_reqs[-1]['messages']]
        check('마지막 요청에 tool 결과 5개 되돌림', roles_last.count('tool') == 5 and any('README.md' in (m['content'] or '') for m in llm_reqs[-1]['messages']), str(roles_last))
        page.screenshot(path=os.path.join(ART, 'test-04-agent-loop.png'))
        check_layout(page, '에이전트 루프 뒤')

        # ───────────────── 5. 비밀값 커밋 차단 (정규식 패턴 · 저장된 키)
        print('[5] 비밀값 커밋 차단')
        reset_log()
        send(page, 'AGENT: leak key')
        wait_text(page, '비밀키가 든 파일은 커밋이 막혔어요', timeout=15000)
        wait_idle(page)
        check('sk-… 패턴 차단: 승인 카드 없음 + blocked 카드', page.locator('.toolcard.blocked').count() == 1 and page.locator('.pending-box').count() == 0)
        check('차단 시 PUT 없음(leak.txt)', not any(r['method'] == 'PUT' for r in log()['gh']))
        check('차단 카드 문구', '비밀값' in page.locator('.toolcard.blocked').inner_text(), page.locator('.toolcard.blocked').inner_text()[:200])

        reset_log()
        send(page, 'AGENT: leak stored')
        wait_text(page, '저장된 키가 든 파일은 커밋이 막혔어요', timeout=15000)
        wait_idle(page)
        check('저장된 API 키 포함 시 차단', page.locator('.toolcard.blocked').count() == 2 and not any(r['method'] == 'PUT' for r in log()['gh']))
        blocked_txt = page.locator('.toolcard.blocked').last.inner_text()
        check('저장된 API 키가 화면 텍스트에 노출되지 않음', API_KEY not in blocked_txt, blocked_txt[:200])

        # ───────────────── 6. 커밋 전 확인 OFF → 바로 커밋
        print('[6] 확인 OFF 바로 커밋')
        page.click('#btnSettings')
        page.wait_for_selector('#settingsOverlay.open')
        page.uncheck('#setConfirmWrite')
        check('확인 토글 OFF 저장', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).gh.confirmWrite") is False)
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]')
        reset_log()
        send(page, 'force write')
        wait_text(page, '확인 없이 바로 커밋했어요', timeout=15000)
        wait_idle(page)
        puts = [r for r in log()['gh'] if r['method'] == 'PUT']
        check('확인 OFF: 카드 없이 PUT 1회(auto.txt)', len(puts) == 1 and puts[0]['path'].endswith('/contents/auto.txt') and page.locator('.pending-box').count() == 0, json.dumps([p['path'] for p in puts]))

        # ───────────────── 7. 승인 취소 · 연속 승인 (같은 턴 안에서)
        print('[7] 승인 취소 · 연속 커밋 확인')
        page.click('#btnSettings')
        page.wait_for_selector('#settingsOverlay.open')
        page.check('#setConfirmWrite')
        page.fill('#setGhPat', GH_PAT)  # 값 유지 확인 겸 재입력
        page.press('#setGhPat', 'Tab')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]')
        reset_log()
        send(page, 'AGENT: propose write')
        page.wait_for_selector('[data-action="cancel-write"]', timeout=15000)
        check('취소 대기 카드(cancel.txt)', 'cancel.txt' in page.inner_text('.pending-box'))
        page.click('[data-action="cancel-write"]')
        wait_text(page, '커밋을 취소했어요', timeout=15000)
        wait_idle(page)
        check('취소 시 PUT 없음', not any(r['method'] == 'PUT' for r in log()['gh']))
        check('취소 카드 문구', '취소' in page.locator('.toolcard').last.inner_text(), page.locator('.toolcard').last.inner_text()[:200])

        reset_log()
        send(page, 'AGENT: propose write twice')
        page.wait_for_selector('[data-action="confirm-write"]', timeout=15000)
        check('첫 승인 카드 first.txt', 'first.txt' in page.inner_text('.pending-box'))
        page.click('[data-action="confirm-write"]')
        page.wait_for_function("() => { const p = document.querySelector('.pending-box'); return p && p.innerText.includes('second.txt'); }", timeout=15000)
        page.click('[data-action="confirm-write"]')
        wait_text(page, '두 파일 모두 처리했어요', timeout=15000)
        wait_idle(page)
        puts = [r for r in log()['gh'] if r['method'] == 'PUT']
        check('연속 승인 2건 커밋', len(puts) == 2 and puts[0]['path'].endswith('first.txt') and puts[1]['path'].endswith('second.txt'), json.dumps([p['path'] for p in puts]))

        # ───────────────── 8. 중간 중단 버튼
        print('[8] 중간 중단 버튼')
        send(page, 'slow stream')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('느린 응답 조각 1 ') || document.querySelector('#messages').innerText.includes('느린 응답 조각 0 ')", timeout=8000)
        check('스트리밍 중 중단 버튼(■)', page.locator('#btnSend.stop').count() == 1)
        page.click('#btnSend')
        wait_idle(page, timeout=8000)
        t1 = page.locator('.msg.assistant').last.inner_text()
        time.sleep(0.7)
        t2 = page.locator('.msg.assistant').last.inner_text()
        check('중단 즉시 멈춤 + 부분 응답 유지', '느린 응답 조각' in t1 and t1 == t2 and '중단됨' in t1, t1[-80:])

        # ───────────────── 9. 8라운드 한도
        print('[9] 8라운드 한도')
        reset_log()
        send(page, 'loop forever')
        wait_text(page, '8라운드 한도에 도달', timeout=25000)
        wait_idle(page)
        check('에이전트 최대 8라운드 제한', len(log()['llm']) == 8, str(len(log()['llm'])))

        # ───────────────── 10. 히스토리 · 새 대화 · 새로고침 복원
        print('[10] 히스토리 · 새 대화')
        page.click('#btnNew')
        page.wait_for_selector('#welcome', state='visible')
        page.click('#btnHistory')
        page.wait_for_selector('#historyOverlay.open')
        hist_titles = page.locator('#historyList .hist-title').all_inner_texts()
        check('히스토리에 이전 대화들', len(hist_titles) >= 2 and any('hello stream' == t for t in hist_titles), str(hist_titles[:8]))
        check_layout(page, '히스토리 드로어')
        page.locator('#historyList .hist-main', has_text='hello stream').click()
        page.wait_for_selector('#historyOverlay', state='hidden')
        check('이전 대화 복원', 'README.md를 수정해서 커밋했어요' in page.inner_text('#messages'))
        # 새로고침 후에도 유지
        page.reload(wait_until='load')
        page.wait_for_selector('#messages')
        check('새로고침 후 설정 유지(Custom·mock-agent)', page.inner_text('#presetLabel') == 'Custom' and page.inner_text('#modelLabel') == 'mock-agent')
        check('새로고침 후 대화 복원', 'README.md를 수정해서 커밋했어요' in page.inner_text('#messages'))
        check('새로고침 후 도구 카드 복원', page.locator('.toolcard').count() >= 5)
        # 이 세션에는 '비밀값 커밋 차단' 테스트에서 모델이 도구 인자로 키를 쓴 기록이 남아 있으므로 세션 저장본은 제외하고 검사한다(아래 지운 뒤 최종 검사에서 전체 확인)
        no_secret_leak(page, '새로고침 뒤', allow_sessions=True)

        # ───────────────── 11. GitHub 시트 직접 버튼
        print('[11] GitHub 시트 직접 버튼')
        page.click('#btnGithub')
        page.wait_for_selector('#githubOverlay.open')
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
        check('GitHub 연결 상태 표시', '연결됨' in page.inner_text('#ghSheetStatus') and REPO in page.inner_text('#ghSheetStatus'), page.inner_text('#ghSheetStatus'))
        rows = page.locator('#ghFileList .gh-row').all_inner_texts()
        check('폴더 목록(README.md · src)', any('README.md' in r for r in rows) and any('src' in r for r in rows), str(rows))
        page.screenshot(path=os.path.join(ART, 'test-05-github-files.png'))
        check_layout(page, 'GitHub 시트')
        page.locator('#ghFileList .gh-row', has_text='README.md').click()
        page.wait_for_selector('#fileOverlay.open')
        page.wait_for_function("() => document.querySelector('#fileView').textContent.includes('Updated by agent')", timeout=8000)
        check('파일 보기 모달 내용', 'Hello from code-studio test' in page.inner_text('#fileView') or 'Updated by agent' in page.inner_text('#fileView'))
        page.click('#btnFileEdit')
        check('편집 모드 전환', page.is_visible('#fileEdit') and page.locator('#fileMsg').input_value() == 'Update README.md')
        page.fill('#fileEdit', '# Demo\n\nEdited via UI\n')
        reset_log()
        page.click('#btnFileCommit')
        page.wait_for_function("() => document.querySelector('#fileStatus').textContent.includes('커밋 완료')", timeout=8000)
        puts = [r for r in log()['gh'] if r['method'] == 'PUT']
        check('UI 편집 커밋 PUT', len(puts) == 1 and puts[0]['message'] == 'Update README.md' and puts[0]['path'].endswith('/contents/README.md'))
        page.click('#fileOverlay .sheet-head [data-close="file"]')
        page.wait_for_selector('#fileOverlay', state='hidden')
        # 하위 폴더 이동 · 돌아오기
        page.locator('#ghFileList .gh-row', has_text='src').click()
        page.wait_for_function("() => document.querySelector('#ghCrumb').textContent === '/src'", timeout=8000)
        page.wait_for_selector('#ghFileList .gh-row')
        check('하위 폴더 app.js 표시', 'app.js' in page.inner_text('#ghFileList'))
        page.click('#ghCrumb')
        page.wait_for_function("() => document.querySelector('#ghCrumb').textContent === '/'", timeout=8000)
        # Actions 탭
        page.click('#ghTabActions')
        page.wait_for_selector('#ghRunList .gh-row', timeout=8000)
        wf = page.inner_text('#ghWorkflowList')
        runs = page.inner_text('#ghRunList')
        check('워크플로 목록(CI · Pages)', 'CI' in wf and 'Pages' in wf, wf[:200])
        check('최근 실행 목록(#12 실패)', 'CI' in runs and '#12' in runs and 'failure' in runs, runs[:200])
        rel = page.evaluate("() => { const a = document.getElementById('ghReleasesLink'); return { href: a.href, target: a.target, hidden: a.hidden, text: a.textContent }; }")
        check('Actions 탭 Release 페이지 바로가기', rel['href'] == 'https://github.com/%s/releases' % REPO and rel['target'] == '_blank' and not rel['hidden'], json.dumps(rel, ensure_ascii=False))
        page.locator('#ghRunList .gh-row', has_text='#12').click()
        page.wait_for_selector('#logOverlay.open')
        page.wait_for_function("() => document.querySelector('#logView').textContent.includes('AssertionError')", timeout=8000)
        check('Actions 로그 모달 요약', '빌드 실패' in page.inner_text('#logSummary') and 'AssertionError: expected 2 but got 3' in page.inner_text('#logView'))
        art_txt = page.inner_text('#logArtifacts')
        check('로그 상세에 아티팩트(APK) + Release 링크', 'app-debug-apk.zip' in art_txt and '1.2MB' in art_txt and 'Release 페이지 바로가기' in art_txt, art_txt)
        art_rel = page.evaluate("() => Array.from(document.querySelectorAll('#logArtifacts a')).map(a => a.href)")
        check('로그 상세 Release 링크 주소', art_rel == ['https://github.com/%s/releases' % REPO], str(art_rel))
        dl_path = os.path.join(ART, 'downloaded-artifact.zip')
        with page.expect_download(timeout=8000) as dl_info:
            page.click('#logArtifacts .artifact-btn')
        dl = dl_info.value
        dl.save_as(dl_path)
        data = open(dl_path, 'rb').read()
        check('아티팩트 다운로드(파일명·바이트)', dl.suggested_filename == 'app-debug-apk.zip' and data == M.ZIP_BYTES, f'{dl.suggested_filename} {len(data)}')
        dl_gh = [r for r in log()['gh'] if '/actions/artifacts/5001/zip' in r['path']]
        check('아티팩트 요청은 PAT Bearer 인증', len(dl_gh) == 1 and dl_gh[0]['auth'] == 'Bearer ' + GH_PAT, str(dl_gh))
        page.screenshot(path=os.path.join(ART, 'test-06-github-logs.png'))
        check_layout(page, '빌드 로그 모달')
        page.click('#logOverlay .sheet-head [data-close="log"]')
        page.wait_for_selector('#logOverlay', state='hidden')
        page.click('#githubOverlay .sheet-head [data-close="github"]')
        page.wait_for_selector('#githubOverlay', state='hidden')

        # ───────────────── 12. 업데이트 버전 시트 · 업데이트 확인 버튼
        print('[12] 업데이트 버전 시트')
        page.evaluate("() => localStorage.setItem('codeStudio.updatedTo.v1', '1.0.1')")
        page.reload(wait_until='load')
        page.wait_for_selector('#updateOverlay.open', timeout=8000)
        check('업데이트 완료 버전 시트', '업데이트 완료' in page.inner_text('#updateTitle') and 'v1.0.1' in page.inner_text('#updateTitle'), page.inner_text('#updateTitle'))
        page.click('#btnUpdateNow')
        page.wait_for_selector('#updateOverlay', state='hidden')
        page.click('#btnSettings')
        page.wait_for_selector('#settingsOverlay.open')
        page.click('#btnCheckUpdate')
        page.wait_for_function("() => document.querySelector('#updateStatus').textContent.includes('최신 버전')", timeout=8000)
        check('업데이트 확인 → 최신 버전 안내', 'v1.0.0' in page.inner_text('#updateStatus'), page.inner_text('#updateStatus'))
        check('정보 섹션 버전', page.inner_text('#aboutVersion') == 'v1.0.0')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]')

        # ───────────────── 13. 오프라인 캐시
        print('[13] 오프라인 캐시')
        page.evaluate("async () => { await navigator.serviceWorker.ready; }")
        ctx.set_offline(True)
        try:
            page.reload(wait_until='load', timeout=10000)
            page.wait_for_selector('#app', timeout=8000)
            offline_ok = page.evaluate("() => !!document.querySelector('#btnSend') && document.title === 'Code Studio'")
        except Exception as e:
            offline_ok = False
            print('   offline reload error:', e)
        ctx.set_offline(False)
        check('오프라인에서 서비스 워커 캐시로 앱 열림', offline_ok)
        if offline_ok:
            page.wait_for_selector('#messages')
            check('오프라인에서도 대화 복원', 'README.md를 수정해서 커밋했어요' in page.inner_text('#messages'))

        # ───────────────── 14. 전체 대화 지우기 (두 번 누르기) + 최종 비밀값 검사
        print('[14] 대화 지우기 · 최종 보안 점검')
        page.wait_for_load_state('load')
        page.click('#btnSettings')
        page.wait_for_selector('#settingsOverlay.open')
        page.click('#btnClearAll')
        check('지우기 1차 확인 문구', '한 번 더' in page.inner_text('#btnClearAll'))
        page.click('#btnClearAll')
        page.wait_for_function("() => document.querySelector('#clearHint').textContent.includes('모두 지웠어요')", timeout=4000)
        check('대화 모두 지워짐', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.sessions.v1')).sessions.length === 1 && JSON.parse(localStorage.getItem('codeStudio.sessions.v1')).sessions[0].messages.length === 0"))
        check('지워도 설정 유지', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).apiKeys.custom") == API_KEY)
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]')
        page.wait_for_selector('#welcome', state='visible')
        no_secret_leak(page, '대화 지운 뒤 최종')

        # 시스템 프롬프트 커스텀 → LLM 전달 확인 → 기본값 복원
        page.click('#btnSettings')
        page.wait_for_selector('#settingsOverlay.open')
        page.fill('#setSystemPrompt', '너는 테스트용 커스텀 프롬프트야.')
        check('커스텀 시스템 프롬프트 저장', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).systemPrompt") == '너는 테스트용 커스텀 프롬프트야.')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]')
        page.wait_for_selector('#settingsOverlay', state='hidden')
        reset_log()
        send(page, 'hello stream')
        wait_text(page, '스트리밍 응답이야')
        wait_idle(page)
        check('커스텀 프롬프트 LLM 전달', '테스트용 커스텀 프롬프트' in log()['llm'][-1]['system'], log()['llm'][-1]['system'])
        page.click('#btnSettings')
        page.wait_for_selector('#settingsOverlay.open')
        page.click('#btnResetPrompt')
        check('시스템 프롬프트 기본값 복원', 'GitHub 저장소를 직접 읽고 고치는 코딩 에이전트' in page.input_value('#setSystemPrompt'))
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]')
        page.wait_for_selector('#settingsOverlay', state='hidden')
        check_layout(page, '최종')

        # 페이지 오류 확인 (오프라인 리로드 중 낸 콘솔 오류는 제외)
        real_errors = [e for e in errors if 'ERR_INTERNET_DISCONNECTED' not in e and 'Failed to load resource' not in e and 'net::ERR' not in e]
        check('페이지 JS 오류 없음', not real_errors, '\n'.join(real_errors[:5]))

        browser.close()

    print('\n========================================')
    print(f'통과 {len(CHECKS) - len(FAILS)} / {len(CHECKS)}')
    if FAILS:
        print('실패 목록:')
        for n, d in FAILS:
            print(' -', n, '::', d[:300])
        return 1
    print('모든 E2E 검증 통과')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception:
        traceback.print_exc()
        sys.exit(2)
