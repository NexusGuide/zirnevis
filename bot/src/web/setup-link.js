#!/usr/bin/env node
/* A one-time link to create (or, when one exists, replace) the web panel's owner account. Valid 24 hours, used once; only
   its SHA-256 is stored. Run inside the container (zbot admin-link, and install.sh after the first start):
     node bot/src/web/setup-link.js            → prints https://DOMAIN/admin/setup/<token>
     node bot/src/web/setup-link.js --if-none  → prints nothing when an account already exists */
"use strict";
const path = require("node:path");
const { loadConfig } = require("../config");
const { Store } = require("../db");
const { WebAuth } = require("./auth");

const cfg = loadConfig();
const store = new Store(path.join(cfg.dataDir, "bot.db"));
const auth = new WebAuth(store);
if (process.argv.includes("--if-none") && auth.hasUsers()) { store.close(); process.exit(0); }
const t = auth.newSetupToken();
store.close();
const base = cfg.publicUrl || ("http://127.0.0.1:" + cfg.port);
console.log(base + "/admin/setup/" + t);
