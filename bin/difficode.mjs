#!/usr/bin/env node
import { EXIT, main } from '../src/cli.mjs';

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`difficode: unexpected error: ${err.stack || err}\n`);
    process.exitCode = EXIT.internal;
  },
);
