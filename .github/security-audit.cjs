'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const UPDATE_URL = 'https://raw.githubusercontent.com/bunnydad02/jira-direct-timer/main/jira-workspace-timer.user.js';
// Any change to these privileged metadata lines must be reviewed and then reflected here deliberately.
const EXPECTED_METADATA = {
    match: ['https://jira.alza.cz/*'],
    grant: ['none'],
    updateURL: [UPDATE_URL],
    downloadURL: [UPDATE_URL]
};
const FORBIDDEN_METADATA = ['connect', 'require', 'resource', 'include', 'exclude-match', 'sandbox', 'inject-into'];
const ALLOWED_ABSOLUTE_URLS = [/^https:\/\/jira\.alza\.cz\/browse\/$/, /^https:\/\/github\.com\/bunnydad02\/jira-direct-timer$/];
const FORBIDDEN_CODE = [
    [/\beval\s*\(/, 'eval()'],
    [/\bnew\s+Function\b/, 'new Function'],
    [/\bFunction\s*\(/, 'Function()'],
    [/\b(?:setTimeout|setInterval)\s*\(\s*['"`]/, 'string-evaluating timer'],
    [/\.insertAdjacentHTML\s*\(/, 'insertAdjacentHTML'],
    [/\.outerHTML\s*=/, 'outerHTML assignment'],
    [/\bdocument\.write(?:ln)?\s*\(/, 'document.write'],
    [/\.srcdoc\s*=/, 'srcdoc assignment'],
    [/\bcreateContextualFragment\s*\(/, 'createContextualFragment'],
    [/\bimport\s*\(/, 'dynamic import'],
    [/\bpostMessage\s*\(/, 'postMessage'],
    [/\bGM_|\bGM\./, 'Greasemonkey API']
];
const SECRET_PATTERNS = [
    [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'GitHub token'],
    [/\bgithub_pat_[A-Za-z0-9_]{40,}\b/, 'GitHub fine-grained token'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
    [/-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, 'private key'],
    [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
    [/\bATATT3[A-Za-z0-9_=-]{20,}\b/, 'Atlassian API token'],
    [/\bBearer\s+[A-Za-z0-9._~+/-]{24,}=*/, 'bearer credential'],
    [/https?:\/\/[^\s/:@'"`]+:[^\s/@'"`]+@/, 'credentials in URL'],
    [/\bnpm_[A-Za-z0-9]{36}\b/, 'npm token'],
    [/\bAIza[0-9A-Za-z_-]{35}\b/, 'Google API key'],
    [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'JSON Web Token']
];
const NPM_REGISTRY = 'https://registry.npmjs.org/';

function metadataOf(source) {
    const match = /^\/\/ ==UserScript==\r?\n([\s\S]*?)^\/\/ ==\/UserScript==/m.exec(source);
    if (!match) throw new Error('Userscript metadata block is missing.');
    const values = {};
    for (const line of match[1].split(/\r?\n/)) {
        const entry = /^\/\/ @(\S+)\s(.*)$/.exec(line);
        if (entry) (values[entry[1]] ||= []).push(entry[2].trim());
    }
    return {values, body: source.slice(match.index + match[0].length)};
}

function stripComments(code) {
    return code.replace(/^[ \t]*\/\/.*$/gm, '');
}

function auditUserscript(source) {
    const problems = [];
    const {values, body} = metadataOf(source);
    for (const [key, expected] of Object.entries(EXPECTED_METADATA)) {
        if (JSON.stringify(values[key] || []) !== JSON.stringify(expected)) {
            problems.push(`@${key} must be ${expected.join(', ')}; found ${(values[key] || ['(missing)']).join(', ')}`);
        }
    }
    for (const key of FORBIDDEN_METADATA) {
        if (values[key]) problems.push(`@${key} is not allowed`);
    }
    const code = stripComments(body);
    for (const [pattern, label] of FORBIDDEN_CODE) {
        if (pattern.test(code)) problems.push(`forbidden construct: ${label}`);
    }
    // The value runs to the next semicolon or the end of the code, so a missing semicolon cannot hide an assignment.
    for (const assignment of code.matchAll(/\.innerHTML\s*(\+?=)([^;]*)/g)) {
        if (assignment[1] !== '=' || !/^'[^'\\\n]*'$/.test(assignment[2].trim())) {
            problems.push(`innerHTML may only be assigned a single static string literal: ${assignment[0].slice(0, 80)}`);
        }
    }
    const fetchCalls = code.match(/\bfetch\s*\(/g) || [];
    const requestFetch = code.match(/\bwindow\.fetch\(path, \{/g) || [];
    if (fetchCalls.length !== 1 || requestFetch.length !== 1) {
        problems.push('fetch() may only be called once, inside request(path, ...)');
    }
    for (const call of code.matchAll(/(?<!function |\.)\brequest\(([^,)]*)/g)) {
        if (!/^['`]\/[^/]/.test(call[1].trim())) problems.push(`request() must use a same-origin relative path: ${call[0]}`);
    }
    for (const url of code.matchAll(/\b(?:https?|wss?):\/\/[^\s'"`$)]*/g)) {
        if (!ALLOWED_ABSOLUTE_URLS.some(pattern => pattern.test(url[0]))) problems.push(`unexpected absolute URL: ${url[0]}`);
    }
    if (/\bXMLHttpRequest\s*\(/.test(code)) problems.push('new XMLHttpRequest requests are not allowed; use request()');
    return problems;
}

function scanSecrets(files) {
    const problems = [];
    for (const [name, text] of files) {
        text.split(/\r?\n/).forEach((line, index) => {
            for (const [pattern, label] of SECRET_PATTERNS) {
                if (pattern.test(line)) problems.push(`${name}:${index + 1}: possible ${label}`);
            }
        });
    }
    return problems;
}

const indentOf = line => line.length - line.trimStart().length;

function stepBlock(lines, index, column) {
    const block = [];
    for (let next = index + 1; next < lines.length; next++) {
        if (lines[next].trim() && indentOf(lines[next]) < column) break;
        block.push(lines[next]);
    }
    return block;
}

function auditWorkflows(files) {
    const problems = [];
    for (const [name, text] of files) {
        const lines = text.split(/\r?\n/);
        if (!lines.some(line => /^permissions:/.test(line))) {
            problems.push(`${name}: workflow must declare top-level least-privilege permissions`);
        }
        lines.forEach((line, index) => {
            const where = `${name}:${index + 1}`;
            const use = /^(\s*(?:-\s+)?)uses:\s*([^\s#]+)/.exec(line);
            if (use && !use[2].startsWith('./') && !/@[0-9a-f]{40}$/.test(use[2])) {
                problems.push(`${where}: action must be pinned to a full commit SHA: ${use[2]}`);
            }
            if (use && use[2].startsWith('actions/checkout@')
                && !stepBlock(lines, index, use[1].length).some(next => /^\s*persist-credentials:\s*false\s*$/.test(next))) {
                problems.push(`${where}: actions/checkout must set persist-credentials: false`);
            }
            if (!/^\s*#/.test(line) && /\b(?:pull_request_target|workflow_run)\b/.test(line)) {
                problems.push(`${where}: privileged trigger that may run untrusted code is not allowed`);
            }
            if (/\$\{\{[^}]*\bgithub\.(?:event\.|head_ref\b)/.test(line)) {
                problems.push(`${where}: untrusted github.event/head_ref expression may allow script injection; pass it via env`);
            }
            if (/^\s*(?:-\s+)?(?:run:\s*)?curl\s/.test(line)
                && !(/\s--proto\s+'=https'/.test(line) && /\s--proto-redir\s+'=https'/.test(line))) {
                problems.push(`${where}: curl downloads must restrict protocols with --proto '=https' --proto-redir '=https'`);
            }
            if (/\bnpx\s/.test(line) && !/^\s*#/.test(line)) {
                problems.push(`${where}: npx may install packages on demand; use an npm script from the lockfile`);
            }
        });
    }
    return problems;
}

function auditLockfile(text) {
    const problems = [];
    const lock = JSON.parse(text);
    if (!(lock.lockfileVersion >= 2) || !lock.packages) return ['package-lock.json must use lockfileVersion 2 or newer'];
    for (const [name, entry] of Object.entries(lock.packages)) {
        if (!name || entry.link) continue;
        if (typeof entry.resolved !== 'string' || !entry.resolved.startsWith(NPM_REGISTRY)) {
            problems.push(`package-lock.json: ${name} must resolve from ${NPM_REGISTRY}; found ${entry.resolved || '(missing)'}`);
        }
        if (!/^sha512-[A-Za-z0-9+/]+=*$/.test(entry.integrity || '')) {
            problems.push(`package-lock.json: ${name} must pin a sha512 integrity hash`);
        }
    }
    return problems;
}

function trackedTextFiles() {
    // Resolving git via PATH is intentional: the audit runs on GitHub-hosted runners and developer
    // machines whose PATH already supplies node and npm, with a fixed argument list and no shell.
    const names = execFileSync('git', ['ls-files', '-z'], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean); // NOSONAR
    return names.filter(name => name !== 'package-lock.json' && name !== '.github/security-audit.test.cjs').flatMap(name => {
        const buffer = fs.readFileSync(path.join(root, name));
        return buffer.includes(0) ? [] : [[name, buffer.toString('utf8')]];
    });
}

if (require.main === module) {
    const source = fs.readFileSync(path.join(root, 'jira-workspace-timer.user.js'), 'utf8');
    const files = trackedTextFiles();
    const workflows = files.filter(([name]) => /^\.github\/workflows\/.+\.ya?ml$/.test(name));
    const lockfile = fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8');
    const problems = [...auditUserscript(source), ...auditWorkflows(workflows), ...auditLockfile(lockfile), ...scanSecrets(files)];
    if (problems.length) {
        console.error(`Security audit failed:\n- ${problems.join('\n- ')}`);
        process.exitCode = 1;
    } else {
        console.log('PASS: security audit (userscript metadata, dangerous constructs, network targets, workflow hardening, lockfile integrity, secrets)');
    }
}

module.exports = {auditUserscript, auditWorkflows, auditLockfile, scanSecrets};
