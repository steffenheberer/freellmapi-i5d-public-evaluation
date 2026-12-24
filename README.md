# FreeLLMAPI public evaluation

One-off, public and synthetic evaluation for `I5D-MULTI-MODEL-COST-OPTIMIZATION-001`.

- No i5D source or product repository.
- No GitHub or provider secrets.
- No paid models or fallback routes.
- GitHub-hosted ephemeral runner only.
- FreeLLMAPI pinned to commit `db63fad4afe6d725cd9a5efac72f332d76b05034`.
- Two explicitly curated Kilo `:free` models.

The workflow produces a JSON artifact and terminates the runtime at job end.

## Windows status

The official Windows `launch-codex` reached the gateway. In the [public pool run](https://github.com/steffenheberer/freellmapi-i5d-public-evaluation/actions/runs/51500462670), Kilo Nemotron Super VL logged no inference, OVH GPT-OSS 120B completed one tool action before HTTP 429, and Kilo Nemotron Lightning produced no result file. The [focused Lightning run](https://github.com/steffenheberer/freellmapi-i5d-public-evaluation/actions/runs/51501745478) also produced no file. Both runs recorded zero OpenAI inference requests.

For the [public README task](https://github.com/steffenheberer/freellmapi-i5d-public-evaluation/actions/runs/51503092483), OVH GPT-OSS 120B returned this status draft and marked the task complete. That run demonstrated text-only documentation work with two free gateway requests and zero OpenAI inference requests. It did not establish reliable file-writing tool use or weekly quota savings.

`codex-self-model.yml` is a separate one-off proof that the leading Codex CLI
process itself can use the curated Nemotron Ultra route through FreeLLMAPI,
make its own free-vs-OpenAI decision, and resume the same session at a Git
checkpoint. It uses no OpenAI credential and uploads only a filtered result.

