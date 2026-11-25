Orders: 100 | delivered 100 | expired 0 | timeouts 0
Instant-path deliveries only (delayed-path orders wait the finality delay by design).

### all

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 100 | 5467 | 6452 | 7123 | 21096 | 35937 |
| reactive loop: origin receipt -> Delivered seen (ms) | 100 | 3078 | 3995 | 4351 | 7187 | 28721 |
| origin inclusion: submit -> receipt (ms) | 100 | 2397 | 4056 | 4515 | 14112 | 17922 |
| chain clock: origin block -> destination block (s) | 100 | 1 | 3 | 3 | 3 | 3 |

### base->uni

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 50 | 5268 | 6036 | 6150 | 6469 | 6469 |
| reactive loop: origin receipt -> Delivered seen (ms) | 50 | 3473 | 4200 | 4506 | 4659 | 4659 |
| origin inclusion: submit -> receipt (ms) | 50 | 1694 | 2118 | 2364 | 2526 | 2526 |
| chain clock: origin block -> destination block (s) | 50 | 2 | 3 | 3 | 3 | 3 |

### uni->base

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 50 | 5715 | 7123 | 16548 | 35937 | 35937 |
| reactive loop: origin receipt -> Delivered seen (ms) | 50 | 2657 | 3217 | 3418 | 28721 | 28721 |
| origin inclusion: submit -> receipt (ms) | 50 | 2890 | 4515 | 7216 | 17922 | 17922 |
| chain clock: origin block -> destination block (s) | 50 | 1 | 1 | 2 | 2 | 2 |
