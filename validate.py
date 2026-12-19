# questions.json 검증 스크립트 (Python)
# 사용법: python validate.py
import json
import os
import re
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
FILE = os.path.join(HERE, 'data', 'questions.json')

with open(FILE, 'r', encoding='utf-8') as f:
    data = json.load(f)

errors = 0
def warn(msg):
    global errors
    print('  ! ' + msg)
    errors += 1

if not isinstance(data, list):
    print('questions.json 이 배열이 아니에요.')
    sys.exit(1)

print(f'총 문제 수: {len(data)}')

seen_ids = set()
seen_questions = {}
category_count = Counter()

banned = re.compile(r'모두\s*정답|정답\s*없음|해당\s*없음')

for q in data:
    tag = f'[id={q.get("id")}]'

    # id
    if not isinstance(q.get('id'), int):
        warn(f'{tag} id 가 숫자가 아니에요.')
    if q.get('id') in seen_ids:
        warn(f'{tag} 중복된 id 예요.')
    seen_ids.add(q.get('id'))

    # category
    cat = q.get('category')
    if not isinstance(cat, str) or not cat:
        warn(f'{tag} category 비어 있음')
    else:
        category_count[cat] += 1

    # question
    if not isinstance(q.get('question'), str) or not q.get('question'):
        warn(f'{tag} question 비어 있음')

    # choices
    choices = q.get('choices')
    if not isinstance(choices, list) or len(choices) != 4:
        warn(f'{tag} choices 는 4개여야 해요. 현재 {len(choices) if isinstance(choices, list) else "?"}')
    else:
        cset = set()
        for c in choices:
            if not isinstance(c, str) or not c.strip():
                warn(f'{tag} 빈 선지 있음')
                continue
            key = c.strip()
            if key in cset:
                warn(f'{tag} 문제 안 중복된 선지: "{key}"')
            cset.add(key)
            if banned.search(key):
                warn(f'{tag} 금지된 선지 "{key}"')

    # answer
    ans = q.get('answer')
    if not isinstance(ans, int) or ans < 0 or ans > 3:
        warn(f'{tag} answer 는 0~3 사이여야 해요. 현재 {ans}')

    # explanation
    if not isinstance(q.get('explanation'), str) or not q.get('explanation'):
        warn(f'{tag} explanation 비어 있음')

    # 질문 중복
    qkey = (q.get('question') or '').strip()
    if qkey in seen_questions:
        warn(f'{tag} 중복된 질문: id={seen_questions[qkey]} 와 같음')
    else:
        seen_questions[qkey] = q.get('id')

print('\n분야별 문제 수')
for cat, n in sorted(category_count.items(), key=lambda x: -x[1]):
    print(f'  - {cat}: {n}문제')

# 정답 분포
dist = Counter()
for q in data:
    a = q.get('answer')
    if isinstance(a, int) and 0 <= a <= 3:
        dist[a] += 1
print('\n정답 인덱스 분포')
for i in range(4):
    print(f'  - [{i}]: {dist[i]}회')

print('\n검증 결과')
if errors == 0:
    print('모두 통과했어요.')
    sys.exit(0)
else:
    print(f'문제 {errors}건 발견')
    sys.exit(2)
