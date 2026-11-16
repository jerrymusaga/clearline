Orders: 10 | delivered 10 | expired 0 | timeouts 0
Instant-path deliveries only (delayed-path orders wait the finality delay by design).

### all

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 10 | 5864 | 8228 | 21073 | 21073 | 21073 |
| reactive loop: origin receipt -> Delivered seen (ms) | 10 | 2679 | 3451 | 13051 | 13051 | 13051 |
| origin inclusion: submit -> receipt (ms) | 10 | 3152 | 6094 | 8022 | 8022 | 8022 |
| chain clock: origin block -> destination block (s) | 10 | 2 | 2 | 2 | 2 | 2 |

### base->uni

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 5 | 6672 | 21073 | 21073 | 21073 | 21073 |
| reactive loop: origin receipt -> Delivered seen (ms) | 5 | 3289 | 13051 | 13051 | 13051 | 13051 |
| origin inclusion: submit -> receipt (ms) | 5 | 3364 | 8022 | 8022 | 8022 | 8022 |
| chain clock: origin block -> destination block (s) | 5 | 2 | 2 | 2 | 2 | 2 |

### uni->base

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 5 | 5541 | 8228 | 8228 | 8228 | 8228 |
| reactive loop: origin receipt -> Delivered seen (ms) | 5 | 2461 | 2679 | 2679 | 2679 | 2679 |
| origin inclusion: submit -> receipt (ms) | 5 | 2952 | 6094 | 6094 | 6094 | 6094 |
| chain clock: origin block -> destination block (s) | 5 | 1 | 2 | 2 | 2 | 2 |
