/* Code Studio — 작은 Markdown 렌더러 + diff 보기 (외부 라이브러리 없이 오프라인에서도 동작) */
(function (global) {
  'use strict';

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(u) {
    var t = String(u || '').trim();
    if (/^https?:\/\//i.test(t)) return t;
    return null;
  }

  /* v1.3.3: 평문 URL 끝에 붙은 문장부호(.,;:!? · 짝 안 맞는 닫는 괄호)는 링크 밖으로 뺀다 */
  function splitUrlTrail(u) {
    var t = String(u || '');
    var trail = '';
    while (t.length) {
      var c = t.charAt(t.length - 1);
      if ('.,;:!?'.indexOf(c) !== -1) { trail = c + trail; t = t.slice(0, -1); continue; }
      if (c === ')') {
        var open = (t.match(/\(/g) || []).length;
        var close = (t.match(/\)/g) || []).length;
        if (close > open) { trail = c + trail; t = t.slice(0, -1); continue; }
      }
      if (c === ']' || c === '}') { trail = c + trail; t = t.slice(0, -1); continue; }
      break;
    }
    return { url: t, trail: trail };
  }

  function inline(text) {
    // text is already HTML-escaped
    var out = '';
    var i = 0;
    // v1.3.3: `인라인 코드` · **굵게** · [링크](url) 에 더해, bare https?:// URL 도 자동으로 <a> 링크로
    // (코드/인라인 코드 안은 먼저 매칭돼 그대로 두고, URL 본문은 &amp; 안의 문자만 허용해 엔티티를 먹지 않는다)
    var re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>&]+(?:&amp;[^\s<>&]+)*)/g;
    var m;
    while ((m = re.exec(text)) !== null) {
      out += text.slice(i, m.index);
      if (m[1] != null) {
        out += '<code class="ic">' + m[1] + '</code>';
      } else if (m[2] != null) {
        out += '<strong>' + m[2] + '</strong>';
      } else if (m[3] != null) {
        var url = safeUrl(m[4]);
        if (url) out += '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + m[3] + '</a>';
        else out += m[0];
      } else if (m[5] != null) {
        var parts = splitUrlTrail(m[5]);
        var bare = safeUrl(parts.url);
        if (bare) out += '<a href="' + bare + '" target="_blank" rel="noopener noreferrer">' + bare + '</a>' + parts.trail;
        else out += m[0];
      }
      i = m.index + m[0].length;
    }
    out += text.slice(i);
    return out;
  }

  function renderTextBlock(raw) {
    var lines = raw.split('\n');
    var html = '';
    var para = [];
    var list = null; // 'ul' | 'ol'
    var quote = [];

    function flushPara() {
      if (para.length) {
        html += '<p>' + inline(para.map(escapeHtml).join('\n')).replace(/\n/g, '<br>') + '</p>';
        para = [];
      }
    }
    function flushList() {
      if (list) { html += '</' + list + '>'; list = null; }
    }
    function flushQuote() {
      if (quote.length) {
        html += '<blockquote>' + inline(quote.map(escapeHtml).join('\n')).replace(/\n/g, '<br>') + '</blockquote>';
        quote = [];
      }
    }

    for (var n = 0; n < lines.length; n++) {
      var line = lines[n];
      var hm = /^(#{1,4})\s+(.+)$/.exec(line);
      if (hm) {
        flushPara(); flushList(); flushQuote();
        var lv = hm[1].length + 1; // # -> h2, ## -> h3 ... (h1은 제목용으로 남김)
        if (lv > 4) lv = 4;
        html += '<h' + lv + '>' + inline(escapeHtml(hm[2])) + '</h' + lv + '>';
        continue;
      }
      if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
        flushPara(); flushList(); flushQuote();
        html += '<hr>';
        continue;
      }
      var qm = /^>\s?(.*)$/.exec(line);
      if (qm) {
        flushPara(); flushList();
        quote.push(qm[1]);
        continue;
      }
      var ulm = /^\s*[-*+]\s+(.+)$/.exec(line);
      var olm = /^\s*\d+[.)]\s+(.+)$/.exec(line);
      if (ulm || olm) {
        flushPara(); flushQuote();
        var kind = ulm ? 'ul' : 'ol';
        if (list !== kind) { flushList(); html += '<' + kind + '>'; list = kind; }
        html += '<li>' + inline(escapeHtml((ulm || olm)[1])) + '</li>';
        continue;
      }
      if (line.trim() === '') {
        flushPara(); flushList(); flushQuote();
        continue;
      }
      if (quote.length) { quote.push(line); continue; }
      if (list) { flushList(); }
      para.push(line);
    }
    flushPara(); flushList(); flushQuote();
    return html;
  }

  /* v1.3.4: html/htm/svg(및 단독 css/js 참고) 코드 블록은 헤더에 ▶ 실행 버튼 — 인앱 샌드박스 iframe 미리보기 */
  var RUNNABLE_LANGS = ['html', 'htm', 'svg', 'css', 'js'];
  function codeBlock(lang, code) {
    var label = escapeHtml(lang || 'code');
    var l = String(lang || '').toLowerCase();
    var runnable = RUNNABLE_LANGS.indexOf(l) !== -1;
    return '<div class="codeblock" data-lang="' + label + '">' +
      '<div class="codebar"><span class="codelang">' + label + '</span>' +
      '<span class="codebar-actions">' +
      (runnable ? '<button type="button" class="runbtn" data-action="run-code">▶ 실행</button>' : '') +
      '<button type="button" class="copybtn" data-action="copy-code">복사</button>' +
      '</span></div>' +
      '<pre><code>' + escapeHtml(code.replace(/\n$/, '')) + '</code></pre>' +
      '</div>';
  }

  function renderMarkdown(src) {
    var text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
    var html = '';
    var pos = 0;
    var fence = /```([^\n`]*)\n?/g;
    var m;
    while ((m = fence.exec(text)) !== null) {
      // 앞의 일반 텍스트
      if (m.index > pos) html += renderTextBlock(text.slice(pos, m.index));
      var lang = (m[1] || '').trim().split(/\s+/)[0] || '';
      var codeStart = m.index + m[0].length;
      var close = text.indexOf('```', codeStart);
      var code;
      if (close === -1) {
        // 스트리밍 중 아직 안 닫힌 코드 블록
        code = text.slice(codeStart);
        html += codeBlock(lang, code);
        pos = text.length;
        fence.lastIndex = text.length;
        break;
      }
      code = text.slice(codeStart, close);
      if (code.charAt(code.length - 1) === '\n') code = code.slice(0, -1);
      html += codeBlock(lang, code);
      pos = close + 3;
      fence.lastIndex = pos;
      // 닫힌 뒤 같은 줄의 남은 개행 하나는 건너뛴다
      if (text.charAt(pos) === '\n') { pos += 1; fence.lastIndex = pos; }
    }
    if (pos < text.length) html += renderTextBlock(text.slice(pos));
    return html;
  }

  /* 줄 단위 diff: 공통 앞/뒤를 잘라내고 가운데를 -/+ 로 보여 준다. */
  function diffLines(oldText, newText, maxLines) {
    var limit = maxLines || 220;
    var a = (oldText == null) ? [] : String(oldText).replace(/\r\n?/g, '\n').split('\n');
    var b = (newText == null) ? [] : String(newText).replace(/\r\n?/g, '\n').split('\n');
    var pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    var suf = 0;
    while (suf < (a.length - pre) && suf < (b.length - pre) && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    var removed = a.slice(pre, a.length - suf);
    var added = b.slice(pre, b.length - suf);
    var rows = [];
    var ctxBefore = a.slice(Math.max(0, pre - 3), pre);
    for (var i = 0; i < ctxBefore.length; i++) rows.push({ t: ' ', s: ctxBefore[i] });
    for (i = 0; i < removed.length; i++) rows.push({ t: '-', s: removed[i] });
    for (i = 0; i < added.length; i++) rows.push({ t: '+', s: added[i] });
    var ctxAfter = a.slice(a.length - suf, Math.min(a.length, a.length - suf + 3));
    for (i = 0; i < ctxAfter.length; i++) rows.push({ t: ' ', s: ctxAfter[i] });

    var truncated = 0;
    if (rows.length > limit) { truncated = rows.length - limit; rows = rows.slice(0, limit); }
    if (!removed.length && !added.length) {
      return '<div class="diff"><div class="diff-line ctx">변경된 내용이 없어요</div></div>';
    }
    var html = '<div class="diff">';
    for (i = 0; i < rows.length; i++) {
      var r = rows[i];
      var cls = r.t === '+' ? 'add' : (r.t === '-' ? 'del' : 'ctx');
      var sign = r.t === ' ' ? ' ' : r.t;
      html += '<div class="diff-line ' + cls + '"><span class="diff-sign">' + sign + '</span>' + escapeHtml(r.s) + '</div>';
    }
    if (truncated > 0) html += '<div class="diff-line ctx">… 외 ' + truncated + '줄</div>';
    html += '</div>';
    return html;
  }

  function diffStats(oldText, newText) {
    var a = (oldText == null) ? [] : String(oldText).replace(/\r\n?/g, '\n').split('\n');
    var b = (newText == null) ? [] : String(newText).replace(/\r\n?/g, '\n').split('\n');
    var pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    var suf = 0;
    while (suf < (a.length - pre) && suf < (b.length - pre) && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    return { added: b.length - pre - suf, removed: a.length - pre - suf };
  }

  global.CS = global.CS || {};
  global.CS.escapeHtml = escapeHtml;
  global.CS.renderMarkdown = renderMarkdown;
  global.CS.diffLines = diffLines;
  global.CS.diffStats = diffStats;
})(window);
