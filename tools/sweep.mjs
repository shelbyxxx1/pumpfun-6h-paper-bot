import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [kit, variantsJson = '[{}]'] = process.argv.slice(2);
if (!kit) throw new Error('Usage: node tools/sweep.mjs KIT_PATH \'[{"stop":0.12}]\'');
const source = readFileSync(join(root, 'main.ts'), 'utf8');
const pattern = /export const DEFAULTS: Parameters = \{[\s\S]*?\n\};/;
const literal = source.match(pattern)?.[0].replace('export const DEFAULTS: Parameters = ', '').replace(/;$/, '');
if (!literal) throw new Error('Cannot locate strategy defaults');
const defaults = Function(`return (${literal})`)();
const workspace = mkdtempSync(join(tmpdir(), 'breadth-relay-sweep-'));
const rows = [];
for (const [index, changes] of JSON.parse(variantsJson).entries()) {
  const directory = join(workspace, `variant-${index}`);
  cpSync(join(root, 'vendor'), join(directory, 'vendor'), { recursive: true });
  cpSync(join(root, 'LICENSE'), join(directory, 'LICENSE'));
  const params = { ...defaults, ...changes };
  writeFileSync(join(directory, 'main.ts'), source.replace(pattern, `export const DEFAULTS: Parameters = ${JSON.stringify(params, null, 2)};`));
  const result = spawnSync(process.execPath, [join(resolve(kit), 'cli/makefun.mjs'), 'grade-local',
    '--kit', resolve(kit), '--bot', directory, '--worktree', '--driver', 'process', '--json', '--save', join(directory, 'grade')],
    { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`Variant ${index}: ${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(result.stdout);
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2));
  rows.push({ index, changes, directory, report });
  const metrics = report.result.performance.metrics;
  console.log(JSON.stringify({ index, changes, directory,
    netSol: Number(metrics.net_pnl_lamports) / 1e9, fills: metrics.fills,
    coins: metrics.distinct_mints, drawdown: metrics.max_drawdown,
    compliant: metrics.constraints.compliant, concentration: report.concentration }));
}
writeFileSync(join(workspace, 'results.json'), JSON.stringify(rows, null, 2));
console.error(`Full sweep reports: ${workspace}`);
