# Jira Local Workspace: timer handoff

## Scope

The project contains one Tampermonkey userscript: the standalone Jira worklog
timer in `jira-workspace-timer.user.js`, with regression tests in
`jira-workspace-timer.test.cjs`. Keep the project timer-only.

The timer runs on `https://jira.alza.cz/*`, uses the existing Jira session, and
saves worklogs directly to Jira. It does not synchronize with or control
Clockify. It hides the legacy `#timer-sidebar` visually, but does not uninstall
the server plugin, stop its timers, or disable its scripts/network requests.
Users should stop competing timers and avoid duplicate time entries.

No build, package manager, API key, server component, or Clockify account is
required. The userscript has no grants and initializes only in the top-level
page. Preserve its name, namespace, storage key, lock name, and worklog marker
for compatibility with installed copies and saved timer state.

## Behavior to preserve

- `START` starts on the open issue. If another issue is tracked, save that
  timer first and start the selected issue at the prior timer's end time.
  Navigation alone never switches timers. The open issue is the `/browse/<KEY>`
  path key; `selectedIssue` applies only when the path names no issue (boards,
  backlogs), then the `ajs-issue-key` meta tag. The panel does not show a
  separate write-target label.
- `STOP` stops and saves the tracked issue. `CANCEL` discards only the current
  unsaved timer; it never deletes a saved Jira worklog. Actions have no
  confirmation dialogs.
- `ADD MINUTES` accepts positive whole minutes and records against the open
  issue, ending at submission time. Enter submits as well as the button.
  Independent manual entry does not change a running timer; intervals can
  overlap, so users must avoid recording the same time twice.
  `0` or a blank field (also in favorites `+min`) is a deliberate no-op
  (1.18.1): no lock, no POST, no panel error, unchanged timer; show the
  `data-toast="empty"` toast and clear the field.
  A number input reports typed text as blank with `validity.badInput`; that
  stays a validation error. Validation errors (`InputError`) omit the
  duplicate-write warning appended to real write failures.
- `AUTO` is disabled by default and starts at 10 minutes. When enabled, observe
  successful Jira REST issue creation responses from `fetch` and
  `XMLHttpRequest` whose resolved URL has the Jira page's own origin, then
  record the configured duration on the returned issue
  key. Also observe the same-origin Jira Server creation forms
  `/secure/QuickCreateIssue.jspa`, `/secure/CreateIssueDetails.jspa` and
  `/secure/CreateSubTaskIssueDetails.jspa`
  (including Sub-task Bug), whose JSON response returns `issueKey`.
  Only POST submission is observed, not form initialization; require a valid
  returned key before queuing a worklog. Issue creation
  outside this Jira page is not observed. Automatic worklogs must not overwrite
  or alter the active timer. The `auto` button shows the saved state without
  opening settings (`data-state` `on` in bold green with a filled dot, `off`
  with a hollow grey dot, `error` in red as `auto !` for corrupted settings).
  Keep the label compact so the ADD MINUTES row does not wrap; minutes appear
  only in its title/aria-label. Unsaved dialog changes do not affect it.
- Elapsed time is based on wall-clock timestamps and refreshes every 100ms.
  Jira worklogs have a one-minute minimum; longer durations are rounded down
  to whole minutes. Because `render()` runs on every tick, write DOM text,
  properties and attributes through `update()`/`updateAttr()` so unchanged
  values emit no DOM mutations (Chromium test "Unchanged renders do not
  mutate the DOM"); only the clock text changes once per second.
- The 240px panel (390px while favorites are open, constrained by the viewport)
  uses green for the open tracked issue, blue for a different
  tracked issue, and red when idle. Issue and title link to the tracked issue.
  The current issue's all-pages worklog total for the signed-in user appears
  below the clock, with that user's total including subtasks in parentheses
  only when exact seconds differ. Resolve the user via `/rest/api/2/myself`
  and match worklog `author` by shared stable `key`, `accountId`, or `name`
  (in that priority order), never by display name or `updateAuthor`.
  Enumerate `fields=subtasks` and page through each child's worklogs using
  the same author filter; Jira's aggregate time fields include other users
  and must not supply personal totals. Missing identities, malformed subtask
  lists, or unreadable worklogs are visible errors, not zero/partial totals.
- Favorites: the `favorites N` chip next to "Jira timer" opens a
  section above the timer (the chip hides while open; × closes it).
  Favorite issues use two-column cards, or one column on narrow screens, with
  title/project details and inline minute, start/stop, and menu actions.
  It is the only path that acts on a non-open issue, and only on an explicit
  click: per-card `+min` (type directly; ✓/Enter writes, same
  rules as ADD MINUTES, never alters a running timer), `▶` (same switch rules
  as START, then collapse with a 0.45s animation, immediate under reduced
  motion; on failure stay open with the error), `■` on the tracked row
  (same as STOP). The `⋯` menu offers a local custom title (including emoji),
  reset to the original, and removal. Show the task title first and the Jira
  project name and issue key underneath. Fetch project names read-only per
  issue; on failure show the project key and error with a retry in the menu.
  `+` opens a
  search via `/rest/api/2/issue/picker` (>= 2 chars, 250ms debounce, stale
  responses dropped, response shape verified only against mocks). Result
  names open `/browse/<KEY>` in a new tab and store nothing; only the result's
  `+` stores it and clears the search. Results float as an absolute dropdown
  over the list (the panel is bottom-anchored, so inline results would move
  the search field); the list stays visible. Search errors render inside the
  dropdown and the limit note sits directly under the field. The search field's own × closes
  only the search (as does Escape). Limit is 10: when full, the search
  input is disabled with a visible explanation and `addFavorite` still throws.
- Save/discard confirmations are transient, separate toasts. Saved toasts show
  recorded duration; discarded toasts show measured duration. Do not replay
  toasts from persisted data after reload.
- Preserve remaining estimate when posting worklogs. No timer operation should
  make an unrequested write to Jira.

## Persistence and recovery

- `jira-direct-timer-v1` in Jira-origin `localStorage` stores one timer shared
  across tabs in the same browser profile and Jira origin. It is not keyed by
  Jira account. Never clear or silently replace it.
- `jira-direct-timer-auto-settings-v1` stores the opt-in flag and whole-minute
  duration. `jira-direct-timer-auto-queue-v1` stores automatic worklogs
  independently of the single timer state. Keep each queue entry pending
  before POST, verify its exact marker after an uncertain result, and never
  retry an uncertain POST when no marker is found. Surface malformed state and
  errors; do not silently discard queued entries.
- `jira-direct-timer-favorites-v1` stores an array of `{issue, title}` with
  optional `customTitle` (nonempty string up to 500 characters); old entries
  remain valid and the original title is never replaced by the custom title
  (max 10, unique valid keys). Storage events re-render other tabs. A
  malformed list is reported (chip shows `!`) and never overwritten.
- `jira-direct-timer-sync-v1` is a Jira personal preference read/written via
  same-origin `/rest/api/2/mypreferences`. Its compact payload contains only
  favorite issue keys and AUTO enabled/minutes, and must stay within 255
  characters. Custom favorite names, the active timer and worklog queues are
  not synchronized. `jira-direct-timer-sync-owner-v1` binds local sync data to
  the signed-in Jira user using a stable key/accountId/name. A valid remote
  preference hydrates an empty device (zero local favorites) by default.
  Existing unbound favorites or a different account binding must never be
  automatically uploaded or replaced. If the server contains favorites, show
  one floating synchronization prompt with “Synchronizovat oblíbené” and an
  optional “Nahradit aktuálně uložené oblíbené” checkbox. The default adds
  server favorites to this device; replace removes local favorites not present
  on the server. There is no defer action.
  Recheck the signed-in identity before automatic preference writes, and pause
  for an explicit choice if the account changes while a tab remains open.
  Upload must validate any existing remote value before replacing it. Read,
  access and validation errors preserve local data and never overwrite invalid
  remote data. Local changes arriving during an async download must not be
  overwritten. Later changes are last-write-wins; Jira preferences do not
  provide a cross-device lock. If the payload is too large or a request fails,
  show the error and keep local behavior available; reload Jira to retry after
  an access/network error.
- The base record contains `id`, `issue`, `started`, `ended`, and `phase`.
  Preserve compatibility with optional legacy fields including `title`,
  `nextIssue`, `manualNext`, `manual`, `worklogId`, `recordedSeconds`,
  `completedAt`, and `manualEntry`.
- Phases are `running`, `stopped`, `pending`, and `saved`. Persist `pending`
  before POST. Serialize mutations with `navigator.locks.request`; if locks
  are unavailable or busy, show an error rather than writing unsafely.
- Worklogs include `[jira-direct-timer:<id>]`. Before recovery, page through
  Jira worklogs looking for that exact marker on a worklog authored by the
  signed-in user (same `isOwnWorklog` identity rules as totals); another
  user's worklog with the marker never confirms a save. Identity is read only
  when a marker is found; if it is then unavailable, report an error without
  POSTing. If found, confirm the save.
  If not found after an uncertain POST, report the issue and do not retry
  automatically; the user must inspect Jira's Work log to avoid duplicates.
- Preserve `nextIssue` and `manualNext` intent across failures. An independent
  `manualEntry` persists under its running parent; do not remove it until its
  save is confirmed. While unresolved, block actions that could overwrite it.
- Keep pending-write errors visible. Routine saving should not flash transient
  recovery controls; render a pre-action snapshot while a local action is busy
  and render persisted state immediately on completion or error.
- Read-only worklog totals page through the issue endpoint, surface errors,
  and invalidate cached totals after a confirmed save.
- Do not clear site data, switch Jira users, or create diagnostic worklogs
  during maintenance. Tests must use mocks and must not contact Jira.

## Validation and release

Run from the repository root on Windows:

```powershell
node --check .\jira-workspace-timer.user.js
node .\jira-workspace-timer.test.cjs
```

Tests use Node built-ins and simulated DOM, storage, time, locks, and fetch.
They do not create real worklogs. CI runs both commands on pull requests and
pushes to `main`.

The local visual playground runs with `npm run playground` at
`http://127.0.0.1:4173` without dependencies. It executes the unmodified
userscript with injected, memory-only Jira/storage/clock/lock mocks. CSP
blocks network connections, the loopback server rejects writes, and panel
links are intercepted locally. Refresh discards all fixture data.
`tests/scenarios.js` is shared by the interactive runner and Chromium tests.
For automated browser validation, run `npm ci`, then
`npx playwright install chromium`, then `npm test` (Node and browser tests).
CI also runs these browser regressions and retains failure traces/screenshots.
Do not add production test hooks or enable the userscript on localhost.
Test-only changes do not require a userscript version bump.

### Screenshots

`docs/screenshots/` holds committed PNGs of every timer state (idle, running,
other issue, toasts, errors, totals, ADD MINUTES, AUTO, favorites, lock/corrupt state)
plus a generated `README.md` gallery. `npm test` ends with
`npm run screenshots` (`playwright.screenshots.config.cjs`,
`tests/screenshots.visual.cjs`), which renders the playground with a fixed
clock, Prague timezone, reduced motion and the version label hidden, and
rewrites only images that changed visually. Removed states delete their PNG.
For every change, commit the updated PNGs; add a state for any new or changed
UI so the PR shows GitHub's before/after image diff. Past looks remain in Git
history and release tags. Images are rendered on Windows; CI renders a Linux
set as the `screenshots-linux` artifact without failing on font differences.

Release notes from `1.17.4` must contain a `## Screenshots` section embedding
the relevant images as `![description](../docs/screenshots/<name>.png)`; the files
must exist. Publishing rewrites these links to the release tag
(`raw.githubusercontent.com/<owner>/<repo>/v<version>/...`), so each Release
permanently shows that version's look.

The current userscript metadata and in-panel version are `1.20.4`. On each
release, keep `@version` and `VERSION` synchronized and retain both GitHub
update URLs. Tampermonkey updates only after a higher version is published to
the public `main` branch; a local commit alone does not publish an update.
Never put credentials in the script or update URLs.

Every user-facing version must also have authored release notes in
`releases/v<version>.md`; use `releases/v1.16.7.md` as the template. Include
the exact version heading, a `Changes` section with user-facing changes,
update instructions, and an honest validation summary. Add the notes in the
same PR as the version bump. Release validation runs in `npm test` and CI.
After successful tests on `main`, the workflow publishes the matching GitHub
Release and creates its tag at the tested commit if absent. Existing tags
are reused only when their userscript matches; published releases are never
overwritten. Test/documentation-only changes keep the current version.
If publishing fails, fix the cause and rerun `Validate userscripts` on `main`
using its manual trigger. Verify the published Release before considering a
user-facing version complete. Tampermonkey still updates from `main`, not
from the Release.

### Security review before release

- Every PR and push to `main`, plus a weekly scheduled run, executes the
  `security` job in `.github/workflows/validate.yml`:
  - `node .github/security-audit.cjs` (also part of `npm test`) fails on
    changed privileged metadata (`@match`, `@grant`, update URLs, any
    `@connect`, `@require`, `@resource`), `eval`/`new Function`/string timers,
    dynamic `innerHTML`/`insertAdjacentHTML`, `fetch` outside `request()`,
    non-relative `request()` paths, unexpected absolute URLs, workflow actions
    not pinned to a full commit SHA, `actions/checkout` without
    `persist-credentials: false`, missing top-level workflow `permissions`,
    `pull_request_target`/`workflow_run` triggers, `github.event`/`head_ref`
    expressions (script injection), lockfile entries not from
    `registry.npmjs.org` or without a sha512 integrity hash, and obvious
    secrets in tracked files. Changing an allowed value requires a deliberate,
    reviewed edit of the audit script.
  - gitleaks scans the full Git history (all refs, including removed files).
  - zizmor audits workflows and Dependabot config, online (known-vulnerable
    actions, impostor commits).
  - `npm audit --audit-level=low` (any severity, dev dependencies included),
    `npm audit signatures` (registry signatures/provenance) and OSV-Scanner on
    `package-lock.json`. Dependencies are installed with `--ignore-scripts`.
  - gitleaks, OSV-Scanner and zizmor are downloaded at pinned versions and
    verified against SHA-256 hashes in the workflow. Dependabot does not bump
    them: update version and hash together from the official release
    checksums.
- Pull requests also run Dependency Review as a step of the `security` job
  (fails on newly introduced vulnerable dependencies of any severity). The
  `codeql` job in the same workflow runs CodeQL `security-extended` for
  JavaScript and GitHub Actions on PRs, `main` and weekly; alerts appear under
  Security > Code scanning, and GitHub adds its own `CodeQL` result check.
- `tests/scenarios.js` "Security: untrusted Jira and storage text renders as
  inert text" injects HTML/script payloads via Jira summaries, project names,
  picker results, Jira error bodies, stored timer state and favorites, and
  fails if any markup or handler is created.
- Repository settings: private vulnerability reporting is enabled (see
  `SECURITY.md`), as are secret scanning with push protection, Dependabot
  alerts and Dependabot security updates. Non-provider secret patterns
  and validity checks are not available for this repository (they require a
  GitHub Secret Protection license).
- SonarQube Cloud has not been verified for this repository. For optional
  setup, the GitHub account owner or an authorized administrator should:
  1. Review the data and permissions requested by the
     [SonarQube Cloud GitHub App](https://github.com/apps/sonarcloud) before
     granting it access to this repository only. Automatic analysis lets Sonar
     read the repository, so do not import sensitive code or credentials.
  2. [Sign in with GitHub](https://docs.sonarsource.com/sonarqube-cloud/getting-started/github),
     import the GitHub account into a SonarQube Cloud organization, and import
     this repository as a project. The administrator needs permission to
     install the app and create the project.
  3. Choose the [Free plan or, if eligible, the OSS plan](https://docs.sonarsource.com/sonarqube-cloud/administering-sonarcloud/managing-subscription/subscription-plans).
     OSS supports public projects only and offers branch and PR analysis;
     Free supports PRs targeting the main branch. The repository is public,
     but public visibility alone does not establish OSS eligibility.
  4. In the project's **Administration > Analysis Method**, check eligibility
     and enable Automatic Analysis. Confirm a completed main-branch analysis
     and the Sonar check on a PR, including a fork PR when available, before
     treating the integration as working. The existing CodeQL and security
     jobs remain in place.
  5. Only after the check has actually appeared and behaved as expected,
     optionally make `SonarCloud Code Analysis` required in the `main` branch
     protection settings. Keep the existing required checks.

  [Automatic Analysis](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/automatic-analysis)
  runs outside GitHub Actions, supports GitHub fork PRs, and requires no
  `SONAR_TOKEN`, but does not import coverage or analyze non-PR branches.
  Do not add a CI-based Sonar scan while Automatic Analysis is enabled: the
  two conflict. If coverage or branch analysis is later needed, turn it off
  first and follow the [CI and fork PR guidance](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/ci-based-analysis/github-actions-for-sonarcloud).
  GitHub does not expose secrets or grant `id-token: write` to fork PRs; do
  not use `pull_request_target` or `workflow_run` to work around that policy.
  Never put tokens in chat or tracked files; CI tokens, if needed, belong in
  GitHub Actions secrets.
- Dependabot (`.github/dependabot.yml`) proposes monthly updates of the pinned
  actions and npm dev dependencies after a 7-day cooldown; keep the
  `# vX.Y.Z` comment in sync.
- PRs raising `@version` complete the release checklist in
  `.github/pull_request_template.md` and include a security review of
  `git diff v<previous>..HEAD`. File findings as issues labelled `security`.
- `main` is protected (required `test`, `security` and `codeql` checks,
  strict, admins included, no force push or deletion). Tampermonkey
  auto-updates from `main`, so anyone able to merge there can run code in
  users' Jira sessions; keep merge rights minimal.

## History and repository safety

The timer originated as a direct Jira worklog alternative after trouble with
the Clockify Jira integration. Historical service diagnostics are not proof
of current Clockify status. Do not recreate live diagnostic writes.

Use new commits; do not rewrite repository history or amend commits by
default. Existing commit subjects use `feat:`, `fix:`, `refactor:`, and
`chore:`. Do not push without explicit permission. Do not copy credentials,
Jira HTML, browser storage, tokens, or API keys into the repository.
