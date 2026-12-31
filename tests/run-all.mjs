import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
for (const file of ['unit-stats.test.mjs', 'acceptance.test.mjs']) {
  console.log(`\n=== Running ${file} ===`);
  execFileSync(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit' });
}
console.log('\nAll automated tests passed.');
