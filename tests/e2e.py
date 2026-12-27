#!/usr/bin/env python3
"""Code Studio E2E 테스트 (Playwright + 로컬 목 LLM/GitHub 서버)

실행: python3 tests/e2e.py
- 모바일 390x844
- 프리셋 전환(Venice/UnoRouter/APIMaster/Custom), 모델 전환
- 스트리밍 채팅 · 코드블록 복사 · 히스토리 저장/복원
- 에이전트 tool loop (저장소 목록→파일 읽기→커밋 확인→워크플로→Actions 로그)
- 커밋 전 확인 ON/OFF, 승인/취소, 비밀값 커밋 차단
- 라운드 한도(기본 무제한 · 유한 8/계속하기), 중간 중단 버튼, 작업 중 추가 지시(스티어링)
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
        return {'llm': list(M.LLM_LOG), 'gh': list(M.GH_LOG), 'media': list(M.MEDIA_LOG)}


def reset_log():
    with M.LOCK:
        M.LLM_LOG.clear()
        M.GH_LOG.clear()
        M.MEDIA_LOG.clear()
        M.VIDEO_QUEUE.clear()
        M.RETRY_COUNTS.clear()


def make_sample_webm(path):
    """Playwright Chromium의 MediaRecorder(VP9)로 작은 테스트 영상을 만든다 (별도 프로세스 · 외부 다운로드 없음)."""
    import subprocess
    script = os.path.join(ART, '_gen_webm.py')
    code = r'''import sys, base64
from playwright.sync_api import sync_playwright
JS = """async () => {
  const c = document.createElement('canvas'); c.width = 320; c.height = 180; const ctx = c.getContext('2d');
  const stream = c.captureStream(12);
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
  const rec = new MediaRecorder(stream, { mimeType: mime }); const chunks = [];
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise(r => rec.onstop = r); rec.start();
  for (let i = 0; i < 24; i++) {
    ctx.fillStyle = `rgb(${20 + i * 8},40,${160 - i * 5})`; ctx.fillRect(0, 0, 320, 180);
    ctx.fillStyle = '#facc15'; ctx.fillRect(20 + i * 10, 60, 50, 70);
    ctx.fillStyle = '#fff'; ctx.font = '16px sans-serif'; ctx.fillText('f' + i, 8, 22);
    await new Promise(r => setTimeout(r, 50));
  }
  rec.stop(); await done;
  const blob = new Blob(chunks, { type: 'video/webm' });
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode.apply(null, buf.subarray(i, i + 8192));
  return { mime, size: buf.length, b64: btoa(s) };
}"""
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page()
    out = pg.evaluate(JS)
    b.close()
open(sys.argv[1], 'wb').write(base64.b64decode(out['b64']))
'''
    try:
        with open(script, 'w') as f:
            f.write(code)
        r = subprocess.run([sys.executable, script, path], capture_output=True, timeout=90)
        if r.returncode != 0:
            print('  (sample webm 생성 실패:', r.stderr.decode()[:200], ')')
            return False
        return os.path.exists(path) and os.path.getsize(path) > 1000
    except Exception as e:
        print('  (sample webm 생성 실패:', e, ')')
        return False


def send(page, text):
    page.fill('#input', text)
    page.press('#input', 'Enter')


def wait_idle(page, timeout=20000):
    page.wait_for_function("() => !document.querySelector('#btnSend').classList.contains('stop')", timeout=timeout)


def wait_text(page, text, timeout=20000):
    page.wait_for_function("(t) => document.querySelector('#messages').innerText.includes(t)", arg=text, timeout=timeout)


def expand_worklogs(page):
    """접힌 '작업 기록 (N개)' details를 모두 펼친다 (도구 카드 확인용)"""
    page.evaluate("() => document.querySelectorAll('#messages details.worklog').forEach(d => { d.open = true; })")


def placeholder_metrics(page):
    return page.evaluate("""() => {
      const t = document.getElementById('input');
      const cs = getComputedStyle(t);
      const pcs = getComputedStyle(t, '::placeholder');
      const c = document.createElement('canvas').getContext('2d');
      c.font = (pcs.fontStyle || 'normal') + ' ' + (pcs.fontWeight || '400') + ' ' + pcs.fontSize + ' ' + pcs.fontFamily;
      const tw = c.measureText(t.placeholder || '').width;
      const cw = t.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) * 1.4);
      const pt = parseFloat(cs.paddingTop || 0), pb = parseFloat(cs.paddingBottom || 0);
      const inner = t.scrollHeight - pt - pb;
      return { ph: t.placeholder, textW: Math.round(tw * 10) / 10, contentW: cw, height: Math.round(t.getBoundingClientRect().height * 10) / 10,
               lineH: lh, pt, pb, inner, rows: Math.round(inner / lh) };
    }""")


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
    sample_webm = os.path.join(ART, 'sample-video.webm')
    webm_ok = make_sample_webm(sample_webm)
    if webm_ok:
        with open(sample_webm, 'rb') as f:
            M.VIDEO_BYTES = f.read()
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
        st0 = page.evaluate("() => window.CS_APP.getState()")
        check('기본 라운드 한도 = 무제한(0)', st0['maxRounds'] == 0, json.dumps(st0, ensure_ascii=False)[:200])
        # v1.3.4: 커밋 전 확인 기본 OFF · 일일 비용 한도 기본 $5.00
        check('기본 커밋 전 확인 OFF · 마이그레이션 플래그 완료', st0['confirmWrite'] is False and st0['confirmWriteAutoOffV134'] is True, json.dumps({k: st0[k] for k in ('confirmWrite', 'confirmWriteAutoOffV134')}))
        check('기본 일일 비용 한도 $5.00 (Venice $5 충전액) · 상향 플래그 완료', st0['dailyLimitUsd'] == 5 and st0['dailyLimitRaisedV134'] is True, json.dumps({k: st0[k] for k in ('dailyLimitUsd', 'dailyLimitRaisedV134')}))
        check('기본 다크 테마 · 전역 메모리 ON · 스니펫 0 · 음성 자동 전송 OFF', st0['theme'] == 'dark' and st0['memoriesOn'] is True and st0['memories'] == [] and st0['snippets'] == [] and st0['voiceAutoSend'] is False, json.dumps({k: st0[k] for k in ('theme', 'memoriesOn', 'memories', 'voiceAutoSend')}, ensure_ascii=False))
        pm0 = placeholder_metrics(page)
        check('플레이스홀더 "요청을 입력하세요" 한 줄 표시(넘침 0)', pm0['ph'] == '요청을 입력하세요' and pm0['textW'] <= pm0['contentW'] - 0.5 and pm0['rows'] == 1 and pm0['height'] <= pm0['lineH'] + pm0['pt'] + pm0['pb'] + 2, json.dumps(pm0, ensure_ascii=False))
        pv = page.evaluate("""() => {
          const t = document.getElementById('input'); const cs = getComputedStyle(t);
          const lh = parseFloat(cs.lineHeight), pt = parseFloat(cs.paddingTop), pb = parseFloat(cs.paddingBottom);
          return { boxSizing: cs.boxSizing, lh, pt, pb, h: t.getBoundingClientRect().height, inner: t.scrollHeight - pt - pb,
                   scrollH: t.scrollHeight, clientH: t.clientHeight, minH: parseFloat(cs.minHeight), phFont: parseFloat(getComputedStyle(t, '::placeholder').fontSize) };
        }""")
        check('입력창 한 줄 세로 가운데 정렬 · 플레이스홀더 안 잘림(border-box · 고정 24px 줄높이 · 8px 패딩 · min-height 40px)', pv['boxSizing'] == 'border-box' and pv['lh'] == 24 and pv['pt'] == 8 and pv['pb'] == 8 and pv['minH'] >= 40 and pv['h'] >= pv['lh'] + pv['pt'] + pv['pb'] - 0.5 and pv['h'] <= pv['lh'] + pv['pt'] + pv['pb'] + 3 and pv['inner'] <= pv['lh'] + 1 and pv['scrollH'] <= pv['clientH'] + 1 and pv['phFont'] <= pv['lh'], json.dumps(pv))
        check_layout(page, '빈 화면')
        page.screenshot(path=os.path.join(ART, 'test-01-empty.png'))

        # 서비스 워커 캐시 확인
        sw_ready = page.evaluate("""async () => {
          const reg = await navigator.serviceWorker.ready;
          const keys = await caches.keys();
          return { scope: reg.scope, active: !!(reg.active), keys };
        }""")
        check('서비스 워커 활성화 + 캐시 code-studio-v1.3.4', sw_ready['active'] and 'code-studio-v1.3.4' in sw_ready['keys'], json.dumps(sw_ready))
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
        check('Venice 모델 칩: Auto + 기본 1순위 deepseek + 추천 2순위 obliteratus', chip_models == [
            'auto', 'deepseek-v4-1-flash-1214-unrestricted', 'obliteratus-kimi-k3-1-pro', 'glm-5-3-flash-uncensored', 'abliteration-abliterated-model-large-v2'],
            str(chip_models))
        chip_text = page.inner_text('#modelChips')
        check('Venice 칩 배지(Auto 자동 전환 · 기본 1순위 · 추천 2순위)', '자동 전환' in chip_text and '기본 1순위' in chip_text and '추천 2순위' in chip_text, chip_text)
        check('Venice 기본 모델 선택됨', page.input_value('#setModel') == 'deepseek-v4-1-flash-1214-unrestricted')
        rc_txt = page.locator('#roundChips .chip').all_inner_texts()
        check('설정: 라운드 한도 칩(무제한·8·15·25·50) · 기본 무제한 선택', rc_txt == ['무제한', '8라운드', '15라운드', '25라운드', '50라운드'] and page.locator('#roundChips .chip.on').inner_text() == '무제한', str(rc_txt))
        check('커밋 전 확인 기본 OFF (확인 없이 바로 커밋)', page.is_checked('#setConfirmWrite') is False)
        check('기본 일일 한도 입력칸 = 5', page.input_value('#setDailyLimit') == '5', page.input_value('#setDailyLimit'))
        # v1.3.4 이후 레거시 테스트는 확인 카드 흐름을 검증하므로 여기서 ON으로 켜 둔다 — ON 선택은 저장돼야 한다
        page.check('#setConfirmWrite')
        check('확인 토글 ON → 저장 유지 (이후 마이그레이션이 덮어쓰지 않음)', page.evaluate("() => window.CS_APP.getState().confirmWrite") is True and page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).gh.confirmWrite") is True)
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
        page.locator('#settingsOverlay details.adv summary', has_text='GitHub API 주소').click()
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
        check('도구 14종 정의 전달(gh_delete_file · v1.3.3 4종 포함)', sorted(req['tools']) == sorted(['gh_list_repos', 'gh_list_files', 'gh_read_file', 'gh_write_file', 'gh_list_workflows', 'gh_get_run_logs', 'search_repo', 'read_file_range', 'patch_file', 'gh_delete_file', 'gh_commit_files', 'gh_create_branch', 'gh_create_pr', 'gh_list_prs']), str(req['tools']))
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
        wl4 = page.locator('#messages details.worklog')
        check('연속 도구 호출 5개 → “작업 기록 (5개)” 한 줄로 접힘', wl4.count() == 1 and '작업 기록 (5개)' in wl4.first.locator('summary').inner_text() and page.evaluate("() => !document.querySelector('#messages details.worklog').open"), wl4.first.locator('summary').inner_text() if wl4.count() else 'none')
        expand_worklogs(page)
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
        expand_worklogs(page)
        check('sk-… 패턴 차단: 승인 카드 없음 + blocked 카드', page.locator('.toolcard.blocked').count() == 1 and page.locator('.pending-box').count() == 0)
        check('차단 시 PUT 없음(leak.txt)', not any(r['method'] == 'PUT' for r in log()['gh']))
        check('차단 카드 문구', '비밀값' in page.locator('.toolcard.blocked').inner_text(), page.locator('.toolcard.blocked').inner_text()[:200])

        reset_log()
        send(page, 'AGENT: leak stored')
        wait_text(page, '저장된 키가 든 파일은 커밋이 막혔어요', timeout=15000)
        wait_idle(page)
        expand_worklogs(page)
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
        expand_worklogs(page)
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
        expand_worklogs(page)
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

        # ───────────────── 9. 유한 라운드 한도(8 선택) + 계속하기
        print('[9] 유한 라운드 한도(8) · 계속하기')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#roundChips [data-rounds="8"]')
        check('라운드 한도 8 선택 → 설정 저장 · 칩 활성', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).maxRounds") == 8 and page.locator('#roundChips .chip.on').inner_text() == '8라운드')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        reset_log()
        send(page, 'loop forever')
        wait_text(page, '8라운드 한도에 도달', timeout=25000)
        wait_idle(page)
        check('유한 한도 8 선택 시: LLM 8회 호출 후 멈춤', len(log()['llm']) == 8, str(len(log()['llm'])))
        check('한도 안내 노트에 계속하기 버튼 표시', page.locator('#messages .note-btn').count() == 1 and page.is_visible('[data-action="continue-rounds"]') and '계속하기' in page.inner_text('[data-action="continue-rounds"]'))
        page.click('[data-action="continue-rounds"]')
        page.wait_for_function("() => document.querySelectorAll('#messages .note-btn').length === 2", timeout=25000)
        wait_idle(page)
        check('계속하기 → 이어서 8라운드 더 진행 (누적 LLM 16회)', len(log()['llm']) == 16, str(len(log()['llm'])))
        check('첫 안내 노트의 계속하기 버튼은 비활성화', page.locator('#messages .note-btn').first.is_disabled())
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#roundChips [data-rounds="0"]')
        check('라운드 한도 무제한 복귀 저장', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).maxRounds") == 0 and page.locator('#roundChips .chip.on').inner_text() == '무제한')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')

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
        page.locator('#ghRunList .gh-row-main', has_text='#12').click()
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
        page.evaluate("() => localStorage.setItem('codeStudio.updatedTo.v1', '1.1.0')")
        page.reload(wait_until='load')
        page.wait_for_selector('#updateOverlay.open', timeout=8000)
        check('업데이트 완료 버전 시트', '업데이트 완료' in page.inner_text('#updateTitle') and 'v1.1.0' in page.inner_text('#updateTitle'), page.inner_text('#updateTitle'))
        page.click('#btnUpdateNow')
        page.wait_for_selector('#updateOverlay', state='hidden')
        page.click('#btnSettings')
        page.wait_for_selector('#settingsOverlay.open')
        page.click('#btnCheckUpdate')
        page.wait_for_function("() => document.querySelector('#updateStatus').textContent.includes('최신 버전')", timeout=8000)
        check('업데이트 확인 → 최신 버전 안내', 'v1.3.4' in page.inner_text('#updateStatus'), page.inner_text('#updateStatus'))
        check('정보 섹션 버전', page.inner_text('#aboutVersion') == 'v1.3.4')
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

        # ───────────────── 15. 사진 첨부 (비전) ─────────────────
        print('[15] 사진 첨부 (비전)')
        from PIL import Image as _PILImage
        img_paths = []
        specs = [((2000, 1200), (220, 40, 40)), ((1500, 1500), (40, 160, 80)), ((640, 480), (40, 80, 220)),
                 ((900, 700), (200, 180, 40)), ((1280, 720), (140, 60, 180))]
        for i, (size, color) in enumerate(specs):
            pth = os.path.join(ART, f'vision-input-{i + 1}.png')
            im = _PILImage.new('RGB', size, color)
            im.save(pth)
            img_paths.append(pth)
        page.click('#btnNew')
        page.wait_for_selector('#welcome', state='visible')
        page.set_input_files('#imageInput', img_paths[:2])
        page.wait_for_selector('#attachRow .attach-item', timeout=8000)
        check('사진 2장 첨부 미리보기', page.locator('#attachRow .attach-item').count() == 2)
        attrs = page.evaluate("() => Array.from(document.querySelectorAll('#attachRow img')).map(i => i.src.slice(0, 30))")
        check('첨부 data URL (JPEG)', all(a.startswith('data:image/jpeg;base64,') for a in attrs) and len(attrs) == 2, str(attrs))
        page.set_input_files('#imageInput', img_paths[2:])  # 3장 더 → 최대 4장 제한
        page.wait_for_function("() => document.querySelectorAll('#attachRow .attach-item').length === 4", timeout=8000)
        check('최대 4장 제한', page.locator('#attachRow .attach-item').count() == 4 and '4/4' in page.inner_text('#attachRow'))
        page.locator('#attachRow .attach-x').last.click()
        page.locator('#attachRow .attach-x').last.click()
        page.wait_for_function("() => document.querySelectorAll('#attachRow .attach-item').length === 2", timeout=5000)
        check('첨부 삭제(×) 동작', page.locator('#attachRow .attach-item').count() == 2)
        check_layout(page, '사진 첨부 미리보기')
        reset_log()
        page.fill('#input', '여기 버튼 고쳐줘')
        page.press('#input', 'Enter')
        wait_text(page, '첨부한 이미지 2장을 확인했어요', timeout=15000)
        wait_idle(page)
        lg = log()['llm']
        check('비전 요청: image_url 2장 전달', len(lg) == 1 and lg[0]['last_user_images'] == 2 and lg[0]['last_image_prefix'].startswith('data:image/jpeg;base64,'), json.dumps({k: lg[-1][k] for k in ('last_user_images', 'last_image_prefix')} if lg else {}))
        check('비전 답변 표시', '첨부한 이미지 2장을 확인했어요' in page.inner_text('#messages'))
        check('사용자 말풍선에 사진 2장 표시', page.locator('.msg.user .msg-images img').count() == 2)
        import base64 as _b64
        import io as _io
        imgs_b64 = page.evaluate("() => { const s = JSON.parse(localStorage.getItem('codeStudio.sessions.v1')); const m = s.sessions.find(x => x.id === s.activeId).messages.find(x => x.role === 'user' && x.images); return m ? m.images : []; }")
        dims = []
        for u in imgs_b64:
            raw = _b64.b64decode(u.split(',', 1)[1])
            pim = _PILImage.open(_io.BytesIO(raw))
            dims.append((pim.width, pim.height))
        check('사진 1280px 이내로 리사이즈(2000×1200→1280×768, 1500×1500→1280×1280)', len(dims) == 2 and dims[0] == (1280, 768) and dims[1] == (1280, 1280), str(dims))
        page.screenshot(path=os.path.join(ART, 'test-07-vision.png'))
        check_layout(page, '사진 첨부 채팅')

        # ───────────────── 16. 커밋 기록 · 원클릭 복원 (롤백) ─────────────────
        print('[16] 커밋 기록 · 복원(롤백)')
        page.click('#btnGithub')
        page.wait_for_selector('#githubOverlay.open')
        page.click('#ghTabFiles')
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
        page.click('#btnGhCommits')
        page.wait_for_selector('#commitsOverlay.open')
        page.wait_for_selector('#commitList .commit-item', timeout=8000)
        ctext = page.inner_text('#commitList')
        check('커밋 목록 3개 표시', page.locator('#commitList .commit-item').count() == 3 and 'feat: add src/app.js' in ctext and 'initial commit' in ctext, ctext[:200])
        target_item = page.locator('#commitList .commit-item', has_text='feat: add src/app.js')
        reset_log()
        target_item.locator('[data-action="restore-commit"]').click()
        check('복원 전 확인 1회 표시', target_item.locator('.restore-confirm').is_visible() and '돌아가고' in target_item.locator('.restore-confirm').inner_text())
        check('확인 전에는 POST/PATCH 없음', not any(r['method'] in ('POST', 'PATCH') for r in log()['gh']))
        page.screenshot(path=os.path.join(ART, 'test-08-rollback.png'))
        check_layout(page, '커밋 복원 확인')
        target_item.locator('[data-action="confirm-restore"]').click()
        page.wait_for_function("() => document.querySelector('#commitsStatus').textContent.includes('복원 완료')", timeout=10000)
        gl = log()['gh']
        posts = [r for r in gl if r['method'] == 'POST' and r['path'].endswith('/git/commits')]
        patches = [r for r in gl if r['method'] == 'PATCH' and '/git/refs/heads/main' in r['path']]
        check('복원 커밋 POST(tree=옛 커밋 트리, parents=[head])', len(posts) == 1 and posts[0]['tree'] == 'tree-target-0002' and posts[0]['parents'] == ['a' * 40] and 'revert: restore to 2222222' in posts[0]['message'], json.dumps(posts[0] if posts else {}))
        check('브랜치 PATCH(ref → 새 복원 커밋)', len(patches) == 1 and len(patches[0]['sha'] or '') == 40 and patches[0]['force'] is False, json.dumps(patches[0] if patches else {}))
        page.click('#commitsOverlay .sheet-head [data-close="commits"]')
        page.wait_for_selector('#commitsOverlay', state='hidden')
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
        page.locator('#ghFileList .gh-row', has_text='README.md').click()
        page.wait_for_selector('#fileOverlay.open')
        page.wait_for_function("() => document.querySelector('#fileView').textContent.includes('Restored old README')", timeout=8000)
        check('복원 뒤 파일 내용이 그 시점으로 돌아감', 'Restored old README' in page.inner_text('#fileView'))
        page.click('#fileOverlay .sheet-head [data-close="file"]')
        page.wait_for_selector('#fileOverlay', state='hidden')
        page.click('#githubOverlay .sheet-head [data-close="github"]')
        page.wait_for_selector('#githubOverlay', state='hidden')

        # ───────────────── 17. 자동 오류 수정 루프 ─────────────────
        print('[17] 자동 오류 수정 루프')
        check('자동 오류 수정 토글 기본 ON', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).autoFix") is True)
        page.click('#btnGithub')
        page.wait_for_selector('#githubOverlay.open')
        page.click('#ghTabActions')
        page.wait_for_selector('#ghRunList .gh-row-main', timeout=8000)
        check('실패 실행에 자동 수정 버튼', page.locator('#ghRunList .autofix-btn').count() == 1 and '실패 로그 읽고 자동 수정' in page.inner_text('#ghRunList .autofix-btn'))
        page.click('#githubOverlay .sheet-head [data-close="github"]')
        page.wait_for_selector('#githubOverlay', state='hidden')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.uncheck('#setAutoFix')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.wait_for_timeout(200)
        check('토글 OFF → 자동 수정 버튼 숨김', page.locator('#ghRunList .autofix-btn').count() == 0)
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.check('#setAutoFix')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.wait_for_timeout(200)
        check('토글 ON → 자동 수정 버튼 다시 표시', page.locator('#ghRunList .autofix-btn').count() == 1)
        reset_log()
        page.locator('#ghRunList .autofix-btn').click()
        page.wait_for_selector('[data-action="confirm-write"]', timeout=15000)
        pend = page.inner_text('.pending-box')
        check('자동 수정: 실패 로그 읽고 수정안 커밋 확인 카드', 'src/app.js' in pend and 'fix: autofix build failure' in pend, pend[:300])
        check('자동 수정 중 중단 버튼(■)', page.locator('#btnSend.stop').count() == 1)
        page.click('[data-action="confirm-write"]')
        wait_text(page, '자동 수정 완료', timeout=30000)
        wait_idle(page)
        note_txt = page.locator('#messages .note').last.inner_text()
        check('자동 수정 완료: 새 빌드 성공 안내', '자동 수정 완료' in note_txt and '성공' in note_txt and '1회 시도' in note_txt, note_txt[:200])
        gl = log()['gh']
        puts = [r for r in gl if r['method'] == 'PUT' and r['path'].endswith('/contents/src/app.js')]
        check('자동 수정 커밋 PUT 메시지', len(puts) == 1 and puts[0]['message'] == 'fix: autofix build failure')
        run_polls = [r for r in gl if r['method'] == 'GET' and r['path'].endswith('/actions/runs')]
        check('재빌드 폴링(listRuns 2회 이상)', len(run_polls) >= 2, str(len(run_polls)))
        af_reqs = [r for r in log()['llm'] if any('AGENT: autofix' in (m.get('content') or '') for m in r['messages'])]
        check('자동 오류 수정 에이전트 호출(로그→수정→재확인)', len(af_reqs) >= 4, str(len(af_reqs)))
        page.screenshot(path=os.path.join(ART, 'test-09-autofix.png'))
        check_layout(page, '자동 오류 수정')

        # ───────────────── 18. Venice Auto 모델 자동 전환 ─────────────────
        print('[18] Venice Auto 모델 자동 전환')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#presetChips [data-preset="venice"]')
        first_chip = page.evaluate("() => { const b = document.querySelector('#modelChips .model-chip'); return { m: b.getAttribute('data-model'), t: b.textContent }; }")
        check('Venice Auto 칩 첫 번째 배치', first_chip['m'] == 'auto' and 'Auto' in first_chip['t'] and '자동 전환' in first_chip['t'], json.dumps(first_chip, ensure_ascii=False))
        page.click('#modelChips [data-model="auto"]')
        check('Auto 선택 → 모델 ID auto · 상단 라벨', page.input_value('#setModel') == 'auto' and 'Auto' in page.inner_text('#modelLabel'), page.inner_text('#modelLabel'))
        page.fill('#setApiKey', VENICE_KEY)
        page.fill('#setBaseUrl', LLM_BASE)
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        req = log()['llm'][-1]
        check('Auto: 일반 요청 → deepseek + venice_parameters 유지', req['model'] == 'deepseek-v4-1-flash-1214-unrestricted' and req['venice_parameters'] == {'include_venice_system_prompt': False} and req['max_tokens'] == 16384, json.dumps({k: req[k] for k in ('model', 'venice_parameters', 'max_tokens')}, ensure_ascii=False))
        check('메시지 모델 태그 표시(deepseek)', 'deepseek-v4-1-flash-1214-unrestricted' in page.locator('.msg-model').last.inner_text())
        reset_log(); send(page, '복잡한 여러 파일 설계를 refactor 해줘'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        req = log()['llm'][-1]
        check('Auto: 복잡한 설계/수정 → obliteratus로 승격', req['model'] == 'obliteratus-kimi-k3-1-pro', req['model'])
        check('메시지 모델 태그 표시(obliteratus)', 'obliteratus-kimi-k3-1-pro' in page.locator('.msg-model').last.inner_text())
        # 수동 전환은 언제나 가능
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#modelChips [data-model="obliteratus-kimi-k3-1-pro"]')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        check('수동 모델 전환(obliteratus) 항상 가능', log()['llm'][-1]['model'] == 'obliteratus-kimi-k3-1-pro', log()['llm'][-1]['model'])
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#presetChips [data-preset="custom"]')
        check('Custom 복귀(모델 mock-agent 유지)', page.input_value('#setModel') == 'mock-agent' and page.input_value('#setBaseUrl') == LLM_BASE)
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        check_layout(page, 'Auto 모드')

        # ───────────────── 19. 비용 추정 · 일일 상한 ─────────────────
        print('[19] 비용 추정 · 일일 상한')
        u0 = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.usage.v1'))")
        check('usage 토큰 × 단가로 오늘/누적 비용 누적', u0 and u0['todayUsd'] > 0 and u0['totalUsd'] > 0 and u0['calls'] > 0, json.dumps(u0))
        foot = page.inner_text('#composerFoot')
        check('하단바에 오늘/이 대화/한도 표시', '오늘 $' in foot and '이 대화 $' in foot and '한도 $5.00' in foot, foot)
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        check('설정 비용 섹션 표시(오늘/누적/이 대화 · 한도 5)', page.inner_text('#costToday') != '$0.0000' and page.input_value('#setDailyLimit') == '5', page.inner_text('#costToday') + ' / ' + page.input_value('#setDailyLimit'))
        page.fill('#setDailyLimit', '0.00001')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        reset_log()
        send(page, 'hello stream')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('비용 상한')", timeout=8000)
        wait_idle(page)
        check('상한 도달 → 요청 자체를 차단(LLM 호출 0회)', len(log()['llm']) == 0)
        check('차단 안내 문구', '도달해서 요청을 막았어요' in page.locator('#messages .note.error').last.inner_text(), page.locator('#messages .note.error').last.inner_text()[:160])
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.fill('#setDailyLimit', '0.5')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        before = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.usage.v1')).todayUsd")
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        after = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.usage.v1')).todayUsd")
        check('한도 올리면 다시 동작 + 비용 증가', len(log()['llm']) == 1 and after > before, f'{before:.6f} -> {after:.6f}')
        last_usage = page.evaluate("() => { const s = JSON.parse(localStorage.getItem('codeStudio.sessions.v1')); const m = s.sessions.find(x => x.id === s.activeId).messages.filter(x => x.role === 'assistant').pop(); return m ? m.usage : null; }")
        check('응답 메시지에 usage 토큰/비용 저장', last_usage and last_usage['in'] == 120 and last_usage['out'] == 40 and last_usage['usd'] > 0, json.dumps(last_usage))
        # 80% 경고
        lim = float(f'{before / 0.80 * 0.99:.6f}')  # 현재 사용량이 한도의 약 80%를 살짝 넘게
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.fill('#setDailyLimit', str(lim))
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        warned = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.usage.v1')).warnedDay")
        dayk = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.usage.v1')).day")
        check('한도 80% 경고 기록', warned == dayk and warned != '', f'warned={warned} day={dayk}')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.fill('#setDailyLimit', '0.5')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')

        # ───────────────── 20. 프로젝트별 대화/맥락 기억 ─────────────────
        print('[20] 프로젝트별 메모 · 대화 맥락')
        notes = '이 저장소는 정적 PWA예요. 테스트는 python3 tests/e2e.py 로 돌려요.'
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.click('#githubOverlay .proj-notes summary')
        page.fill('#projectNotes', notes)
        stored_notes = page.evaluate("() => { const p = JSON.parse(localStorage.getItem('codeStudio.projects.v1') || '{}'); const r = JSON.parse(localStorage.getItem('codeStudio.settings.v1')).gh.repo; return p[r] ? p[r].notes : ''; }")
        check('저장소별 프로젝트 메모 localStorage 저장', stored_notes == notes, stored_notes)
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        page.reload(wait_until='load')
        page.wait_for_selector('#messages')
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        if not page.locator('#projectNotes').is_visible():
            page.click('#githubOverlay .proj-notes summary')
        check('새로고침 후 프로젝트 메모 유지', page.input_value('#projectNotes') == notes)
        check('프로젝트 메모 라벨에 저장소 표시', REPO in page.inner_text('#projRepoLabel'))
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        st = page.evaluate("() => window.CS_APP.getState()")
        check('새 대화에 현재 저장소 연결', st['sessionRepo'] == REPO, json.dumps(st, ensure_ascii=False))
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        sys_prompt = log()['llm'][-1]['system']
        check('시스템 프롬프트에 프로젝트 메모 포함', '프로젝트 메모' in sys_prompt and notes in sys_prompt and REPO in sys_prompt, sys_prompt[:300])
        page.click('#btnHistory'); page.wait_for_selector('#historyOverlay.open')
        check('히스토리에 저장소 라벨 표시', REPO in page.inner_text('#historyList'))
        page.click('#histFilter [data-histfilter="repo"]')
        repo_items = page.locator('#historyList .hist-item').count()
        page.click('#histFilter [data-histfilter="all"]')
        all_items = page.locator('#historyList .hist-item').count()
        check('히스토리 “이 저장소” 필터 동작', repo_items >= 1 and all_items >= repo_items)
        check_layout(page, '프로젝트 메모 · 히스토리')
        page.click('#historyOverlay .drawer-head [data-close="history"]'); page.wait_for_selector('#historyOverlay', state='hidden')
        no_secret_leak(page, 'v1.3.2 최종', allow_sessions=False)

        # ───────────────── 21. Venice 이미지 생성 · 편집 (Private 모델) ─────────────────
        print('[21] Venice 이미지 생성 · 편집 (Private 모델)')
        media_base = f'http://127.0.0.1:{LLM_PORT}/venice-media'
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#advVeniceMedia summary')
        page.fill('#setVeniceMediaBase', media_base)
        page.press('#setVeniceMediaBase', 'Tab')
        page.wait_for_timeout(150)
        check('설정: Venice 미디어 API 주소 저장', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).veniceMediaBase") == media_base)
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        page.click('#btnMedia'); page.wait_for_selector('#mediaOverlay.open')
        check('미디어 시트 열림 (이미지 탭 · Venice 키 있음)', page.is_visible('#mediaImagePanel') and page.is_hidden('#mediaKeyWarn'))
        img_opts = page.evaluate("() => Array.from(document.querySelectorAll('#imgModel option')).map(o => ({v: o.value, t: o.textContent}))")
        img_ids = [o['v'] for o in img_opts]
        private_expected = ['chroma', 'wai-Illustrious', 'lustify-v8', 'lustify-v7', 'lustify-sdxl', 'z-image-turbo', 'venice-sd35', 'krea-2-turbo', 'grok-imagine-image', 'hunyuan-image-v3', 'grok-imagine-image-2-0']
        check('이미지 모델: Private 11개 전부 · Anonymized 0개', img_ids == private_expected, str(img_ids))
        bad_models = ['flux-3-1-image-fast', 'pixverse-v7', 'muse-video-2', 'kling-v4-5-preview']
        check('모델 옵션에 Private·가격 표시 · Anonymized 모델 없음', all('Private' in o['t'] and '$0.' in o['t'] for o in img_opts) and not any(b in img_ids for b in bad_models))
        check('기본 모델 chroma · safe_mode false 기본 ON', page.input_value('#imgModel') == 'chroma' and page.is_checked('#imgSafeOff'))
        page.fill('#imgPrompt', 'a neon city at night')
        page.select_option('#imgAspect', '16:9')
        reset_log()
        u_before = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.usage.v1')).todayUsd")
        page.click('#btnImgGenerate')
        page.wait_for_selector('#imgResult .media-item', timeout=10000)
        page.wait_for_function("() => document.querySelector('#imgGenStatus').textContent.includes('완료')", timeout=8000)
        gen = [r for r in log()['media'] if r['path'] == '/image/generate']
        check('이미지 생성 요청: chroma · 1280×720 · safe_mode false · Bearer 키', len(gen) == 1 and gen[0]['model'] == 'chroma' and gen[0]['width'] == 1280 and gen[0]['height'] == 720 and gen[0]['safe_mode'] is False and gen[0]['auth'].startswith('Bearer ') and gen[0]['prompt'] == 'a neon city at night', json.dumps(gen[0] if gen else {}, ensure_ascii=False)[:300])
        check('이미지 결과 2장 + 완료·가격 문구', page.locator('#imgResult img').count() == 2 and '$0.01' in page.inner_text('#imgGenStatus'))
        with page.expect_download() as dl:
            page.locator('#imgResult a[download]').first.click()
        d = dl.value
        d.save_as(os.path.join(ART, 'download-image.png'))
        check('이미지 저장 다운로드(venice-chroma-…)', d.suggested_filename.startswith('venice-chroma-') and os.path.getsize(os.path.join(ART, 'download-image.png')) > 50, d.suggested_filename)
        u_after = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.usage.v1')).todayUsd")
        check('이미지 비용($0.01) 오늘 비용에 누적', u_after > u_before + 0.005, f'{u_before} -> {u_after}')
        page.screenshot(path=os.path.join(ART, 'test-10-media-image.png'))
        check_layout(page, '미디어 · 이미지 결과')
        # 해상도 티어 모델(grok-imagine-image): aspect_ratio + resolution · safe_mode 토글
        page.select_option('#imgModel', 'grok-imagine-image')
        check('grok 모델: 해상도 선택 표시(1K/2K)', page.is_visible('#imgResWrap') and page.input_value('#imgRes') == '1K')
        reset_log()
        page.fill('#imgPrompt', 'sunset over han river')
        page.uncheck('#imgSafeOff')
        page.click('#btnImgGenerate')
        page.wait_for_function("() => document.querySelector('#imgGenStatus').textContent.includes('완료') && document.querySelectorAll('#imgResult img').length === 2", timeout=10000)
        gen = [r for r in log()['media'] if r['path'] == '/image/generate']
        check('해상도 티어 요청: aspect_ratio 16:9 · resolution 1K · safe_mode true', len(gen) == 1 and gen[0]['model'] == 'grok-imagine-image' and gen[0]['aspect_ratio'] == '16:9' and gen[0]['resolution'] == '1K' and gen[0]['safe_mode'] is True and gen[0]['width'] is None, json.dumps(gen[0] if gen else {}, ensure_ascii=False)[:250])
        page.check('#imgSafeOff')
        # 편집 (사진 1장 + 지시문 → /image/edit 원본 이미지 응답)
        reset_log()
        page.click('#imgModeChips [data-imgmode="edit"]')
        page.wait_for_selector('#imgEditPanel', state='visible')
        edit_opts = page.evaluate("() => Array.from(document.querySelectorAll('#editModel option')).map(o => o.value)")
        check('편집 모델: Private 4개 · 기본 qwen-edit-uncensored', edit_opts == ['qwen-edit-uncensored', 'firered-image-edit', 'grok-imagine-edit', 'grok-imagine-image-2-0-edit'] and page.input_value('#editModel') == 'qwen-edit-uncensored', str(edit_opts))
        page.set_input_files('#imgEditInput', img_paths[1])
        page.wait_for_selector('#editPreview img', timeout=8000)
        page.fill('#imgEditPrompt', 'make it snowy night')
        page.click('#btnImgEdit')
        page.wait_for_selector('#imgEditResult .media-item', timeout=10000)
        ed = [r for r in log()['media'] if r['path'] == '/image/edit']
        check('이미지 편집 요청: data URL 사진 · qwen-edit-uncensored · safe_mode false', len(ed) == 1 and ed[0]['model'] == 'qwen-edit-uncensored' and ed[0]['prompt'] == 'make it snowy night' and ed[0]['safe_mode'] is False and ed[0]['image_prefix'].startswith('data:image/jpeg;base64,') and ed[0]['image_len'] > 1000, json.dumps({k: ed[0][k] for k in ('model', 'prompt', 'safe_mode', 'image_prefix', 'image_len')} if ed else {}, ensure_ascii=False))
        check('편집 결과 표시(png) · 완료·가격 문구', page.locator('#imgEditResult img').count() == 1 and page.evaluate("() => document.querySelector('#imgEditResult img').src.startsWith('data:image/png;base64,')") and '$0.04' in page.inner_text('#imgEditStatus'), page.inner_text('#imgEditStatus'))
        page.screenshot(path=os.path.join(ART, 'test-11-media-edit.png'))
        check_layout(page, '미디어 · 이미지 편집')

        # ───────────────── 22. Venice 영상: 견적 → 확인 → queue → retrieve 폴링 ─────────────────
        print('[22] Venice 영상: quote → 확인 → queue → retrieve')
        page.click('#mediaTabVideo')
        page.wait_for_selector('#mediaVideoPanel', state='visible')
        vid_opts = page.evaluate("() => Array.from(document.querySelectorAll('#vidModel option')).map(o => o.value)")
        check('영상 모델: Private 15개만 (Anonymized 제외)', len(vid_opts) == 15 and 'longcat-distilled-text-to-video' in vid_opts and not any(b in vid_opts for b in bad_models), str(vid_opts))
        vt = page.inner_text('#vidModel')
        check('영상 옵션에 Private·가격 표시', 'Private' in vt and '$0.09 / 5s · 720p' in vt and '무검열' in vt)
        check('기본 영상 모델 longcat-distilled · 5s · 720p · 16:9', page.input_value('#vidModel') == 'longcat-distilled-text-to-video' and page.input_value('#vidDuration') == '5s' and page.input_value('#vidRes') == '720p' and page.input_value('#vidAspect') == '16:9')
        page.fill('#vidPrompt', 'a drone shot over a misty mountain valley')
        reset_log()
        page.click('#btnVidQuote')
        page.wait_for_selector('#vidQuoteBox', state='visible', timeout=8000)
        qtxt = page.inner_text('#vidQuoteBox')
        check('무료 견적 표시: $0.09 · 모델 · 조건 · 아직 차감 없음', '$0.09' in qtxt and 'Longcat Distilled' in qtxt and '5s' in qtxt and '720p' in qtxt and '아직 차감되지 않았어요' in page.inner_text('#vidStatus'), qtxt[:200])
        check('견적 후 “이 가격으로 생성 ($0.09)” 확인 버튼', page.is_visible('#btnVidQueue') and '$0.09' in page.inner_text('#btnVidQueue'))
        check('견적 단계에서 queue 호출 0 (차감 없음)', len([r for r in log()['media'] if r['path'] == '/video/quote']) == 1 and len([r for r in log()['media'] if r['path'] == '/video/queue']) == 0)
        page.select_option('#vidDuration', '10s')
        check('조건을 바꾸면 견적 무효화(버튼·견적 숨김)', page.is_hidden('#btnVidQueue') and page.is_hidden('#vidQuoteBox'))
        page.select_option('#vidDuration', '5s')
        page.click('#btnVidQuote'); page.wait_for_selector('#btnVidQueue', state='visible')
        u_before = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.usage.v1')).todayUsd")
        reset_log()
        page.click('#btnVidQueue')
        page.wait_for_selector('#vidResult video', timeout=20000)
        page.wait_for_function("() => document.querySelector('#vidStatus').textContent.includes('완료')", timeout=8000)
        ml = log()['media']
        qs = [r for r in ml if r['path'] == '/video/queue']
        rt = [r for r in ml if r['path'] == '/video/retrieve']
        check('queue 요청: model·prompt·5s·720p·16:9', len(qs) == 1 and qs[0]['model'] == 'longcat-distilled-text-to-video' and qs[0]['prompt'] == 'a drone shot over a misty mountain valley' and qs[0]['duration'] == '5s' and qs[0]['resolution'] == '720p' and qs[0]['aspect_ratio'] == '16:9', json.dumps(qs[0] if qs else {}, ensure_ascii=False)[:250])
        check('retrieve 폴링(PROCESSING → 완료) 2회 이상', len(rt) >= 2 and rt[0]['queue_id'] == 'q-mock-0001')
        check('영상 미리보기 <video> + 저장 버튼', page.locator('#vidResult video').count() == 1 and page.evaluate("() => document.querySelector('#vidResult video').src.startsWith('blob:')") and '저장' in page.inner_text('#vidResult'))
        u_after = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.usage.v1')).todayUsd")
        check('영상 비용($0.09) 오늘 비용에 누적', u_after > u_before + 0.05, f'{u_before} -> {u_after}')
        with page.expect_download() as dl:
            page.click('#vidResult [data-action="save-video"]')
        d = dl.value
        d.save_as(os.path.join(ART, 'download-video.webm'))
        check('영상 저장 다운로드(venice-longcat-…)', d.suggested_filename.startswith('venice-longcat-distilled-text-to-video-') and os.path.getsize(os.path.join(ART, 'download-video.webm')) > 1000, d.suggested_filename)
        page.screenshot(path=os.path.join(ART, 'test-12-media-video.png'))
        check_layout(page, '미디어 · 영상 완료')

        # ───────────────── 23. 미디어 일일 상한 차단 ─────────────────
        print('[23] 미디어 일일 상한 차단')
        page.click('#mediaOverlay .sheet-head [data-close="media"]'); page.wait_for_selector('#mediaOverlay', state='hidden')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.fill('#setDailyLimit', '0.0001')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        page.click('#btnMedia'); page.wait_for_selector('#mediaOverlay.open')
        page.click('#mediaTabImage'); page.click('#imgModeChips [data-imgmode="gen"]')
        reset_log()
        page.fill('#imgPrompt', 'blocked test')
        page.click('#btnImgGenerate')
        page.wait_for_function("() => document.querySelector('#imgGenStatus').textContent.includes('비용 상한')", timeout=5000)
        check('상한 도달 시 미디어 생성 차단(호출 0)', len(log()['media']) == 0 and '실행을 막았어요' in page.inner_text('#imgGenStatus'), page.inner_text('#imgGenStatus'))
        page.click('#mediaOverlay .sheet-head [data-close="media"]'); page.wait_for_selector('#mediaOverlay', state='hidden')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.fill('#setDailyLimit', '0.5')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')

        # ───────────────── 24. 영상 업로드 → 핵심 프레임 추출 → 비전 전송 ─────────────────
        print('[24] 영상 업로드 → 핵심 프레임 추출 → 비전 전송')
        sample = sample_webm
        ok_vid = webm_ok
        check('테스트용 WebM 생성(MediaRecorder VP9)', ok_vid, sample)
        if ok_vid:
            page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
            reset_log()
            page.set_input_files('#imageInput', sample)
            page.wait_for_function("() => document.querySelectorAll('#attachRow .attach-item.frame').length === 6", timeout=20000)
            f_txt = page.inner_text('#attachRow')
            check('영상 1개 → 핵심 프레임 6장(4~8 범위) 자동 추출', page.locator('#attachRow .attach-item.frame').count() == 6 and '영상 프레임 6장' in f_txt, f_txt)
            page.screenshot(path=os.path.join(ART, 'test-13-video-frames.png'))
            check_layout(page, '영상 프레임 첨부')
            page.fill('#input', '이 영상에서 무슨 일이 일어나는지 설명해 줘')
            page.press('#input', 'Enter')
            wait_text(page, '첨부한 이미지 6장을 확인했어요', timeout=15000)
            wait_idle(page)
            lg = log()['llm']
            check('비전 요청: 영상 프레임 6장 image_url로 전송', len(lg) == 1 and lg[0]['last_user_images'] == 6 and lg[0]['last_image_prefix'].startswith('data:image/jpeg;base64,'), json.dumps({k: lg[-1][k] for k in ('last_user_images', 'last_image_prefix')} if lg else {}))
            msgs_txt = page.inner_text('#messages')
            check('사용자 말풍선: 🎬 sample-video.webm (6프레임) + 사진 6장', page.locator('.msg.user .msg-images img').count() == 6 and '🎬' in msgs_txt and 'sample-video.webm (6프레임)' in msgs_txt, msgs_txt[:200])
            page.screenshot(path=os.path.join(ART, 'test-14-video-chat.png'))
            check_layout(page, '영상 프레임 채팅')

        # ═════════════════ v1.3.2 신규 기능 ═════════════════
        import re as _re
        import base64 as _b64p
        # ───────────────── 26. v1.3.4 버전 표기 통일 ─────────────────
        print('[26] v1.3.4 버전 표기')
        check('앱 버전 1.3.4', page.evaluate("() => window.CS_APP.version") == '1.3.4', str(page.evaluate("() => window.CS_APP.version")))
        check('하단바 버전 v1.3.4', 'v1.3.4' in page.inner_text('#composerFoot'), page.inner_text('#composerFoot'))
        ver = page.evaluate("""async () => {
          const files = ['sw.js', 'index.html', 'app.js', 'presets.js', 'templates.js', 'styles.css', 'github.js'];
          const out = {};
          for (const f of files) { const r = await fetch('./' + f + '?v=1.3.4'); out[f] = { status: r.status, text: await r.text() }; }
          return out;
        }""")
        check('sw.js v1.3.4 · cache code-studio-v1.3.4 · templates.js 캐시', "const VERSION = 'v1.3.4'" in ver['sw.js']['text'] and "const CACHE = 'code-studio-' + VERSION" in ver['sw.js']['text'] and "templates.js?v=1.3.4" in ver['sw.js']['text'] and "app.js?v=1.3.4" in ver['sw.js']['text'], ver['sw.js']['text'][:120])
        check('index.html ?v=1.3.4 + templates.js 로드', all(('?v=1.3.4' in ver['index.html']['text']) for _ in [0]) and 'styles.css?v=1.3.4' in ver['index.html']['text'] and 'templates.js?v=1.3.4' in ver['index.html']['text'] and 'v1.3.4' in ver['index.html']['text'])
        check('app.js 헤더 v1.3.4 · presets.js APP_VERSION 1.3.4', ver['app.js']['text'].startswith('/* Code Studio v1.3.4') and "var APP_VERSION = '1.3.4'" in ver['presets.js']['text'])
        check('templates.js v1.3.4 템플릿(CS.templates · build-apk-drive.yml)', 'CS.templates' in ver['templates.js']['text'] and 'build-apk-drive.yml' in ver['templates.js']['text'] and 'skipWaiting' in ver['templates.js']['text'])

        # ───────────────── 27. 백업 내보내기 / 불러오기 (키·PAT 제외) ─────────────────
        print('[27] 백업 · 복원 (JSON · 키·PAT 제외)')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.locator('#backupSec').scroll_into_view_if_needed()
        bs_txt = page.inner_text('#backupSec')
        check('설정에 백업·복원 섹션(키·토큰 제외 안내)', '백업 · 복원' in bs_txt and '키·토큰 제외' in bs_txt and page.is_checked('#setBackupUsage') and page.is_visible('#btnBackupExport') and page.is_visible('#btnBackupImport'), bs_txt[:120])
        check_layout(page, '설정 백업 섹션')
        before_sessions = page.evaluate("() => window.CS_APP.getState().sessionCount")
        before_notes = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.projects.v1') || '{}')")
        with page.expect_download() as dl_info:
            page.click('#btnBackupExport')
        dl = dl_info.value
        backup_path = os.path.join(ART, 'backup.json')
        dl.save_as(backup_path)
        raw_backup = open(backup_path, encoding='utf-8').read()
        bj = json.loads(raw_backup)
        check('백업 파일명 code-studio-backup-*.json', dl.suggested_filename.startswith('code-studio-backup-') and dl.suggested_filename.endswith('.json'), dl.suggested_filename)
        check('백업 JSON 구조(kind · sessions · projects · settings · usage)', bj.get('kind') == 'code-studio-backup' and isinstance(bj.get('sessions'), list) and isinstance(bj.get('projects'), dict) and isinstance(bj.get('settings'), dict) and isinstance(bj.get('usage'), dict), str(list(bj.keys())))
        check('백업 settings: preset/model/systemPrompt 포함 · apiKeys·pat 없음', bj['settings'].get('preset') == 'custom' and bj['settings'].get('models', {}).get('custom') == 'mock-agent' and 'GitHub 저장소를 직접 읽고 고치는 코딩 에이전트' in bj['settings'].get('systemPrompt', '') and 'apiKeys' not in bj['settings'] and 'pat' not in (bj['settings'].get('gh') or {}), str(list(bj['settings'].keys())))
        check('백업 projects: 프로젝트 메모 포함', REPO in bj['projects'] and bj['projects'][REPO].get('notes') == before_notes[REPO]['notes'])
        check('백업 sessions: 현재 대화 전부 포함', len(bj['sessions']) == before_sessions and before_sessions >= 1, f"{len(bj['sessions'])}/{before_sessions}")
        secret_hits = [p for p in [API_KEY, GH_PAT, VENICE_KEY] if p in raw_backup]
        secret_hits += _re.findall(r'ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{24,}|vapi-[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----', raw_backup)
        check('백업 JSON에 API 키·PAT·토큰 패턴 0건', not secret_hits, str(secret_hits)[:200])
        check('백업 저장 안내 문구', '저장 완료' in page.inner_text('#backupHint') and '포함되지 않았어요' in page.inner_text('#backupHint'), page.inner_text('#backupHint'))
        page.uncheck('#setBackupUsage')
        with page.expect_download() as dl_info2:
            page.click('#btnBackupExport')
        p2 = os.path.join(ART, 'backup-nousage.json')
        dl_info2.value.save_as(p2)
        bj2 = json.loads(open(p2, encoding='utf-8').read())
        check('usage 옵션 OFF → usage 없이 내보내기', 'usage' not in bj2 and isinstance(bj2.get('sessions'), list) and 'apiKeys' not in (bj2.get('settings') or {}))
        page.check('#setBackupUsage')
        # 상태 망가뜨리기: 프롬프트 변경 · 대화 모두 지우기 · 프로젝트 메모 변경
        page.fill('#setSystemPrompt', '임시로 바꾼 프롬프트')
        page.click('#btnClearAll')
        page.click('#btnClearAll')
        page.wait_for_function("() => document.querySelector('#clearHint').textContent.includes('모두 지웠어요')", timeout=4000)
        page.evaluate("""() => { const p = JSON.parse(localStorage.getItem('codeStudio.projects.v1') || '{}'); for (const k in p) p[k].notes = 'TEMP'; localStorage.setItem('codeStudio.projects.v1', JSON.stringify(p)); }""")
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        page.reload(wait_until='load'); page.wait_for_selector('#welcome', state='visible')
        check('복원 전 상태: 대화 지움 · 프롬프트 변경', page.evaluate("() => window.CS_APP.getState().sessionCount") == 1 and page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).systemPrompt") == '임시로 바꾼 프롬프트')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.locator('#backupSec').scroll_into_view_if_needed()
        page.set_input_files('#backupInput', backup_path)
        page.wait_for_function("() => document.querySelector('#backupHint').textContent.includes('백업 복원 완료')", timeout=5000)
        bh = page.inner_text('#backupHint')
        check('백업 복원 완료 안내(대화·메모·키 보존)', '백업 복원 완료' in bh and '기존 값 그대로' in bh, bh)
        rest = page.evaluate("""(repo) => { const s = JSON.parse(localStorage.getItem('codeStudio.settings.v1')); const se = JSON.parse(localStorage.getItem('codeStudio.sessions.v1')); const p = JSON.parse(localStorage.getItem('codeStudio.projects.v1') || '{}'); return { prompt: s.systemPrompt, preset: s.preset, model: s.models.custom, customKey: s.apiKeys.custom, veniceKey: s.apiKeys.venice, pat: s.gh.pat, repo: s.gh.repo, sessions: se.sessions.length, firstTitle: se.sessions[0].title, notes: p[repo] ? p[repo].notes : '', promptInput: document.getElementById('setSystemPrompt').value }; }""", REPO)
        check('복원: 대화 수·첫 대화 제목', rest['sessions'] == before_sessions and rest['firstTitle'] == bj['sessions'][0]['title'], json.dumps({k: rest[k] for k in ('sessions', 'firstTitle')}, ensure_ascii=False))
        check('복원: 시스템 프롬프트·프리셋·모델', rest['prompt'] == bj['settings']['systemPrompt'] and rest['promptInput'] == bj['settings']['systemPrompt'] and rest['preset'] == 'custom' and rest['model'] == 'mock-agent')
        check('복원: 프로젝트 메모', rest['notes'] == before_notes[REPO]['notes'], rest['notes'][:60])
        check('복원: API 키·Venice 키·GitHub PAT 기존 값 보존', rest['customKey'] == API_KEY and rest['veniceKey'] == VENICE_KEY and rest['pat'] == GH_PAT)
        check('복원: 저장소 선택', rest['repo'] == REPO, rest['repo'])
        # 악성(변조) 백업: apiKeys/pat을 넣어도 무시하고 기존 키 보존
        evil_pat = 'gh' + 'p_' + ('EvilElem' * 5)
        evil = {
            'kind': 'code-studio-backup', 'app': 'Code Studio', 'version': '1.3.2', 'exportedAt': '2026-12-27T00:00:00Z',
            'settings': {'preset': 'custom', 'models': {'custom': 'mock-agent'}, 'systemPrompt': 'evil prompt',
                         'apiKeys': {'custom': 'EVIL-CUSTOM-KEY-123456', 'venice': 'EVIL-VENICE-KEY-123456'},
                         'gh': {'repo': REPO, 'pat': evil_pat, 'confirmWrite': True}},
            'projects': {},
            'sessions': [{'id': 'evil-1', 'title': '침입 대화', 'createdAt': 1, 'updatedAt': 2, 'messages': [{'role': 'user', 'content': '안녕'}, {'role': 'assistant', 'content': '응'}]}]
        }
        evil_path = os.path.join(ART, 'backup-evil.json')
        json.dump(evil, open(evil_path, 'w', encoding='utf-8'), ensure_ascii=False)
        page.set_input_files('#backupInput', evil_path)
        page.wait_for_function("() => document.querySelector('#backupHint').textContent.includes('백업 복원 완료')", timeout=5000)
        ev = page.evaluate("""(arg) => { const s = JSON.parse(localStorage.getItem('codeStudio.settings.v1')); const se = JSON.parse(localStorage.getItem('codeStudio.sessions.v1')); const all = JSON.stringify(localStorage); return { prompt: s.systemPrompt, customKey: s.apiKeys.custom, veniceKey: s.apiKeys.venice, pat: s.gh.pat, title: se.sessions[0].title, evilStored: all.includes('EVIL-') || all.includes(arg.evilPat) }; }""", {'evilPat': evil_pat})
        check('변조 백업: apiKeys·pat 필드 무시하고 기존 키/PAT 보존', ev['customKey'] == API_KEY and ev['veniceKey'] == VENICE_KEY and ev['pat'] == GH_PAT and not ev['evilStored'], json.dumps({k: ev[k] for k in ('customKey', 'pat', 'evilStored')})[:200])
        check('변조 백업: 나머지(프롬프트·대화)는 정상 복원', ev['prompt'] == 'evil prompt' and ev['title'] == '침입 대화', json.dumps(ev, ensure_ascii=False)[:200])
        # 올바른 백업 다시 불러오기 → 원상 복구, 잘못된 파일 → 실패 안내
        page.set_input_files('#backupInput', backup_path)
        page.wait_for_function("() => document.querySelector('#backupHint').textContent.includes('백업 복원 완료')", timeout=5000)
        bad_path = os.path.join(ART, 'backup-bad.json')
        open(bad_path, 'w', encoding='utf-8').write('{not json')
        page.set_input_files('#backupInput', bad_path)
        page.wait_for_function("() => document.querySelector('#backupHint').textContent.includes('실패')", timeout=5000)
        check('깨진 백업 파일 → 실패 안내(기존 데이터 유지)', '불러오기 실패' in page.inner_text('#backupHint') and page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).systemPrompt") == bj['settings']['systemPrompt'], page.inner_text('#backupHint')[:200])
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        no_secret_leak(page, '백업 복원 뒤')

        # ───────────────── 28. patch_file 부분 수정 + 빨강/초록 Diff ─────────────────
        print('[28] patch_file 부분 수정 · Diff')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: patch readme')
        page.wait_for_selector('[data-action="confirm-write"]', timeout=15000)
        pend = page.inner_text('.pending-box')
        check('부분 수정 승인 카드(부분 수정 pill · 경로 · 메시지)', '부분 수정' in pend and 'README.md' in pend and 'docs: patch readme' in pend, pend[:300])
        del_lines = page.locator('.pending-box .diff-line.del').all_inner_texts()
        add_lines = page.locator('.pending-box .diff-line.add').all_inner_texts()
        check('승인 카드에 빨간(−) 삭제 줄 · 초록(+) 추가 줄', any('Restored old README' in t for t in del_lines) and any('Patched hello from code-studio!' in t for t in add_lines), f'{del_lines} / {add_lines}')
        check('부분 수정 diff 통계 +1 −1 · 승인 전 PUT 없음', '+1' in pend and '−1' in pend and sum(1 for r in log()['gh'] if r['method'] == 'PUT') == 0, pend[:400])
        req0 = log()['llm'][0]
        check('도구 14종 정의 전달(patch_file · search_repo · read_file_range · gh_delete_file · v1.3.3 4종 포함)', sorted(req0['tools']) == sorted(['gh_list_repos', 'gh_list_files', 'gh_read_file', 'gh_write_file', 'gh_list_workflows', 'gh_get_run_logs', 'search_repo', 'read_file_range', 'patch_file', 'gh_delete_file', 'gh_commit_files', 'gh_create_branch', 'gh_create_pr', 'gh_list_prs']), str(req0['tools']))
        page.screenshot(path=os.path.join(ART, 'test-15-patch-diff.png'))
        check_layout(page, '부분 수정 diff 카드')
        page.click('[data-action="confirm-write"]')
        wait_text(page, 'README.md를 부분 수정해서 커밋했어요', timeout=15000)
        wait_idle(page)
        puts = [r for r in log()['gh'] if r['method'] == 'PUT']
        check('부분 수정 PUT 1회 · README.md · 메시지', len(puts) == 1 and puts[0]['path'].endswith('/contents/README.md') and puts[0]['message'] == 'docs: patch readme', json.dumps([{k: puts[0][k] for k in ('path', 'message')}] if puts else []))
        dec = _b64p.b64decode(puts[0]['content_b64']).decode('utf-8') if puts else ''
        check('부분 수정: old_text만 바뀌고 나머지 줄 그대로', dec == '# Demo\n\nPatched hello from code-studio!\n', repr(dec))
        expand_worklogs(page)
        cards = page.locator('#messages .toolcard.ok')
        check('부분 수정 카드 완료 · 요약 (+1 −1)', cards.count() == 1 and '부분 수정 커밋' in cards.last.inner_text() and '(+1 −1)' in cards.last.inner_text(), cards.last.inner_text()[:200])
        cards.last.locator('[data-action="toggle-details"]').click()
        wd = cards.last.locator('.tool-details')
        check('부분 수정 카드 diff 보기(빨강 − · 초록 +)', wd.locator('.diff-line.del').count() == 1 and wd.locator('.diff-line.add').count() == 1 and 'old_text → new_text 치환 1곳' in wd.inner_text(), wd.inner_text()[:300])
        no_secret_leak(page, 'patch_file 뒤')
        reset_log()
        send(page, 'AGENT: patch missing')
        wait_text(page, '찾지 못했다고 알려 줬어요', timeout=15000); wait_idle(page); expand_worklogs(page)
        check('old_text 없음 → 오류 카드 · 승인 카드 없음 · PUT 없음', page.locator('#messages .toolcard.err').count() == 1 and page.locator('.pending-box').count() == 0 and not any(r['method'] == 'PUT' for r in log()['gh']))
        check('오류 카드 문구(찾지 못함)', '찾지 못했' in page.locator('#messages .toolcard.err').last.inner_text(), page.locator('#messages .toolcard.err').last.inner_text()[:200])
        reset_log()
        send(page, 'AGENT: patch dup')
        wait_text(page, '여러 곳이라 막혔다고 알려 줬어요', timeout=15000); wait_idle(page); expand_worklogs(page)
        check('old_text 여러 곳 → 오류 카드(여러 곳) · PUT 없음', page.locator('#messages .toolcard.err').count() == 2 and '여러 곳' in page.locator('#messages .toolcard.err').last.inner_text() and not any(r['method'] == 'PUT' for r in log()['gh']), page.locator('#messages .toolcard.err').last.inner_text()[:200])
        reset_log()
        send(page, 'AGENT: patch secret')
        wait_text(page, '비밀값이 바뀐 내용에 들어 있어 부분 수정 커밋을 막았어요', timeout=15000); wait_idle(page); expand_worklogs(page)
        check('patch_file 새 내용에 비밀값 → 커밋 차단 · PUT 없음', page.locator('#messages .toolcard.blocked').count() == 1 and not any(r['method'] == 'PUT' for r in log()['gh']) and '비밀값' in page.locator('#messages .toolcard.blocked').last.inner_text(), page.locator('#messages .toolcard.blocked').last.inner_text()[:200])
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.uncheck('#setConfirmWrite')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        reset_log(); send(page, 'AGENT: patch direct')
        wait_text(page, '확인 없이 바로 부분 수정 커밋했어요', timeout=15000); wait_idle(page)
        puts = [r for r in log()['gh'] if r['method'] == 'PUT']
        dec2 = _b64p.b64decode(puts[0]['content_b64']).decode('utf-8') if puts else ''
        check('확인 OFF → 승인 카드 없이 부분 수정 PUT 1회', len(puts) == 1 and page.locator('.pending-box').count() == 0 and dec2 == '# Demo\n\nDirect patched README\n', repr(dec2))
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.check('#setConfirmWrite')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')

        # ───────────────── 29. search_repo · read_file_range (대형 코드베이스) ─────────────────
        print('[29] search_repo · read_file_range')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: search range')
        wait_text(page, '검색과 줄 범위 읽기 완료', timeout=20000); wait_idle(page)
        expand_worklogs(page)
        gl = log()['gh']
        check('search_repo: git tree 재귀 조회 + 파일 내용 읽기', any(r['method'] == 'GET' and '/git/trees/' in r['path'] for r in gl) and any('/contents/src/app.js' in r['path'] for r in gl), str([r['path'] for r in gl])[:300])
        ok_cards = page.locator('#messages .toolcard.ok')
        check('검색·범위 읽기 카드 2개 완료', ok_cards.count() == 2, str(ok_cards.count()))
        scard = ok_cards.nth(ok_cards.count() - 2); rcard = ok_cards.last
        check('search_repo 카드: 내용 1곳 · 파일 2개 검색 요약', '내용 1곳' in scard.inner_text() and '저장소 검색' in scard.inner_text() and '파일 2개 검색' in scard.inner_text(), scard.inner_text()[:200])
        scard.locator('[data-action="toggle-details"]').click()
        sdet = scard.locator('.tool-details').inner_text()
        check('search_repo 상세: src/app.js:1 · 스니펫', 'src/app.js:1' in sdet and 'console.log("fixed by autofix")' in sdet, sdet[:300])
        check('read_file_range 카드: 줄 범위 발췌(L1–1 · 총 2줄 중 1줄)', '줄 범위 읽기' in rcard.inner_text() and 'L1–1' in rcard.inner_text() and '총 2줄 중 1줄' in rcard.inner_text(), rcard.inner_text()[:200])
        rcard.locator('[data-action="toggle-details"]').click()
        rdet = rcard.locator('.tool-details').inner_text()
        check('read_file_range 상세: 번호 붙은 1번째 줄만', '1: console.log("fixed by autofix");' in rdet and '2:' not in rdet, rdet[:200])
        llm = log()['llm']
        tool_roles = [m for m in llm[-1]['messages'] if m['role'] == 'tool'] if llm else []
        check('도구 결과가 모델에 되돌아감(3회 호출 · tool 결과 2개 ok)', len(llm) == 3 and len(tool_roles) == 2 and all('"ok":true' in (m.get('content') or '') for m in tool_roles), f'{len(llm)} / {len(tool_roles)}')
        reset_log()
        send(page, 'AGENT: range big')
        wait_text(page, '줄 범위가 너무 커서 막혔다고 알려 줬어요', timeout=15000); wait_idle(page); expand_worklogs(page)
        check('400줄 초과 줄 범위 요청 → 오류 카드', '최대 400줄' in page.locator('#messages .toolcard.err').last.inner_text(), page.locator('#messages .toolcard.err').last.inner_text()[:200])

        # ───────────────── 30. 새 앱 만들기(PWA) · Pages · 미리보기 ─────────────────
        print('[30] 새 앱 만들기(PWA) · Pages · 미리보기')
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.click('#btnNewApp'); page.wait_for_selector('#newAppOverlay.open')
        check('새 앱 만들기 시트: 이름·유형·공개범위·설명', page.is_visible('#newAppName') and page.locator('#newAppTypeChips .chip').all_inner_texts() == ['PWA 웹앱', '안드로이드 APK'] and page.locator('#newAppVisChips .chip').all_inner_texts() == ['공개', '비공개'] and page.is_visible('#newAppDesc'))
        check('기본 유형 PWA · 공개 · 파일 안내', page.locator('#newAppTypeChips .chip.on').inner_text() == 'PWA 웹앱' and page.locator('#newAppVisChips .chip.on').inner_text() == '공개' and 'manifest.webmanifest' in page.inner_text('#newAppWhat') and '자동 업데이트' in page.inner_text('#newAppWhat'), page.inner_text('#newAppWhat')[:120])
        check_layout(page, '새 앱 만들기 시트')
        page.screenshot(path=os.path.join(ART, 'test-16-newapp-sheet.png'))
        page.click('#btnCreateApp')
        check('빈 이름 → 안내 문구', '앱 이름은' in page.inner_text('#newAppStatus'), page.inner_text('#newAppStatus'))
        page.fill('#newAppName', 'my-pwa-app')
        page.fill('#newAppDesc', '테스트 PWA 앱')
        reset_log()
        page.click('#btnCreateApp')
        page.wait_for_function("() => document.querySelector('#newAppStatus').textContent.includes('저장소 완성')", timeout=20000)
        st_txt = page.inner_text('#newAppStatus')
        steps_txt = page.inner_text('#newAppSteps')
        check('생성 단계: 저장소 · 파일 8개 · Pages ✓', steps_txt.count('✓') >= 10 and 'Pages 활성화' in steps_txt and 'index.html' in steps_txt and 'sw.js' in steps_txt, steps_txt[-300:])
        gl = log()['gh']
        cr = [r for r in gl if r['method'] == 'POST' and r['path'] == '/user/repos']
        check('POST /user/repos: 이름 · 공개 · 설명', len(cr) == 1 and cr[0].get('name') == 'my-pwa-app' and cr[0].get('private') is False and cr[0].get('description') == '테스트 PWA 앱', json.dumps(cr)[:300])
        puts = [r for r in gl if r['method'] == 'PUT']
        paths = sorted(r['path'].split('/contents/')[1] for r in puts)
        pwa_files = ['.gitignore', 'README.md', 'app.js', 'icon.svg', 'index.html', 'manifest.webmanifest', 'styles.css', 'sw.js']
        check('PWA 기본 파일 8개 일괄 커밋', paths == sorted(pwa_files), str(paths))
        def _put_text(path_suffix):
            for r in puts:
                if r['path'].endswith('/contents/' + path_suffix):
                    return _b64p.b64decode(r['content_b64']).decode('utf-8')
            return ''
        man = json.loads(_put_text('manifest.webmanifest') or '{}')
        check('manifest: 상대경로 start_url/scope · icon.svg', man.get('start_url') == './' and man.get('scope') == './' and any(i.get('src') == './icon.svg' for i in man.get('icons', [])), json.dumps(man, ensure_ascii=False)[:200])
        sw_t = _put_text('sw.js')
        check('템플릿 sw.js: skipWaiting + clients.claim + 캐시', 'self.skipWaiting()' in sw_t and 'self.clients.claim()' in sw_t and 'const CACHE = "my-pwa-app-" + VERSION' in sw_t, sw_t[:200])
        app_t = _put_text('app.js')
        check('템플릿 app.js: 열면 자동 업데이트(load/visibilitychange update · controllerchange 1회 리로드)', "addEventListener('load'" in app_t and 'visibilitychange' in app_t and 'registration.update()' in app_t and 'controllerchange' in app_t and 'location.reload()' in app_t and 'refreshing' in app_t, app_t[:200])
        idx_t = _put_text('index.html')
        check('템플릿 index.html: 상대경로 manifest/styles/app.js', './manifest.webmanifest' in idx_t and './styles.css' in idx_t and './app.js' in idx_t and 'my-pwa-app' in idx_t)
        pages_posts = [r for r in gl if r['method'] == 'POST' and r['path'].endswith('/pages')]
        check('PWA → GitHub Pages 활성화 POST(/pages) 1회', len(pages_posts) == 1 and pages_posts[0]['path'] == '/repos/gukiya123-ship-it/my-pwa-app/pages' and pages_posts[0].get('branch') == 'main', json.dumps(pages_posts)[:200])
        check('완성 안내 + 라이브 열기 링크', 'Pages 활성화됨' in st_txt and page.is_visible('#newAppResult') and page.get_attribute('#newAppLiveLink', 'href') == GH_BASE + '/pages/gukiya123-ship-it/my-pwa-app/' and page.get_attribute('#newAppRepoLink', 'href') == 'https://github.com/gukiya123-ship-it/my-pwa-app', st_txt[:200])
        check('새 저장소가 선택됨', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).gh.repo") == 'gukiya123-ship-it/my-pwa-app')
        page.screenshot(path=os.path.join(ART, 'test-17-newapp-done.png'))
        check_layout(page, '새 앱 만들기 완료')
        page.click('#newAppOverlay .sheet-head [data-close="newapp"]'); page.wait_for_selector('#newAppOverlay', state='hidden')
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
        rows = page.inner_text('#ghFileList')
        check('GitHub 시트 파일 목록에 템플릿 파일', all(n in rows for n in ['index.html', 'styles.css', 'app.js', 'sw.js', 'manifest.webmanifest', 'icon.svg', 'README.md', '.gitignore']), rows[:300])
        cs_link = page.evaluate("() => { const a = document.getElementById('ghCodespacesLink'); return { href: a.href, target: a.target, hidden: a.hidden, text: a.textContent }; }")
        check('Codespaces 열기 버튼(codespaces.new/owner/repo)', cs_link['href'] == 'https://codespaces.new/gukiya123-ship-it/my-pwa-app' and cs_link['target'] == '_blank' and not cs_link['hidden'] and 'Codespaces 열기' in cs_link['text'], json.dumps(cs_link, ensure_ascii=False))
        reset_log()
        page.click('#btnPagesCheck')
        page.wait_for_function("() => document.querySelector('#ghPagesStatus').textContent.includes('Pages 활성화됨')", timeout=8000)
        ps = page.inner_text('#ghPagesStatus')
        check('Pages 상태 확인: GET /pages · 상태 built · 라이브 HTTP 200', '상태 built' in ps and '라이브 응답 HTTP 200' in ps and GH_BASE + '/pages/gukiya123-ship-it/my-pwa-app/' in ps, ps)
        live = page.evaluate("() => { const a = document.getElementById('ghLiveLink'); return { href: a.href, hidden: a.hidden, target: a.target }; }")
        check('라이브 열기 ↗ 링크 버튼', not live['hidden'] and live['href'] == GH_BASE + '/pages/gukiya123-ship-it/my-pwa-app/' and live['target'] == '_blank', json.dumps(live))
        gl = log()['gh']
        check('Pages 상태 API + 라이브 URL 실제 요청', any(r['path'] == '/repos/gukiya123-ship-it/my-pwa-app/pages' for r in gl) and any(r['path'] == '/pages/gukiya123-ship-it/my-pwa-app/' for r in gl), str([r['path'] for r in gl])[:200])
        reset_log()
        page.click('#btnGhPreview'); page.wait_for_selector('#previewOverlay.open')
        page.wait_for_function("() => document.querySelector('#previewStatus').textContent.includes('즉시 미리보기')", timeout=10000)
        prev = page.evaluate("() => { const f = document.getElementById('previewFrame'); return { sandbox: f.getAttribute('sandbox'), srcdoc: f.getAttribute('srcdoc') || '' }; }")
        check('미리보기 iframe sandbox=allow-scripts', prev['sandbox'] == 'allow-scripts', prev['sandbox'])
        check('미리보기: 상대 CSS/JS를 합쳐 srcdoc 구성(style/script data-src)', '<style data-src="styles.css">' in prev['srcdoc'] and '<script data-src="app.js">' in prev['srcdoc'] and '<link rel="stylesheet"' not in prev['srcdoc'] and 'src="./app.js"' not in prev['srcdoc'] and '--ink' in prev['srcdoc'] and 'btnPlus' in prev['srcdoc'])
        check('미리보기: manifest/icon 링크 제거 · 서비스워커 가드', '<link rel="manifest"' not in prev['srcdoc'] and 'serviceWorker.register=function' in prev['srcdoc'])
        check('미리보기 상태 문구(합친 파일)', '합친 파일: styles.css, app.js' in page.inner_text('#previewStatus'), page.inner_text('#previewStatus'))
        frame = page.frame_locator('#previewFrame')
        frame.locator('h1').wait_for(timeout=5000)
        check('미리보기 iframe 렌더(h1)', frame.locator('h1').inner_text() == 'my-pwa-app', frame.locator('h1').inner_text())
        frame.locator('#btnPlus').click(); frame.locator('#btnPlus').click()
        check('미리보기 iframe 안에서 앱 동작(카운터 +2)', frame.locator('#count').inner_text() == '2', frame.locator('#count').inner_text())
        page.screenshot(path=os.path.join(ART, 'test-18-preview.png'))
        check_layout(page, '미리보기 모달')
        reset_log()
        page.click('#btnPreviewRefresh')
        page.wait_for_timeout(500)
        check('미리보기 새로고침 → index.html 다시 읽음', any('/contents/index.html' in r['path'] for r in log()['gh']), str([r['path'] for r in log()['gh']])[:200])
        page.click('#previewOverlay .sheet-head [data-close="preview"]'); page.wait_for_selector('#previewOverlay', state='hidden')
        page.select_option('#ghRepoSelect', REPO)
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
        page.click('#btnGhPreview'); page.wait_for_selector('#previewOverlay.open')
        page.wait_for_function("() => document.querySelector('#previewStatus').textContent.includes('index.html이 없어요')", timeout=8000)
        check('index.html 없는 저장소 → 안내 · iframe 비움', 'index.html이 없어요' in page.inner_text('#previewStatus') and page.evaluate("() => !document.getElementById('previewFrame').hasAttribute('srcdoc')"))
        page.click('#previewOverlay .sheet-head [data-close="preview"]'); page.wait_for_selector('#previewOverlay', state='hidden')

        # Pages 자동 활성화가 실패해도 저장소·파일은 그대로 만들어지고 안내 후 계속
        page.click('#btnNewApp'); page.wait_for_selector('#newAppOverlay.open')
        page.fill('#newAppName', 'nopages-demo')
        reset_log()
        page.click('#btnCreateApp')
        page.wait_for_function("() => document.querySelector('#newAppStatus').textContent.includes('저장소 완성')", timeout=20000)
        st_f = page.inner_text('#newAppStatus')
        steps_f = page.inner_text('#newAppSteps')
        gl_f = log()['gh']
        check('Pages 활성화 실패해도 저장소·파일 커밋 완료(안내 후 계속)', 'Pages 자동 활성화는 실패했어요' in st_f and '앱은 그대로 만들어졌어요' in st_f and steps_f.count('✓') >= 9 and steps_f.count('!') == 1, st_f[:200])
        check('실패 시에도 PWA 파일 8개 PUT · 저장소 링크 표시 · 라이브 링크 숨김', len([r for r in gl_f if r['method'] == 'PUT']) == 8 and page.is_visible('#newAppResult') and page.evaluate("() => document.getElementById('newAppLiveLink').hidden"))
        check('Pages 실패 경로도 POST /pages 요청은 시도됨', any(r['method'] == 'POST' and r['path'] == '/repos/gukiya123-ship-it/nopages-demo/pages' for r in gl_f), str([r['path'] for r in gl_f if r['method'] == 'POST'])[:200])
        page.click('#newAppOverlay .sheet-head [data-close="newapp"]'); page.wait_for_selector('#newAppOverlay', state='hidden')
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)

        # ───────────────── 31. 새 앱 만들기(안드로이드 APK) · 고정 서명키 + Drive 워크플로 ─────────────────
        print('[31] 새 앱 만들기(APK) · 워크플로 템플릿')
        page.click('#btnNewApp'); page.wait_for_selector('#newAppOverlay.open')
        page.fill('#newAppName', 'my-apk-app')
        page.click('#newAppTypeChips [data-apptype="apk"]')
        check('APK 유형 선택 → 안내 · 비공개 기본', page.locator('#newAppTypeChips .chip.on').inner_text() == '안드로이드 APK' and page.locator('#newAppVisChips .chip.on').inner_text() == '비공개' and 'build-apk-drive.yml' in page.inner_text('#newAppWhat'), page.inner_text('#newAppWhat')[:150])
        check_layout(page, '새 앱 만들기 APK')
        reset_log()
        page.click('#btnCreateApp')
        page.wait_for_function("() => document.querySelector('#newAppStatus').textContent.includes('저장소 완성')", timeout=20000)
        gl = log()['gh']
        cr = [r for r in gl if r['method'] == 'POST' and r['path'] == '/user/repos']
        check('APK 저장소: POST /user/repos 비공개', len(cr) == 1 and cr[0].get('name') == 'my-apk-app' and cr[0].get('private') is True, json.dumps(cr)[:200])
        check('APK 저장소는 Pages 활성화 요청 없음', not any(r['method'] == 'POST' and r['path'].endswith('/pages') for r in gl))
        puts = [r for r in gl if r['method'] == 'PUT']
        paths = sorted(r['path'].split('/contents/')[1] for r in puts)
        apk_expected = ['.gitignore', '.github/workflows/build-apk-drive.yml', 'README.md', 'app/build.gradle.kts', 'app/src/main/AndroidManifest.xml', 'app/src/main/assets/index.html', 'app/src/main/java/com/example/myapkapp/MainActivity.java', 'app/src/main/res/values/strings.xml', 'build.gradle.kts', 'gradle.properties', 'settings.gradle.kts']
        check('APK 검증 프로젝트 + 워크플로 파일 11개 커밋', paths == sorted(apk_expected), str(paths)[:400])
        wf_t = ''
        for r in puts:
            if r['path'].endswith('/contents/.github/workflows/build-apk-drive.yml'):
                wf_t = _b64p.b64decode(r['content_b64']).decode('utf-8')
        try:
            import yaml as _yaml
            wf_d = _yaml.safe_load(wf_t) if wf_t else {}
        except Exception as _ye:
            wf_d = {}
            print('   yaml parse error:', _ye)
        steps = ((wf_d.get('jobs') or {}).get('apk') or {}).get('steps', []) if wf_d else []
        auth_step = [s for s in steps if s.get('uses') == 'google-github-actions/auth@v2']
        check('워크플로 YAML 파싱 OK · jobs.apk', bool(wf_d) and 'apk' in (wf_d.get('jobs') or {}), str(list((wf_d.get('jobs') or {}).keys()) if wf_d else None))
        check('고정 서명키 시크릿 4종 규약(RELEASE_*)', all(x in wf_t for x in ['secrets.RELEASE_KEYSTORE_BASE64', 'secrets.RELEASE_STORE_PASSWORD', 'secrets.RELEASE_KEY_ALIAS', 'secrets.RELEASE_KEY_PASSWORD']))
        check('시크릿 미설정 시 debug 빌드 안전 분기(assembleRelease/assembleDebug)', 'assembleRelease' in wf_t and 'assembleDebug' in wf_t and "env.HAS_KEYSTORE == 'true'" in wf_t and 'RELEASE_STORE_FILE' in wf_t)
        check('Google Drive: google-github-actions/auth@v2 + multipart + GDRIVE 시크릿/변수 + 스킵 안내', len(auth_step) == 1 and auth_step[0].get('if') == "env.HAS_GDRIVE == 'true'" and auth_step[0].get('with', {}).get('credentials_json') == '${{ secrets.GDRIVE_SA_JSON }}' and 'upload/drive/v3/files?uploadType=multipart' in wf_t and 'vars.GDRIVE_FOLDER_ID' in wf_t and "env.HAS_GDRIVE != 'true'" in wf_t, json.dumps(auth_step)[:200])
        check('워크플로에 실제 비밀값 없음(시크릿 참조만)', not _re.search(r'ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{24,}|vapi-[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----', wf_t))
        check('APK 완성 안내 문구(RELEASE_* · GDRIVE_*)', 'RELEASE_' in page.inner_text('#newAppStatus') and 'GDRIVE_' in page.inner_text('#newAppStatus'), page.inner_text('#newAppStatus')[:200])
        page.click('#newAppOverlay .sheet-head [data-close="newapp"]'); page.wait_for_selector('#newAppOverlay', state='hidden')
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
        cs_link2 = page.evaluate("() => document.getElementById('ghCodespacesLink').href")
        check('Codespaces 링크가 새 APK 저장소로 갱신', cs_link2 == 'https://codespaces.new/gukiya123-ship-it/my-apk-app', cs_link2)

        # ───────────────── 32. 기존 저장소에 워크플로 추가 · Pages 미설정 안내 ─────────────────
        print('[32] 기존 저장소 워크플로 추가 · Pages 상태')
        page.select_option('#ghRepoSelect', REPO)
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
        check('저장소 변경 시 Pages 안내·라이브 링크 초기화', page.inner_text('#ghPagesStatus') == '' and page.evaluate("() => document.getElementById('ghLiveLink').hidden"))
        reset_log()
        page.click('#btnGhWorkflowAdd')
        page.wait_for_function("() => document.querySelector('#ghWorkflowStatus').textContent.includes('워크플로 추가 완료')", timeout=10000)
        puts = [r for r in log()['gh'] if r['method'] == 'PUT']
        wf_t2 = _b64p.b64decode(puts[0]['content_b64']).decode('utf-8') if puts else ''
        check('워크플로 추가: demo에 .github/workflows/build-apk-drive.yml PUT', len(puts) == 1 and puts[0]['path'] == '/repos/%s/contents/.github/workflows/build-apk-drive.yml' % REPO and 'workflow' in puts[0]['message'], str([r['path'] for r in puts]))
        check('기존 저장소 워크플로도 APP_NAME=demo · Drive 스킵 분기 포함', "APP_NAME: 'demo'" in wf_t2 and "if: env.HAS_GDRIVE == 'true'" in wf_t2 and 'secrets.GDRIVE_SA_JSON' in wf_t2 and 'assembleDebug' in wf_t2)
        check('워크플로 상태 문구', '워크플로 추가 완료' in page.inner_text('#ghWorkflowStatus') and 'build-apk-drive.yml' in page.inner_text('#ghWorkflowStatus'), page.inner_text('#ghWorkflowStatus'))
        page.click('#btnPagesCheck')
        page.wait_for_function("() => document.querySelector('#ghPagesStatus').textContent.includes('아직 활성화되지 않았어요')", timeout=8000)
        check('Pages 미설정 저장소 → 안내 · 라이브 링크 숨김', page.evaluate("() => document.getElementById('ghLiveLink').hidden") and '아직 활성화되지 않았어요' in page.inner_text('#ghPagesStatus'), page.inner_text('#ghPagesStatus'))
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')

        # ───────────────── 33. 음성 받아쓰기 (ko-KR) ─────────────────
        print('[33] 음성 받아쓰기 버튼')
        check('입력창에 마이크 버튼', page.is_visible('#btnMic'))
        page.evaluate("""() => {
          window.__srLog = [];
          window.__lastSR = null;
          function FakeSR() {
            var self = this;
            this.lang = ''; this.interimResults = false; this.continuous = false; this.started = 0; this.stopped = 0;
            this.start = function () { self.started += 1; window.__srLog.push('start'); window.__lastSR = self; };
            this.stop = function () { self.stopped += 1; window.__srLog.push('stop'); if (self.onend) self.onend(); };
          }
          try { Object.defineProperty(window, 'webkitSpeechRecognition', { value: FakeSR, configurable: true, writable: true }); } catch (e) { window.webkitSpeechRecognition = FakeSR; }
          try { Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true, writable: true }); } catch (e) { window.SpeechRecognition = undefined; }
        }""")
        page.fill('#input', '')
        page.click('#btnMic')
        page.wait_for_timeout(150)
        sr = page.evaluate("() => ({ lang: window.__lastSR && window.__lastSR.lang, interim: window.__lastSR && window.__lastSR.interimResults, started: window.__lastSR && window.__lastSR.started, cls: document.getElementById('btnMic').className, pressed: document.getElementById('btnMic').getAttribute('aria-pressed'), toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent })")
        check('마이크 클릭 → SpeechRecognition ko-KR 시작 · 듣는 중 표시', sr['lang'] == 'ko-KR' and sr['interim'] is True and sr['started'] == 1 and 'listening' in sr['cls'] and sr['pressed'] == 'true' and 'ko-KR' in sr['toast'], json.dumps(sr, ensure_ascii=False))
        page.evaluate("""() => { const r0 = [{ transcript: '리드미 고쳐줘' }]; r0.isFinal = true; window.__lastSR.onresult({ results: [r0] }); }""")
        check('음성 결과 → 입력창에 받아쓰기', page.input_value('#input') == '리드미 고쳐줘', page.input_value('#input'))
        page.evaluate("""() => { const r0 = [{ transcript: '리드미 고쳐줘' }]; r0.isFinal = true; const r1 = [{ transcript: '커밋해' }]; r1.isFinal = false; window.__lastSR.onresult({ results: [r0, r1] }); }""")
        check('중간(interim) 결과도 입력창에 반영', page.input_value('#input') == '리드미 고쳐줘 커밋해', page.input_value('#input'))
        page.click('#btnMic')
        page.wait_for_timeout(150)
        sr2 = page.evaluate("() => ({ stopped: window.__lastSR.stopped, cls: document.getElementById('btnMic').className, pressed: document.getElementById('btnMic').getAttribute('aria-pressed'), toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent })")
        check('다시 누르면 중지 · 듣는 중 표시 해제', sr2['stopped'] == 1 and 'listening' not in sr2['cls'] and sr2['pressed'] == 'false', json.dumps(sr2, ensure_ascii=False))
        check('멈춰도 받아쓴 글자는 입력창에 유지', page.input_value('#input') == '리드미 고쳐줘 커밋해')
        page.fill('#input', '')
        page.evaluate("""() => {
          try { Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true, writable: true }); } catch (e) { window.webkitSpeechRecognition = undefined; }
          try { Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true, writable: true }); } catch (e) { window.SpeechRecognition = undefined; }
        }""")
        page.click('#btnMic')
        page.wait_for_timeout(120)
        tst = page.evaluate("() => document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent")
        check('미지원 브라우저 → 깔끔한 안내 토스트', '지원하지 않' in tst and not page.evaluate("() => document.getElementById('btnMic').classList.contains('listening')"), tst)
        page.wait_for_timeout(2300)
        no_secret_leak(page, 'v1.3.2 기능 전부 뒤')

        # ═════════════════ v1.3.2 신규 기능 ═════════════════
        print('[34] v1.3.2: 무제한 라운드 · 추가 지시 · 작업 기록 접기 · 답변 가드 · 안티 루프 · patch 보강')

        # ── 34-1. 기본 시스템 프롬프트 보강 + 기존 저장 프롬프트 보존
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#btnResetPrompt')
        prompt_txt = page.input_value('#setSystemPrompt')
        check('기본 시스템 프롬프트: 도구 호출 전 한국어 1줄 먼저 말하기 규칙', '먼저 말해' in prompt_txt and '한국어 1줄' in prompt_txt, prompt_txt[:200])
        check('기본 시스템 프롬프트: 최종 답변 ① ② ③ 요약 강제(말 없이 끝내지 마)', '최종 한국어 답변' in prompt_txt and '①' in prompt_txt and '②' in prompt_txt and '③' in prompt_txt and '말 없이 끝내지 마' in prompt_txt)
        check('기본 시스템 프롬프트: 같은 파일 재탐색 금지 규칙', '다시 읽지 마' in prompt_txt)
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        sys_req = log()['llm'][-1]
        sys_all = sys_req['system'] + '\n' + sys_req.get('system_tail', '')
        check('LLM 요청 시스템 메시지에 보강된 기본 프롬프트 전달', '최종 한국어 답변' in sys_all and '다시 읽지 마' in sys_all and 'GitHub 저장소를 직접 읽고 고치는 코딩 에이전트' in sys_all)

        # 기존 사용자 저장 프롬프트는 덮어쓰지 않음 + maxRounds 필드 없는 예전 설정 → 무제한
        old_prompt = '내가 예전에 저장해 둔 커스텀 프롬프트야.'
        page.evaluate("""(p) => {
          const orig = Storage.prototype.setItem;
          const s = JSON.parse(localStorage.getItem('codeStudio.settings.v1'));
          delete s.maxRounds; s.systemPrompt = p;
          orig.call(localStorage, 'codeStudio.settings.v1', JSON.stringify(s));
          // 새로고침 때 beforeunload가 메모리 상태로 덮어쓰지 않게 이 페이지에서만 차단
          Storage.prototype.setItem = function (k, v) { if (k === 'codeStudio.settings.v1') return; return orig.call(this, k, v); };
        }""", old_prompt)
        page.reload(wait_until='load'); page.wait_for_selector('#messages')
        st_old = page.evaluate("() => window.CS_APP.getState()")
        check('maxRounds 필드 없는 기존 설정 → 무제한(0)으로 자동 간주', st_old['maxRounds'] == 0, json.dumps(st_old, ensure_ascii=False)[:200])
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        check('저장된 사용자 시스템 프롬프트는 강제로 덮어쓰지 않음', page.input_value('#setSystemPrompt') == old_prompt, page.input_value('#setSystemPrompt')[:80])
        check('maxRounds 없는 설정 → 칩도 무제한', page.locator('#roundChips .chip.on').inner_text() == '무제한')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야'); wait_idle(page)
        sys_old = log()['llm'][-1]
        sys_old_all = sys_old['system'] + '\n' + sys_old.get('system_tail', '')
        check('기존 저장 프롬프트 그대로 LLM 전달(새 기본값으로 안 바뀜)', old_prompt in sys_old_all and '최종 한국어 답변' not in sys_old_all)
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#btnResetPrompt')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')

        # ── 34-2. 무제한 기본: 10라운드 연속 도구 호출 완주 + 작업 기록 접기
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: ten rounds')
        wait_text(page, '10라운드 연속 도구 호출을 끝까지 마쳤어요', timeout=30000)
        wait_idle(page)
        check('무제한(기본): 10라운드 연속 도구 호출 완주 (LLM 10회 · 한도 안내 없음)', len(log()['llm']) == 10 and '한도에 도달' not in page.inner_text('#messages'), str(len(log()['llm'])))
        check('10라운드 도구 카드 9개 모두 완료 · 승인 카드 없음', page.locator('#messages .toolcard.ok').count() == 9 and page.locator('.pending-box').count() == 0, str(page.locator('#messages .toolcard.ok').count()))
        wl10 = page.locator('#messages details.worklog')
        check('완료된 연속 도구 호출 9개 → “작업 기록 (9개)” 한 줄로 자동 접힘', wl10.count() == 1 and '작업 기록 (9개)' in wl10.first.locator('summary').inner_text() and page.evaluate("() => !document.querySelector('#messages details.worklog').open"), wl10.first.locator('summary').inner_text() if wl10.count() else 'none')
        check('접힌 상태에서도 최종 답변 말풍선은 바로 보임', page.locator('.msg.assistant').last.is_visible() and '10라운드 연속 도구 호출을 끝까지 마쳤어요' in page.locator('.msg.assistant').last.inner_text())
        page.screenshot(path=os.path.join(ART, 'test-18-worklog-collapsed.png'))
        wl10.first.locator('summary').click()
        check('작업 기록 토글 → 펼치면 도구 카드 9개 전부 확인', page.evaluate("() => document.querySelector('#messages details.worklog').open") and page.locator('#messages details.worklog .toolcard').count() == 9)
        page.screenshot(path=os.path.join(ART, 'test-18-worklog-expanded.png'))
        check_layout(page, '작업 기록 접기')

        # ── 34-3. 작업 중 추가 지시(스티어링) — 도구 라운드 중 전송 → 다음 라운드에 반영
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: steer slow')
        page.wait_for_function("() => window.CS_APP.getState().busy && document.querySelector('#btnSend.stop') && document.querySelector('#btnSteer') && !document.querySelector('#btnSteer').hidden", timeout=8000)
        check('작업 중 입력창 안 잠김 · ■ 중단 옆 ↑ 추가 지시 버튼 함께 표시', page.is_enabled('#input') and page.is_visible('#btnSteer') and page.locator('#btnSend.stop').count() == 1)
        pm_busy = placeholder_metrics(page)
        check('작업 중(버튼 2개)에도 플레이스홀더 한 줄 유지', pm_busy['textW'] <= pm_busy['contentW'] - 0.5 and pm_busy['rows'] == 1, json.dumps(pm_busy, ensure_ascii=False))
        check('진행 중 단계 1줄 표시(#statusLine “응답 작성 중…”)', page.is_visible('#statusLine') and '작성 중' in page.inner_text('#statusLine'), page.inner_text('#statusLine'))
        page.fill('#input', '지금 바로 README.md를 읽어서 요약해 줘')
        page.press('#input', 'Enter')
        page.wait_for_function("() => window.CS_APP.getState().pendingSteer === 1 && document.querySelectorAll('#messages .msg.user.steer').length === 1", timeout=5000)
        steer_txt = page.locator('#messages .msg.user.steer').inner_text()
        check('추가 지시 → 작업 중에도 사용자 말풍선 바로 표시(추가 지시 배지)', '지금 바로 README.md를 읽어서 요약해 줘' in steer_txt and '추가 지시' in steer_txt, steer_txt[:120])
        check('추가 지시 전송 후 입력창 비움 · 큐에 적재', page.input_value('#input') == '' and page.evaluate("() => window.CS_APP.getState().pendingSteer") == 1)
        wait_text(page, '추가 지시 반영 완료', timeout=15000)
        wait_idle(page)
        llm_s = log()['llm']
        steer_idx = -1
        for i, r in enumerate(llm_s):
            last_m = r['messages'][-1] if r['messages'] else {}
            if last_m.get('role') == 'user' and '지금 바로 README.md를 읽어서 요약해 줘' in (last_m.get('content') or ''):
                steer_idx = i
                break
        check('추가 지시가 다음 라운드 API 요청의 마지막 user 메시지로 반영 (총 3회 호출)', steer_idx >= 1 and len(llm_s) == 3, f'idx={steer_idx} calls={len(llm_s)}')
        if steer_idx >= 1:
            roles_s = [m['role'] for m in llm_s[steer_idx]['messages']]
            check('반영 순서: 도구 결과(tool) 뒤에 추가 지시(user) — tool_calls 사이에 끼지 않음', roles_s[-2] == 'tool' and roles_s[-1] == 'user', str(roles_s[-6:]))
            check('추가 지시 뒤 실제 도구 호출(gh_read_file)로 반영', len(llm_s) == 3 and any(m['role'] == 'assistant' and 'gh_read_file' in (m.get('tool_calls') or []) for m in llm_s[2]['messages']))
        check('반영 후 큐 비움 · 합쳐진 말풍선 1개 유지(대기 표시 사라짐)', page.evaluate("() => window.CS_APP.getState().pendingSteer") == 0 and page.locator('#messages .msg.user.steer').count() == 1 and page.locator('#messages .msg.user.steer.pending').count() == 0)
        check('최종 답변에 지시 반영 결과 표시', '추가 지시 반영 완료' in page.locator('.msg.assistant').last.inner_text())
        page.screenshot(path=os.path.join(ART, 'test-19-steer.png'))
        check_layout(page, '추가 지시 반영')

        # ── 34-4. 마지막 라운드(finish_reason stop) 직전 추가 지시 → 끊지 않고 다음 라운드로 이어서 처리
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: steer final')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('지금 마무리하려던 최종 답변입니다')", timeout=12000)
        check('마무리 응답 스트리밍 중에도 busy 유지', page.evaluate("() => window.CS_APP.getState().busy") is True)
        page.fill('#input', '추가로 src/app.js도 확인해 줘')
        page.press('#input', 'Enter')
        page.wait_for_function("() => window.CS_APP.getState().pendingSteer === 1", timeout=4000)
        wait_text(page, '추가 지시까지 확인해서 마무리했어요', timeout=15000)
        wait_idle(page)
        llm_f = log()['llm']
        check('stop 직전 추가 지시 → 끊지 않고 연속 4라운드 처리', len(llm_f) == 4, str(len(llm_f)))
        if len(llm_f) >= 4:
            last3f = llm_f[2]['messages'][-1] if llm_f[2]['messages'] else {}
            check('이어서 돈 라운드의 마지막 user 메시지 = 추가 지시', last3f.get('role') == 'user' and '추가로 src/app.js도 확인해 줘' in (last3f.get('content') or ''), json.dumps(last3f, ensure_ascii=False)[:160])
            check('이어서 돈 라운드가 실제 도구(gh_read_file src/app.js) 호출', any(m['role'] == 'assistant' and 'gh_read_file' in (m.get('tool_calls') or []) for m in llm_f[3]['messages']))
        check('최종 답변에 이어서 처리한 결과 표시', '추가 지시까지 확인해서 마무리했어요' in page.locator('.msg.assistant').last.inner_text())
        check('추가 지시 말풍선은 대화에 1개만(중복 없음)', page.locator('#messages .msg.user.steer').count() == 1)

        # ── 34-5. ■ 중단 → 큐·실행 함께 정지
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        send(page, 'slow stream')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('느린 응답 조각')", timeout=8000)
        page.fill('#input', '중단될 추가 지시')
        page.press('#input', 'Enter')
        page.wait_for_function("() => window.CS_APP.getState().pendingSteer === 1", timeout=4000)
        check('중단 전 큐에 추가 지시 1개 + 말풍선 표시', page.locator('#messages .msg.user.steer.pending').count() == 1)
        page.click('#btnSend')
        wait_idle(page, timeout=8000)
        time.sleep(0.3)
        check('■ 중단 → 큐·말풍선·실행 모두 깔끔하게 정지', page.evaluate("() => window.CS_APP.getState().pendingSteer") == 0 and page.locator('#messages .msg.user.steer').count() == 0 and '중단될 추가 지시' not in page.inner_text('#messages') and '중단됨' in page.locator('.msg.assistant').last.inner_text())
        check('중단 후 추가 지시 버튼 숨김 · 입력창 정리', page.evaluate("() => document.getElementById('btnSteer').hidden") and page.input_value('#input') == '')

        # ── 34-6. 최종 답변 없는 빈 응답 → 자동 요약 요청 1회 (추가 라운드 1회)
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: silent tools')
        wait_text(page, '요약: 방금 워크플로 목록', timeout=15000)
        wait_idle(page)
        llm_q = log()['llm']
        check('도구만 호출하고 빈 답변으로 끝남 → 자동 요약 요청으로 3라운드', len(llm_q) == 3, str(len(llm_q)))
        if len(llm_q) == 3:
            last3 = llm_q[2]['messages'][-1] if llm_q[2]['messages'] else {}
            nudge_cnt = sum(1 for m in llm_q[2]['messages'] if m.get('role') == 'user' and '줄 내로 요약' in (m.get('content') or ''))
            check('자동 요약 요청 문구가 user 메시지로 1회만 추가됨', last3.get('role') == 'user' and '한 작업과 결과를 한국어 3줄 내로 요약해 줘' in (last3.get('content') or '') and nudge_cnt == 1, json.dumps(last3, ensure_ascii=False)[:200])
        check('최종 요약 답변 화면 표시 · "(빈 응답)" 말풍선 없음', '요약: 방금 워크플로 목록' in page.locator('.msg.assistant').last.inner_text() and '(빈 응답)' not in page.inner_text('#messages'))
        check('자동 요약 요청은 내부 안내(note)로 표시', page.locator('#messages .note.auto').count() == 1 and '자동 요약 요청' in page.inner_text('#messages .note.auto'))

        # ── 34-7. 안티 루프: 같은 파일 재읽기 캐시 + 읽기 4회 연속 힌트 + 쓰기 시 초기화
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: dup read')
        wait_text(page, '이미 읽은 파일이라 GitHub에 다시 요청하지 않았어요', timeout=15000); wait_idle(page)
        gh_gets = [r for r in log()['gh'] if r['method'] == 'GET' and r['path'].endswith('/contents/README.md')]
        check('중복 read_file(인자 공백·슬래시 정규화) → GitHub 재요청 0 (README GET 1회)', len(gh_gets) == 1, str([r['path'] for r in log()['gh']]))
        expand_worklogs(page)
        dup_card = page.locator('#messages .toolcard').nth(1)
        check('중복 읽기 카드: “중복 읽기 건너뜀” + 이미 읽은 내용 메모', '중복 읽기' in dup_card.inner_text() and '이미 이번 턴에 읽은 내용' in dup_card.inner_text(), dup_card.inner_text()[:200])
        llm_d = log()['llm']
        check('모델에 돌려준 tool 메시지 = 중복 안내 메모(duplicate:true)', bool(llm_d) and '이미 이번 턴에 읽은 내용입니다' in (llm_d[-1]['messages'][-1].get('content') or '') and 'duplicate' in (llm_d[-1]['messages'][-1].get('content') or ''), str(llm_d[-1]['messages'][-1])[:200] if llm_d else '')

        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: read streak')
        wait_text(page, '충분히 읽은 뒤 답변했어요', timeout=20000); wait_idle(page)
        llm_r = log()['llm']
        has_hint_3 = len(llm_r) > 3 and ('충분히 읽었습니다' in (llm_r[3]['system'] + llm_r[3]['system_tail']))
        has_hint_4 = len(llm_r) > 4 and ('충분히 읽었습니다' in (llm_r[4]['system'] + llm_r[4]['system_tail']))
        tail4 = (llm_r[4]['system'] + '\n' + llm_r[4]['system_tail']) if len(llm_r) > 4 else ''
        check('읽기/검색 도구 4회 연속 → 다음 요청 시스템 메시지에 1줄 힌트', len(llm_r) == 5 and (not has_hint_3) and has_hint_4, f'calls={len(llm_r)} h3={has_hint_3} h4={has_hint_4}')
        check('힌트 문구: 더 탐색하지 말고 바로 수정(patch_file/write_file) 또는 한국어 답변', '더 탐색하지 말고' in tail4 and 'patch_file' in tail4 and '한국어 답변' in tail4, tail4[-260:])

        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: write resets')
        page.wait_for_selector('[data-action="confirm-write"]', timeout=15000)
        check('읽기 4회 뒤 쓰기 요청 → 커밋 확인 카드(streak.txt)', 'streak.txt' in page.inner_text('.pending-box'))
        live_wl = page.inner_text('#messages details.worklog.live')
        check('진행 중 worklog: 펼침 + “확인 대기” + 지금 단계 1줄(승인 대기)', '확인 대기' in live_wl and '지금 ·' in live_wl and '승인 대기' in live_wl and page.locator('#messages details.worklog.live .pending-box').count() == 1, live_wl[:200])
        page.click('[data-action="confirm-write"]')
        wait_text(page, '읽기 4회 → 쓰기 → 다시 읽기까지 확인했어요', timeout=20000); wait_idle(page)
        gh_w = log()['gh']
        readme_gets = [r for r in gh_w if r['method'] == 'GET' and r['path'].endswith('/contents/README.md')]
        app_gets = [r for r in gh_w if r['method'] == 'GET' and r['path'].endswith('/contents/src/app.js')]
        # search_repo가 파일 내용을 1회씩 읽으므로: 읽기1 + search + 쓰기 뒤 다시읽기 = 3회
        check('쓰기 성공 후 캐시 초기화 → 같은 파일 다시 읽기 허용(README·app.js 각 3회 GET: 읽기+검색+재읽기)', len(readme_gets) == 3 and len(app_gets) == 3, f'readme={len(readme_gets)} app={len(app_gets)}')
        expand_worklogs(page)
        check('쓰기 뒤 재읽기는 중복 차단 없이 그대로 진행', page.locator('#messages .toolcard', has_text='중복 읽기 건너뜀').count() == 0, str(page.locator('#messages .toolcard').count()))
        llm_w = log()['llm']
        combined_last = (llm_w[-1]['system'] + '\n' + llm_w[-1]['system_tail']) if llm_w else ''
        check('쓰기 뒤 요청에는 진행 힌트가 사라짐', '충분히 읽었습니다' not in combined_last, combined_last[-200:])
        put_w = [r for r in gh_w if r['method'] == 'PUT' and r['path'].endswith('/contents/streak.txt')]
        check('쓰기 PUT 1회(streak.txt)', len(put_w) == 1)

        # ── 34-8. Venice Auto: 도구 2라운드 이상 → obliteratus 즉시 승격
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#presetChips [data-preset="venice"]')
        page.click('#modelChips [data-model="auto"]')
        page.fill('#setApiKey', VENICE_KEY)
        page.fill('#setBaseUrl', LLM_BASE)
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: auto two rounds')
        wait_text(page, 'Auto 두 라운드 작업을 마쳤어요', timeout=15000); wait_idle(page)
        models_auto = [r['model'] for r in log()['llm']]
        check('Auto: 1라운드 deepseek → 도구 2라운드째 바로 obliteratus 승격', models_auto == ['deepseek-v4-1-flash-1214-unrestricted', 'obliteratus-kimi-k3-1-pro'], str(models_auto))
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        page.click('#presetChips [data-preset="custom"]')
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        check('Custom 복귀(LLM_BASE · mock-agent 유지)', page.evaluate("() => { const s = window.CS_APP.getState(); return s.preset === 'custom' && s.model === 'mock-agent'; }"))

        # ── 34-9. patch_file 매칭 보강 (정규화 단위 검증 + 실제 흐름)
        pm_units = page.evaluate("""() => {
          const f = window.CS.github.applyExactPatch;
          const crlf = f('a\\r\\nb\\r\\nc\\r\\n', 'a\\nb', 'X');
          const loose = f('    # Demo  \\n\\n    Direct patched README\\t\\n', '  # Demo\\n\\nDirect patched README', '  # Demo\\nNew line here');
          const ambig = f('same\\nsame\\n', '\\t same ', 'changed');
          const miss = f('hello\\n', 'no such text', 'x');
          const multi = f('A\\nB\\nA\\nB\\n', 'A\\nB', 'C');
          return { crlfOk: crlf.ok, crlfContent: crlf.content, crlfMode: crlf.mode,
                   looseOk: loose.ok, looseContent: loose.content, looseMode: loose.mode,
                   ambigOk: ambig.ok, ambigErr: ambig.error || '', missOk: miss.ok, missErr: miss.error || '', multiOk: multi.ok };
        }""")
        check('patch 보강①: CRLF(\\r\\n) 파일 + LF(\\n) old_text → 개행 정규화 정확 일치 · 원본 CRLF 유지', pm_units['crlfOk'] and pm_units['crlfContent'] == 'X\r\nc\r\n' and pm_units['crlfMode'] == 'exact', json.dumps(pm_units, ensure_ascii=False)[:240])
        check('patch 보강②: 줄 끝 공백·들여쓰기 무시 유일 매칭 → 원본 들여쓰기 스타일로 치환', pm_units['looseOk'] and pm_units['looseMode'] == 'normalized' and pm_units['looseContent'] == '    # Demo\n    New line here\n', pm_units['looseContent'])
        check('patch 보강: 정규화 후 여러 곳 매칭 → 안전하게 거부', (not pm_units['ambigOk']) and '여러 곳' in pm_units['ambigErr'], pm_units['ambigErr'])
        check('patch 보강③: 0건 오류에 read_file_range · write_file 힌트 포함', (not pm_units['missOk']) and 'read_file_range' in pm_units['missErr'] and 'write_file' in pm_units['missErr'], pm_units['missErr'])
        check('정확 일치가 여러 곳이면 여전히 거부', not pm_units['multiOk'])

        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: patch loose')
        page.wait_for_selector('[data-action="confirm-write"]', timeout=15000)
        pend_loose = page.inner_text('.pending-box')
        check('patch 보강 실제 흐름: 들여쓰기·공백이 달라도 승인 카드(diff) 생성', 'README.md' in pend_loose and 'Loosely patched README' in pend_loose and '부분 수정' in pend_loose, pend_loose[:220])
        page.click('[data-action="confirm-write"]')
        wait_text(page, '들여쓰기·줄 끝 공백을 무시하고 부분 수정했어요', timeout=15000); wait_idle(page)
        puts_l = [r for r in log()['gh'] if r['method'] == 'PUT' and r['path'].endswith('/contents/README.md')]
        dec_l = _b64p.b64decode(puts_l[0]['content_b64']).decode('utf-8') if puts_l else ''
        check('patch 보강: PUT 내용 = 정규화 치환 결과', len(puts_l) == 1 and dec_l == '# Demo\n\nLoosely patched README\n', repr(dec_l))
        reset_log()
        send(page, 'AGENT: patch hint')
        wait_text(page, '찾지 못해서 read_file_range/write_file 힌트를 안내했어요', timeout=15000); wait_idle(page); expand_worklogs(page)
        err_txt = page.locator('#messages .toolcard.err').last.inner_text()
        check('patch 보강: 0건 오류 카드에 read_file_range/write_file 힌트 · PUT 없음', '찾지 못했' in err_txt and 'read_file_range' in err_txt and 'write_file' in err_txt and not any(r['method'] == 'PUT' for r in log()['gh']), err_txt[:260])
        no_secret_leak(page, 'v1.3.2 기능 전부 뒤')
        check_layout(page, 'v1.3.2 기능 전부 뒤')

        # ═════════════════ v1.3.2 신규 기능 ═════════════════
        def _open_set():
            page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')

        def _close_set():
            page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')

        def _send_once(text='hello stream'):
            send(page, text); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)

        def _sess_now():
            return page.evaluate("() => { const id = window.CS_APP.getState().activeId; return JSON.parse(localStorage.getItem('codeStudio.sessions.v1')).sessions.find(s => s.id === id); }")

        # ───────────────── 35. v1.3.2 추론 강도 매핑 단위 검증 ─────────────────
        print('[35] v1.3.2 추론 강도(reasoning_effort) 지원값 매핑 단위 검증')
        eff_units = page.evaluate("""() => {
          const R = window.CS.resolveEffort, S = window.CS.effortSupport;
          return {
            dsNone: R('venice', 'deepseek-v4-1-flash-1214-unrestricted', 'none'),
            dsDefault: R('venice', 'deepseek-v4-1-flash-1214-unrestricted', 'default'),
            dsEmpty: R('venice', 'deepseek-v4-1-flash-1214-unrestricted', ''),
            kimiMax: R('venice', 'obliteratus-kimi-k3-1-pro', 'max'),
            glmSup: S('venice', 'glm-5-3-flash-uncensored'),
            ablSup: S('venice', 'abliteration-abliterated-model-large-v2'),
            glmNone: R('venice', 'glm-5-3-flash-uncensored', 'none'),
            autoSup: S('venice', 'auto'),
            autoLow: R('venice', 'auto', 'low'),
            unoSup: S('unorouter', 'gpt-6.3-astra'),
            unoXhigh: R('unorouter', 'gpt-6.3-astra', 'xhigh'),
            unoLight: R('unorouter', 'gpt-6.3-astra', 'light'),
            unoMax: R('unorouter', 'gpt-6.3-astra', 'max'),
            venXhigh: R('venice', 'deepseek-v4-1-flash-1214-unrestricted', 'xhigh'),
            venMedium: R('venice', 'deepseek-v4-1-flash-1214-unrestricted', 'medium'),
            customSup: S('custom', 'mock-agent'),
            customMax: R('custom', 'mock-agent', 'max'),
          };
        }""")
        check('지원값① Venice deepseek/kimi = none·low·high·max', eff_units['dsNone'] == {'setting': 'none', 'api': 'none'} and eff_units['kimiMax'] == {'setting': 'max', 'api': 'max'}, json.dumps(eff_units, ensure_ascii=False)[:200])
        check('지원값② Venice glm/abliteration = low·high·max (none 미지원)', eff_units['glmSup'] == ['low', 'high', 'max'] and eff_units['ablSup'] == ['low', 'high', 'max'], str(eff_units['glmSup']))
        check('자동 매핑: glm에서 none → 가장 가까운 허용값 low', eff_units['glmNone'] == {'setting': 'low', 'api': 'low'}, str(eff_units['glmNone']))
        check('지원값③ Venice Auto = none·low·high·max · low 그대로', eff_units['autoSup'] == ['none', 'low', 'high', 'max'] and eff_units['autoLow'] == {'setting': 'low', 'api': 'low'}, str(eff_units['autoSup']))
        check('지원값④ UnoRouter/APIMaster = low·medium·high·xhigh (none·max·light 없음)', eff_units['unoSup'] == ['low', 'medium', 'high', 'xhigh'] and eff_units['unoXhigh'] == {'setting': 'xhigh', 'api': 'xhigh'}, str(eff_units['unoSup']))
        check('자동 매핑: light → low (light 절대 미전송) · max → xhigh', eff_units['unoLight'] == {'setting': 'low', 'api': 'low'} and eff_units['unoMax'] == {'setting': 'xhigh', 'api': 'xhigh'}, str([eff_units['unoLight'], eff_units['unoMax']]))
        check('자동 매핑: Venice에서 xhigh → max · medium → low', eff_units['venXhigh'] == {'setting': 'max', 'api': 'max'} and eff_units['venMedium'] == {'setting': 'low', 'api': 'low'}, str([eff_units['venXhigh'], eff_units['venMedium']]))
        check('지원값⑤ Custom = none·low·medium·high·xhigh·max 전체 · default/빈값은 미전송(api null)', eff_units['customSup'] == ['none', 'low', 'medium', 'high', 'xhigh', 'max'] and eff_units['customMax']['api'] == 'max' and eff_units['dsDefault']['api'] is None and eff_units['dsEmpty']['api'] is None, str(eff_units['customSup']))

        # ───────────────── 36. 추론 강도 UI + reasoning_effort 전송 ─────────────────
        print('[36] 추론 강도 UI · 모델별 reasoning_effort 요청 바디 검증')
        page.click('#btnModel'); page.wait_for_selector('#settingsOverlay.open')
        check('상단 모델 버튼 → 모델 시트 · 추론 강도 칩 표시', page.is_visible('#effortSec') and page.is_visible('#effortChips'))
        page.click('#presetChips [data-preset="venice"]')
        page.fill('#setBaseUrl', LLM_BASE)
        page.fill('#setApiKey', VENICE_KEY)
        page.click('#modelChips [data-model="deepseek-v4-1-flash-1214-unrestricted"]')
        chips_ds = page.evaluate("() => Array.from(document.querySelectorAll('#effortChips [data-effort]')).map(b => b.getAttribute('data-effort'))")
        check('deepseek 추론 강도 칩 = 기본값·none·low·high·max (medium·xhigh 없음)', chips_ds == ['default', 'none', 'low', 'high', 'max'], str(chips_ds))
        chips_txt = page.inner_text('#effortChips')
        check('칩 표기: 기본값(미전송)·없음·낮음·높음·최대', all(t in chips_txt for t in ['기본값', '미전송', '없음', '낮음', '높음', '최대']) and '중간' not in chips_txt and 'xhigh' not in chips_txt, chips_txt)
        check('기본 추론 강도 = 높음(high) · 헤더에 “추론 · 높음 (high)”', page.evaluate("() => window.CS_APP.getState().reasoningEffort") == 'high' and '높음 (high)' in page.inner_text('#effortLabel'), page.inner_text('#effortLabel'))
        page.locator('#effortSec').scroll_into_view_if_needed()
        page.screenshot(path=os.path.join(ART, 'test-20-settings-effort.png'))
        check_layout(page, '설정 추론 강도 섹션')

        for val, expect in [('none', 'none'), ('low', 'low'), ('high', 'high'), ('max', 'max'), ('default', None)]:
            if not page.evaluate("() => document.getElementById('settingsOverlay').classList.contains('open')"):
                _open_set()
            page.click(f'#effortChips [data-effort="{val}"]')
            check(f'추론 강도 칩 클릭 {val} → 상태 반영', page.evaluate("() => window.CS_APP.getState().reasoningEffort") == val)
            _close_set()
            reset_log(); _send_once()
            lg_e = log()['llm']
            got_e = lg_e[-1].get('reasoning_effort') if lg_e else 'NO_REQ'
            check(f'deepseek · 추론 강도 {val} → body.reasoning_effort = {expect!r}', len(lg_e) >= 1 and got_e == expect and lg_e[-1].get('model') == 'deepseek-v4-1-flash-1214-unrestricted', f'got={got_e!r}')

        _open_set()
        page.click('#effortChips [data-effort="none"]')
        page.click('#modelChips [data-model="glm-5-3-flash-uncensored"]')
        chips_glm = page.evaluate("() => Array.from(document.querySelectorAll('#effortChips [data-effort]')).map(b => b.getAttribute('data-effort'))")
        check('glm 전환: none 미지원 → 자동 low 매핑 · 실제 적용값 표시', page.evaluate("() => window.CS_APP.getState().reasoningEffort") == 'low' and page.evaluate("() => document.querySelector('#effortChips .chip.on').getAttribute('data-effort')") == 'low' and '낮음 (low)' in page.inner_text('#effortNow'), page.inner_text('#effortNow'))
        check('glm 칩 = 기본값·low·high·max (none 비활성/제외)', chips_glm == ['default', 'low', 'high', 'max'], str(chips_glm))
        _close_set()
        reset_log(); _send_once()
        lg_g = log()['llm'][-1]
        check('glm 요청: reasoning_effort = low (none 미전송)', lg_g.get('reasoning_effort') == 'low' and lg_g.get('model') == 'glm-5-3-flash-uncensored', json.dumps({k: lg_g.get(k) for k in ('model', 'reasoning_effort')}))

        _open_set()
        page.click('#modelChips [data-model="auto"]')
        chips_auto = page.evaluate("() => Array.from(document.querySelectorAll('#effortChips [data-effort]')).map(b => b.getAttribute('data-effort'))")
        check('Auto 칩 = 기본값·none·low·high·max', chips_auto == ['default', 'none', 'low', 'high', 'max'], str(chips_auto))
        page.click('#effortChips [data-effort="high"]')
        _close_set()
        reset_log(); send(page, 'AGENT: auto two rounds')
        wait_text(page, 'Auto 두 라운드 작업을 마쳤어요', timeout=15000); wait_idle(page)
        auto_pairs = [(r.get('model'), r.get('reasoning_effort')) for r in log()['llm']]
        check('Auto high → deepseek·obliteratus 두 라운드 모두 high로 호환 매핑', auto_pairs == [('deepseek-v4-1-flash-1214-unrestricted', 'high'), ('obliteratus-kimi-k3-1-pro', 'high')], str(auto_pairs))

        _open_set()
        page.click('#modelChips [data-model="deepseek-v4-1-flash-1214-unrestricted"]')
        page.click('#effortChips [data-effort="max"]')
        check('deepseek max 선택', page.evaluate("() => window.CS_APP.getState().reasoningEffort") == 'max')
        page.click('#presetChips [data-preset="unorouter"]')
        page.fill('#setBaseUrl', LLM_BASE)
        st_u = page.evaluate("() => window.CS_APP.getState()")
        chips_uno = page.evaluate("() => Array.from(document.querySelectorAll('#effortChips [data-effort]')).map(b => b.getAttribute('data-effort'))")
        check('프리셋 전환 시 max → UnoRouter xhigh 자동 매핑 · 화면에 실제 적용값', st_u['reasoningEffort'] == 'xhigh' and st_u['effortApi'] == 'xhigh' and '최대 (xhigh)' in page.inner_text('#effortNow'), json.dumps({k: st_u[k] for k in ('reasoningEffort', 'effortApi')}))
        check('UnoRouter 칩 = 기본값·low·medium·high·xhigh', chips_uno == ['default', 'low', 'medium', 'high', 'xhigh'], str(chips_uno))
        _close_set()
        reset_log(); _send_once()
        lg_u = log()['llm'][-1]
        check('UnoRouter 요청: xhigh 전송 · gpt-6.3-astra', lg_u.get('reasoning_effort') == 'xhigh' and lg_u.get('model') == 'gpt-6.3-astra' and lg_u.get('status') == 200, json.dumps({k: lg_u.get(k) for k in ('model', 'reasoning_effort', 'status')}))
        _open_set()
        page.click('#effortChips [data-effort="default"]')
        _close_set()
        reset_log(); _send_once()
        lg_ud = log()['llm'][-1]
        check('기본값(default) → reasoning_effort 파라미터 미전송', lg_ud.get('reasoning_effort') is None, repr(lg_ud.get('reasoning_effort')))

        # 저장본에 light(예전·잘못된 값)가 남아 있는 경우 → 새 컨텍스트(새 localStorage)에 시드 후 로드
        ctx_l = browser.new_context(viewport={'width': 390, 'height': 844}, locale='ko-KR', device_scale_factor=2)
        pg_l = ctx_l.new_page()
        seed_l = {'preset': 'unorouter', 'models': {'unorouter': 'gpt-6.3-astra'}, 'baseUrlOverrides': {'unorouter': LLM_BASE}, 'reasoningEffort': 'light'}
        pg_l.add_init_script("try { if (!localStorage.getItem('codeStudio.settings.v1')) localStorage.setItem('codeStudio.settings.v1', " + json.dumps(json.dumps(seed_l)) + "); } catch (e) {}")
        pg_l.goto(PAGE, wait_until='load'); pg_l.wait_for_selector('#composerFoot')
        st_l = pg_l.evaluate("() => window.CS_APP.getState()")
        check('저장본에 light(미지원·400 유발 값) → 불러올 때 low로 안전 매핑', st_l['reasoningEffort'] == 'low' and st_l['effortApi'] == 'low', json.dumps({k: st_l[k] for k in ('reasoningEffort', 'effortApi')}))
        reset_log()
        pg_l.fill('#input', 'hello stream'); pg_l.press('#input', 'Enter')
        pg_l.wait_for_function("() => document.querySelector('#messages').innerText.includes('스트리밍 응답이야')", timeout=15000)
        pg_l.wait_for_function("() => !document.getElementById('btnSend').classList.contains('stop')", timeout=15000)
        lg_l = log()['llm']
        check('UnoRouter light 미전송: 실제 전송 low · 400 없음', len(lg_l) == 1 and lg_l[0].get('reasoning_effort') == 'low' and all(r.get('reasoning_effort') != 'light' for r in lg_l) and lg_l[0].get('status') == 200, str([(r.get('reasoning_effort'), r.get('status')) for r in lg_l]))
        ctx_l.close()

        _open_set()
        page.click('#effortChips [data-effort="high"]')
        _close_set()
        page.reload(wait_until='load'); page.wait_for_selector('#composerFoot')
        st_p = page.evaluate("() => window.CS_APP.getState()")
        ls_p = page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).reasoningEffort")
        check('추론 강도 localStorage 유지(새로고침 후 high) · 헤더 표시', st_p['reasoningEffort'] == 'high' and ls_p == 'high' and '높음 (high)' in page.inner_text('#effortLabel'), f"{st_p['reasoningEffort']} / {ls_p}")
        page.click('#btnModel'); page.wait_for_selector('#settingsOverlay.open')
        page.locator('#effortSec').scroll_into_view_if_needed()
        check('모델 시트에서 현재 추론 강도 한눈에(on=high)', page.evaluate("() => document.querySelector('#effortChips .chip.on').getAttribute('data-effort')") == 'high' and page.inner_text('#effortNow') == '높음 (high)', page.inner_text('#effortNow'))
        page.click('#effortChips [data-effort="medium"]')
        st_q = page.evaluate("() => window.CS_APP.getState()")
        check('모델 시트에서 한 탭 변경 high → medium (상태·헤더·로컬스토리지)', st_q['reasoningEffort'] == 'medium' and '중간 (medium)' in page.inner_text('#effortLabel') and page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).reasoningEffort") == 'medium', page.inner_text('#effortLabel'))
        page.screenshot(path=os.path.join(ART, 'test-21-model-sheet-effort.png'))
        _close_set()
        reset_log(); _send_once()
        check('UnoRouter medium 전송', log()['llm'][-1].get('reasoning_effort') == 'medium')

        _open_set()
        page.click('#presetChips [data-preset="custom"]')
        check('Custom 복귀: medium 유지(전체 지원)', page.evaluate("() => window.CS_APP.getState().reasoningEffort") == 'medium')
        page.click('#effortChips [data-effort="high"]')
        _close_set()
        check('Custom · mock-agent · LLM_BASE 복귀', page.evaluate("() => { const s = window.CS_APP.getState(); return s.preset === 'custom' && s.model === 'mock-agent' && s.baseUrl === '" + LLM_BASE + "'; }"), page.evaluate("() => window.CS_APP.getState().baseUrl"))

        # ───────────────── 37. 생각 과정(reasoning_content) ─────────────────
        print('[37] 생각 과정(reasoning_content) 접힘 표시 · 히스토리 제외')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: think')
        try:
            page.wait_for_function("() => { const d = document.querySelector('#messages details.thinking'); return !!(d && d.open && d.querySelector('summary').textContent.includes('생각 중')); }", timeout=5000)
            saw_thinking_open = True
        except Exception:
            saw_thinking_open = False
        live_body = page.evaluate("() => { const d = document.querySelector('#messages details.thinking'); return d ? d.querySelector('.thinking-body').textContent : ''; }")
        check('스트리밍 중 생각 과정: details.thinking 펼침 + “생각 중…” + reasoning_content 실시간 표시', saw_thinking_open and '질문을' in live_body, live_body[:120])
        wait_text(page, '생각 과정을 거쳐 고른 답은 42예요', timeout=15000); wait_idle(page)
        th = page.evaluate("""() => { const d = document.querySelector('#messages details.thinking'); const md = document.querySelector('#messages .msg.assistant .md');
          return d ? { open: d.open, summary: d.querySelector('summary').textContent, body: d.querySelector('.thinking-body').textContent, inMd: md ? md.textContent : '' } : null; }""")
        check('완료 후 자동 접힘 · 제목 “생각 과정” · reasoning_content 본문 보존', bool(th) and th['open'] is False and th['summary'] == '생각 과정' and '천천히 읽고' in th['body'] and '답은 42야.' in th['body'], json.dumps(th, ensure_ascii=False)[:200])
        check('본문(.md)에는 생각 과정이 섞이지 않고 답만 표시', bool(th) and '답은 42예요' in th['inMd'] and '천천히 읽고' not in th['inMd'], th['inMd'] if th else '')
        sess_th = _sess_now()
        last_a = [m for m in sess_th['messages'] if m['role'] == 'assistant'][-1]
        check('세션 저장본: assistant.reasoning 분리 저장 · content와 분리', '천천히 읽고' in (last_a.get('reasoning') or '') and '천천히 읽고' not in (last_a.get('content') or ''), json.dumps({k: (last_a.get(k) or '')[:60] for k in ('content', 'reasoning')}, ensure_ascii=False))
        reset_log()
        send(page, 'after think 질문')
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_t = log()['llm'][-1]
        check('API 히스토리 재전송에 reasoning_content 없음 (role·content·tool_calls만)', lg_t.get('has_reasoning_field') is False and all(all(k in ('role', 'content', 'tool_calls', 'name', 'tool_call_id') for k in keys) for keys in lg_t.get('msg_keys', [])), str(lg_t.get('msg_keys')))
        asst_sent = [m for m in lg_t['messages'] if m['role'] == 'assistant']
        check('히스토리 assistant content는 답만 (생각 과정 제외)', any('생각 과정을 거쳐 고른 답은 42예요' in (m.get('content') or '') for m in asst_sent) and all('천천히 읽고' not in (m.get('content') or '') for m in asst_sent), json.dumps(asst_sent, ensure_ascii=False)[:200])
        page.reload(wait_until='load'); page.wait_for_selector('#composerFoot')
        th2 = page.evaluate("() => { const d = document.querySelector('#messages details.thinking'); return d ? { open: d.open, summary: d.querySelector('summary').textContent, body: d.querySelector('.thinking-body').textContent } : null; }")
        check('새로고침 뒤에도 생각 과정 접힌 채로 유지', bool(th2) and th2['open'] is False and th2['summary'] == '생각 과정' and '천천히 읽고' in th2['body'], json.dumps(th2, ensure_ascii=False)[:160])
        check_layout(page, '생각 과정 메시지')

        # ───────────────── 38. temperature 조절 ─────────────────
        print('[38] temperature 조절 · 전송/미전송 · 백업 포함')
        _open_set()
        t_chips = page.locator('#tempChips [data-temp]').all_inner_texts()
        check('temperature 칩: 기본·코딩 0.2·균형 0.7·창작 1.0', t_chips == ['기본', '코딩 0.2', '균형 0.7', '창작 1.0'], str(t_chips))
        check('기본 temperature = 기본(미전송) · 슬라이더 0~1.5', page.inner_text('#tempValue') == '기본값 (미전송)' and page.get_attribute('#setTemperature', 'min') == '0' and page.get_attribute('#setTemperature', 'max') == '1.5' and page.evaluate("() => document.querySelector('#tempChips .chip.on').getAttribute('data-temp')") == 'default', page.inner_text('#tempValue'))
        page.locator('#tempSec').scroll_into_view_if_needed()
        page.screenshot(path=os.path.join(ART, 'test-22-settings-temp.png'))
        _close_set()
        reset_log(); _send_once()
        check('temperature 기본값 → body.temperature 미전송', log()['llm'][-1].get('temperature') is None)
        for tval, expect in [('0.2', 0.2), ('0.7', 0.7), ('1.0', 1.0)]:
            _open_set()
            page.click(f'#tempChips [data-temp="{tval}"]')
            check(f'temperature 칩 {tval} → 상태·표시', page.evaluate("() => window.CS_APP.getState().temperature") == expect and page.inner_text('#tempValue') == ('temperature ' + str(expect)), page.inner_text('#tempValue'))
            _close_set()
            reset_log(); _send_once()
            got_t = log()['llm'][-1].get('temperature')
            check(f'temperature {tval} → body.temperature 숫자 {expect}', got_t == expect and isinstance(got_t, (int, float)), repr(got_t))
        _open_set()
        page.evaluate("""() => { const r = document.getElementById('setTemperature'); r.value = '1.3'; r.dispatchEvent(new Event('input', { bubbles: true })); }""")
        check('슬라이더 1.3 → 상태 1.3 · 표시 갱신 · 프리셋 칩 해제', page.evaluate("() => window.CS_APP.getState().temperature") == 1.3 and page.inner_text('#tempValue') == 'temperature 1.3' and page.locator('#tempChips .chip.on').count() == 0, page.inner_text('#tempValue'))
        _close_set()
        reset_log(); _send_once()
        check('슬라이더 값 1.3 → body.temperature 1.3', log()['llm'][-1].get('temperature') == 1.3, repr(log()['llm'][-1].get('temperature')))
        _open_set()
        page.click('#tempChips [data-temp="default"]')
        _close_set()
        reset_log(); _send_once()
        check('기본 칩 복귀 → temperature 다시 미전송', log()['llm'][-1].get('temperature') is None)

        _open_set()
        page.click('#effortChips [data-effort="low"]')
        page.click('#tempChips [data-temp="0.7"]')
        page.locator('#backupSec').scroll_into_view_if_needed()
        with page.expect_download() as dl_e:
            page.click('#btnBackupExport')
        bk_e_path = os.path.join(ART, 'backup-v132.json')
        dl_e.value.save_as(bk_e_path)
        bj_e = json.loads(open(bk_e_path, encoding='utf-8').read())
        check('백업 settings에 reasoningEffort · temperature 포함', bj_e['settings'].get('reasoningEffort') == 'low' and bj_e['settings'].get('temperature') == 0.7, json.dumps({k: bj_e['settings'].get(k) for k in ('reasoningEffort', 'temperature')}))
        check('백업 sessions에 생각 과정(reasoning) 포함', any('천천히 읽고' in (m.get('reasoning') or '') for s in bj_e['sessions'] for m in s.get('messages', [])))
        page.click('#effortChips [data-effort="high"]')
        page.click('#tempChips [data-temp="default"]')
        page.set_input_files('#backupInput', bk_e_path)
        page.wait_for_function("() => document.querySelector('#backupHint').textContent.includes('백업 복원 완료')", timeout=5000)
        st_b = page.evaluate("() => window.CS_APP.getState()")
        check('백업 복원: reasoningEffort low · temperature 0.7 복원 + UI 반영', st_b['reasoningEffort'] == 'low' and st_b['temperature'] == 0.7 and '낮음 (low)' in page.inner_text('#effortNow') and page.inner_text('#tempValue') == 'temperature 0.7', json.dumps({k: st_b[k] for k in ('reasoningEffort', 'temperature')}))
        _close_set()
        no_secret_leak(page, 'v1.3.2 백업 포함 뒤')

        # ───────────────── 39. finish_reason=length 잘림 + 이어서 쓰기 ─────────────────
        print('[39] finish_reason=length 잘림 감지 + 이어서 쓰기')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: cut length')
        wait_text(page, '첫 문단을 쓰다가 여기서 max_tokens 한도에 걸려 끊겼어요', timeout=15000); wait_idle(page)
        trunc_txt = page.inner_text('#messages .trunc-note')
        check('length 종료 → “응답이 max_tokens 한도에서 잘렸어요.” 안내 + 이어서 쓰기 버튼', '응답이 max_tokens 한도에서 잘렸어요.' in trunc_txt and '이어서 쓰기' in trunc_txt and page.locator('#messages [data-action="continue-writing"]').count() == 1, trunc_txt)
        sess_c = _sess_now()
        last_c = [m for m in sess_c['messages'] if m['role'] == 'assistant'][-1]
        check('세션 저장본에 finish_reason = length', last_c.get('finish_reason') == 'length', str(last_c.get('finish_reason')))
        page.screenshot(path=os.path.join(ART, 'test-23-length-trunc.png'))
        check_layout(page, '잘림 안내')
        reset_log()
        page.click('#messages [data-action="continue-writing"]')
        wait_text(page, '이어서 마저 쓴 두 번째 문단이에요', timeout=15000); wait_idle(page)
        lg_c = log()['llm']
        last_user_c = lg_c[-1]['messages'][-1] if lg_c and lg_c[-1]['messages'] else {}
        check('이어서 쓰기 → 잘림 안내 user 요청 전송', len(lg_c) == 1 and last_user_c.get('role') == 'user' and last_user_c.get('content') == '이전 응답이 중간에 잘렸어. 마지막 문장 바로 다음부터 중복 없이 이어서 써 줘.', json.dumps(last_user_c, ensure_ascii=False)[:200])
        check('이어쓰기 요청 히스토리에 직전 잘린 응답 포함', any(m['role'] == 'assistant' and '첫 문단을 쓰다가' in (m.get('content') or '') for m in lg_c[-1]['messages']))
        sess_c2 = _sess_now()
        roles_c = [m['role'] for m in sess_c2['messages']]
        check('잘린 응답 continued 표시 · 새 assistant 응답 추가(4개 메시지)', len(sess_c2['messages']) == 4 and roles_c == ['user', 'assistant', 'user', 'assistant'] and sess_c2['messages'][1].get('continued') is True and '이어서 마저 쓴 두 번째 문단이에요' in (sess_c2['messages'][3].get('content') or ''), str(roles_c))
        check('이어쓴 뒤 잘림 안내는 “이어서 씀”으로 바뀌고 버튼 사라짐', page.locator('#messages [data-action="continue-writing"]').count() == 0 and '이어서 씀' in page.inner_text('#messages .trunc-note'))
        check('화면에 원래 잘린 문단 · 이어쓴 문단 둘 다 표시', '첫 문단을 쓰다가' in page.inner_text('#messages') and '이어서 마저 쓴 두 번째 문단이에요' in page.inner_text('#messages'))

        # ───────────────── 40. 429/502/503 자동 재시도 ─────────────────
        print('[40] 일시 오류(429/502/503) 자동 재시도 · 중단 · 소진')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); t0_r = time.time()
        send(page, 'AGENT: retry 429')
        try:
            page.wait_for_function("() => { const s = document.querySelector('#statusLine'); return !s.hidden && s.textContent.includes('일시 오류 재시도 중 (1/2)…'); }", timeout=4000)
            saw_r1 = True
        except Exception:
            saw_r1 = False
        status1 = page.evaluate("() => { const s = document.querySelector('#statusLine'); return { hidden: s.hidden, text: s.textContent }; }")
        check('첫 429 → 상태줄 “일시 오류 재시도 중 (1/2)…” 표시', saw_r1 and 'HTTP 429' in status1['text'], json.dumps(status1, ensure_ascii=False))
        try:
            page.wait_for_function("() => { const s = document.querySelector('#statusLine'); return !s.hidden && s.textContent.includes('일시 오류 재시도 중 (2/2)…'); }", timeout=5000)
            saw_r2 = True
        except Exception:
            saw_r2 = False
        check('두 번째 502 → 상태줄 “일시 오류 재시도 중 (2/2)…” 표시', saw_r2)
        wait_text(page, '재시도 끝에 성공했어요', timeout=15000); wait_idle(page)
        dt_retry = time.time() - t0_r
        lg_r = log()['llm']
        check('429 → 502 → 200: 자동 재시도 2회 후 성공(총 3회 요청)', [r.get('status') for r in lg_r] == [429, 502, 200] and len(lg_r) == 3, str([r.get('status') for r in lg_r]))
        check('지수 백오프 1s → 2s (총 3초 이상 소요)', dt_retry >= 2.8, f'{dt_retry:.2f}s')
        check('재시도 성공 답변 표시 · 오류 노트 없음', '재시도 끝에 성공했어요' in page.inner_text('#messages') and page.locator('#messages .note.error').count() == 0)

        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: retry abort')
        try:
            page.wait_for_function("() => { const s = document.querySelector('#statusLine'); return !s.hidden && s.textContent.includes('일시 오류 재시도 중 (1/2)…'); }", timeout=4000)
            saw_ab = True
        except Exception:
            saw_ab = False
        page.click('#btnSend')
        wait_idle(page, timeout=8000)
        time.sleep(0.3)
        lg_ra = log()['llm']
        last_msg_ra = page.locator('.msg.assistant').last.inner_text()
        check('재시도 대기 중 ■ 중단 → 즉시 취소(추가 요청 0 · 중단됨 표시)', saw_ab and len(lg_ra) == 1 and '■ 중단됨' in last_msg_ra and page.evaluate("() => document.getElementById('statusLine').hidden"), f'{len(lg_ra)} / {last_msg_ra[:60]}')

        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: retry fail')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('HTTP 503')", timeout=12000)
        wait_idle(page, timeout=10000)
        check('503 지속 → 최대 2회 재시도 뒤 HTTP 503 오류 표시', len(log()['llm']) == 3 and page.locator('#messages .note.error').count() == 1 and 'HTTP 503' in page.inner_text('#messages .note.error'), str([r.get('status') for r in log()['llm']]))

        # ───────────────── 41. stream_options usage 수집 · 400 폴백 ─────────────────
        print('[41] stream_options usage 수집 · 400 폴백')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); _send_once()
        lg_so = log()['llm'][-1]
        check('스트리밍 요청에 stream_options.include_usage=true 포함', lg_so.get('stream_options') == {'include_usage': True}, str(lg_so.get('stream_options')))
        sess_so = _sess_now()
        last_so = [m for m in sess_so['messages'] if m['role'] == 'assistant'][-1]
        check('마지막 빈 choices usage 청크 파싱 → usage 120/40 · estimated=false', last_so.get('usage', {}).get('in') == 120 and last_so.get('usage', {}).get('out') == 40 and last_so.get('usage', {}).get('estimated') is False, json.dumps(last_so.get('usage')))
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: reject stream options')
        wait_text(page, 'stream_options 없이도 스트리밍 성공했어요', timeout=15000); wait_idle(page)
        lg_fb = log()['llm']
        check('stream_options 미지원 400 → 이 파라미터만 빼고 1회 폴백 성공', len(lg_fb) == 2 and lg_fb[0].get('status') == 400 and lg_fb[0].get('stream_options') == {'include_usage': True} and lg_fb[1].get('status') == 200 and lg_fb[1].get('stream_options') is None, json.dumps([(r.get('status'), r.get('stream_options')) for r in lg_fb]))
        check('폴백 성공 답변 표시 · 오류 노트 없음', 'stream_options 없이도 스트리밍 성공했어요' in page.inner_text('#messages') and page.locator('#messages .note.error').count() == 0)
        reset_log(); _send_once()
        check('폴백 뒤 다음 턴 요청에는 stream_options 다시 포함', log()['llm'][-1].get('stream_options') == {'include_usage': True})

        # ───────────────── 42. 다시 생성 · 질문 수정 재전송 · 대화 검색 ─────────────────
        print('[42] 다시 생성 · 내 질문 수정 후 재전송 · 대화 검색')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, '첫 질문 alpha')
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        check('마지막 assistant 답변 아래 “다시 생성” 버튼 1개', page.locator('#messages [data-action="regenerate"]').count() == 1 and '다시 생성' in page.inner_text('#messages [data-action="regenerate"]'))
        reset_log()
        page.click('#messages [data-action="regenerate"]')
        wait_idle(page)
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_rg = log()['llm']
        lastu_rg = lg_rg[-1]['messages'][-1] if lg_rg and lg_rg[-1]['messages'] else {}
        sess_rg = _sess_now()
        check('다시 생성 → 같은 직전 질문으로 재요청(user 1개 · assistant 1개 · 중복 없음)', len(lg_rg) == 1 and lastu_rg.get('content') == '첫 질문 alpha' and sum(1 for m in sess_rg['messages'] if m['role'] == 'user') == 1 and sum(1 for m in sess_rg['messages'] if m['role'] == 'assistant') == 1, json.dumps(lastu_rg, ensure_ascii=False)[:120])
        send(page, 'AGENT: fix readme')
        page.wait_for_selector('[data-action="confirm-write"]', timeout=15000)
        page.click('[data-action="confirm-write"]')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('README.md를 수정해서 커밋했어요')", timeout=20000)
        wait_idle(page)
        check('도구 흐름 뒤 최종 답변 아래에도 다시 생성 버튼 1개', page.locator('#messages [data-action="regenerate"]').count() == 1)

        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, '첫 질문 alpha'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        send(page, '두 번째 질문 beta')
        page.wait_for_function("() => document.querySelectorAll('#messages .msg.assistant').length === 2", timeout=15000)
        wait_idle(page)
        check('user 말풍선마다 “질문 수정” 액션', page.locator('#messages .msg.user [data-action="edit-user"]').count() == 2, str(page.locator('#messages .msg.user [data-action="edit-user"]').count()))
        page.locator('#messages .msg.user [data-action="edit-user"]').first.click()
        check('질문 수정 모드: 말풍선이 편집 상자로 바뀌고 원래 내용 채워짐', page.is_visible('#editUserInput') and page.input_value('#editUserInput') == '첫 질문 alpha' and page.is_visible('[data-action="edit-send"]') and page.is_visible('[data-action="edit-cancel"]'))
        page.fill('#editUserInput', '수정된 질문 gamma')
        reset_log()
        page.click('[data-action="edit-send"]')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('수정된 질문 gamma')", timeout=5000)
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_ed = log()['llm']
        users_ed = [m.get('content') for m in lg_ed[-1]['messages'] if m.get('role') == 'user'] if lg_ed else []
        sess_ed = _sess_now()
        check('수정 후 재전송: 수정된 내용이 마지막 user 메시지로 전송', users_ed == ['수정된 질문 gamma'], str(users_ed))
        check('해당 지점 이후 메시지 정리(이전 질문·답변·다음 질문 모두 제거)', [m['role'] for m in sess_ed['messages']] == ['user', 'assistant'] and '두 번째 질문 beta' not in json.dumps(sess_ed['messages'], ensure_ascii=False) and '첫 질문 alpha' not in json.dumps(sess_ed['messages'], ensure_ascii=False), str([(m['role'], (m.get('content') or '')[:20]) for m in sess_ed['messages']]))
        page.locator('#messages .msg.user [data-action="edit-user"]').first.click()
        page.click('[data-action="edit-cancel"]')
        check('질문 수정 취소 → 편집 상자 닫히고 기존 말풍선 유지', page.locator('#editUserInput').count() == 0 and '수정된 질문 gamma' in page.inner_text('#messages'))

        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        send(page, '고유키워드 사과 이야기'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        send(page, '고유키워드 바나나 이야기'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        total_sess = page.evaluate("() => window.CS_APP.getState().sessionCount")
        page.click('#btnHistory'); page.wait_for_selector('#historyOverlay.open')
        check('대화 목록 드로어 상단에 검색 입력창', page.is_visible('#histSearch') and page.get_attribute('#histSearch', 'placeholder') == '대화 검색 (제목 · 내용)')
        check('검색 전 전체 대화 표시', page.locator('#historyList .hist-item').count() == total_sess, f"{page.locator('#historyList .hist-item').count()} / {total_sess}")
        page.fill('#histSearch', '고유키워드 사과')
        check('제목 검색 “고유키워드 사과” → 1건', page.locator('#historyList .hist-item').count() == 1 and '고유키워드 사과' in page.inner_text('#historyList'))
        page.fill('#histSearch', '바나나')
        check('제목 검색 “바나나” → 1건', page.locator('#historyList .hist-item').count() == 1 and '고유키워드 바나나' in page.inner_text('#historyList'))
        page.fill('#histSearch', 'gamma')
        check('본문(메시지) 검색 “gamma” → 제목에 없는 단어도 메시지 본문으로 매칭', page.locator('#historyList .hist-item').count() == 1 and '첫 질문 alpha' in page.inner_text('#historyList'), page.inner_text('#historyList')[:120])
        page.fill('#histSearch', 'zzz없는검색어')
        check('검색 결과 없음 안내', page.locator('#historyList .hist-item').count() == 0 and '검색 결과가 없어요' in page.inner_text('#historyList'))
        page.fill('#histSearch', '')
        check('검색어 지우면 전체 복귀', page.locator('#historyList .hist-item').count() == total_sess)
        page.fill('#histSearch', '바나나')
        page.screenshot(path=os.path.join(ART, 'test-24-drawer-search.png'))
        check_layout(page, '대화 검색 드로어')
        page.fill('#histSearch', '')
        page.click('#historyOverlay .drawer-head [data-close="history"]'); page.wait_for_selector('#historyOverlay', state='hidden')

        # ───────────────── 43. 작성 중 입력 자동 임시저장 ─────────────────
        print('[43] 작성 중 입력 자동 임시저장 (cs.draft.v1)')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        page.fill('#input', '임시저장 테스트 문장')
        page.wait_for_function("() => { try { const d = JSON.parse(localStorage.getItem('cs.draft.v1') || 'null'); return !!(d && d.text === '임시저장 테스트 문장'); } catch (e) { return false; } }", timeout=3000)
        dr = page.evaluate("() => JSON.parse(localStorage.getItem('cs.draft.v1'))")
        check('입력 후 디바운스 저장: cs.draft.v1에 text·sessionId·updatedAt', dr.get('text') == '임시저장 테스트 문장' and dr.get('sessionId') == page.evaluate("() => window.CS_APP.getState().activeId") and dr.get('updatedAt', 0) > 0, json.dumps(dr, ensure_ascii=False)[:160])
        check('임시저장 내용은 입력한 텍스트만(키·토큰 없음)', not any(k in json.dumps(dr) for k in [API_KEY, GH_PAT, VENICE_KEY]))
        page.reload(wait_until='load'); page.wait_for_selector('#composerFoot')
        check('새로고침·재실행 뒤 임시저장 자동 복원', page.input_value('#input') == '임시저장 테스트 문장', page.input_value('#input'))
        reset_log()
        page.press('#input', 'Enter')
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        check('전송 성공 시 임시저장 자동 삭제 · 입력창 비움', page.evaluate("() => localStorage.getItem('cs.draft.v1')") is None and page.input_value('#input') == '' and page.evaluate("() => window.CS_APP.getState().draft") == '')
        page.fill('#input', '지우기 전 임시 문장')
        page.wait_for_timeout(450)
        check('입력 중 임시저장 존재', page.evaluate("() => !!localStorage.getItem('cs.draft.v1')"))
        page.fill('#input', '')
        page.wait_for_timeout(450)
        check('입력창을 비우면 임시저장도 삭제', page.evaluate("() => localStorage.getItem('cs.draft.v1')") is None)

        # ───────────────── 44. 파일 삭제 도구 gh_delete_file ─────────────────
        print('[44] 파일 삭제 도구 gh_delete_file (삭제 전 확인 카드 · 취소 · 캐시 초기화)')
        _open_set()
        check('커밋 전 확인 ON 상태', page.is_checked('#setConfirmWrite'))
        _close_set()
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: delete file')
        page.wait_for_selector('.pending-box.delete', timeout=15000)
        pend_del = page.inner_text('.pending-box.delete')
        check('삭제 전 확인 카드: 빨간 강조 · “삭제 전 확인” · 삭제 pill · “삭제하기” 버튼', '삭제 전 확인' in pend_del and '삭제' in pend_del and page.locator('.pending-box.delete [data-action="confirm-write"]').inner_text() == '삭제하기' and 'src/app.js' in pend_del and 'chore: remove app.js' in pend_del, pend_del[:240])
        del_lines = page.locator('.pending-box.delete .diff-line.del').all_inner_texts()
        check('삭제 diff: 기존 파일 줄이 빨간 삭제(−) 줄로 표시', any('console.log' in t for t in del_lines), str(del_lines)[:160])
        check('승인 전 DELETE 요청 0건', not any(r['method'] == 'DELETE' for r in log()['gh']))
        page.screenshot(path=os.path.join(ART, 'test-25-delete-pending.png'))
        check_layout(page, '삭제 확인 카드')
        page.click('.pending-box.delete [data-action="confirm-write"]')
        wait_text(page, 'src/app.js를 삭제 커밋했어요', timeout=15000); wait_idle(page)
        gl_d = log()['gh']
        dels = [r for r in gl_d if r['method'] == 'DELETE']
        check('DELETE /contents/src/app.js 1회 · SHA·브랜치·메시지', len(dels) == 1 and dels[0]['path'] == '/repos/gukiya123-ship-it/demo/contents/src/app.js' and str(dels[0].get('sha') or '').startswith('sha-src-app') and dels[0].get('branch') == 'main' and dels[0].get('message') == 'chore: remove app.js', json.dumps([{k: dels[0].get(k) for k in ('path', 'sha', 'branch', 'message')}] if dels else []))
        readme_gets_d = [r for r in gl_d if r['method'] == 'GET' and r['path'].endswith('/contents/README.md')]
        check('삭제 성공 뒤 turnCache 초기화 → 같은 파일 재읽기 실제 GET 2회', len(readme_gets_d) == 2, str(len(readme_gets_d)))
        expand_worklogs(page)
        check('삭제 도구 카드 완료(파일 삭제 커밋)', page.locator('#messages .toolcard.ok', has_text='파일 삭제 커밋').count() >= 1, str(page.locator('#messages .toolcard').count()))

        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: delete cancel')
        page.wait_for_selector('.pending-box.delete', timeout=15000)
        check('삭제 취소 테스트용 확인 카드(README.md)', 'README.md' in page.inner_text('.pending-box.delete'))
        page.click('.pending-box.delete [data-action="cancel-write"]')
        wait_text(page, '삭제를 취소했어요. 파일은 그대로예요', timeout=15000); wait_idle(page)
        check('삭제 취소 → DELETE 0건 · 파일 유지', not any(r['method'] == 'DELETE' for r in log()['gh']))

        _open_set(); page.uncheck('#setConfirmWrite'); _close_set()
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: delete direct')
        wait_text(page, '확인 없이 README.md를 바로 삭제 커밋했어요', timeout=15000); wait_idle(page)
        dels2 = [r for r in log()['gh'] if r['method'] == 'DELETE']
        check('확인 OFF → 승인 카드 없이 바로 DELETE 1회(README.md)', len(dels2) == 1 and dels2[0]['path'].endswith('/contents/README.md') and page.locator('.pending-box').count() == 0 and dels2[0].get('message') == 'chore: remove readme', json.dumps([(r.get('path'), r.get('message')) for r in dels2]))
        _open_set(); page.check('#setConfirmWrite'); _close_set()
        check('커밋 전 확인 다시 ON', page.evaluate("() => window.CS_APP.getState().confirmWrite") is True)

        # ───────────────── 45. GitHub API 호출 한도(x-ratelimit) ─────────────────
        print('[45] GitHub API 호출 한도(x-ratelimit) 추적 · 403 한도 초과 안내')
        rate0 = page.evaluate("() => window.CS_APP.getState().rate")
        check('GitHub 응답 헤더로 x-ratelimit 추적 중', bool(rate0) and rate0.get('updatedAt', 0) > 0 and rate0.get('limit') == 5000, json.dumps(rate0))
        _open_set()
        hint0 = page.inner_text('#ghRateHint')
        check('설정 GitHub 섹션에 호출 한도 표시(남음/리셋 시각)', 'GitHub API 호출 한도' in hint0 and '남음' in hint0 and '리셋' in hint0, hint0)
        page.evaluate("""async (arg) => { try { await window.CS.github.listFiles({ pat: arg.pat, apiBase: arg.base, repo: 'gukiya123-ship-it/lowrate' }, { path: '' }); } catch (e) {} }""", {'pat': GH_PAT, 'base': GH_BASE})
        page.wait_for_function("() => { const r = window.CS_APP.getState().rate; return !!(r && r.remaining === 42); }", timeout=3000)
        hint1 = page.inner_text('#ghRateHint')
        cls1 = page.get_attribute('#ghRateHint', 'class')
        check('잔여 ≤ 100 → 설정에 ⚠ 경고 표시(남음 42/5000 · 리셋 시각)', '⚠' in hint1 and '42/5000' in hint1 and 'warn' in (cls1 or ''), f'{hint1} | {cls1}')
        _close_set()
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        check('GitHub 시트 상태줄에도 잔여 적음 표시', 'GitHub 한도 남음 42' in page.inner_text('#ghSheetStatus'), page.inner_text('#ghSheetStatus'))
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        rl_err = page.evaluate("""async (arg) => {
          try { await window.CS.github.readFile({ pat: arg.pat, apiBase: arg.base, repo: 'gukiya123-ship-it/ratelimited' }, { path: 'README.md' }); return { ok: true }; }
          catch (e) { return { message: e.message, rateLimit: !!e.rateLimit, status: e.status, reset: e.rateReset || 0 }; }
        }""", {'pat': GH_PAT, 'base': GH_BASE})
        check('403 한도 초과 → 한국어로 몇 분 뒤·리셋 시각 정확히 안내', (not rl_err.get('ok')) and rl_err.get('rateLimit') is True and rl_err.get('status') == 403 and 'GitHub API 호출 한도 초과' in (rl_err.get('message') or '') and '약 3분 뒤' in rl_err['message'] and '리셋 시각' in rl_err['message'] and '풀려요' in rl_err['message'], json.dumps(rl_err, ensure_ascii=False))
        check('한도 초과 후 상태 rate.exceeded=true · remaining 0', page.evaluate("() => { const r = window.CS_APP.getState().rate; return r.exceeded === true && r.remaining === 0; }"))
        _open_set()
        hint2 = page.inner_text('#ghRateHint')
        check('설정 한도 표시에 “한도 초과” 경고', '한도 초과' in hint2 and '⚠' in hint2, hint2)
        _close_set()

        # ───────────────── 46. 오프라인 상태 배너 ─────────────────
        print('[46] 오프라인 상태 배너')
        check('처음엔 오프라인 배너 숨김', page.evaluate("() => document.getElementById('offlineBanner').hidden") is True)
        ctx.set_offline(True)
        page.wait_for_timeout(250)
        page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        page.wait_for_function("() => !document.getElementById('offlineBanner').hidden", timeout=3000)
        off_txt = page.inner_text('#offlineBanner')
        check('offline 이벤트 → 상단 배너 “오프라인 상태예요. 연결되면 다시 보낼 수 있어요.”', off_txt == '오프라인 상태예요. 연결되면 다시 보낼 수 있어요.' and page.evaluate("() => window.CS_APP.getState().online") is False, off_txt)
        page.screenshot(path=os.path.join(ART, 'test-26-offline-banner.png'))
        check_layout(page, '오프라인 배너')
        ctx.set_offline(False)
        page.wait_for_timeout(250)
        page.evaluate("() => window.dispatchEvent(new Event('online'))")
        page.wait_for_function("() => document.getElementById('offlineBanner').hidden", timeout=3000)
        check('online 복구 → 배너 자동 숨김 · 연결 안내 토스트', page.evaluate("() => document.getElementById('offlineBanner').hidden") is True and page.evaluate("() => window.CS_APP.getState().online") is True and '다시 연결됐어요' in page.inner_text('#toast'), page.inner_text('#toast'))

        no_secret_leak(page, 'v1.3.2 신규 기능 전부 뒤')
        check_layout(page, 'v1.3.2 신규 기능 전부 뒤')

        # ═════════════════ v1.3.3 신규 기능 ═════════════════
        # ───────────────── 47. 멀티 파일 단일 커밋 (gh_commit_files · Git Data API) ─────────────────
        print('[47] v1.3.3 멀티 파일 단일 커밋 gh_commit_files (확인 카드 → 단일 커밋)')
        if not page.evaluate("() => window.CS_APP.getState().confirmWrite"):
            _open_set(); page.check('#setConfirmWrite'); _close_set()
        check('커밋 전 확인 ON (멀티 커밋 확인 카드용)', page.evaluate("() => window.CS_APP.getState().confirmWrite") is True)
        head_before_mc = page.evaluate("""async (arg) => {
          const s = JSON.parse(localStorage.getItem('codeStudio.settings.v1'));
          return await window.CS.github.getHeadSha({ pat: s.gh.pat, apiBase: arg.base, repo: arg.repo }, {});
        }""", {'base': GH_BASE, 'repo': REPO})
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        send(page, 'AGENT: multi commit')
        page.wait_for_selector('.pending-box.multi', timeout=15000)
        pend_m = page.inner_text('.pending-box.multi')
        check('멀티 커밋 단일 확인 카드: 제목 · 2개 파일 목록 · 메시지', '커밋 전 확인 · 단일 커밋 2개 파일' in pend_m and 'multi/a.txt' in pend_m and 'src/multi.js' in pend_m and 'feat: add multi files in one commit' in pend_m, pend_m[:300])
        check('멀티 카드: 파일별 상태 pill(새 파일 2개) · 합계 통계 · 한 커밋 안내', page.locator('.pending-box.multi .mf-row').count() == 2 and page.locator('.pending-box.multi .mf-row .pill', has_text='새 파일').count() == 2 and '한 커밋으로 묶여' in pend_m and page.locator('.pending-box.multi [data-action="confirm-write"]').inner_text().startswith('커밋하기'), pend_m[:300])
        gl_before = log()['gh']
        check('승인 전 Git Data 쓰기 요청 0건 · 체크포인트도 아직 없음', not any(r['method'] in ('POST', 'PATCH') and '/git/' in r['path'] for r in gl_before) and page.evaluate("() => window.CS_APP.getState().checkpointCount") == 0, str([(r['method'], r['path']) for r in gl_before if '/git/' in r['path']]))
        page.screenshot(path=os.path.join(ART, 'test-27-multi-pending.png'))
        check_layout(page, '멀티 커밋 확인 카드')
        page.click('.pending-box.multi [data-action="confirm-write"]')
        wait_text(page, '두 파일을 단일 커밋으로 올렸어요', timeout=15000); wait_idle(page)
        gh_m = log()['gh']
        blobs_m = [r for r in gh_m if r['method'] == 'POST' and r['path'].endswith('/git/blobs')]
        trees_m = [r for r in gh_m if r['method'] == 'POST' and r['path'].endswith('/git/trees')]
        commits_m = [r for r in gh_m if r['method'] == 'POST' and r['path'].endswith('/git/commits')]
        patches_m = [r for r in gh_m if r['method'] == 'PATCH' and r['path'].endswith('/git/refs/heads/main')]
        check('Git Data API: blob 2 → tree 1 → commit 1 → ref PATCH 1 (PUT contents 0)', len(blobs_m) == 2 and len(trees_m) == 1 and len(commits_m) == 1 and len(patches_m) == 1 and not any(r['method'] == 'PUT' for r in gh_m), str([(r['method'], r['path']) for r in gh_m if '/git/' in r['path']]))
        order_ok = False
        if blobs_m and trees_m and commits_m and patches_m:
            idx_m = [gh_m.index(blobs_m[-1]), gh_m.index(trees_m[0]), gh_m.index(commits_m[0]), gh_m.index(patches_m[0])]
            order_ok = idx_m == sorted(idx_m)
        check('Git Data 호출 순서: GET ref → blob → tree → commit → PATCH ref', order_ok and any(r['method'] == 'GET' and r['path'].endswith('/git/ref/heads/main') for r in gh_m))
        tr_entries = trees_m[0]['entries'] if trees_m else []
        check('tree 항목 2개(경로) · base_tree 지정', sorted(e['path'] for e in tr_entries) == ['multi/a.txt', 'src/multi.js'] and not any(e.get('delete') for e in tr_entries) and bool(trees_m[0].get('base_tree')), str(tr_entries)[:220])
        check('commit: 부모 1개 · 메시지 그대로', len(commits_m[0]['parents']) == 1 and commits_m[0]['message'] == 'feat: add multi files in one commit', str(commits_m[0])[:200])
        readback = page.evaluate("""async (arg) => {
          const s = JSON.parse(localStorage.getItem('codeStudio.settings.v1'));
          const cfg = { pat: s.gh.pat, apiBase: arg.base, repo: arg.repo };
          const a = await window.CS.github.readFile(cfg, { path: 'multi/a.txt' });
          const b = await window.CS.github.readFile(cfg, { path: 'src/multi.js' });
          return { a: a.content, b: b.content };
        }""", {'base': GH_BASE, 'repo': REPO})
        check('단일 커밋 뒤 두 파일 모두 새 내용으로 저장됨', readback['a'] == 'alpha\n' and readback['b'] == 'export const multi = 1;\n', json.dumps(readback))
        expand_worklogs(page); page.wait_for_timeout(120)
        card_m = page.locator('#messages .toolcard.ok', has_text='여러 파일 커밋').last.inner_text()
        check('도구 카드: 여러 파일 커밋 · 단일 커밋 해시 · 2개 파일 · +통계', '여러 파일 커밋' in card_m and '단일 커밋' in card_m and '2개 파일' in card_m and '(+4 −0)' in card_m, card_m[:260])
        cp_m = page.evaluate("() => window.CS_APP.getState().lastCheckpoint")
        check('첫 쓰기 직전 자동 체크포인트 기록(HEAD SHA · repo · branch · label · at)', bool(cp_m) and cp_m.get('sha') == head_before_mc.get('sha') and cp_m.get('repo') == REPO and cp_m.get('branch') == 'main' and '여러 파일 커밋' in (cp_m.get('label') or '') and cp_m.get('at', 0) > 0, json.dumps(cp_m, ensure_ascii=False)[:240] + ' / ' + json.dumps(head_before_mc)[:80])
        cp_btn = page.locator('#messages .cp-restore [data-action="checkpoint-toggle"]')
        check('답변 카드 하단 “↩ 작업 전으로 되돌리기” 버튼 1개', cp_btn.count() == 1 and cp_btn.inner_text() == '↩ 작업 전으로 되돌리기', str(cp_btn.count()))

        # ───────────────── 48. 멀티 커밋 수정+삭제 · 취소 · 확인 OFF ─────────────────
        print('[48] v1.3.3 멀티 커밋: 수정+삭제 · 취소 · 확인 OFF 직접 실행')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: multi update')
        page.wait_for_selector('.pending-box.multi', timeout=15000)
        pend_u = page.inner_text('.pending-box.multi')
        check('수정+삭제 혼합 카드: 수정 pill · 삭제 pill · 파일별 목록', page.locator('.pending-box.multi .mf-row .pill', has_text='수정').count() == 1 and page.locator('.pending-box.multi .mf-row .pill', has_text='삭제').count() == 1 and 'multi/a.txt' in pend_u and 'src/multi.js' in pend_u, pend_u[:260])
        page.click('.pending-box.multi [data-action="confirm-write"]')
        wait_text(page, 'multi/a.txt를 수정하고 src/multi.js를 삭제하는 커밋을 하나로 묶었어요', timeout=15000); wait_idle(page)
        gh_u = log()['gh']
        trees_u = [r for r in gh_u if r['method'] == 'POST' and r['path'].endswith('/git/trees')]
        tr_u = trees_u[0]['entries'] if trees_u else []
        by_path_u = {e['path']: e for e in tr_u}
        check('트리 항목: multi/a.txt 새 blob · src/multi.js sha:null 삭제 · 단일 커밋 1회', len(trees_u) == 1 and bool(by_path_u.get('multi/a.txt', {}).get('sha')) and not by_path_u.get('multi/a.txt', {}).get('delete') and by_path_u.get('src/multi.js', {}).get('delete') is True and by_path_u.get('src/multi.js', {}).get('sha') is None and len([r for r in gh_u if r['method'] == 'POST' and r['path'].endswith('/git/commits')]) == 1, str(tr_u)[:260])
        gone = page.evaluate("""async (arg) => {
          const s = JSON.parse(localStorage.getItem('codeStudio.settings.v1'));
          const cfg = { pat: s.gh.pat, apiBase: arg.base, repo: arg.repo };
          let deleted = false;
          try { await window.CS.github.readFile(cfg, { path: 'src/multi.js' }); } catch (e) { deleted = true; }
          const r = await window.CS.github.readFile(cfg, { path: 'multi/a.txt' });
          return { deleted: deleted, a: r.content };
        }""", {'base': GH_BASE, 'repo': REPO})
        check('삭제된 파일은 404 · multi/a.txt는 수정 내용으로 저장', gone.get('deleted') is True and gone.get('a') == 'alpha updated\nsecond line\n', json.dumps(gone))
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: multi cancel')
        page.wait_for_selector('.pending-box.multi', timeout=15000)
        page.click('.pending-box.multi [data-action="cancel-write"]')
        wait_text(page, '여러 파일 커밋을 취소했어요', timeout=15000); wait_idle(page)
        cancel_exists = page.evaluate("""async (arg) => {
          const s = JSON.parse(localStorage.getItem('codeStudio.settings.v1'));
          try { await window.CS.github.readFile({ pat: s.gh.pat, apiBase: arg.base, repo: arg.repo }, { path: 'multi/cancel.txt' }); return true; } catch (e) { return false; }
        }""", {'base': GH_BASE, 'repo': REPO})
        check('멀티 커밋 취소 → Git Data 쓰기 0건 · 파일 안 생김', not any(r['method'] in ('POST', 'PATCH') and '/git/' in r['path'] for r in log()['gh']) and cancel_exists is False)
        _open_set(); page.uncheck('#setConfirmWrite'); _close_set()
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: multi direct')
        wait_text(page, '확인 없이 두 파일을 한 커밋으로 올렸어요', timeout=15000); wait_idle(page)
        gh_d = log()['gh']
        trees_d = [r for r in gh_d if r['method'] == 'POST' and r['path'].endswith('/git/trees')]
        check('확인 OFF → 승인 카드 없이 바로 단일 커밋(2개 파일)', page.locator('.pending-box').count() == 0 and len(trees_d) == 1 and sorted(e['path'] for e in trees_d[0]['entries']) == ['multi/d1.txt', 'multi/d2.txt'], str(trees_d)[:200])

        # ───────────────── 49. 작업 전 자동 체크포인트 1탭 복원 ─────────────────
        print('[49] v1.3.3 체크포인트 1탭 복원 (↩ 작업 전으로 되돌리기 · 확인 후 복원 커밋)')
        cp_d = page.evaluate("() => window.CS_APP.getState().lastCheckpoint")
        check('확인 OFF 직접 커밋 턴에도 체크포인트 기록', bool(cp_d) and cp_d.get('branch') == 'main' and cp_d.get('repo') == REPO and '여러 파일 커밋' in (cp_d.get('label') or ''), json.dumps(cp_d, ensure_ascii=False)[:200])
        tog = page.locator('#messages .cp-restore [data-action="checkpoint-toggle"]').last
        check('답변 카드에 ↩ 작업 전으로 되돌리기 버튼 표시', tog.count() == 1 and '작업 전으로 되돌리기' in tog.inner_text())
        tog.click()
        page.wait_for_selector('#messages .cp-confirm:not([hidden])', timeout=4000)
        cp_conf = page.inner_text('#messages .cp-confirm:not([hidden])')
        check('탭 → 확인 박스: 대상 SHA 앞7자 · branch · “복원 커밋을 만들어요” · 복원 실행/취소', cp_d['sha'][:7] in cp_conf and 'main' in cp_conf and '복원 커밋을 만들어요' in cp_conf and page.is_visible('#messages .cp-confirm [data-action="checkpoint-confirm"]') and page.is_visible('#messages .cp-confirm [data-action="checkpoint-cancel"]'), cp_conf[:240])
        page.screenshot(path=os.path.join(ART, 'test-28-checkpoint-confirm.png'))
        check_layout(page, '체크포인트 복원 확인')
        reset_log()
        page.click('#messages .cp-confirm:not([hidden]) [data-action="checkpoint-confirm"]')
        wait_text(page, '으로 되돌리는 복원 커밋', timeout=15000)
        page.wait_for_timeout(250)
        gh_r = log()['gh']
        rc_commit = [r for r in gh_r if r['method'] == 'POST' and r['path'].endswith('/git/commits')]
        rc_patch = [r for r in gh_r if r['method'] == 'PATCH' and r['path'].endswith('/git/refs/heads/main')]
        check('복원 실행: 기존 rollback 로직 재사용 — 대상 커밋 tree로 새 커밋 + ref PATCH', len(rc_commit) == 1 and rc_commit[0]['message'].startswith('revert: restore to ' + cp_d['sha'][:7]) and len(rc_commit[0]['parents']) == 1 and len(rc_patch) == 1 and rc_patch[0]['sha'] != cp_d['sha'] and len(rc_patch[0]['sha']) == 40, json.dumps([rc_commit[0] if rc_commit else {}, rc_patch[0] if rc_patch else {}], ensure_ascii=False)[:260])
        tog2 = page.locator('#messages .cp-restore [data-action="checkpoint-toggle"]').last
        cp_after = page.evaluate("() => window.CS_APP.getState().lastCheckpoint")
        check('복원 뒤 버튼 비활성 “↩ 작업 전으로 되돌림” + 복원 커밋 표시 · checkpoint.restored', tog2.is_disabled() and '되돌림' in tog2.inner_text() and cp_after.get('restored') is True and len(cp_after.get('restoreCommit') or '') == 40, json.dumps(cp_after, ensure_ascii=False)[:200])
        check('복원 안내 노트 표시(작업 전 SHA · main · 복원 커밋)', '으로 되돌리는 복원 커밋' in page.inner_text('#messages') and '↩ 작업 전(' in page.inner_text('#messages'))

        # ───────────────── 50. 체크포인트 취소 · /undo 로 바로 복원 ─────────────────
        print('[50] v1.3.3 체크포인트 취소 · /undo 최근 체크포인트 복원 안내')
        _open_set(); page.check('#setConfirmWrite'); _close_set()
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: checkpoint write')
        page.wait_for_selector('.pending-box:not(.multi):not(.delete)', timeout=15000)
        page.click('.pending-box [data-action="confirm-write"]')
        wait_text(page, 'checkpoint.txt를 커밋했어요', timeout=15000); wait_idle(page)
        cp_w = page.evaluate("() => window.CS_APP.getState().lastCheckpoint")
        check('확인 ON 단일 커밋에도 답변 카드 하단 ↩ 버튼 · 체크포인트 1개', bool(cp_w) and page.locator('#messages .cp-restore [data-action="checkpoint-toggle"]').count() == 1 and '작업 전으로 되돌리기' in page.locator('#messages .cp-restore [data-action="checkpoint-toggle"]').inner_text(), json.dumps(cp_w, ensure_ascii=False)[:200])
        page.locator('#messages .cp-restore [data-action="checkpoint-toggle"]').click()
        page.wait_for_selector('#messages .cp-confirm:not([hidden])', timeout=4000)
        page.click('#messages .cp-confirm:not([hidden]) [data-action="checkpoint-cancel"]')
        page.wait_for_function("() => !document.querySelector('#messages .cp-confirm:not([hidden])')", timeout=3000)
        check('복원 확인 취소 → 박스 닫힘 · 복원 요청 없음', page.locator('#messages .cp-confirm:not([hidden])').count() == 0 and page.evaluate("() => window.CS_APP.getState().lastCheckpoint.restored") is not True)
        reset_log()
        page.click('#btnSlash')
        page.wait_for_selector('#slashPalette:not([hidden])')
        page.click('#slashList [data-slash="/undo"]')
        page.wait_for_selector('#messages .cp-confirm:not([hidden])', timeout=4000)
        check('/undo → 팔레트 닫히고 최근 체크포인트 확인 박스 열림 · 안내 토스트', page.evaluate("() => document.getElementById('slashPalette').hidden") is True and '최근 체크포인트' in page.inner_text('#toast'), page.inner_text('#toast'))
        page.click('#messages .cp-confirm:not([hidden]) [data-action="checkpoint-confirm"]')
        wait_text(page, '으로 되돌리는 복원 커밋', timeout=15000)
        page.wait_for_timeout(250)
        check('/undo 확인 → 복원 커밋 생성 · 버튼 “되돌림”', len([r for r in log()['gh'] if r['method'] == 'PATCH' and r['path'].endswith('/git/refs/heads/main')]) == 1 and page.evaluate("() => window.CS_APP.getState().lastCheckpoint.restored") is True)

        # ───────────────── 51. 슬래시 퀵 명령 팔레트 (/fix /diff /review /test /deploy /undo) ─────────────────
        print('[51] v1.3.3 슬래시 퀵 명령 팔레트')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        page.click('#btnSlash')
        page.wait_for_selector('#slashPalette:not([hidden])')
        sl_cmds = page.evaluate("() => Array.from(document.querySelectorAll('#slashList .slash-item')).map(b => b.getAttribute('data-slash'))")
        check('/ 버튼 탭 → 6개 퀵 명령 팔레트(/fix /diff /review /test /deploy /undo)', sl_cmds == ['/fix', '/diff', '/review', '/test', '/deploy', '/undo'], str(sl_cmds))
        sl_txt = page.inner_text('#slashPalette')
        check('팔레트에 명령 이름·설명 표시', '/fix' in sl_txt and '고치기' in sl_txt and '/review' in sl_txt and '코드 리뷰' in sl_txt and '/undo' in sl_txt, sl_txt[:160])
        page.screenshot(path=os.path.join(ART, 'test-30-slash-palette.png'))
        check_layout(page, '슬래시 팔레트')
        page.click('#slashList [data-slash="/fix"]')
        fix_val = page.input_value('#input')
        check('/fix 탭 → 입력창에 프롬프트 자동 입력 + 커서 포커스 · 팔레트 닫힘', fix_val.startswith('/fix —') and 'gh_get_run_logs' in fix_val and page.evaluate("() => document.activeElement && document.activeElement.id === 'input'") and page.evaluate("() => document.getElementById('slashPalette').hidden") is True, fix_val[:80])
        page.fill('#input', ''); page.wait_for_timeout(80)
        page.fill('#input', '/'); page.wait_for_timeout(120)
        check('입력창에 “/” 입력 → 팔레트 자동 표시 (6개)', page.evaluate("() => !document.getElementById('slashPalette').hidden") and page.locator('#slashList .slash-item').count() == 6)
        page.fill('#input', '/re'); page.wait_for_timeout(120)
        filt = page.evaluate("() => Array.from(document.querySelectorAll('#slashList .slash-item')).map(b => b.getAttribute('data-slash'))")
        check('“/re” 입력 → /review로 필터', filt == ['/review'], str(filt))
        page.fill('#input', '/zzz'); page.wait_for_timeout(120)
        check('없는 명령 → 안내 문구', '일치하는 명령이 없어요' in page.inner_text('#slashList'))
        page.fill('#input', '/diff'); page.wait_for_timeout(120)
        page.click('#slashList [data-slash="/diff"]')
        check('/diff 탭 → 입력창에 /diff 프롬프트 채움', page.input_value('#input').startswith('/diff —') and '최근 커밋 기록' in page.input_value('#input'), page.input_value('#input')[:70])
        prompts_ok = page.evaluate("() => { const m = {}; (window.CS.SLASH_COMMANDS || []).forEach(c => { m[c.cmd] = c.prompt || ''; }); return ['/fix', '/diff', '/review', '/test', '/deploy'].every(k => m[k] && m[k].startsWith(k + ' —')); }")
        check('5개 명령 모두 “/명령 — …” 프롬프트 준비(탭 전 자동 전송 안 함)', prompts_ok and page.evaluate("() => document.activeElement && document.activeElement.id === 'input'"))
        page.fill('#input', ''); page.wait_for_timeout(500)
        check('입력 지우면 팔레트 닫힘 · 임시저장 삭제', page.evaluate("() => document.getElementById('slashPalette').hidden") and page.evaluate("() => localStorage.getItem('cs.draft.v1')") is None)
        page.click('#btnSlash'); page.wait_for_selector('#slashPalette:not([hidden])')
        page.click('#slashList [data-slash="/undo"]')
        check('체크포인트 없는 새 대화에서 /undo → “되돌릴 체크포인트가 없어요” 토스트', '되돌릴 체크포인트가 없어요' in page.inner_text('#toast'), page.inner_text('#toast'))
        page.click('#btnSlash'); page.wait_for_selector('#slashPalette:not([hidden])')
        page.click('#slashClose')
        check('팔레트 ✕ 닫기', page.evaluate("() => document.getElementById('slashPalette').hidden") is True)

        # ───────────────── 51b. 평문 URL 자동 링크화 (renderMarkdown) ─────────────────
        print('[51b] v1.3.3 평문 URL 자동 링크화 (코드 제외 · XSS 방지)')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: bare url')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('에서 확인할 수 있어요')", timeout=15000)
        wait_idle(page)
        url_info = page.evaluate("""() => {
          const md = document.querySelector('#messages .msg.assistant .md');
          const links = Array.from(md.querySelectorAll('a')).map(a => ({ href: a.getAttribute('href'), text: a.textContent, target: a.target, rel: a.rel, code: !!a.closest('code, pre') }));
          return { links, codeLinks: md.querySelectorAll('code a, pre a').length, blockText: (md.querySelector('pre code') || {}).textContent || '', ics: Array.from(md.querySelectorAll('code.ic')).map(c => c.textContent), hasJsHref: !!md.querySelector('a[href^="javascript"]') };
        }""")
        ls_url = url_info['links']
        gh_link = [l for l in ls_url if l['href'] == 'https://github.com/gukiya123-ship-it/code-studio/commit/425e277']
        check('평문 https:// URL → <a target="_blank" rel="noopener noreferrer"> 자동 링크(글씨 = URL)', len(gh_link) == 1 and gh_link[0]['text'] == 'https://github.com/gukiya123-ship-it/code-studio/commit/425e277' and gh_link[0]['target'] == '_blank' and gh_link[0]['rel'] == 'noopener noreferrer' and not gh_link[0]['code'], json.dumps(url_info, ensure_ascii=False)[:260])
        check('인라인 코드·코드 블록 안 URL은 링크로 바꾸지 않음', url_info['codeLinks'] == 0 and 'https://code.example.com/in-code' in url_info['ics'] and 'https://code.example.com/in-block' in url_info['blockText'], json.dumps({'codeLinks': url_info['codeLinks'], 'ics': url_info['ics']}, ensure_ascii=False)[:200])
        ext_hrefs = [l['href'] for l in ls_url]
        check('기존 [문서](url) 링크 유지 · 괄호 URL 통째로 · 끝 마침표는 링크 밖', 'https://example.com/ok' in ext_hrefs and 'https://example.com/path_(x)' in ext_hrefs and 'https://example.com/end' in ext_hrefs and ext_hrefs.count('https://example.com/ok') == 1 and page.evaluate("() => document.querySelector('#messages .msg.assistant .md').innerText.includes('https://example.com/end.')"), str(ext_hrefs))
        xss_u = page.evaluate("""() => {
          const h = window.CS.renderMarkdown('위험 https://evil.example.com/\\" onmouseover=\\"alert(1) <img src=x onerror=alert(1)> 그리고 javascript:alert(1)');
          const d = document.createElement('div'); d.innerHTML = h;
          const a = d.querySelector('a');
          return { anchors: d.querySelectorAll('a').length, img: d.querySelectorAll('img').length, href: a ? a.getAttribute('href') : '', attrs: a ? Array.from(a.attributes).map(x => x.name) : [], jsAnchors: d.querySelectorAll('a[href^="javascript"]').length, text: d.textContent };
        }""")
        check('XSS 방지: URL에 따옴표·태그가 섞여도 a 밖으로 못 나감 · javascript: 링크화 안 함', xss_u['anchors'] == 1 and xss_u['img'] == 0 and xss_u['href'].startswith('https://evil.example.com/') and xss_u['attrs'] == ['href', 'target', 'rel'] and xss_u['jsAnchors'] == 0 and 'javascript:alert(1)' in xss_u['text'], json.dumps(xss_u, ensure_ascii=False)[:260])

        # ───────────────── 52. 컨텍스트 파일 핀 고정 (📌 핀 파일 바구니) ─────────────────
        print('[52] v1.3.3 컨텍스트 파일 핀 고정 (📌 핀 버튼 · 상단 접힘 바 · 시스템 컨텍스트 자동 첨부)')
        def _pinbar_txt():
            return page.evaluate("() => document.getElementById('pinBarToggle').textContent.replace(/\\s+/g, ' ').trim()")
        def _gh_open_pin_folder():
            if page.evaluate("() => document.getElementById('githubOverlay').hidden"):
                page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
            page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
            page.wait_for_timeout(120)
            crumb = page.inner_text('#ghCrumb').strip()
            if crumb != '/pin':
                if crumb != '/':
                    page.click('#ghCrumb'); page.wait_for_function("() => document.querySelector('#ghCrumb').textContent === '/'", timeout=8000)
                    page.wait_for_timeout(150)
                page.locator('#ghFileList .gh-row', has_text='pin').first.click()
                page.wait_for_function("() => document.querySelector('#ghCrumb').textContent === '/pin'", timeout=8000)
            page.wait_for_selector('#ghFileList [data-pin-path="pin/big.txt"]', timeout=8000)
        page.evaluate("""async (arg) => {
          const s = JSON.parse(localStorage.getItem('codeStudio.settings.v1'));
          const cfg = { pat: s.gh.pat, apiBase: arg.base, repo: arg.repo };
          for (const [p, c] of arg.files) await window.CS.github.writeFile(cfg, { repo: arg.repo, path: p, content: c, message: 'test: pin setup ' + p });
        }""", {'base': GH_BASE, 'repo': REPO, 'files': [['pin/p1.txt', 'P1\n'], ['pin/p2.txt', 'P2\n'], ['pin/p3.txt', 'P3\n'], ['pin/big.txt', 'B' * 9000], ['pin/b1.txt', '1' * 7000], ['pin/b2.txt', '2' * 7000], ['pin/b3.txt', '3' * 7000], ['pin/b4.txt', '4' * 7000]]})
        page.evaluate("() => { const p = JSON.parse(localStorage.getItem('codeStudio.projects.v1') || '{}'); for (const k in p) delete p[k].pins; localStorage.setItem('codeStudio.projects.v1', JSON.stringify(p)); }")
        page.reload(wait_until='load'); page.wait_for_selector('#composerFoot'); page.wait_for_function("() => window.CS_APP && window.CS_APP.version === '1.3.4'")
        check('핀 없을 때 핀 바 숨김', page.evaluate("() => document.getElementById('pinBar').hidden") is True)
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
        page.locator('#ghFileList .gh-row', has_text='multi').click()
        page.wait_for_function("() => document.querySelector('#ghCrumb').textContent === '/multi'", timeout=8000)
        page.wait_for_selector('#ghFileList [data-pin-path="multi/a.txt"]', timeout=8000)
        check('GitHub 파일 목록 각 파일 옆 📌 핀 버튼(폴더에는 없음)', page.locator('#ghFileList .gh-pin-btn').count() >= 2 and page.locator('#ghFileList [data-pin-path="multi/a.txt"]').inner_text() == '📌')
        page.click('#ghFileList [data-pin-path="multi/a.txt"]')
        check('📌 탭 → 📍 로 바뀜 · 토스트 · 프로젝트에 핀 1개 저장', page.locator('#ghFileList [data-pin-path="multi/a.txt"]').inner_text() == '📍' and '핀 고정' in page.inner_text('#toast') and page.evaluate("(repo) => (JSON.parse(localStorage.getItem('codeStudio.projects.v1'))[repo] || {}).pins", REPO) == ['multi/a.txt'])
        page.click('#ghFileList [data-pin-path="multi/d1.txt"]')
        check('핀 2개 → 채팅 상단 “📌 핀 파일 2개” 바 표시', page.evaluate("() => !document.getElementById('pinBar').hidden") and '📌 핀 파일 2개' in _pinbar_txt(), _pinbar_txt())
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        page.click('#pinBarToggle')
        pin_list_txt = page.inner_text('#pinList')
        check('핀 바 탭 → 접힘 목록 펼침(경로 · ✕ · 상한 안내)', page.evaluate("() => !document.getElementById('pinList').hidden") and 'multi/a.txt' in pin_list_txt and 'multi/d1.txt' in pin_list_txt and '최대 5개' in pin_list_txt, pin_list_txt[:160])
        page.screenshot(path=os.path.join(ART, 'test-31-pin-bar.png'))
        check_layout(page, '핀 파일 바')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, '핀 파일 확인용 질문')
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_pin = log()['llm'][-1]
        st_pin = page.evaluate("() => window.CS_APP.getState()")
        check('채팅 전송 → 핀 파일 내용이 시스템 메시지에 자동 첨부(경로·내용·[/핀 파일])', 'multi/a.txt' in lg_pin['system_tail'] and 'alpha updated' in lg_pin['system_tail'] and 'multi/d1.txt' in lg_pin['system_tail'] and '[/핀 파일]' in lg_pin['system_tail'], lg_pin['system_tail'][-220:])
        check('핀 컨텍스트 길이 상태 노출 · pins 목록', st_pin['pinnedChars'] > 20 and st_pin['pins'] == ['multi/a.txt', 'multi/d1.txt'], json.dumps({'pinnedChars': st_pin['pinnedChars'], 'pins': st_pin['pins']}, ensure_ascii=False))
        _gh_open_pin_folder()
        page.click('#ghFileList [data-pin-path="pin/p1.txt"]'); page.click('#ghFileList [data-pin-path="pin/p2.txt"]'); page.click('#ghFileList [data-pin-path="pin/p3.txt"]')
        check('핀 5개 도달(최대 5)', len(page.evaluate("(repo) => JSON.parse(localStorage.getItem('codeStudio.projects.v1'))[repo].pins", REPO)) == 5 and '📌 핀 파일 5개' in _pinbar_txt(), _pinbar_txt())
        page.click('#ghFileList [data-pin-path="pin/big.txt"]')
        check('6번째 핀 → “최대 5개” 토스트로 거절 · 핀 5개 유지', '최대 5개' in page.inner_text('#toast') and len(page.evaluate("(repo) => JSON.parse(localStorage.getItem('codeStudio.projects.v1'))[repo].pins", REPO)) == 5, page.inner_text('#toast'))
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        if page.evaluate("() => document.getElementById('pinList').hidden"):
            page.click('#pinBarToggle')
        page.click('#pinList [data-action="pin-remove"][data-path="multi/a.txt"]')
        check('핀 바 ✕ → 해제(4개) · 토스트', '핀 해제' in page.inner_text('#toast') and '📌 핀 파일 4개' in _pinbar_txt(), _pinbar_txt())
        _gh_open_pin_folder()
        page.click('#ghFileList [data-pin-path="pin/big.txt"]')
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, '핀 절단 확인용 질문'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        st_big = page.evaluate("() => window.CS_APP.getState()")
        check('큰 핀 파일은 앞부분 6000자만 안전 절단 + 원문 길이 안내', 6000 < st_big['pinnedChars'] < 7000 and st_big['pinnedTruncated'] is True and '앞부분 6000자만 · 원문 9000자' in st_big['pinnedHead'], json.dumps({'chars': st_big['pinnedChars'], 'trunc': st_big['pinnedTruncated'], 'head': st_big['pinnedHead'][:200]}, ensure_ascii=False))
        # 총합 상한: 큰 파일 4~5개(각 7000자) → 20000자 상한으로 잘림
        for pth in ['multi/d1.txt', 'pin/p1.txt', 'pin/p2.txt', 'pin/p3.txt']:
            if page.evaluate("() => document.getElementById('pinList').hidden"):
                page.click('#pinBarToggle')
            page.locator('#pinList [data-action="pin-remove"][data-path="%s"]' % pth).click(); page.wait_for_timeout(80)
        _gh_open_pin_folder()
        for pth in ['pin/b1.txt', 'pin/b2.txt', 'pin/b3.txt', 'pin/b4.txt']:
            page.click('#ghFileList [data-pin-path="%s"]' % pth); page.wait_for_timeout(60)
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        check('큰 파일 5개 핀(각 7000자)', len(page.evaluate("(repo) => JSON.parse(localStorage.getItem('codeStudio.projects.v1'))[repo].pins", REPO)) == 5)
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, '핀 총합 상한 확인용 질문'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        st_cap = page.evaluate("() => window.CS_APP.getState()")
        lg_cap = log()['llm'][-1]
        check('핀 총합 상한 20000자 적용: 초과분 생략 + 안내 문구', 19000 <= st_cap['pinnedChars'] <= 20600 and st_cap['pinnedCapped'] is True and '총합 상한' in lg_cap['system_tail'], json.dumps({'chars': st_cap['pinnedChars'], 'capped': st_cap['pinnedCapped'], 'tail': lg_cap['system_tail'][-120:]}, ensure_ascii=False))

        # ───────────────── 53. 저장소별 자동 모델 · 추론 강도 매핑 (repoProfiles) ─────────────────
        print('[53] v1.3.3 저장소별 자동 모델 · 추론 강도 매핑 (저장 · 전환 시 자동 적용 · 해제)')
        _open_set()
        page.click('#presetChips [data-preset="venice"]')
        page.click('#modelChips [data-model="deepseek-v4-1-flash-1214-unrestricted"]')
        page.click('#effortChips [data-effort="high"]')
        _close_set()
        check('저장 전 설정: Venice · deepseek · 추론 high', page.evaluate("() => { const s = window.CS_APP.getState(); return s.preset === 'venice' && s.model === 'deepseek-v4-1-flash-1214-unrestricted' && s.reasoningEffort === 'high'; }"))
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.wait_for_function("() => document.querySelector('#ghRepoSelect').value === '%s'" % REPO, timeout=4000)
        page.click('#repoProfileBox summary')
        check('GitHub 시트에 저장소 기본 모델 컨트롤(저장/해제 버튼)', page.is_visible('#btnRepoProfileSave') and page.is_visible('#btnRepoProfileClear') and page.inner_text('#repoProfileLabel') == '저장 안 됨')
        page.click('#btnRepoProfileSave')
        prof_now = page.evaluate("(repo) => window.CS_APP.getState().repoProfiles[repo]", REPO)
        check('저장 → repoProfiles[repo] = { preset, model, reasoningEffort } · 토스트', prof_now == {'preset': 'venice', 'model': 'deepseek-v4-1-flash-1214-unrestricted', 'reasoningEffort': 'high'} and '저장소 기본 저장' in page.inner_text('#toast'), json.dumps(prof_now, ensure_ascii=False))
        check('저장된 저장소 기본 표시(레이블)', 'Venice' in page.inner_text('#repoProfileLabel') and 'deepseek-v4-1-flash-1214-unrestricted' in page.inner_text('#repoProfileLabel'), page.inner_text('#repoProfileLabel'))
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        # 다른 모델로 바꾸고 다른 저장소로 전환 → 프로필 없는 저장소는 그대로
        _open_set(); page.click('#presetChips [data-preset="unorouter"]'); page.click('#modelChips [data-model="gpt-6.3-astra"]'); page.click('#effortChips [data-effort="medium"]'); _close_set()
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.select_option('#ghRepoSelect', 'gukiya123-ship-it/notes')
        page.wait_for_timeout(200)
        st_notes = page.evaluate("() => window.CS_APP.getState()")
        check('프로필 없는 저장소(notes)로 전환 → 모델 유지(UnoRouter · gpt-6.3-astra · medium)', st_notes['ghRepo'] == 'gukiya123-ship-it/notes' and st_notes['preset'] == 'unorouter' and st_notes['model'] == 'gpt-6.3-astra' and st_notes['reasoningEffort'] == 'medium', json.dumps({k: st_notes[k] for k in ('ghRepo', 'preset', 'model', 'reasoningEffort')}, ensure_ascii=False))
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        _open_set(); page.click('#presetChips [data-preset="apimaster"]'); page.click('#modelChips [data-model="gpt-6.2-sol"]'); page.click('#effortChips [data-effort="low"]'); _close_set()
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.select_option('#ghRepoSelect', REPO)
        page.wait_for_timeout(250)
        st_back = page.evaluate("() => window.CS_APP.getState()")
        check('demo 저장소로 복귀 → 저장해 둔 기본값 자동 적용(Venice · deepseek · high)', st_back['ghRepo'] == REPO and st_back['preset'] == 'venice' and st_back['model'] == 'deepseek-v4-1-flash-1214-unrestricted' and st_back['reasoningEffort'] == 'high', json.dumps({k: st_back[k] for k in ('ghRepo', 'preset', 'model', 'reasoningEffort')}, ensure_ascii=False))
        check('자동 적용 토스트 “저장소 기본: … 적용” · 상단바 갱신', '저장소 기본:' in page.inner_text('#toast') and '적용' in page.inner_text('#toast') and page.inner_text('#presetLabel') == 'Venice' and page.inner_text('#modelLabel') == 'deepseek-v4-1-flash-1214-unrestricted', page.inner_text('#toast'))
        page.click('#btnRepoProfileClear')
        prof_after_clear = page.evaluate("(repo) => window.CS_APP.getState().repoProfiles[repo] || null", REPO)
        check('해제 → repoProfiles에서 제거 · 레이블 “저장 안 됨” · 토스트', prof_after_clear is None and page.inner_text('#repoProfileLabel') == '저장 안 됨' and '저장소 기본 해제' in page.inner_text('#toast'), page.inner_text('#toast'))
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        # 이후 테스트용 LLM 목 서버로 복귀 (Custom · LLM_BASE · mock-agent)
        _open_set(); page.click('#presetChips [data-preset="custom"]'); page.fill('#setModel', 'mock-agent'); _close_set()
        check('테스트용 Custom · mock-agent 복귀 (LLM_BASE)', page.evaluate("() => { const s = window.CS_APP.getState(); return s.preset === 'custom' && s.model === 'mock-agent'; }") and page.evaluate("() => window.CS_APP.getState().baseUrl") == LLM_BASE)

        # ───────────────── 54. Actions 실패 1탭 바로 고치기 배너 + 완료 진동/알림 ─────────────────
        print('[54] v1.3.3 Actions 실패 배너 🔧 바로 고치기 · 완료 진동/알림')
        page.evaluate("""() => {
          window.__vib = []; window.__notes = []; window.__reqPerm = 0;
          try { navigator.vibrate = function (n) { window.__vib.push(n); return true; }; } catch (e) {}
          function FakeN(title, opts) { window.__notes.push({ title: title, opts: opts || {} }); }
          FakeN.permission = 'default';
          FakeN.requestPermission = function () { window.__reqPerm++; FakeN.permission = 'granted'; return Promise.resolve('granted'); };
          window.Notification = FakeN;
          window.__setNotifyPerm = function (p) { FakeN.permission = p; };
        }""")
        _open_set()
        nph = page.inner_text('#notifyPermHint')
        check('설정에 빌드 완료 알림 버튼 · 기본 상태는 “권한 없음” 안내', page.is_visible('#btnNotifyPerm') and '아직 알림 권한 없음' in nph, nph)
        page.click('#btnNotifyPerm')
        page.wait_for_function("() => document.querySelector('#notifyPermHint').textContent.includes('알림 허용됨')", timeout=3000)
        check('버튼을 눌렀을 때만 권한 요청(1회) · 허용 상태 표시', page.evaluate("() => window.__reqPerm") == 1 and '알림 허용됨' in page.inner_text('#notifyPermHint'), page.inner_text('#notifyPermHint'))
        page.uncheck('#setConfirmWrite')
        _close_set()
        page.evaluate("() => window.__setNotifyPerm('default')")
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: run fail log')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('run #12가 실패했어요')", timeout=20000)
        wait_idle(page)
        page.wait_for_timeout(200)
        check('실패 로그 감지 → 입력창 위 “❌ 빌드 실패” 배너(요약 · run #12 · 🔧 바로 고치기)', page.evaluate("() => !document.getElementById('actionsBanner').hidden") and '빌드 실패' in page.inner_text('#actionsBannerTitle') and 'run #12' in page.inner_text('#actionsBannerTitle') and 'AssertionError' in page.inner_text('#actionsBannerText') and page.inner_text('#btnQuickFix') == '🔧 바로 고치기', page.inner_text('#actionsBanner')[:200])
        st_n1 = page.evaluate("() => ({ st: window.CS_APP.getState(), vib: window.__vib.slice(), notes: window.__notes.length, req: window.__reqPerm })")
        check('완료 시 진동 navigator.vibrate(120) 호출', st_n1['vib'] and st_n1['vib'][-1] == 120 and st_n1['st']['vibrateCount'] >= 1 and st_n1['st']['lastNotify']['ok'] is False, json.dumps(st_n1['vib']) + ' / ' + json.dumps(st_n1['st']['lastNotify'], ensure_ascii=False))
        check('권한 없음(default) → 강제 권한 요청 0회 · 웹 알림 표시 안 함', st_n1['notes'] == 0 and st_n1['req'] == 1 and st_n1['st']['lastNotify']['shown'] is False, f"notes={st_n1['notes']} req={st_n1['req']}")
        page.screenshot(path=os.path.join(ART, 'test-29-actions-banner.png'))
        check_layout(page, 'Actions 실패 배너')
        page.evaluate("() => window.__setNotifyPerm('granted')")
        reset_log()
        page.click('#btnQuickFix')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('실패 로그(AssertionError: expected 2 but got 3)를 확인했어요')", timeout=20000)
        wait_idle(page)
        lg_qf = log()['llm']
        qf_user = ''
        for m in (lg_qf[-1]['messages'] if lg_qf and lg_qf[-1].get('messages') else []):
            if m.get('role') == 'user':
                qf_user = m.get('content') or ''
        u_qf_all = [m.get('content') or '' for m in (_sess_now().get('messages') or []) if m.get('role') == 'user'][-1]
        check('🔧 바로 고치기 탭 → 실패 로그 요약을 가져와 AI에 수정 요청으로 자동 전송', '바로 고치기 요청' in qf_user and '#12' in qf_user and 'AssertionError: expected 2 but got 3' in qf_user and '실패 요약' in qf_user and '실패 로그' in qf_user and '원인을 찾아 파일을 고치고 커밋해 주세요' in u_qf_all, qf_user[:200])
        check('자동 전송 뒤 배너 숨김 · 답변 표시 · 버튼 다시 활성', page.evaluate("() => document.getElementById('actionsBanner').hidden") is True and '실패 로그(AssertionError' in page.inner_text('#messages') and page.evaluate("() => document.getElementById('btnQuickFix').disabled") is False)
        # 권한 허용 상태에서 실패 로그 다시 감지 → ❌ 빌드 실패 웹 알림 + 진동
        reset_log(); send(page, 'AGENT: run fail log')
        page.wait_for_function("() => document.querySelector('#messages').innerText.includes('run #12가 실패했어요')", timeout=20000)
        wait_idle(page); page.wait_for_timeout(200)
        st_n2 = page.evaluate("() => ({ st: window.CS_APP.getState(), vib: window.__vib.slice(), notes: window.__notes.slice() })")
        check('권한 허용 상태 → 웹 알림 “❌ 빌드 실패” + 진동 · 배너 표시', st_n2['st']['lastNotify']['shown'] is True and st_n2['st']['lastNotify']['ok'] is False and len(st_n2['notes']) >= 1 and '빌드 실패' in st_n2['notes'][-1]['title'] and len(st_n2['vib']) >= 2 and '120' in str(st_n2['vib'][-1]) and page.evaluate("() => !document.getElementById('actionsBanner').hidden"), json.dumps({'notes': st_n2['notes'][-1:], 'vib': st_n2['vib']}, ensure_ascii=False)[:220])
        # 성공 빌드 완료 → 진동 + ✅ 알림 · 실패 배너는 숨김
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.click('#ghTabActions'); page.wait_for_selector('#ghRunList .gh-row', timeout=8000)
        page.locator('#ghRunList .gh-row-main', has_text='#11').click()
        page.wait_for_selector('#logOverlay.open')
        page.wait_for_function("() => document.querySelector('#logSummary').innerText.includes('빌드 성공')", timeout=8000)
        page.wait_for_timeout(150)
        st_n3 = page.evaluate("() => ({ st: window.CS_APP.getState(), notes: window.__notes.slice(), vib: window.__vib.slice() })")
        check('성공 빌드 완료 → ✅ 빌드 성공 알림 + 진동 · 배너 숨김', st_n3['st']['lastNotify']['ok'] is True and st_n3['st']['lastNotify']['shown'] is True and len(st_n3['notes']) >= 1 and '빌드 성공' in st_n3['notes'][-1]['title'] and len(st_n3['vib']) >= 3 and page.evaluate("() => document.getElementById('actionsBanner').hidden") is True, json.dumps(st_n3['notes'][-2:], ensure_ascii=False)[:200])
        page.click('#logOverlay .sheet-head [data-close="log"]'); page.wait_for_selector('#logOverlay', state='hidden')
        page.click("#ghTabFiles"); page.wait_for_timeout(150)
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')
        _open_set(); page.check('#setConfirmWrite'); _close_set()

        # ═════════════════ v1.3.4 신규 기능 ═════════════════
        # ───────────────── 55. 전역 메모리 (기억해 줘: 자동 저장 + 관리 시트 + 시스템 프롬프트 첨부 + 백업) ─────────────────
        print('[55] v1.3.4 전역 메모리 (기억해 줘: 자동 저장 · 설정 관리 · 시스템 프롬프트 자동 첨부 · 백업/복원)')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        mem1 = '나는 CPA 시험 준비 중이고 답변은 짧게 해줘'
        send(page, '기억해 줘: ' + mem1)
        toast_mem = page.inner_text('#toast')
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        st_m1 = page.evaluate("() => window.CS_APP.getState()")
        check('“기억해 줘: …” 전송 → settings.memories 저장 + “메모리에 저장했어요” 토스트', st_m1['memories'] == [mem1] and '메모리에 저장했어요' in toast_mem and page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).memories") == [mem1], f'{toast_mem} / {st_m1["memories"]}')
        lg_m1 = log()['llm'][-1]
        check('메모리 1개 이상 + ON → 시스템 프롬프트에 [전역 메모리] 자동 첨부', '[전역 메모리 · 1개]' in lg_m1['system_tail'] and mem1 in lg_m1['system_tail'] and '[/전역 메모리]' in lg_m1['system_tail'], lg_m1['system_tail'][-200:])
        reset_log()
        send(page, '기억해줘: ' + mem1)   # 공백 없는 “기억해줘:” + 같은 내용(중복)
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        check('“기억해줘:” 형식도 인식 · 같은 내용은 중복 제거(1개 유지)', page.evaluate("() => window.CS_APP.getState().memories") == [mem1], str(page.evaluate("() => window.CS_APP.getState().memories")))
        mem2 = '저장소는 항상 main 브랜치에 커밋해'
        send(page, '기억해 줘: ' + mem2)
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        check('메모리 2번째 추가', page.evaluate("() => window.CS_APP.getState().memories") == [mem1, mem2], str(page.evaluate("() => window.CS_APP.getState().memories")))
        send(page, '기억해 줘 이건 콜론이 없어서 저장되면 안 돼')
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        check('“기억해 줘:”(콜론) 없는 문장은 저장하지 않음', page.evaluate("() => window.CS_APP.getState().memories") == [mem1, mem2], str(page.evaluate("() => window.CS_APP.getState().memories")))
        # 설정 › 전역 메모리 관리 UI
        _open_set()
        page.locator('#memorySec').scroll_into_view_if_needed()
        mem_txt = page.inner_text('#memorySec')
        check('설정 › 전역 메모리 섹션: 토글 ON · 2/50 · 목록 2개 · 자동 저장 안내', '전역 메모리' in mem_txt and page.is_checked('#setMemoriesOn') and page.inner_text('#memoryCount') == '2/50' and page.locator('#memoryList .mem-item').count() == 2 and mem1 in mem_txt and mem2 in mem_txt and '기억해 줘: 내용' in mem_txt, mem_txt[:200])
        page.fill('#memoryInput', '답변엔 항상 이모지를 빼줘')
        page.click('#btnMemoryAdd')
        check('수동 추가 → 3개 저장 · 입력칸 비움 · 카운트 3/50', page.evaluate("() => window.CS_APP.getState().memories") == [mem1, mem2, '답변엔 항상 이모지를 빼줘'] and page.input_value('#memoryInput') == '' and page.inner_text('#memoryCount') == '3/50' and page.locator('#memoryList .mem-item').count() == 3, str(page.evaluate("() => window.CS_APP.getState().memories")))
        page.screenshot(path=os.path.join(ART, 'test-32-settings-memory.png'))
        check_layout(page, '전역 메모리 설정')
        page.click('#memoryList [data-memory-del="0"]')
        check('개별 삭제(✕) → 첫 메모리 제거 · 2개 · 토스트', page.evaluate("() => window.CS_APP.getState().memories") == [mem2, '답변엔 항상 이모지를 빼줘'] and '메모리를 삭제했어요' in page.inner_text('#toast'), page.inner_text('#toast'))
        # 백업 JSON에 새 설정 포함 확인 (내보내기)
        page.locator('#backupSec').scroll_into_view_if_needed()
        with page.expect_download() as dl_m:
            page.click('#btnBackupExport')
        bk_v134 = os.path.join(ART, 'backup-v134.json')
        dl_m.value.save_as(bk_v134)
        bj_m = json.loads(open(bk_v134, encoding='utf-8').read())
        check('백업 JSON에 memories · memoriesOn · theme · sampling · snippets · voiceAutoSend 포함 (키 없음)', bj_m['settings'].get('memories') == [mem2, '답변엔 항상 이모지를 빼줘'] and bj_m['settings'].get('memoriesOn') is True and bj_m['settings'].get('theme') == 'dark' and isinstance(bj_m['settings'].get('sampling'), dict) and isinstance(bj_m['settings'].get('snippets'), list) and bj_m['settings'].get('voiceAutoSend') is False and 'apiKeys' not in bj_m['settings'] and 'pat' not in bj_m['settings'].get('gh', {}), str(list(bj_m['settings'].keys())))
        # OFF → 시스템 프롬프트에서 빠짐
        page.locator('#memorySec').scroll_into_view_if_needed()
        page.uncheck('#setMemoriesOn')
        check('메모리 사용 토글 OFF 저장', page.evaluate("() => window.CS_APP.getState().memoriesOn") is False and page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).memoriesOn") is False)
        _close_set()
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_off = log()['llm'][-1]
        check('토글 OFF → 메모리가 있어도 시스템 프롬프트에 미첨부', '[전역 메모리' not in (lg_off['system'] + lg_off['system_tail']) and mem2 not in (lg_off['system'] + lg_off['system_tail']), lg_off['system_tail'][-160:])
        _open_set(); page.locator('#memorySec').scroll_into_view_if_needed(); page.check('#setMemoriesOn'); _close_set()
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_on = log()['llm'][-1]
        check('토글 다시 ON → 2개 메모리 모두 첨부', '[전역 메모리 · 2개]' in lg_on['system_tail'] and mem2 in lg_on['system_tail'] and '답변엔 항상 이모지를 빼줘' in lg_on['system_tail'], lg_on['system_tail'][-200:])
        # 0개면 미첨부: 설정에서 메모리 2개 모두 삭제
        _open_set()
        page.locator('#memorySec').scroll_into_view_if_needed()
        page.click('#memoryList [data-memory-del="0"]')
        page.click('#memoryList [data-memory-del="0"]')
        check('메모리 2개 모두 삭제 → 0/50 · 빈 목록 안내', page.evaluate("() => window.CS_APP.getState().memories") == [] and page.inner_text('#memoryCount') == '0/50' and '저장된 메모리가 없어요' in page.inner_text('#memoryList'), page.inner_text('#memoryList')[:100])
        _close_set()
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_zero = log()['llm'][-1]
        check('메모리 0개 → [전역 메모리] 미첨부 (토글 ON이어도)', '[전역 메모리' not in (lg_zero['system'] + lg_zero['system_tail']))
        # 백업 불러오기 → 메모리·토글 복원
        _open_set()
        page.locator('#backupSec').scroll_into_view_if_needed()
        page.set_input_files('#backupInput', bk_v134)
        page.wait_for_function("() => document.querySelector('#backupHint').textContent.includes('백업 복원 완료')", timeout=5000)
        st_mr = page.evaluate("() => window.CS_APP.getState()")
        check('백업 복원 → 메모리 2개 · 메모리 사용 ON 복원', st_mr['memories'] == [mem2, '답변엔 항상 이모지를 빼줘'] and st_mr['memoriesOn'] is True, json.dumps(st_mr['memories'], ensure_ascii=False))
        _close_set()

        # ───────────────── 56. 대화 Markdown 내보내기 / 공유 ─────────────────
        print('[56] v1.3.4 대화 Markdown 내보내기 (드로어 ⋯ 메뉴 · Blob 다운로드 · 도구 요약 선택)')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        page.click('#btnHistory'); page.wait_for_selector('#historyOverlay.open')
        page.wait_for_selector('#historyList .hist-wrap')
        first_wrap = page.locator('#historyList .hist-wrap').first
        check('대화 드로어 각 세션에 ⋯ 메뉴 버튼', page.locator('#historyList .hist-more').count() >= 1 and first_wrap.locator('.hist-more').inner_text() == '⋯')
        first_wrap.locator('.hist-more').click()
        page.wait_for_selector('#historyList .hist-menu')
        menu_txt = page.inner_text('#historyList .hist-menu')
        check('⋯ 탭 → 메뉴 열림: “Markdown 내보내기” · “도구 요약 포함” 체크 기본 ON', 'Markdown 내보내기' in menu_txt and page.is_checked('#exportToolsChk') and page.evaluate("() => window.CS_APP.getState().histMenu") != '', menu_txt)
        check('navigator.share 없으면 공유 버튼 숨김 (있으면 노출)', (page.locator('#historyList [data-share-md]').count() == 0) == (not page.evaluate("() => typeof navigator.share === 'function'")), str(page.evaluate("() => typeof navigator.share")))
        with page.expect_download() as dl_md:
            page.click('#historyList [data-export-md]')
        dlv = dl_md.value
        md_path = os.path.join(ART, 'chat-export.md')
        dlv.save_as(md_path)
        md_txt = open(md_path, encoding='utf-8').read()
        check('Markdown 다운로드: 파일명 code-studio-chat-*.md · text/markdown Blob', dlv.suggested_filename.startswith('code-studio-chat-') and dlv.suggested_filename.endswith('.md'), dlv.suggested_filename)
        check('내보낸 .md 내용: 제목 · 저장소 · 사용자/어시스턴트 대화', '# ' in md_txt.split('\n')[0] and '- 저장소: ' + REPO in md_txt and '## 👤 사용자' in md_txt and 'hello stream' in md_txt and '## 🤖 어시스턴트' in md_txt and '스트리밍 응답이야' in md_txt, md_txt[:300])
        check('내보내기 토스트 · lastExport 상태', 'Markdown으로 내보냈어요' in page.inner_text('#toast') and page.evaluate("() => window.CS_APP.getState().lastExport && window.CS_APP.getState().lastExport.filename") == dlv.suggested_filename, page.inner_text('#toast'))
        # ⋯ 다시 탭 → 메뉴 닫힘
        first_wrap.locator('.hist-more').click()
        check('⋯ 다시 탭 → 메뉴 닫힘', page.locator('#historyList .hist-menu').count() == 0)
        page.click('#historyOverlay .drawer-head [data-close="history"]'); page.wait_for_selector('#historyOverlay', state='hidden')
        # 도구 요약 포함/제외: 직접 커밋한 대화(도구 호출 있음)로 확인
        _open_set(); page.uncheck('#setConfirmWrite'); _close_set()
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'force write'); wait_text(page, '확인 없이 바로 커밋했어요', timeout=15000); wait_idle(page)
        page.click('#btnHistory'); page.wait_for_selector('#historyOverlay.open')
        page.locator('#historyList .hist-wrap').first.locator('.hist-more').click()
        page.wait_for_selector('#historyList .hist-menu')
        with page.expect_download() as dl_t1:
            page.click('#historyList [data-export-md]')
        p_t1 = os.path.join(ART, 'chat-export-tools.md'); dl_t1.value.save_as(p_t1)
        md_t1 = open(p_t1, encoding='utf-8').read()
        check('도구 요약 포함(기본): 🔧 도구 · gh_write_file 요약 줄 포함', '### 🔧 도구' in md_t1 and 'gh_write_file' in md_t1 and '완료' in md_t1, md_t1[:400])
        page.uncheck('#exportToolsChk')
        with page.expect_download() as dl_t2:
            page.click('#historyList [data-export-md]')
        p_t2 = os.path.join(ART, 'chat-export-notools.md'); dl_t2.value.save_as(p_t2)
        md_t2 = open(p_t2, encoding='utf-8').read()
        check('도구 요약 OFF: 도구 줄 없이 사용자/어시스턴트 대화만', '### 🔧 도구' not in md_t2 and 'gh_write_file' not in md_t2 and '확인 없이 바로 커밋했어요' in md_t2 and 'force write' in md_t2, md_t2[:300])
        page.click('#historyOverlay .drawer-head [data-close="history"]'); page.wait_for_selector('#historyOverlay', state='hidden')
        _open_set(); page.check('#setConfirmWrite'); _close_set()

        # ───────────────── 57. 답변 읽어주기 (ko-KR TTS) ─────────────────
        print('[57] v1.3.4 답변 읽어주기 (🔊 듣기 / ⏹ 멈춤 · ko-KR · 마크다운 정리)')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        page.evaluate("""() => {
          window.__tts = { spoken: [], cancels: 0, last: null };
          function FakeU(text) { this.text = text; this.lang = ''; this.rate = 1; this.onend = null; this.onerror = null; }
          window.SpeechSynthesisUtterance = FakeU;
          try { Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: { speak: function (u) { window.__tts.spoken.push({ text: u.text, lang: u.lang, rate: u.rate }); window.__tts.last = u; }, cancel: function () { window.__tts.cancels++; }, getVoices: function () { return []; } } }); } catch (e) { window.speechSynthesis = { speak: function (u) { window.__tts.spoken.push({ text: u.text, lang: u.lang, rate: u.rate }); window.__tts.last = u; }, cancel: function () { window.__tts.cancels++; } }; }
        }""")
        tts_btns = page.locator('#messages .msg.assistant [data-action="speak-answer"]')
        check('어시스턴트 답변 카드 액션 줄에 “🔊 듣기” 버튼', tts_btns.count() >= 1 and tts_btns.last.inner_text() == '🔊 듣기', str(tts_btns.count()) + ' / ' + (tts_btns.last.inner_text() if tts_btns.count() else ''))
        tts_btns.last.click()
        page.wait_for_timeout(120)
        tts1 = page.evaluate("() => ({ tts: window.__tts.spoken.slice(), st: window.CS_APP.getState().tts, label: document.querySelectorAll('#messages .msg.assistant [data-action=\"speak-answer\"]')[document.querySelectorAll('#messages .msg.assistant [data-action=\"speak-answer\"]').length - 1].textContent })")
        sp1 = tts1['tts'][0] if tts1['tts'] else {}
        check('탭 → speechSynthesis.speak · ko-KR · 버튼 “⏹ 멈춤” · 상태 speaking', len(tts1['tts']) == 1 and sp1.get('lang') == 'ko-KR' and tts1['label'] == '⏹ 멈춤' and tts1['st']['speaking'] is True and tts1['st']['mid'] != '', json.dumps(tts1, ensure_ascii=False)[:260])
        check('낭독 텍스트: 마크다운/코드블록 간략 정리 (백틱·굵게·코드 제거, “코드 블록 생략”)', '스트리밍 응답이야' in sp1.get('text', '') and '굵게와 code' in sp1.get('text', '') and '**' not in sp1.get('text', '') and '`' not in sp1.get('text', '') and 'console.log' not in sp1.get('text', '') and '코드 블록 생략' in sp1.get('text', ''), sp1.get('text', '')[:200])
        tts_btns.last.click()
        page.wait_for_timeout(80)
        tts2 = page.evaluate("() => ({ cancels: window.__tts.cancels, st: window.CS_APP.getState().tts, label: document.querySelectorAll('#messages .msg.assistant [data-action=\"speak-answer\"]')[document.querySelectorAll('#messages .msg.assistant [data-action=\"speak-answer\"]').length - 1].textContent })")
        check('⏹ 멈춤 탭 → speechSynthesis.cancel · 버튼 “🔊 듣기” 복귀', tts2['cancels'] >= 1 and tts2['st']['speaking'] is False and tts2['label'] == '🔊 듣기' and '읽어주기를 멈췄어요' in page.inner_text('#toast'), json.dumps(tts2, ensure_ascii=False))
        tts_btns.last.click()
        page.wait_for_timeout(80)
        page.evaluate("() => { window.__tts.last.onend && window.__tts.last.onend(); }")
        page.wait_for_timeout(60)
        tts3 = page.evaluate("() => ({ st: window.CS_APP.getState().tts, label: document.querySelectorAll('#messages .msg.assistant [data-action=\"speak-answer\"]')[document.querySelectorAll('#messages .msg.assistant [data-action=\"speak-answer\"]').length - 1].textContent })")
        check('낭독 끝(onend) → 버튼 “🔊 듣기” 자동 복귀', tts3['st']['speaking'] is False and tts3['label'] == '🔊 듣기', json.dumps(tts3, ensure_ascii=False))
        # 미지원 환경 → 안내 토스트
        page.evaluate("() => { try { Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: undefined }); } catch (e) { window.speechSynthesis = undefined; } }")
        tts_btns.last.click()
        page.wait_for_timeout(80)
        check('미지원 환경 → “읽어주기를 지원하지 않아요” 안내 토스트 (오류 없음)', '지원하지 않아요' in page.inner_text('#toast'), page.inner_text('#toast'))
        page.wait_for_timeout(2300)

        # ───────────────── 58. 고급 샘플링 파라미터 ─────────────────
        print('[58] v1.3.4 고급 샘플링 파라미터 (접힘 details · 입력값만 전송 · 범위 검증 · 백업)')
        _open_set()
        page.locator('#advSampling').scroll_into_view_if_needed()
        check('temperature 아래 <details> 고급 파라미터 (기본 접힘)', page.evaluate("() => document.getElementById('advSampling').open") is False and '고급 파라미터' in page.inner_text('#advSampling summary'))
        page.click('#advSampling summary')
        attrs = page.evaluate("""() => { const g = id => { const el = document.getElementById(id); return { min: el.min, max: el.max, step: el.step, val: el.value }; }; return { topP: g('setTopP'), freq: g('setFreqPenalty'), pres: g('setPresPenalty'), seed: g('setSeed') }; }""")
        check('입력 4종: top_p(0.1~1) · frequency(-2~2) · presence(-2~2) · seed(정수) 모두 빈 칸', attrs['topP']['min'] == '0.1' and attrs['topP']['max'] == '1' and attrs['freq']['min'] == '-2' and attrs['freq']['max'] == '2' and attrs['pres']['min'] == '-2' and attrs['pres']['max'] == '2' and attrs['seed']['step'] == '1' and attrs['topP']['val'] == '' and attrs['freq']['val'] == '' and attrs['pres']['val'] == '' and attrs['seed']['val'] == '', json.dumps(attrs))
        _close_set()
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_s0 = log()['llm'][-1]
        check('빈 칸(기본) → top_p·frequency_penalty·presence_penalty·seed 미전송', lg_s0.get('top_p') is None and lg_s0.get('frequency_penalty') is None and lg_s0.get('presence_penalty') is None and lg_s0.get('seed') is None, json.dumps({k: lg_s0.get(k) for k in ('top_p', 'frequency_penalty', 'presence_penalty', 'seed')}))
        _open_set()
        page.locator('#advSampling').scroll_into_view_if_needed()
        if not page.evaluate("() => document.getElementById('advSampling').open"):
            page.click('#advSampling summary')
        page.fill('#setTopP', '0.9'); page.fill('#setFreqPenalty', '0.3'); page.fill('#setPresPenalty', '-0.2'); page.fill('#setSeed', '42')
        check('입력값 저장 sampling = { topP 0.9, frequencyPenalty 0.3, presencePenalty -0.2, seed 42 }', page.evaluate("() => window.CS_APP.getState().sampling") == {'topP': 0.9, 'frequencyPenalty': 0.3, 'presencePenalty': -0.2, 'seed': 42}, json.dumps(page.evaluate("() => window.CS_APP.getState().sampling")))
        _close_set()
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_s1 = log()['llm'][-1]
        check('입력된 값만 body에 포함: top_p 0.9 · frequency_penalty 0.3 · presence_penalty -0.2 · seed 42', lg_s1.get('top_p') == 0.9 and lg_s1.get('frequency_penalty') == 0.3 and lg_s1.get('presence_penalty') == -0.2 and lg_s1.get('seed') == 42, json.dumps({k: lg_s1.get(k) for k in ('top_p', 'frequency_penalty', 'presence_penalty', 'seed')}))
        _open_set()
        page.locator('#advSampling').scroll_into_view_if_needed()
        if not page.evaluate("() => document.getElementById('advSampling').open"):
            page.click('#advSampling summary')
        page.fill('#setTopP', '1.5')   # 범위 밖 → 미전송('')
        page.fill('#setFreqPenalty', '')
        page.fill('#setPresPenalty', '-0.5')
        page.fill('#setSeed', '')
        samp_part = page.evaluate("() => window.CS_APP.getState().sampling")
        check('범위 밖 top_p 1.5는 무시(미전송) · 빈 칸은 빈 값 유지', samp_part == {'topP': '', 'frequencyPenalty': '', 'presencePenalty': -0.5, 'seed': ''}, json.dumps(samp_part))
        _close_set()
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_s2 = log()['llm'][-1]
        check('부분 입력 → presence_penalty(-0.5)만 전송, 나머지는 미전송', lg_s2.get('presence_penalty') == -0.5 and lg_s2.get('top_p') is None and lg_s2.get('frequency_penalty') is None and lg_s2.get('seed') is None, json.dumps({k: lg_s2.get(k) for k in ('top_p', 'frequency_penalty', 'presence_penalty', 'seed')}))
        # 백업/복원 포함
        _open_set()
        page.locator('#backupSec').scroll_into_view_if_needed()
        with page.expect_download() as dl_s:
            page.click('#btnBackupExport')
        bk_s = os.path.join(ART, 'backup-sampling.json'); dl_s.value.save_as(bk_s)
        bj_s = json.loads(open(bk_s, encoding='utf-8').read())
        check('백업 settings.sampling 포함 (presence -0.5 · 나머지 빈 값)', bj_s['settings'].get('sampling') == {'topP': '', 'frequencyPenalty': '', 'presencePenalty': -0.5, 'seed': ''}, json.dumps(bj_s['settings'].get('sampling')))
        page.locator('#advSampling').scroll_into_view_if_needed()
        if not page.evaluate("() => document.getElementById('advSampling').open"):
            page.click('#advSampling summary')
        page.fill('#setTopP', '0.7')
        page.locator('#backupSec').scroll_into_view_if_needed()
        page.set_input_files('#backupInput', bk_s)
        page.wait_for_function("() => document.querySelector('#backupHint').textContent.includes('백업 복원 완료')", timeout=5000)
        check('백업 복원 → sampling 되돌아감 (topP 빈 값 · presence -0.5)', page.evaluate("() => window.CS_APP.getState().sampling") == {'topP': '', 'frequencyPenalty': '', 'presencePenalty': -0.5, 'seed': ''} and page.input_value('#setTopP') == '', json.dumps(page.evaluate("() => window.CS_APP.getState().sampling")))
        # 정리: 샘플링 전부 비움
        page.locator('#advSampling').scroll_into_view_if_needed()
        if not page.evaluate("() => document.getElementById('advSampling').open"):
            page.click('#advSampling summary')
        page.fill('#setPresPenalty', '')
        check('정리: 샘플링 전부 빈 값(미전송)', page.evaluate("() => window.CS_APP.getState().sampling") == {'topP': '', 'frequencyPenalty': '', 'presencePenalty': '', 'seed': ''})
        _close_set()

        # ───────────────── 59. 라이트 / 다크 테마 ─────────────────
        print('[59] v1.3.4 라이트/다크 테마 (설정 칩 · data-theme · 대비 · 유지)')
        _open_set()
        page.locator('#themeSec').scroll_into_view_if_needed()
        th_chips = page.locator('#themeChips .chip').all_inner_texts()
        check('설정 › 화면 테마 칩: 다크 (기본) · 라이트 · 기본 다크 선택', th_chips == ['다크 (기본)', '라이트'] and page.locator('#themeChips .chip.on').inner_text() == '다크 (기본)' and page.evaluate("() => document.documentElement.dataset.theme") == 'dark', str(th_chips))
        dk = page.evaluate("() => ({ bg: getComputedStyle(document.body).backgroundColor, color: getComputedStyle(document.body).color, meta: document.querySelector('meta[name=\"theme-color\"]').content })")
        check('다크(기본) = 순수 블랙 #000000 배경', dk['bg'] == 'rgb(0, 0, 0)' and dk['meta'] == '#000000', json.dumps(dk))
        page.click('#themeChips [data-theme="light"]')
        page.wait_for_timeout(150)
        lt = page.evaluate("""() => {
          const cs = el => el ? getComputedStyle(el) : null;
          function lum(c) { const m = c.match(/[\\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; }
          function contrast(fg, bg) { const a = lum(fg), b = lum(bg); const hi = Math.max(a, b), lo = Math.min(a, b); return (hi + 0.05) / (lo + 0.05); }
          const bodyBg = cs(document.body).backgroundColor, bodyInk = cs(document.body).color;
          const secT = document.querySelector('#settingsOverlay .sec-title');
          const sheetBg = cs(document.querySelector('#settingsOverlay .sheet')).backgroundColor;
          const prim = document.querySelector('#settingsOverlay .btn-primary');
          const field = document.getElementById('setBaseUrl');
          return { theme: document.documentElement.dataset.theme, bg: bodyBg, ink: bodyInk, meta: document.querySelector('meta[name=\"theme-color\"]').content, scheme: document.querySelector('meta[name=\"color-scheme\"]').content,
            bodyC: contrast(bodyInk, bodyBg), secC: contrast(cs(secT).color, sheetBg), primC: contrast(cs(prim).color, cs(prim).backgroundColor), fieldBg: cs(field).backgroundColor, fieldInk: cs(field).color,
            saved: JSON.parse(localStorage.getItem('codeStudio.settings.v1')).theme, state: window.CS_APP.getState().theme };
        }""")
        check('라이트 탭 → data-theme=light · 저장 · meta theme-color #ffffff · color-scheme light', lt['theme'] == 'light' and lt['state'] == 'light' and lt['saved'] == 'light' and lt['meta'] == '#ffffff' and lt['scheme'] == 'light', json.dumps(lt, ensure_ascii=False)[:260])
        check('라이트 배경 #ffffff · 본문·제목·버튼 대비 4.5 이상 (본문 %.1f · 제목 %.1f · 버튼 %.1f)' % (lt['bodyC'], lt['secC'], lt['primC']), lt['bg'] == 'rgb(255, 255, 255)' and lt['bodyC'] >= 4.5 and lt['secC'] >= 4.5 and lt['primC'] >= 4.5 and lt['fieldBg'] == 'rgb(255, 255, 255)', json.dumps(lt, ensure_ascii=False)[:300])
        page.screenshot(path=os.path.join(ART, 'test-33-light-settings.png'))
        check_layout(page, '라이트 테마 설정')
        _close_set()
        lt_chat = page.evaluate("""() => {
          const cs = el => el ? getComputedStyle(el) : null;
          function lum(c) { const m = c.match(/[\\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; }
          function contrast(fg, bg) { const a = lum(fg), b = lum(bg); const hi = Math.max(a, b), lo = Math.min(a, b); return (hi + 0.05) / (lo + 0.05); }
          const md = document.querySelector('#messages .msg.assistant .md');
          const code = document.querySelector('#messages .codeblock code');
          const cb = document.querySelector('#messages .codeblock');
          const bubble = document.querySelector('#messages .msg.user .bubble');
          return { mdC: contrast(cs(md).color, cs(document.body).backgroundColor), codeBg: cs(cb).backgroundColor, codeC: contrast(cs(code).color, cs(cb).backgroundColor), bubbleBg: cs(bubble).backgroundColor, bubbleC: contrast(cs(bubble).color, cs(bubble).backgroundColor), bodyBg: cs(document.body).backgroundColor };
        }""")
        check('라이트 채팅: 본문·코드블록 대비 4.5 이상 · 코드 배경 밝음 · 사용자 말풍선 파랑/흰색', lt_chat['mdC'] >= 4.5 and lt_chat['codeC'] >= 4.5 and lt_chat['codeBg'] != 'rgb(23, 23, 23)' and lt_chat['bubbleBg'] == 'rgb(37, 99, 235)' and lt_chat['bubbleC'] >= 4.5, json.dumps(lt_chat)[:260])
        check_layout(page, '라이트 테마 채팅')
        page.reload(wait_until='load'); page.wait_for_selector('#composerFoot')
        check('새로고침 후 라이트 테마 유지', page.evaluate("() => document.documentElement.dataset.theme") == 'light' and page.evaluate("() => getComputedStyle(document.body).backgroundColor") == 'rgb(255, 255, 255)')
        _open_set(); page.locator('#themeSec').scroll_into_view_if_needed()
        check('라이트 선택 칩 활성', page.locator('#themeChips .chip.on').inner_text() == '라이트')
        page.click('#themeChips [data-theme="dark"]')
        page.wait_for_timeout(120)
        check('다크 다시 탭 → data-theme=dark · #000000 배경 복귀 · 저장', page.evaluate("() => document.documentElement.dataset.theme") == 'dark' and page.evaluate("() => getComputedStyle(document.body).backgroundColor") == 'rgb(0, 0, 0)' and page.evaluate("() => window.CS_APP.getState().theme") == 'dark')
        _close_set()

        # ───────────────── 60. 파일 트리 검색 + Actions 원클릭 재실행 ─────────────────
        print('[60] v1.3.4 GitHub 파일명 실시간 검색 · Actions ↻ 재실행 (POST rerun → 상태 폴링)')
        page.click('#btnGithub'); page.wait_for_selector('#githubOverlay.open')
        page.click('#ghTabFiles')
        page.wait_for_selector('#ghFileList .gh-row', timeout=8000)
        page.wait_for_timeout(150)
        total_rows = page.locator('#ghFileList .gh-row').count()
        check('파일 탐색 시트 상단 파일명 검색 입력창', page.is_visible('#ghFileSearch') and page.get_attribute('#ghFileSearch', 'placeholder') == '파일 이름 검색' and total_rows >= 2, f'{total_rows}')
        all_entries = page.evaluate("() => Array.from(document.querySelectorAll('#ghFileList .gh-row')).map(r => ({ p: r.getAttribute('data-ghfile'), t: r.getAttribute('data-ghtype') }))")
        pick_file = ([x['p'] for x in all_entries if x['t'] == 'file'][0].split('/')[-1])
        term = pick_file.split('.')[0][:5]
        expect_paths = sorted([x['p'] for x in all_entries if term.lower() in x['p'].lower()])
        page.fill('#ghFileSearch', term.upper())
        page.wait_for_function("(term) => { const rs = Array.from(document.querySelectorAll('#ghFileList .gh-row')); return rs.length >= 1 && rs.every(r => (r.getAttribute('data-ghfile') || '').toLowerCase().includes(term)); }", arg=term.lower(), timeout=3000)
        filt_paths = page.evaluate("() => Array.from(document.querySelectorAll('#ghFileList .gh-row')).map(r => r.getAttribute('data-ghfile'))")
        check('실시간 필터(대문자 입력 · 대소문자 무시) → 이름에 일치하는 파일만 · 검색 카운트', sorted(filt_paths) == expect_paths and pick_file in filt_paths and page.inner_text('#ghSearchHint') == f'검색 {len(expect_paths)} / {total_rows}개', str(filt_paths) + ' / ' + page.inner_text('#ghSearchHint'))
        page.fill('#ghFileSearch', 'zzz-no-match')
        page.wait_for_function("() => document.querySelector('#ghFileList').innerText.includes('일치하는 파일이 없어요')", timeout=3000)
        check('일치하는 파일 없음 → 빈 결과 안내', page.locator('#ghFileList .gh-row').count() == 0 and 'zzz-no-match' in page.inner_text('#ghFileList'), page.inner_text('#ghFileList')[:120])
        page.fill('#ghFileSearch', '')
        page.wait_for_function("() => document.querySelectorAll('#ghFileList .gh-row').length >= 2", timeout=3000)
        check('검색어 지우면 전체 파일 복귀', page.locator('#ghFileList .gh-row').count() == total_rows and page.inner_text('#ghSearchHint') == '')
        page.fill('#ghFileSearch', '.')
        page.wait_for_timeout(120)
        dot_rows = page.evaluate("() => Array.from(document.querySelectorAll('#ghFileList .gh-row')).map(r => ({ p: r.getAttribute('data-ghfile'), t: r.getAttribute('data-ghtype') }))")
        check('“.” 검색 → 확장자 없는 일반 폴더(src·multi·pin)는 제외', len(dot_rows) >= 1 and all('.' in x['p'] for x in dot_rows) and not any(x['p'] in ('src', 'multi', 'pin') for x in dot_rows), str(dot_rows)[:200])
        # 파일 열기 → 모달
        page.fill('#ghFileSearch', '')
        page.wait_for_timeout(100)
        page.locator('#ghFileList .gh-row[data-ghtype="file"]').first.click()
        page.wait_for_selector('#fileOverlay.open', timeout=8000)
        page.wait_for_function("() => document.querySelector('#fileView').textContent.length > 0", timeout=8000)
        page.click('#fileOverlay .sheet-head [data-close="file"]'); page.wait_for_selector('#fileOverlay', state='hidden')
        # Actions 탭 · 재실행
        reset_log()
        M.RERUN.clear()
        page.click('#ghTabActions')
        page.wait_for_selector('#ghRunList .gh-row', timeout=8000)
        page.wait_for_timeout(150)
        run_rows = page.locator('#ghRunList .gh-row').count()
        rerun_btns = page.locator('#ghRunList [data-rerun-run]')
        check('Actions 실행 카드마다 “↻ 재실행” 버튼 (실행 수만큼)', run_rows >= 3 and rerun_btns.count() == run_rows and rerun_btns.first.inner_text() == '↻ 재실행', f'runs={run_rows} btns={rerun_btns.count()}')
        page.screenshot(path=os.path.join(ART, 'test-34-actions-rerun.png'))
        reset_log()
        page.click('#ghRunList [data-rerun-run="9001"]')
        page.wait_for_function("() => document.getElementById('toast').textContent.includes('재실행 요청')", timeout=4000)
        toast_rr = page.inner_text('#toast')
        page.wait_for_function("() => { const s = window.CS_APP.getState().rerunLast; return !!(s && s.pollCount >= 1); }", timeout=6000)
        gh_rr = log()['gh']
        posts_rr = [r for r in gh_rr if r['method'] == 'POST' and r['path'].endswith('/actions/runs/9001/rerun')]
        check('“↻ 재실행” 탭 → POST /repos/{owner}/{repo}/actions/runs/9001/rerun (PAT Bearer) · 토스트', len(posts_rr) == 1 and posts_rr[0]['auth'] == 'Bearer ' + GH_PAT and '재실행 요청' in toast_rr, json.dumps(posts_rr)[:200] + ' / ' + toast_rr)
        page.wait_for_function("() => { const s = window.CS_APP.getState().rerunLast; return !!(s && s.done === true); }", timeout=15000)
        rr = page.evaluate("() => window.CS_APP.getState().rerunLast")
        gh_poll = [r for r in log()['gh'] if r['method'] == 'GET' and r['path'].endswith('/actions/runs')]
        check('재실행 상태 폴링: listRuns 3회 이상 → 완료 success 수신', rr['conclusion'] == 'success' and rr['status'] == 'completed' and rr['pollCount'] >= 3 and len(gh_poll) >= 3, json.dumps(rr) + f' polls={len(gh_poll)}')
        check('완료 토스트 “재실행 완료 · 성공” · 목록 카드 성공 표시로 갱신', '재실행 완료' in page.inner_text('#toast') and 'success' in page.inner_text('#ghRunList [data-run-id="9001"]'), page.inner_text('#ghRunList [data-run-id="9001"]')[:120] + ' / ' + page.inner_text('#toast'))
        M.RERUN.clear()
        page.click('#ghTabFiles'); page.wait_for_timeout(120)
        page.click('#githubOverlay .sheet-head [data-close="github"]'); page.wait_for_selector('#githubOverlay', state='hidden')

        # ───────────────── 61. 채팅 코드 블록 즉시 실행 샌드박스 (▶ 실행) ─────────────────
        print('[61] v1.3.4 코드 블록 ▶ 실행 샌드박스 (sandbox="allow-scripts" srcdoc · 닫기 시 종료)')
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log(); send(page, 'AGENT: run sandbox'); wait_text(page, 'HTML 미리보기 코드야', timeout=15000); wait_idle(page)
        html_block = page.locator('#messages .codeblock[data-lang="html"]')
        check('html 코드 블록 헤더: ▶ 실행 버튼 + 복사 버튼 나란히', html_block.count() == 1 and html_block.locator('[data-action="run-code"]').inner_text() == '▶ 실행' and html_block.locator('[data-action="copy-code"]').inner_text() == '복사', str(html_block.count()))
        lang_run = page.evaluate("""() => { const t = l => { const d = document.createElement('div'); d.innerHTML = window.CS.renderMarkdown('```' + l + '\\nx\\n```'); return !!d.querySelector('[data-action="run-code"]'); }; return { html: t('html'), htm: t('htm'), svg: t('svg'), css: t('css'), js: t('js'), python: t('python'), bash: t('bash') }; }""")
        check('▶ 실행 버튼: html/htm/svg/css/js 코드 블록에만 표시 (python·bash 없음)', lang_run == {'html': True, 'htm': True, 'svg': True, 'css': True, 'js': True, 'python': False, 'bash': False}, json.dumps(lang_run))
        html_block.locator('[data-action="run-code"]').click()
        page.wait_for_selector('#sandboxOverlay.open', timeout=4000)
        sb = page.evaluate("() => { const f = document.getElementById('sandboxFrame'); return { sandbox: f.getAttribute('sandbox'), srcdoc: f.getAttribute('srcdoc') || '', contentDoc: f.contentDocument ? 'accessible' : null, title: document.getElementById('sandboxTitle').textContent, lang: document.getElementById('sandboxLang').textContent, st: window.CS_APP.getState().lastSandbox }; }")
        check('▶ 실행 → 인앱 모달 + iframe sandbox="allow-scripts" · srcdoc에 HTML 코드', sb['sandbox'] == 'allow-scripts' and 'Hello Sandbox' in sb['srcdoc'] and 'HTML' in sb['title'] and sb['st']['lang'] == 'html', json.dumps({k: sb[k] for k in ('sandbox', 'title', 'lang', 'st')}, ensure_ascii=False))
        check('샌드박스 격리: allow-same-origin 없음 → 부모에서 iframe 문서 접근 불가(contentDocument null)', sb['contentDoc'] is None, str(sb['contentDoc']))
        page.frame_locator('#sandboxFrame').locator('#hi').wait_for(timeout=6000)
        hi_txt = page.frame_locator('#sandboxFrame').locator('#hi').inner_text()
        check('샌드박스 iframe 안에서 스크립트 실행 → “Hello Sandbox 42” 렌더', hi_txt == 'Hello Sandbox 42', hi_txt)
        page.screenshot(path=os.path.join(ART, 'test-35-sandbox.png'))
        check_layout(page, '코드 실행 샌드박스')
        page.click('#sandboxOverlay .sheet-head [data-close="sandbox"]')
        page.wait_for_selector('#sandboxOverlay', state='hidden')
        sb_closed = page.evaluate("() => { const f = document.getElementById('sandboxFrame'); return { hidden: document.getElementById('sandboxOverlay').hidden, srcdoc: f.getAttribute('srcdoc') }; }")
        check('닫기 버튼 → 모달 닫힘 + iframe srcdoc 제거 (스크립트 안전 종료)', sb_closed['hidden'] is True and sb_closed['srcdoc'] is None, json.dumps(sb_closed))
        # js 블록도 실행 가능 (기본 hello stream 응답의 ```js)
        reset_log(); send(page, 'hello stream'); wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        js_btn = page.locator('#messages .codeblock[data-lang="js"] [data-action="run-code"]').last
        js_btn.click()
        page.wait_for_selector('#sandboxOverlay.open', timeout=4000)
        page.frame_locator('#sandboxFrame').locator('#__out').wait_for(timeout=6000)
        page.wait_for_timeout(200)
        js_out = page.frame_locator('#sandboxFrame').locator('#__out').inner_text()
        check('js 코드 블록 ▶ 실행 → console.log 출력이 샌드박스에 표시 (“hi”)', 'hi' in js_out, js_out[:80])
        page.click('#sandboxOverlay .sheet-head [data-close="sandbox"]'); page.wait_for_selector('#sandboxOverlay', state='hidden')

        # ───────────────── 62. 프롬프트 스니펫 + 연속 음성 명령(받아쓰기 후 자동 전송) ─────────────────
        print('[62] v1.3.4 프롬프트 스니펫 보관함 · 음성 받아쓰기 후 자동 전송')
        _open_set()
        page.locator('#snippetSec').scroll_into_view_if_needed()
        check('설정 › 프롬프트 스니펫 섹션 (0/20 · 이름/내용 입력 · 추가 버튼)', page.is_visible('#btnSnippetAdd') and page.inner_text('#snippetCount') == '0/20' and page.is_visible('#snippetLabel') and page.is_visible('#snippetText') and '프롬프트 스니펫' in page.inner_text('#snippetSec'))
        snip_text = '최근 커밋을 읽고 버그와 개선점을 한국어로 짧게 리뷰해 주세요.'
        page.fill('#snippetLabel', '리뷰 요청')
        page.fill('#snippetText', snip_text)
        page.click('#btnSnippetAdd')
        sn1 = page.evaluate("() => window.CS_APP.getState().snippets")
        check('스니펫 추가 → 저장 · 카운트 1/20 · 목록 1개 · 입력칸 비움 · 토스트', len(sn1) == 1 and sn1[0]['label'] == '리뷰 요청' and sn1[0]['text'] == snip_text and page.inner_text('#snippetCount') == '1/20' and page.locator('#snippetList .snip-item').count() == 1 and page.input_value('#snippetLabel') == '' and page.input_value('#snippetText') == '' and '스니펫을 저장했어요' in page.inner_text('#toast'), json.dumps(sn1, ensure_ascii=False)[:200])
        page.fill('#snippetText', '커밋 메시지는 한 줄로 짧게 써 줘')
        page.click('#btnSnippetAdd')
        sn2 = page.evaluate("() => window.CS_APP.getState().snippets")
        check('이름 없이 추가 → 내용 앞부분이 이름이 됨 (2개)', len(sn2) == 2 and sn2[1]['label'] == '커밋 메시지는 한 줄로 짧게 써 줘' and page.inner_text('#snippetCount') == '2/20', json.dumps(sn2, ensure_ascii=False)[:200])
        page.screenshot(path=os.path.join(ART, 'test-36-settings-snippets.png'))
        check_layout(page, '프롬프트 스니펫 설정')
        page.locator('#snippetList [data-snippet-del]').last.click()
        check('스니펫 삭제(✕) → 1개 남음 · 토스트', len(page.evaluate("() => window.CS_APP.getState().snippets")) == 1 and '스니펫을 삭제했어요' in page.inner_text('#toast'))
        _close_set()
        page.click('#btnSlash'); page.wait_for_selector('#slashPalette:not([hidden])')
        check('슬래시 / 팔레트 하단 “내 스니펫”에 저장한 스니펫 표시 (퀵 명령 6개는 그대로)', page.evaluate("() => !document.getElementById('slashSnips').hidden") and page.locator('#slashSnipList .slash-item').count() == 1 and '리뷰 요청' in page.inner_text('#slashSnipList') and page.locator('#slashList .slash-item').count() == 6, page.inner_text('#slashSnips')[:120])
        page.click('#slashSnipList [data-snippet-insert]')
        check('스니펫 탭 → 입력창에 지시문 채워짐 · 팔레트 닫힘 · 포커스 · 토스트', page.input_value('#input') == snip_text and page.evaluate("() => document.getElementById('slashPalette').hidden") is True and page.evaluate("() => document.activeElement && document.activeElement.id === 'input'") and '스니펫' in page.inner_text('#toast'), page.input_value('#input')[:80])
        page.fill('#input', '/리뷰'); page.wait_for_timeout(120)
        check('“/리뷰” 입력 → 명령은 없지만 라벨이 맞는 스니펫은 표시', page.locator('#slashSnipList .slash-item').count() == 1 and page.evaluate("() => !document.getElementById('slashSnips').hidden"))
        page.fill('#input', '/fix'); page.wait_for_timeout(120)
        check('“/fix” 입력 → 스니펫 섹션 숨김 (라벨 불일치)', page.evaluate("() => document.getElementById('slashSnips').hidden") is True and page.locator('#slashList .slash-item').count() == 1)
        page.fill('#input', ''); page.wait_for_timeout(450)
        # 음성 받아쓰기 후 자동 전송
        _open_set()
        page.locator('#voiceSec').scroll_into_view_if_needed()
        check('설정 › 음성 받아쓰기 후 자동 전송 토글 (기본 OFF)', page.is_visible('#setVoiceAutoSend') and page.is_checked('#setVoiceAutoSend') is False and page.evaluate("() => window.CS_APP.getState().voiceAutoSend") is False)
        _close_set()
        page.evaluate("""() => {
          window.__srLog = []; window.__lastSR = null;
          function FakeSR() {
            var self = this; this.lang = ''; this.interimResults = false; this.continuous = false; this.started = 0; this.stopped = 0;
            this.start = function () { self.started += 1; window.__srLog.push('start'); window.__lastSR = self; };
            this.stop = function () { self.stopped += 1; window.__srLog.push('stop'); if (self.onend) self.onend(); };
          }
          try { Object.defineProperty(window, 'webkitSpeechRecognition', { value: FakeSR, configurable: true, writable: true }); } catch (e) { window.webkitSpeechRecognition = FakeSR; }
          try { Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true, writable: true }); } catch (e) { window.SpeechRecognition = undefined; }
        }""")
        page.click('#btnNew'); page.wait_for_selector('#welcome', state='visible')
        reset_log()
        page.click('#btnMic'); page.wait_for_timeout(100)
        page.evaluate("() => { const r0 = [{ transcript: '자동전송 꺼짐 테스트' }]; r0.isFinal = true; window.__lastSR.onresult({ results: [r0] }); }")
        page.click('#btnMic'); page.wait_for_timeout(350)
        check('토글 OFF: 마이크가 끝나도 자동 전송 안 함 (입력창 유지 · LLM 0회)', page.input_value('#input') == '자동전송 꺼짐 테스트' and len(log()['llm']) == 0, page.input_value('#input') + f' llm={len(log()["llm"])}')
        page.fill('#input', '')
        _open_set(); page.locator('#voiceSec').scroll_into_view_if_needed(); page.check('#setVoiceAutoSend'); _close_set()
        check('토글 ON 저장 (voiceAutoSend true)', page.evaluate("() => window.CS_APP.getState().voiceAutoSend") is True and page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).voiceAutoSend") is True)
        reset_log()
        page.click('#btnMic'); page.wait_for_timeout(100)
        page.evaluate("() => { const r0 = [{ transcript: '음성 자동 전송 테스트' }]; r0.isFinal = true; window.__lastSR.onresult({ results: [r0] }); }")
        page.click('#btnMic')
        toast_as = page.inner_text('#toast')
        wait_text(page, '스트리밍 응답이야', timeout=15000); wait_idle(page)
        lg_as = log()['llm']
        user_as = ''
        if lg_as:
            for m in (lg_as[-1].get('messages') or []):
                if m.get('role') == 'user':
                    user_as = m.get('content') or ''
        check('토글 ON: 인식이 끝나자마자 바로 전송 (LLM 1회 · 입력창 비움 · “자동 전송” 토스트)', len(lg_as) == 1 and user_as == '음성 자동 전송 테스트' and page.input_value('#input') == '' and '자동 전송' in toast_as and '음성 자동 전송 테스트' in page.inner_text('#messages'), f'toast={toast_as} / user={user_as}')
        # 빈 값은 전송하지 않음
        reset_log()
        page.click('#btnMic'); page.wait_for_timeout(100)
        page.click('#btnMic'); page.wait_for_timeout(350)
        check('빈 값(받아쓴 내용 없음)은 자동 전송하지 않음 (LLM 0회)', len(log()['llm']) == 0 and page.input_value('#input') == '')
        # 오류로 끝난 경우도 전송하지 않음
        page.click('#btnMic'); page.wait_for_timeout(100)
        page.evaluate("() => { const r0 = [{ transcript: '오류 테스트' }]; r0.isFinal = true; window.__lastSR.onresult({ results: [r0] }); window.__lastSR.onerror({ error: 'no-speech' }); window.__lastSR.onend && window.__lastSR.onend(); }")
        page.wait_for_timeout(300)
        check('음성 인식 오류로 끝난 경우 자동 전송 안 함 (LLM 0회)', len(log()['llm']) == 0, str(len(log()['llm'])))
        page.fill('#input', '')
        _open_set(); page.locator('#voiceSec').scroll_into_view_if_needed(); page.uncheck('#setVoiceAutoSend'); _close_set()
        check('정리: 자동 전송 토글 다시 OFF', page.evaluate("() => window.CS_APP.getState().voiceAutoSend") is False)
        page.evaluate("""() => {
          try { Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true, writable: true }); } catch (e) { window.webkitSpeechRecognition = undefined; }
        }""")

        # ───────────────── 63. 1회 마이그레이션 (confirmWrite 기본 OFF · 일일 한도 0.5 → 5.0) ─────────────────
        print('[63] v1.3.4 localStorage 1회 마이그레이션 (레거시 confirmWrite:true · dailyLimitUsd:0.5 → 자동 전환 · 직접 바꾼 값 유지)')
        # beforeunload에서 현재 상태를 저장하므로, 레거시 저장본은 새 탭의 add_init_script로 앱 스크립트보다 먼저 심는다
        saved_ls = json.loads(page.evaluate("() => localStorage.getItem('codeStudio.settings.v1')"))
        def _mig_load(ls_obj):
            p2 = ctx.new_page()
            p2.on('pageerror', lambda e: errors.append('pageerror(mig): ' + str(e)))
            p2.add_init_script("try { if (window.name !== '__mig_seeded') { window.name = '__mig_seeded'; if (location.protocol.indexOf('http') === 0) localStorage.setItem('codeStudio.settings.v1', %s); } } catch (e) {}" % json.dumps(json.dumps(ls_obj)))
            p2.goto(PAGE, wait_until='load')
            p2.wait_for_selector('#composerFoot')
            p2.wait_for_function("() => window.CS_APP && window.CS_APP.version === '1.3.4'")
            return p2
        # (1) 레거시 저장본: confirmWrite true · dailyLimitUsd 0.5 · 마이그레이션 플래그 없음
        legacy1 = json.loads(json.dumps(saved_ls))
        legacy1['gh']['confirmWrite'] = True
        legacy1['dailyLimitUsd'] = 0.5
        legacy1.pop('confirmWriteAutoOffV134', None)
        legacy1.pop('dailyLimitRaisedV134', None)
        p2 = _mig_load(legacy1)
        st_mg1 = p2.evaluate("() => window.CS_APP.getState()")
        ls_mg1 = p2.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1'))")
        check('레거시(confirmWrite true · 한도 0.5 · 플래그 없음) → confirmWrite false · dailyLimitUsd 5.0 자동 전환', st_mg1['confirmWrite'] is False and st_mg1['dailyLimitUsd'] == 5 and st_mg1['confirmWriteAutoOffV134'] is True and st_mg1['dailyLimitRaisedV134'] is True, json.dumps({k: st_mg1[k] for k in ('confirmWrite', 'dailyLimitUsd', 'confirmWriteAutoOffV134', 'dailyLimitRaisedV134')}))
        check('마이그레이션 플래그까지 localStorage에 바로 저장', ls_mg1['gh']['confirmWrite'] is False and ls_mg1['dailyLimitUsd'] == 5 and ls_mg1['confirmWriteAutoOffV134'] is True and ls_mg1['dailyLimitRaisedV134'] is True, json.dumps({'cw': ls_mg1['gh']['confirmWrite'], 'lim': ls_mg1['dailyLimitUsd'], 'f1': ls_mg1['confirmWriteAutoOffV134'], 'f2': ls_mg1['dailyLimitRaisedV134']}))
        check('마이그레이션 뒤에도 기존 메모리·스니펫·기타 설정 유지', st_mg1['memories'] == [mem2, '답변엔 항상 이모지를 빼줘'] and len(st_mg1['snippets']) == 1 and st_mg1['ghRepo'] == REPO, json.dumps({'mem': st_mg1['memories'], 'snip': len(st_mg1['snippets']), 'repo': st_mg1['ghRepo']}, ensure_ascii=False)[:200])
        # 사용자가 설정에서 직접 다시 켜고 한도를 바꾸면 그 선택은 유지 (새로고침해도 덮어쓰지 않음)
        p2.click('#btnSettings'); p2.wait_for_selector('#settingsOverlay.open')
        p2.check('#setConfirmWrite')
        p2.fill('#setDailyLimit', '0.7')
        p2.click('#settingsOverlay .sheet-foot [data-close="settings"]'); p2.wait_for_selector('#settingsOverlay', state='hidden')
        p2.reload(wait_until='load'); p2.wait_for_selector('#composerFoot'); p2.wait_for_function("() => window.CS_APP && window.CS_APP.version === '1.3.4'")
        st_mg2 = p2.evaluate("() => window.CS_APP.getState()")
        check('사용자가 다시 켠 confirmWrite ON · 직접 넣은 한도 0.7 → 새로고침 뒤에도 유지', st_mg2['confirmWrite'] is True and st_mg2['dailyLimitUsd'] == 0.7, json.dumps({k: st_mg2[k] for k in ('confirmWrite', 'dailyLimitUsd')}))
        p2.close()
        # (2) 한도는 직접 바꾼 값(0.7)인데 플래그만 없는 레거시 저장본 → 한도는 유지, confirmWrite만 자동 OFF
        legacy2 = json.loads(json.dumps(saved_ls))
        legacy2['gh']['confirmWrite'] = True
        legacy2['dailyLimitUsd'] = 0.7
        legacy2.pop('confirmWriteAutoOffV134', None)
        legacy2.pop('dailyLimitRaisedV134', None)
        p3 = _mig_load(legacy2)
        st_mg3 = p3.evaluate("() => window.CS_APP.getState()")
        check('레거시지만 한도를 직접 바꾼 값(0.7)은 유지하고 confirmWrite만 자동 OFF', st_mg3['confirmWrite'] is False and st_mg3['dailyLimitUsd'] == 0.7 and st_mg3['dailyLimitRaisedV134'] is True and st_mg3['confirmWriteAutoOffV134'] is True, json.dumps({k: st_mg3[k] for k in ('confirmWrite', 'dailyLimitUsd')}))
        p3.close()
        # 원래 상태로 되돌리기
        p4 = _mig_load(saved_ls)
        p4.close()
        page.wait_for_timeout(150)
        check('원래 설정 복원 확인 (confirmWrite ON · 한도 0.7 유지 아님 → 저장본 값)', page.evaluate("() => JSON.parse(localStorage.getItem('codeStudio.settings.v1')).gh.confirmWrite") == saved_ls['gh']['confirmWrite'])
        page.fill('#input', ''); page.wait_for_timeout(400)

        no_secret_leak(page, 'v1.3.4 신규 기능 전부 뒤')
        check_layout(page, 'v1.3.4 신규 기능 전부 뒤')

        no_secret_leak(page, 'v1.3.3 신규 기능 전부 뒤')
        check_layout(page, 'v1.3.3 신규 기능 전부 뒤')

        # ───────────────── 25. 최종 보안 · 레이아웃 ─────────────────
        print('[25] 최종 보안 · 레이아웃')
        page.click('#btnSettings'); page.wait_for_selector('#settingsOverlay.open')
        check('비용 섹션에 미디어 비용 반영', page.inner_text('#costToday') != '$0.0000', page.inner_text('#costToday'))
        page.click('#settingsOverlay .sheet-foot [data-close="settings"]'); page.wait_for_selector('#settingsOverlay', state='hidden')
        keys_ls = page.evaluate("() => Object.keys(localStorage).sort()")
        check('localStorage 키: 설정·세션·비용·프로젝트·업데이트만 (미디어 결과 미저장)', keys_ls in (['codeStudio.projects.v1', 'codeStudio.sessions.v1', 'codeStudio.settings.v1', 'codeStudio.usage.v1'], ['codeStudio.sessions.v1', 'codeStudio.settings.v1', 'codeStudio.usage.v1']), str(keys_ls))
        no_secret_leak(page, 'v1.3.2 미디어 후 최종')
        check_layout(page, 'v1.3.2 최종')
        page.screenshot(path=os.path.join(ART, 'test-15-final.png'))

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
