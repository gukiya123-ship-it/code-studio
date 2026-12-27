/* Code Studio — GitHub REST API 클라이언트 (브라우저에서 바로 호출)
 * 토큰은 호출할 때 넘겨받는 값만 쓴다. 어디에도 저장·출력하지 않는다. */
(function (global) {
  'use strict';

  var DEFAULT_API = 'https://api.github.com';

  /* v1.3.2: GitHub API 호출 한도(x-ratelimit-*) 추적 · 403/429 한도 초과 한국어 안내 */
  var rateState = { limit: 0, remaining: 0, reset: 0, updatedAt: 0, exceeded: false };
  var rateListener = null;
  function setRateListener(fn) { rateListener = typeof fn === 'function' ? fn : null; }
  function getRate() { return { limit: rateState.limit, remaining: rateState.remaining, reset: rateState.reset, updatedAt: rateState.updatedAt, exceeded: rateState.exceeded }; }
  function readRateHeaders(headers) {
    var out = { limit: null, remaining: null, reset: null };
    if (!headers || !headers.get) return out;
    var l = headers.get('x-ratelimit-limit'); if (l != null && l !== '') out.limit = Number(l);
    var r = headers.get('x-ratelimit-remaining'); if (r != null && r !== '') out.remaining = Number(r);
    var s = headers.get('x-ratelimit-reset'); if (s != null && s !== '') out.reset = Number(s);
    return out;
  }
  function noteRate(res, exceeded) {
    var h = readRateHeaders(res && res.headers);
    if (h.remaining == null && h.limit == null && h.reset == null) return h;
    if (h.remaining != null && isFinite(h.remaining)) rateState.remaining = h.remaining;
    if (h.limit != null && isFinite(h.limit)) rateState.limit = h.limit;
    if (h.reset != null && isFinite(h.reset)) rateState.reset = h.reset;
    rateState.updatedAt = Date.now();
    rateState.exceeded = !!exceeded;
    if (rateListener) { try { rateListener(getRate()); } catch (e) {} }
    return h;
  }
  function fmtClock(resetSec) {
    try {
      var d = new Date(resetSec * 1000);
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    } catch (e) { return ''; }
  }
  /* 한도 초과(403/429) 안내 문구: 몇 분 뒤 · 리셋 시각을 한국어로 정확히 */
  function rateLimitKorean(resetSec, secondary) {
    var now = Date.now();
    var resetMs = (resetSec && isFinite(resetSec)) ? Number(resetSec) * 1000 : 0;
    if (!resetMs) {
      return 'GitHub API 보조 호출 한도에 걸렸어요. 보통 몇 분(최대 1시간) 뒤 풀려요. 잠시 후 다시 시도해 주세요.';
    }
    var mins = Math.max(0, Math.ceil((resetMs - now) / 60000));
    var clock = fmtClock(resetSec);
    if (mins <= 0) return 'GitHub API 호출 한도가 곧 리셋돼요 (리셋 시각 ' + clock + '). 그때 바로 다시 시도할 수 있어요.';
    if (mins < 1) return 'GitHub API 호출 한도 초과 — 1분 안에 풀려요 (리셋 시각 ' + clock + '). 잠시 후 다시 시도해 주세요.';
    return 'GitHub API 호출 한도 초과 — 약 ' + mins + '분 뒤 (리셋 시각 ' + clock + ')에 풀려요. 그때까지 기다렸다가 다시 시도해 주세요.';
  }
  function rateError(status, headers, data, text) {
    var h = readRateHeaders(headers);
    var msg = String((data && data.message) || text || '');
    var secondary = /secondary rate limit/i.test(msg);
    var limited = status === 429 || (status === 403 && (h.remaining === 0 || /rate limit|abuse/i.test(msg)));
    if (!limited) return null;
    var err = new Error(rateLimitKorean(h.reset, secondary));
    err.status = status;
    err.rateLimit = true;
    err.rateReset = h.reset || 0;
    err.rateRemaining = h.remaining;
    return err;
  }

  function cfgOf(cfg) {
    return {
      pat: (cfg && cfg.pat ? String(cfg.pat) : '').trim(),
      apiBase: ((cfg && cfg.apiBase ? String(cfg.apiBase) : DEFAULT_API).trim() || DEFAULT_API).replace(/\/+$/, '')
    };
  }

  function headersFor(cfg, extra) {
    var h = {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (cfg.pat) h['Authorization'] = 'Bearer ' + cfg.pat;
    if (extra) for (var k in extra) h[k] = extra[k];
    return h;
  }

  function errMessageOf(status, data, fallback) {
    if (data && typeof data === 'object' && data.message) return 'GitHub ' + status + ': ' + data.message;
    if (typeof data === 'string' && data.trim()) return 'GitHub ' + status + ': ' + data.trim().slice(0, 200);
    return 'GitHub ' + status + (fallback ? ': ' + fallback : '');
  }

  async function api(cfg, path, opts) {
    opts = opts || {};
    var c = cfgOf(cfg);
    var res;
    var extraHeaders = opts.headers;
    if (opts.body !== undefined) {
      extraHeaders = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    }
    try {
      res = await fetch(c.apiBase + path, {
        method: opts.method || 'GET',
        headers: headersFor(c, extraHeaders),
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: opts.signal
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new Error('GitHub에 연결하지 못했어요. 네트워크나 GitHub API 주소를 확인해 주세요.');
    }
    var text = await res.text();
    var data = null;
    if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
    if (!res.ok) {
      noteRate(res, res.status === 403 || res.status === 429);
      var rerr = rateError(res.status, res.headers, data, text);
      if (rerr) throw rerr;
      var err = new Error(errMessageOf(res.status, data, res.statusText));
      err.status = res.status;
      throw err;
    }
    noteRate(res, false);
    return data;
  }

  async function apiText(cfg, path) {
    var c = cfgOf(cfg);
    var res;
    try {
      res = await fetch(c.apiBase + path, {
        method: 'GET',
        headers: headersFor(c, { 'Accept': 'application/vnd.github+json' })
      });
    } catch (e) {
      throw new Error('GitHub 로그에 연결하지 못했어요.');
    }
    if (!res.ok) {
      var t = await res.text();
      var d = null; try { d = JSON.parse(t); } catch (e) {}
      noteRate(res, res.status === 403 || res.status === 429);
      var rerr2 = rateError(res.status, res.headers, d, t);
      if (rerr2) throw rerr2;
      throw new Error(errMessageOf(res.status, d || t, res.statusText));
    }
    noteRate(res, false);
    return await res.text();
  }

  function encPath(p) {
    return String(p || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
  }

  function b64ToUtf8(b64) {
    var clean = String(b64 || '').replace(/[\r\n\s]/g, '');
    var bin = atob(clean);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  function utf8ToB64(str) {
    var bytes = new TextEncoder().encode(String(str == null ? '' : str));
    var bin = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function repoArg(repo, fallback) {
    var r = String(repo || fallback || '').trim();
    if (!r) throw new Error('저장소(repo)가 지정되지 않았어요. owner/name 형식으로 알려 주세요.');
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r)) throw new Error('저장소 이름은 owner/name 형식이어야 해요: ' + r);
    return r;
  }

  function normRepo(r) {
    return {
      full_name: r.full_name,
      private: !!r.private,
      default_branch: r.default_branch || 'main',
      description: r.description || '',
      html_url: r.html_url || ('https://github.com/' + r.full_name),
      updated_at: r.updated_at || r.pushed_at || ''
    };
  }

  /* ── 도구 1: 저장소 목록 ─────────────────────────────── */
  async function listRepos(cfg, args) {
    args = args || {};
    var data = await api(cfg, '/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member');
    var list = Array.isArray(data) ? data.map(normRepo) : [];
    var q = String(args.query || '').trim().toLowerCase();
    if (q) list = list.filter(function (r) {
      return r.full_name.toLowerCase().indexOf(q) !== -1 || r.description.toLowerCase().indexOf(q) !== -1;
    });
    var total = list.length;
    list = list.slice(0, Math.max(1, Math.min(100, parseInt(args.per_page, 10) || 100)));
    return { ok: true, total: total, repos: list };
  }

  /* ── 도구 2: 폴더 목록 ──────────────────────────────── */
  async function listFiles(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var path = String(args.path || '').replace(/^\/+|\/+$/g, '');
    var q = '?ref=' + encodeURIComponent(args.ref || '');
    var url = '/repos/' + repo + '/contents' + (path ? '/' + encPath(path) : '') + (args.ref ? '?ref=' + encodeURIComponent(args.ref) : '');
    var data = await api(cfg, url);
    if (Array.isArray(data)) {
      var entries = data.map(function (e) {
        return { name: e.name, path: e.path, type: e.type === 'dir' ? 'dir' : 'file', size: e.size };
      }).sort(function (a, b) {
        if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      return { ok: true, repo: repo, path: path, type: 'dir', entries: entries };
    }
    // 파일 경로를 물었을 때
    return {
      ok: true, repo: repo, path: data.path || path, type: 'file',
      entries: [{ name: data.name, path: data.path, type: 'file', size: data.size, sha: data.sha }]
    };
  }

  /* ── 도구 3: 파일 읽기 ──────────────────────────────── */
  var MAX_READ = 120000;
  async function readFile(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var path = String(args.path || '').replace(/^\/+/, '').trim();
    if (!path) throw new Error('읽을 파일 경로(path)가 필요해요.');
    var url = '/repos/' + repo + '/contents/' + encPath(path) + (args.ref ? '?ref=' + encodeURIComponent(args.ref) : '');
    var data = await api(cfg, url);
    if (Array.isArray(data)) throw new Error(path + '은(는) 폴더예요. gh_list_files로 안을 확인해 주세요.');
    var content = '';
    var truncated = false;
    if (typeof data.content === 'string' && data.content.length) {
      content = data.encoding === 'base64' ? b64ToUtf8(data.content) : data.content;
    } else if (data.download_url) {
      try {
        var r = await fetch(data.download_url, { headers: cfgOf(cfg).pat ? { 'Authorization': 'Bearer ' + cfgOf(cfg).pat } : {} });
        if (r.ok) content = await r.text();
      } catch (e) {}
    }
    if (content.length > MAX_READ) { content = content.slice(0, MAX_READ); truncated = true; }
    return {
      ok: true, repo: repo, path: data.path || path, sha: data.sha, size: data.size,
      content: content, truncated: truncated
    };
  }

  /* ── 도구 4: 파일 쓰기(커밋) ─────────────────────────── */
  async function writeFile(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var path = String(args.path || '').replace(/^\/+/, '').trim();
    if (!path) throw new Error('커밋할 파일 경로(path)가 필요해요.');
    if (typeof args.content !== 'string') throw new Error('커밋할 파일 내용(content)이 필요해요.');
    var message = String(args.message || '').trim() || ('Update ' + path);
    var branch = String(args.branch || '').trim();
    if (!branch) {
      try {
        var repoInfo = await api(cfg, '/repos/' + repo);
        branch = repoInfo.default_branch || 'main';
      } catch (e) { branch = 'main'; }
    }
    var sha = args.sha ? String(args.sha) : '';
    var existed = false;
    if (!sha) {
      try {
        var cur = await api(cfg, '/repos/' + repo + '/contents/' + encPath(path) + '?ref=' + encodeURIComponent(branch));
        if (cur && !Array.isArray(cur) && cur.sha) { sha = cur.sha; existed = true; }
      } catch (e) {
        if (e.status !== 404) throw e;
      }
    } else {
      existed = true;
    }
    var body = { message: message, content: utf8ToB64(args.content), branch: branch };
    if (sha) body.sha = sha;
    var res = await api(cfg, '/repos/' + repo + '/contents/' + encPath(path), { method: 'PUT', body: body });
    return {
      ok: true, repo: repo, path: path, branch: branch, created: !existed,
      commit: (res && res.commit && res.commit.sha) || '',
      html_url: (res && res.commit && res.commit.html_url) || '',
      bytes: new TextEncoder().encode(args.content).length
    };
  }

  /* ── v1.3.2 도구: 파일 삭제(커밋) ────────────────────── */
  async function deleteFile(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var path = String(args.path || '').replace(/^\/+/, '').trim();
    if (!path) throw new Error('삭제할 파일 경로(path)가 필요해요.');
    var message = String(args.message || '').trim() || ('Delete ' + path);
    var branch = String(args.branch || '').trim();
    if (!branch) {
      try {
        var repoInfo = await api(cfg, '/repos/' + repo);
        branch = repoInfo.default_branch || 'main';
      } catch (e) { branch = 'main'; }
    }
    var sha = args.sha ? String(args.sha) : '';
    if (!sha) {
      var cur = await api(cfg, '/repos/' + repo + '/contents/' + encPath(path) + '?ref=' + encodeURIComponent(branch));
      if (!cur || Array.isArray(cur) || !cur.sha) throw new Error('삭제할 파일을 찾지 못했어요: ' + path);
      sha = cur.sha;
    }
    var res = await api(cfg, '/repos/' + repo + '/contents/' + encPath(path), {
      method: 'DELETE', body: { message: message, sha: sha, branch: branch }
    });
    return {
      ok: true, repo: repo, path: path, branch: branch, deleted: true,
      commit: (res && res.commit && res.commit.sha) || '',
      html_url: (res && res.commit && res.commit.html_url) || ''
    };
  }

  /* ── v1.3.3: Git Data API — 여러 파일을 단일 커밋으로 · 브랜치 · PR ───────── */
  async function resolveBranch(cfg, repo, branch) {
    var b = String(branch || '').trim();
    if (b) return b;
    try { b = (await api(cfg, '/repos/' + repo)).default_branch || 'main'; } catch (e) { b = 'main'; }
    return b;
  }
  async function getHeadSha(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var branch = await resolveBranch(cfg, repo, args.branch);
    var ref = await api(cfg, '/repos/' + repo + '/git/ref/heads/' + encPath(branch));
    var sha = ref && ref.object && ref.object.sha;
    if (!sha) throw new Error('브랜치 ' + branch + '의 최신 커밋을 확인하지 못했어요.');
    return { ok: true, repo: repo, branch: branch, sha: sha };
  }
  /* 여러 파일(생성·수정·삭제)을 GitHub Git Data API로 단일 커밋에 묶어 푸시한다.
     GET ref → GET commit → (POST blobs) → POST tree → POST commit → PATCH ref */
  async function commitFiles(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var message = String(args.message || '').trim();
    if (!message) throw new Error('커밋 메시지(message)가 필요해요.');
    var filesIn = args.files;
    if (!Array.isArray(filesIn) || !filesIn.length) throw new Error('커밋할 파일 목록(files)이 필요해요. 예: [{ path, content }], 삭제는 { path, delete: true }.');
    if (filesIn.length > 50) throw new Error('한 커밋에 최대 50개 파일까지 올릴 수 있어요.');
    var cleaned = [];
    var seen = {};
    for (var i = 0; i < filesIn.length; i++) {
      var f = filesIn[i] || {};
      var p = String(f.path || '').replace(/^\/+/, '').trim();
      if (!p) throw new Error((i + 1) + '번째 파일의 path가 비어 있어요.');
      if (seen[p]) throw new Error('같은 path가 두 번 들어 있어요: ' + p);
      seen[p] = true;
      var isDelete = (f.delete === true || f.delete === 'true');
      if (isDelete) { cleaned.push({ path: p, delete: true }); continue; }
      if (typeof f.content !== 'string') throw new Error(p + ' 파일에는 content(문자열)가 필요해요. 삭제는 delete: true.');
      cleaned.push({ path: p, delete: false, content: f.content });
    }
    var branch = await resolveBranch(cfg, repo, args.branch);
    var ref = await api(cfg, '/repos/' + repo + '/git/ref/heads/' + encPath(branch));
    var headSha = ref && ref.object && ref.object.sha;
    if (!headSha) throw new Error('브랜치 ' + branch + '의 최신 커밋을 확인하지 못했어요.');
    var baseCommit = await api(cfg, '/repos/' + repo + '/git/commits/' + encodeURIComponent(headSha));
    var baseTree = baseCommit && baseCommit.tree && baseCommit.tree.sha;
    if (!baseTree) throw new Error('기준 트리(base tree)를 확인하지 못했어요.');
    var treeEntries = [];
    var outFiles = [];
    for (var j = 0; j < cleaned.length; j++) {
      var c = cleaned[j];
      if (c.delete) {
        treeEntries.push({ path: c.path, mode: '100644', type: 'blob', sha: null });
        outFiles.push({ path: c.path, action: 'delete' });
      } else {
        var blob = await api(cfg, '/repos/' + repo + '/git/blobs', { method: 'POST', body: { content: c.content, encoding: 'utf-8' } });
        var bsha = blob && blob.sha;
        if (!bsha) throw new Error(c.path + ' blob을 만들지 못했어요.');
        treeEntries.push({ path: c.path, mode: '100644', type: 'blob', sha: bsha });
        outFiles.push({ path: c.path, action: 'write', sha: bsha, bytes: new TextEncoder().encode(c.content).length });
      }
    }
    var newTree = await api(cfg, '/repos/' + repo + '/git/trees', { method: 'POST', body: { base_tree: baseTree, tree: treeEntries } });
    var treeSha = newTree && newTree.sha;
    if (!treeSha) throw new Error('새 트리를 만들지 못했어요.');
    var newCommit = await api(cfg, '/repos/' + repo + '/git/commits', { method: 'POST', body: { message: message, tree: treeSha, parents: [headSha] } });
    var commitSha = newCommit && newCommit.sha;
    if (!commitSha) throw new Error('새 커밋을 만들지 못했어요.');
    await api(cfg, '/repos/' + repo + '/git/refs/heads/' + encPath(branch), { method: 'PATCH', body: { sha: commitSha, force: false } });
    return {
      ok: true, repo: repo, branch: branch, commit: commitSha, tree: treeSha, base_commit: headSha,
      html_url: 'https://github.com/' + repo + '/commit/' + commitSha,
      files: outFiles, count: outFiles.length, message: message
    };
  }
  /* 브랜치 생성: 기준 브랜치 HEAD SHA에서 POST /git/refs */
  async function createBranch(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var branch = String(args.branch || '').trim();
    if (!branch) throw new Error('새 브랜치 이름(branch)이 필요해요.');
    if (!/^[A-Za-z0-9._\/-]+$/.test(branch) || /^\/|\/$|\/\/|\.\./.test(branch)) throw new Error('브랜치 이름이 올바르지 않아요: ' + branch);
    var from = await resolveBranch(cfg, repo, args.fromBranch);
    if (from === branch) throw new Error('새 브랜치 이름이 기준 브랜치(' + from + ')와 같아요.');
    var ref = await api(cfg, '/repos/' + repo + '/git/ref/heads/' + encPath(from));
    var sha = ref && ref.object && ref.object.sha;
    if (!sha) throw new Error('기준 브랜치 ' + from + '의 커밋을 확인하지 못했어요.');
    await api(cfg, '/repos/' + repo + '/git/refs', { method: 'POST', body: { ref: 'refs/heads/' + branch, sha: sha } });
    return { ok: true, repo: repo, branch: branch, from: from, sha: sha, ref: 'refs/heads/' + branch };
  }
  /* PR 생성: POST /pulls */
  async function createPr(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var title = String(args.title || '').trim();
    if (!title) throw new Error('PR 제목(title)이 필요해요.');
    var head = String(args.head || '').trim();
    if (!head) throw new Error('비교할 브랜치(head)가 필요해요.');
    var base = await resolveBranch(cfg, repo, args.base);
    var d = await api(cfg, '/repos/' + repo + '/pulls', { method: 'POST', body: { title: title, body: String(args.body || ''), head: head, base: base } });
    return {
      ok: true, repo: repo, number: d && d.number, html_url: (d && d.html_url) || ('https://github.com/' + repo + '/pull/' + (d && d.number)),
      title: (d && d.title) || title, state: (d && d.state) || 'open',
      head: (d && d.head && d.head.ref) || head, base: (d && d.base && d.base.ref) || base, draft: !!(d && d.draft)
    };
  }
  /* PR 목록: GET /pulls?state=open|closed|all */
  async function listPrs(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var st = String(args.state || 'open').toLowerCase();
    if (['open', 'closed', 'all'].indexOf(st) === -1) st = 'open';
    var data = await api(cfg, '/repos/' + repo + '/pulls?state=' + st + '&per_page=30');
    var prs = (Array.isArray(data) ? data : []).map(function (p) {
      return {
        number: p.number, title: p.title || '', state: p.state || '', draft: !!p.draft,
        user: (p.user && p.user.login) || '', head: (p.head && p.head.ref) || '', base: (p.base && p.base.ref) || '',
        html_url: p.html_url || '', created_at: p.created_at || '', updated_at: p.updated_at || ''
      };
    });
    return { ok: true, repo: repo, state: st, total: prs.length, prs: prs };
  }

  /* ── 커밋 기록 · 이전 시점으로 되돌리기 ───────────────── */
  async function listCommits(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var per = Math.max(1, Math.min(30, parseInt(args.per_page, 10) || 15));
    var ref = args.branch || args.ref || '';
    var data = await api(cfg, '/repos/' + repo + '/commits?per_page=' + per + (ref ? '&sha=' + encodeURIComponent(ref) : ''));
    var commits = (Array.isArray(data) ? data : []).map(function (c) {
      var cm = c.commit || {};
      return {
        sha: c.sha, message: cm.message || '',
        author: (cm.author && cm.author.name) || '', date: (cm.author && cm.author.date) || '',
        html_url: c.html_url || ''
      };
    });
    return { ok: true, repo: repo, commits: commits };
  }

  /*
   * 예전 커밋과 같은 tree 로 새 커밋을 만든 뒤 브랜치 ref 를 그 새 커밋으로 옭긴다 (록백, 기록은 보존).
   * 1) GET git/ref/heads/{branch} → 현재 head sha  2) GET git/commits/{target} → 옛 tree sha
   * 3) POST git/commits {tree, parents:[head]}  4) PATCH git/refs/heads/{branch} {sha}
   */
  async function restoreCommit(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var target = String(args.sha || '').trim();
    if (!/^[0-9a-f]{7,40}$/i.test(target)) throw new Error('복원할 커밋 SHA가 올바르지 않아요.');
    var branch = String(args.branch || '').trim();
    if (!branch) {
      try { branch = (await api(cfg, '/repos/' + repo)).default_branch || 'main'; } catch (e) { branch = 'main'; }
    }
    var ref = await api(cfg, '/repos/' + repo + '/git/ref/heads/' + encodeURIComponent(branch));
    var headSha = ref && ref.object && ref.object.sha;
    if (!headSha) throw new Error('브랜치의 최신 커밋을 확인하지 못했어요.');
    var targetCommit = await api(cfg, '/repos/' + repo + '/git/commits/' + encodeURIComponent(target));
    var treeSha = targetCommit && targetCommit.tree && targetCommit.tree.sha;
    if (!treeSha) throw new Error('되돌릴 커밋의 트리를 확인하지 못했어요.');
    var firstLine = String(args.message || '').split('\n')[0].slice(0, 60);
    var msg = 'revert: restore to ' + target.slice(0, 7) + (firstLine ? ' — ' + firstLine : '');
    var created = await api(cfg, '/repos/' + repo + '/git/commits', {
      method: 'POST', body: { message: msg, tree: treeSha, parents: [headSha] }
    });
    var newSha = created && created.sha;
    if (!newSha) throw new Error('복원 커밋을 만들지 못했어요.');
    await api(cfg, '/repos/' + repo + '/git/refs/heads/' + encodeURIComponent(branch), {
      method: 'PATCH', body: { sha: newSha, force: false }
    });
    return {
      ok: true, repo: repo, branch: branch, restoredTo: target, previousHead: headSha,
      tree: treeSha, commit: newSha, message: msg
    };
  }

  /* ── 도구 5: 워크플로 목록 ──────────────────────────── */
  async function listWorkflows(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var data = await api(cfg, '/repos/' + repo + '/actions/workflows?per_page=50');
    var flows = (data && data.workflows ? data.workflows : []).map(function (w) {
      return { id: w.id, name: w.name, path: w.path, state: w.state };
    });
    return { ok: true, repo: repo, total: flows.length, workflows: flows };
  }

  async function listRuns(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var per = Math.max(1, Math.min(30, parseInt(args.per_page, 10) || 10));
    var data = await api(cfg, '/repos/' + repo + '/actions/runs?per_page=' + per);
    var runs = (data && data.workflow_runs ? data.workflow_runs : []).map(function (r) {
      return {
        id: r.id, name: r.name || r.display_title || ('run ' + r.id), display_title: r.display_title || '',
        status: r.status, conclusion: r.conclusion, head_branch: r.head_branch, head_sha: (r.head_sha || '').slice(0, 7),
        run_number: r.run_number, event: r.event, created_at: r.created_at, updated_at: r.updated_at, html_url: r.html_url
      };
    });
    return { ok: true, repo: repo, total: data ? data.total_count : runs.length, runs: runs };
  }

  /* v1.3.4: Actions 실행 재실행 — POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun (201 Created · 빈 본문 가능) */
  async function rerunRun(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var runId = args.run_id;
    if (runId == null || String(runId).trim() === '') throw new Error('재실행할 실행 ID(run_id)가 없어요.');
    await api(cfg, '/repos/' + repo + '/actions/runs/' + encodeURIComponent(String(runId).trim()) + '/rerun', { method: 'POST', body: {} });
    return { ok: true, repo: repo, run_id: runId };
  }

  function cleanLogLines(text) { 
    return String(text || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
      .replace(/\r/g, '').split('\n')
      .map(function (l) { return l.replace(/^\d{4}-\d\d-\d\dT[0-9:.]+Z\s*/, '').trimEnd(); });
  }

  var ERROR_RE = /##\[error\]|(^|[\s:])(error|exception|assertionerror|failed|failure|fatal):|AssertionError|Traceback|FAILED\b|FATAL\b|exit code [1-9]|timed out|cannot find|not found|E: |error TS\d+|SyntaxError|TypeError|ReferenceError|ModuleNotFoundError|ImportError/i;

  function summarizeLog(text) {
    var lines = cleanLogLines(text);
    var errors = [];
    var seen = {};
    for (var i = 0; i < lines.length && errors.length < 30; i++) {
      var l = lines[i].trim();
      if (!l || l.length > 400) continue;
      if (!ERROR_RE.test(l)) continue;
      if (/^Post job cleanup|^Cleaning up orphan processes/.test(l)) continue;
      var key = l.slice(0, 200);
      if (seen[key]) continue;
      seen[key] = 1;
      errors.push(l);
    }
    var tail = lines.map(function (l) { return l.trim(); }).filter(Boolean).slice(-12);
    return { errors: errors, tail: tail };
  }

  /* ── 아티팩트 (빌드된 APK 등) ───────────────────────── */
  function normArtifact(a) {
    return {
      id: a.id, name: a.name || ('artifact-' + a.id), size_in_bytes: a.size_in_bytes || 0,
      expired: !!a.expired, created_at: a.created_at || '', archive_download_url: a.archive_download_url || ''
    };
  }

  async function listArtifacts(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var runId = parseInt(args.run_id, 10);
    if (!runId) throw new Error('실행 ID(run_id)가 필요해요.');
    var data = await api(cfg, '/repos/' + repo + '/actions/runs/' + runId + '/artifacts?per_page=100');
    var arts = (data && data.artifacts ? data.artifacts : []).map(normArtifact);
    return { ok: true, repo: repo, run_id: runId, artifacts: arts };
  }

  /* 아티팩트 zip은 Authorization 헤더가 필요해서 fetch로 받아 blob으로 내려준다 (토큰은 URL·DOM에 안 남음) */
  async function downloadArtifact(cfg, art) {
    var c = cfgOf(cfg);
    var url = art.archive_download_url;
    if (!url) {
      var repo = repoArg(art.repo, cfg && cfg.repo);
      url = c.apiBase + '/repos/' + repo + '/actions/artifacts/' + art.id + '/zip';
    }
    var res;
    try {
      res = await fetch(url, { headers: headersFor(c, { 'Accept': 'application/vnd.github+json' }) });
    } catch (e) {
      throw new Error('아티팩트에 연결하지 못했어요. 네트워크를 확인해 주세요.');
    }
    if (!res.ok) {
      var t = '';
      try { t = await res.text(); } catch (e) {}
      var d = null; try { d = JSON.parse(t); } catch (e) {}
      throw new Error(errMessageOf(res.status, d || t, '아티팩트를 내려받지 못했어요'));
    }
    var blob = await res.blob();
    var filename = (art.name || ('artifact-' + art.id)) + '.zip';
    var link = document.createElement('a');
    var purl = URL.createObjectURL(blob);
    link.href = purl;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(function () { try { URL.revokeObjectURL(purl); } catch (e) {} if (link.parentNode) link.parentNode.removeChild(link); }, 1500);
    return { ok: true, filename: filename, size: blob.size };
  }

  /* ── 도구 6: Actions 실행 로그 요약 ─────────────────── */
  async function getRunLogs(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var runId = args.run_id ? parseInt(args.run_id, 10) : 0;
    var run;
    if (!runId) {
      var latest = await listRuns(cfg, { repo: repo, per_page: 1 });
      if (!latest.runs.length) return { ok: true, repo: repo, found: false, message: '워크플로 실행 기록이 아직 없어요.' };
      run = latest.runs[0];
      runId = run.id;
    }
    if (!run) {
      var r = await api(cfg, '/repos/' + repo + '/actions/runs/' + runId);
      run = {
        id: r.id, name: r.name || r.display_title || ('run ' + r.id), display_title: r.display_title || '',
        status: r.status, conclusion: r.conclusion, head_branch: r.head_branch, head_sha: (r.head_sha || '').slice(0, 7),
        run_number: r.run_number, event: r.event, created_at: r.created_at, updated_at: r.updated_at, html_url: r.html_url
      };
    }
    var jobsData = await api(cfg, '/repos/' + repo + '/actions/runs/' + runId + '/jobs?per_page=100');
    var rawJobs = (jobsData && jobsData.jobs ? jobsData.jobs : []);
    var jobs = [];
    for (var i = 0; i < rawJobs.length; i++) {
      var j = rawJobs[i];
      var failed = j.conclusion && j.conclusion !== 'success' && j.conclusion !== 'skipped' && j.conclusion !== 'neutral';
      var job = {
        id: j.id, name: j.name || ('job ' + j.id), status: j.status, conclusion: j.conclusion,
        html_url: j.html_url,
        steps: (j.steps || []).map(function (s) { return { number: s.number, name: s.name, status: s.status, conclusion: s.conclusion }; }),
        logFetched: false, errors: [], tail: []
      };
      if (failed) {
        try {
          var logText = await apiText(cfg, '/repos/' + repo + '/actions/jobs/' + j.id + '/logs');
          var sum = summarizeLog(logText);
          job.errors = sum.errors;
          job.tail = sum.tail;
          job.logFetched = true;
        } catch (e) {
          job.logNote = '로그 본문을 가져오지 못했어요: ' + (e.message || e);
        }
      }
      jobs.push(job);
    }
    var failedJobs = jobs.filter(function (x) { return x.conclusion && x.conclusion !== 'success' && x.conclusion !== 'skipped' && x.conclusion !== 'neutral'; });
    var conclusion = run.conclusion || run.status || 'unknown';
    var ok = conclusion === 'success';
    var artifacts = [];
    try {
      var artsData = await api(cfg, '/repos/' + repo + '/actions/runs/' + runId + '/artifacts?per_page=100');
      artifacts = (artsData && artsData.artifacts ? artsData.artifacts : []).map(normArtifact);
    } catch (e) { artifacts = []; }
    return {
      ok: true, repo: repo, found: true,
      run: run, conclusion: conclusion, success: ok,
      failed_jobs: failedJobs.length, jobs: jobs, artifacts: artifacts,
      summary: ok ? ('빌드 성공 (run #' + (run.run_number || run.id) + ' · ' + run.name + ')')
        : ('빌드 ' + (failedJobs.length ? '실패' : conclusion) + ' (run #' + (run.run_number || run.id) + ' · ' + run.name + ')' +
          (failedJobs.length ? ' · 실패 작업: ' + failedJobs.map(function (x) { return x.name; }).join(', ') : ''))
    };
  }

  /* ── v1.3.0: 새 저장소 만들기 · GitHub Pages ───────────────────── */
  async function createRepo(cfg, args) {
    args = args || {};
    var name = String(args.name || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) {
      throw new Error('저장소 이름은 영문·숫자로 시작하고 영문·숫자·- _ . 만 쓸 수 있어요 (100자 이내).');
    }
    var body = {
      name: name,
      private: !!args.isPrivate,
      description: String(args.description || '').trim(),
      auto_init: true
    };
    var r = await api(cfg, '/user/repos', { method: 'POST', body: body });
    var out = normRepo(r);
    out.created = true;
    return out;
  }

  async function getPages(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    try {
      var d = await api(cfg, '/repos/' + repo + '/pages');
      return {
        ok: true, enabled: true, repo: repo,
        url: (d && d.url) || '', status: (d && d.status) || '',
        html_url: (d && d.html_url) || '',
        source: (d && d.source) || null
      };
    } catch (e) {
      if (e && e.status === 404) return { ok: true, enabled: false, repo: repo, url: '', status: '' };
      throw e;
    }
  }

  async function enablePages(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var branch = String(args.branch || '').trim();
    if (!branch) {
      try { branch = (await api(cfg, '/repos/' + repo)).default_branch || 'main'; } catch (e) { branch = 'main'; }
    }
    try {
      var d = await api(cfg, '/repos/' + repo + '/pages', {
        method: 'POST', body: { source: { branch: branch, path: '/' } }
      });
      return {
        ok: true, enabled: true, repo: repo,
        url: (d && d.url) || ('https://' + repo.split('/')[0] + '.github.io/' + repo.split('/')[1] + '/'),
        status: (d && d.status) || 'building', html_url: (d && d.html_url) || ''
      };
    } catch (e) {
      if (e && e.status === 409) {
        // 이미 켜져 있음
        return await getPages(cfg, { repo: repo });
      }
      throw e;
    }
  }

  /* ── v1.3.0: 대형 코드베이스 — 파일 트리 검색 · 줄 범위 읽기 · 부분 수정 ── */
  async function getTree(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var ref = String(args.ref || '').trim();
    if (!ref) {
      try { ref = (await api(cfg, '/repos/' + repo)).default_branch || 'main'; } catch (e) { ref = 'main'; }
    }
    var data = await api(cfg, '/repos/' + repo + '/git/trees/' + encodeURIComponent(ref) + '?recursive=1');
    var entries = (data && Array.isArray(data.tree) ? data.tree : []).map(function (e) {
      return {
        path: e.path, type: e.type === 'tree' ? 'dir' : (e.type === 'commit' ? 'submodule' : 'file'),
        size: e.size || 0, sha: e.sha || ''
      };
    });
    return { ok: true, repo: repo, ref: ref, truncated: !!(data && data.truncated), total: entries.length, entries: entries };
  }

  var BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|bmp|svg|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|bz2|xz|7z|apk|aab|jar|class|dex|so|dylib|dll|exe|bin|mp3|mp4|m4a|mov|webm|wav|ogg|avi|mkv|psd|ai|heic)$/i;
  var SKIP_DIR = /(^|\/)(node_modules|\.git|coverage|__pycache__|\.next|\.gradle|\.idea)(\/|$)/;

  async function searchRepo(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var q = String(args.query || '').trim();
    if (!q) throw new Error('검색어(query)가 필요해요.');
    var ql = q.toLowerCase();
    var maxResults = Math.max(1, Math.min(50, parseInt(args.max_results, 10) || 20));
    var maxFiles = Math.max(1, Math.min(60, parseInt(args.max_files, 10) || 24));
    var tree = await getTree(cfg, { repo: repo, ref: args.ref });
    var blobs = tree.entries.filter(function (e) {
      return e.type === 'file' && !SKIP_DIR.test(e.path) && !BINARY_EXT.test(e.path) && !/\.(min\.js|min\.css|map|lock)$/i.test(e.path);
    });
    var pathMatches = blobs.filter(function (e) { return e.path.toLowerCase().indexOf(ql) !== -1; })
      .slice(0, Math.min(30, maxResults))
      .map(function (e) { return { path: e.path, size: e.size }; });
    // 경로가 일치하는 파일을 먼저, 그 다음 파일 이름순으로 최대 maxFiles 개만 내용 검색
    var candidates = blobs.filter(function (e) { return !e.size || e.size <= 400000; });
    candidates.sort(function (a, b) {
      var am = a.path.toLowerCase().indexOf(ql) !== -1 ? 0 : 1;
      var bm = b.path.toLowerCase().indexOf(ql) !== -1 ? 0 : 1;
      return am - bm || a.path.localeCompare(b.path);
    });
    candidates = candidates.slice(0, maxFiles);
    var matches = [];
    var scanned = 0;
    for (var i = 0; i < candidates.length && matches.length < maxResults; i++) {
      var f = candidates[i];
      var text = '';
      try {
        var rd = await readFile(cfg, { repo: repo, path: f.path, ref: args.ref });
        text = rd.content || '';
      } catch (e) { continue; }
      scanned++;
      var lines = text.split(/\r?\n/);
      for (var ln = 0; ln < lines.length && matches.length < maxResults; ln++) {
        if (lines[ln].toLowerCase().indexOf(ql) === -1) continue;
        var snip = [];
        for (var k = Math.max(0, ln - 1); k <= Math.min(lines.length - 1, ln + 1); k++) {
          snip.push(lines[k].length > 240 ? lines[k].slice(0, 240) + '…' : lines[k]);
        }
        matches.push({
          path: f.path, line: ln + 1,
          text: lines[ln].length > 240 ? lines[ln].slice(0, 240) : lines[ln],
          snippet: snip.join('\n')
        });
      }
    }
    return {
      ok: true, repo: repo, query: q, tree_total: tree.total, truncated_tree: tree.truncated,
      path_matches: pathMatches, matches: matches, scanned_files: scanned, candidates: candidates.length,
      note: matches.length >= maxResults ? '결과가 max_results에서 잘렸어요. 검색어를 좁혀 보세요.' : ''
    };
  }

  var MAX_RANGE_LINES = 400;
  async function readFileRange(cfg, args) {
    args = args || {};
    var repo = repoArg(args.repo, cfg && cfg.repo);
    var path = String(args.path || '').replace(/^\/+/, '').trim();
    if (!path) throw new Error('읽을 파일 경로(path)가 필요해요.');
    var rd = await readFile(cfg, { repo: repo, path: path, ref: args.ref });
    var lines = String(rd.content || '').split(/\r?\n/);
    var total = lines.length;
    var start = parseInt(args.start_line, 10);
    var end = parseInt(args.end_line, 10);
    if (!isFinite(start) || start < 1) start = 1;
    if (!isFinite(end) || end < start) end = Math.min(total, start + 199);
    if (start > total) throw new Error('start_line ' + start + '이(가) 파일 전체 줄 수(' + total + ')보다 커요.');
    if (end - start + 1 > MAX_RANGE_LINES) {
      throw new Error('한 번에 최대 ' + MAX_RANGE_LINES + '줄까지 읽을 수 있어요 (요청 ' + (end - start + 1) + '줄). 범위를 나눠서 읽어 주세요.');
    }
    if (end > total) end = total;
    var out = [];
    for (var n = start; n <= end; n++) out.push(String(n).padStart(5, ' ') + ': ' + lines[n - 1]);
    return {
      ok: true, repo: repo, path: rd.path, sha: rd.sha, size: rd.size,
      total_lines: total, start_line: start, end_line: end, truncated: !!rd.truncated,
      text: out.join('\n')
    };
  }

  /* 파일 전체에서 oldText 와 정확히 일치하는 곳이 딱 1곳일 때만 newText로 바꾼다 */
  /* v1.3.1: patch_file 매칭 보강
     1) \r\n · \r → \n 정규화 후 1차 정확 일치
     2) 0건이면 줄마다 앞뒤 공백을 정규화(trim)해 유일한 1곳에만 매칭 → 원본 개행·들여쓰기 스타일 유지하며 치환
     3) 그래도 0건이면 read_file_range/write_file 힌트를 오류 문구에 붙임 (무한 재시도 방지) */
  function applyExactPatch(content, oldText, newText) {
    var srcRaw = String(content == null ? '' : content);
    var oldRaw = String(oldText == null ? '' : oldText);
    var newRaw = String(newText == null ? '' : newText);
    var eol = srcRaw.indexOf('\r\n') !== -1 ? '\r\n' : (srcRaw.indexOf('\r') !== -1 ? '\r' : '\n');
    var src = srcRaw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var oldT = oldRaw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var newT = newRaw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    function joinBack(text) { return eol === '\n' ? text : text.replace(/\n/g, eol); }
    var hint = ' 같은 파일의 patch_file이 계속 실패하면 read_file_range로 정확한 줄을 보거나 write_file로 전체 파일을 수정하세요.';
    if (!oldT.length) return { ok: false, error: 'old_text가 비어 있어요. 바꿀 부분을 정확히 적어 주세요.' };
    var first = src.indexOf(oldT);
    if (first !== -1) {
      if (src.indexOf(oldT, first + 1) !== -1) return { ok: false, error: 'old_text가 파일에 여러 곳 있어요. 주변 줄을 포함해 한 곳만 남게 더 길게 적어 주세요.' };
      return { ok: true, content: joinBack(src.slice(0, first) + newT + src.slice(first + oldT.length)), mode: 'exact' };
    }
    // 2차: 줄 단위 정규화 매칭 (줄 끝 공백 제거 + 앞뒤 들여쓰기 무시)
    var srcLines = src.split('\n');
    var oldLines = oldT.split('\n');
    var oldNorm = oldLines.map(function (l) { return l.trim(); });
    var lead = 0, trail = oldNorm.length;
    while (lead < trail && oldNorm[lead] === '') lead++;
    while (trail > lead && oldNorm[trail - 1] === '') trail--;
    var coreOld = oldNorm.slice(lead, trail);
    var coreRaw = oldLines.slice(lead, trail);
    if (coreOld.length) {
      var k = coreOld.length;
      var matches = [];
      for (var i = 0; i + k <= srcLines.length; i++) {
        var ok = true;
        for (var j = 0; j < k; j++) {
          if (srcLines[i + j].trim() !== coreOld[j]) { ok = false; break; }
        }
        if (ok) matches.push(i);
      }
      if (matches.length > 1) {
        return { ok: false, error: 'old_text가 파일에 여러 곳 있어요. 주변 줄을 포함해 한 곳만 남게 더 길게 적어 주세요.' + hint };
      }
      if (matches.length === 1) {
        var start = matches[0];
        var origLines = srcLines.slice(start, start + k);
        var firstOrig = origLines.filter(function (l) { return l.trim(); })[0] || '';
        var firstOld = coreRaw.filter(function (l) { return l.trim(); })[0] || '';
        var srcIndent = (firstOrig.match(/^[ \t]*/) || [''])[0];
        var oldIndent = (firstOld.match(/^[ \t]*/) || [''])[0];
        var newCore = newT.split('\n');
        while (newCore.length && !newCore[0].trim()) newCore.shift();
        while (newCore.length && !newCore[newCore.length - 1].trim()) newCore.pop();
        var outLines = newCore.map(function (l) {
          if (!l.trim()) return '';
          var body = (oldIndent && l.indexOf(oldIndent) === 0) ? l.slice(oldIndent.length) : l;
          return srcIndent + body;
        });
        var rebuilt = srcLines.slice(0, start).concat(outLines).concat(srcLines.slice(start + k)).join('\n');
        return { ok: true, content: joinBack(rebuilt), mode: 'normalized' };
      }
    }
    return { ok: false, error: 'old_text를 파일에서 찾지 못했어요. gh_read_file로 현재 내용을 확인하고 띄어쓰기·줄바꿈까지 똑같이 적어 주세요.' + hint };
  }

  global.CS = global.CS || {};
  global.CS.github = {
    DEFAULT_API: DEFAULT_API,
    listRepos: listRepos,
    listFiles: listFiles,
    readFile: readFile,
    writeFile: writeFile,
    deleteFile: deleteFile,
    commitFiles: commitFiles,
    getHeadSha: getHeadSha,
    createBranch: createBranch,
    createPr: createPr,
    listPrs: listPrs,
    getRate: getRate,
    setRateListener: setRateListener,
    rateLimitKorean: rateLimitKorean,
    listWorkflows: listWorkflows,
    listRuns: listRuns,
    rerunRun: rerunRun,
    listCommits: listCommits,
    restoreCommit: restoreCommit,
    listArtifacts: listArtifacts,
    downloadArtifact: downloadArtifact,
    getRunLogs: getRunLogs,
    createRepo: createRepo,
    getPages: getPages,
    enablePages: enablePages,
    getTree: getTree,
    searchRepo: searchRepo,
    readFileRange: readFileRange,
    applyExactPatch: applyExactPatch,
    utf8ToB64: utf8ToB64,
    b64ToUtf8: b64ToUtf8,
    summarizeLog: summarizeLog
  };
})(window);
