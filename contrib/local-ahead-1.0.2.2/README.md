# Local-ahead fixes for client 1.0.2.2 (contribution bundle)

This bundle is extracted from a local 1.0.2.2 deployment (`E:\蓝色星源\_运行环境\服务端`, based on upstream commit `8b6ea2cd` from 2026-12-13) without merging it into the local runtime.

It contains work that was not received by upstream as of `3953180d` (2026-12-29), excluding files already covered by merged PRs #8/#9/#10 and open PRs #12-#16.

## Contents

- `docs/修复报告_给上游_1.0.2.2+0.1.0.md` — full upstream delivery report (108 F records, 2026-12-14 ~ 12-20).
- `src/` — 34 local-only server modules (TeamV2 invite/match/ready, world area identity, mechanism/barrier helpers, growup effects, home visit/technology exp, skill priority, task sub-item, etc.).
- `test/` — 53 local-only regression tests covering those features and F-numbered fixes.
- `scripts/abyss-configs.js` — local abyss config generator.
- `keys/密钥与常量总表_1.0.2.2.txt.b64` — client 1.0.2.2 key/constant registry supplied by the contributor, Base64-encoded to avoid plain-text exposure.

## Key table decoding

The key registry is **Base64 only** (encoding/obfuscation, not cryptographic encryption — anyone can decode it). To read it:

```powershell
[IO.File]::WriteAllBytes("密钥与常量总表_1.0.2.2.txt", [Convert]::FromBase64String((Get-Content "密钥与常量总表_1.0.2.2.txt.b64" -Raw).Trim()))
```

or on Linux/macOS:

```bash
base64 -d 密钥与常量总表_1.0.2.2.txt.b64 > 密钥与常量总表_1.0.2.2.txt
```

## Important notes

- Files are placed under `contrib/` instead of `src/` on purpose: the upstream `main` branch has refactored many interfaces since 2026-12-13 (1179 commits), so these modules are **not wired into the running server** here. Treat them as a reference implementation / cherry-pick source rather than a drop-in patch.
- Running the bundled tests directly against upstream HEAD currently yields 41 pass / 135 fail due to those interface changes; most failures are upstream behavior changes, not missing files.
- The decoded key table contains client decryption keys; the contributor explicitly requested including it in Base64 form to reduce casual exposure. Do not redistribute further without the contributor's consent.
