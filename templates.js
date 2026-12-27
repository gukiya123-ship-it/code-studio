/* Code Studio v1.3.4 — 새 앱 템플릿 (PWA 웹앱 · 안드로이드 APK · APK+Drive 워크플로)
 * 여기에는 어떤 비밀값도 없다. 시크릿은 이름 규약만 문서/워크플로에 적고 실제 값은 사용자가 GitHub에 설정한다. */
(function (global) {
  'use strict';

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function splitName(fullName) {
    var full = String(fullName || '').trim();
    var parts = full.split('/');
    var owner = parts.length > 1 ? parts[0] : '';
    var name = parts.length > 1 ? parts[1] : full;
    return { owner: owner, name: name, full: owner ? owner + '/' + name : name };
  }

  function initialOf(name) {
    var m = /[A-Za-z0-9]/.exec(String(name || ''));
    return m ? m[0].toUpperCase() : 'A';
  }

  function javaPackage(name) {
    var slug = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!slug) slug = 'app';
    if (/^[0-9]/.test(slug)) slug = 'app' + slug;
    return 'com.example.' + slug;
  }

  /* ───────────────────────── PWA 템플릿 ───────────────────────── */
  function pwa(fullName, desc) {
    var info = splitName(fullName);
    var name = info.name;
    var owner = info.owner || 'owner';
    var safeName = escHtml(name);
    var descText = String(desc || '').trim() || (name + ' — PWA 시작 템플릿이에요. index.html · styles.css · app.js를 고쳐서 만들어 보세요.');
    var descAttr = escHtml(descText).replace(/"/g, '&quot;');

    var readme = [
      '# ' + name,
      '',
      descText,
      '',
      'Code Studio v1.3.4의 **PWA 웹앱 템플릿**으로 만든 저장소예요.',
      '',
      '## 들어 있는 것',
      '- `index.html` · `styles.css` · `app.js` — 카운터 시작 화면 (상대경로)',
      '- `manifest.webmanifest` · `icon.svg` — 설치형 PWA 설정 (상대경로 `./`)',
      '- `sw.js` — 오프라인 캐시 + **설치 즉시 활성화**(`skipWaiting()` · `clients.claim()`)',
      '- `app.js` — **열면 자동 업데이트**: `load` · `visibilitychange` 때 `registration.update()`, 새 서비스 워커로 바뀌면(`controllerchange`) 한 번만 새로고침',
      '- `.gitignore`',
      '',
      '## 라이브 주소',
      '- GitHub Pages: https://' + owner + '.github.io/' + name + '/',
      '- Pages가 꺼져 있으면 저장소 **Settings › Pages**에서 Branch를 `main` / `(root)`로 켜면 돼요.',
      '',
      '## 고치는 법',
      '1. `index.html` · `styles.css` · `app.js`를 고쳐요.',
      '2. 커밋하면 Pages가 자동으로 다시 배포해요.',
      '3. 앱을 다시 열면 새 서비스 워커를 확인하고 바뀐 게 있으면 한 번 새로고침해요.',
      ''
    ].join('\n');

    var gitignore = [
      '.DS_Store',
      'Thumbs.db',
      'node_modules/',
      '*.log',
      '.env',
      '.env.*'
    ].join('\n') + '\n';

    var manifest = JSON.stringify({
      id: '/' + name + '/',
      name: name,
      short_name: name,
      description: descText,
      lang: 'ko',
      dir: 'ltr',
      start_url: './',
      scope: './',
      display: 'standalone',
      background_color: '#0b1020',
      theme_color: '#0b1020',
      icons: [
        { src: './icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        { src: './icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' }
      ]
    }, null, 2) + '\n';

    var icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="#a8c7ff"/><stop offset="1" stop-color="#ffd6e8"/></linearGradient></defs>' +
      '<rect width="512" height="512" rx="112" fill="url(#g)"/>' +
      '<text x="256" y="332" font-family="system-ui, -apple-system, sans-serif" font-size="232" font-weight="800" text-anchor="middle" fill="#101426">' + escHtml(initialOf(name)) + '</text>' +
      '</svg>\n';

    var index = [
      '<!DOCTYPE html>',
      '<html lang="ko">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
      '<title>' + safeName + '</title>',
      '<meta name="theme-color" content="#0b1020">',
      '<meta name="description" content="' + descAttr + '">',
      '<link rel="manifest" href="./manifest.webmanifest">',
      '<link rel="icon" href="./icon.svg">',
      '<link rel="apple-touch-icon" href="./icon.svg">',
      '<link rel="stylesheet" href="./styles.css">',
      '</head>',
      '<body>',
      '<main class="app">',
      '  <header class="hero">',
      '    <img class="logo" src="./icon.svg" alt="" width="76" height="76">',
      '    <h1>' + safeName + '</h1>',
      '    <p>' + escHtml(descText) + '</p>',
      '  </header>',
      '  <section class="card" aria-label="카운터">',
      '    <div class="count-row">',
      '      <button id="btnMinus" class="round" type="button" aria-label="빼기">−</button>',
      '      <output id="count" class="count">0</output>',
      '      <button id="btnPlus" class="round" type="button" aria-label="더하기">+</button>',
      '    </div>',
      '    <p class="hint">버튼을 눌러 보세요. 숫자는 새로고침해도 저장돼요.</p>',
      '  </section>',
      '  <footer class="foot">v1.0.0 · 오프라인 지원 · 열면 자동 업데이트</footer>',
      '</main>',
      '<script src="./app.js"></script>',
      '</body>',
      '</html>',
      ''
    ].join('\n');

    var styles = [
      ':root { color-scheme: light; --ink: #1b2033; --muted: #5c6480; --card: #ffffff; --line: #e3e8f7; }',
      '* { box-sizing: border-box; }',
      'html, body { margin: 0; min-height: 100%; }',
      'body {',
      '  font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Apple SD Gothic Neo", "Noto Sans KR", system-ui, sans-serif;',
      '  color: var(--ink);',
      '  background: linear-gradient(160deg, #eef3ff 0%, #fdf0f7 55%, #eefaf4 100%);',
      '  -webkit-font-smoothing: antialiased;',
      '}',
      '.app { max-width: 460px; margin: 0 auto; min-height: 100dvh; padding: 28px 18px 22px; display: flex; flex-direction: column; align-items: center; gap: 16px; }',
      '.hero { text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; }',
      '.logo { border-radius: 22px; box-shadow: 0 8px 24px rgba(60, 80, 160, .18); }',
      '.hero h1 { margin: 4px 0 0; font-size: 24px; letter-spacing: -.01em; }',
      '.hero p { margin: 0; color: var(--muted); font-size: 14px; line-height: 1.5; max-width: 320px; }',
      '.card { width: 100%; background: var(--card); border: 1px solid var(--line); border-radius: 24px; padding: 26px 18px 18px; box-shadow: 0 12px 32px rgba(70, 90, 170, .12); text-align: center; }',
      '.count-row { display: flex; align-items: center; justify-content: center; gap: 22px; }',
      '.round { width: 58px; height: 58px; border-radius: 50%; border: 0; font-size: 28px; font-weight: 700; background: #eef2ff; color: #3a4bb8; cursor: pointer; }',
      '.round:active { transform: scale(.96); background: #dfe7ff; }',
      '.count { min-width: 84px; font-size: 52px; font-weight: 800; font-variant-numeric: tabular-nums; }',
      '.hint { margin: 16px 0 0; color: var(--muted); font-size: 12.5px; }',
      '.foot { margin-top: auto; color: var(--muted); font-size: 11.5px; text-align: center; }',
      ''
    ].join('\n');

    var appJs = [
      '/* ' + name + ' — 시작 앱 (Code Studio v1.3.4 PWA 템플릿) */',
      '(function () {',
      "  'use strict';",
      '',
      '  // 미리보기(iframe 샌드박스)처럼 localStorage가 막힌 곳에서도 동작하도록 try/catch로 감싼다',
      '  var mem = {};',
      '  var KEY = ' + JSON.stringify(name + '.count') + ';',
      '  function load(k, d) {',
      '    try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); }',
      '    catch (e) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : d; }',
      '  }',
      '  function save(k, v) {',
      '    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { mem[k] = v; }',
      '  }',
      '',
      '  var count = Number(load(KEY, 0)) || 0;',
      "  var elCount = document.getElementById('count');",
      '  function paint() { if (elCount) elCount.textContent = String(count); }',
      "  document.getElementById('btnPlus').addEventListener('click', function () { count += 1; save(KEY, count); paint(); });",
      "  document.getElementById('btnMinus').addEventListener('click', function () { count -= 1; save(KEY, count); paint(); });",
      '  paint();',
      '',
      '  // 열면 자동 업데이트: load · visibilitychange 때 registration.update() 를 부르고,',
      '  // 새 서비스 워커가 제어를 넘겨받으면(controllerchange) 한 번만 새로고침한다.',
      '  // (iframe 샌드박스 미리보기처럼 서비스 워커가 막힌 곳에서는 조용히 건너뛴다)',
      '  function swContainer() { try { return (\'serviceWorker\' in navigator) ? navigator.serviceWorker : null; } catch (e) { return null; } }',
      '  try {',
      '    var swc = swContainer();',
      '    if (swc) {',
      "      window.addEventListener('load', function () {",
      '        try {',
      "          swc.register('./sw.js', { scope: './', updateViaCache: 'none' }).then(function (registration) {",
      '            function update() { registration.update().catch(function () {}); }',
      '            update();',
      "            document.addEventListener('visibilitychange', function () { if (!document.hidden) update(); });",
      '            setInterval(function () { if (!document.hidden) update(); }, 60000);',
      '          }).catch(function () {});',
      '        } catch (e) {}',
      '      });',
      '      var refreshing = false;',
      '      var hadController = !!swc.controller;',
      "      swc.addEventListener('controllerchange', function () {",
      '        if (!hadController) { hadController = true; return; }',
      '        if (refreshing) return;',
      '        refreshing = true;',
      '        location.reload();',
      '      });',
      '    }',
      '  } catch (e) { /* 샌드박스 미리보기에서는 서비스 워커가 없을 수 있다 */ }',
      '})();',
      ''
    ].join('\n');

    var swJs = [
      '/* ' + name + ' 서비스 워커 v1.0.0',
      ' * - 앱 껍데기를 상대경로로 캐시해 오프라인에서도 열린다',
      ' * - install 때 skipWaiting(), activate 때 clients.claim() → 새 버전이 대기 없이 바로 활성화된다',
      ' * - 페이지 쪽에서 load · visibilitychange 때 registration.update() 를 불러 새 버전을 확인한다 */',
      "const VERSION = 'v1.0.0';",
      "const CACHE = " + JSON.stringify(name + '-') + " + VERSION;",
      "const SHELL = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest', './icon.svg'];",
      '',
      "self.addEventListener('install', function (event) {",
      '  event.waitUntil(',
      '    caches.open(CACHE)',
      '      .then(function (cache) { return cache.addAll(SHELL); })',
      '      .then(function () { return self.skipWaiting(); })',
      '  );',
      '});',
      '',
      "self.addEventListener('activate', function (event) {",
      '  event.waitUntil(',
      '    caches.keys()',
      '      .then(function (keys) {',
      "        return Promise.all(keys.filter(function (k) { return k !== CACHE && k.indexOf(" + JSON.stringify(name + '-') + ") === 0; }).map(function (k) { return caches.delete(k); }));",
      '      })',
      '      .then(function () { return self.clients.claim(); })',
      '  );',
      '});',
      '',
      "self.addEventListener('fetch', function (event) {",
      '  var req = event.request;',
      "  if (req.method !== 'GET') return;",
      '  var url = new URL(req.url);',
      '  if (url.origin !== self.location.origin) return;',
      "  if (req.mode === 'navigate') {",
      '    event.respondWith(',
      "      fetch(req, { cache: 'no-store' })",
      "        .then(function (res) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put('./index.html', copy); }); return res; })",
      "        .catch(function () { return caches.match('./index.html'); })",
      '    );',
      '    return;',
      '  }',
      '  event.respondWith(',
      '    caches.match(req).then(function (hit) {',
      '      var net = fetch(req).then(function (res) {',
      '        if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }',
      '        return res;',
      '      }).catch(function () { return hit; });',
      '      return hit || net;',
      '    })',
      '  );',
      '});',
      ''
    ].join('\n');

    return [
      { path: 'README.md', content: readme },
      { path: '.gitignore', content: gitignore },
      { path: 'manifest.webmanifest', content: manifest },
      { path: 'icon.svg', content: icon },
      { path: 'index.html', content: index },
      { path: 'styles.css', content: styles },
      { path: 'app.js', content: appJs },
      { path: 'sw.js', content: swJs }
    ];
  }

  /* ───────────────────────── APK + Drive 워크플로 템플릿 ───────────────────────── */
  function workflow(name) {
    var appName = String(name || 'app').replace(/[^A-Za-z0-9._-]/g, '-');
    return [
      '# ' + appName + ' — APK 빌드 + Google Drive 자동 업로드 (Code Studio v1.3.4 템플릿)',
      '#',
      '# · 고정 서명키 (GitHub Secrets · OpenPhoneUse와 같은 이름 규약):',
      '#     RELEASE_KEYSTORE_BASE64, RELEASE_STORE_PASSWORD, RELEASE_KEY_ALIAS, RELEASE_KEY_PASSWORD',
      '#   같은 키로 계속 서명해야 새 APK가 폰에 덮어쓰기 업데이트로 설치된다.',
      '#   서명키 시크릿이 없으면 debug APK로 대체 빌드해서 빌드가 깨지지 않는다.',
      '# · Google Drive 자동 업로드 (선택): 시크릿 GDRIVE_SA_JSON + 저장소 변수 GDRIVE_FOLDER_ID 가',
      '#   둘 다 있을 때만 실행하고, 없으면 안내만 남기고 건너뛴다(빌드 실패 없음).',
      '# · 생성한 APK는 Actions 아티팩트에서 내려받거나, Drive 설정 시 Drive 폴더에도 올라간다.',
      'name: APK Build + Drive Upload',
      '',
      'on:',
      '  push:',
      '    branches: [ main ]',
      '  workflow_dispatch:',
      '',
      'permissions:',
      '  contents: read',
      '',
      'jobs:',
      '  apk:',
      '    runs-on: ubuntu-latest',
      '    timeout-minutes: 45',
      '    env:',
      "      APP_NAME: '" + appName + "'",
      "      HAS_KEYSTORE: ${{ secrets.RELEASE_KEYSTORE_BASE64 != '' }}",
      "      HAS_GDRIVE: ${{ secrets.GDRIVE_SA_JSON != '' && vars.GDRIVE_FOLDER_ID != '' }}",
      '    steps:',
      '      - name: Checkout',
      '        uses: actions/checkout@v4',
      '',
      '      - name: Set up JDK 17',
      '        uses: actions/setup-java@v4',
      '        with:',
      '          distribution: temurin',
      "          java-version: '17'",
      '',
      '      - name: Set up Gradle',
      '        uses: gradle/actions/setup-gradle@v4',
      '        with:',
      "          gradle-version: '8.11.1'",
      '',
      '      - name: Unpack fixed signing key (only when RELEASE_KEYSTORE_BASE64 is set)',
      "        if: env.HAS_KEYSTORE == 'true'",
      '        env:',
      '          KEYSTORE_BASE64: ${{ secrets.RELEASE_KEYSTORE_BASE64 }}',
      '        run: |',
      '          printf \'%s\' "$KEYSTORE_BASE64" | base64 --decode > "$RUNNER_TEMP/release.jks"',
      '          echo "RELEASE_STORE_FILE=$RUNNER_TEMP/release.jks" >> "$GITHUB_ENV"',
      '',
      '      - name: Build APK (release with fixed key, else debug fallback)',
      '        env:',
      '          RELEASE_STORE_PASSWORD: ${{ secrets.RELEASE_STORE_PASSWORD }}',
      '          RELEASE_KEY_ALIAS: ${{ secrets.RELEASE_KEY_ALIAS }}',
      '          RELEASE_KEY_PASSWORD: ${{ secrets.RELEASE_KEY_PASSWORD }}',
      '        run: |',
      '          if [ -x ./gradlew ]; then GRADLE="./gradlew"; else GRADLE="gradle"; fi',
      '          mkdir -p dist',
      '          if [ "$HAS_KEYSTORE" = "true" ]; then',
      '            $GRADLE assembleRelease --console=plain',
      '            src="$(find app/build/outputs/apk/release -name \'*.apk\' | head -n 1)"',
      '            flavor="release"',
      '          else',
      '            echo "::notice::RELEASE_KEYSTORE_BASE64 is not set - building a debug APK instead. Set the four RELEASE_* secrets to build a fixed-key update APK."',
      '            $GRADLE assembleDebug --console=plain',
      '            src="$(find app/build/outputs/apk/debug -name \'*.apk\' | head -n 1)"',
      '            flavor="debug"',
      '          fi',
      '          test -n "$src"',
      '          version="$(grep -m1 -E \'versionName\' app/build.gradle* | sed -n \'s/.*"\\(.*\\)".*/\\1/p\' || true)"',
      '          out="dist/${APP_NAME:-app}-${version:-0.0.0}-${flavor}.apk"',
      '          cp "$src" "$out"',
      '          (cd dist && sha256sum "$(basename "$out")" > SHA256SUMS.txt)',
      '          echo "APK_PATH=$out" >> "$GITHUB_ENV"',
      '          echo "APK_FLAVOR=$flavor" >> "$GITHUB_ENV"',
      '',
      '      - name: Remove signing key',
      '        if: always()',
      '        run: rm -f "$RUNNER_TEMP/release.jks"',
      '',
      '      - name: Upload APK artifact',
      '        uses: actions/upload-artifact@v4',
      '        with:',
      '          name: ${{ env.APP_NAME }}-apk',
      '          path: dist/',
      '          if-no-files-found: error',
      "          retention-days: '30'",
      '',
      '      - name: Authenticate to Google (skipped unless GDRIVE_SA_JSON + GDRIVE_FOLDER_ID are set)',
      '        id: gdrive_auth',
      "        if: env.HAS_GDRIVE == 'true'",
      '        uses: google-github-actions/auth@v2',
      '        with:',
      '          credentials_json: ${{ secrets.GDRIVE_SA_JSON }}',
      '          token_format: access_token',
      '',
      '      - name: Upload APK to Google Drive (Drive v3 multipart upload)',
      "        if: env.HAS_GDRIVE == 'true'",
      '        env:',
      '          GDRIVE_TOKEN: ${{ steps.gdrive_auth.outputs.access_token }}',
      '          GDRIVE_FOLDER_ID: ${{ vars.GDRIVE_FOLDER_ID }}',
      '        run: |',
      '          file="$(basename "$APK_PATH")"',
      '          meta="$(printf \'{"name":"%s","parents":["%s"]}\' "$file" "$GDRIVE_FOLDER_ID")"',
      '          curl -fsS -X POST "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink" \\',
      '            -H "Authorization: Bearer $GDRIVE_TOKEN" \\',
      '            -F "metadata=${meta};type=application/json" \\',
      '            -F "file=@$APK_PATH;type=application/vnd.android.package-archive" \\',
      '            -o drive.json',
      '          cat drive.json',
      '          echo "Drive 업로드 완료: $file"',
      '',
      '      - name: Google Drive skipped notice',
      "        if: env.HAS_GDRIVE != 'true'",
      '        run: echo "::notice::Google Drive upload skipped - add the GDRIVE_SA_JSON secret and the GDRIVE_FOLDER_ID repository variable to turn it on."',
      ''
    ].join('\n');
  }

  /* ───────────────────────── 안드로이드 APK 템플릿 (최소 WebView 프로젝트) ───────────────────────── */
  function apk(fullName, desc) {
    var info = splitName(fullName);
    var name = info.name;
    var pkg = javaPackage(name);
    var pkgPath = pkg.split('.').join('/');
    var safeName = escHtml(name);
    var descText = String(desc || '').trim() || (name + ' — Android WebView 시작 앱이에요. assets/index.html을 고쳐서 만들어 보세요.');

    var readme = [
      '# ' + name,
      '',
      descText,
      '',
      'Code Studio v1.3.4의 **안드로이드 APK 템플릿**으로 만든 저장소예요. 최소 Android WebView 프로젝트 + GitHub Actions 빌드 워크플로가 들어 있어요.',
      '',
      '## 들어 있는 것',
      '- `app/` — Android WebView 시작 프로젝트 (`app/src/main/assets/index.html`을 고치면 앱 화면이 바뀌어요)',
      '- `.github/workflows/build-apk-drive.yml` — **APK 고정 서명키 + Google Drive 자동 업로드** 워크플로',
      '',
      '## GitHub에 한 번만 설정하면 되는 것 (Settings › Secrets and variables › Actions)',
      '| 이름 | 종류 | 설명 |',
      '|---|---|---|',
      '| `RELEASE_KEYSTORE_BASE64` | Secret | 고정 서명키(.jks)를 base64로 인코딩한 값 |',
      '| `RELEASE_STORE_PASSWORD` | Secret | 키스토어 비밀번호 |',
      '| `RELEASE_KEY_ALIAS` | Secret | 키 별칭 |',
      '| `RELEASE_KEY_PASSWORD` | Secret | 키 비밀번호 |',
      '| `GDRIVE_SA_JSON` | Secret | Google Drive 업로드용 서비스 계정 키 JSON (선택) |',
      '| `GDRIVE_FOLDER_ID` | Variable | APK를 올릴 Drive 폴더 ID (선택) |',
      '',
      '- 위 4개 `RELEASE_*` 시크릿이 없으면 **debug APK로 대체 빌드**해서 빌드가 깨지지 않아요(단, debug 서명은 기존 release 서명 앱 위에 덮어쓰기 업데이트가 안 돼요).',
      '- `GDRIVE_SA_JSON` 과 `GDRIVE_FOLDER_ID` 가 둘 다 있을 때만 Drive 업로드가 실행되고, 없으면 안내만 남기고 건너뛰어요.',
      '- 빌드된 APK는 Actions 실행의 **Artifacts**(`' + name + '-apk`)에서 내려받거나, Drive 설정 시 Drive 폴더에도 올라가요.',
      '- 버전 올리기: `app/build.gradle.kts`의 `versionCode`(+1) · `versionName`을 바꿔 커밋하면 돼요.',
      ''
    ].join('\n');

    var gitignore = [
      '.gradle/',
      'build/',
      'app/build/',
      'local.properties',
      '*.jks',
      '*.keystore',
      '.idea/',
      '.DS_Store',
      '*.iml'
    ].join('\n') + '\n';

    var settingsGradle = [
      'pluginManagement {',
      '    repositories {',
      '        google()',
      '        mavenCentral()',
      '        gradlePluginPortal()',
      '    }',
      '}',
      'dependencyResolutionManagement {',
      '    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)',
      '    repositories {',
      '        google()',
      '        mavenCentral()',
      '    }',
      '}',
      '',
      'rootProject.name = "' + name + '"',
      'include(":app")',
      ''
    ].join('\n');

    var rootGradle = [
      'plugins {',
      '    id("com.android.application") version "8.7.3" apply false',
      '}',
      ''
    ].join('\n');

    var gradleProps = [
      'org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8',
      'android.useAndroidX=false',
      'android.nonTransitiveRClass=true',
      ''
    ].join('\n');

    var appGradle = [
      'plugins {',
      '    id("com.android.application")',
      '}',
      '',
      'android {',
      '    namespace = "' + pkg + '"',
      '    compileSdk = 35',
      '',
      '    defaultConfig {',
      '        applicationId = "' + pkg + '"',
      '        minSdk = 24',
      '        targetSdk = 35',
      '        versionCode = 1',
      '        versionName = "1.0.0"',
      '    }',
      '',
      '    signingConfigs {',
      '        create("release") {',
      '            val storePath = System.getenv("RELEASE_STORE_FILE")',
      '            if (!storePath.isNullOrBlank()) {',
      '                storeFile = file(storePath)',
      '                storePassword = System.getenv("RELEASE_STORE_PASSWORD")',
      '                keyAlias = System.getenv("RELEASE_KEY_ALIAS")',
      '                keyPassword = System.getenv("RELEASE_KEY_PASSWORD")',
      '            }',
      '        }',
      '    }',
      '',
      '    buildTypes {',
      '        release {',
      '            // 고정 서명키 시크릿이 있으면 release 서명, 없으면 워크플로가 debug 빌드로 대체한다',
      '            if (!System.getenv("RELEASE_STORE_FILE").isNullOrBlank()) {',
      '                signingConfig = signingConfigs.getByName("release")',
      '            }',
      '            isMinifyEnabled = false',
      '        }',
      '    }',
      '',
      '    compileOptions {',
      '        sourceCompatibility = JavaVersion.VERSION_17',
      '        targetCompatibility = JavaVersion.VERSION_17',
      '    }',
      '}',
      ''
    ].join('\n');

    var manifestXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
      '    <uses-permission android:name="android.permission.INTERNET" />',
      '    <application',
      '        android:allowBackup="true"',
      '        android:label="@string/app_name"',
      '        android:theme="@android:style/Theme.Material.Light.NoActionBar">',
      '        <activity',
      '            android:name=".MainActivity"',
      '            android:configChanges="orientation|screenSize|keyboardHidden"',
      '            android:exported="true">',
      '            <intent-filter>',
      '                <action android:name="android.intent.action.MAIN" />',
      '                <category android:name="android.intent.category.LAUNCHER" />',
      '            </intent-filter>',
      '        </activity>',
      '    </application>',
      '</manifest>',
      ''
    ].join('\n');

    var stringsXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<resources>',
      '    <string name="app_name">' + safeName + '</string>',
      '</resources>',
      ''
    ].join('\n');

    var mainJava = [
      'package ' + pkg + ';',
      '',
      'import android.app.Activity;',
      'import android.os.Bundle;',
      'import android.webkit.WebSettings;',
      'import android.webkit.WebView;',
      'import android.webkit.WebViewClient;',
      '',
      'public class MainActivity extends Activity {',
      '    private WebView webView;',
      '',
      '    @Override',
      '    protected void onCreate(Bundle savedInstanceState) {',
      '        super.onCreate(savedInstanceState);',
      '        webView = new WebView(this);',
      '        WebSettings s = webView.getSettings();',
      '        s.setJavaScriptEnabled(true);',
      '        s.setDomStorageEnabled(true);',
      '        webView.setWebViewClient(new WebViewClient());',
      '        setContentView(webView);',
      '        webView.loadUrl("file:///android_asset/index.html");',
      '    }',
      '',
      '    @Override',
      '    public void onBackPressed() {',
      '        if (webView != null && webView.canGoBack()) { webView.goBack(); return; }',
      '        super.onBackPressed();',
      '    }',
      '}',
      ''
    ].join('\n');

    var assetIndex = [
      '<!DOCTYPE html>',
      '<html lang="ko">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<title>' + safeName + '</title>',
      '<style>',
      '* { box-sizing: border-box; }',
      'body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px;',
      '  font-family: -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; color: #1b2033; text-align: center; padding: 24px;',
      '  background: linear-gradient(160deg, #eef3ff 0%, #fdf0f7 55%, #eefaf4 100%); }',
      'h1 { margin: 0; font-size: 24px; } p { margin: 0; color: #5c6480; font-size: 14px; }',
      '.card { background: #fff; border: 1px solid #e3e8f7; border-radius: 24px; padding: 26px 30px; box-shadow: 0 12px 32px rgba(70, 90, 170, .12); }',
      'button { margin-top: 12px; padding: 10px 18px; border-radius: 999px; border: 0; background: #3a4bb8; color: #fff; font-size: 15px; font-weight: 700; }',
      '</style>',
      '</head>',
      '<body>',
      '  <div class="card">',
      '    <h1>' + safeName + '</h1>',
      '    <p id="msg">' + escHtml(descText) + '</p>',
      '    <button id="btn" type="button">눌러 보기</button>',
      '  </div>',
      '<script>',
      '  var n = 0;',
      "  document.getElementById('btn').addEventListener('click', function () { n += 1; document.getElementById('msg').textContent = '눌러 본 횟수: ' + n; });",
      '</script>',
      '</body>',
      '</html>',
      ''
    ].join('\n');

    return [
      { path: 'README.md', content: readme },
      { path: '.gitignore', content: gitignore },
      { path: '.github/workflows/build-apk-drive.yml', content: workflow(name) },
      { path: 'settings.gradle.kts', content: settingsGradle },
      { path: 'build.gradle.kts', content: rootGradle },
      { path: 'gradle.properties', content: gradleProps },
      { path: 'app/build.gradle.kts', content: appGradle },
      { path: 'app/src/main/AndroidManifest.xml', content: manifestXml },
      { path: 'app/src/main/res/values/strings.xml', content: stringsXml },
      { path: 'app/src/main/java/' + pkgPath + '/MainActivity.java', content: mainJava },
      { path: 'app/src/main/assets/index.html', content: assetIndex }
    ];
  }

  function build(type, fullName, desc) {
    if (type === 'apk') return apk(fullName, desc);
    return pwa(fullName, desc);
  }

  global.CS = global.CS || {};
  global.CS.templates = { build: build, pwa: pwa, apk: apk, workflow: workflow, javaPackage: javaPackage };
})(window);
