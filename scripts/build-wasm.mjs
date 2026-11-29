// ============================================================================
// Builds the Rust kernel (kernel/) → wasm32-unknown-unknown + simd128 and emits
// two variants as base64 in src/generated/kernel-wasm.ts:
//   shared : memory import flagged `shared`  (SharedArrayBuffer, cross-origin isolated)
//   local  : plain imported memory           (fallback when not isolated, e.g. LAN http)
//
// Stable Rust cannot link `--shared-memory` without rebuilding core with +atomics
// (nightly build-std). The kernel uses no atomic instructions, so the only
// difference between the variants is the "shared" bit of the memory-import limits:
// we flip that single byte in the binary and let the engine (V8) validate it.
// ============================================================================
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const crate = join(root, 'kernel');
const RESERVED = 0x10000; // bus layout starts here (src/bus/layout.ts ADDR.BASE)

const cargo = process.env.CARGO ?? (existsSync(join(homedir(), '.cargo/bin/cargo')) ? join(homedir(), '.cargo/bin/cargo') : 'cargo');
execFileSync(cargo, ['build', '--release', '--quiet'], { cwd: crate, stdio: 'inherit' });
const local = readFileSync(join(crate, 'target/wasm32-unknown-unknown/release/mvrs_kernel.wasm'));

// ---------------------------------------------------------------- tiny wasm reader
function leb(buf, pos) {
  let result = 0;
  let shift = 0;
  let b;
  do {
    b = buf[pos++];
    result |= (b & 0x7f) << shift;
    shift += 7;
  } while (b & 0x80);
  return [result >>> 0, pos];
}
function sleb(buf, pos) {
  let result = 0;
  let shift = 0;
  let b;
  do {
    b = buf[pos++];
    result |= (b & 0x7f) << shift;
    shift += 7;
  } while (b & 0x80);
  if (shift < 32 && b & 0x40) result |= ~0 << shift;
  return [result, pos];
}
function sections(buf) {
  const out = [];
  let pos = 8;
  while (pos < buf.length) {
    const id = buf[pos++];
    let size;
    [size, pos] = leb(buf, pos);
    out.push({ id, start: pos, end: pos + size });
    pos += size;
  }
  return out;
}
const name = (buf, pos) => {
  let n;
  [n, pos] = leb(buf, pos);
  return [buf.subarray(pos, pos + n).toString('utf8'), pos + n];
};

/** Returns byte offset of the memory-import limits flag (env.memory). */
function findMemoryImportFlag(buf) {
  const imp = sections(buf).find((s) => s.id === 2);
  if (!imp) throw new Error('kernel: no import section (memory must be imported)');
  let [count, pos] = leb(buf, imp.start);
  for (let i = 0; i < count; i++) {
    let mod;
    let field;
    [mod, pos] = name(buf, pos);
    [field, pos] = name(buf, pos);
    const kind = buf[pos++];
    if (kind === 0x02) {
      if (mod !== 'env' || field !== 'memory') throw new Error(`kernel: unexpected memory import ${mod}.${field}`);
      return pos;
    }
    throw new Error(`kernel: unexpected import ${mod}.${field} (kind ${kind}) — kernel must be self-contained`);
  }
  throw new Error('kernel: memory import not found');
}

/** Highest byte written by active data segments (Rust statics) — must stay below RESERVED. */
function dataEnd(buf) {
  const data = sections(buf).find((s) => s.id === 11);
  if (!data) return 0;
  let [count, pos] = leb(buf, data.start);
  let end = 0;
  for (let i = 0; i < count; i++) {
    let flags;
    [flags, pos] = leb(buf, pos);
    if (flags === 1) {
      let len;
      [len, pos] = leb(buf, pos);
      pos += len;
      continue; // passive
    }
    if (flags === 2) [, pos] = leb(buf, pos); // memidx
    if (buf[pos++] !== 0x41) throw new Error('kernel: data offset is not i32.const');
    let off;
    [off, pos] = sleb(buf, pos);
    if (buf[pos++] !== 0x0b) throw new Error('kernel: bad data init expr');
    let len;
    [len, pos] = leb(buf, pos);
    end = Math.max(end, off + len);
    pos += len;
  }
  return end;
}

const flagAt = findMemoryImportFlag(local);
if (local[flagAt] !== 0x01) throw new Error(`kernel: expected limits flag 0x01 (min+max), got ${local[flagAt]}`);
const end = dataEnd(local);
if (end > RESERVED) throw new Error(`kernel: Rust statics end at 0x${end.toString(16)} > reserved 0x${RESERVED.toString(16)}`);

const shared = Buffer.from(local);
shared[flagAt] = 0x03; // min+max+shared

for (const [n, b] of [['local', local], ['shared', shared]]) {
  if (!WebAssembly.validate(b)) throw new Error(`kernel ${n}: engine validation failed`);
  const mod = new WebAssembly.Module(b);
  const exp = WebAssembly.Module.exports(mod).map((e) => e.name);
  for (const f of ['kernel_version', 'prepare_x', 'compute_d', 'project'])
    if (!exp.includes(f)) throw new Error(`kernel ${n}: missing export ${f}`);
}

// keep both exact variants on disk so `npm run rea:audit` can inspect the real shipped bytes
await writeFile(join(crate, 'target/mvrs_kernel.local.wasm'), local);
await writeFile(join(crate, 'target/mvrs_kernel.shared.wasm'), shared);

await mkdir(join(root, 'src/generated'), { recursive: true });
await writeFile(
  join(root, 'src/generated/kernel-wasm.ts'),
  `// AUTO-GENERATED by scripts/build-wasm.mjs from kernel/ (Rust) — do not edit.\n` +
    `export const KERNEL_SHARED_B64 = '${shared.toString('base64')}';\n` +
    `export const KERNEL_LOCAL_B64 = '${local.toString('base64')}';\n`,
);
console.log(`[build-wasm] Rust kernel ${local.length} B · statics end 0x${end.toString(16)} · shared+local variants OK`);

// ---------------------------------------------------------------- Genesis: the game-generation engine (genesis/)
// Own linear memory, no imports — the same bytes run in the Z-worker (generation), the main
// thread (live play), the Node game server (authoritative rooms) and the lab UI.
const gcrate = join(root, 'genesis');
execFileSync(cargo, ['build', '--release', '--quiet', '--target', 'wasm32-unknown-unknown', '--lib'], { cwd: gcrate, stdio: 'inherit' });
const genesis = readFileSync(join(gcrate, 'target/wasm32-unknown-unknown/release/mvrs_genesis.wasm'));
if (!WebAssembly.validate(genesis)) throw new Error('genesis: engine validation failed');
{
  const mod = new WebAssembly.Module(genesis);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length) throw new Error(`genesis: must be self-contained, imports ${imports.map((i) => `${i.module}.${i.name}`).join(', ')}`);
  const exp = WebAssembly.Module.exports(mod).map((e) => e.name);
  for (const f of ['memory', 'genesis_version', 'generate', 'game_new', 'game_tick', 'game_export', 'game_input', 'playtest', 'mutate_genome'])
    if (!exp.includes(f)) throw new Error(`genesis: missing export ${f}`);
}
await writeFile(join(root, 'src/generated/genesis-wasm.ts'),
  `// AUTO-GENERATED by scripts/build-wasm.mjs from genesis/ (Rust) — do not edit.\n` +
    `export const GENESIS_B64 = '${genesis.toString('base64')}';\n`);
console.log(`[build-wasm] Rust genesis engine ${genesis.length} B OK`);
