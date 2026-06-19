#!/usr/bin/env node
'use strict';

const https    = require('https');
const fs       = require('fs');
const path     = require('path');
const os       = require('os');
const readline = require('readline');

const CONFIG_FILE  = path.join(os.homedir(), '.ghbudgetadmin.json');
const API_VERSION  = '2026-03-10';

// ── Config ─────────────────────────────────────────────────────────────────

function loadConfig() {
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        }
    } catch { /* ignore */ }
    return {};
}

function saveConfig(cfg) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

// ── HTTP ───────────────────────────────────────────────────────────────────

function apiCall(method, urlPath, token, body = null) {
    return new Promise((resolve, reject) => {
        const bodyStr = body ? JSON.stringify(body) : null;

        const req = https.request({
            hostname: 'api.github.com',
            path:     urlPath,
            method,
            headers: {
                'Authorization':        `Bearer ${token}`,
                'Accept':               'application/vnd.github+json',
                'X-GitHub-Api-Version': API_VERSION,
                'User-Agent':           'GhBudgetAdmin-CLI/1.0',
                'Content-Type':         'application/json',
                ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {})
            }
        }, res => {
            let raw = '';
            res.on('data', chunk => { raw += chunk; });
            res.on('end', () => {
                let data;
                try { data = JSON.parse(raw); } catch { data = {}; }
                if (res.statusCode >= 400) {
                    const msg = data.message
                        || (data.errors && data.errors[0]?.message)
                        || `HTTP ${res.statusCode}`;
                    reject(new Error(msg));
                } else {
                    resolve(data);
                }
            });
        });

        req.on('error', reject);
        if (bodyStr) req.write(bodyStr);
        req.end();
    });
}

// ── API wrappers ───────────────────────────────────────────────────────────

async function getUserBudgets(enterprise, token, username) {
    const p = `/enterprises/${enc(enterprise)}/settings/billing/budgets`
            + `?scope=user&user=${enc(username)}&per_page=100`;
    const data = await apiCall('GET', p, token);
    return data.budgets || [];
}

async function createBudget(enterprise, token, username, cfg) {
    return apiCall('POST', `/enterprises/${enc(enterprise)}/settings/billing/budgets`, token, {
        budget_scope:         'user',
        user:                 username,
        budget_amount:        cfg.amount,
        budget_type:          cfg.type,
        budget_product_sku:   cfg.sku,
        prevent_further_usage: true,
        budget_entity_name:   '',
        budget_alerting: {
            will_alert:       cfg.alerting,
            alert_recipients: cfg.recipients
        }
    });
}

async function updateBudget(enterprise, token, budgetId, cfg) {
    return apiCall('PATCH', `/enterprises/${enc(enterprise)}/settings/billing/budgets/${enc(budgetId)}`, token, {
        budget_amount:        cfg.amount,
        budget_type:          cfg.type,
        budget_product_sku:   cfg.sku,
        prevent_further_usage: true,
        budget_alerting: {
            will_alert:       cfg.alerting,
            alert_recipients: cfg.recipients
        }
    });
}

// ── CSV ────────────────────────────────────────────────────────────────────

function parseCSV(content) {
    const lines = content.trim().split(/\r?\n/);
    if (!lines.length) return [];

    const header = lines[0].split(',').map(h => h.trim().toLowerCase().replace(/["']/g, ''));
    const KNOWN  = ['username', 'login', 'user', 'name'];
    const colIdx = KNOWN.reduce((found, name) => found >= 0 ? found : header.indexOf(name), -1);
    const col    = colIdx >= 0 ? colIdx : 0;
    const start  = colIdx >= 0 ? 1 : 0;

    const users = [];
    for (let i = start; i < lines.length; i++) {
        const val = lines[i].split(',')[col]?.trim().replace(/["']/g, '');
        if (val) users.push(val);
    }
    return users;
}

// ── Output ─────────────────────────────────────────────────────────────────

function printTable(rows, cols) {
    if (!rows.length) { console.log('(no results)'); return; }
    const widths = cols.map(c =>
        Math.max(c.header.length, ...rows.map(r => String(r[c.key] ?? '').length))
    );
    const sep    = widths.map(w => '─'.repeat(w)).join('─┼─');
    const header = cols.map((c, i) => c.header.padEnd(widths[i])).join(' │ ');
    console.log(header);
    console.log(sep);
    rows.forEach(r => {
        console.log(cols.map((c, i) => String(r[c.key] ?? '').padEnd(widths[i])).join(' │ '));
    });
}

// ── Arg helpers ────────────────────────────────────────────────────────────

function getArg(args, ...flags) {
    for (const flag of flags) {
        const idx = args.indexOf(flag);
        if (idx >= 0 && idx + 1 < args.length && !args[idx + 1].startsWith('-')) {
            return args[idx + 1];
        }
    }
    return null;
}

function hasFlag(args, ...flags) {
    return flags.some(f => args.includes(f));
}

function resolveUsers(args) {
    const usersArg = getArg(args, '--users', '-u');
    const file     = getArg(args, '--file', '-f');
    let users = [];

    if (usersArg) {
        users = usersArg.split(',').map(u => u.trim()).filter(Boolean);
    }
    if (file) {
        let content;
        try { content = fs.readFileSync(file, 'utf8'); } catch (e) {
            die(`Cannot read file "${file}": ${e.message}`);
        }
        const fromFile = file.endsWith('.csv') || content.includes(',')
            ? parseCSV(content)
            : content.split(/\r?\n/).map(u => u.trim()).filter(Boolean);
        users = [...new Set([...users, ...fromFile])];
    }
    return users;
}

function requireAuth(args) {
    const cfg        = loadConfig();
    const enterprise = getArg(args, '--enterprise', '-e') || cfg.enterprise;
    const token      = getArg(args, '--token', '-t')      || cfg.token;
    if (!enterprise || !token) {
        die('Not logged in.\nRun: node cli.js login --enterprise <slug> --token <pat>');
    }
    return { enterprise, token };
}

function die(msg) {
    console.error(`\nError: ${msg}\n`);
    process.exit(1);
}

function enc(s) { return encodeURIComponent(String(s)); }

// ── Interactive login ──────────────────────────────────────────────────────

async function promptIfMissing(question, hidden = false) {
    return new Promise(resolve => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        if (hidden) {
            process.stdout.write(question);
            process.stdin.setRawMode?.(true);
            let input = '';
            process.stdin.resume();
            process.stdin.on('data', function handler(ch) {
                ch = ch.toString();
                if (ch === '\n' || ch === '\r' || ch === '') {
                    process.stdin.setRawMode?.(false);
                    process.stdin.removeListener('data', handler);
                    process.stdout.write('\n');
                    rl.close();
                    resolve(input);
                } else if (ch === '') {
                    process.exit();
                } else {
                    input += ch;
                    process.stdout.write('*');
                }
            });
        } else {
            rl.question(question, ans => { rl.close(); resolve(ans.trim()); });
        }
    });
}

// ── Commands ───────────────────────────────────────────────────────────────

async function cmdLogin(args) {
    let enterprise = getArg(args, '--enterprise', '-e');
    let token      = getArg(args, '--token', '-t');

    if (!enterprise) enterprise = await promptIfMissing('Enterprise slug: ');
    if (!token)      token      = await promptIfMissing('PAT token: ', true);

    if (!enterprise || !token) die('Enterprise slug and token are required.');

    process.stdout.write('Verifying… ');
    try {
        await apiCall('GET', `/enterprises/${enc(enterprise)}/settings/billing/budgets?per_page=1`, token);
        const cfg = loadConfig();
        cfg.enterprise = enterprise;
        cfg.token      = token;
        saveConfig(cfg);
        console.log('OK');
        console.log(`Saved to ${CONFIG_FILE}`);
        console.log(`Enterprise: ${enterprise}`);
    } catch (e) {
        console.log('FAILED');
        die(e.message);
    }
}

function cmdLogout() {
    if (fs.existsSync(CONFIG_FILE)) {
        fs.unlinkSync(CONFIG_FILE);
        console.log('Logged out — config removed.');
    } else {
        console.log('No saved config found.');
    }
}

async function cmdGet(args) {
    const { enterprise, token } = requireAuth(args);
    const users = resolveUsers(args);
    if (!users.length) die('No users specified. Use --users "u1,u2" or --file users.csv');

    const asJson = hasFlag(args, '--json');
    const results = [];

    for (const username of users) {
        process.stderr.write(`  ${username}… `);
        try {
            const budgets = await getUserBudgets(enterprise, token, username);
            if (budgets.length === 0) {
                process.stderr.write('(no budget)\n');
                results.push({ user: username, id: '', amount: '', type: '', sku: '', block: '', status: 'none' });
            } else {
                const b = budgets[0];
                process.stderr.write('OK\n');
                results.push({
                    user:   username,
                    id:     b.id || '',
                    amount: `$${b.budget_amount}`,
                    type:   b.budget_type || '',
                    sku:    b.budget_product_sku || '',
                    block:  b.prevent_further_usage ? 'yes' : 'no',
                    status: 'exists'
                });
            }
        } catch (e) {
            process.stderr.write(`ERROR\n`);
            results.push({ user: username, id: '', amount: '', type: '', sku: '', block: '', status: `error: ${e.message}` });
        }
    }

    console.log('');
    if (asJson) {
        console.log(JSON.stringify(results, null, 2));
    } else {
        printTable(results, [
            { key: 'user',   header: 'User' },
            { key: 'id',     header: 'Budget ID' },
            { key: 'amount', header: 'Amount' },
            { key: 'type',   header: 'Type' },
            { key: 'sku',    header: 'SKU' },
            { key: 'block',  header: 'Block' },
            { key: 'status', header: 'Status' }
        ]);
    }
}

async function cmdSet(args, mode = 'all') {
    const { enterprise, token } = requireAuth(args);
    const users = resolveUsers(args);
    if (!users.length) die('No users specified. Use --users "u1,u2" or --file users.csv');

    const amountStr  = getArg(args, '--amount', '-a');
    const type       = getArg(args, '--type')        || 'BundlePricing';
    const sku        = getArg(args, '--sku', '-s');
    const alerting   = hasFlag(args, '--alert');
    const recStr     = getArg(args, '--recipients')  || '';
    const recipients = recStr ? recStr.split(',').map(r => r.trim()).filter(Boolean) : [];
    const asJson     = hasFlag(args, '--json');

    if (!amountStr)          die('--amount <dollars> is required');
    if (!sku)                die('--sku <product-sku> is required');
    const amount = parseInt(amountStr, 10);
    if (isNaN(amount) || amount < 0) die('--amount must be a non-negative integer');

    const cfg     = { amount, type, sku, alerting, recipients };
    const results = [];

    for (const username of users) {
        process.stderr.write(`  ${username}… `);
        try {
            const existing = await getUserBudgets(enterprise, token, username);

            if (existing.length > 0) {
                if (mode === 'create') {
                    process.stderr.write('skipped (already has budget)\n');
                    results.push({ user: username, action: 'skipped', note: 'already has budget', id: existing[0].id, amount: '' });
                } else {
                    await updateBudget(enterprise, token, existing[0].id, cfg);
                    process.stderr.write('updated\n');
                    results.push({ user: username, action: 'updated', note: '', id: existing[0].id, amount: `$${amount}` });
                }
            } else {
                if (mode === 'update') {
                    process.stderr.write('skipped (no existing budget)\n');
                    results.push({ user: username, action: 'skipped', note: 'no existing budget', id: '', amount: '' });
                } else {
                    const resp = await createBudget(enterprise, token, username, cfg);
                    process.stderr.write('created\n');
                    results.push({ user: username, action: 'created', note: '', id: resp.budget?.id || '', amount: `$${amount}` });
                }
            }
        } catch (e) {
            process.stderr.write(`ERROR\n`);
            results.push({ user: username, action: 'error', note: e.message, id: '', amount: '' });
        }
    }

    console.log('');
    if (asJson) {
        console.log(JSON.stringify(results, null, 2));
    } else {
        printTable(results, [
            { key: 'user',   header: 'User' },
            { key: 'action', header: 'Action' },
            { key: 'id',     header: 'Budget ID' },
            { key: 'amount', header: 'Amount' },
            { key: 'note',   header: 'Note' }
        ]);

        const tally = results.reduce((acc, r) => { acc[r.action] = (acc[r.action] || 0) + 1; return acc; }, {});
        console.log('\nSummary: ' + Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(' │ '));
    }
}

// ── Help ───────────────────────────────────────────────────────────────────

function printHelp() {
    console.log(`
┌─────────────────────────────────────────────────────────────────┐
│              GitHub Enterprise Budget Admin — CLI               │
└─────────────────────────────────────────────────────────────────┘

USAGE
  node cli.js <command> [options]

COMMANDS
  login     Save credentials (prompts if flags omitted)
  logout    Remove saved credentials from ~/.ghbudgetadmin.json
  get       Retrieve budgets for specified users
  set       Create or update budgets (default: create missing + update existing)
  create    Create budgets only — skip users who already have one
  update    Update budgets only — skip users who have none
  help      Show this help

GLOBAL OPTIONS
  -e, --enterprise <slug>    Enterprise slug (overrides saved)
  -t, --token <pat>          Personal Access Token (overrides saved)
  --json                     Output results as JSON instead of a table

USER SELECTION (get / set / create / update)
  -u, --users <u1,u2,...>   Comma-separated list of usernames
  -f, --file <path>         CSV or plain-text file with usernames
                            (both can be combined; duplicates are removed)

BUDGET OPTIONS (set / create / update)
  -a, --amount <dollars>    Budget amount in USD (required)
      --type <type>         BundlePricing | ProductPricing | SkuPricing
                            Default: BundlePricing
  -s, --sku <sku>           Product SKU, e.g. copilot_for_business (required)
      --alert               Enable budget alerting
      --recipients <e,...>  Comma-separated alert recipient emails

EXAMPLES
  # Save credentials
  node cli.js login --enterprise myorg --token ghp_xxxxxxxxxxxx

  # Get budgets for two users
  node cli.js get --users "alice,bob"

  # Get budgets from a CSV file, output JSON
  node cli.js get --file users.csv --json

  # Create or update budgets for all users in CSV
  node cli.js set --file users.csv --amount 100 --sku copilot_for_business

  # Create budgets only (skip those that already exist)
  node cli.js create --file users.csv --amount 50 --sku copilot_for_business --type ProductPricing

  # Update existing budgets to a new amount
  node cli.js update --users "alice,carol" --amount 200 --sku copilot_for_business

  # With alerts
  node cli.js set -f users.csv -a 100 -s copilot_for_business \\
    --alert --recipients admin@company.com,billing@company.com

CSV FORMAT
  Column named "username", "login", "user", or "name" is used.
  Falls back to the first column if none match.
  Example:
    username
    alice
    bob
    carol

CONFIG FILE
  Credentials are stored at: ~/.ghbudgetadmin.json  (mode 0600)
`);
}

// ── Entry point ────────────────────────────────────────────────────────────

const [, , cmd, ...rest] = process.argv;

(async () => {
    switch (cmd) {
        case 'login':
            await cmdLogin(rest);
            break;
        case 'logout':
            cmdLogout();
            break;
        case 'get':
            await cmdGet(rest);
            break;
        case 'set':
        case 'apply':
            await cmdSet(rest, 'all');
            break;
        case 'create':
            await cmdSet(rest, 'create');
            break;
        case 'update':
            await cmdSet(rest, 'update');
            break;
        case 'help':
        case '--help':
        case '-h':
        case undefined:
            printHelp();
            break;
        default:
            console.error(`Unknown command: ${cmd}`);
            printHelp();
            process.exit(1);
    }
})().catch(e => {
    console.error(`\nUnhandled error: ${e.message}\n`);
    process.exit(1);
});
