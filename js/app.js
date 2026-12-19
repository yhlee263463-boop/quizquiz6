// 상식 퀴즈 앱 - 바닐라 JS
// 모드:
//  - LLM 모드: Gemini API 키가 설정되어 있으면 매 판 새 문제를 받아 옴
//  - 로컬 모드: 키가 없거나 API 실패 시 폴백으로 data/questions.json 사용
(() => {
  'use strict';

  // ==== 설정 ====
  const QUESTIONS_PER_ROUND = 20;
  const SECONDS_PER_QUESTION = 30;
  const WARN_THRESHOLD = 10;   // 이하부터 경고색
  const DANGER_THRESHOLD = 5;  // 이하부터 강조 애니메이션
  const BEST_KEY     = 'quiz.bestScore.v1';
  const SEEN_KEY     = 'quiz.seenIds.v2';   // 로컬 모드에서 풀어본 문제 id (영구 기록)
  const SOUND_KEY    = 'quiz.soundOn.v1';   // 소리 on/off
  const CFG_KEY      = 'quiz.gemini.apiKey.v1';
  const MODEL_KEY    = 'quiz.gemini.model.v1';
  const DIFF_KEY     = 'quiz.difficulty.v1';
  const TOPIC_KEY    = 'quiz.topic.v1';
  const REPORT_KEY   = 'quiz.reports.v1';   // 신고한 LLM 문제 요약 저장
  const LLM_SEEN_KEY = 'quiz.llmSeen.v1';   // LLM 모드에서 본 문제의 정규화 텍스트 (중복 방지)
  const LLM_SEEN_MAX = 500;                 // 최대 몇 개까지 기억할지
  const LLM_PROMPT_AVOID_N = 50;            // 다음 요청 때 "피해 줘"로 넘길 최근 개수
  const DEFAULT_MODEL = 'gemini-3.8-flash';

  // ==== 상태 ====
  let allLocalQuestions = [];
  let currentMode = 'local'; // 'llm' | 'local'
  let currentGenAbort = null; // Gemini 호출 취소용
  let round = emptyRound();
  function emptyRound() {
    return {
      items: [],
      idx: 0,
      score: 0,
      combo: 0,
      maxCombo: 0,
      correctCount: 0,
      wrong: [],
      answered: false,
      locked: false,
      timer: null,
      startedAt: 0,
      source: 'local', // 이번 판의 출처
    };
  }

  // ==== DOM ====
  const $ = (id) => document.getElementById(id);
  const screens = {
    start:   $('screen-start'),
    loading: $('screen-loading'),
    config:  $('screen-config'),
    play:    $('screen-play'),
    result:  $('screen-result'),
  };

  // ==== 유틸 ====
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  const vibrate = (pattern) => {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (_) {}
  };

  // ---- localStorage 래퍼 ----
  const ls = {
    get(key, dflt = null) { try { return localStorage.getItem(key) ?? dflt; } catch (_) { return dflt; } },
    set(key, val) { try { localStorage.setItem(key, val); } catch (_) {} },
    del(key)      { try { localStorage.removeItem(key); } catch (_) {} },
    getJson(key, dflt) {
      try { const r = localStorage.getItem(key); return r ? JSON.parse(r) : dflt; } catch (_) { return dflt; }
    },
    setJson(key, obj) { try { localStorage.setItem(key, JSON.stringify(obj)); } catch (_) {} },
  };

  // 로컬 모드 전용: 풀어본 문제 id 영구 기록
  const readSeen  = () => ls.getJson(SEEN_KEY, []);
  const addSeen   = (ids) => ls.setJson(SEEN_KEY, Array.from(new Set(readSeen().concat(ids))));
  const resetSeen = () => ls.del(SEEN_KEY);

  // LLM 모드 전용: 받은 문제의 "정규화 텍스트" 영구 기록 (중복 방지)
  // 저장 포맷: [{ n: "정규화문자열", q: "원문 질문" }, ...] (최신이 뒤)
  const normalizeQ = (text) => (text || '')
    .replace(/\s+/g, '')
    .replace(/[?？!！.,;:·…()\[\]{}«»"'`\-_/\\]/g, '')
    .toLowerCase();

  const readLlmSeen = () => ls.getJson(LLM_SEEN_KEY, []);
  function addLlmSeen(questionTexts) {
    const existing = readLlmSeen();
    const newEntries = questionTexts.map(q => ({ n: normalizeQ(q), q }));
    const merged = existing.concat(newEntries);
    // 뒤에서부터 보며 중복 제거 (최신 우선 유지)
    const seen = new Set();
    const dedup = [];
    for (let i = merged.length - 1; i >= 0; i--) {
      if (merged[i].n && !seen.has(merged[i].n)) {
        seen.add(merged[i].n);
        dedup.unshift(merged[i]);
      }
    }
    ls.setJson(LLM_SEEN_KEY, dedup.slice(-LLM_SEEN_MAX));
  }
  const resetLlmSeen = () => ls.del(LLM_SEEN_KEY);

  const readBest  = () => Number(ls.get(BEST_KEY, '0')) || 0;
  const writeBest = (n) => ls.set(BEST_KEY, String(n));

  // ==== 사운드 (효과음 + BGM) ====
  const SoundFX = (() => {
    let ctx = null;
    const getCtx = () => {
      try {
        if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (ctx.state === 'suspended') ctx.resume();
        return ctx;
      } catch (_) { return null; }
    };
    const beep = (freq, duration, type = 'sine', vol = 0.12) => {
      const c = getCtx(); if (!c) return;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = type;
      o.frequency.value = freq;
      o.connect(g); g.connect(c.destination);
      const now = c.currentTime;
      g.gain.setValueAtTime(vol, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      o.start(now);
      o.stop(now + duration);
    };
    return {
      correct() { beep(587.33, 0.1); setTimeout(() => beep(880, 0.22), 110); },
      wrong()   { beep(220, 0.15, 'square', 0.1); setTimeout(() => beep(146.83, 0.3, 'square', 0.1), 170); },
      tick()    { beep(900, 0.05, 'triangle', 0.08); },
      win()     { [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => setTimeout(() => beep(f, 0.2, 'triangle'), i * 110)); },
      resume()  { getCtx(); },
    };
  })();

  const Bgm = (() => {
    const el = new Audio('./audio/bgm.mp3');
    el.loop = true;
    el.volume = 0.35;
    el.preload = 'auto';
    let ok = true;
    el.addEventListener('error', () => { ok = false; });
    return {
      play()  { if (!ok) return; el.play().catch(() => {}); },
      pause() { el.pause(); },
    };
  })();

  const Sound = {
    on: true,
    load() { const v = ls.get(SOUND_KEY); this.on = v === null ? true : v === '1'; },
    save() { ls.set(SOUND_KEY, this.on ? '1' : '0'); },
    toggle() { this.on = !this.on; this.save(); this.applyUI(); if (this.on) SoundFX.resume(); else Bgm.pause(); },
    applyUI() {
      const btn = $('btn-sound');
      if (!btn) return;
      btn.textContent = this.on ? '🔈' : '🔇';
      btn.classList.toggle('off', !this.on);
    },
    fx(name)    { if (this.on) SoundFX[name](); },
    bgmPlay()   { if (this.on) Bgm.play(); },
    bgmPause()  { Bgm.pause(); },
  };

  // ==== 설정 (Gemini API 키 등) ====
  const Config = {
    get apiKey()     { return ls.get(CFG_KEY, '') || ''; },
    get model()      { return ls.get(MODEL_KEY, DEFAULT_MODEL) || DEFAULT_MODEL; },
    get difficulty() { return ls.get(DIFF_KEY, '보통') || '보통'; },
    get topic()      { return ls.get(TOPIC_KEY, '') || ''; },
    saveKey(v)       { if (v) ls.set(CFG_KEY, v); else ls.del(CFG_KEY); },
    saveModel(v)     { ls.set(MODEL_KEY, v); },
    saveDifficulty(v){ ls.set(DIFF_KEY, v); },
    saveTopic(v)     { if (v) ls.set(TOPIC_KEY, v); else ls.del(TOPIC_KEY); },
    clearKey()       { ls.del(CFG_KEY); },
  };

  // ==== Gemini 클라이언트 ====
  const Gemini = (() => {
    const CATEGORIES = ["역사", "과학", "지리", "문화예술", "경제사회", "스포츠기타"];

    function buildPrompt(count, difficulty, topic, avoidList) {
      const topicLine = topic
        ? `- 주제: "${topic}" 범위 안에서 출제하세요.`
        : `- 주제: 역사/과학/지리/문화예술/경제사회/스포츠기타 전 분야에 걸쳐 균형 있게.`;
      const diffHint = {
        '쉬움':   '대부분의 성인이 쉽게 맞힐 수 있는 수준',
        '보통':   '일반 성인이 절반쯤 맞힐 수 있는, 들어본 적은 있지만 정확히 알기는 어려운 수준',
        '어려움': '잘 아는 사람만 맞힐 수 있는 어려운 수준',
      }[difficulty] || '보통 수준';

      const base = [
        `당신은 한국어 상식 퀴즈 출제자예요. 아래 조건에 맞춰 ${count}개의 4지선다 객관식 퀴즈를 만들어 주세요.`,
        '',
        `- 난이도: ${difficulty} (${diffHint}).`,
        topicLine,
        '- 각 문제는 선지를 정확히 4개 가지며, 정답은 반드시 하나만 성립해야 해요.',
        '- 오답 선지는 정답과 같은 범주(같은 시대 인물, 비슷한 연도, 같은 지역권, 비슷한 자릿수 수치 등)로 만들어 정답이 티 나지 않게 해 주세요.',
        '- 길이·형식·말투도 서로 비슷하게 맞춰 주세요.',
        '- 선지 안에 "모두 정답", "정답 없음", "해당 없음" 같은 선지는 넣지 마세요.',
        '- 시간이 지나면 답이 바뀌는 문제(현직 인물, 최신 기록, 최근 순위 등)는 넣지 마세요.',
        '- 사실관계가 확실한 문제만 내고, 출처마다 다르거나 논란이 있는 내용은 피해 주세요.',
        '- category 는 "역사", "과학", "지리", "문화예술", "경제사회", "스포츠기타" 중 하나로만 사용하세요.',
        '- answer 는 정답 선지의 0-based 인덱스예요.',
        '- 각 문제에 1~2문장짜리 해설을 포함해 주세요.',
      ].join('\n');

      if (avoidList && avoidList.length) {
        return base + '\n\n' + [
          '**중요: 아래 문제들은 이미 출제됐어요. 같거나 비슷한 소재·답을 가진 문제는 절대로 다시 내지 마세요.**',
          '같은 사실을 다른 문장으로 바꾼 것도 중복이에요. 완전히 새로운 소재/인물/사건/개념을 골라 주세요.',
          '',
          '이미 출제된 문제들:',
          ...avoidList.map((q, i) => `${i + 1}. ${q}`),
        ].join('\n');
      }
      return base;
    }

    const SCHEMA = {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          category:    { type: "STRING", enum: ["역사", "과학", "지리", "문화예술", "경제사회", "스포츠기타"] },
          question:    { type: "STRING" },
          choices:     { type: "ARRAY", items: { type: "STRING" } },
          answer:      { type: "INTEGER" },
          explanation: { type: "STRING" },
        },
        required: ["category", "question", "choices", "answer", "explanation"],
      },
    };

    function validate(data) {
      if (!Array.isArray(data)) throw new Error('응답이 배열이 아니에요.');
      const ok = data.filter(q =>
        q && typeof q.question === 'string' && q.question.trim()
        && Array.isArray(q.choices) && q.choices.length === 4
        && q.choices.every(c => typeof c === 'string' && c.trim())
        && new Set(q.choices.map(c => c.trim())).size === 4
        && Number.isInteger(q.answer) && q.answer >= 0 && q.answer <= 3
        && typeof q.explanation === 'string'
        && CATEGORIES.includes(q.category)
      );
      if (ok.length < 5) throw new Error('유효한 문제가 너무 적게 왔어요. 다시 시도해 주세요.');
      return ok;
    }

    async function generate({ apiKey, model, difficulty, topic, count, signal, avoidList }) {
      if (!apiKey) throw new Error('API 키가 설정돼 있지 않아요.');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const body = {
        contents: [{ role: 'user', parts: [{ text: buildPrompt(count, difficulty, topic, avoidList) }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: SCHEMA,
          temperature: 1.0,
        },
      };
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        throw new Error('네트워크 요청에 실패했어요. 인터넷 연결을 확인해 주세요.');
      }
      let payload;
      try { payload = await res.json(); } catch (_) {
        throw new Error('API 응답을 해석할 수 없어요.');
      }
      if (!res.ok || payload.error) {
        const m = payload?.error?.message || `API 오류 (HTTP ${res.status})`;
        if (res.status === 400) {
          if (/api[- ]?key/i.test(m)) throw new Error('API 키가 잘못됐어요. 설정에서 키를 다시 확인해 주세요.');
          throw new Error('요청이 잘못됐어요. 모델 이름을 확인해 주세요. (' + m + ')');
        }
        if (res.status === 401 || res.status === 403) throw new Error('API 키가 잘못됐거나 권한이 없어요. 설정에서 키를 다시 확인해 주세요.');
        if (res.status === 429) throw new Error('호출 횟수 제한에 걸렸어요. 잠시 뒤 다시 시도해 주세요.');
        throw new Error(m);
      }
      const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) throw new Error('응답이 비어있어요.');
      let parsed;
      try { parsed = JSON.parse(text); } catch (_) {
        throw new Error('응답 JSON 형식이 깨졌어요.');
      }
      return validate(parsed).slice(0, count);
    }

    return { generate };
  })();

  // ==== 화면 전환 ====
  const showScreen = (name) => {
    Object.entries(screens).forEach(([k, el]) => el.classList.toggle('active', k === name));
    window.scrollTo(0, 0);
  };

  // ==== 문제 로드 ====
  async function loadLocalQuestions() {
    const res = await fetch('./data/questions.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('questions.json 불러오기 실패');
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('questions.json 이 배열이 아니에요.');
    return data;
  }

  function pickLocalQuestions(pool) {
    const seen = new Set(readSeen());
    const fresh = pool.filter(q => !seen.has(q.id));
    if (fresh.length < QUESTIONS_PER_ROUND) return null;
    return shuffle(fresh).slice(0, QUESTIONS_PER_ROUND);
  }

  // 선지 셔플 (원본 answer 인덱스를 추적)
  function prepareItem(q, fallbackId) {
    const indexed = q.choices.map((text, i) => ({ text, origIndex: i }));
    const shuffled = shuffle(indexed);
    const choices = shuffled.map(c => c.text);
    const answer = shuffled.findIndex(c => c.origIndex === q.answer);
    return {
      id: q.id != null ? q.id : fallbackId,
      category: q.category,
      question: q.question,
      choices,
      answer,
      explanation: q.explanation,
    };
  }

  // ==== 시작 화면 ====
  function renderStart() {
    $('best-score').textContent = readBest();
    updateModeCard();
    Sound.bgmPause();
    showScreen('start');
  }

  function updateModeCard() {
    const card = $('mode-card');
    const text = $('mode-text');
    const hasKey = !!Config.apiKey;
    currentMode = hasKey ? 'llm' : 'local';
    card.classList.toggle('llm', hasKey);
    card.classList.toggle('local', !hasKey);
    if (hasKey) {
      text.textContent = `Gemini(${Config.model}) 모드 · 매 판 새 문제`;
      $('start-note').textContent = '시작하면 Gemini가 20문제를 지어줘요. (수 초 걸려요)';
    } else {
      text.textContent = '로컬 모드 · 내장 200문제';
      $('start-note').textContent = '⚙️에서 Gemini API 키를 넣으면 매 판 새 문제를 받을 수 있어요.';
    }
  }

  // ==== 플레이 시작 (LLM 또는 로컬) ====
  async function startRound() {
    const key = Config.apiKey;
    let rawItems, source;
    if (key) {
      source = 'llm';
      showScreen('loading');
      $('loading-sub').textContent = `${Config.model} 가 20문제를 지어주는 중…`;
      currentGenAbort = new AbortController();
      try {
        rawItems = await generateFreshLlmBatch(key, currentGenAbort.signal);
      } catch (err) {
        currentGenAbort = null;
        if (err.name === 'AbortError') { renderStart(); return; }
        const retryLocal = allLocalQuestions.length >= QUESTIONS_PER_ROUND
          ? '\n\n확인을 누르면 내장된 200문제 모드로 대신 시작할게요.\n취소를 누르면 홈으로 돌아가요.'
          : '';
        const ok = confirm('문제 생성에 실패했어요: ' + err.message + retryLocal);
        if (ok && retryLocal) {
          source = 'local';
          const picked = pickLocalQuestions(allLocalQuestions);
          if (!picked) { offerLocalReset(); return; }
          rawItems = picked;
        } else {
          renderStart();
          return;
        }
      }
      currentGenAbort = null;
    } else {
      source = 'local';
      const picked = pickLocalQuestions(allLocalQuestions);
      if (!picked) { offerLocalReset(); return; }
      rawItems = picked;
    }

    round = emptyRound();
    round.source = source;
    round.items = rawItems.map((q, i) => prepareItem(q, `llm-${Date.now()}-${i}`));
    if (source === 'local') addSeen(round.items.map(it => it.id));
    if (source === 'llm')   addLlmSeen(rawItems.map(q => q.question));

    SoundFX.resume();
    Sound.bgmPlay();
    showScreen('play');
    renderQuestion();
  }

  // LLM 모드 전용: 중복 안 겹치게 20문제 확보 (최대 2회 호출)
  async function generateFreshLlmBatch(apiKey, signal) {
    const prevSeen = readLlmSeen();                       // [{n, q}, ...]
    const seenSet  = new Set(prevSeen.map(x => x.n));
    const recentTexts = prevSeen.slice(-LLM_PROMPT_AVOID_N).map(x => x.q);

    // 1차 호출
    let items = await Gemini.generate({
      apiKey,
      model: Config.model,
      difficulty: Config.difficulty,
      topic: Config.topic,
      count: QUESTIONS_PER_ROUND,
      signal,
      avoidList: recentTexts,
    });
    const batchSet = new Set();
    items = items.filter(q => {
      const n = normalizeQ(q.question);
      if (!n || seenSet.has(n) || batchSet.has(n)) return false;
      batchSet.add(n);
      return true;
    });

    // 부족하면 한 번 더 (부족분 + 여유 5개)
    if (items.length < QUESTIONS_PER_ROUND) {
      $('loading-sub').textContent = '중복을 발견했어요. 새 문제를 더 받는 중…';
      const need = QUESTIONS_PER_ROUND - items.length;
      const avoidForRetry = recentTexts.concat(items.map(q => q.question));
      let more;
      try {
        more = await Gemini.generate({
          apiKey,
          model: Config.model,
          difficulty: Config.difficulty,
          topic: Config.topic,
          count: need + 5,
          signal,
          avoidList: avoidForRetry.slice(-LLM_PROMPT_AVOID_N - 20),
        });
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        // 추가 요청 실패하면 1차 결과만이라도 쓰자
        more = [];
      }
      for (const q of more) {
        const n = normalizeQ(q.question);
        if (!n || seenSet.has(n) || batchSet.has(n)) continue;
        batchSet.add(n);
        items.push(q);
        if (items.length >= QUESTIONS_PER_ROUND) break;
      }
    }

    if (items.length < QUESTIONS_PER_ROUND) {
      throw new Error(
        `중복 없는 새 문제를 ${items.length}개밖에 못 받았어요(${QUESTIONS_PER_ROUND}개 필요). ` +
        '설정에서 ⟨주제⟩를 바꾸거나 ⟨LLM 중복 방지 기록 초기화⟩를 눌러 보세요.'
      );
    }
    return items.slice(0, QUESTIONS_PER_ROUND);
  }

  function offerLocalReset() {
    const total = allLocalQuestions.length;
    const solved = new Set(readSeen()).size;
    const remain = Math.max(0, total - solved);
    const ok = confirm(
      `축하해요! 지금까지 전체 ${total}문제 중 ${solved}문제를 풀었어요.\n` +
      `남은 문제가 ${remain}개뿐이라 새 판(${QUESTIONS_PER_ROUND}문제)을 시작할 수 없어요.\n\n` +
      `기록을 초기화하고 처음부터 다시 풀까요?`
    );
    if (ok) { resetSeen(); startRound(); }
  }

  function cancelGeneration() {
    if (currentGenAbort) {
      try { currentGenAbort.abort(); } catch (_) {}
      currentGenAbort = null;
    } else {
      renderStart();
    }
  }

  // ==== 문제 렌더 ====
  function renderQuestion() {
    const item = round.items[round.idx];
    round.answered = false;
    round.locked = false;

    $('progress-chip').textContent = `${round.idx + 1}/${round.items.length}`;
    $('score-chip').textContent = `${round.score}점`;

    const combo = $('combo-chip');
    if (round.combo >= 2) {
      combo.hidden = false;
      combo.textContent = `🔥 ${round.combo}연속`;
    } else {
      combo.hidden = true;
    }

    $('category-tag').textContent = item.category;
    $('question-text').textContent = item.question;

    const wrap = $('choices');
    wrap.innerHTML = '';
    item.choices.forEach((text, i) => {
      const btn = document.createElement('button');
      btn.className = 'choice-btn';
      btn.type = 'button';
      btn.innerHTML = `<span class="marker">${['A','B','C','D'][i]}</span><span class="choice-text"></span>`;
      btn.querySelector('.choice-text').textContent = text;
      btn.addEventListener('click', () => onChoose(i));
      wrap.appendChild(btn);
    });

    $('feedback').hidden = true;
    startTimer();
  }

  function startTimer() {
    stopTimer();
    round.startedAt = Date.now();
    const bar = $('timer-bar');
    const text = $('timer-text');
    const wrap = bar.parentElement;
    wrap.classList.remove('warn', 'danger');
    bar.style.width = '100%';
    text.textContent = SECONDS_PER_QUESTION;
    let lastTickSecond = SECONDS_PER_QUESTION + 1;

    round.timer = setInterval(() => {
      const elapsed = (Date.now() - round.startedAt) / 1000;
      const remain = Math.max(0, SECONDS_PER_QUESTION - elapsed);
      bar.style.width = ((remain / SECONDS_PER_QUESTION) * 100) + '%';
      const currentSecond = Math.ceil(remain);
      text.textContent = currentSecond;

      wrap.classList.toggle('warn', remain <= WARN_THRESHOLD && remain > DANGER_THRESHOLD);
      wrap.classList.toggle('danger', remain <= DANGER_THRESHOLD);

      if (currentSecond !== lastTickSecond && currentSecond > 0 && currentSecond <= DANGER_THRESHOLD) {
        Sound.fx('tick');
      }
      lastTickSecond = currentSecond;

      if (remain <= 0) { stopTimer(); onTimeout(); }
    }, 100);
  }

  function stopTimer() {
    if (round.timer) { clearInterval(round.timer); round.timer = null; }
  }

  function remainingSeconds() {
    const elapsed = (Date.now() - round.startedAt) / 1000;
    return Math.max(0, SECONDS_PER_QUESTION - elapsed);
  }

  function onChoose(choiceIdx) {
    if (round.answered || round.locked) return;
    round.locked = true;
    round.answered = true;
    stopTimer();

    const item = round.items[round.idx];
    const remain = remainingSeconds();
    const correct = choiceIdx === item.answer;

    const btns = $('choices').querySelectorAll('.choice-btn');
    btns.forEach((b, i) => {
      b.disabled = true;
      if (i === item.answer) b.classList.add('correct');
      else if (i === choiceIdx) b.classList.add('wrong');
      else b.classList.add('dim');
    });

    if (correct) {
      const bonus = Math.round(remain) * 5;
      const gain = 100 + bonus;
      round.score += gain;
      round.combo += 1;
      round.maxCombo = Math.max(round.maxCombo, round.combo);
      round.correctCount += 1;
      vibrate(30);
      Sound.fx('correct');
      showFeedback(true, `정답! +${gain}점`, item.explanation);
    } else {
      round.combo = 0;
      round.wrong.push(item);
      vibrate([60, 40, 60]);
      Sound.fx('wrong');
      showFeedback(false, '아쉬워요 😢', item.explanation);
    }
  }

  function onTimeout() {
    if (round.answered) return;
    round.answered = true;
    round.combo = 0;
    const item = round.items[round.idx];
    round.wrong.push(item);
    const btns = $('choices').querySelectorAll('.choice-btn');
    btns.forEach((b, i) => {
      b.disabled = true;
      if (i === item.answer) b.classList.add('correct');
      else b.classList.add('dim');
    });
    vibrate([80, 60, 80]);
    Sound.fx('wrong');
    showFeedback(false, '시간 초과 ⏰', item.explanation);
  }

  function showFeedback(isCorrect, msg, explanation) {
    const f = $('feedback');
    const t = $('feedback-text');
    t.className = 'feedback-text ' + (isCorrect ? 'correct' : 'wrong');
    t.textContent = msg;
    $('explanation').textContent = explanation;
    f.hidden = false;
    const nextBtn = $('btn-next');
    nextBtn.disabled = false;
    nextBtn.focus({ preventScroll: true });
    $('score-chip').textContent = `${round.score}점`;
  }

  function nextQuestion() {
    $('btn-next').disabled = true;
    if (round.idx + 1 >= round.items.length) { finishRound(); return; }
    round.idx += 1;
    renderQuestion();
  }

  // ==== 결과 화면 ====
  function finishRound() {
    const best = readBest();
    const isNewBest = round.score > best;
    if (isNewBest) writeBest(round.score);

    $('final-score').textContent = round.score;
    $('final-correct').textContent = `${round.correctCount} / ${round.items.length}`;
    $('result-title').textContent = isNewBest ? '🎉 최고 기록 갱신!' : '수고하셨어요';
    $('result-sub').textContent = isNewBest
      ? `이전 최고 ${best}점을 넘었어요`
      : `이전 최고 점수 ${best}점`;

    const list = $('wrong-list');
    list.innerHTML = '';
    if (round.wrong.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'wrong-list-empty';
      empty.textContent = '모두 맞혔어요! 완벽해요 ✨';
      list.appendChild(empty);
    } else {
      round.wrong.forEach(item => list.appendChild(renderWrongItem(item)));
    }

    Sound.bgmPause();
    Sound.fx('win');
    showScreen('result');
  }

  function renderWrongItem(item) {
    const li = document.createElement('li');
    li.className = 'wrong-item';

    const q = document.createElement('div');
    q.className = 'wq'; q.textContent = `Q. ${item.question}`;

    const a = document.createElement('div');
    a.className = 'wa'; a.textContent = `정답: ${item.choices[item.answer]}`;

    const e = document.createElement('div');
    e.className = 'we'; e.textContent = item.explanation;

    li.append(q, a, e);

    // LLM 모드 문제만 신고 버튼 표시
    if (round.source === 'llm') {
      const footer = document.createElement('div');
      footer.className = 'we-footer';
      const report = document.createElement('button');
      report.type = 'button';
      report.className = 'btn-report';
      report.textContent = '🚩 이 문제 신고';
      report.addEventListener('click', () => {
        if (report.classList.contains('reported')) return;
        const reports = ls.getJson(REPORT_KEY, []);
        reports.push({
          at: new Date().toISOString(),
          question: item.question,
          choices: item.choices,
          answer: item.answer,
          explanation: item.explanation,
        });
        ls.setJson(REPORT_KEY, reports.slice(-200)); // 최대 200개까지
        report.classList.add('reported');
        report.textContent = '신고됨';
      });
      footer.appendChild(report);
      li.appendChild(footer);
    }
    return li;
  }

  // ==== 설정 화면 ====
  function renderConfig() {
    $('cfg-key').value = Config.apiKey;
    const modelSel = $('cfg-model');
    const custom = $('cfg-model-custom');
    const cur = Config.model;
    const known = Array.from(modelSel.options).some(o => o.value === cur);
    if (known) {
      modelSel.value = cur;
      custom.hidden = true;
      custom.value = '';
    } else {
      modelSel.value = '__custom__';
      custom.hidden = false;
      custom.value = cur;
    }
    $('cfg-difficulty').value = Config.difficulty;
    $('cfg-topic').value = Config.topic;
    $('cfg-llm-seen-count').textContent = readLlmSeen().length;
    showScreen('config');
  }

  function onResetLlmSeen() {
    const n = readLlmSeen().length;
    if (n === 0) { alert('기록된 LLM 문제가 없어요.'); return; }
    if (!confirm(`지금까지 받은 LLM 문제 ${n}개 기록을 모두 지울까요?\n(이 기록이 있어야 다음 판에 같은 문제가 안 나와요.)`)) return;
    resetLlmSeen();
    $('cfg-llm-seen-count').textContent = '0';
  }

  function onConfigSave() {
    const key = $('cfg-key').value.trim();
    const sel = $('cfg-model').value;
    const custom = $('cfg-model-custom').value.trim();
    const model = sel === '__custom__' ? (custom || DEFAULT_MODEL) : sel;
    const diff = $('cfg-difficulty').value;
    const topic = $('cfg-topic').value.trim();

    Config.saveKey(key);
    Config.saveModel(model);
    Config.saveDifficulty(diff);
    Config.saveTopic(topic);

    renderStart();
  }

  function onConfigClear() {
    if (!confirm('저장된 Gemini API 키를 삭제할까요? 로컬 모드로 돌아가요.')) return;
    Config.clearKey();
    $('cfg-key').value = '';
    renderStart();
  }

  // ==== 이벤트 바인딩 ====
  function bind() {
    $('btn-start').addEventListener('click', () => {
      if (currentMode === 'local' && !allLocalQuestions.length) return;
      startRound();
    });
    $('btn-next').addEventListener('click', nextQuestion);
    $('btn-retry').addEventListener('click', startRound);
    $('btn-home').addEventListener('click', renderStart);
    $('btn-sound').addEventListener('click', () => Sound.toggle());

    $('btn-config').addEventListener('click', renderConfig);
    $('btn-cfg-back').addEventListener('click', renderStart);
    $('btn-cfg-save').addEventListener('click', onConfigSave);
    $('btn-cfg-clear').addEventListener('click', onConfigClear);
    $('btn-cfg-reset-llm').addEventListener('click', onResetLlmSeen);
    $('btn-loading-cancel').addEventListener('click', cancelGeneration);

    $('cfg-model').addEventListener('change', (e) => {
      $('cfg-model-custom').hidden = e.target.value !== '__custom__';
    });
  }

  // ==== 부트 ====
  async function boot() {
    bind();
    Sound.load();
    Sound.applyUI();
    // 로컬 문제는 백그라운드로 로드 시도 (실패해도 LLM 모드는 쓸 수 있음)
    try {
      allLocalQuestions = await loadLocalQuestions();
    } catch (_) {
      allLocalQuestions = [];
    }
    renderStart();
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
