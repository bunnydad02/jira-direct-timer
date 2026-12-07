const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {auditUserscript, auditWorkflows, auditLockfile, scanSecrets} = require('./security-audit.cjs');

const source = fs.readFileSync(path.join(__dirname, '..', 'jira-workspace-timer.user.js'), 'utf8');
const mutate = (from, to) => {
    assert.ok(source.includes(from), `fixture anchor missing: ${from}`);
    return source.replace(from, to);
};

test('current userscript passes the audit', () => {
    assert.deepEqual(auditUserscript(source), []);
});

test('privileged metadata changes are reported', () => {
    for (const [from, to, expected] of [
        ['// @grant        none', '// @grant        GM_xmlhttpRequest', /@grant/],
        ['// @match        https://jira.alza.cz/*', '// @match        https://*/*', /@match/],
        ['// @run-at', '// @connect      evil.example\n// @run-at', /@connect/],
        ['// @run-at', '// @require      https://cdn.example/x.js\n// @run-at', /@require/],
        ['// @downloadURL  https://raw.githubusercontent.com/bunnydad02/jira-direct-timer/main/', '// @downloadURL  https://raw.githubusercontent.com/bunnydad02/jira-direct-timer/other/', /@downloadURL/]
    ]) {
        assert.match(auditUserscript(mutate(from, to)).join('\n'), expected);
    }
});

test('dynamic HTML, code evaluation and foreign network targets are reported', () => {
    const body = "'use strict';";
    for (const [snippet, expected] of [
        ['panel.innerHTML = `<b>${value.issue}</b>`;', /innerHTML/],
        ["panel.innerHTML = '<b>' + title;", /innerHTML/],
        ['panel.insertAdjacentHTML("beforeend", title);', /insertAdjacentHTML/],
        ['eval(text);', /eval/],
        ['new Function(text)();', /new Function/],
        ["setTimeout('run()', 5);", /timer/],
        ["request('https://evil.example/rest/api/2/myself');", /request\(\)/],
        ["fetch('/rest/api/2/myself');", /fetch\(\)/],
        ["const target = 'https://evil.example/collect';", /absolute URL/]
    ]) {
        assert.match(auditUserscript(mutate(body, `${body}\n    ${snippet}`)).join('\n'), expected, snippet);
    }
});

test('workflow actions must be pinned to a full commit SHA', () => {
    const sha = 'a'.repeat(40);
    const problems = auditWorkflows([['ci.yml', [
        'permissions: {}',
        `      - uses: actions/setup-node@${sha} # v4.4.0`,
        '      - uses: ./.github/actions/local',
        '      - uses: actions/setup-node@v4',
        `        uses: actions/cache@${sha.slice(1)}`
    ].join('\n')]]);
    assert.deepEqual(problems, [
        'ci.yml:4: action must be pinned to a full commit SHA: actions/setup-node@v4',
        `ci.yml:5: action must be pinned to a full commit SHA: actions/cache@${sha.slice(1)}`
    ]);
});

test('workflow hardening issues are reported', () => {
    const checkout = `actions/checkout@${'b'.repeat(40)}`;
    const report = lines => auditWorkflows([['ci.yml', lines.join('\n')]]).join('\n');
    assert.equal(report([
        'permissions:',
        '  contents: read',
        'jobs:',
        '  test:',
        '    steps:',
        `      - uses: ${checkout}`,
        '        with:',
        '          persist-credentials: false',
        '      - name: Named checkout',
        `        uses: ${checkout}`,
        '        with:',
        '          fetch-depth: 0',
        '          persist-credentials: false',
        '      - run: echo "$TITLE"',
        '        env:',
        '          TITLE: ${{ github.sha }}'
    ]), '');
    assert.match(report(['on: push']), /top-level least-privilege permissions/);
    assert.match(report(['permissions: {}', `      - uses: ${checkout}`, '      - run: npm test', '        with:', '          persist-credentials: false']),
        /ci\.yml:2: actions\/checkout must set persist-credentials: false/);
    assert.match(report(['permissions: {}', 'on:', '  pull_request_target:']), /ci\.yml:3: privileged trigger/);
    assert.match(report(['permissions: {}', 'on: [push, workflow_run]']), /ci\.yml:2: privileged trigger/);
    assert.match(report(['permissions: {}', 'on:', '  - workflow_run']), /ci\.yml:3: privileged trigger/);
    assert.equal(report(['permissions: {}', '# never use pull_request_target here']), '');
    assert.match(report(['permissions: {}', '      - run: echo "${{ github.event.pull_request.title }}"']), /ci\.yml:2: untrusted .*script injection/);
    assert.match(report(['permissions: {}', '      - run: git switch ${{ github.head_ref }}']), /ci\.yml:2: untrusted/);
});

test('workflow downloads must stay on HTTPS and npx must not install on demand', () => {
    const report = lines => auditWorkflows([['ci.yml', ['permissions: {}', ...lines].join('\n')]]).join('\n');
    assert.equal(report([
        "          curl --proto '=https' --proto-redir '=https' -fsSLo tool.tgz \"https://example.test/tool.tgz\"",
        '      - run: npm run install:browsers -- --with-deps',
        '# npx is not used here'
    ]), '');
    assert.match(report(['          curl -fsSLo tool.tgz "https://example.test/tool.tgz"']), /ci\.yml:2: curl downloads must restrict protocols/);
    assert.match(report(["      - run: curl --proto '=https' -fsSL https://example.test"]), /ci\.yml:2: curl downloads/);
    assert.match(report(['      - run: npx playwright install --with-deps chromium']), /ci\.yml:2: npx may install packages/);
});

test('metadata parsing trims values and long or malformed input stays fast', () => {
    assert.deepEqual(auditUserscript(mutate('// @grant        none', '// @grant        none   ')), []);
    assert.match(auditUserscript(`${source}\npanel.innerHTML = title`).join('\n'), /innerHTML/,
        'an assignment without a trailing semicolon is still reported');
    const started = Date.now();
    assert.deepEqual(auditUserscript(`${source}${'\n'.repeat(50000)}`), []);
    assert.match(auditUserscript(`${source}\npanel.innerHTML =${' '.repeat(50000)}`).join('\n'), /innerHTML/);
    assert.match(auditUserscript(mutate('// @run-at', `// @connect${' '.repeat(50000)}x\n// @run-at`)).join('\n'), /@connect/);
    assert.ok(Date.now() - started < 2000, 'audit regular expressions must not backtrack quadratically');
});

test('repository workflows and lockfile pass the audit', () => {
    const workflowDir = path.join(__dirname, 'workflows');
    const workflows = fs.readdirSync(workflowDir).map(name => [name, fs.readFileSync(path.join(workflowDir, name), 'utf8')]);
    assert.ok(workflows.length > 0);
    assert.deepEqual(auditWorkflows(workflows), []);
    assert.deepEqual(auditLockfile(fs.readFileSync(path.join(__dirname, '..', 'package-lock.json'), 'utf8')), []);
});

test('lockfile entries must come from the npm registry with sha512 integrity', () => {
    const lock = packages => JSON.stringify({lockfileVersion: 3, packages: {'': {name: 'app'}, ...packages}});
    const integrity = `sha512-${'A'.repeat(86)}==`;
    assert.deepEqual(auditLockfile(lock({
        'node_modules/ok': {resolved: 'https://registry.npmjs.org/ok/-/ok-1.0.0.tgz', integrity},
        'node_modules/linked': {link: true, resolved: '../linked'},
        'node_modules/git': {resolved: 'git+ssh://git@github.com/evil/git.git#abc', integrity},
        'node_modules/mirror': {resolved: 'https://registry.evil.example/mirror/-/mirror-1.0.0.tgz', integrity},
        'node_modules/weak': {resolved: 'https://registry.npmjs.org/weak/-/weak-1.0.0.tgz', integrity: 'sha1-abc='},
        'node_modules/bare': {}
    })), [
        'package-lock.json: node_modules/git must resolve from https://registry.npmjs.org/; found git+ssh://git@github.com/evil/git.git#abc',
        'package-lock.json: node_modules/mirror must resolve from https://registry.npmjs.org/; found https://registry.evil.example/mirror/-/mirror-1.0.0.tgz',
        'package-lock.json: node_modules/weak must pin a sha512 integrity hash',
        'package-lock.json: node_modules/bare must resolve from https://registry.npmjs.org/; found (missing)',
        'package-lock.json: node_modules/bare must pin a sha512 integrity hash'
    ]);
    assert.deepEqual(auditLockfile(JSON.stringify({lockfileVersion: 1, dependencies: {}})), ['package-lock.json must use lockfileVersion 2 or newer']);
});

test('obvious secrets are reported with their location', () => {
    const token = ['ghp', '_', 'a'.repeat(36)].join('');
    assert.deepEqual(scanSecrets([['notes.md', `ok\nurl https://user:${'p'.repeat(8)}@jira.example\n${token}`]]),
        ['notes.md:2: possible credentials in URL', 'notes.md:3: possible GitHub token']);
    const jwtPart = 'eyJ' + 'x'.repeat(12);
    assert.deepEqual(scanSecrets([['a.env', ['npm', '_', 'b'.repeat(36)].join('')], ['b.js', ['AI', 'za', 'c'.repeat(35)].join('')], ['c.txt', `${jwtPart}.${jwtPart}.${'s'.repeat(12)}`]]),
        ['a.env:1: possible npm token', 'b.js:1: possible Google API key', 'c.txt:1: possible JSON Web Token']);
    assert.deepEqual(scanSecrets([['README.md', 'Nikdy nevkladej token do skriptu ani URL.']]), []);
});
