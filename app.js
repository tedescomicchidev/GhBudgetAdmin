'use strict';

const STORAGE_KEY  = 'ghbudgetadmin_v1';
const API_VERSION  = '2026-03-10';
const API_BASE     = 'https://api.github.com';

// ── State ──────────────────────────────────────────────────────────────────

let state = {
    enterprise: '',
    token:      '',
    loggedIn:   false,
    lastResults: []
};

// CSV users loaded from file
let csvUsers = [];

// ── API ────────────────────────────────────────────────────────────────────

async function apiCall(method, path, body = null) {
    const url = `${API_BASE}${path}`;
    const opts = {
        method,
        headers: {
            'Authorization':        `Bearer ${state.token}`,
            'Accept':               'application/vnd.github+json',
            'X-GitHub-Api-Version': API_VERSION,
            'Content-Type':         'application/json'
        }
    };
    if (body !== null) opts.body = JSON.stringify(body);

    const resp = await fetch(url, opts);
    let data;
    try { data = await resp.json(); } catch { data = {}; }

    if (!resp.ok) {
        const msg = data.message || (data.errors && data.errors[0]?.message) || `HTTP ${resp.status}`;
        throw new Error(msg);
    }
    return data;
}

async function getUserBudgets(username) {
    const path = `/enterprises/${enc(state.enterprise)}/settings/billing/budgets`
               + `?scope=user&user=${enc(username)}&per_page=100`;
    const data = await apiCall('GET', path);
    return data.budgets || [];
}

async function createBudget(username, cfg) {
    return apiCall('POST', `/enterprises/${enc(state.enterprise)}/settings/billing/budgets`, {
        budget_scope:        'user',
        user:                username,
        budget_amount:       cfg.amount,
        budget_type:         cfg.type,
        budget_product_sku:  cfg.sku,
        prevent_further_usage: true,
        budget_entity_name:  '',
        budget_alerting: {
            will_alert:       cfg.alerting,
            alert_recipients: cfg.recipients
        }
    });
}

async function updateBudget(budgetId, cfg) {
    return apiCall('PATCH', `/enterprises/${enc(state.enterprise)}/settings/billing/budgets/${enc(budgetId)}`, {
        budget_amount:       cfg.amount,
        budget_type:         cfg.type,
        budget_product_sku:  cfg.sku,
        prevent_further_usage: true,
        budget_alerting: {
            will_alert:       cfg.alerting,
            alert_recipients: cfg.recipients
        }
    });
}

// ── Auth ───────────────────────────────────────────────────────────────────

function loadCredentials() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const d = JSON.parse(raw);
        if (d.enterprise && d.token) {
            state.enterprise = d.enterprise;
            state.token      = d.token;
            el('enterprise-slug').value = d.enterprise;
            el('pat-token').value       = d.token;
        }
    } catch { /* ignore */ }
}

function saveCredentials() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
        enterprise: state.enterprise,
        token:      state.token
    }));
}

function clearCredentials() {
    localStorage.removeItem(STORAGE_KEY);
}

async function login() {
    const enterprise = el('enterprise-slug').value.trim();
    const token      = el('pat-token').value.trim();

    if (!enterprise || !token) {
        showToast('Please enter enterprise slug and PAT token', 'error');
        return;
    }

    state.enterprise = enterprise;
    state.token      = token;

    const btn = el('btn-login');
    setButtonLoading(btn, true, 'Verifying…');

    try {
        await apiCall('GET', `/enterprises/${enc(enterprise)}/settings/billing/budgets?per_page=1`);
        state.loggedIn = true;
        saveCredentials();
        updateAuthUI();
        showToast(`Logged in to enterprise: ${enterprise}`, 'success');
    } catch (e) {
        state.loggedIn = false;
        showToast(`Login failed: ${e.message}`, 'error');
    } finally {
        setButtonLoading(btn, false, 'Login');
    }
}

function logout() {
    state = { enterprise: '', token: '', loggedIn: false, lastResults: [] };
    updateAuthUI();
    el('results-section').classList.add('hidden');
}

function forgetToken() {
    clearCredentials();
    logout();
    el('enterprise-slug').value = '';
    el('pat-token').value       = '';
    showToast('Token cleared from storage', 'info');
}

function updateAuthUI() {
    const status = el('auth-status');
    if (state.loggedIn) {
        status.textContent = `✓ ${state.enterprise}`;
        status.className   = 'auth-status logged-in';
        show('main-content');
        show('btn-logout');
        show('btn-forget');
        el('btn-login').classList.add('hidden');
    } else {
        status.textContent = 'Not logged in';
        status.className   = 'auth-status';
        hide('main-content');
        hide('btn-logout');
        hide('btn-forget');
        el('btn-login').classList.remove('hidden');
    }
}

// ── User Input ─────────────────────────────────────────────────────────────

function getUsers() {
    const activeTab = document.querySelector('.tab.active')?.dataset.tab;
    if (activeTab === 'csv') {
        return [...csvUsers];
    }
    const raw = el('users-input').value;
    return raw
        .split(/[\n,]+/)
        .map(u => u.trim())
        .filter(Boolean);
}

function parseCSV(content) {
    const lines = content.trim().split(/\r?\n/);
    if (!lines.length) return [];

    const header = lines[0].split(',').map(h => h.trim().toLowerCase().replace(/["']/g, ''));
    const KNOWN = ['username', 'login', 'user', 'name'];
    const colIdx = KNOWN.reduce((found, name) => found >= 0 ? found : header.indexOf(name), -1);
    const col    = colIdx >= 0 ? colIdx : 0;
    const start  = colIdx >= 0 ? 1 : 0;   // skip header row only when recognised

    const users = [];
    for (let i = start; i < lines.length; i++) {
        const cells = lines[i].split(',').map(c => c.trim().replace(/["']/g, ''));
        const val   = cells[col];
        if (val && val.length > 0) users.push(val);
    }
    return users;
}

function updateUserCount() {
    const users  = getUsers();
    const div    = el('user-count');
    if (users.length === 0) {
        div.classList.add('hidden');
        return;
    }
    div.textContent = `${users.length} user(s) will be processed`;
    div.classList.remove('hidden');
}

// ── Budget Config ──────────────────────────────────────────────────────────

function getBudgetConfig() {
    const amount    = parseInt(el('budget-amount').value, 10);
    const type      = el('budget-type').value;
    const sku       = el('budget-sku').value.trim();
    const alerting  = el('budget-alerting').checked;
    const raw       = el('alert-recipients').value;
    const recipients = raw.split(',').map(r => r.trim()).filter(Boolean);
    return { amount, type, sku, alerting, recipients };
}

function validateConfig(cfg) {
    if (!cfg.sku)                    return 'Please enter a Product SKU.';
    if (isNaN(cfg.amount) || cfg.amount < 0) return 'Please enter a valid budget amount (≥ 0).';
    return null;
}

// ── Actions ────────────────────────────────────────────────────────────────

async function getBudgets() {
    const users = getUsers();
    if (!users.length) { showToast('Enter at least one username', 'error'); return; }

    setActionsDisabled(true);
    const results = [];

    try {
        for (const username of users) {
            try {
                const budgets = await getUserBudgets(username);
                results.push(budgets.length > 0
                    ? { user: username, budget: budgets[0], status: 'exists', action: null }
                    : { user: username, budget: null,      status: 'none',   action: null }
                );
            } catch (e) {
                results.push({ user: username, budget: null, status: 'error', error: e.message, action: null });
            }
        }

        state.lastResults = results;
        renderResults(results, 'get');
        showToast(`Retrieved budgets for ${users.length} user(s)`, 'success');
    } finally {
        setActionsDisabled(false);
    }
}

async function applyBudgets(mode) {
    // mode: 'all' | 'create' | 'update'
    const users = getUsers();
    if (!users.length) { showToast('Enter at least one username', 'error'); return; }

    const cfg = getBudgetConfig();
    const err = validateConfig(cfg);
    if (err) { showToast(err, 'error'); return; }

    setActionsDisabled(true);
    const results = [];

    try {
        for (const username of users) {
            try {
                const existing = await getUserBudgets(username);

                if (existing.length > 0) {
                    if (mode === 'create') {
                        results.push({ user: username, budget: existing[0], status: 'skipped', action: 'skipped — already exists' });
                    } else {
                        const resp = await updateBudget(existing[0].id, cfg);
                        results.push({ user: username, budget: resp.budget || existing[0], status: 'updated', action: 'updated' });
                    }
                } else {
                    if (mode === 'update') {
                        results.push({ user: username, budget: null, status: 'skipped', action: 'skipped — no existing budget' });
                    } else {
                        const resp = await createBudget(username, cfg);
                        results.push({ user: username, budget: resp.budget || null, status: 'created', action: 'created' });
                    }
                }
            } catch (e) {
                results.push({ user: username, budget: null, status: 'error', error: e.message, action: 'failed' });
            }
        }

        state.lastResults = results;
        renderResults(results, 'apply');

        const c = count(results, 'created');
        const u = count(results, 'updated');
        const s = count(results, 'skipped');
        const e = count(results, 'error');
        const type = e > 0 ? 'warning' : 'success';
        showToast(`Done — ${c} created, ${u} updated, ${s} skipped, ${e} error(s)`, type);
    } finally {
        setActionsDisabled(false);
    }
}

// ── Render ─────────────────────────────────────────────────────────────────

const STATUS_BADGE = {
    exists:  '<span class="badge badge-success">Exists</span>',
    none:    '<span class="badge badge-neutral">None</span>',
    created: '<span class="badge badge-success">Created</span>',
    updated: '<span class="badge badge-info">Updated</span>',
    skipped: '<span class="badge badge-warning">Skipped</span>',
    error:   '<span class="badge badge-error">Error</span>'
};

function renderResults(results, mode) {
    el('results-section').classList.remove('hidden');

    // Summary
    let stats;
    if (mode === 'get') {
        stats = {
            Total:       results.length,
            'With Budget': count(results, 'exists'),
            'No Budget':   count(results, 'none'),
            Errors:        count(results, 'error')
        };
    } else {
        stats = {
            Created: count(results, 'created'),
            Updated: count(results, 'updated'),
            Skipped: count(results, 'skipped'),
            Errors:  count(results, 'error')
        };
    }

    el('results-summary').innerHTML = Object.entries(stats)
        .map(([label, value]) => `
            <div class="summary-stat">
                <div class="value">${value}</div>
                <div class="label">${label}</div>
            </div>`).join('');

    // Table
    el('results-tbody').innerHTML = results.map(r => {
        const b = r.budget;
        return `<tr>
            <td><code>${esc(r.user)}</code></td>
            <td>${b?.id ? `<code style="font-size:10.5px;word-break:break-all">${esc(b.id)}</code>` : '<span style="color:var(--text-muted)">—</span>'}</td>
            <td>${b ? `$${b.budget_amount ?? '?'}` : '<span style="color:var(--text-muted)">—</span>'}</td>
            <td>${b ? esc(b.budget_type || '—') : '<span style="color:var(--text-muted)">—</span>'}</td>
            <td>${b?.budget_product_sku ? `<code>${esc(b.budget_product_sku)}</code>` : '<span style="color:var(--text-muted)">—</span>'}</td>
            <td>${b ? (b.prevent_further_usage ? 'Yes' : 'No') : '<span style="color:var(--text-muted)">—</span>'}</td>
            <td>${STATUS_BADGE[r.status] || ''}${r.error ? `<span class="error-text">${esc(r.error)}</span>` : ''}</td>
        </tr>`;
    }).join('');
}

function exportCSV() {
    if (!state.lastResults.length) return;
    const header = 'user,budget_id,amount,type,sku,prevent_further_usage,status,error\n';
    const rows = state.lastResults.map(r => {
        const b = r.budget;
        return [
            r.user,
            b?.id            || '',
            b?.budget_amount != null ? b.budget_amount : '',
            b?.budget_type   || '',
            b?.budget_product_sku || '',
            b?.prevent_further_usage != null ? b.prevent_further_usage : '',
            r.status,
            r.error || ''
        ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',');
    }).join('\n');

    const blob = new Blob([header + rows], { type: 'text/csv' });
    const a    = document.createElement('a');
    a.href     = URL.createObjectURL(blob);
    a.download = `budgets-${state.enterprise}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
}

// ── UI Helpers ─────────────────────────────────────────────────────────────

const ACTION_BTNS = ['btn-get-budgets', 'btn-apply-budgets', 'btn-create-only', 'btn-update-only'];

function setActionsDisabled(disabled) {
    ACTION_BTNS.forEach(id => { el(id).disabled = disabled; });
}

function setButtonLoading(btn, loading, text) {
    if (loading) {
        btn.disabled = true;
        btn.innerHTML = `<span class="spinner"></span>${text}`;
    } else {
        btn.disabled = false;
        btn.textContent = text;
    }
}

let toastTimer = null;
function showToast(msg, type = 'info') {
    const t = el('toast');
    t.textContent = msg;
    t.className   = `toast ${type}`;
    if (toastTimer) { clearTimeout(toastTimer); }
    toastTimer = setTimeout(() => {
        t.classList.add('fading');
        setTimeout(() => t.classList.add('hidden'), 300);
    }, 5000);
}

// ── Utility ────────────────────────────────────────────────────────────────

function el(id) { return document.getElementById(id); }
function show(id) { el(id).classList.remove('hidden'); }
function hide(id) { el(id).classList.add('hidden'); }
function enc(s) { return encodeURIComponent(s); }
function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function count(arr, status) { return arr.filter(r => r.status === status).length; }

// ── Init ───────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {

    // Restore saved credentials
    loadCredentials();
    if (state.enterprise && state.token) {
        state.loggedIn = true;
        updateAuthUI();
    } else {
        updateAuthUI();
    }

    // Auth
    el('btn-login').addEventListener('click', login);
    el('btn-logout').addEventListener('click', logout);
    el('btn-forget').addEventListener('click', forgetToken);
    el('pat-token').addEventListener('keydown', e => { if (e.key === 'Enter') login(); });
    el('enterprise-slug').addEventListener('keydown', e => { if (e.key === 'Enter') el('pat-token').focus(); });

    // Toggle token visibility
    el('btn-toggle-token').addEventListener('click', () => {
        const inp = el('pat-token');
        inp.type = inp.type === 'password' ? 'text' : 'password';
    });

    // Tabs
    document.querySelectorAll('.tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.tab').forEach(t => {
                t.classList.remove('active');
                t.setAttribute('aria-selected', 'false');
            });
            document.querySelectorAll('.tab-content').forEach(tc => tc.classList.remove('active'));
            tab.classList.add('active');
            tab.setAttribute('aria-selected', 'true');
            el(`tab-${tab.dataset.tab}`).classList.add('active');
            updateUserCount();
        });
    });

    // Manual textarea
    el('users-input').addEventListener('input', updateUserCount);

    // CSV upload
    el('csv-file').addEventListener('change', e => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = evt => {
            csvUsers = parseCSV(evt.target.result);
            const preview = el('csv-preview');
            preview.classList.remove('hidden');
            const shown = csvUsers.slice(0, 8);
            preview.innerHTML = `<strong>${csvUsers.length} user(s) loaded from <em>${esc(file.name)}</em>:</strong><br>${
                shown.map(u => esc(u)).join(', ')
            }${csvUsers.length > 8 ? ` <em>…and ${csvUsers.length - 8} more</em>` : ''}`;
            updateUserCount();
        };
        reader.readAsText(file);
    });

    // Alerting toggle
    el('budget-alerting').addEventListener('change', e => {
        el('alert-recipients-group').classList.toggle('hidden', !e.target.checked);
    });

    // Action buttons
    el('btn-get-budgets').addEventListener('click', getBudgets);
    el('btn-apply-budgets').addEventListener('click', () => applyBudgets('all'));
    el('btn-create-only').addEventListener('click', () => applyBudgets('create'));
    el('btn-update-only').addEventListener('click', () => applyBudgets('update'));

    // Export
    el('btn-export-csv').addEventListener('click', exportCSV);
});
