#!/usr/bin/env python3
"""Code Studio E2E용 로컬 목 서버 3종 (테스트 전용, 비밀값 없음)

  - static : PWA 파일 서빙 (http://127.0.0.1:PAGE_PORT)
  - llm    : OpenAI 호환 /v1/chat/completions 목 (스트리밍 + tool_calls 시나리오)
  - gh     : GitHub REST API 목 (repos / contents / actions / logs)
  - control: /_log, /_reset 를 static 서버에서 제공

실행: python3 tests/mock_servers.py  →  페이지 포트/LLM 포트/GH 포트를 출력하며 계속 실행
"""
import base64
import json
import os
import random
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCK = threading.Lock()
LLM_LOG = []
GH_LOG = []


def cors_headers(h):
    h.send_header('Access-Control-Allow-Origin', '*')
    h.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-GitHub-Api-Version, Accept')
    h.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS')
    h.send_header('Access-Control-Max-Age', '600')


class BaseHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def _send(self, code, body=b'', ctype='application/json; charset=utf-8', extra=None):
        if isinstance(body, str):
            body = body.encode('utf-8')
        self.send_response(code)
        cors_headers(self)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _json(self, code, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False), 'application/json; charset=utf-8')

    def _body(self):
        n = int(self.headers.get('Content-Length') or 0)
        return self.rfile.read(n) if n else b''

    def do_OPTIONS(self):
        self.send_response(204)
        cors_headers(self)
        self.send_header('Content-Length', '0')
        self.end_headers()


# ─────────────────────────────── 정적 페이지 + 제어 ───────────────────────────────
MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8', '.png': 'image/png',
    '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8',
}


class StaticHandler(BaseHandler):
    def do_GET(self):
        path = urlparse(self.path).path
        if path == '/_log':
            with LOCK:
                self._json(200, {'llm': LLM_LOG, 'gh': GH_LOG})
            return
        if path == '/' or path == '':
            path = '/index.html'
        # 테스트 전용: 임의 장소에 없는 파일 404
        rel = unquote(path).lstrip('/')
        full = os.path.normpath(os.path.join(ROOT, rel))
        if not full.startswith(ROOT) or not os.path.isfile(full):
            self._send(404, 'not found', 'text/plain; charset=utf-8')
            return
        ext = os.path.splitext(full)[1].lower()
        with open(full, 'rb') as f:
            data = f.read()
        self._send(200, data, MIME.get(ext, 'application/octet-stream'), {'Cache-Control': 'no-store'})

    def do_POST(self):
        path = urlparse(self.path).path
        if path == '/_reset':
            with LOCK:
                LLM_LOG.clear()
                GH_LOG.clear()
            self._json(200, {'ok': True})
            return
        self._json(404, {'message': 'not found'})


# ─────────────────────────────── LLM 목 ───────────────────────────────
def sse_event(obj):
    return 'data: ' + json.dumps(obj, ensure_ascii=False) + '\n\n'


class LlmHandler(BaseHandler):
    def do_POST(self):
        path = urlparse(self.path).path
        if not path.endswith('/chat/completions'):
            self._json(404, {'error': {'message': 'unknown path ' + path}})
            return
        raw = self._body()
        try:
            req = json.loads(raw.decode('utf-8'))
        except Exception:
            self._json(400, {'error': {'message': 'bad json'}})
            return
        with LOCK:
            LLM_LOG.append({
                'path': path,
                'model': req.get('model'),
                'auth': self.headers.get('Authorization', ''),
                'stream': req.get('stream'),
                'tools': [t.get('function', {}).get('name') for t in (req.get('tools') or [])],
                'tool_choice': req.get('tool_choice'),
                'max_tokens': req.get('max_tokens'),
                'venice_parameters': req.get('venice_parameters'),
                'message_count': len(req.get('messages') or []),
                'system': (req.get('messages') or [{}])[0].get('content', '')[:80],
                'messages': [{'role': m.get('role'), 'content': (m.get('content') or '')[:200] if isinstance(m.get('content'), str) else '',
                              'tool_calls': [c.get('function', {}).get('name') for c in (m.get('tool_calls') or [])]} for m in (req.get('messages') or [])],
            })
        messages = req.get('messages') or []
        last_user = ''
        last_user_idx = -1
        for idx in range(len(messages) - 1, -1, -1):
            if messages[idx].get('role') == 'user':
                last_user = messages[idx].get('content') or ''
                last_user_idx = idx
                break
        # 이번 사용자 턴에서 오간 도구 결과만 센다 (이전 턴의 tool 메시지는 제외)
        tool_msgs = [m for m in messages[last_user_idx + 1:] if m.get('role') == 'tool']
        tool_count = len(tool_msgs)
        last_tool = tool_msgs[-1].get('content', '') if tool_msgs else ''

        want_stream = bool(req.get('stream'))
        if not want_stream:
            # 비스트리밍(JSON) 경로도 지원
            text, calls = self._scenario(last_user, tool_count, last_tool)
            msg = {'role': 'assistant', 'content': text or ''}
            if calls:
                msg['tool_calls'] = calls
            self._json(200, {'id': 'mock', 'object': 'chat.completion', 'choices': [{'index': 0, 'message': msg, 'finish_reason': 'tool_calls' if calls else 'stop'}]})
            return

        # SSE 스트리밍
        self.send_response(200)
        cors_headers(self)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()

        def w(data):
            b = data.encode('utf-8')
            self.wfile.write(('%x\r\n' % len(b)).encode() + b + b'\r\n')
            self.wfile.flush()

        try:
            if 'slow stream' in last_user:
                # 중간 중단 테스트: 0.12초마다 한 조각씩
                for i in range(60):
                    w(sse_event({'choices': [{'index': 0, 'delta': {'content': '느린 응답 조각 %d ' % i}}]}))
                    time.sleep(0.12)
                w(sse_event({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]}))
                w('data: [DONE]\n\n')
                self.wfile.write(b'0\r\n\r\n')
                self.wfile.flush()
                return

            text, calls = self._scenario(last_user, tool_count, last_tool)
            if calls:
                for i, c in enumerate(calls):
                    # 이름/ID 먼저, 인자(arguments)는 두 조각으로 나눠 보내 누적 파싱을 검증한다
                    w(sse_event({'choices': [{'index': 0, 'delta': {'tool_calls': [
                        {'index': i, 'id': c['id'], 'type': 'function', 'function': {'name': c['function']['name'], 'arguments': ''}}]}}]}))
                    args = c['function']['arguments']
                    mid = max(1, len(args) // 2)
                    w(sse_event({'choices': [{'index': 0, 'delta': {'tool_calls': [
                        {'index': i, 'function': {'arguments': args[:mid]}}]}}]}))
                    w(sse_event({'choices': [{'index': 0, 'delta': {'tool_calls': [
                        {'index': i, 'function': {'arguments': args[mid:]}}]}}]}))
                w(sse_event({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'tool_calls'}]}))
                w('data: [DONE]\n\n')
            else:
                # 단어 단위로 조금씩
                parts = re.findall(r'\S+\s*', text) or [text]
                for p in parts:
                    w(sse_event({'choices': [{'index': 0, 'delta': {'content': p}}]}))
                    time.sleep(0.015)
                w(sse_event({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]}))
                w('data: [DONE]\n\n')
            self.wfile.write(b'0\r\n\r\n')
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            # 클라이언트가 중단(중간 중단 버튼)한 경우
            return

    def _scenario(self, last_user, tool_count, last_tool):
        if 'AGENT: fix readme' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_ls_1', 'type': 'function', 'function': {'name': 'gh_list_files', 'arguments': json.dumps({'path': ''})}}]
            if tool_count == 1:
                return '', [{'id': 'call_read_1', 'type': 'function', 'function': {'name': 'gh_read_file', 'arguments': json.dumps({'path': 'README.md'})}}]
            if tool_count == 2:
                return '', [{'id': 'call_write_1', 'type': 'function', 'function': {'name': 'gh_write_file', 'arguments': json.dumps({
                    'path': 'README.md', 'content': '# Demo\n\nUpdated by agent\n\n## Usage\nrun it\n', 'message': 'docs: update README'}, ensure_ascii=False)}}]
            if tool_count == 3:
                return '', [{'id': 'call_wf_1', 'type': 'function', 'function': {'name': 'gh_list_workflows', 'arguments': '{}'}}]
            if tool_count == 4:
                return '', [{'id': 'call_log_1', 'type': 'function', 'function': {'name': 'gh_get_run_logs', 'arguments': '{}'}}]
            return ('README.md를 수정해서 커밋했어요. 최근 빌드(run #12)는 실패했고 `AssertionError: expected 2 but got 3`가 원인이에요.\n\n'
                    '```diff\n- # Demo\n+ # Demo\n+ ## Usage\n```\n\n다음에 고칠 부분을 말해 주세요.'), []
        if 'AGENT: leak stored' in last_user:
            if tool_count == 0:
                fake_stored = 'sk' + '-test' + '-secret' + '-key' + '-123'
                return '', [{'id': 'call_leak2_1', 'type': 'function', 'function': {'name': 'gh_write_file', 'arguments': json.dumps({
                    'path': 'leak2.txt', 'content': 'key = "' + fake_stored + '"\n', 'message': 'oops stored key'})}}]
            return '저장된 키가 든 파일은 커밋이 막혔어요. 내용에서 키를 빼고 다시 요청해 주세요.', []
        if 'AGENT: leak key' in last_user:
            if tool_count == 0:
                # 테스트 전용 가짜 패턴 (실제 키 아님)
                fake_sk = 'sk' + '-abcdefghijklmnopqrstuvwxyz' + '1234567890'
                return '', [{'id': 'call_leak_1', 'type': 'function', 'function': {'name': 'gh_write_file', 'arguments': json.dumps({
                    'path': 'leak.txt', 'content': 'token = "' + fake_sk + '"\n', 'message': 'oops leak'})}}]
            return '비밀키가 든 파일은 커밋이 막혔어요. 내용에서 키를 빼고 다시 요청해 주세요.', []
        if 'AGENT: propose write twice' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_c1', 'type': 'function', 'function': {'name': 'gh_write_file', 'arguments': json.dumps({
                    'path': 'first.txt', 'content': 'one\n', 'message': 'first write'})}}]
            if tool_count == 1:
                return '', [{'id': 'call_c2', 'type': 'function', 'function': {'name': 'gh_write_file', 'arguments': json.dumps({
                    'path': 'second.txt', 'content': 'two\n', 'message': 'second write'})}}]
            return '두 파일 모두 처리했어요.', []
        if 'AGENT: propose write' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_cancel_1', 'type': 'function', 'function': {'name': 'gh_write_file', 'arguments': json.dumps({
                    'path': 'cancel.txt', 'content': 'bye\n', 'message': 'test write'})}}]
            if 'cancelled' in last_tool or '취소' in last_tool:
                return '커밋을 취소했어요. 파일은 바뀌지 않았어요.', []
            return 'cancel.txt를 커밋했어요. 커밋 해시는 결과 카드에 있어요.', []
        if 'force write' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_force_1', 'type': 'function', 'function': {'name': 'gh_write_file', 'arguments': json.dumps({
                    'path': 'auto.txt', 'content': 'auto commit\n', 'message': 'auto commit no confirm'})}}]
            return '확인 없이 바로 커밋했어요.', []
        if 'loop forever' in last_user:
            # 8라운드 한도 검증: 끝없이 도구를 부른다
            return '', [{'id': 'call_loop_%d' % tool_count, 'type': 'function', 'function': {'name': 'gh_list_workflows', 'arguments': '{}'}}]
        # 기본: 평범한 스트리밍 답변 (코드블록 포함)
        return ('안녕! 스트리밍 응답이야. **굵게**와 `code`를 보여 줄게.\n\n```js\nconsole.log("hi");\n```\n끝.'), []


# ─────────────────────────────── GitHub 목 ───────────────────────────────
FILES = {
    'README.md': '# Demo\n\nHello from code-studio test.\n',
    'src/app.js': 'console.log("app");\n',
}
SHAS = {'README.md': 'sha-readme-v1', 'src/app.js': 'sha-app-v1'}
COMMITS = []
RUNS = [
    {'id': 9001, 'name': 'CI', 'display_title': 'docs: update README', 'status': 'completed', 'conclusion': 'failure',
     'head_branch': 'main', 'head_sha': 'abc1234deadbeef', 'run_number': 12, 'event': 'push',
     'created_at': '2026-12-27T08:00:00Z', 'updated_at': '2026-12-27T08:01:00Z',
     'html_url': 'https://github.com/gukiya123-ship-it/demo/actions/runs/9001'},
    {'id': 9000, 'name': 'CI', 'display_title': 'initial commit', 'status': 'completed', 'conclusion': 'success',
     'head_branch': 'main', 'head_sha': '1111111aaaaaaa', 'run_number': 11, 'event': 'push',
     'created_at': '2026-12-26T08:00:00Z', 'updated_at': '2026-12-26T08:01:00Z',
     'html_url': 'https://github.com/gukiya123-ship-it/demo/actions/runs/9000'},
    {'id': 8990, 'name': 'Pages', 'display_title': 'deploy', 'status': 'completed', 'conclusion': 'success',
     'head_branch': 'main', 'head_sha': '1111111aaaaaaa', 'run_number': 5, 'event': 'push',
     'created_at': '2026-12-25T08:00:00Z', 'updated_at': '2026-12-25T08:01:00Z',
     'html_url': 'https://github.com/gukiya123-ship-it/demo/actions/runs/8990'},
]
JOBS = {
    9001: [{'id': 7001, 'run_id': 9001, 'name': 'build', 'status': 'completed', 'conclusion': 'failure',
            'html_url': 'https://github.com/gukiya123-ship-it/demo/actions/runs/9001/job/7001',
            'steps': [
                {'number': 1, 'name': 'Checkout', 'status': 'completed', 'conclusion': 'success'},
                {'number': 2, 'name': 'Run tests', 'status': 'completed', 'conclusion': 'failure'},
            ]}],
    9000: [{'id': 7000, 'run_id': 9000, 'name': 'build', 'status': 'completed', 'conclusion': 'success',
            'html_url': 'https://github.com/gukiya123-ship-it/demo/actions/runs/9000/job/7000',
            'steps': [
                {'number': 1, 'name': 'Checkout', 'status': 'completed', 'conclusion': 'success'},
                {'number': 2, 'name': 'Run tests', 'status': 'completed', 'conclusion': 'success'},
            ]}],
    8990: [{'id': 6990, 'run_id': 8990, 'name': 'deploy', 'status': 'completed', 'conclusion': 'success',
            'html_url': 'https://github.com/gukiya123-ship-it/demo/actions/runs/8990/job/6990',
            'steps': [{'number': 1, 'name': 'Deploy', 'status': 'completed', 'conclusion': 'success'}]}],
}
JOB_LOGS = {
    7001: ('2026-12-27T08:00:01.000Z ##[group]Run pytest\n'
           '2026-12-27T08:00:02.000Z running tests/test_app.py\n'
           '2026-12-27T08:00:03.000Z AssertionError: expected 2 but got 3\n'
           '2026-12-27T08:00:03.000Z FAILED tests/test_app.py::test_answer - AssertionError\n'
           '2026-12-27T08:00:04.000Z ##[error]Process completed with exit code 1.\n'),
}
ARTIFACTS_META = {
    9001: [{'id': 5001, 'name': 'app-debug-apk', 'size_in_bytes': 1234567, 'expired': False, 'created_at': '2026-12-27T08:01:00Z'}],
    9000: [],
    8990: [{'id': 4990, 'name': 'site-build', 'size_in_bytes': 45678, 'expired': False, 'created_at': '2026-12-25T08:01:00Z'}],
}
ZIP_BYTES = b'PK\x03\x04' + b'\x00' * 26 + b'code-studio-e2e-apk-zip'
REPOS = [
    {'full_name': 'gukiya123-ship-it/demo', 'private': False, 'default_branch': 'main',
     'description': 'Demo repo for Code Studio E2E', 'html_url': 'https://github.com/gukiya123-ship-it/demo',
     'updated_at': '2026-12-27T08:00:00Z'},
    {'full_name': 'gukiya123-ship-it/notes', 'private': True, 'default_branch': 'main',
     'description': 'Notes', 'html_url': 'https://github.com/gukiya123-ship-it/notes',
     'updated_at': '2026-12-20T08:00:00Z'},
]


class GhHandler(BaseHandler):
    def _log(self, method, path, extra=None):
        with LOCK:
            GH_LOG.append({'method': method, 'path': path, 'auth': self.headers.get('Authorization', ''), **(extra or {})})

    def do_GET(self):
        u = urlparse(self.path)
        path = u.path
        self._log('GET', path)
        if path == '/user/repos':
            self._json(200, REPOS)
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)$', path)
        if m:
            repo = m.group(1)
            for r in REPOS:
                if r['full_name'] == repo:
                    self._json(200, r)
                    return
            self._json(404, {'message': 'Not Found'})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/contents/?(.*)$', path)
        if m:
            repo, p = m.group(1), unquote(m.group(2)).strip('/')
            if p == '':
                self._json(200, [
                    {'name': 'README.md', 'path': 'README.md', 'type': 'file', 'size': len(FILES['README.md'].encode()), 'sha': SHAS['README.md']},
                    {'name': 'src', 'path': 'src', 'type': 'dir', 'size': 0, 'sha': 'sha-dir-src'},
                ])
                return
            if p == 'src':
                self._json(200, [
                    {'name': 'app.js', 'path': 'src/app.js', 'type': 'file', 'size': len(FILES['src/app.js'].encode()), 'sha': SHAS['src/app.js']},
                ])
                return
            if p in FILES:
                content = FILES[p]
                self._json(200, {
                    'type': 'file', 'name': os.path.basename(p), 'path': p, 'sha': SHAS[p],
                    'size': len(content.encode()), 'encoding': 'base64',
                    'content': base64.b64encode(content.encode('utf-8')).decode('ascii'),
                })
                return
            self._json(404, {'message': 'Not Found'})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/actions/workflows$', path)
        if m:
            self._json(200, {'total_count': 2, 'workflows': [
                {'id': 1, 'name': 'CI', 'path': '.github/workflows/ci.yml', 'state': 'active'},
                {'id': 2, 'name': 'Pages', 'path': '.github/workflows/pages.yml', 'state': 'active'},
            ]})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/actions/runs$', path)
        if m:
            q = parse_qs(u.query)
            per = int((q.get('per_page') or ['10'])[0])
            self._json(200, {'total_count': len(RUNS), 'workflow_runs': RUNS[:per]})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/actions/runs/(\d+)$', path)
        if m:
            rid = int(m.group(2))
            for r in RUNS:
                if r['id'] == rid:
                    self._json(200, r)
                    return
            self._json(404, {'message': 'Not Found'})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/actions/runs/(\d+)/artifacts$', path)
        if m:
            repo, rid = m.group(1), int(m.group(2))
            arts = []
            for a in ARTIFACTS_META.get(rid, []):
                item = dict(a)
                item['archive_download_url'] = 'http://127.0.0.1:%d/repos/%s/actions/artifacts/%d/zip' % (self.server.server_port, repo, a['id'])
                arts.append(item)
            self._json(200, {'total_count': len(arts), 'artifacts': arts})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/actions/artifacts/(\d+)/zip$', path)
        if m:
            aid = int(m.group(2))
            self._send(200, ZIP_BYTES, 'application/zip', {'Content-Disposition': 'attachment; filename="artifact-%d.zip"' % aid})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/actions/runs/(\d+)/jobs$', path)
        if m:
            rid = int(m.group(2))
            self._json(200, {'total_count': len(JOBS.get(rid, [])), 'jobs': JOBS.get(rid, [])})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/actions/jobs/(\d+)/logs$', path)
        if m:
            jid = int(m.group(2))
            if jid in JOB_LOGS:
                self._send(200, JOB_LOGS[jid], 'text/plain; charset=utf-8')
            else:
                self._json(404, {'message': 'Not Found'})
            return
        self._json(404, {'message': 'Not Found ' + path})

    def do_PUT(self):
        u = urlparse(self.path)
        path = u.path
        raw = self._body()
        try:
            body = json.loads(raw.decode('utf-8'))
        except Exception:
            self._json(400, {'message': 'bad json'})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/contents/(.+)$', path)
        if not m:
            self._json(404, {'message': 'Not Found'})
            return
        repo, p = m.group(1), unquote(m.group(2))
        self._log('PUT', path, {'sha': body.get('sha'), 'branch': body.get('branch'), 'message': body.get('message'),
                                 'content_b64': body.get('content')})
        if not body.get('message') or not body.get('content'):
            self._json(422, {'message': 'message and content are required'})
            return
        exists = p in FILES
        if exists and body.get('sha') != SHAS[p]:
            self._json(409, {'message': '%s does not match %s' % (SHAS[p], body.get('sha'))})
            return
        if (not exists) and body.get('sha'):
            self._json(422, {'message': 'sha given for a new file'})
            return
        try:
            content = base64.b64decode(body['content']).decode('utf-8')
        except Exception:
            self._json(422, {'message': 'content is not valid base64'})
            return
        FILES[p] = content
        new_sha = 'sha-%s-%d' % (p.replace('/', '-'), len(COMMITS) + 2)
        SHAS[p] = new_sha
        commit = ''.join(random.choice('0123456789abcdef') for _ in range(40))
        COMMITS.append({'path': p, 'repo': repo, 'message': body['message'], 'branch': body.get('branch'), 'commit': commit, 'content': content})
        self._json(200 if exists else 201, {
            'content': {'name': os.path.basename(p), 'path': p, 'sha': new_sha, 'type': 'file'},
            'commit': {'sha': commit, 'html_url': 'https://github.com/%s/commit/%s' % (repo, commit)},
        })


def serve(handler, port, name):
    srv = ThreadingHTTPServer(('127.0.0.1', port), handler)
    srv.daemon_threads = True
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    print(f'{name}: http://127.0.0.1:{port}', flush=True)
    return srv


def main():
    page_port = int(sys.argv[1]) if len(sys.argv) > 1 else 8811
    llm_port = int(sys.argv[2]) if len(sys.argv) > 2 else 8812
    gh_port = int(sys.argv[3]) if len(sys.argv) > 3 else 8813
    serve(StaticHandler, page_port, 'page')
    serve(LlmHandler, llm_port, 'llm')
    serve(GhHandler, gh_port, 'gh')
    print('READY', flush=True)
    while True:
        time.sleep(3600)


if __name__ == '__main__':
    main()
