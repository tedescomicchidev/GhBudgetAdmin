# GitHub Budget Admin

Manage GitHub Enterprise user-level budgets via the [GitHub Billing Budgets API](https://docs.github.com/en/enterprise-cloud@latest/rest/billing/budgets?apiVersion=2026-03-10).

## Features

- **Web UI** — runs locally or as an Azure Static Web App
- **CLI** — same functionality, scriptable
- Input users by **manual entry**, **CSV upload**, or `--users`/`--file` flags
- **Get** current user budgets
- **Create** budgets for users who have none
- **Update** existing budget amounts/config
- **Apply** (smart create + update in one pass)
- Export results to CSV (web UI)
- PAT token stored in `localStorage` (web) or `~/.ghbudgetadmin.json` (CLI)

---

## Quick start — Web UI

### Local (WSL / any machine with Node ≥ 18)

```bash
npx serve . -p 3000 -s
# then open http://localhost:3000
```

Or with Python:

```bash
python3 -m http.server 3000
```

### Azure Static Web App

1. Push this repo to GitHub.
2. Create a new **Azure Static Web App** in the portal (or via `az staticwebapp create`).
3. Point it at this repo — no build step needed, set **App location** to `/`.
4. The `staticwebapp.config.json` handles routing and security headers automatically.

---

## Quick start — CLI

> Requires Node.js ≥ 18 (uses built-in `https` — no `npm install` needed).

```bash
# Make executable (optional)
chmod +x cli.js

# Save credentials once
node cli.js login --enterprise YOUR_ENTERPRISE --token ghp_xxxxxxxxxxxx

# Get budgets
node cli.js get --users "alice,bob"
node cli.js get --file users.csv --json

# Create or update budgets
node cli.js set --file users.csv --amount 100 --sku copilot_for_business

# Create only (skip users who already have a budget)
node cli.js create --file users.csv --amount 50 --sku copilot_for_business

# Update only (skip users who have no budget)
node cli.js update --users "alice,carol" --amount 200 --sku copilot_for_business

# With alerts enabled
node cli.js set -f users.csv -a 100 -s copilot_for_business \
  --alert --recipients admin@company.com,billing@company.com

# Output JSON instead of a table
node cli.js get --file users.csv --json

# Clear saved credentials
node cli.js logout

# Full help
node cli.js help
```

---

## CSV format

The CSV file should have a header row. The first column named `username`, `login`, `user`, or `name` is used. Falls back to the first column if none match.

```csv
username
alice
bob
carol
```

A plain text file (one username per line) also works with `--file`.

---

## Budget parameters

| Parameter | Description |
|-----------|-------------|
| `amount`  | Dollar amount for the budget |
| `type`    | `BundlePricing` \| `ProductPricing` \| `SkuPricing` |
| `sku`     | Product SKU, e.g. `copilot_for_business`, `copilot_enterprise` |
| `prevent_further_usage` | Always `true` for user-scope budgets (API requirement) |

---

## Authentication

A PAT token with **enterprise billing manager** or **enterprise admin** permissions is required.

- **Web UI**: stored in `localStorage`; cleared on "Logout" (session only) or "Forget Token" (removes from storage)
- **CLI**: stored in `~/.ghbudgetadmin.json` with mode `0600`; removed by `node cli.js logout`
