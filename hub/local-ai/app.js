/* 로컬 AI — WebLLM 온디바이스 PWA (아이폰 Safari / WebGPU)
 * - 모델 가중치는 「모델 내려받기 & 시작」 버튼을 눌렀을 때만 내려받는다.
 * - 대화 기록·메모는 이 기기 localStorage에만 저장한다. (외부 전송 없음)
 */
const WEBLLM_URL = 'https://esm.run/@mlc-ai/web-llm';

const K = {
  chat: 'local-ai.chat.v1',
  preset: 'local-ai.preset.v1',
  model: 'local-ai.model.v1',
  memos: 'local-ai.memos.v1',
};

const MAX_STORED_MSGS = 60;
const HISTORY_FOR_LLM = 14; // 마지막 N개 메시지만 컨텍스트로 (작은 모델 보호)
const CONTEXT_WINDOW = 2048; // q4f16 기본 4096 → 4GB 폰 안전을 위해 절반
const MAX_NEW_TOKENS = 384;
const TEMPERATURE = 0.7;

/* WebLLM 0.2.89 prebuiltAppConfig·Hugging Face(mlc-ai) 실측 확인 모델 ID.
 * - 각 0.5B/1B/3B 모두 q4f16_1·q4f32_1 변형이 존재 → shader-f16 없으면 q4f32 자동 사용 */
const MODELS = [
  {
    key: 'lite',
    name: 'Qwen2.5 0.5B',
    tag: '초경량 · 추천 (안전)',
    badge: '추천',
    tone: 'ok',
    id16: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    id32: 'Qwen2.5-0.5B-Instruct-q4f32_1-MLC',
    size: '약 290MB',
    vram: '메모리 약 945MB',
    vram32: '메모리 약 1060MB',
    note: '4GB 폰에서도 안전 · 한국어 짧은 답변에 충분',
  },
  {
    key: 'std',
    name: 'Llama 3.2 1B',
    tag: '표준 (1B급)',
    badge: '메모리 주의',
    tone: 'warn',
    id16: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    id32: 'Llama-3.2-1B-Instruct-q4f32_1-MLC',
    size: '약 705MB',
    vram: '메모리 약 879MB',
    vram32: '메모리 약 1129MB',
    note: '답변 품질은 조금 더 낫지만 4GB 폰에선 버벅일 수 있어요',
  },
  {
    key: 'pro',
    name: 'Qwen2.5 3B',
    tag: '고성능 · Mac용',
    badge: 'M4 맥 권장 · 메모리 주의',
    tone: 'danger',
    id16: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    id32: 'Qwen2.5-3B-Instruct-q4f32_1-MLC',
    size: '약 1.75GB',
    vram: '메모리 약 2.5GB',
    vram32: '메모리 약 2.9GB',
    note: '4GB 아이폰에선 메모리 부족으로 탭이 꺼질 수 있어요',
  },
];

const PRESETS = {
  ko: {
    label: '한국어 짧게',
    prompt:
      '너는 아이폰 안에서 로컬로 실행되는 작은 AI 비서다. 항상 한국어로, 2~3문장 이내로 짧고 분명하게 답한다. 확실하지 않으면 모른다고 짧게 말한다. 마크다운 표는 쓰지 않는다.',
  },
  code: {
    label: '코딩 도움',
    prompt:
      '너는 학생 개발자를 돕는 코딩 도우미다. 한국어로 짧게 설명하고, 코드는 코드블록으로 간결하게 보여준다. 모르는 API는 지어내지 말고 모른다고 말한다.',
  },
  en: {
    label: '영어 회화',
    prompt:
      'You are a friendly English conversation partner for a Korean beginner. Reply in short, simple English (2-3 sentences) and ask one easy follow-up question. If the Korean user makes a big mistake, add one short Korean correction note at the end.',
  },
};

const TOOL_RULES = `
내장 도구가 꼭 필요한 질문이면 답을 지어내지 말고, 설명 없이 아래 JSON 한 줄만 출력해라.
{"tool":"calc","input":"12*(7+5)"}
{"tool":"now","input":""}
{"tool":"memo","input":"save:우유 사기"}
{"tool":"memo","input":"list"}
도구가 필요 없으면 JSON 없이 그냥 한국어로 바로 답해라.`;

/* ───────────────────────── 유틸 ───────────────────────── */
const $ = (id) => document.getElementById(id);

const el = {};

function lsGet(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function lsSet(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {
    /* 저장 공간 부족·사생활 모드: 조용히 무시 */
  }
}

/* ───────────────────────── 조용한 오류 처리 ─────────────────────────
 * iPhone Safari에서 잡히지 않은 error/unhandledrejection이 터져도
 * 지저분한 빨간 스택을 띄우지 않고 헤더의 「안내」 배지로만 조용히 알린다. */
let softCount = 0;
let softLast = '';
function noteSoft(msg) {
  softCount += 1;
  softLast = msg || '잠시 문제가 생겼어요. 다시 시도해 주세요.';
  try {
    const b = $('soft-badge');
    if (b) {
      b.textContent = '안내 ' + softCount;
      b.classList.remove('hidden');
    }
  } catch (_) {}
}
function debugLog(where, err) {
  try {
    console.debug('[local-ai]', where || '', err);
  } catch (_) {}
}
function quietError(err, where) {
  try {
    noteSoft(friendlyError(err));
    debugLog(where, err);
  } catch (_) {}
}
window.addEventListener('error', (ev) => {
  quietError((ev && (ev.error || ev.message)) || 'error', 'window.error');
});
window.addEventListener('unhandledrejection', (ev) => {
  try {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
  } catch (_) {}
  quietError(ev && ev.reason, 'unhandledrejection');
});

function uid() {
  try {
    if (crypto && crypto.randomUUID) return crypto.randomUUID();
  } catch (_) {}
  return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMd(src) {
  const blocks = [];
  let s = escapeHtml(src);
  s = s.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_, _lang, code) => {
    blocks.push('<pre><code>' + code.replace(/\n$/, '') + '</code></pre>');
    return '\u0000B' + (blocks.length - 1) + '\u0000';
  });
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/^#{1,4}\s*(.+)$/gm, '<strong>$1</strong>');
  s = s.replace(/\n/g, '<br>');
  s = s.replace(/\u0000B(\d+)\u0000/g, (_, i) => blocks[Number(i)]);
  return s;
}

function shortAt(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function kstNow() {
  const now = new Date();
  const date = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(now);
  const time = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(now);
  return { date, time, full: date + ' ' + time + ' (KST)' };
}

/* ───────────────────────── 계산기 (안전 파서, eval 금지) ───────────────────────── */
function normalizeExpr(raw) {
  let s = String(raw || '').trim();
  s = s
    .replace(/^(?:계산(?:해줘|해|기)?|암산)\s*[:：]?\s*/, '')
    .replace(/\s*(?:계산해줘|계산해|계산)\s*$/, '')
    .trim();
  s = s
    .replace(/곱하기/g, '*')
    .replace(/더하기/g, '+')
    .replace(/빼기/g, '-')
    .replace(/나누기/g, '/')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-');
  s = s.replace(/(\d+(?:\.\d+)?)\s*의\s*(\d+)\s*제곱/g, '$1^$2');
  // "12 곱하기 8은?" 같은 말끝(조사·문장부호) 정리
  s = s
    .replace(/[\s?？!！.~]+$/g, '')
    .replace(/(?:은|는|이|가|요)$/g, '')
    .replace(/[\s?？!！.~]+$/g, '')
    .trim();
  s = s.replace(/\s+/g, ' ').trim();

  if (!s) throw new Error('수식이 비어 있어요');
  if (!/\d/.test(s)) throw new Error('숫자가 없어요');
  if (!/[+\-*/^%]/.test(s)) throw new Error('연산자가 없어요');
  if (!/^[\d\s+\-*/^().,%]+$/.test(s)) throw new Error('숫자와 연산자(+ - * / ^ % ( ))만 계산할 수 있어요');

  const display = s
    .replace(/\*/g, ' × ')
    .replace(/\//g, ' ÷ ')
    .replace(/\+/g, ' + ')
    .replace(/-/g, ' − ')
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();
  return { expr: s, display };
}

function evalExpr(src) {
  const s = String(src);
  let i = 0;
  const peek = () => {
    while (s[i] === ' ') i++;
    return s[i];
  };
  function parseNum() {
    const c = peek();
    if (c === '(') {
      i++;
      const v = parseExpr();
      if (peek() === ')') i++;
      else throw new Error('괄호가 닫히지 않았어요');
      return v;
    }
    if (c === '-') {
      i++;
      return -parseNum();
    }
    if (c === '+') {
      i++;
      return parseNum();
    }
    const st = i;
    while (i < s.length && /[\d.]/.test(s[i])) i++;
    if (st === i) throw new Error('수식 모양이 올바르지 않아요');
    const v = Number(s.slice(st, i));
    if (!isFinite(v)) throw new Error('숫자를 읽을 수 없어요');
    return v;
  }
  function parsePow() {
    const base = parseNum();
    if (peek() === '^') {
      i++;
      const exp = parsePow();
      return Math.pow(base, exp);
    }
    return base;
  }
  function parseTerm() {
    let v = parsePow();
    for (;;) {
      const c = peek();
      if (c === '*' || c === '/' || c === '%') {
        i++;
        const r = parsePow();
        if (c === '*') v *= r;
        else if (c === '/') {
          if (r === 0) throw new Error('0으로 나눌 수 없어요');
          v /= r;
        } else {
          if (r === 0) throw new Error('0으로 나머지를 구할 수 없어요');
          v %= r;
        }
      } else return v;
    }
  }
  function parseExpr() {
    let v = parseTerm();
    for (;;) {
      const c = peek();
      if (c === '+' || c === '-') {
        i++;
        const r = parseTerm();
        v = c === '+' ? v + r : v - r;
      } else return v;
    }
  }
  const out = parseExpr();
  if (i < s.length && peek() !== undefined) throw new Error('수식 뒤에 해석할 수 없는 부분이 있어요');
  return out;
}

function fmtNum(v) {
  if (!isFinite(v)) throw new Error('결과가 너무 크거나 0으로 나눴어요');
  const r = Math.round(v * 1e10) / 1e10;
  if (Math.abs(r) >= 1e15) return r.toExponential(6);
  return String(r === 0 ? 0 : r);
}

/* ───────────────────────── 내장 도구 3종: calc · now · memo ───────────────────────── */
function toolCalc(raw) {
  const input = String(raw == null ? '' : raw).trim();
  try {
    const { expr, display } = normalizeExpr(input);
    const v = evalExpr(expr);
    return { tool: 'calc', title: '계산', input, result: display + ' = ' + fmtNum(v) };
  } catch (err) {
    return { tool: 'calc', title: '계산', input, result: '오류: ' + (err && err.message ? err.message : '계산할 수 없는 수식이에요') };
  }
}

function toolNow() {
  const n = kstNow();
  return { tool: 'now', title: '현재 시간', input: '', result: n.full + ' · Asia/Seoul' };
}

function addMemo(text) {
  const t = String(text == null ? '' : text).trim().slice(0, 300);
  if (!t) return null;
  const item = { id: uid(), text: t, at: Date.now() };
  memos.push(item);
  if (memos.length > 50) memos = memos.slice(-50);
  saveMemos();
  return item;
}

function toolMemoSave(text) {
  const item = addMemo(text);
  if (!item) return { tool: 'memo', title: '메모', input: '', result: '저장할 내용이 비어 있어요. 예) 메모: 수학 숙제' };
  return { tool: 'memo', title: '메모 저장', input: item.text, result: '저장했어요 (총 ' + memos.length + '개): "' + item.text + '"' };
}

function toolMemoList() {
  if (!memos.length) {
    return { tool: 'memo', title: '메모 목록', input: '', result: '저장된 메모가 없어요. "메모: 내용"처럼 보내면 저장돼요.' };
  }
  const shown = memos.slice(-10);
  const startNo = memos.length - shown.length + 1;
  const lines = shown.map((m, idx) => startNo + idx + '. ' + m.text + '  (' + shortAt(m.at) + ')');
  return { tool: 'memo', title: '메모 목록 (' + memos.length + '개)', input: '', result: lines.join('\n') };
}

function toolMemoClear() {
  const n = memos.length;
  memos = [];
  saveMemos();
  return { tool: 'memo', title: '메모 전체 삭제', input: '', result: n ? '메모 ' + n + '개를 모두 삭제했어요.' : '삭제할 메모가 없어요.' };
}

function toolMemoDeleteLast() {
  if (!memos.length) return { tool: 'memo', title: '메모 삭제', input: '', result: '삭제할 메모가 없어요.' };
  const m = memos.pop();
  saveMemos();
  return { tool: 'memo', title: '메모 삭제', input: m.text, result: '마지막 메모를 삭제했어요: "' + m.text + '" (남은 ' + memos.length + '개)' };
}

function saveMemos() {
  lsSet(K.memos, memos);
  const badge = $('memo-count');
  if (badge) {
    badge.textContent = String(memos.length);
    badge.classList.toggle('hidden', memos.length === 0);
  }
}

/** 모델 없이도 바로 처리되는 결정적 도구 라우팅. 걸리면 도구 결과 객체, 아니면 null. */
function routeTool(raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (!t) return null;

  // 1) 메모 (먼저: "메모: 3+4" 같은 내용 보호)
  if (/메모\s*(?:전부|모두|다)\s*(?:지워|삭제|비워|초기화)|^메모\s*초기화/.test(t)) return toolMemoClear();
  if (/(?:마지막|최근)\s*메모\s*(?:지워|삭제)|^메모\s*(?:지워|삭제)(?:줘)?[.!]?$/.test(t)) return toolMemoDeleteLast();
  if (
    /^(?:내\s*)?메모\s*(?:들)?\s*(?:보여|보여줘|목록|리스트|뭐|뭐야|확인|있어|알려)|^메모$|저장된\s*메모|메모\s*(?:목록|리스트)\s*(?:보여|보여줘)?/.test(t)
  ) {
    return toolMemoList();
  }
  let m;
  if ((m = t.match(/메모\s*[:：]\s*(.+)$/))) return toolMemoSave(m[1]);
  if ((m = t.match(/^(?:메모해줘|메모해|메모\s*저장(?:해줘|해)?|기억해줘|기억해)\s*[:：]?\s+(.+)$/))) return toolMemoSave(m[1]);
  if ((m = t.match(/^메모\s+(.+)$/))) return toolMemoSave(m[1]);

  // 2) 현재 날짜/시간
  if (
    /(?:지금|현재)\s*(?:몇\s*시|시간|시각)|오늘\s*(?:날짜|며칠|무슨\s*요일|요일)|^무슨\s*요일|(?:현재|지금)\s*날짜|오늘\s*몇\s*일/.test(t)
  ) {
    return toolNow();
  }

  // 3) 계산기
  if ((m = t.match(/^(?:계산(?:해줘|해|기)?|암산)\s*[:：]?\s*(.+)$/))) return toolCalc(m[1]);
  if ((m = t.match(/^(.+?)\s*(?:계산해줘|계산해|계산)[.!]?$/))) return toolCalc(m[1]);

  const asExpr = t
    .replace(/곱하기/g, '*')
    .replace(/더하기/g, '+')
    .replace(/빼기/g, '-')
    .replace(/나누기/g, '/')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-');
  if (/^[\d\s+\-*/^().,%]+$/.test(asExpr) && /\d/.test(asExpr) && /[+\-*/^%]/.test(asExpr)) return toolCalc(t);

  return null;
}

/** 모델이 뱉은 JSON 도구 호출 실행 */
function executeToolCall(call) {
  const input = String(call && call.input != null ? call.input : '').trim();
  if (call.tool === 'calc') return toolCalc(input);
  if (call.tool === 'now') return toolNow();
  if (call.tool === 'memo') {
    const s = input;
    if (!s || /^(list|목록|보여|확인)/i.test(s)) return toolMemoList();
    if (/^(clear|all|전체|모두|다\s*삭제)/i.test(s)) return toolMemoClear();
    if (/^(delete_last|last|마지막)/i.test(s)) return toolMemoDeleteLast();
    const m = s.match(/^save\s*[:：]\s*(.+)$/i);
    if (m) return toolMemoSave(m[1]);
    return toolMemoSave(s.replace(/^저장\s*[:：]?\s*/, ''));
  }
  return { tool: 'memo', title: '도구', input, result: '알 수 없는 도구예요.' };
}

function parseToolCall(text) {
  if (!text) return null;
  const cleaned = String(text).replace(/```(?:json)?/gi, '').trim();
  const candidates = cleaned.match(/\{[\s\S]*?\}/g) || [];
  for (const c of candidates) {
    try {
      const o = JSON.parse(c);
      if (o && typeof o === 'object' && ['calc', 'now', 'memo'].includes(o.tool)) {
        return { tool: o.tool, input: String(o.input == null ? '' : o.input) };
      }
    } catch (_) {
      /* JSON이 아니면 다음 후보 */
    }
  }
  return null;
}

/* ───────────────────────── 상태 ───────────────────────── */
let messages = [];
let memos = [];
const state = {
  diag: { gpu: false, f16: false, checked: false, gpuName: '' },
  selected: 'lite',
  preset: 'ko',
  webllm: null,
  engine: null,
  engineLabel: '',
  loading: false,
  ready: false,
  busy: false,
  stopping: false,
  panel: null,
};

function currentModel() {
  return MODELS.find((m) => m.key === state.selected) || MODELS[0];
}
function resolveModelId(model) {
  return state.diag.f16 ? model.id16 : model.id32;
}

/* ───────────────────────── 시트(모델 선택·도구) ───────────────────────── */
function openSheet(id) {
  closeSheets();
  const s = $(id);
  if (!s) return;
  s.classList.add('show');
  s.setAttribute('aria-hidden', 'false');
  const bd = $('backdrop');
  if (bd) bd.classList.add('show');
}
function closeSheets() {
  ['sheet', 'tools-sheet'].forEach((id) => {
    const s = $(id);
    if (s) {
      s.classList.remove('show');
      s.setAttribute('aria-hidden', 'true');
    }
  });
  const bd = $('backdrop');
  if (bd) bd.classList.remove('show');
}

/* ───────────────────────── 헤더·시작 버튼 상태 ───────────────────────── */
function syncHeader() {
  const dot = $('model-dot');
  const name = $('model-btn-name');
  if (name) name.textContent = currentModel().name;
  if (!dot) return;
  let cls = '';
  if (state.diag.checked && !state.diag.gpu) cls = 'bad';
  else if (state.loading) cls = 'load';
  else if (state.ready) cls = 'ok';
  dot.className = 'dot' + (cls ? ' ' + cls : '');
}

function syncStart() {
  const btn = $('start-btn');
  const sb = $('sheet-start');
  const em = $('e-model');
  const m = currentModel();
  if (em) {
    em.textContent = m.name + ' · 다운로드 ' + m.size + ' · 한 번만 받아요';
    em.classList.toggle('hidden', state.ready);
  }
  if (btn) {
    if (!state.diag.checked) {
      btn.disabled = true;
      btn.textContent = '확인 중…';
    } else if (!state.diag.gpu) {
      btn.disabled = true;
      btn.textContent = 'WebGPU를 쓸 수 없어요';
    } else if (state.loading) {
      btn.disabled = true;
      btn.textContent = '불러오는 중…';
    } else {
      btn.disabled = false;
      btn.textContent = '모델 시작';
    }
    btn.classList.toggle('hidden', state.loading || state.ready);
  }
  if (sb) {
    sb.classList.toggle('hidden', state.ready);
    sb.disabled = !state.diag.checked || !state.diag.gpu || state.loading || state.ready;
    sb.textContent = !state.diag.checked
      ? '확인 중…'
      : !state.diag.gpu
      ? 'WebGPU를 쓸 수 없어요'
      : state.loading
      ? '불러오는 중…'
      : '이 모델로 시작';
  }
  syncHeader();
}

/* ───────────────────────── 진단 ───────────────────────── */
async function diagnose() {
  const setSoft = (txt) => {
    const s = $('e-soft');
    if (!s) return;
    s.textContent = txt || '';
    s.classList.toggle('hidden', !txt);
  };
  const unsupported = (helpMain, soft) => {
    state.diag = { gpu: false, f16: false, checked: true, gpuName: '' };
    renderDiag();
    renderModels();
    setSoft(soft || '');
    const help = $('webgpu-help');
    if (help && helpMain && help.querySelector('.help-guide')) {
      help.querySelector('.help-guide').innerHTML = helpMain;
    }
    if (help) help.classList.remove('hidden');
    syncStart();
  };

  if (!('gpu' in navigator) || !navigator.gpu) {
    unsupported(null, '이 브라우저는 WebGPU가 없어 모델을 못 켜요. 계산·시간·메모 도구는 바로 쓸 수 있어요.');
    return;
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      unsupported(
        'WebGPU는 있지만 <b>GPU를 잡지 못했어요.</b> Safari를 완전히 종료했다가 다시 열거나 iOS를 최신으로 올려 보세요.',
        'GPU를 잡지 못했어요. Safari를 껐다가 다시 열어 보세요.'
      );
      return;
    }
    const f16 = !!(adapter.features && typeof adapter.features.has === 'function' && adapter.features.has('shader-f16'));
    let gpuName = '';
    try {
      if (adapter.info) gpuName = [adapter.info.vendor, adapter.info.architecture].filter(Boolean).join(' ');
    } catch (_) {}
    state.diag = { gpu: true, f16, checked: true, gpuName };
    renderDiag();
    renderModels();
    setSoft('');
    const help = $('webgpu-help');
    if (help) help.classList.add('hidden');
    syncStart();
  } catch (err) {
    unsupported(null, 'WebGPU를 확인하는 중 문제가 생겼어요. Safari를 다시 열어 보세요.');
    debugLog('diagnose', err);
  }
}

function renderDiag() {
  const g = $('badge-gpu');
  const f = $('badge-f16');
  const mem = $('badge-mem');
  if (!g || !f || !mem || !state.diag.checked) return;

  if (state.diag.gpu) {
    g.textContent = 'WebGPU ✓' + (state.diag.gpuName ? ' · ' + state.diag.gpuName : '');
    g.className = 'badge ok';
    if (state.diag.f16) {
      f.textContent = 'shader-f16 ✓ · q4f16';
      f.className = 'badge ok';
    } else {
      f.textContent = 'shader-f16 ✗ · q4f32 자동';
      f.className = 'badge warn';
    }
  } else {
    g.textContent = 'WebGPU ✗';
    g.className = 'badge bad';
    f.textContent = 'shader-f16 —';
    f.className = 'badge';
  }

  let dm = 0;
  try {
    dm = Number(navigator.deviceMemory) || 0;
  } catch (_) {}
  if (dm) {
    mem.textContent = dm <= 4 ? 'RAM ' + dm + 'GB · 초경량(0.5B) 권장' : 'RAM ' + dm + 'GB · 표준(1B)까지 OK';
    mem.className = 'badge ' + (dm <= 4 ? 'warn' : 'ok');
  } else {
    mem.textContent = 'RAM 4GB 기준 · 초경량(0.5B) 권장';
    mem.className = 'badge warn';
  }
}

/* ───────────────────────── 모델 선택 UI ───────────────────────── */
function renderModels() {
  const box = $('models');
  if (!box) return;
  box.innerHTML = '';
  MODELS.forEach((m) => {
    const label = document.createElement('label');
    label.className = 'model' + (m.key === state.selected ? ' sel' : '');
    label.dataset.key = m.key;
    const variant = state.diag.checked && !state.diag.f16 ? 'q4f32' : 'q4f16';
    const vramTxt = variant === 'q4f32' && m.vram32 ? m.vram32 : m.vram;
    label.innerHTML =
      '<input type="radio" name="model" value="' + m.key + '"' + (m.key === state.selected ? ' checked' : '') + '>' +
      '<div class="m-top"><span class="m-name">' + escapeHtml(m.name) + '</span>' +
      '<span class="m-tag">' + escapeHtml(m.tag) + '</span>' +
      '<span class="m-badge ' + m.tone + '">' + escapeHtml(m.badge) + '</span></div>' +
      '<div class="m-meta">다운로드 ' + escapeHtml(m.size) + ' · ' + escapeHtml(vramTxt) + ' · 이 기기: ' + variant + '</div>' +
      '<div class="m-note">' + escapeHtml(m.note) + '</div>';
    label.addEventListener('click', () => selectModel(m.key));
    box.append(label);
  });
}

function selectModel(key) {
  if (state.loading || state.ready || state.busy) return;
  if (!MODELS.some((m) => m.key === key)) return;
  state.selected = key;
  lsSet(K.model, key);
  renderModels();
  syncStart();
}

/* ───────────────────────── 모델 로딩 ───────────────────────── */
function setProgress(progress, stage, raw) {
  const p = Math.max(0, Math.min(1, Number(progress) || 0));
  const pct = Math.round(p * 100);
  const fill = $('bar-fill');
  if (fill) fill.style.width = pct + '%';
  const pctEl = $('progress-pct');
  if (pctEl) pctEl.textContent = pct + '%';
  const t = $('progress-text');
  if (t) t.textContent = stage;
  const r = $('progress-raw');
  if (r) r.textContent = raw || '';
  if (state.loading && pct < 100) {
    const name = $('model-btn-name');
    if (name) name.textContent = '불러오는 중 ' + pct + '%';
  }
}

function onProgress(r, model) {
  const p = Math.max(0, Math.min(1, Number(r && r.progress) || 0));
  const t = String((r && r.text) || '');
  let stage = '모델 준비 중';
  if (/fetch/i.test(t)) stage = '모델 내려받는 중 (' + model.size + ')';
  else if (/load/i.test(t)) stage = '기기에 불러오는 중';
  else if (/finish|done|complete/i.test(t)) stage = '마무리 중';
  setProgress(p, stage, t);
}

function friendlyError(err) {
  const msg = String((err && err.message) || err || '');
  if (/out of memory|device lost|OOM|createBuffer|GPUMemory|exceeds|GPUDevice/i.test(msg)) {
    return '메모리가 부족해 GPU가 멈췄어요. 다른 앱을 닫고 더 가벼운 0.5B 모델로 다시 시도해 주세요.';
  }
  if (/quota|QuotaExceeded/i.test(msg)) {
    return '기기 저장 공간이 부족해 모델을 저장하지 못했어요. Safari 저장 공간을 조금 비우거나 0.5B 모델을 골라 주세요.';
  }
  if (/indexeddb|idb|open db|idbfactory|database/i.test(msg)) {
    return '기기 저장소(IndexedDB)를 열지 못했어요. 시크릿 모드가 아닌지 확인하고 Safari를 다시 열어 주세요.';
  }
  if (/cache/i.test(msg) && /fail|error|open|storage|put|add/i.test(msg)) {
    return '오프라인 캐시를 쓰지 못했어요. Safari 저장 공간을 확인한 뒤 다시 시도해 주세요.';
  }
  if (/not supported|WebGPU|requestAdapter|navigator\.gpu/i.test(msg)) {
    return '이 브라우저는 WebGPU를 지원하지 않아요. Safari 기능 플래그에서 WebGPU를 켜 주세요.';
  }
  if (/Failed to fetch|network|dynamically imported|import|Load failed|fetch|ERR_|CORS/i.test(msg)) {
    return '모델 파일을 내려받지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.';
  }
  if (/context_window|chatOpts|chat config|override|ChatConfig/i.test(msg)) {
    return '이 기기의 메모리 설정을 맞추지 못했어요. 더 가벼운 0.5B 모델로 다시 시도해 주세요.';
  }
  if (/model_id|모델 ID|MLC/i.test(msg)) {
    return '이 모델을 불러오지 못했어요. 페이지를 새로고침한 뒤 다시 시도해 주세요.';
  }
  if (/interrupt|abort/i.test(msg)) return '답변을 멈췄어요.';
  return '잠시 문제가 생겼어요. 다시 시도해 주세요.';
}

async function startModel() {
  if (state.loading || state.ready) return;
  if (!state.diag.checked) return;
  if (!state.diag.gpu) {
    openSheet('sheet');
    return;
  }
  state.loading = true;
  const eb = $('error-box');
  if (eb) eb.classList.add('hidden');
  const prog = $('progress');
  if (prog) prog.classList.remove('hidden');
  setProgress(0, '준비 중', '웹 모듈 불러오는 중…');
  syncStart();

  const model = currentModel();
  try {
    if (!state.webllm) state.webllm = await import(WEBLLM_URL);
    const wl = state.webllm;
    const modelId = resolveModelId(model);
    const list = (wl.prebuiltAppConfig && wl.prebuiltAppConfig.model_list) || [];
    const found = list.find((x) => x.model_id === modelId);
    if (!found) throw new Error('model_id not found: ' + modelId);

    setProgress(0.01, '모델 내려받는 중 (' + model.size + ')', modelId);
    const initProgressCallback = (r) => onProgress(r, model);
    let engine;
    try {
      engine = await wl.CreateMLCEngine(
        modelId,
        { appConfig: wl.prebuiltAppConfig, initProgressCallback },
        { context_window_size: CONTEXT_WINDOW }
      );
    } catch (ctxErr) {
      const m = String((ctxErr && ctxErr.message) || '');
      if (/context_window|chatOpts|chat config|override|ChatConfig/i.test(m)) {
        // context_window_size 옵션이 안 먹으면 기본값으로 한 번 더 시도
        debugLog('context_window fallback', ctxErr);
        engine = await wl.CreateMLCEngine(modelId, { appConfig: wl.prebuiltAppConfig, initProgressCallback });
      } else {
        throw ctxErr;
      }
    }

    state.engine = engine;
    state.engineLabel = model.name + ' · ' + (state.diag.f16 ? 'q4f16' : 'q4f32');
    state.loading = false;
    state.ready = true;
    setProgress(1, '마무리 중', '');
    if (prog) prog.classList.add('hidden');
    enterReady(model);
  } catch (err) {
    state.loading = false;
    if (prog) prog.classList.add('hidden');
    const msg = friendlyError(err);
    showError(msg);
    // 대화가 이미 떠 있어 빈 화면이 숨겨져 있을 땐 채팅 안에 1줄 안내 + 다시 시도
    if (messages.length) {
      messages = messages.filter((m) => !(m.role === 'notice' && m.action === 'start-retry'));
      pushMessage({ role: 'notice', content: '모델을 시작하지 못했어요. ' + msg, action: 'start-retry' });
      renderChat();
    }
    debugLog('startModel', err);
    syncStart();
  }
}

function showError(msg) {
  const box = $('error-box');
  const m = $('err-msg');
  if (m) m.textContent = msg;
  else if (box) box.textContent = msg;
  if (box) box.classList.remove('hidden');
}

function enterReady(model) {
  const variant = state.diag.f16 ? 'q4f16' : 'q4f32';
  if (messages.some((m) => m.role === 'notice' && m.action === 'start-retry')) {
    messages = messages.filter((m) => !(m.role === 'notice' && m.action === 'start-retry'));
    lsSet(K.chat, messages);
    renderChat();
  }
  const bar = $('readybar');
  if (bar) bar.classList.remove('hidden');
  const rb = $('rb-model');
  if (rb) rb.textContent = model.name;
  const rm = $('rb-meta');
  if (rm) rm.textContent = ' · ' + variant + ' 실행 중 · 다운로드 ' + model.size;
  syncStart();
  updateComposer();
}

async function changeModel() {
  if (state.loading || state.busy) return;
  const old = state.engine;
  state.engine = null;
  state.ready = false;
  state.engineLabel = '';
  if (old && typeof old.unload === 'function') {
    try {
      await old.unload();
    } catch (_) {}
  }
  const bar = $('readybar');
  if (bar) bar.classList.add('hidden');
  const prog = $('progress');
  if (prog) prog.classList.add('hidden');
  const eb = $('error-box');
  if (eb) eb.classList.add('hidden');
  syncStart();
  updateComposer();
}

/* ───────────────────────── 메시지 렌더링 ───────────────────────── */
function pushMessage(m) {
  m.id = m.id || uid();
  m.at = m.at || Date.now();
  messages.push(m);
  if (messages.length > MAX_STORED_MSGS) messages = messages.slice(-MAX_STORED_MSGS);
  lsSet(K.chat, messages);
  return m;
}

function scrollBottom(smooth) {
  const main = $('main');
  if (!main) return;
  try {
    main.scrollTo({ top: main.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  } catch (_) {
    main.scrollTop = main.scrollHeight;
  }
}

function messageEl(m) {
  if (m.role === 'user') {
    const d = document.createElement('div');
    d.className = 'msg user';
    const b = document.createElement('div');
    b.className = 'bubble';
    b.textContent = m.content;
    d.append(b);
    return d;
  }
  if (m.role === 'assistant') {
    const d = document.createElement('div');
    d.className = 'msg ai';
    const b = document.createElement('div');
    b.className = 'bubble';
    b.innerHTML = renderMd(m.content);
    d.append(b);
    const meta = document.createElement('div');
    meta.className = 'meta';
    const mt = m.meta || {};
    let s = mt.model || '로컬 모델';
    if (mt.tokps !== undefined) s += ' · ' + Number(mt.tokps).toFixed(1) + ' tok/s';
    if (mt.tok) s += ' · ' + mt.tok + '토큰';
    if (mt.stopped) s += ' · 중지됨';
    meta.textContent = s;
    d.append(meta);
    return d;
  }
  if (m.role === 'tool') {
    const d = document.createElement('div');
    d.className = 'msg ai';
    const c = document.createElement('div');
    c.className = 'toolcard';
    const head = document.createElement('div');
    head.className = 'tc-head';
    const icon = m.tool === 'calc' ? '🧮' : m.tool === 'now' ? '🕒' : '📝';
    head.innerHTML =
      '<span class="tc-ic">' + icon + '</span><span class="tc-title"></span><span class="tc-tag">' + escapeHtml(m.tool || 'tool') + '</span>';
    head.querySelector('.tc-title').textContent = m.title || '도구';
    c.append(head);
    if (m.input && m.tool !== 'now') {
      const inp = document.createElement('div');
      inp.className = 'tc-input';
      inp.textContent = '입력: ' + m.input;
      c.append(inp);
    }
    const body = document.createElement('div');
    body.className = 'tc-body';
    body.textContent = m.result;
    c.append(body);
    d.append(c);
    return d;
  }
  const d = document.createElement('div');
  d.className = 'notice-row';
  const s = document.createElement('span');
  s.textContent = m.content;
  d.append(s);
  if (m.action === 'start' || m.action === 'start-retry') {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ghost sm';
    b.textContent = m.action === 'start-retry' ? '다시 시도' : '모델 선택';
    b.addEventListener('click', m.action === 'start-retry' ? startModel : () => openSheet('sheet'));
    d.append(b);
  }
  if (m.retry) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ghost sm';
    b.textContent = '다시 시도';
    b.addEventListener('click', retryLastTurn);
    d.append(b);
  }
  return d;
}

function renderChat() {
  const chat = $('chat');
  const empty = $('empty');
  [...chat.children].forEach((c) => {
    if (c !== empty) c.remove();
  });
  messages.forEach((m) => chat.append(messageEl(m)));
  empty.classList.toggle('hidden', messages.length > 0);
  if (messages.length > 0) scrollBottom();
}

/* ───────────────────────── 대화 흐름 ───────────────────────── */
function buildSystemPrompt() {
  const p = PRESETS[state.preset] || PRESETS.ko;
  return p.prompt + '\n지금 시각: ' + kstNow().full + '\n' + TOOL_RULES;
}

function buildLLMMessages(opts) {
  opts = opts || {};
  const out = [{ role: 'system', content: buildSystemPrompt() }];
  const skip = opts.skipIds || new Set();
  const hist = messages
    .filter((m) => {
      if (skip.has(m.id)) return false;
      return m.role === 'user' || m.role === 'assistant' || m.role === 'tool';
    })
    .slice(-HISTORY_FOR_LLM);

  const push = (role, content) => {
    const last = out[out.length - 1];
    if (last && last.role === role && role !== 'system') {
      last.content += '\n' + content;
    } else {
      out.push({ role, content });
    }
  };
  hist.forEach((m) => {
    if (m.role === 'user') push('user', m.content);
    else if (m.role === 'assistant') push('assistant', m.content);
    else if (m.role === 'tool') push('user', '[내장 도구 ' + m.tool + ' 결과] ' + m.result);
  });
  (opts.extra || []).forEach((m) => push(m.role, m.content));
  return out;
}

function createStreamBubble() {
  $('empty').classList.add('hidden');
  const wrap = document.createElement('div');
  wrap.className = 'msg ai streaming';
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.innerHTML = '<span class="thinking">생각 중<i>.</i><i>.</i><i>.</i></span>';
  const meta = document.createElement('div');
  meta.className = 'meta live';
  meta.textContent = '…';
  wrap.append(bubble, meta);
  $('chat').append(wrap);
  scrollBottom();
  return { wrap, bubble, meta, started: false };
}

async function streamRound(llmMessages, ui) {
  let text = '';
  let tokens = 0;
  let usageTokens = 0;
  let firstAt = 0;
  let lastAt = 0;
  let finish = null;
  let stopped = false;
  const t0 = performance.now();

  const stream = await state.engine.chat.completions.create({
    messages: llmMessages,
    stream: true,
    stream_options: { include_usage: true },
    temperature: TEMPERATURE,
    top_p: 0.9,
    max_tokens: MAX_NEW_TOKENS,
  });

  try {
    for await (const chunk of stream) {
      const choice = chunk && chunk.choices && chunk.choices[0];
      if (choice) {
        if (choice.finish_reason) finish = choice.finish_reason;
        const delta = choice.delta || {};
        if (typeof delta.content === 'string' && delta.content.length) {
          if (!firstAt) {
            firstAt = performance.now();
            ui.bubble.textContent = '';
          }
          text += delta.content;
          tokens += 1;
          lastAt = performance.now();
          const secs = Math.max(0.05, (lastAt - firstAt) / 1000);
          const cur = Math.max(tokens, usageTokens);
          ui.bubble.textContent = text + '▍';
          ui.meta.textContent = '생성 중… ' + (cur / secs).toFixed(1) + ' tok/s · ' + cur + '토큰';
          if (tokens % 4 === 0) scrollBottom();
        }
      }
      if (chunk && chunk.usage && typeof chunk.usage.completion_tokens === 'number' && chunk.usage.completion_tokens > 0) {
        usageTokens = chunk.usage.completion_tokens;
      }
      if (state.stopping) stopped = true;
    }
  } catch (err) {
    const m = String((err && err.message) || err || '');
    if (state.stopping || /interrupt|abort/i.test(m)) stopped = true;
    else throw err;
  }
  if (state.stopping) stopped = true;

  const totalTokens = usageTokens || tokens;
  const endAt = lastAt || performance.now();
  const secs = firstAt ? Math.max(0.05, (endAt - firstAt) / 1000) : 0;
  const tokps = secs ? totalTokens / secs : 0;
  return {
    text: text.trim(),
    tokens: totalTokens,
    tokps,
    secs,
    totalMs: performance.now() - t0,
    stopped: stopped || finish === 'abort',
    finish,
  };
}

function finalizeAssistant(ui, res) {
  const text = res.text || '';
  if (!text) {
    ui.wrap.remove();
    return;
  }
  ui.bubble.innerHTML = renderMd(text);
  ui.wrap.classList.remove('streaming');
  const mt = {
    model: state.engineLabel,
    tok: res.tokens,
    tokps: Number(res.tokps.toFixed(1)),
    stopped: !!res.stopped,
  };
  let s = mt.model;
  s += ' · ' + mt.tokps.toFixed(1) + ' tok/s';
  if (mt.tok) s += ' · ' + mt.tok + '토큰';
  if (mt.stopped) s += ' · 중지됨';
  ui.meta.textContent = s;
  pushMessage({ role: 'assistant', content: text, meta: mt });
}

async function runModelTurn() {
  state.busy = true;
  state.stopping = false;
  updateComposer();
  try {
    let skipIds = null;
    let extra = null;
    for (let round = 0; round < 2; round++) {
      const ui = createStreamBubble();
      const res = await streamRound(buildLLMMessages({ skipIds, extra }), ui);
      if (res.stopped) {
        finalizeAssistant(ui, res);
        break;
      }
      const call = round === 0 ? parseToolCall(res.text) : null;
      if (call) {
        ui.wrap.remove();
        const toolMsg = executeToolCall(call);
        const saved = pushMessage({
          role: 'tool',
          tool: toolMsg.tool,
          title: toolMsg.title,
          input: toolMsg.input,
          result: toolMsg.result,
        });
        renderChat();
        skipIds = new Set([saved.id]);
        extra = [
          { role: 'assistant', content: res.text },
          { role: 'user', content: '도구 실행 결과: ' + toolMsg.result + '\n이 결과를 이용해 내 질문에 짧게 최종 답만 해.' },
        ];
        continue;
      }
      finalizeAssistant(ui, res);
      break;
    }
  } catch (err) {
    debugLog('runModelTurn', err);
    pushMessage({ role: 'notice', content: '답변을 만들다 문제가 생겼어요. ' + friendlyError(err), retry: true });
  } finally {
    state.busy = false;
    state.stopping = false;
    updateComposer();
    renderChat();
  }
}

function handleSubmit(raw) {
  try {
    const text = String(raw == null ? '' : raw).trim();
    if (!text || state.busy) return;
    pushMessage({ role: 'user', content: text });
    renderChat();

    const routed = routeTool(text);
    if (routed) {
      pushMessage({
        role: 'tool',
        tool: routed.tool,
        title: routed.title,
        input: routed.input,
        result: routed.result,
      });
      renderChat();
      if (state.panel === 'memo') refreshMemoPanel();
      return;
    }

    if (!state.ready) {
      pushMessage({
        role: 'notice',
        content: '모델을 아직 시작하지 않았어요. 「모델 선택」에서 「이 모델로 시작」을 누르면 대화할 수 있어요. (계산·시간·메모는 지금도 바로 돼요)',
        action: 'start',
      });
      renderChat();
      return;
    }
    runModelTurn();
  } catch (err) {
    debugLog('handleSubmit', err);
    noteSoft(friendlyError(err));
  }
}

function retryLastTurn() {
  if (state.busy) return;
  let idx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      idx = i;
      break;
    }
  }
  if (idx < 0) return;
  const text = messages[idx].content;
  messages = messages.slice(0, idx);
  lsSet(K.chat, messages);
  handleSubmit(text);
}

function pulseStart() {
  openSheet('sheet');
  const b = $('sheet-start');
  if (!b) return;
  b.classList.remove('pulse');
  void b.offsetWidth;
  b.classList.add('pulse');
  setTimeout(() => b.classList.remove('pulse'), 1700);
}

async function stopGeneration() {
  if (!state.busy || state.stopping) return;
  state.stopping = true;
  el.stop.disabled = true;
  el.stop.textContent = '중지 중…';
  try {
    if (state.engine && typeof state.engine.interruptGenerate === 'function') await state.engine.interruptGenerate();
  } catch (_) {}
}

/* ───────────────────────── 도구 패널 (계산·메모) ───────────────────────── */
function openPanel(kind) {
  if (state.panel === kind) {
    closePanel();
    return;
  }
  state.panel = kind;
  const panel = $('tool-panel');
  panel.classList.remove('hidden');
  panel.innerHTML = '';
  if (kind === 'calc') buildCalcPanel();
  else if (kind === 'memo') buildMemoPanel();
  updateToolChips();
  scrollBottom();
}

function closePanel() {
  state.panel = null;
  const panel = $('tool-panel');
  panel.classList.add('hidden');
  panel.innerHTML = '';
  updateToolChips();
}

function updateToolChips() {
  document.querySelectorAll('#tools .chip.tool').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === state.panel);
  });
}

function buildCalcPanel() {
  const panel = $('tool-panel');
  panel.innerHTML =
    '<div class="tp-row">' +
    '<input id="calc-in" class="tp-input" type="text" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="예: 12*(7+5) 또는 3.14*5^2">' +
    '<button id="calc-go" class="btn primary sm" type="button">= 계산</button>' +
    '</div>' +
    '<p class="tp-hint">사칙연산 + − × ÷ · 괄호 · 거듭제곱 ^ · 나머지 % · 모델 없이 즉시 계산</p>';
  const input = $('calc-in');
  const go = () => {
    const raw = input.value.trim();
    if (!raw) return;
    pushMessage(Object.assign({ role: 'tool' }, toolCalc(raw)));
    renderChat();
    input.value = '';
    closeSheets();
  };
  $('calc-go').addEventListener('click', go);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      go();
    }
  });
}

function buildMemoPanel() {
  const panel = $('tool-panel');
  panel.innerHTML =
    '<div class="tp-row">' +
    '<input id="memo-in" class="tp-input" type="text" autocomplete="off" placeholder="메모 내용 (예: 수학 숙제)" maxlength="300">' +
    '<button id="memo-go" class="btn primary sm" type="button">저장</button>' +
    '</div>' +
    '<ul id="memo-list" class="memo-list"></ul>' +
    '<div class="tp-foot"><span id="memo-foot"></span><button id="memo-clear" class="btn ghost sm" type="button">전체 삭제</button></div>';
  const input = $('memo-in');
  const go = () => {
    const raw = input.value.trim();
    if (!raw) return;
    pushMessage(Object.assign({ role: 'tool' }, toolMemoSave(raw)));
    renderChat();
    input.value = '';
    refreshMemoPanel();
    closeSheets();
  };
  $('memo-go').addEventListener('click', go);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      go();
    }
  });
  $('memo-clear').addEventListener('click', () => {
    if (!memos.length) return;
    pushMessage(Object.assign({ role: 'tool' }, toolMemoClear()));
    renderChat();
    refreshMemoPanel();
    closeSheets();
  });
  refreshMemoPanel();
}

function refreshMemoPanel() {
  const list = $('memo-list');
  if (!list) return;
  list.innerHTML = '';
  if (!memos.length) {
    const li = document.createElement('li');
    li.className = 'memo-empty';
    li.style.background = 'transparent';
    li.style.border = 'none';
    li.style.padding = '2px 0';
    li.textContent = '저장된 메모가 없어요.';
    list.append(li);
  } else {
    memos
      .slice()
      .reverse()
      .forEach((m) => {
        const li = document.createElement('li');
        const t = document.createElement('span');
        t.className = 'mt';
        t.textContent = m.text;
        const a = document.createElement('span');
        a.className = 'ma';
        a.textContent = shortAt(m.at);
        const d = document.createElement('button');
        d.type = 'button';
        d.className = 'md';
        d.setAttribute('aria-label', '메모 삭제');
        d.textContent = '✕';
        d.addEventListener('click', () => {
          memos = memos.filter((x) => x.id !== m.id);
          saveMemos();
          refreshMemoPanel();
        });
        li.append(t, a, d);
        list.append(li);
      });
  }
  const foot = $('memo-foot');
  if (foot) foot.textContent = memos.length ? '총 ' + memos.length + '개 · 이 기기에만 저장' : '이 기기에만 저장돼요';
  const clear = $('memo-clear');
  if (clear) clear.classList.toggle('hidden', !memos.length);
  const badge = $('memo-count');
  if (badge) {
    badge.textContent = String(memos.length);
    badge.classList.toggle('hidden', memos.length === 0);
  }
}

/* ───────────────────────── UI: 입력·프리셋·토스트 ───────────────────────── */
function updateComposer() {
  $('send').classList.toggle('hidden', state.busy);
  $('stop').classList.toggle('hidden', !state.busy);
  el.stop.disabled = false;
  el.stop.textContent = '■ 중지';
  el.input.placeholder = state.ready ? '무엇이든 물어보세요' : '물어보세요 — 계산·메모는 바로 돼요';
}

function autosize() {
  const t = el.input;
  t.style.height = 'auto';
  const h = Math.min(110, Math.max(44, t.scrollHeight));
  t.style.height = h + 'px';
}

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

function renderPresets() {
  document.querySelectorAll('#presets .chip[data-preset]').forEach((b) => {
    b.classList.toggle('on', b.dataset.preset === state.preset);
  });
}

function clearChat() {
  if (state.busy) return;
  messages = [];
  lsSet(K.chat, messages);
  renderChat();
  toast('새 대화를 시작했어요 (메모는 그대로)');
}

/* ───────────────────────── 초기화 ───────────────────────── */
function init() {
  el.startBtn = $('start-btn');
  el.sheetStart = $('sheet-start');
  el.input = $('input');
  el.stop = $('stop');
  el.send = $('send');

  // 저장된 기록 복원
  const savedMsgs = lsGet(K.chat, []);
  messages = Array.isArray(savedMsgs)
    ? savedMsgs.filter((m) => m && typeof m.role === 'string' && (typeof m.content === 'string' || m.role === 'tool'))
    : [];
  const savedMemos = lsGet(K.memos, []);
  memos = Array.isArray(savedMemos) ? savedMemos.filter((m) => m && typeof m.text === 'string') : [];
  const savedPreset = lsGet(K.preset, 'ko');
  state.preset = PRESETS[savedPreset] ? savedPreset : 'ko';
  const savedModel = lsGet(K.model, 'lite');
  state.selected = MODELS.some((m) => m.key === savedModel) ? savedModel : 'lite';

  renderPresets();
  renderModels();
  renderDiag();
  saveMemos();
  updateComposer();
  renderChat();
  syncStart();
  if (messages.length) scrollBottom();

  // 헤더·시트
  el.startBtn.addEventListener('click', startModel);
  if (el.sheetStart) {
    el.sheetStart.addEventListener('click', () => {
      closeSheets();
      startModel();
    });
  }
  const retryBtn = $('retry-btn');
  if (retryBtn) retryBtn.addEventListener('click', startModel);
  $('change-model').addEventListener('click', changeModel);
  $('stop').addEventListener('click', stopGeneration);
  $('clear-chat').addEventListener('click', clearChat);
  $('model-btn').addEventListener('click', () => openSheet('sheet'));
  $('tools-btn').addEventListener('click', () => openSheet('tools-sheet'));
  $('backdrop').addEventListener('click', closeSheets);
  document.querySelectorAll('.sheet-close').forEach((b) => b.addEventListener('click', closeSheets));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSheets();
  });
  const softBtn = $('soft-badge');
  if (softBtn) {
    softBtn.addEventListener('click', () => {
      if (softLast) toast(softLast);
      softCount = 0;
      softBtn.classList.add('hidden');
    });
  }

  $('presets').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-preset]');
    if (!b) return;
    state.preset = b.dataset.preset;
    lsSet(K.preset, state.preset);
    renderPresets();
    toast('답변 스타일: ' + PRESETS[state.preset].label);
  });

  $('tools').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tool]');
    if (!b) return;
    const kind = b.dataset.tool;
    if (kind === 'now') {
      if (state.panel) closePanel();
      pushMessage(Object.assign({ role: 'tool' }, toolNow()));
      renderChat();
      closeSheets();
      return;
    }
    openPanel(kind);
  });

  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.busy) return;
    const v = el.input.value;
    if (!v.trim()) return;
    el.input.value = '';
    autosize();
    handleSubmit(v);
  });

  el.input.addEventListener('input', autosize);
  el.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      // 데스크톱(마우스)에선 Enter로 전송, 휴대폰에선 줄바꿈 유지
      let coarse = false;
      try {
        coarse = window.matchMedia('(pointer: coarse)').matches;
      } catch (_) {}
      if (!coarse) {
        e.preventDefault();
        $('form').requestSubmit();
      }
    }
  });

  // 환경 진단 (비동기)
  diagnose();

  // 서비스 워커 (앱 껍데기 오프라인 캐시)
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => {
        debugLog('sw register', err);
      });
    });
  }
}

try {
  init();
} catch (err) {
  quietError(err, 'init');
}
