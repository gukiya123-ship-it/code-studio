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
MEDIA_LOG = []  # v1.2.0: Venice 이미지/영상 목 호출 기록
VIDEO_QUEUE = {}
RETRY_COUNTS = {}   # v1.3.2: 429/502/503 자동 재시도 시나리오용 요청 카운터
GH_RATE = {'limit': 5000, 'remaining': 4999}  # v1.3.2: GitHub x-ratelimit 목 헤더
VIDEO_BYTES = b'\x1aE\xdf\xa3\x9f\x42\x86\x81\x01' + b'\x00' * 64  # e2e가 실제 webm 바이트로 교체한다
VIDEO_RATES = {
    'longcat-distilled-text-to-video': 0.018, 'longcat-distilled-image-to-video': 0.018,
    'minimax-h3-max-turbo-text-to-video': 0.03, 'minimax-h3-max-turbo-image-to-video': 0.03,
    'longcat-text-to-video': 0.05, 'longcat-image-to-video': 0.05,
    'minimax-h3-max-text-to-video': 0.06, 'minimax-h3-max-image-to-video': 0.06,
    'grok-imagine-1-5-lite-text-to-video': 0.02, 'grok-imagine-1-5-lite-image-to-video': 0.04,
    'grok-imagine-1-5-text-to-video-private': 0.09, 'grok-imagine-1-5-image-to-video-private': 0.10,
    'ovi-image-to-video': 0.044, 'flux-3-max-text-to-video': 0.256, 'flux-3-max-image-to-video': 0.256,
}


def make_test_png(color=(200, 60, 60), size=(64, 64)):
    from PIL import Image as _Im
    import io as _io
    buf = _io.BytesIO()
    _Im.new('RGB', size, color).save(buf, format='PNG')
    return buf.getvalue()


def cors_headers(h):
    h.send_header('Access-Control-Allow-Origin', '*')
    h.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-GitHub-Api-Version, Accept')
    h.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    h.send_header('Access-Control-Max-Age', '600')
    h.send_header('Access-Control-Expose-Headers', 'x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset, Content-Disposition')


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
                self._json(200, {'llm': LLM_LOG, 'gh': GH_LOG, 'media': MEDIA_LOG})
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
                MEDIA_LOG.clear()
                VIDEO_QUEUE.clear()
                RETRY_COUNTS.clear()
            self._json(200, {'ok': True})
            return
        self._json(404, {'message': 'not found'})


# ─────────────────────────────── LLM 목 ───────────────────────────────
def sse_event(obj):
    return 'data: ' + json.dumps(obj, ensure_ascii=False) + '\n\n'


class LlmHandler(BaseHandler):
    def _handle_media(self, path):
        raw = self._body()
        sub = path[len('/venice-media'):]
        auth = self.headers.get('Authorization', '')
        try:
            body = json.loads(raw.decode('utf-8')) if raw else {}
        except Exception:
            self._json(400, {'error': 'bad json'})
            return
        entry = {'path': sub, 'auth': auth}
        if sub == '/image/generate':
            entry.update({k: body.get(k) for k in ('model', 'prompt', 'negative_prompt', 'width', 'height', 'aspect_ratio', 'resolution', 'safe_mode')})
            with LOCK:
                MEDIA_LOG.append(entry)
            if not auth.startswith('Bearer '):
                self._json(401, {'error': 'unauthorized'})
                return
            b64 = base64.b64encode(make_test_png((180, 40, 60))).decode('ascii')
            self._json(200, {'id': 'gen-mock-1', 'images': [b64, b64], 'timing': {'inferenceDuration': 900, 'inferencePreprocessingTime': 10, 'inferenceQueueTime': 5, 'total': 915}})
            return
        if sub == '/image/edit':
            img = str(body.get('image') or '')
            entry.update({'model': body.get('model'), 'prompt': body.get('prompt'), 'safe_mode': body.get('safe_mode'), 'aspect_ratio': body.get('aspect_ratio'), 'image_prefix': img[:30], 'image_len': len(img)})
            with LOCK:
                MEDIA_LOG.append(entry)
            if not auth.startswith('Bearer '):
                self._json(401, {'error': 'unauthorized'})
                return
            if not img.startswith('data:image/'):
                self._json(400, {'error': 'image required'})
                return
            self._send(200, make_test_png((40, 140, 200)), 'image/png')
            return
        if sub == '/video/quote':
            entry.update({k: body.get(k) for k in ('model', 'duration', 'resolution', 'aspect_ratio', 'audio')})
            with LOCK:
                MEDIA_LOG.append(entry)
            model = str(body.get('model') or '')
            res = str(body.get('resolution') or '').lower()
            dstr = str(body.get('duration') or '5s').rstrip('s')
            dur = int(dstr) if dstr.isdigit() else 5
            rate = VIDEO_RATES.get(model, 0.05)
            if model.startswith('minimax-h3-max'):
                rate *= {'480p': 1.0, '768p': 1.5, '1080p': 2.0}.get(res, 1.0)
            elif model.startswith('flux-3-max'):
                rate *= {'720p': 1.0, '1080p': 1.8}.get(res, 1.0)
            self._json(200, {'quote': round(rate * dur, 4)})
            return
        if sub == '/video/queue':
            entry.update({k: body.get(k) for k in ('model', 'prompt', 'duration', 'resolution', 'aspect_ratio', 'audio')})
            entry['has_image_url'] = str(body.get('image_url') or '').startswith('data:image/')
            with LOCK:
                MEDIA_LOG.append(entry)
            if not auth.startswith('Bearer '):
                self._json(401, {'error': 'unauthorized'})
                return
            with LOCK:
                VIDEO_QUEUE.clear()
                VIDEO_QUEUE.update({'polls': 0, 'model': body.get('model'), 'queue_id': 'q-mock-0001'})
            self._json(200, {'queue_id': 'q-mock-0001', 'model': body.get('model'), 'download_url': 'http://127.0.0.1:%d/venice-media/file/q-mock-0001.mp4' % self.server.server_port})
            return
        if sub == '/video/retrieve':
            entry.update({'queue_id': body.get('queue_id'), 'delete': body.get('delete_media_on_completion')})
            with LOCK:
                MEDIA_LOG.append(entry)
                VIDEO_QUEUE['polls'] = VIDEO_QUEUE.get('polls', 0) + 1
                polls = VIDEO_QUEUE['polls']
            if polls < 2:
                self._json(200, {'status': 'PROCESSING', 'average_execution_time': 6000, 'execution_duration': 2500})
            else:
                self._send(200, VIDEO_BYTES, 'video/webm')
            return
        self._json(404, {'error': 'unknown media path ' + sub})

    def do_POST(self):
        path = urlparse(self.path).path
        if path.startswith('/venice-media/'):
            self._handle_media(path)
            return
        if not path.endswith('/chat/completions'):
            self._json(404, {'error': {'message': 'unknown path ' + path}})
            return
        raw = self._body()
        try:
            req = json.loads(raw.decode('utf-8'))
        except Exception:
            self._json(400, {'error': {'message': 'bad json'}})
            return
        messages = req.get('messages') or []
        last_user = ''
        last_user_idx = -1
        last_user_images = 0
        last_image_prefix = ''
        for idx in range(len(messages) - 1, -1, -1):
            if messages[idx].get('role') == 'user':
                raw = messages[idx].get('content')
                if isinstance(raw, list):
                    texts = [p.get('text', '') for p in raw if isinstance(p, dict) and p.get('type') == 'text']
                    imgs = [p.get('image_url', {}).get('url', '') for p in raw if isinstance(p, dict) and p.get('type') == 'image_url']
                    last_user = ' '.join(texts)
                    last_user_images = len(imgs)
                    last_image_prefix = imgs[0][:32] if imgs else ''
                else:
                    last_user = raw or ''
                last_user_idx = idx
                break
        entry = {
                'path': path,
                'status': 200,
                'model': req.get('model'),
                'auth': self.headers.get('Authorization', ''),
                'stream': req.get('stream'),
                'tools': [t.get('function', {}).get('name') for t in (req.get('tools') or [])],
                'tool_choice': req.get('tool_choice'),
                'max_tokens': req.get('max_tokens'),
                'venice_parameters': req.get('venice_parameters'),
                'reasoning_effort': req.get('reasoning_effort'),
                'temperature': req.get('temperature'),
                # v1.3.4: 고급 샘플링 파라미터 (미전송이면 None)
                'top_p': req.get('top_p'),
                'frequency_penalty': req.get('frequency_penalty'),
                'presence_penalty': req.get('presence_penalty'),
                'seed': req.get('seed'),
                'stream_options': req.get('stream_options'),
                'has_reasoning_field': any(('reasoning_content' in m or 'reasoning' in m) for m in messages),
                'msg_keys': [sorted(m.keys()) for m in messages],
                'message_count': len(messages),
                'last_user_images': last_user_images,
                'last_image_prefix': last_image_prefix,
                'system': (messages[0].get('content', '') if messages and isinstance(messages[0].get('content'), str) else '')[:2000],
                'system_tail': (messages[0].get('content', '') if messages and isinstance(messages[0].get('content'), str) else '')[-500:],
                'messages': [{'role': m.get('role'), 'content': (m.get('content') or '')[:200] if isinstance(m.get('content'), str) else '',
                              'tool_calls': [c.get('function', {}).get('name') for c in (m.get('tool_calls') or [])]} for m in messages],
        }
        with LOCK:
            LLM_LOG.append(entry)
        # ── v1.3.2 목 전용 오류 시나리오 ──
        # 1) light는 실제 UnoRouter에서 400이 나는 값 — 앱이 절대 보내지 않아야 한다
        if req.get('reasoning_effort') == 'light':
            entry['status'] = 400
            self._json(400, {'error': {'message': 'invalid reasoning_effort: light'}})
            return
        # 2) stream_options 미지원 400 → 앱이 이 파라미터만 빼고 1회 폴백
        if 'AGENT: reject stream options' in last_user and req.get('stream_options') is not None:
            entry['status'] = 400
            self._json(400, {'error': {'message': 'Unrecognized request argument supplied: stream_options'}})
            return
        # 3) 429/502/503 자동 재시도 (1s → 2s × 2회)
        if 'AGENT: retry' in last_user:
            rkey = 'retry429' if 'AGENT: retry 429' in last_user else ('retryfail' if 'AGENT: retry fail' in last_user else 'retryabort')
            with LOCK:
                RETRY_COUNTS[rkey] = RETRY_COUNTS.get(rkey, 0) + 1
                rn = RETRY_COUNTS[rkey]
            if rkey == 'retry429':
                if rn == 1:
                    entry['status'] = 429
                    self._json(429, {'error': {'message': 'Rate limit exceeded. Try again shortly.'}})
                    return
                if rn == 2:
                    entry['status'] = 502
                    self._json(502, {'error': {'message': 'Bad gateway'}})
                    return
            else:
                entry['status'] = 503
                self._json(503, {'error': {'message': 'Service temporarily unavailable'}})
                return
        # 이번 사용자 턴에서 오간 도구 결과만 센다 (이전 턴의 tool 메시지는 제외)
        tool_msgs = [m for m in messages[last_user_idx + 1:] if m.get('role') == 'tool']
        tool_count = len(tool_msgs)
        last_tool = tool_msgs[-1].get('content', '') if tool_msgs else ''
        usage_chunk = {'choices': [], 'usage': {'prompt_tokens': 120, 'completion_tokens': 40, 'total_tokens': 160}}

        want_stream = bool(req.get('stream'))
        if not want_stream:
            # 비스트리밍(JSON) 경로도 지원
            text, calls = self._scenario(last_user, tool_count, last_tool, last_user_images)
            msg = {'role': 'assistant', 'content': text or ''}
            if calls:
                msg['tool_calls'] = calls
            self._json(200, {'id': 'mock', 'object': 'chat.completion', 'usage': {'prompt_tokens': 120, 'completion_tokens': 40, 'total_tokens': 160},
                             'choices': [{'index': 0, 'message': msg, 'finish_reason': 'tool_calls' if calls else 'stop'}]})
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
                w(sse_event(usage_chunk))
                w('data: [DONE]\n\n')
                self.wfile.write(b'0\r\n\r\n')
                self.wfile.flush()
                return

            text, calls = self._scenario(last_user, tool_count, last_tool, last_user_images)
            cut_length = ('AGENT: cut length' in last_user) and ('이전 응답이 중간에 잘렸어' not in last_user) and not calls
            think_now = ('AGENT: think' in last_user) and tool_count == 0
            slow_tool = ('AGENT: steer slow' in last_user) and tool_count == 0
            slow_final = ('AGENT: steer final' in last_user) and tool_count == 1
            if slow_tool and calls:
                time.sleep(1.2)  # e2e가 작업 중 추가 지시를 보낼 시간을 준다
            if think_now:
                # v1.3.2: 생각 과정(reasoning_content) 청크를 본문과 분리해 흘려보낸다
                for rc in ['질문을 ', '천천히 읽고 ', '핵심을 ', '정리해 볼게. ', '답은 42야.']:
                    w(sse_event({'choices': [{'index': 0, 'delta': {'reasoning_content': rc}}]}))
                    time.sleep(0.12)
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
                w(sse_event(usage_chunk))
                w('data: [DONE]\n\n')
            else:
                # 단어 단위로 조금씩
                parts = re.findall(r'\S+\s*', text) or [text]
                for p in parts:
                    w(sse_event({'choices': [{'index': 0, 'delta': {'content': p}}]}))
                    time.sleep(0.28 if slow_final else 0.015)
                w(sse_event({'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'length' if cut_length else 'stop'}]}))
                w(sse_event(usage_chunk))
                w('data: [DONE]\n\n')
            self.wfile.write(b'0\r\n\r\n')
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            # 클라이언트가 중단(중간 중단 버튼)한 경우
            return

    def _scenario(self, last_user, tool_count, last_tool, last_user_images=0):
        # ── v1.3.4 시나리오 ──
        if 'AGENT: run sandbox' in last_user:
            return ('HTML 미리보기 코드야.\n\n```html\n<!doctype html>\n<html><body style="margin:0;display:grid;place-items:center;height:100vh;background:#eef">\n  <h1 id="hi">Hello Sandbox</h1>\n  <script>document.getElementById("hi").textContent = "Hello Sandbox " + (6 * 7);</script>\n</body></html>\n```\n\n끝.'), []
        # ── v1.3.3 시나리오 ──
        if 'AGENT: bare url' in last_user:
            return ('자세한 변경 내용은 https://github.com/gukiya123-ship-it/code-studio/commit/425e277 에서 확인할 수 있어요.\n'
                    '인라인 코드 `https://code.example.com/in-code` 와\n\n'
                    '```\nhttps://code.example.com/in-block\n```\n\n'
                    '이미 링크된 [문서](https://example.com/ok) 는 그대로, https://example.com/path_(x) 처럼 괄호가 있으면 통째로, 끝 마침표 https://example.com/end. 는 링크 밖이에요.'), []
        if 'AGENT: run fail log' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_rfl_1', 'type': 'function', 'function': {'name': 'gh_get_run_logs', 'arguments': json.dumps({'run_id': 9001})}}]
            return '최근 실행 run #12가 실패했어요(AssertionError: expected 2 but got 3). 🔧 바로 고치기로 수정을 요청할 수 있어요.', []
        if '바로 고치기 요청' in last_user:
            return '🔧 실패 로그(AssertionError: expected 2 but got 3)를 확인했어요. src/app.js를 고쳐 커밋할 준비가 됐어요.', []
        if 'AGENT: multi commit' in last_user:
            files = [
                {'path': 'multi/a.txt', 'content': 'alpha\n'},
                {'path': 'src/multi.js', 'content': 'export const multi = 1;\n'},
            ]
            if tool_count == 0:
                return '', [{'id': 'call_mc_1', 'type': 'function', 'function': {'name': 'gh_commit_files', 'arguments': json.dumps({'message': 'feat: add multi files in one commit', 'files': files})}}]
            return '두 파일을 단일 커밋으로 올렸어요.', []
        if 'AGENT: multi update' in last_user:
            files = [
                {'path': 'multi/a.txt', 'content': 'alpha updated\nsecond line\n'},
                {'path': 'src/multi.js', 'delete': True},
            ]
            if tool_count == 0:
                return '', [{'id': 'call_mu_1', 'type': 'function', 'function': {'name': 'gh_commit_files', 'arguments': json.dumps({'message': 'feat: update and delete in one commit', 'files': files})}}]
            return 'multi/a.txt를 수정하고 src/multi.js를 삭제하는 커밋을 하나로 묶었어요.', []
        if 'AGENT: multi cancel' in last_user:
            files = [{'path': 'multi/cancel.txt', 'content': 'nope\n'}]
            if tool_count == 0:
                return '', [{'id': 'call_mcancel_1', 'type': 'function', 'function': {'name': 'gh_commit_files', 'arguments': json.dumps({'message': 'chore: cancel multi', 'files': files})}}]
            if 'cancelled' in last_tool or '취소' in last_tool:
                return '여러 파일 커밋을 취소했어요. 저장소는 그대로예요.', []
            return '커밋했어요.', []
        if 'AGENT: multi direct' in last_user:
            files = [{'path': 'multi/d1.txt', 'content': 'one\n'}, {'path': 'multi/d2.txt', 'content': 'two\n'}]
            if tool_count == 0:
                return '', [{'id': 'call_md_1', 'type': 'function', 'function': {'name': 'gh_commit_files', 'arguments': json.dumps({'message': 'docs: direct multi', 'files': files})}}]
            return '확인 없이 두 파일을 한 커밋으로 올렸어요.', []
        if 'AGENT: branch pr' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_bp_1', 'type': 'function', 'function': {'name': 'gh_create_branch', 'arguments': json.dumps({'branch': 'feature/v133', 'fromBranch': 'main'})}}]
            if tool_count == 1:
                return '', [{'id': 'call_bp_2', 'type': 'function', 'function': {'name': 'gh_create_pr', 'arguments': json.dumps({'title': 'v1.3.3 기능 PR', 'body': '브랜치 도구 테스트', 'head': 'feature/v133', 'base': 'main'})}}]
            if tool_count == 2:
                return '', [{'id': 'call_bp_3', 'type': 'function', 'function': {'name': 'gh_list_prs', 'arguments': json.dumps({'state': 'open'})}}]
            return '브랜치 feature/v133를 만들고 PR #101을 열었어요.', []
        if 'AGENT: checkpoint write' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_cp_1', 'type': 'function', 'function': {'name': 'gh_write_file', 'arguments': json.dumps({'path': 'checkpoint.txt', 'content': 'before restore\n', 'message': 'test: checkpoint write'})}}]
            return 'checkpoint.txt를 커밋했어요. 필요하면 작업 전으로 되돌릴 수 있어요.', []
        if 'AGENT: checkpoint pair' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_cpr_1', 'type': 'function', 'function': {'name': 'gh_commit_files', 'arguments': json.dumps({'message': 'chore: checkpoint restore pair', 'files': [{'path': 'cp1.txt', 'content': 'one\n'}, {'path': 'cp2.txt', 'content': 'two\n'}]})}}]
            return '두 파일을 하나의 커밋으로 올렸어요. 작업 전으로 되돌리기 버튼이 아래에 있어요.', []
        # ── v1.3.2 시나리오 ──
        if '이전 응답이 중간에 잘렸어' in last_user:
            return ' 이어서 마저 쓴 두 번째 문단이에요.', []
        if 'AGENT: retry 429' in last_user:
            return '재시도 끝에 성공했어요. 429 → 502 → 200 순서로 통과했어요.', []
        if 'AGENT: reject stream options' in last_user:
            return 'stream_options 없이도 스트리밍 성공했어요.', []
        if 'AGENT: think' in last_user:
            if tool_count == 0:
                return '생각 과정을 거쳐 고른 답은 42예요.', []
            return '두 번째 질문에도 답했어요.', []
        if 'AGENT: cut length' in last_user:
            if '이전 응답이 중간에 잘렸어' in last_user:
                return ' 이어서 마저 쓴 두 번째 문단이에요.', []
            return '첫 문단을 쓰다가 여기서 max_tokens 한도에 걸려 끊겼어요.', []
        if 'AGENT: delete file' in last_user:
            # 읽기 → 삭제(승인 대기) → 삭제 뒤 같은 파일 다시 읽기(캐시 초기화 확인) → 최종 답변
            if tool_count == 0:
                return '', [{'id': 'call_del_r1', 'type': 'function', 'function': {'name': 'gh_read_file', 'arguments': json.dumps({
                    'path': 'README.md'})}}]
            if tool_count == 1:
                return '', [{'id': 'call_del_1', 'type': 'function', 'function': {'name': 'gh_delete_file', 'arguments': json.dumps({
                    'path': 'src/app.js', 'message': 'chore: remove app.js'})}}]
            if tool_count == 2:
                return '', [{'id': 'call_del_r2', 'type': 'function', 'function': {'name': 'gh_read_file', 'arguments': json.dumps({
                    'path': 'README.md'})}}]
            return 'src/app.js를 삭제 커밋했어요.', []
        if 'AGENT: delete cancel' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_del_c1', 'type': 'function', 'function': {'name': 'gh_delete_file', 'arguments': json.dumps({
                    'path': 'README.md', 'message': 'chore: remove readme (cancel test)'})}}]
            if 'cancelled' in last_tool or '취소' in last_tool:
                return '삭제를 취소했어요. 파일은 그대로예요.', []
            return 'README.md를 삭제 커밋했어요.', []
        if 'AGENT: delete direct' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_del_2', 'type': 'function', 'function': {'name': 'gh_delete_file', 'arguments': json.dumps({
                    'path': 'README.md', 'message': 'chore: remove readme'})}}]
            return '확인 없이 README.md를 바로 삭제 커밋했어요.', []
        if 'AGENT: autofix' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_af_logs1', 'type': 'function', 'function': {'name': 'gh_get_run_logs', 'arguments': '{}'}}]
            if tool_count == 1:
                return '', [{'id': 'call_af_write', 'type': 'function', 'function': {'name': 'gh_write_file', 'arguments': json.dumps({
                    'path': 'src/app.js', 'content': 'console.log("fixed by autofix");\n', 'message': 'fix: autofix build failure'})}}]
            if tool_count == 2:
                return '', [{'id': 'call_af_logs2', 'type': 'function', 'function': {'name': 'gh_get_run_logs', 'arguments': '{}'}}]
            return '실패 로그(AssertionError: expected 2 but got 3)를 확인하고 src/app.js를 고쳐 커밋했어요. 새 빌드를 기다려 주세요.', []
        if last_user_images > 0 and tool_count == 0:
            return ('첨부한 이미지 %d장을 확인했어요. 화면에서 말씀하신 부분을 기준으로 고치는 방법을 안내할게요.' % last_user_images), []
        # ── v1.3.1: 작업 중 추가 지시(스티어링) ──
        if 'README.md를 읽어서 요약' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_steer_read_1', 'type': 'function', 'function': {'name': 'gh_read_file', 'arguments': json.dumps({'path': 'README.md'})}}]
            return '추가 지시 반영 완료: README.md를 읽고 요약했어요. Demo 저장소 안내 파일입니다.', []
        if 'src/app.js도 확인' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_steer_final_1', 'type': 'function', 'function': {'name': 'gh_read_file', 'arguments': json.dumps({'path': 'src/app.js'})}}]
            return '추가 지시까지 확인해서 마무리했어요: src/app.js는 console.log 한 줄이에요.', []
        if 'AGENT: steer slow' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_steer_slow_1', 'type': 'function', 'function': {'name': 'gh_list_workflows', 'arguments': '{}'}}]
            return '지시 없이 끝났어요.', []
        if 'AGENT: steer final' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_steer_fin_1', 'type': 'function', 'function': {'name': 'gh_list_workflows', 'arguments': '{}'}}]
            if tool_count == 1:
                return '지금 마무리하려던 최종 답변입니다. 추가 지시가 오면 이어서 처리할게요. 원래 하던 작업은 워크플로 목록 확인까지였어요.', []
            return '추가 지시가 없을 때의 기본 마무리예요.', []
        # ── v1.3.1: 라운드 한도(무제한 기본 · 유한 8) ──
        if 'AGENT: ten rounds' in last_user:
            if tool_count < 9:
                return '', [{'id': 'call_tr_%d' % tool_count, 'type': 'function', 'function': {'name': 'gh_list_workflows', 'arguments': '{}'}}]
            return '10라운드 연속 도구 호출을 끝까지 마쳤어요. 바꾼 파일은 없고 워크플로 목록만 확인했어요.', []
        # ── v1.3.1: 빈 최종 답변 → 자동 요약 요청 가드 ──
        if '한 작업과 결과' in last_user and '요약해 줘' in last_user:
            return '요약: 방금 워크플로 목록(CI·Pages)을 확인했어요. 바꾼 파일은 없어요. 다음: 원하는 수정을 말해 주세요.', []
        if 'AGENT: silent tools' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_silent_1', 'type': 'function', 'function': {'name': 'gh_list_workflows', 'arguments': '{}'}}]
            return '', []
        # ── v1.3.1: 안티 루프 ──
        if 'AGENT: dup read' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_dup_1', 'type': 'function', 'function': {'name': 'gh_read_file', 'arguments': json.dumps({'path': 'README.md'})}}]
            if tool_count == 1:
                return '', [{'id': 'call_dup_2', 'type': 'function', 'function': {'name': 'gh_read_file', 'arguments': json.dumps({'path': ' /README.md '})}}]
            return '이미 읽은 파일이라 GitHub에 다시 요청하지 않았어요.', []
        if 'AGENT: read streak' in last_user:
            reads = [
                ('gh_list_files', {'path': ''}),
                ('gh_read_file', {'path': 'README.md'}),
                ('gh_read_file', {'path': 'src/app.js'}),
                ('search_repo', {'query': 'console'}),
            ]
            if tool_count < 4:
                nm, ar = reads[tool_count]
                return '', [{'id': 'call_rs_%d' % tool_count, 'type': 'function', 'function': {'name': nm, 'arguments': json.dumps(ar)}}]
            return '충분히 읽은 뒤 답변했어요: README.md와 src/app.js를 확인했어요.', []
        if 'AGENT: write resets' in last_user:
            seq = [
                ('gh_list_files', {'path': ''}),
                ('gh_read_file', {'path': 'README.md'}),
                ('gh_read_file', {'path': 'src/app.js'}),
                ('search_repo', {'query': 'console'}),
                ('gh_write_file', {'path': 'streak.txt', 'content': 'written after reads\n', 'message': 'test: write resets read cache'}),
                ('gh_read_file', {'path': 'README.md'}),
                ('gh_read_file', {'path': 'src/app.js'}),
            ]
            if tool_count < len(seq):
                nm, ar = seq[tool_count]
                return '', [{'id': 'call_wr_%d' % tool_count, 'type': 'function', 'function': {'name': nm, 'arguments': json.dumps(ar)}}]
            return '읽기 4회 → 쓰기 → 다시 읽기까지 확인했어요.', []
        # ── v1.3.1: Auto 2라운드 승격 ──
        if 'AGENT: auto two rounds' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_at_1', 'type': 'function', 'function': {'name': 'gh_list_workflows', 'arguments': '{}'}}]
            return 'Auto 두 라운드 작업을 마쳤어요.', []
        # ── v1.3.1: patch_file 매칭 보강 ──
        if 'AGENT: patch loose' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_ploose_1', 'type': 'function', 'function': {'name': 'patch_file', 'arguments': json.dumps({
                    'path': 'README.md', 'old_text': '  # Demo  \n\n  Direct patched README  ', 'new_text': '# Demo\n\nLoosely patched README\n', 'message': 'docs: patch loose match'})}}]
            return '들여쓰기·줄 끝 공백을 무시하고 부분 수정했어요.', []
        if 'AGENT: patch hint' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_phint_1', 'type': 'function', 'function': {'name': 'patch_file', 'arguments': json.dumps({
                    'path': 'README.md', 'old_text': 'no such text anywhere in this file', 'new_text': 'x', 'message': 'docs: hint'})}}]
            return '찾지 못해서 read_file_range/write_file 힌트를 안내했어요.', []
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
        if 'AGENT: patch readme' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_pr_1', 'type': 'function', 'function': {'name': 'patch_file', 'arguments': json.dumps({
                    'path': 'README.md', 'old_text': 'Restored old README', 'new_text': 'Patched hello from code-studio!', 'message': 'docs: patch readme'})}}]
            return 'README.md를 부분 수정해서 커밋했어요.', []
        if 'AGENT: patch missing' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_pm_1', 'type': 'function', 'function': {'name': 'patch_file', 'arguments': json.dumps({
                    'path': 'README.md', 'old_text': 'THIS TEXT DOES NOT EXIST', 'new_text': 'x'})}}]
            return 'old_text를 찾지 못했다고 알려 줬어요.', []
        if 'AGENT: patch dup' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_pd_1', 'type': 'function', 'function': {'name': 'patch_file', 'arguments': json.dumps({
                    'path': 'README.md', 'old_text': '\n', 'new_text': '\n\n'})}}]
            return 'old_text가 여러 곳이라 막혔다고 알려 줬어요.', []
        if 'AGENT: patch secret' in last_user:
            if tool_count == 0:
                fake_sk2 = 'sk' + '-abcdefghijklmnopqrstuvwxyz' + '0987654321'
                return '', [{'id': 'call_ps_1', 'type': 'function', 'function': {'name': 'patch_file', 'arguments': json.dumps({
                    'path': 'README.md', 'old_text': 'Patched hello from code-studio!', 'new_text': 'token = "' + fake_sk2 + '"'})}}]
            return '비밀값이 바뀐 내용에 들어 있어 부분 수정 커밋을 막았어요.', []
        if 'AGENT: patch direct' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_pdr_1', 'type': 'function', 'function': {'name': 'patch_file', 'arguments': json.dumps({
                    'path': 'README.md', 'old_text': 'Patched hello from code-studio!', 'new_text': 'Direct patched README'})}}]
            return '확인 없이 바로 부분 수정 커밋했어요.', []
        if 'AGENT: search range' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_sr_1', 'type': 'function', 'function': {'name': 'search_repo', 'arguments': json.dumps({'query': 'console'})}}]
            if tool_count == 1:
                return '', [{'id': 'call_rr_1', 'type': 'function', 'function': {'name': 'read_file_range', 'arguments': json.dumps({'path': 'src/app.js', 'start_line': 1, 'end_line': 1})}}]
            return '검색과 줄 범위 읽기 완료', []
        if 'AGENT: range big' in last_user:
            if tool_count == 0:
                return '', [{'id': 'call_rb_1', 'type': 'function', 'function': {'name': 'read_file_range', 'arguments': json.dumps({'path': 'src/app.js', 'start_line': 1, 'end_line': 999})}}]
            return '줄 범위가 너무 커서 막혔다고 알려 줬어요.', []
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

# ── 커밋 기록 · 롤백(되돌리기) · 자동 오류 수정 재빌드 목 ──
HEAD_SHA = 'a' * 40
TARGET_SHA = '2' * 40
OLDER_SHA = '1' * 40
TREE_MAP = {HEAD_SHA: 'tree-head-0001', TARGET_SHA: 'tree-target-0002', OLDER_SHA: 'tree-initial-0003'}
COMMIT_LIST = [
    {'sha': HEAD_SHA, 'message': 'docs: update README', 'author': 'Daisy Bot', 'date': '2026-12-27T08:00:00Z'},
    {'sha': TARGET_SHA, 'message': 'feat: add src/app.js', 'author': 'Daisy Bot', 'date': '2026-12-26T08:00:00Z'},
    {'sha': OLDER_SHA, 'message': 'initial commit', 'author': 'Daisy Bot', 'date': '2026-12-25T08:00:00Z'},
]
RESTORE_SNAPSHOT = {'README.md': '# Demo\n\nRestored old README\n', 'src/app.js': 'console.log("old");\n'}
NEW_RUN = {}  # 자동 오류 수정 커밋(fix:/autofix 메시지) 뒤 생기는 새 Actions 실행
REPOS = [
    {'full_name': 'gukiya123-ship-it/demo', 'private': False, 'default_branch': 'main',
     'description': 'Demo repo for Code Studio E2E', 'html_url': 'https://github.com/gukiya123-ship-it/demo',
     'updated_at': '2026-12-27T08:00:00Z'},
    {'full_name': 'gukiya123-ship-it/notes', 'private': True, 'default_branch': 'main',
     'description': 'Notes', 'html_url': 'https://github.com/gukiya123-ship-it/notes',
     'updated_at': '2026-12-20T08:00:00Z'},
]


CREATED_REPOS = {}  # v1.3.0: POST /user/repos로 만든 저장소 -> {'files': {path: text}, 'shas': {path: sha}, 'private': bool}
PAGES = {}          # v1.3.0: GitHub Pages를 켠 저장소 -> {'url': ..., 'status': ...}
OWNER = 'gukiya123-ship-it'
# v1.3.3: Git Data API · 브랜치 · PR 목
BLOBS = {}          # POST /git/blobs -> sha: content
BRANCH_HEADS = {}   # 'repo::branch' -> head sha
TREES = {}          # POST /git/trees -> sha: entries
PULLS = []          # POST /pulls로 만든 PR 모록 (repo 포함)
PR_NEXT = [101]     # 다음 PR 번호
RERUN = {}          # v1.3.4: POST actions/runs/{id}/rerun → {'run_id': int, 'polls': int}


def _listing_for(files, shas, path):
    """파일 사전(files)에서 path 폴더의 목록을 만든다 (폴더 먼저 · 이름순). v1.3.3: 데모 저장소의 임의 하위 폴더에도 사용"""
    prefix = path + '/' if path else ''
    entries = []
    dirs = set()
    for fp in files:
        if not fp.startswith(prefix):
            continue
        rest = fp[len(prefix):]
        if '/' in rest:
            dirs.add(rest.split('/', 1)[0])
        else:
            content = files[fp]
            entries.append({'name': rest, 'path': fp, 'type': 'file', 'size': len(content.encode('utf-8')) if isinstance(content, str) else 0, 'sha': shas.get(fp, 'sha')})
    out = [{'name': d, 'path': (prefix + d), 'type': 'dir', 'size': 0, 'sha': 'sha-dir-' + d} for d in sorted(dirs)]
    out += sorted(entries, key=lambda e: e['name'])
    return out


def _created_listing(st, path):
    return _listing_for(st['files'], st['shas'], path)


def _tree_payload(repo):
    if repo == 'gukiya123-ship-it/demo':
        files = {p: len(c.encode('utf-8')) for p, c in FILES.items()}
        shas = SHAS
    else:
        st = CREATED_REPOS.get(repo)
        if st is None:
            return None
        files = {p: len(c.encode('utf-8')) for p, c in st['files'].items()}
        shas = st['shas']
    dirs = set()
    for p in files:
        parts = p.split('/')
        for i in range(1, len(parts)):
            dirs.add('/'.join(parts[:i]))
    tree = [{'path': d, 'mode': '040000', 'type': 'tree', 'sha': 'sha-dir-' + d.replace('/', '-')} for d in sorted(dirs)]
    tree += [{'path': p, 'mode': '100644', 'type': 'blob', 'size': files[p], 'sha': shas.get(p, 'sha-' + p)} for p in sorted(files)]
    return {'sha': 'tree-' + repo.split('/')[-1], 'tree': tree, 'truncated': False}


class GhHandler(BaseHandler):
    def _send(self, code, body=b'', ctype='application/json; charset=utf-8', extra=None):
        ex = dict(extra or {})
        low = 'lowrate' in getattr(self, 'path', '')
        if low:
            GH_RATE['low'] = True  # v1.3.3: lowrate 저장소를 한 번 보면 이 계정의 남은 한도가 낮은 상태로 유지된다
        ex.setdefault('x-ratelimit-limit', str(GH_RATE['limit']))
        ex.setdefault('x-ratelimit-remaining', '42' if (low or GH_RATE.get('low')) else str(GH_RATE['remaining']))
        ex.setdefault('x-ratelimit-reset', str(int(time.time()) + 600))
        super()._send(code, body, ctype, ex)

    def _log(self, method, path, extra=None):
        with LOCK:
            GH_LOG.append({'method': method, 'path': path, 'auth': self.headers.get('Authorization', ''), **(extra or {})})

    def _new_run_obj(self):
        polled = NEW_RUN.get('polls', 0) >= 2
        return {'id': 9002, 'name': 'CI', 'display_title': NEW_RUN.get('message', 'fix'),
                'status': 'completed' if polled else 'in_progress',
                'conclusion': 'success' if polled else None,
                'head_branch': 'main', 'head_sha': NEW_RUN.get('commit', '')[:7],
                'run_number': 13, 'event': 'push', 'created_at': NEW_RUN.get('created_at', '2026-12-27T08:05:00Z'),
                'updated_at': '2026-12-27T08:06:00Z', 'html_url': 'https://github.com/gukiya123-ship-it/demo/actions/runs/9002'}

    def do_GET(self):
        u = urlparse(self.path)
        path = u.path
        self._log('GET', path)
        # v1.3.2: 한도 초과(403) · 잔여 적음(42) 테스트용 목 저장소
        if path.startswith('/repos/gukiya123-ship-it/ratelimited'):
            self._send(403, json.dumps({'message': 'API rate limit exceeded for user ID 12345.'}),
                       'application/json; charset=utf-8',
                       {'x-ratelimit-remaining': '0', 'x-ratelimit-reset': str(int(time.time()) + 180)})
            return
        if path == '/repos/gukiya123-ship-it/lowrate':
            self._json(200, {'full_name': 'gukiya123-ship-it/lowrate', 'private': False, 'default_branch': 'main'})
            return
        if path.startswith('/pages/'):
            # Pages 라이브 URL 목 (앱의 URL 상태 체크용 · CORS 허용)
            self._send(200, '<!doctype html><html><body><h1>live</h1><p>' + path + '</p></body></html>', 'text/html; charset=utf-8')
            return
        if path == '/user/repos':
            self._json(200, REPOS)
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/pages$', path)
        if m:
            repo = m.group(1)
            if repo in PAGES:
                self._json(200, PAGES[repo])
            else:
                self._json(404, {'message': 'Not Found'})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/git/trees/(.+)$', path)
        if m:
            payload = _tree_payload(m.group(1))
            if payload is None:
                self._json(404, {'message': 'Not Found'})
            else:
                self._json(200, payload)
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
            st = CREATED_REPOS.get(repo)
            if st is not None:
                if p == '' or any(fp.startswith(p + '/') for fp in st['files']):
                    # 파일 경로가 폴더로도 쓰이지 않으면 그 파일을 돌려준다
                    if p in st['files'] and not any(fp.startswith(p + '/') for fp in st['files']):
                        content = st['files'][p]
                        self._json(200, {'type': 'file', 'name': os.path.basename(p), 'path': p, 'sha': st['shas'][p],
                                         'size': len(content.encode()), 'encoding': 'base64',
                                         'content': base64.b64encode(content.encode('utf-8')).decode('ascii')})
                        return
                    self._json(200, _created_listing(st, p))
                    return
                if p in st['files']:
                    content = st['files'][p]
                    self._json(200, {'type': 'file', 'name': os.path.basename(p), 'path': p, 'sha': st['shas'][p],
                                     'size': len(content.encode()), 'encoding': 'base64',
                                     'content': base64.b64encode(content.encode('utf-8')).decode('ascii')})
                    return
                self._json(404, {'message': 'Not Found'})
                return
            if p in FILES:
                content = FILES[p]
                self._json(200, {
                    'type': 'file', 'name': os.path.basename(p), 'path': p, 'sha': SHAS[p],
                    'size': len(content.encode()), 'encoding': 'base64',
                    'content': base64.b64encode(content.encode('utf-8')).decode('ascii'),
                })
                return
            if p == '' or any(fp.startswith(p + '/') for fp in FILES):
                # v1.3.3: 루트뿐 아니라 데모 저장소의 임의 하위 폴더(multi·pin 등)도 목록을 돌려준다
                self._json(200, _listing_for(FILES, SHAS, p))
                return
            self._json(404, {'message': 'Not Found'})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/commits$', path)
        if m:
            q = parse_qs(u.query)
            per = int((q.get('per_page') or ['15'])[0])
            data = [{'sha': c['sha'], 'commit': {'message': c['message'], 'author': {'name': c['author'], 'date': c['date']}},
                     'html_url': 'https://github.com/%s/commit/%s' % (m.group(1), c['sha'])} for c in COMMIT_LIST[:per]]
            self._json(200, data)
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/git/ref/heads/(.+)$', path)
        if m:
            br = unquote(m.group(2))
            sha = BRANCH_HEADS.get(m.group(1) + '::' + br, HEAD_SHA)
            self._json(200, {'ref': 'refs/heads/' + br, 'object': {'sha': sha, 'type': 'commit'}})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/git/commits/([0-9a-fA-F]+)$', path)
        if m:
            sha = m.group(2)
            self._json(200, {'sha': sha, 'tree': {'sha': TREE_MAP.get(sha, 'tree-' + sha[:8])}, 'message': 'mock commit'})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/pulls$', path)
        if m:
            repo = m.group(1)
            q = parse_qs(u.query)
            st = (q.get('state') or ['open'])[0]
            prs = [p for p in PULLS if p.get('repo') == repo and (st == 'all' or p.get('state') == st)]
            self._json(200, prs)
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
            runs = [dict(r) for r in RUNS]
            if RERUN.get('run_id'):
                # v1.3.4: 재실행된 실행의 상태 폴링 시나리오 (1회 queued → 2회 in_progress → 3회 완료 success)
                RERUN['polls'] = RERUN.get('polls', 0) + 1
                for rr in runs:
                    if rr['id'] == RERUN['run_id']:
                        if RERUN['polls'] <= 1:
                            rr['status'] = 'queued'; rr['conclusion'] = None
                        elif RERUN['polls'] == 2:
                            rr['status'] = 'in_progress'; rr['conclusion'] = None
                        else:
                            rr['status'] = 'completed'; rr['conclusion'] = 'success'
            if NEW_RUN:
                NEW_RUN['polls'] = NEW_RUN.get('polls', 0) + 1
                runs.insert(0, self._new_run_obj())
            self._json(200, {'total_count': len(runs), 'workflow_runs': runs[:per]})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/actions/runs/(\d+)$', path)
        if m:
            rid = int(m.group(2))
            if rid == 9002 and NEW_RUN:
                self._json(200, self._new_run_obj())
                return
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
            if rid == 9002 and NEW_RUN:
                jobs = [{'id': 7002, 'run_id': 9002, 'name': 'build', 'status': 'completed', 'conclusion': 'success',
                         'html_url': 'https://github.com/gukiya123-ship-it/demo/actions/runs/9002/job/7002',
                         'steps': [{'number': 1, 'name': 'Checkout', 'status': 'completed', 'conclusion': 'success'},
                                   {'number': 2, 'name': 'Run tests', 'status': 'completed', 'conclusion': 'success'}]}]
                self._json(200, {'total_count': 1, 'jobs': jobs})
                return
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
        st = CREATED_REPOS.get(repo)
        if st is not None:
            if not body.get('message') or not body.get('content'):
                self._json(422, {'message': 'message and content are required'})
                return
            exists = p in st['files']
            if exists and body.get('sha') != st['shas'][p]:
                self._json(409, {'message': '%s does not match %s' % (st['shas'][p], body.get('sha'))})
                return
            if (not exists) and body.get('sha'):
                self._json(422, {'message': 'sha given for a new file'})
                return
            try:
                content = base64.b64decode(body['content']).decode('utf-8')
            except Exception:
                self._json(422, {'message': 'content is not valid base64'})
                return
            st['files'][p] = content
            new_sha = 'sha-%s-%d' % (p.replace('/', '-'), len(COMMITS) + 2)
            st['shas'][p] = new_sha
            commit = ''.join(random.choice('0123456789abcdef') for _ in range(40))
            COMMITS.append({'path': p, 'repo': repo, 'message': body['message'], 'branch': body.get('branch'), 'commit': commit, 'content': content})
            for r in REPOS:
                if r['full_name'] == repo:
                    r['updated_at'] = '2026-12-27T10:00:00Z'
            self._json(200 if exists else 201, {
                'content': {'name': os.path.basename(p), 'path': p, 'sha': new_sha, 'type': 'file'},
                'commit': {'sha': commit, 'html_url': 'https://github.com/%s/commit/%s' % (repo, commit)},
            })
            return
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
        msg_l = str(body['message']).lower()
        if 'autofix' in msg_l or msg_l.startswith('fix:'):
            NEW_RUN.clear()
            NEW_RUN.update({'polls': 0, 'commit': commit, 'message': body['message'], 'created_at': '2026-12-27T08:05:00Z'})
        self._json(200 if exists else 201, {
            'content': {'name': os.path.basename(p), 'path': p, 'sha': new_sha, 'type': 'file'},
            'commit': {'sha': commit, 'html_url': 'https://github.com/%s/commit/%s' % (repo, commit)},
        })

    def do_DELETE(self):
        u = urlparse(self.path)
        path = u.path
        raw = self._body()
        try:
            body = json.loads(raw.decode('utf-8')) if raw else {}
        except Exception:
            self._json(400, {'message': 'bad json'})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/contents/(.+)$', path)
        if not m:
            self._json(404, {'message': 'Not Found'})
            return
        repo, p = m.group(1), unquote(m.group(2))
        self._log('DELETE', path, {'sha': body.get('sha'), 'branch': body.get('branch'), 'message': body.get('message')})
        st = CREATED_REPOS.get(repo)
        if st is not None:
            if p not in st['files']:
                self._json(404, {'message': 'Not Found'})
                return
            if body.get('sha') != st['shas'][p]:
                self._json(409, {'message': '%s does not match %s' % (st['shas'][p], body.get('sha'))})
                return
            del st['files'][p]
            del st['shas'][p]
        else:
            if p not in FILES:
                self._json(404, {'message': 'Not Found'})
                return
            if body.get('sha') != SHAS[p]:
                self._json(409, {'message': '%s does not match %s' % (SHAS[p], body.get('sha'))})
                return
            del FILES[p]
            del SHAS[p]
        commit = ''.join(random.choice('0123456789abcdef') for _ in range(40))
        self._json(200, {'content': None, 'commit': {'sha': commit, 'html_url': 'https://github.com/%s/commit/%s' % (repo, commit)}})

    def do_POST(self):
        global HEAD_SHA
        u = urlparse(self.path)
        path = u.path
        raw = self._body()
        try:
            body = json.loads(raw.decode('utf-8')) if raw else {}
        except Exception:
            self._json(400, {'message': 'bad json'})
            return
        if path == '/user/repos':
            name = str(body.get('name') or '').strip()
            self._log('POST', path, {'name': name, 'private': bool(body.get('private')), 'description': body.get('description')})
            if not re.match(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$', name):
                self._json(422, {'message': 'name is invalid'})
                return
            full = OWNER + '/' + name
            if any(r['full_name'] == full for r in REPOS):
                self._json(422, {'message': 'name already exists on this account'})
                return
            repo = {'full_name': full, 'private': bool(body.get('private')), 'default_branch': 'main',
                    'description': body.get('description') or '', 'html_url': 'https://github.com/' + full,
                    'updated_at': '2026-12-27T10:00:00Z'}
            REPOS.insert(0, repo)
            CREATED_REPOS[full] = {'files': {}, 'shas': {}, 'private': bool(body.get('private'))}
            self._json(201, repo)
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/pages$', path)
        if m:
            repo = m.group(1)
            src = body.get('source') if isinstance(body.get('source'), dict) else {}
            self._log('POST', path, {'branch': src.get('branch'), 'src_path': src.get('path')})
            if not any(r['full_name'] == repo for r in REPOS):
                self._json(404, {'message': 'Not Found'})
                return
            if 'nopages' in repo:
                self._json(422, {'message': 'GitHub Pages is not available for this repository'})
                return
            if repo in PAGES:
                self._json(409, {'message': 'GitHub Pages site already exists'})
                return
            url = 'http://127.0.0.1:%d/pages/%s/' % (self.server.server_port, repo)
            PAGES[repo] = {'url': url, 'status': 'built', 'html_url': url, 'source': {'branch': src.get('branch') or 'main', 'path': src.get('path') or '/'}}
            self._json(201, {'url': url, 'status': 'building', 'html_url': url, 'source': PAGES[repo]['source']})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/git/commits$', path)
        if m:
            self._log('POST', path, {'tree': body.get('tree'), 'parents': body.get('parents'), 'message': body.get('message')})
            if not body.get('tree') or not body.get('parents'):
                self._json(422, {'message': 'tree and parents are required'})
                return
            import hashlib
            new_sha = hashlib.md5((str(body.get('tree')) + str(body.get('parents')) + str(time.time())).encode()).hexdigest() + '00000000'
            TREE_MAP[new_sha] = body['tree']
            HEAD_SHA = new_sha
            if body['tree'] == TREE_MAP.get(TARGET_SHA):
                FILES.clear()
                FILES.update(RESTORE_SNAPSHOT)
                SHAS['README.md'] = 'sha-restored-readme'
                SHAS['src/app.js'] = 'sha-restored-app'
            self._json(201, {'sha': new_sha, 'tree': {'sha': body['tree']}, 'message': body.get('message', ''), 'parents': body.get('parents', [])})
            return
        # v1.3.3: Git Data API — blob · tree · refs · pulls
        m = re.match(r'^/repos/([^/]+/[^/]+)/git/blobs$', path)
        if m:
            repo = m.group(1)
            content = body.get('content')
            if not isinstance(content, str):
                self._json(422, {'message': 'content is required'})
                return
            import hashlib
            bsha = 'blob-' + hashlib.md5((repo + ':' + content).encode('utf-8')).hexdigest()[:16]
            BLOBS[bsha] = content
            self._log('POST', path, {'sha': bsha, 'size': len(content.encode('utf-8'))})
            self._json(201, {'sha': bsha, 'url': 'https://api.github.com/repos/%s/git/blobs/%s' % (repo, bsha)})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/git/trees$', path)
        if m:
            repo = m.group(1)
            entries = body.get('tree')
            if not isinstance(entries, list) or not entries:
                self._json(422, {'message': 'tree is required'})
                return
            st = CREATED_REPOS.get(repo)
            if st is not None:
                files, shas = st['files'], st['shas']
            else:
                files, shas = FILES, SHAS
            for e in entries:
                p = str(e.get('path') or '').lstrip('/')
                if not p:
                    continue
                esha = e.get('sha')
                if esha is None:
                    files.pop(p, None)
                    shas.pop(p, None)
                else:
                    files[p] = BLOBS.get(esha, '')
                    shas[p] = esha
            import hashlib
            tsha = 'tree-' + hashlib.md5((str(body.get('base_tree')) + json.dumps(entries, sort_keys=True)).encode()).hexdigest()[:16]
            TREES[tsha] = entries
            self._log('POST', path, {'base_tree': body.get('base_tree'), 'entries': [
                {'path': e.get('path'), 'sha': e.get('sha'), 'delete': e.get('sha') is None} for e in entries]})
            self._json(201, {'sha': tsha, 'tree': entries})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/git/refs$', path)
        if m:
            repo = m.group(1)
            ref = str(body.get('ref') or '')
            sha = body.get('sha')
            if not ref.startswith('refs/heads/') or not sha:
                self._json(422, {'message': 'ref (refs/heads/...) and sha are required'})
                return
            br = ref[len('refs/heads/'):]
            key = repo + '::' + br
            if key in BRANCH_HEADS:
                self._json(422, {'message': 'Reference already exists'})
                return
            BRANCH_HEADS[key] = sha
            self._log('POST', path, {'ref': ref, 'sha': sha})
            self._json(201, {'ref': ref, 'object': {'sha': sha, 'type': 'commit'}})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/pulls$', path)
        if m:
            repo = m.group(1)
            title = str(body.get('title') or '').strip()
            head = str(body.get('head') or '').strip()
            base = str(body.get('base') or 'main').strip()
            if not title or not head:
                self._json(422, {'message': 'title and head are required'})
                return
            num = PR_NEXT[0]
            PR_NEXT[0] += 1
            pr = {'number': num, 'title': title, 'body': body.get('body') or '', 'state': 'open', 'draft': False,
                  'user': {'login': OWNER},
                  'head': {'ref': head, 'sha': BRANCH_HEADS.get(repo + '::' + head, HEAD_SHA)},
                  'base': {'ref': base, 'sha': HEAD_SHA},
                  'html_url': 'https://github.com/%s/pull/%d' % (repo, num),
                  'created_at': '2026-12-27T10:30:00Z', 'updated_at': '2026-12-27T10:30:00Z'}
            PULLS.append(dict(pr, repo=repo))
            self._log('POST', path, {'title': title, 'head': head, 'base': base})
            self._json(201, pr)
            return
        # v1.3.4: Actions 실행 재실행
        m = re.match(r'^/repos/([^/]+/[^/]+)/actions/runs/(\d+)/rerun$', path)
        if m:
            repo, rid = m.group(1), int(m.group(2))
            self._log('POST', path, {'run_id': rid, 'repo': repo})
            RERUN['run_id'] = rid
            RERUN['polls'] = 0
            self._send(201, '', 'application/json; charset=utf-8')
            return
        self._json(404, {'message': 'Not Found'})

    def do_PATCH(self):
        global HEAD_SHA
        u = urlparse(self.path)
        path = u.path
        raw = self._body()
        try:
            body = json.loads(raw.decode('utf-8'))
        except Exception:
            self._json(400, {'message': 'bad json'})
            return
        m = re.match(r'^/repos/([^/]+/[^/]+)/git/refs/heads/(.+)$', path)
        if not m:
            self._json(404, {'message': 'Not Found'})
            return
        self._log('PATCH', path, {'sha': body.get('sha'), 'force': body.get('force')})
        br = unquote(m.group(2))
        repo = m.group(1)
        BRANCH_HEADS[repo + '::' + br] = body.get('sha')
        if br == 'main':
            HEAD_SHA = body.get('sha') or HEAD_SHA
        self._json(200, {'ref': 'refs/heads/' + br, 'object': {'sha': body.get('sha'), 'type': 'commit'}})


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
