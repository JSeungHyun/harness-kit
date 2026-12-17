---
name: exec-cycle
description: 구현 사이클 — 설계 → 계획 → 구현 → verify → 정확성 리뷰 → ponytail 과설계 리뷰 → 보고. 사용자가 exec-cycle 을 말했거나 새 화면 · 새 기능 · 새 메뉴를 만들어 달라고 했을 때 코드를 고치기 전에 시작한다. 한두 군데 고치는 수정 · 문구 · 스타일 변경 · 질문 · 조사 · 설명에는 쓰지 않는다
hooks:
  Stop:
    - hooks:
        - type: command
          command: 'node "${CLAUDE_PROJECT_DIR}/.harness/tools/cycle-gate.mjs"'
          timeout: 30
---

# /exec-cycle — 구현 사이클

요청: $ARGUMENTS

단계를 건너뛰지 않는다. superpowers 스킬 · 사용자 스킬 ponytail-review 는 **Skill 도구가 아니라 파일로 읽는다**(정확성 리뷰 `code-review` 는 Skill 도구로 부른다) — `node .harness/tools/cycle-skill.mjs <플러그인|user> <스킬>` 이 낸 경로를 Read 한다(플러그인을 꺼 둬도 된다). 스킬 본문이 다른 superpowers 스킬을 부르라고 하면 Skill 도구 대신 같은 도구로 그 파일을 읽는다.

1. 설계 — `superpowers brainstorming`. 사용자가 설계를 승인하기 전에는 구현하지 않는다.
2. 계획 — `superpowers writing-plans`. 계획서를 저장하면 검토를 기다리지 않고 3 으로 간다(그 스킬 끝의 계획 검토 요청 · 실행 방식 질문은 하지 않는다).
3. 구현 — `superpowers executing-plans`. 구현자는 하나다 — 이 세션이 직접 하거나, 2 의 계획서를 넘겨받은 작업자 하나가 한다(과제마다 리뷰어 · 병렬 디스패치는 쓰지 않는다 — harness.md). 작업자가 고쳤어도 4 부터는 이 세션이 한다. 사용자가 커밋을 막았으면 작업 스크립트(task-start · task-done)는 커밋을 전제하니 쓰지 말고 계획서에 진행을 적는다.
4. `node .harness/tools/verify.mjs` 를 exit 0 까지.
5. 정확성 리뷰 — 테스트가 돌리지 않는 코드를 고쳤으면(검사의 covers 밖이거나 컴파일 · 「테스트 없음」 검사만 덮는 파일) Skill 도구로 `code-review` 를 인자 `medium --include-nits <바꾼 코드 파일>` 로 부른다(`--include-nits` 를 빼면 루트 지시 파일에 적힌 저장소 관례 위반이 걸러져 돌아오지 않는다). 백그라운드로 돌면 기다리는 동안 6 을 한다. 결함 지적은 고치고 4 를 다시 한다. 고치지 않는 지적은 이유를 보고에 적는다.
6. 과설계 리뷰 — `user ponytail-review` 를 이번 diff 에 적용한다. 지울 것은 반영하고 4 를 다시 한다.
7. 보고 — verify 마지막 줄 · 정확성 리뷰가 찾은 것 · 고친 것 · 남긴 것 한 줄씩 · 리뷰의 `net: -N lines possible.` 줄(또는 `Lean already.`) · 작업 파일 목록 · 그래프 기록(`graph.md` 그대로).

코드를 고친 뒤 4 · 5 · 6 이 없으면 종료 훅(cycle-gate)이 되돌린다(verify 는 verify 가 덮는 파일을, 5 는 테스트가 돌리지 않는 파일을 고쳤을 때만). 묻고 멈추는 곳은 설계(1 — 설계 대화와 승인)와 사용자만 할 수 있는 행동(DB 실행 등)뿐이다 — 읽은 스킬이 시키는 그 밖의 검토 대기 · 선택 질문은 하지 않는다. 그렇게 멈출 때는 마지막 줄에 `⏸ 사용자 대기 — <이유>` 를 적는다 — 훅이 막지 않는다. 같은 이유로 막히면 사용자에게 묻는다.
