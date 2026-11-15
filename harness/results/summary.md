Orders: 4 | delivered 4 | expired 0 | timeouts 0
Instant-path deliveries only (delayed-path orders wait the finality delay by design).

### all

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 4 | 6815 | 21073 | 21073 | 21073 | 21073 |
| reactive loop: origin receipt -> Delivered seen (ms) | 4 | 2461 | 13051 | 13051 | 13051 | 13051 |
| origin inclusion: submit -> receipt (ms) | 4 | 3364 | 8022 | 8022 | 8022 | 8022 |
| chain clock: origin block -> destination block (s) | 4 | 1 | 2 | 2 | 2 | 2 |

### base->uni

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 2 | 6815 | 21073 | 21073 | 21073 | 21073 |
| reactive loop: origin receipt -> Delivered seen (ms) | 2 | 3451 | 13051 | 13051 | 13051 | 13051 |
| origin inclusion: submit -> receipt (ms) | 2 | 3364 | 8022 | 8022 | 8022 | 8022 |
| chain clock: origin block -> destination block (s) | 2 | 2 | 2 | 2 | 2 | 2 |

### uni->base

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 2 | 5413 | 8228 | 8228 | 8228 | 8228 |
| reactive loop: origin receipt -> Delivered seen (ms) | 2 | 2134 | 2461 | 2461 | 2461 | 2461 |
| origin inclusion: submit -> receipt (ms) | 2 | 2952 | 6094 | 6094 | 6094 | 6094 |
| chain clock: origin block -> destination block (s) | 2 | 1 | 1 | 1 | 1 | 1 |
