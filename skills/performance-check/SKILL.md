---
name: performance-check
description: Speed up code by measuring first: profile and benchmark with realistic data, find the hot path, fix the biggest cost, re-measure, and keep the benchmark. Use when something is slow, uses too much memory, or before and after a change that could affect performance.
---

# Performance Check

Intuition about what is slow is usually wrong. Measure, change the one thing
that costs the most, and measure again.

## When to use

- A user or test reports that something is slow or memory-hungry.
- A change touches a loop, query, or code path that runs often or on large
  inputs.
- Before claiming an optimization helped.

## Steps

1. Define the target. Name the operation, the metric (latency, throughput,
   memory, startup time), and what "fast enough" means. Without a target,
   you do not know when to stop.
2. Build a realistic workload. Use production-sized inputs or a generator
   that matches real shape and size. Tiny inputs hide quadratic behaviour.
3. Write a repeatable benchmark: a script or test that runs the operation
   several times, discards warm-up runs, and reports median and spread.
   Record the environment (machine, versions, flags).
4. Get a baseline. Run it several times and note the numbers.
5. Profile. Use the language's profiler or the OS's sampling tools to see
   where time or memory actually goes. For I/O-bound work, count queries,
   requests, and file reads, and time them.
6. Find the hot path: the few functions or calls that account for most of
   the cost. Common causes are repeated work inside loops, N+1 queries,
   unneeded serialization, large copies, missing indexes, and blocking I/O
   done serially.
7. Fix the biggest cost first with the simplest change that removes it:
   better algorithm or data structure, batching, caching with a clear
   invalidation rule, doing less work.
8. Re-run tests for correctness, then re-run the benchmark. Compare against
   the baseline. Keep the change only if the gain is real and outside the
   noise.
9. Repeat from step 5 until you meet the target or gains stop being worth
   the complexity.
10. Keep the benchmark in the repo with a short note on how to run it.

## Don't

- Don't optimize without a baseline number.
- Don't micro-optimize code that is not on the hot path.
- Don't trust a single run; variance can be larger than your gain.
- Don't trade correctness or readability for gains nobody needs.
- Don't add a cache without deciding how and when it is invalidated.
- Don't benchmark with debug builds or logging turned up if production
  runs without them.

## Done when

- Before and after numbers are recorded with the same workload and setup.
- The target is met, or you explain why further gains are not worth it.
- Tests pass, and the benchmark is committed alongside the change.
