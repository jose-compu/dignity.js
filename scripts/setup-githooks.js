#!/usr/bin/env node
'use strict';

if (process.env.CI) {
  process.exit(0);
}

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const gitDir = path.join(root, '.git');

if (!fs.existsSync(gitDir)) {
  process.exit(0);
}

try {
  execSync('git config core.hooksPath .githooks', { cwd: root, stdio: 'ignore' });
} catch {
  // Best-effort for contributors; never fail install.
}