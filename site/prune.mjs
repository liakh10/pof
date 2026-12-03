#!/usr/bin/env node
// The last step of the Vercel build (vercel.json buildCommand): the site is served from the repository root, so whatever is
// left there after the build is public. The build inputs have done their work by now and are removed from the build
// directory; what never has to reach Vercel at all is in .vercelignore.
//   node site/prune.mjs --after-build    on Vercel (VERCEL=1)        : remove the paths below
//   node site/prune.mjs                  anywhere else: print what would go and remove nothing
// Kept: the pages, ui/, client/, embed/, film/, config.js, favicon.svg, api/ and what its functions load (sdk/dist, mcp, bots,
// witness, verifier/dist with the packages it was built with, verifier/idl, node_modules).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** build inputs only: this script, and the Verifier bundle's sources (the bundle carries its pins and keeper list inside) */
export const PRUNE = ['site', 'verifier/src', 'verifier/scripts', 'verifier/lib', 'verifier/keepers.json', 'verifier/README.md'];
export const PRUNE_FILES = [];

export function prune(root, { dry = false } = {}) {
  const gone = [];
  for (const p of PRUNE) {
    const f = path.join(root, p);
    if (!fs.existsSync(f)) continue;
    gone.push(p);
    if (!dry) fs.rmSync(f, { recursive: true, force: true });
  }
  for (const [dir, re] of PRUNE_FILES) {
    const d = path.join(root, dir);
    if (!fs.existsSync(d)) continue;
    for (const name of fs.readdirSync(d)) {
      if (!re.test(name)) continue;
      gone.push(`${dir}/${name}`);
      if (!dry) fs.rmSync(path.join(d, name));
    }
  }
  return gone;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const live = process.argv.includes('--after-build') && process.env.VERCEL === "1";
  const gone = prune(root, { dry: !live });
  console.log(`${live ? 'removed from the build directory' : 'not a Vercel build, nothing removed; would remove'}: ${gone.join(', ') || 'nothing'}`);
}
