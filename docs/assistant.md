# Question box and trip helper

## Question box

```mermaid
sequenceDiagram
  User->>API: question
  API->>PostgreSQL: records and help pages this user may see
  API->>Python: question and those facts only
  Python-->>API: answer with numbered sources
  API-->>User: text, piece by piece
```

- The access rule is in the SQL, so facts a user may not see are never loaded.
- By default a built-in writer makes answers from the facts. It matches words, so it does not understand every sentence.
- Set `ASSIST_BASE_URL`, `ASSIST_MODEL` and `ASSIST_API_KEY` to use a language model server. It gets 3 tries of 8 seconds, then the built-in writer takes over. Answers that cite unknown sources are thrown away.
- Question text is not stored. Time, result, sources and token count are.
- Instructions: `services/tracking/app/prompts/answer-v1.txt`. For a change, add `answer-v2.txt` and change `PROMPT_VERSION`. To go back, change it back.
- Help-page search uses 256-number word vectors in a normal PostgreSQL array. This is enough for a few hundred pages; use pgvector for more.

## Trip helper

`observe → plan → await_approval → execute → done`, or `rejected`, or `escalated` when a person must act.

It uses fixed rules, not a language model: most urgent shipments first, smallest vehicle that fits, first free driver. It saves every step and never creates a trip until a dispatcher approves that exact plan.

| Tool | Type | Roles |
| --- | --- | --- |
| `find_shipments` | read | everyone, own records only |
| `free_fleet` | read | dispatcher, admin |
| `preview_route` | read | dispatcher |
| `create_trip` | write, needs approval | dispatcher |

Read tools are also available at `/api/v1/helper/mcp` in Model Context Protocol format.

## Quality check

`apps/api/test/golden.json` has 12 fixed questions, including tricks and other people's records. All must pass; results are written to `apps/api/test-results/golden.json`. They test the built-in writer. Test again, with people reading the answers, before using a language model.

## Turn it off

Set `ASSIST_ENABLED=false`. Everything else keeps working.
