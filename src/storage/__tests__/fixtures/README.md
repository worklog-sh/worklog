# fixtures

`concurrent-worker.ts` is a small program the tests start several copies of at once. Each copy reads, writes, or acts like a Git hook, then prints its result as one line of JSON.

**Rule:** in Git hook mode it must behave exactly like a real hook.
