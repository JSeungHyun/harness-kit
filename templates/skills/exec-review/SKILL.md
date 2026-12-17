---
name: exec-review
description: 검증 전용 — 지금 바뀐 코드에 verify · 정확성 리뷰(code-review) · ponytail 과설계 리뷰만 돈다. 사용자가 /exec-review 로 부를 때만 쓴다
disable-model-invocation: true
hooks:
  Stop:
    - hooks:
        - type: command
          command: 'node "${CLAUDE_PROJECT_DIR}/.harness/tools/cycle-gate.mjs"'
          timeout: 30
---

# /exec-review — 검증만

대상: $ARGUMENTS (비면 작업 트리 diff, 없으면 직전 커밋)

설계 · 구현은 하지 않는다. 사용자 스킬 ponytail-review 는 **Skill 도구가 아니라 파일로 읽는다**(정확성 리뷰 `code-review` 는 Skill 도구로 부른다) — `node .harness/tools/cycle-skill.mjs user ponytail-review` 가 낸 경로를 Read 한다(플러그인을 꺼 둬도 된다).

1. `node .harness/tools/verify.mjs` 를 exit 0 까지(실패면 고치고 다시).
2. 정확성 리뷰 — 항상. Skill 도구로 `code-review` 를 인자 `medium --include-nits <대상 코드 파일>` 로 부른다(`--include-nits` 를 빼면 루트 지시 파일에 적힌 저장소 관례 위반이 걸러져 돌아오지 않는다). 백그라운드로 돌면 기다리는 동안 3 을 한다. 결함 지적은 고치고 1 을 다시 한다. 고치지 않는 지적은 이유를 보고에 적는다.
3. 과설계 리뷰 — `user ponytail-review` 를 대상 diff 에 적용한다. 지울 것은 반영하고 1 을 다시 한다.
4. 보고 — verify 마지막 줄 · 정확성 리뷰가 찾은 것 · 고친 것 · 남긴 것 한 줄씩 · 리뷰의 `net: -N lines possible.` 줄(또는 `Lean already.`) · 작업 파일 목록 · 그래프 기록(`graph.md` 그대로).

수정이 없어도 1 · 2 · 3 이 없으면 종료 훅(cycle-gate)이 되돌린다. 사용자 행동을 기다리며 멈출 때는 마지막 줄에 `⏸ 사용자 대기 — <이유>` 를 적는다 — 훅이 막지 않는다. 같은 이유로 막히면 사용자에게 묻는다.
