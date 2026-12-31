#!/bin/zsh
set -eu
cd "${0:A:h}"
if [[ ! -x node_modules/.bin/tsc ]]; then npm ci --ignore-scripts --no-fund --no-audit; fi
if ! node --input-type=module -e "import {chromium} from 'playwright-core';import fs from 'node:fs';process.exit(fs.existsSync(chromium.executablePath()) ? 0 : 1)"; then
  node_modules/.bin/playwright-core install chromium --no-shell
fi
npm start
