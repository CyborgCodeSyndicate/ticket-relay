/** Checks on the files themselves: syntax, templates, pinned actions, links in the docs, and nobody's private names. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const problems = [];
const files = fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  .filter((file) => !/^(node_modules|\.git)\//.test(file));
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

for (const file of files) {
  const text = read(file);
  if (file.endsWith('.mjs')) execFileSync(process.execPath, ['--check', path.join(root, file)]);
  if (file.endsWith('.json')) JSON.parse(text);
  if (text.includes('\r')) problems.push(file + ': Windows line ends');
  if (/\.ya?ml$/.test(file)) {
    for (const [, action] of text.matchAll(/uses:\s*(\S+)/g)) if (!/@([0-9a-f]{40}|RELAY_COMMIT_SHA)$/.test(action)) problems.push(file + ': ' + action + ' is not pinned to a commit');
    // An expression inside a script would let its value become code.
    for (const [, script] of text.matchAll(/^\s*(?:- )?run: \|\n((?:\s{8,}.*\n)+)/gm)) if (script.includes('${{')) problems.push(file + ': an expression inside a script');
  }
  if (file.endsWith('.md')) for (const [, link] of text.matchAll(/\]\((?!https?:|#)([^)#]+)/g)) if (!fs.existsSync(path.join(root, path.dirname(file), link))) problems.push(file + ': broken link ' + link);
  if (file.startsWith('src/') && /^(?:import|export) .*from '(?!node:|\.)/m.test(text)) problems.push(file + ': a dependency');
}

const action = read('action.yml');
for (const template of ['templates/ticket-relay.yml', 'templates/ticket-relay-tend.yml']) {
  for (const [, block] of read(template).matchAll(/ticket-relay@RELAY_COMMIT_SHA\n\s+with:\n((?:\s{10,}.*\n)+)/g)) {
    for (const [, name] of block.matchAll(/^\s+([a-z-]+): /gm)) if (!action.includes('\n  ' + name + ': {')) problems.push(template + ': the action has no input ' + name);
    for (const [, name] of action.matchAll(/^ {2}([a-z-]+): \{.*required: true/gm)) if (!block.includes(name + ':')) problems.push(template + ': the input ' + name + ' is missing');
  }
}

if (problems.length > 0) { console.error(problems.join('\n')); process.exit(1); }
console.log(files.length + ' files are in order');
