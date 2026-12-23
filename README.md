# FreeLLMAPI public evaluation

One-off, public and synthetic evaluation for `I5D-MULTI-MODEL-COST-OPTIMIZATION-001`.

- No i5D source or product repository.
- No GitHub or provider secrets.
- No paid models or fallback routes.
- GitHub-hosted ephemeral runner only.
- FreeLLMAPI pinned to commit `db63fad4afe6d725cd9a5efac72f332d76b05034`.
- Two explicitly curated Kilo `:free` models.

The workflow produces a JSON artifact and terminates the runtime at job end.

`codex-self-model.yml` is a separate one-off proof that the leading Codex CLI
process itself can use the curated Nemotron Ultra route through FreeLLMAPI,
make its own free-vs-OpenAI decision, and resume the same session at a Git
checkpoint. It uses no OpenAI credential and uploads only a filtered result.

