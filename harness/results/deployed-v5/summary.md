Orders: 60 | delivered 60 | expired 0 | timeouts 0
Instant-path deliveries only (delayed-path orders wait the finality delay by design).

### all

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 60 | 5928 | 9085 | 10858 | 18468 | 18468 |
| reactive loop: origin receipt -> Delivered seen (ms) | 60 | 2721 | 4400 | 5688 | 12164 | 12164 |
| origin inclusion: submit -> receipt (ms) | 60 | 2936 | 6328 | 7959 | 15909 | 15909 |
| chain clock: origin block -> destination block (s) | 60 | 2 | 3 | 3 | 3 | 3 |

### base->uni

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 31 | 6141 | 8859 | 15792 | 18468 | 18468 |
| reactive loop: origin receipt -> Delivered seen (ms) | 31 | 3189 | 5688 | 7976 | 12164 | 12164 |
| origin inclusion: submit -> receipt (ms) | 31 | 2868 | 4541 | 6367 | 15909 | 15909 |
| chain clock: origin block -> destination block (s) | 31 | 2 | 3 | 3 | 3 | 3 |

### uni->base

| metric | n | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|---|
| user-felt: submit -> funds on destination (ms) | 29 | 5530 | 10047 | 10858 | 13552 | 13552 |
| reactive loop: origin receipt -> Delivered seen (ms) | 29 | 2250 | 4291 | 5148 | 5593 | 5593 |
| origin inclusion: submit -> receipt (ms) | 29 | 3113 | 7959 | 8000 | 8655 | 8655 |
| chain clock: origin block -> destination block (s) | 29 | 1 | 2 | 2 | 2 | 2 |
