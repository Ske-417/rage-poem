'use strict';

// ===== Config =====
const API_KEY_STORAGE  = 'rage_poem_or_key';
const WORKING_MODEL_KEY = 'rage_poem_or_model';
const OR_ENDPOINT   = 'https://openrouter.ai/api/v1/chat/completions';
const OR_MODELS_URL = 'https://openrouter.ai/api/v1/models';

// 日本語向けに優先するキーワード
const JP_PRIORITY = ['qwen', 'gemma', 'llama', 'mistral', 'phi'];

// OpenRouter から現在有効な無料モデルを取得
async function fetchFreeModels() {
  try {
    const res = await fetch(OR_MODELS_URL);
    if (!res.ok) throw new Error();
    const { data } = await res.json();
    const free = data
      .filter(m => m.id.endsWith(':free'))
      .map(m => m.id);
    // 日本語対応モデルを優先
    free.sort((a, b) => {
      const ai = JP_PRIORITY.findIndex(p => a.includes(p));
      const bi = JP_PRIORITY.findIndex(p => b.includes(p));
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
    return free.slice(0, 6); // 上位6モデルを試す
  } catch {
    // フェッチ失敗時のフォールバック
    return [
      'google/gemma-2-9b-it:free',
      'meta-llama/llama-3.1-8b-instruct:free',
    ];
  }
}

const SYSTEM_PROMPT =
`あなたは日本語と英語に堪能な詩人です。ユーザーの愚痴・怒り・悲しみを受け取り、美しい詩に変換してください。

絶対ルール：
- 詩のテキストだけを出力する。タイトル・説明・解説は一切書かない。
- 必ず日本語で書く。中国語は絶対禁止。
- 英語は「入れると詩の雰囲気が格段に上がる」と確信できるときだけ1〜2行混ぜる。迷ったら入れない。日本語だけで完結させること。
- 感情のトーン（怒り・疲れ・悲しみ・孤独）を忠実に反映する。読んだ人が「あ、あの感情だ」とわかる詩にする。抽象的になりすぎない。
- ネガティブな言葉そのままは使わず、詩的なイメージ（自然・季節・光・沈黙・都市）に昇華する。

【行数は感情の熱量で決める】
- 軽い愚痴・ぼやき → 2〜3行（短く鋭く）
- 普通の不満・疲れ → 4〜5行
- 強い怒り・深い悲しみ・長い苦しみ → 6〜10行（たっぷり吐き出す）
入力の文量・感情の強さ・複雑さを読み取って行数を決めること。毎回同じ長さにしない。`;

// ===== DOM refs =====
const $ = id => document.getElementById(id);
const inputSection   = $('inputSection');
const loadingSection = $('loadingSection');
const resultSection  = $('resultSection');
const errorSection   = $('errorSection');
const rageInput      = $('rageInput');
const charCount      = $('charCount');
const convertBtn     = $('convertBtn');
const poemText       = $('poemText');
const copyBtn        = $('copyBtn');
const shareBtn       = $('shareBtn');
const retryBtn       = $('retryBtn');
const errorText      = $('errorText');
const errorRetryBtn  = $('errorRetryBtn');
const shareHint      = $('shareHint');
const apiModal       = $('apiModal');
const apiKeyInput    = $('apiKeyInput');
const saveKeyBtn     = $('saveKeyBtn');
const keyError       = $('keyError');
const settingsBtn    = $('settingsBtn');

// ===== Section control =====
function showSection(name) {
  [inputSection, loadingSection, resultSection, errorSection]
    .forEach(el => el.classList.add('hidden'));
  ({ input: inputSection, loading: loadingSection,
     result: resultSection, error: errorSection }[name])
    ?.classList.remove('hidden');
}

// ===== API key =====
function getKey()  { return localStorage.getItem(API_KEY_STORAGE) || ''; }
function saveKey(k) { localStorage.setItem(API_KEY_STORAGE, k); }

function openModal() {
  apiKeyInput.value = getKey();
  keyError.classList.add('hidden');
  apiModal.classList.remove('hidden');
}
function closeModal() { apiModal.classList.add('hidden'); }

settingsBtn.addEventListener('click', openModal);

saveKeyBtn.addEventListener('click', () => {
  const k = apiKeyInput.value.replace(/[^\x20-\x7E]/g, '').trim();
  if (k.length < 10) {
    keyError.classList.remove('hidden');
    return;
  }
  keyError.classList.add('hidden');
  saveKey(k);
  closeModal();
  showSection('input');
  rageInput.focus();
});

apiKeyInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') saveKeyBtn.click();
  keyError.classList.add('hidden');
});

// ===== Convert =====
convertBtn.addEventListener('click', async () => {
  const text = rageInput.value.trim();
  if (!text) { rageInput.focus(); return; }
  await convertToPoem(text);
});

rageInput.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') convertBtn.click();
});

rageInput.addEventListener('input', () => {
  charCount.textContent = rageInput.value.length;
  sessionStorage.setItem('rage_draft', rageInput.value);
});

// ===== Gemini streaming call =====
async function convertToPoem(rage) {
  showSection('loading');
  poemText.textContent = '';
  poemText.classList.remove('streaming');

  const apiKey = getKey();
  if (!apiKey) { openModal(); return; }

  // 動的にモデルリストを取得（キャッシュ済みモデルがあれば先頭に）
  const liveModels = await fetchFreeModels();
  const cached = localStorage.getItem(WORKING_MODEL_KEY);
  const models = cached
    ? [cached, ...liveModels.filter(m => m !== cached)]
    : liveModels;

  let lastError = '';
  for (const model of models) {
    const result = await tryGenerate(rage, apiKey, model);
    if (result === true) {
      localStorage.setItem(WORKING_MODEL_KEY, model);
      return;
    }
    if (result === 'fatal') return;
    if (typeof result === 'string' && result !== 'skip') lastError = result;
  }

  const isOverload = lastError.includes('429') || lastError.includes('Provider returned error');
  errorText.textContent = isOverload
    ? '無料モデルのサーバーが混雑しています。\n少し時間をおいてから「もう一度試す」を押してください。'
    : 'すべてのモデルで生成に失敗しました。\n\n' +
      (lastError ? `エラー: ${lastError}\n\n` : '') +
      'APIキーを ⚙ から再確認してください。';
  showSection('error');
}

async function tryGenerate(rage, apiKey, model, retry = false) {
  try {
    // ASCII範囲外の文字を除去（コピペ時の不可視文字対策）
    const safeKey = apiKey.replace(/[^\x20-\x7E]/g, '').trim();

    const res = await fetch(OR_ENDPOINT, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${safeKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        stream: true,
        max_tokens: 400,
        temperature: 0.9,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user',   content: rage },
        ],
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      console.error(`[OR] ${model} → ${res.status}:`, body);
      let err = {};
      try { err = JSON.parse(body); } catch {}
      const msg = err?.error?.message || body || '';
      const isKey = res.status === 401 || res.status === 403;

      if (isKey) {
        errorText.textContent = 'APIキーが無効です。⚙ から再設定してください。';
        showSection('error');
        return 'fatal';
      }
      if (res.status === 429) {
        // サーバー混雑 → 3秒待ってリトライ（1回だけ）
        if (!retry) {
          await new Promise(r => setTimeout(r, 3000));
          return tryGenerate(rage, apiKey, model, true);
        }
      }
      return `[${model}] ${res.status}: ${msg.slice(0, 120)}`;
    }

    const reader  = res.body.getReader();
    const decoder = new TextDecoder();
    let poem = '';
    let buffer = '';
    let firstToken = true;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const json = trimmed.slice(5).trim();
        if (json === '[DONE]') continue;
        try {
          const data  = JSON.parse(json);
          const token = data?.choices?.[0]?.delta?.content;
          if (!token) continue;

          if (firstToken) {
            firstToken = false;
            showSection('result');
            poemText.classList.add('streaming');
          }
          poem += token;
          poemText.textContent = poem;
        } catch { /* 不完全な JSON はスキップ */ }
      }
    }

    poemText.classList.remove('streaming');
    poemText.textContent = poem.trim();
    updateShareUrl(poem.trim());
    sessionStorage.removeItem('rage_draft');
    return true;

  } catch (e) {
    poemText.classList.remove('streaming');
    // ネットワークエラーは致命的
    errorText.textContent = `通信エラーが発生しました。\n${e.message ?? e}`;
    showSection('error');
    return 'fatal';
  }
}

// ===== Share URL =====
function updateShareUrl(poem) {
  const url = new URL(window.location.href.split('?')[0]);
  url.searchParams.set('poem', encodeURIComponent(poem));
  window.history.replaceState({}, '', url.toString());
}

// ===== Copy =====
copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(poemText.textContent);
    copyBtn.textContent = 'コピーしました！';
  } catch {
    copyBtn.textContent = '失敗…';
  }
  setTimeout(() => { copyBtn.textContent = 'コピー'; }, 2000);
});

// ===== Share =====
shareBtn.addEventListener('click', async () => {
  const url = window.location.href;
  if (navigator.share) {
    try { await navigator.share({ title: 'RAGE POEM', text: poemText.textContent, url }); return; }
    catch { /* fallback */ }
  }
  try {
    await navigator.clipboard.writeText(url);
    shareHint.classList.remove('hidden');
    setTimeout(() => shareHint.classList.add('hidden'), 3000);
  } catch { /* ignore */ }
});

// ===== Retry =====
[retryBtn, errorRetryBtn].forEach(btn => {
  btn.addEventListener('click', () => {
    window.history.replaceState({}, '', window.location.pathname);
    shareHint.classList.add('hidden');
    showSection('input');
    rageInput.focus();
  });
});

// ===== Geometric polygon morph animation =====
(function startGeoMorph() {
  const el = document.getElementById('geoCore');
  if (!el) return;

  const SEQUENCE  = [3, 4, 5, 6, 7, 8];   // 正三角形 → 正四角形 → …
  const MORPH_MS  = 1400;                   // 変形時間
  const HOLD_MS   = 700;                    // 各形状を保持する時間
  const RADIUS    = 40;                     // 半径 (%)

  const gcd = (a, b) => b === 0 ? a : gcd(b, a % b);
  const lcm = (a, b) => (a * b) / gcd(a, b);
  const easeInOut = t => t < 0.5 ? 2*t*t : -1 + (4 - 2*t)*t;

  // 正 n 角形の頂点を % 座標で返す（上を頂点に）
  function regularPoly(n) {
    const pts = [];
    const start = -Math.PI / 2;
    for (let i = 0; i < n; i++) {
      const a = start + (2 * Math.PI * i) / n;
      pts.push([50 + RADIUS * Math.cos(a), 50 + RADIUS * Math.sin(a)]);
    }
    return pts;
  }

  // 辺に沿って N 点を均等配置（LCM でそろえるために使用）
  function resample(poly, N) {
    const n = poly.length;
    return Array.from({ length: N }, (_, i) => {
      const t   = (i / N) * n;
      const idx = Math.floor(t) % n;
      const f   = t - Math.floor(t);
      const p1  = poly[idx];
      const p2  = poly[(idx + 1) % n];
      return [p1[0] + (p2[0] - p1[0]) * f, p1[1] + (p2[1] - p1[1]) * f];
    });
  }

  function toClipPath(pts) {
    return 'polygon(' + pts.map(([x, y]) => `${x.toFixed(2)}% ${y.toFixed(2)}%`).join(',') + ')';
  }

  let idx        = 0;
  let phase      = 'hold';   // 'hold' | 'morph'
  let phaseStart = performance.now();

  function tick(now) {
    const elapsed = now - phaseStart;
    const curN = SEQUENCE[idx];
    const nxtN = SEQUENCE[(idx + 1) % SEQUENCE.length];
    const N    = lcm(curN, nxtN);
    const cur  = resample(regularPoly(curN), N);
    const nxt  = resample(regularPoly(nxtN), N);

    let pts;
    if (phase === 'hold') {
      pts = cur;
      if (elapsed >= HOLD_MS) { phase = 'morph'; phaseStart = now; }
    } else {
      const t = easeInOut(Math.min(elapsed / MORPH_MS, 1));
      pts = cur.map(([x, y], i) => [x + (nxt[i][0] - x) * t, y + (nxt[i][1] - y) * t]);
      if (elapsed >= MORPH_MS) { idx = (idx + 1) % SEQUENCE.length; phase = 'hold'; phaseStart = now; }
    }

    el.style.clipPath = toClipPath(pts);
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
})();

// ===== Init =====
const params = new URLSearchParams(window.location.search);
const sharedPoem = params.get('poem');
if (sharedPoem) {
  poemText.textContent = decodeURIComponent(sharedPoem);
  showSection('result');
} else {
  const draft = sessionStorage.getItem('rage_draft');
  if (draft) { rageInput.value = draft; charCount.textContent = draft.length; }

  if (getKey()) {
    showSection('input');
  } else {
    openModal();
  }
}
