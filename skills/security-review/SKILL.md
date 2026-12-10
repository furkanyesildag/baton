---
name: security-review
description: Check code or a diff for real, reachable security issues: shell/SQL injection, path traversal, leaked secrets, missing authorization, unsafe deserialization, risky dependencies, and SSRF. Use before shipping code that handles untrusted input, credentials, files, or network requests.
---

# Security Review

Look for ways an attacker can make the code do something it should not.
Report only issues you can tie to a real input path, with a concrete
failure scenario.

## When to use

- Code that takes input from users, files, network, environment, or other
  processes.
- Changes to authentication, permissions, file handling, subprocess calls,
  database access, or outbound HTTP.
- Before a release, or when asked for a security pass.

## Steps

1. Map the trust boundaries. List where untrusted data enters (CLI args,
   HTTP params, headers, uploaded files, config from users, messages from
   other services) and where it ends up.
2. Trace each input to its sinks and check the list below.
3. For every candidate issue, confirm it is reachable: follow the real call
   path from an entry point. Drop it if the input is fully controlled by
   the operator or already validated.
4. Write up each confirmed issue (format below).

## Checklist

- Shell injection: input concatenated into a command string or passed to a
  shell. Prefer argument arrays with no shell; never interpolate.
- SQL and query injection: string-built queries. Use parameters or the
  query builder's binding.
- Path traversal: user-supplied names joined to a base directory. Resolve
  the final path and check it stays inside the base; reject `..`, absolute
  paths, and symlinks that escape.
- Secrets: keys, tokens, or passwords in source, test fixtures, config
  committed to the repo, error messages, or logs. Check what gets logged on
  failure.
- Authorization: every action on a resource checks that the caller may act
  on that specific resource, not only that they are logged in.
- Unsafe deserialization: loading untrusted data with formats or functions
  that can construct arbitrary objects or run code. Use plain data formats
  and validate the shape.
- Dependencies: new packages that are unmaintained, typo-squatted, pulled
  from unpinned URLs, or that run install scripts. Run the ecosystem's audit
  command if one exists.
- SSRF: user-controlled URLs fetched by the server. Restrict schemes and
  hosts, and block internal and metadata addresses after DNS resolution.
- Also check: unbounded input sizes, regexes with catastrophic backtracking,
  temp files with predictable names, overly broad file permissions.

## Report format

```
[high] src/upload.js:41 - path traversal
Scenario: POST name="../../.ssh/authorized_keys" writes outside uploads/.
Fix: resolve the path and reject it unless it starts with the uploads dir.
```

Severity: `critical` (remote, no auth, serious impact), `high`, `medium`,
`low`.

## Don't

- Don't list theoretical issues without a reachable path.
- Don't pad the report with generic advice or best-practice lists.
- Don't print or copy real secrets you find; give the location only.
- Don't call something safe because it is "internal" without checking who
  can reach it.

## Done when

- Every entry point in scope has been traced to its sinks.
- Each reported issue has location, severity, scenario, and fix.
- If nothing is found, say so plainly and list what was checked.
