/* Code Studio — GitHub REST API 클라이언트 (브라우저에서 바로 호출)
 * 토큰은 호출할 때 넘겨받는 값만 쓴다. 어디에도 저장·출력하지 않는다. */
(function (global) {
  'use strict';

  var DEFAULT_API = 'https://api.github.com';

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
    try {
      res = await fetch(c.apiBase + path, {
        method: opts.method || 'GET',
        headers: headersFor(c, opts.headers),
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
      var err = new Error(errMessageOf(res.status, data, res.statusText));
      err.status = res.status;
      throw err;
    }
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
      throw new Error(errMessageOf(res.status, d || t, res.statusText));
    }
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

  global.CS = global.CS || {};
  global.CS.github = {
    DEFAULT_API: DEFAULT_API,
    listRepos: listRepos,
    listFiles: listFiles,
    readFile: readFile,
    writeFile: writeFile,
    listWorkflows: listWorkflows,
    listRuns: listRuns,
    listCommits: listCommits,
    restoreCommit: restoreCommit,
    listArtifacts: listArtifacts,
    downloadArtifact: downloadArtifact,
    getRunLogs: getRunLogs,
    utf8ToB64: utf8ToB64,
    b64ToUtf8: b64ToUtf8,
    summarizeLog: summarizeLog
  };
})(window);
