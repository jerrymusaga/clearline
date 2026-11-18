Orders: 54 | delivered 54 | expired 0 | timeouts 0
Instant-path deliveries only (delayed-path orders wait the finality delay by design).

### all

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 54 | 6499 | 9403 | 9606 | 11370 | 11370 |
| reactive loop: origin receipt -> Delivered seen (ms) | 54 | 2776 | 3818 | 4213 | 5266 | 5266 |
| origin inclusion: submit -> receipt (ms) | 54 | 3674 | 5532 | 6613 | 9055 | 9055 |
| chain clock: origin block -> destination block (s) | 54 | 2 | 3 | 3 | 3 | 3 |

### base->uni

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 27 | 7106 | 9302 | 9403 | 9511 | 9511 |
| reactive loop: origin receipt -> Delivered seen (ms) | 27 | 3371 | 4141 | 4213 | 4402 | 4402 |
| origin inclusion: submit -> receipt (ms) | 27 | 3734 | 5137 | 6504 | 7017 | 7017 |
| chain clock: origin block -> destination block (s) | 27 | 2 | 3 | 3 | 3 | 3 |

### uni->base

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 27 | 5970 | 9606 | 10297 | 11370 | 11370 |
| reactive loop: origin receipt -> Delivered seen (ms) | 27 | 2489 | 3642 | 3684 | 5266 | 5266 |
| origin inclusion: submit -> receipt (ms) | 27 | 3341 | 5955 | 6613 | 9055 | 9055 |
| chain clock: origin block -> destination block (s) | 27 | 1 | 2 | 2 | 2 | 2 |
