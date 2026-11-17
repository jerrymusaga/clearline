Orders: 32 | delivered 32 | expired 0 | timeouts 0
Instant-path deliveries only (delayed-path orders wait the finality delay by design).

### all

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 32 | 6289 | 7646 | 9329 | 10042 | 10042 |
| reactive loop: origin receipt -> Delivered seen (ms) | 32 | 2775 | 4302 | 4442 | 4915 | 4915 |
| origin inclusion: submit -> receipt (ms) | 32 | 3186 | 4887 | 5521 | 6211 | 6211 |
| chain clock: origin block -> destination block (s) | 32 | 2 | 3 | 3 | 3 | 3 |

### base->uni

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 16 | 6341 | 7646 | 8808 | 8808 | 8808 |
| reactive loop: origin receipt -> Delivered seen (ms) | 16 | 3540 | 4322 | 4915 | 4915 | 4915 |
| origin inclusion: submit -> receipt (ms) | 16 | 3044 | 3772 | 3893 | 3893 | 3893 |
| chain clock: origin block -> destination block (s) | 16 | 2 | 3 | 3 | 3 | 3 |

### uni->base

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 16 | 6024 | 9329 | 10042 | 10042 | 10042 |
| reactive loop: origin receipt -> Delivered seen (ms) | 16 | 2461 | 3831 | 4442 | 4442 | 4442 |
| origin inclusion: submit -> receipt (ms) | 16 | 3349 | 5521 | 6211 | 6211 | 6211 |
| chain clock: origin block -> destination block (s) | 16 | 1 | 2 | 2 | 2 | 2 |
