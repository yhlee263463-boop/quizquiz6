// questions.json 검증 스크립트
// 사용법: node validate.js
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, 'data', 'questions.json');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));

let errors = 0;
const warn = (msg) => { console.log('  ! ' + msg); errors++; };

if (!Array.isArray(data)) {
  console.error('questions.json 이 배열이 아니에요.');
  process.exit(1);
}

console.log(`총 문제 수: ${data.length}`);

// 1) 각 문제 구조 검증
const seenIds = new Set();
const seenQuestions = new Map(); // 중복 문제 검출용
const categoryCount = {};

for (const q of data) {
  const tag = `[id=${q.id}]`;

  // id
  if (typeof q.id !== 'number') warn(`${tag} id 가 숫자가 아니에요.`);
  if (seenIds.has(q.id)) warn(`${tag} 중복된 id 예요.`);
  seenIds.add(q.id);

  // category
  if (typeof q.category !== 'string' || q.category.length === 0) warn(`${tag} category 비어 있음`);
  categoryCount[q.category] = (categoryCount[q.category] || 0) + 1;

  // question
  if (typeof q.question !== 'string' || q.question.length === 0) warn(`${tag} question 비어 있음`);

  // choices
  if (!Array.isArray(q.choices) || q.choices.length !== 4) {
    warn(`${tag} choices 는 4개여야 해요. 현재 ${q.choices && q.choices.length}`);
  } else {
    // 선지 중복
    const cset = new Set();
    for (const c of q.choices) {
      if (typeof c !== 'string' || c.trim().length === 0) warn(`${tag} 빈 선지 있음`);
      const key = c.trim();
      if (cset.has(key)) warn(`${tag} 문제 안 중복된 선지: "${key}"`);
      cset.add(key);
      // "모두 정답", "정답 없음" 금지
      if (/모두\s*정답|정답\s*없음|해당\s*없음/.test(key)) warn(`${tag} 금지된 선지 "${key}"`);
    }
  }

  // answer
  if (typeof q.answer !== 'number' || q.answer < 0 || q.answer > 3) {
    warn(`${tag} answer 는 0~3 사이여야 해요. 현재 ${q.answer}`);
  }

  // explanation
  if (typeof q.explanation !== 'string' || q.explanation.length === 0) {
    warn(`${tag} explanation 비어 있음`);
  }

  // 질문 중복 검출
  const qkey = q.question.trim();
  if (seenQuestions.has(qkey)) {
    warn(`${tag} 중복된 질문: id=${seenQuestions.get(qkey)} 와 같음`);
  } else {
    seenQuestions.set(qkey, q.id);
  }
}

// 2) 분야별 집계
console.log('\n분야별 문제 수');
Object.entries(categoryCount)
  .sort((a, b) => b[1] - a[1])
  .forEach(([cat, n]) => {
    console.log(`  - ${cat}: ${n}문제`);
  });

// 3) 정답 인덱스 분포 (너무 한쪽에 쏠렸는지 확인용)
const answerDist = [0, 0, 0, 0];
data.forEach(q => { if (q.answer >= 0 && q.answer <= 3) answerDist[q.answer]++; });
console.log('\n정답 인덱스 분포');
answerDist.forEach((n, i) => console.log(`  - [${i}]: ${n}회`));

console.log('\n검증 결과');
if (errors === 0) {
  console.log('모두 통과했어요.');
  process.exit(0);
} else {
  console.log(`문제 ${errors}건 발견`);
  process.exit(2);
}
