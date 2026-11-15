Orders: 7 | delivered 7 | expired 0 | timeouts 0
Instant-path deliveries only (delayed-path orders wait the finality delay by design).

### all

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 7 | 6212 | 6946 | 6946 | 6946 | 6946 |
| reactive loop: origin receipt -> Delivered seen (ms) | 7 | 3494 | 4366 | 4366 | 4366 | 4366 |
| origin inclusion: submit -> receipt (ms) | 7 | 2697 | 3141 | 3141 | 3141 | 3141 |
| chain clock: origin block -> destination block (s) | 7 | 2 | 3 | 3 | 3 | 3 |

### base->uni

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 4 | 6269 | 6946 | 6946 | 6946 | 6946 |
| reactive loop: origin receipt -> Delivered seen (ms) | 4 | 3494 | 4366 | 4366 | 4366 | 4366 |
| origin inclusion: submit -> receipt (ms) | 4 | 2580 | 3141 | 3141 | 3141 | 3141 |
| chain clock: origin block -> destination block (s) | 4 | 2 | 3 | 3 | 3 | 3 |

### uni->base

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 3 | 5737 | 6212 | 6212 | 6212 | 6212 |
| reactive loop: origin receipt -> Delivered seen (ms) | 3 | 2727 | 3515 | 3515 | 3515 | 3515 |
| origin inclusion: submit -> receipt (ms) | 3 | 2944 | 3010 | 3010 | 3010 | 3010 |
| chain clock: origin block -> destination block (s) | 3 | 1 | 2 | 2 | 2 | 2 |
