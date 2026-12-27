/* Code Studio v1.2.0 — Venice 이미지 · 영상 미디어 클라이언트 (Private 모델만 · /models?type=image|video|inpaint 실측 목록 기반)
 * - 키는 호출할 때 넘겨받는 값만 쓴다 (localStorage의 Venice API 키). 어디에도 출력·저장하지 않는다.
 * - 이미지: POST /image/generate (JSON → {images:[base64]}), POST /image/edit (JSON → 원본 이미지 바이트)
 * - 영상: POST /video/quote (무료 견적) → POST /video/queue → POST /video/retrieve 폴링
 * - 영상 업로드: <video>+<canvas>로 핵심 프레임 4~8장 추출 → 비전 모델에 다중 이미지로 전송 */
(function (global) {
  'use strict';

  var DEFAULT_BASE = 'https://api.venice.ai/api/v1';

  /* 2026-12-27 GET /models?type=image 실측: privacy "private" 11개 전부 (Anonymized 44개는 제외)
   * pricing.generation.usd (해상도 티어 모델은 pricing.resolutions['1K'].usd) */
  var IMAGE_MODELS = [
    { id: 'chroma', name: 'Chroma', privacy: 'private', uncensored: true, badge: '무검열', priceUsd: 0.01, pricingNote: '$0.01/장', sizing: 'pixels', divisor: 8, promptLimit: 7500 },
    { id: 'wai-Illustrious', name: 'Anime (WAI)', privacy: 'private', uncensored: true, badge: '무검열 · 애니', priceUsd: 0.01, pricingNote: '$0.01/장', sizing: 'pixels', divisor: 16, promptLimit: 1500 },
    { id: 'lustify-v8', name: 'Lustify v8', privacy: 'private', uncensored: true, badge: '가장 무검열', priceUsd: 0.01, pricingNote: '$0.01/장', sizing: 'pixels', divisor: 8, promptLimit: 1500 },
    { id: 'lustify-v7', name: 'Lustify v7', privacy: 'private', uncensored: true, badge: '무검열', priceUsd: 0.01, pricingNote: '$0.01/장', sizing: 'pixels', divisor: 8, promptLimit: 1500 },
    { id: 'lustify-sdxl', name: 'Lustify SDXL', privacy: 'private', uncensored: true, badge: '무검열', priceUsd: 0.01, pricingNote: '$0.01/장', sizing: 'pixels', divisor: 8, promptLimit: 1500 },
    { id: 'z-image-turbo', name: 'Z-Image Turbo', privacy: 'private', uncensored: false, badge: '빠름', priceUsd: 0.01, pricingNote: '$0.01/장', sizing: 'pixels', divisor: 8, promptLimit: 7500 },
    { id: 'venice-sd35', name: 'Venice SD35', privacy: 'private', uncensored: false, badge: '기본 SD3.5', priceUsd: 0.01, pricingNote: '$0.01/장', sizing: 'pixels', divisor: 16, promptLimit: 1500 },
    { id: 'krea-2-turbo', name: 'Krea 2 Turbo', privacy: 'private', uncensored: true, badge: '무검열', priceUsd: 0.04, pricingNote: '$0.04 (1K)', sizing: 'aspect_res', aspectRatios: ['1:1', '5:4', '4:3', '3:2', '16:9', '21:9', '4:5', '3:4', '2:3', '9:16', '9:21'], resolutions: ['1K', '2K'], promptLimit: 5000 },
    { id: 'grok-imagine-image', name: 'Grok Imagine', privacy: 'private', uncensored: false, badge: '', priceUsd: 0.03, pricingNote: '$0.03 (1K)', sizing: 'aspect_res', aspectRatios: ['1:1', '4:3', '3:2', '16:9', '2:1', '19.5:9', '20:9', '3:4', '2:3', '9:16', '1:2', '9:19.5', '9:20'], resolutions: ['1K', '2K'], promptLimit: 7500 },
    { id: 'hunyuan-image-v3', name: 'Hunyuan Image 3.0', privacy: 'private', uncensored: true, badge: '무검열', priceUsd: 0.09, pricingNote: '$0.09/장', sizing: 'aspect', aspectRatios: ['1:1', '3:2', '16:9', '21:9', '9:16', '2:3', '3:4', '4:5'], promptLimit: 3000 },
    { id: 'grok-imagine-image-2-0', name: 'Grok Imagine 2.0', privacy: 'private', uncensored: false, badge: '', priceUsd: 0.07, pricingNote: '$0.07 (1K)', sizing: 'aspect_res', aspectRatios: ['1:1', '4:3', '3:2', '16:9', '2:1', '19.5:9', '20:9', '21:9', '5:2', '3:4', '2:3', '9:16', '1:2', '9:19.5', '9:20'], resolutions: ['1K', '2K'], promptLimit: 7500 }
  ];

  /* 2026-12-27 GET /models?type=inpaint 실측: privacy "private" 4개 (Anonymized 36개 제외) */
  var EDIT_MODELS = [
    { id: 'qwen-edit-uncensored', name: 'Qwen Edit Uncensored', privacy: 'private', uncensored: true, badge: '무검열', priceUsd: 0.04, pricingNote: '$0.04/편집', promptLimit: 1500 },
    { id: 'firered-image-edit', name: 'FireRed', privacy: 'private', uncensored: false, badge: '', priceUsd: 0.04, pricingNote: '$0.04/편집', promptLimit: 1500 },
    { id: 'grok-imagine-edit', name: 'Grok Imagine', privacy: 'private', uncensored: false, badge: '', priceUsd: 0.03, pricingNote: '$0.03/편집 (1K)', promptLimit: 7500 },
    { id: 'grok-imagine-image-2-0-edit', name: 'Grok Imagine 2.0', privacy: 'private', uncensored: false, badge: '', priceUsd: 0.07, pricingNote: '$0.07/편집 (1K)', promptLimit: 7500 }
  ];

  /* 2026-12-27 GET /models?type=video 실측(privacy private 23개) 중 텍스트→영상 / 이미지→영상 큐레이션.
   * priceUsd = POST /video/quote 실측값 (아래 durations[0] + resolutions[0] + aspectRatios[0] + audio 조건).
   * Anonymized 모델(pixverse-v7, muse-video-2, kling-v4-5-preview, seedance 등)은 제외. */
  var VIDEO_MODELS = [
    { id: 'longcat-distilled-text-to-video', name: 'Longcat Distilled', kind: 'text-to-video', privacy: 'private', uncensored: true, badge: '최저가 · 무검열', priceUsd: 0.09, priceLabel: '$0.09 / 5s · 720p', durations: ['5s', '10s', '15s', '20s', '30s'], resolutions: ['720p'], aspectRatios: ['16:9', '9:16', '1:1'], audio: false, promptLimit: 2500 },
    { id: 'longcat-distilled-image-to-video', name: 'Longcat Distilled', kind: 'image-to-video', privacy: 'private', uncensored: true, badge: '최저가 · 무검열', priceUsd: 0.09, priceLabel: '$0.09 / 5s · 720p', durations: ['5s', '10s', '15s', '20s', '30s'], resolutions: ['720p'], aspectRatios: [], audio: false, promptLimit: 2500 },
    { id: 'minimax-h3-max-turbo-text-to-video', name: 'MiniMax H3 Max Turbo', kind: 'text-to-video', privacy: 'private', uncensored: true, badge: '무검열 · 소리', priceUsd: 0.15, priceLabel: '$0.15 / 5s · 480P · audio', durations: ['5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s'], resolutions: ['480P', '768P', '1080P'], aspectRatios: ['16:9', '21:9', '4:3', '1:1', '3:4', '9:16'], audio: true, promptLimit: 10000 },
    { id: 'minimax-h3-max-turbo-image-to-video', name: 'MiniMax H3 Max Turbo', kind: 'image-to-video', privacy: 'private', uncensored: true, badge: '무검열 · 소리', priceUsd: 0.15, priceLabel: '$0.15 / 5s · 480P · audio', durations: ['5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s'], resolutions: ['480P', '768P', '1080P'], aspectRatios: [], audio: true, promptLimit: 10000 },
    { id: 'longcat-text-to-video', name: 'Longcat', kind: 'text-to-video', privacy: 'private', uncensored: true, badge: '무검열', priceUsd: 0.25, priceLabel: '$0.25 / 5s · 720p', durations: ['5s', '10s', '15s', '20s', '30s'], resolutions: ['720p'], aspectRatios: ['16:9', '9:16', '1:1'], audio: false, promptLimit: 2500 },
    { id: 'longcat-image-to-video', name: 'Longcat', kind: 'image-to-video', privacy: 'private', uncensored: true, badge: '무검열', priceUsd: 0.25, priceLabel: '$0.25 / 5s · 720p', durations: ['5s', '10s', '15s', '20s', '30s'], resolutions: ['720p'], aspectRatios: [], audio: false, promptLimit: 2500 },
    { id: 'minimax-h3-max-text-to-video', name: 'MiniMax H3 Max', kind: 'text-to-video', privacy: 'private', uncensored: true, badge: '무검열 · 소리 · 고품질', priceUsd: 0.30, priceLabel: '$0.30 / 5s · 480P · audio', durations: ['5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s'], resolutions: ['480P', '768P', '1080P'], aspectRatios: ['16:9', '21:9', '4:3', '1:1', '3:4', '9:16'], audio: true, promptLimit: 10000 },
    { id: 'minimax-h3-max-image-to-video', name: 'MiniMax H3 Max', kind: 'image-to-video', privacy: 'private', uncensored: true, badge: '무검열 · 소리 · 고품질', priceUsd: 0.30, priceLabel: '$0.30 / 5s · 480P · audio', durations: ['5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s'], resolutions: ['480P', '768P', '1080P'], aspectRatios: [], audio: true, promptLimit: 10000 },
    { id: 'grok-imagine-1-5-lite-text-to-video', name: 'Grok Imagine 1.5 Lite', kind: 'text-to-video', privacy: 'private', uncensored: false, badge: '가장 빠름', priceUsd: 0.02, priceLabel: '$0.02 / 1s · 480p', durations: ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s'], resolutions: ['480p', '720p', '1080p'], aspectRatios: ['16:9', '4:3', '3:2', '1:1', '2:3', '3:4', '9:16'], audio: true, promptLimit: 2500 },
    { id: 'grok-imagine-1-5-lite-image-to-video', name: 'Grok Imagine 1.5 Lite', kind: 'image-to-video', privacy: 'private', uncensored: false, badge: '가장 빠름', priceUsd: 0.04, priceLabel: '$0.04 / 1s · 480p', durations: ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s'], resolutions: ['480p', '720p', '1080p'], aspectRatios: [], audio: true, promptLimit: 2500 },
    { id: 'grok-imagine-1-5-text-to-video-private', name: 'Grok Imagine 1.5', kind: 'text-to-video', privacy: 'private', uncensored: false, badge: '', priceUsd: 0.09, priceLabel: '$0.09 / 1s · 480p', durations: ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s'], resolutions: ['480p', '720p', '1080p'], aspectRatios: ['16:9', '4:3', '3:2', '1:1', '2:3', '3:4', '9:16'], audio: true, promptLimit: 2500 },
    { id: 'grok-imagine-1-5-image-to-video-private', name: 'Grok Imagine 1.5', kind: 'image-to-video', privacy: 'private', uncensored: false, badge: '', priceUsd: 0.10, priceLabel: '$0.10 / 1s · 480p', durations: ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s'], resolutions: ['480p', '720p', '1080p'], aspectRatios: [], audio: true, promptLimit: 2500 },
    { id: 'ovi-image-to-video', name: 'Ovi', kind: 'image-to-video', privacy: 'private', uncensored: true, badge: '무검열 · 소리', priceUsd: 0.22, priceLabel: '$0.22 / 5s · audio', durations: ['5s'], resolutions: [], aspectRatios: [], audio: true, promptLimit: 2500 },
    { id: 'flux-3-max-text-to-video', name: 'Flux 3 Max', kind: 'text-to-video', privacy: 'private', uncensored: false, badge: '고품질 · 고가', priceUsd: 1.28, priceLabel: '$1.28 / 5s · 720p · audio', durations: ['5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s', '16s', '17s', '18s', '19s', '20s'], resolutions: ['720p', '1080p'], aspectRatios: ['auto', '21:9', '2:1', '16:9', '4:3', '1:1', '3:4', '9:16'], audio: true, promptLimit: 2500 },
    { id: 'flux-3-max-image-to-video', name: 'Flux 3 Max', kind: 'image-to-video', privacy: 'private', uncensored: false, badge: '고품질 · 고가', priceUsd: 1.28, priceLabel: '$1.28 / 5s · 720p · audio', durations: ['5s', '6s', '7s', '8s', '9s', '10s', '11s', '12s', '13s', '14s', '15s', '16s', '17s', '18s', '19s', '20s'], resolutions: ['720p', '1080p'], aspectRatios: ['auto', '21:9', '2:1', '16:9', '4:3', '1:1', '3:4', '9:16'], audio: true, promptLimit: 2500 }
  ];

  /* 픽셀 모델용 비율별 크기 (1280 이하, 16의 배수 → 8·16 나눗수 모두 만족) */
  var PIXEL_SIZES = {
    '1:1': [1024, 1024], '4:3': [1152, 864], '3:4': [864, 1152],
    '16:9': [1280, 720], '9:16': [720, 1280], '3:2': [1152, 768], '2:3': [768, 1152]
  };

  function baseOf(cfg) {
    var b = (cfg && cfg.base) ? String(cfg.base).trim() : '';
    return (b || DEFAULT_BASE).replace(/\/+$/, '');
  }

  function findModel(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return list[0];
  }

  function errFrom(res, data, text) {
    var msg = '';
    if (data && typeof data === 'object') msg = data.error || data.message || (data.details && JSON.stringify(data.details).slice(0, 200)) || '';
    if (!msg && text) msg = String(text).slice(0, 220);
    return 'Venice ' + res.status + ': ' + (msg || res.statusText);
  }

  function sniffMime(b64) {
    var head = String(b64 || '').slice(0, 8);
    if (head.indexOf('/9j/') === 0) return 'image/jpeg';
    if (head.indexOf('iVBOR') === 0) return 'image/png';
    if (head.indexOf('UklGR') === 0) return 'image/webp';
    return 'image/webp';
  }

  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('이미지를 변환하지 못했어요')); };
      fr.readAsDataURL(blob);
    });
  }

  function buildImageBody(m, args) {
    var body = { model: m.id, prompt: String(args.prompt || '').trim() };
    if (args.negative) body.negative_prompt = String(args.negative).trim();
    if (m.sizing === 'pixels') {
      var sz = PIXEL_SIZES[args.aspect] || PIXEL_SIZES['1:1'];
      body.width = sz[0]; body.height = sz[1];
    } else if (m.sizing === 'aspect') {
      body.aspect_ratio = args.aspect || (m.aspectRatios && m.aspectRatios[0]) || '1:1';
    } else {
      body.aspect_ratio = args.aspect || (m.aspectRatios && m.aspectRatios[0]) || '1:1';
      body.resolution = args.resolution || (m.resolutions && m.resolutions[0]) || '1K';
    }
    // safe_mode: false = 블러 해제 (기본), 토글 끄면 true로 블러
    body.safe_mode = args.safeModeOff ? false : true;
    return body;
  }

  async function generateImage(cfg, args) {
    args = args || {};
    var m = findModel(IMAGE_MODELS, args.model);
    if (!String(args.prompt || '').trim()) throw new Error('프롬프트를 입력해 주세요.');
    var body = buildImageBody(m, args);
    var res;
    try {
      res = await fetch(baseOf(cfg) + '/image/generate', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + (cfg.key || ''), 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
    } catch (e) { throw new Error('Venice 이미지 서버에 연결하지 못했어요.'); }
    var text = await res.text();
    var data = null; try { data = JSON.parse(text); } catch (e) {}
    if (!res.ok) throw new Error(errFrom(res, data, text));
    var images = (data && Array.isArray(data.images) ? data.images : []).map(function (b64) {
      return 'data:' + sniffMime(b64) + ';base64,' + b64;
    });
    if (!images.length) throw new Error('이미지를 받지 못했어요 (정책 거부로 생략됐을 수 있어요).');
    return { ok: true, model: m, request: body, images: images, id: (data && data.id) || '', timing: (data && data.timing) || null, priceUsd: m.priceUsd, contentPolicyDropped: (data && data.content_policy_violation_count) || 0 };
  }

  async function editImage(cfg, args) {
    args = args || {};
    var m = findModel(EDIT_MODELS, args.model);
    if (!String(args.prompt || '').trim()) throw new Error('수정 지시문을 입력해 주세요.');
    if (!args.imageDataUrl) throw new Error('편집할 사진 1장을 골라 주세요.');
    var body = { model: m.id, prompt: String(args.prompt).trim(), image: args.imageDataUrl, safe_mode: args.safeModeOff ? false : true };
    if (args.aspect && args.aspect !== 'auto') body.aspect_ratio = args.aspect;
    var res;
    try {
      res = await fetch(baseOf(cfg) + '/image/edit', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + (cfg.key || ''), 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
    } catch (e) { throw new Error('Venice 이미지 편집 서버에 연결하지 못했어요.'); }
    var ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      var text = await res.text(); var data = null; try { data = JSON.parse(text); } catch (e) {}
      throw new Error(errFrom(res, data, text));
    }
    if (ct.indexOf('application/json') !== -1) {
      var j = await res.json();
      if (j && j.error) throw new Error('Venice: ' + j.error);
      if (j && Array.isArray(j.images) && j.images.length) {
        return { ok: true, model: m, request: { model: m.id, prompt: body.prompt, safe_mode: body.safe_mode }, images: j.images.map(function (b64) { return 'data:' + sniffMime(b64) + ';base64,' + b64; }), blob: null, mime: 'image/png', priceUsd: m.priceUsd };
      }
      throw new Error('편집 결과를 받지 못했어요.');
    }
    var blob = await res.blob();
    var dataUrl = await blobToDataUrl(blob);
    return { ok: true, model: m, request: { model: m.id, prompt: body.prompt, safe_mode: body.safe_mode }, images: [dataUrl], blob: blob, mime: blob.type || 'image/png', priceUsd: m.priceUsd };
  }

  function buildVideoPayload(m, args) {
    var payload = { model: m.id, prompt: String(args.prompt || '').trim() };
    if (args.negative) payload.negative_prompt = String(args.negative).trim();
    payload.duration = args.duration || m.durations[0];
    if (m.resolutions && m.resolutions.length) payload.resolution = args.resolution || m.resolutions[0];
    if (m.aspectRatios && m.aspectRatios.length) payload.aspect_ratio = args.aspect || m.aspectRatios[0];
    if (m.audio) payload.audio = args.audio !== false;
    if (m.kind === 'image-to-video' && args.imageDataUrl) payload.image_url = args.imageDataUrl;
    return payload;
  }

  /* 무료 견적: POST /video/quote → {quote: USD} (키 없어도 됨, 있으면 같이 보냄) */
  async function quoteVideo(cfg, args) {
    var m = findModel(VIDEO_MODELS, args.model);
    var payload = buildVideoPayload(m, args);
    // quote는 가격 결정 필드만 (prompt/image_url은 빼도 되지만 보내도 무해)
    var q = { model: payload.model, duration: payload.duration };
    if (payload.resolution) q.resolution = payload.resolution;
    if (payload.aspect_ratio) q.aspect_ratio = payload.aspect_ratio;
    if (m.audio) q.audio = payload.audio;
    var headers = { 'Content-Type': 'application/json' };
    if (cfg.key) headers['Authorization'] = 'Bearer ' + cfg.key;
    var res;
    try {
      res = await fetch(baseOf(cfg) + '/video/quote', { method: 'POST', headers: headers, body: JSON.stringify(q) });
    } catch (e) { throw new Error('Venice 영상 견적 서버에 연결하지 못했어요.'); }
    var text = await res.text(); var data = null; try { data = JSON.parse(text); } catch (e) {}
    if (!res.ok) throw new Error(errFrom(res, data, text));
    var quote = Number(data && data.quote);
    if (!isFinite(quote)) throw new Error('견적을 받지 못했어요.');
    return { ok: true, model: m, quote: quote, request: q, payload: payload };
  }

  async function queueVideo(cfg, args) {
    var m = findModel(VIDEO_MODELS, args.model);
    if (!String(args.prompt || '').trim()) throw new Error('프롬프트를 입력해 주세요.');
    if (m.kind === 'image-to-video' && !args.imageDataUrl) throw new Error('이미지→영상 모델은 시작 이미지 1장이 필요해요.');
    var payload = buildVideoPayload(m, args);
    var res;
    try {
      res = await fetch(baseOf(cfg) + '/video/queue', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + (cfg.key || ''), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (e) { throw new Error('Venice 영상 서버에 연결하지 못했어요.'); }
    var text = await res.text(); var data = null; try { data = JSON.parse(text); } catch (e) {}
    if (!res.ok) throw new Error(errFrom(res, data, text));
    var queueId = data && (data.queue_id || data.id || data.queueId);
    if (!queueId) throw new Error('큐 ID를 받지 못했어요.');
    return { ok: true, model: m, payload: payload, queueId: queueId, downloadUrl: (data && data.download_url) || '', raw: data };
  }

  async function retrieveVideo(cfg, queueId) {
    var res;
    try {
      res = await fetch(baseOf(cfg) + '/video/retrieve', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + (cfg.key || ''), 'Content-Type': 'application/json' },
        body: JSON.stringify({ queue_id: queueId, delete_media_on_completion: false })
      });
    } catch (e) { throw new Error('Venice 영상 결과 서버에 연결하지 못했어요.'); }
    var ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      var t = await res.text(); var d = null; try { d = JSON.parse(t); } catch (e) {}
      var extra = d && typeof d.credits_refunded === 'boolean' ? (d.credits_refunded ? ' (크레딧 환불됨)' : ' (크레딧 환불 안 됨)') : '';
      throw new Error(errFrom(res, d, t) + extra);
    }
    if (ct.indexOf('video/') === 0) {
      var blob = await res.blob();
      return { done: true, blob: blob, mime: ct.split(';')[0] || 'video/mp4' };
    }
    var j = null;
    try { j = await res.json(); } catch (e) { throw new Error('영상 응답을 해석하지 못했어요.'); }
    var st = String(j.status || '').toUpperCase();
    if (st === 'PROCESSING' || st === 'IN_PROGRESS' || st === 'QUEUED' || st === 'PENDING') {
      return { done: false, status: st, avgMs: j.average_execution_time || 0, elapsedMs: j.execution_duration || 0 };
    }
    if (st === 'COMPLETED' || st === 'SUCCESS') {
      if (j.download_url) {
        try {
          var br = await fetch(j.download_url);
          if (br.ok) { var b2 = await br.blob(); return { done: true, blob: b2, mime: b2.type || 'video/mp4' }; }
        } catch (e) {}
      }
      if (j.url) return { done: true, url: j.url, blob: null, mime: 'video/mp4' };
      return { done: true, blob: null, url: '', mime: 'video/mp4' };
    }
    if (j.error || j.message) throw new Error('Venice 영상 실패: ' + (j.error || j.message));
    return { done: false, status: st || 'PROCESSING' };
  }

  /* ── 영상 업로드 → 핵심 프레임 4~8장 추출 (브라우저 <video> + <canvas>) ── */
  function seekVideo(video, t) {
    return new Promise(function (resolve) {
      var done = false;
      function fin() { if (done) return; done = true; video.removeEventListener('seeked', fin); resolve(); }
      video.addEventListener('seeked', fin);
      try { video.currentTime = t; } catch (e) { fin(); }
      setTimeout(fin, 2500);
    });
  }

  async function extractVideoFrames(file, count, maxSide) {
    count = Math.max(4, Math.min(8, count || 6));
    maxSide = maxSide || 960;
    var url = URL.createObjectURL(file);
    var video = document.createElement('video');
    video.preload = 'auto'; video.muted = true; video.playsInline = true; video.setAttribute('playsinline', '');
    video.src = url;
    try {
      await new Promise(function (resolve, reject) {
        var done = false;
        function ok() { if (!done) { done = true; resolve(); } }
        function bad() { if (!done) { done = true; reject(new Error('이 영상은 브라우저에서 디코딩할 수 없어요 (MP4는 H.264면 재생돼요)')); } }
        video.addEventListener('loadedmetadata', ok);
        video.addEventListener('loadeddata', ok);
        video.addEventListener('error', bad);
        setTimeout(ok, 8000); // 메타데이터가 늦게 오면 일단 진행 시도
      });
      var dur = video.duration;
      var finite = isFinite(dur) && dur > 0;
      if (!finite) dur = 1;
      var canvas = document.createElement('canvas');
      var frames = [];
      var W = video.videoWidth, H = video.videoHeight;
      function grab() {
        var w = video.videoWidth || W, h = video.videoHeight || H;
        if (!w || !h) return;
        var scale = Math.min(1, maxSide / Math.max(w, h));
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        frames.push({ dataUrl: canvas.toDataURL('image/jpeg', 0.82), width: canvas.width, height: canvas.height, t: Math.round(video.currentTime * 10) / 10 || 0 });
      }
      if (finite) {
        for (var i = 0; i < count; i++) {
          var t = dur * (0.03 + 0.94 * (i / Math.max(1, count - 1)));
          if (t >= dur) t = Math.max(0, dur - 0.05);
          await seekVideo(video, t);
          grab();
        }
      }
      // 재생형 WebM(MediaRecorder 등 duration=Infinity): 재생하면서 시간 간격으로 캡처
      if (!frames.length || !finite) {
        frames = [];
        try { video.currentTime = 0; } catch (e) {}
        try { await video.play(); } catch (e) {}
        var t0 = Date.now(), lastT = -1;
        var est = finite ? dur : 3;
        var endAt = Date.now() + 8000;
        while (frames.length < count && Date.now() < endAt && !video.ended) {
          await new Promise(function (r) { setTimeout(r, 50); });
          if (video.readyState < 2) continue;
          var cur = video.currentTime;
          if (cur === lastT) continue;
          var want = est * (0.03 + 0.94 * (frames.length / Math.max(1, count - 1)));
          if (cur >= want - 0.03 || video.ended) { grab(); lastT = cur; }
        }
        try { video.pause(); } catch (e) {}
      }
      if (!frames.length) throw new Error('영상에서 프레임을 뽑지 못했어요.');
      return { frames: frames, duration: finite ? dur : (frames.length ? Math.max(frames[frames.length - 1].t, 1) : 0), width: W, height: H };
    } finally {
      try { video.removeAttribute('src'); video.load(); } catch (e) {}
      URL.revokeObjectURL(url);
    }
  }

  global.CS = global.CS || {};
  global.CS.veniceMedia = {
    DEFAULT_BASE: DEFAULT_BASE,
    IMAGE_MODELS: IMAGE_MODELS,
    EDIT_MODELS: EDIT_MODELS,
    VIDEO_MODELS: VIDEO_MODELS,
    PIXEL_SIZES: PIXEL_SIZES,
    findImageModel: function (id) { return findModel(IMAGE_MODELS, id); },
    findEditModel: function (id) { return findModel(EDIT_MODELS, id); },
    findVideoModel: function (id) { return findModel(VIDEO_MODELS, id); },
    buildImageBody: buildImageBody,
    buildVideoPayload: buildVideoPayload,
    generateImage: generateImage,
    editImage: editImage,
    quoteVideo: quoteVideo,
    queueVideo: queueVideo,
    retrieveVideo: retrieveVideo,
    extractVideoFrames: extractVideoFrames
  };
})(window);
