// ============================================================================
// `npm run rea:audit` — REA (Reverse Engineer Anything) on OUR OWN shipped bytes.
//
// Source code says what we meant; REA reports what the build actually contains.
// Gates (exit 1 on failure):
//   kernel (shared + local): valid WASM · only import = env.memory (10 pages, shared/unshared)
//                            · the 4 ABI exports · ≥ MIN_SIMD v128 ops (proves the shipped
//                              bytes are the vectorized kernel, e.g. after a rewrite or a
//                              build-pipeline change that swaps in a scalar fallback)
//   web bundle:              0 parse failures · 0 integrity contradictions
//   release exposure:        no credential markers in shipped files
// Report → reports/rea/latest.md (+ compact evidence JSON; full evidence stays in /tmp).
//
// Needs: REA (`rea setup` installs it; override with REA_BIN / REA_NODE) and WABT 1.0.42
// (REA_WABT_BIN_DIRECTORY). See .claude/skills/rea-game-research/SKILL.md.
// ============================================================================
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const REA_HOME = join(homedir(), '.local/share/rea-node/node-v22.23.5-linux-x64/bin');
const REA_NODE = process.env.REA_NODE ?? join(REA_HOME, 'node');
const REA_BIN = process.env.REA_BIN ?? join(REA_HOME, 'rea');
const WABT = process.env.REA_WABT_BIN_DIRECTORY ?? join(homedir(), '.local/share/wabt/wabt-1.0.42/bin');
const MIN_SIMD = Number(process.env.REA_MIN_SIMD ?? 150); // measured 233 on 2026-11-25
const EXPECTED_EXPORTS = ['compute_d', 'kernel_version', 'prepare_x', 'project'];

for (const [what, p] of [['REA node', REA_NODE], ['REA', REA_BIN], ['WABT', WABT]])
  if (!existsSync(p)) {
    console.error(`[rea:audit] ${what} not found at ${p}. See .claude/skills/rea-game-research/SKILL.md → Setup.`);
    process.exit(2);
  }

const work = mkdtempSync(join(tmpdir(), 'rea-audit-'));
/** run a REA CLI command, return the final (non-progress) JSON record */
function rea(args) {
  const out = execFileSync(REA_NODE, [REA_BIN, ...args, '--json'], {
    cwd: work, // REA asks to run from a directory outside the analyzed target
    env: { ...process.env, REA_WABT_BIN_DIRECTORY: WABT },
    maxBuffer: 1 << 30,
    encoding: 'utf8',
  });
  const recs = out.split('\n').filter((l) => l.trim() && !l.startsWith('{"rea_progress"'));
  return JSON.parse(recs[recs.length - 1]);
}

console.log('[rea:audit] building…');
execFileSync('npm', ['run', '-s', 'build'], { cwd: root, stdio: 'inherit' });

const failures = [];
const rows = [];
const evidence = {};
const check = (ok, label, detail) => {
  rows.push(`| ${ok ? '✅' : '❌'} | ${label} | ${detail} |`);
  if (!ok) failures.push(`${label}: ${detail}`);
};

// ---- kernel variants
for (const variant of ['shared', 'local']) {
  const path = join(root, `kernel/target/mvrs_kernel.${variant}.wasm`);
  const ev = rea(['inspect-wasm-artifact', path]);
  const n = ev.normalized_result;
  const wat = typeof n.wat === 'string' ? n.wat : JSON.stringify(n.wat);
  const simd = (wat.match(/\b(?:f32x4|i32x4|u32x4|v128)\.[a-z_0-9]+/g) ?? []).length;
  const imports = n.imports ?? [];
  const exports = (n.exports ?? []).map((e) => /export "([^"]+)"/.exec(e)?.[1]).filter(Boolean);
  const memOk = imports.length === 1 && /"env" "memory" \(memory \(;0;\) 10 10( shared)?\)/.test(imports[0]) && imports[0].includes('shared') === (variant === 'shared');
  check(n.validation === 'valid', `kernel.${variant} valid`, `${n.validation} · sha256 ${n.artifact.sha256.slice(0, 16)}… · ${n.artifact.bytes} B`);
  check(memOk, `kernel.${variant} imports`, imports.join(' ').replace(/\|/g, '/'));
  check(EXPECTED_EXPORTS.every((e) => exports.includes(e)), `kernel.${variant} exports`, exports.join(', '));
  check(simd >= MIN_SIMD, `kernel.${variant} SIMD`, `${simd} v128 instructions (gate ≥ ${MIN_SIMD})`);
  evidence[`kernel_${variant}`] = { evidence_id: ev.evidence_id, sha256: n.artifact.sha256, simd, exports, imports };
}

// ---- Rust provenance
const rust = rea(['inspect-rust-binary', join(root, 'kernel/target/mvrs_kernel.local.wasm')]);
check(rust.normalized_result.format === 'wasm', 'kernel Rust inspection', `format ${rust.normalized_result.format} · ${rust.evidence_id.slice(0, 20)}…`);

// ---- web bundle (static graph, no execution)
const bundle = rea(['analyze-javascript-application', join(root, 'dist')]);
const bn = bundle.normalized_result;
check(bn.statistics.parse_failures === 0, 'bundle parse', `${bn.statistics.parsed_javascript_files} JS files · ${bn.statistics.visited_ast_nodes} AST nodes · ${bn.statistics.parse_failures} failures`);
check((bn.integrity_contradictions ?? []).length === 0, 'bundle integrity', `${(bn.integrity_contradictions ?? []).length} contradictions`);
evidence.bundle = { evidence_id: bundle.evidence_id, root_sha256: bn.root_artifact_sha256, statistics: bn.statistics };

// ---- release exposure
const exp = rea(['audit-release-exposure', join(root, 'dist')]);
const checks = exp.normalized_result.checks ?? [];
const cred = checks.find((c) => c.id === 'text.credential_markers');
check(!cred || ['not_observed', 'not_applicable'].includes(cred.status), 'no credentials shipped', `text.credential_markers: ${cred?.status ?? 'missing'}`);
evidence.exposure = { evidence_id: exp.evidence_id, checks: checks.map((c) => ({ id: c.id, status: c.status })) };

// ---- report
const outDir = join(root, 'reports/rea');
mkdirSync(outDir, { recursive: true });
const md = [
  `# REA audit — ${new Date().toISOString()}`,
  '',
  'Static evidence from REA on the shipped artifacts (nothing executed). Observations only; see limitations in the evidence records.',
  '',
  '| | check | evidence |',
  '|---|---|---|',
  ...rows,
  '',
  `Result: **${failures.length ? `FAILED (${failures.length})` : 'PASSED'}**`,
  '',
].join('\n');
writeFileSync(join(outDir, 'latest.md'), md);
writeFileSync(join(outDir, 'latest.evidence.json'), JSON.stringify(evidence, null, 2));
console.log(md);
if (failures.length) process.exit(1);
