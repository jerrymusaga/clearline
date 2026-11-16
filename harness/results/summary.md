Orders: 30 | delivered 30 | expired 0 | timeouts 0
Instant-path deliveries only (delayed-path orders wait the finality delay by design).

### all

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 30 | 6258 | 7488 | 8808 | 10042 | 10042 |
| reactive loop: origin receipt -> Delivered seen (ms) | 30 | 2775 | 4301 | 4322 | 4915 | 4915 |
| origin inclusion: submit -> receipt (ms) | 30 | 3125 | 4774 | 5521 | 6211 | 6211 |
| chain clock: origin block -> destination block (s) | 30 | 2 | 3 | 3 | 3 | 3 |

### base->uni

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 15 | 6439 | 7646 | 8808 | 8808 | 8808 |
| reactive loop: origin receipt -> Delivered seen (ms) | 15 | 3635 | 4322 | 4915 | 4915 | 4915 |
| origin inclusion: submit -> receipt (ms) | 15 | 3044 | 3772 | 3893 | 3893 | 3893 |
| chain clock: origin block -> destination block (s) | 15 | 2 | 3 | 3 | 3 | 3 |

### uni->base

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 15 | 6024 | 7030 | 10042 | 10042 | 10042 |
| reactive loop: origin receipt -> Delivered seen (ms) | 15 | 2461 | 3070 | 3831 | 3831 | 3831 |
| origin inclusion: submit -> receipt (ms) | 15 | 3349 | 5521 | 6211 | 6211 | 6211 |
| chain clock: origin block -> destination block (s) | 15 | 1 | 2 | 2 | 2 | 2 |
