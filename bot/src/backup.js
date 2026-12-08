#!/usr/bin/env node
/* A consistent copy of the database while the bot runs (VACUUM INTO): node bot/src/backup.js /data/backups/bot-2026-01-01.db
   Used by `zbot backup` (docker compose exec bot node bot/src/backup.js …). */
"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");

const dataDir = process.env.DATA_DIR || "/data";
const out = process.argv[2] || path.join(dataDir, "backups", "bot-" + new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16) + ".db");
fs.mkdirSync(path.dirname(out), { recursive: true });
if (fs.existsSync(out)) fs.unlinkSync(out);
const db = new DatabaseSync(path.join(dataDir, "bot.db"));
db.exec("PRAGMA busy_timeout=10000");
db.prepare("VACUUM INTO ?").run(out);
db.close();
console.log(out);
