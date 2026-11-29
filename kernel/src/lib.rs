//! ============================================================================
//!  Multiverse normalization kernel — X → Y block-matrix projection.
//!  Rust `no_std`, WASM SIMD (v128), operating in place on the shared WASM Bus.
//!
//!  Layout contract (must match src/bus/layout.ts):
//!    NP    = 12 padded stats (9 real + 3 zero lanes) → every row is 3 × v128
//!    D(x)  = NP × NP f32, row-major
//!    BLOCK = 160 f32 (640 B): W[144] | w_base[12] | bias | lo | hi | reserved
//!
//!    D_ij = sgn(x̂_i − x̂_j) · ln(1 + |x̂_i − x̂_j|)
//!    y_k  = lo + (hi − lo) · σ( w_base·x̂ + Σ_ij W_ij·D_ij + bias )
//!
//!  No allocation, no std, no libm: ln / exp are SIMD polynomial approximations.
//! ============================================================================
#![no_std]

use core::arch::wasm32::*;
use core::f32::consts::{LN_2, LOG2_E, SQRT_2};

pub const NP: usize = 12;
pub const BLOCK_FLOATS: usize = 160;
const BASE: usize = NP * NP; // 144
const BIAS: usize = BASE + NP; // 156
const LO: usize = BIAS + 1; // 157
const HI: usize = BIAS + 2; // 158

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

/// ln(1 + a) for a ≥ 0 on four lanes.
/// Range-reduce 1+a = 2^e · m with m ∈ [√½, √2), then ln m = 2·atanh(t), t = (m−1)/(m+1),
/// |t| ≤ 0.1716 → a 4-term odd series is accurate to ~3e-8.
#[inline(always)]
fn log1p4(a: v128) -> v128 {
    let one = f32x4_splat(1.0);
    let bits = f32x4_add(a, one);
    let mut e = i32x4_sub(v128_and(u32x4_shr(bits, 23), i32x4_splat(0xff)), i32x4_splat(127));
    let mut m = v128_or(v128_and(bits, i32x4_splat(0x007f_ffff)), i32x4_splat(0x3f80_0000));
    let big = f32x4_gt(m, f32x4_splat(SQRT_2));
    m = v128_bitselect(f32x4_mul(m, f32x4_splat(0.5)), m, big);
    e = i32x4_sub(e, big); // mask lanes are −1 → e + 1
    let t = f32x4_div(f32x4_sub(m, one), f32x4_add(m, one));
    let t2 = f32x4_mul(t, t);
    let mut p = f32x4_add(f32x4_mul(f32x4_splat(1.0 / 7.0), t2), f32x4_splat(1.0 / 5.0));
    p = f32x4_add(f32x4_mul(p, t2), f32x4_splat(1.0 / 3.0));
    p = f32x4_add(f32x4_mul(p, t2), one);
    f32x4_add(
        f32x4_mul(f32x4_convert_i32x4(e), f32x4_splat(LN_2)),
        f32x4_mul(f32x4_add(t, t), p),
    )
}

/// e^v, |v| ≤ 20. Cody–Waite style reduction + degree-6 polynomial.
#[inline(always)]
fn expf(v: f32) -> f32 {
    let n = f32x4_extract_lane::<0>(f32x4_nearest(f32x4_splat(v * LOG2_E)));
    let r = v - n * LN_2;
    let mut p = 1.0 / 720.0;
    p = p * r + 1.0 / 120.0;
    p = p * r + 1.0 / 24.0;
    p = p * r + 1.0 / 6.0;
    p = p * r + 0.5;
    p = p * r + 1.0;
    p = p * r + 1.0;
    p * f32::from_bits((((n as i32) + 127) << 23) as u32)
}

#[inline(always)]
fn sigmoid(z: f32) -> f32 {
    1.0 / (1.0 + expf(-z.clamp(-20.0, 20.0)))
}

#[inline(always)]
unsafe fn ld(p: *const f32) -> v128 {
    v128_load(p as *const v128)
}

#[inline(always)]
unsafe fn st(p: *mut f32, v: v128) {
    v128_store(p as *mut v128, v)
}

/// ABI/layout version checked by the host.
#[no_mangle]
pub extern "C" fn kernel_version() -> i32 {
    2
}

/// x̂ = ln(1 + max(0, raw) · inv_ref) — the logarithmic soft-cap of axis X.
///
/// # Safety
/// `raw` and `hat` must point to NP f32 inside the bus memory.
#[no_mangle]
pub unsafe extern "C" fn prepare_x(raw: *const f32, hat: *mut f32, inv_ref: f32) {
    let s = f32x4_splat(inv_ref);
    let zero = f32x4_splat(0.0);
    for q in 0..NP / 4 {
        st(hat.add(q * 4), log1p4(f32x4_mul(f32x4_max(ld(raw.add(q * 4)), zero), s)));
    }
}

/// Inner differential matrix D(x) (antisymmetric, NP × NP).
///
/// # Safety
/// `x` → NP f32, `d` → NP·NP f32, both inside the bus memory.
#[no_mangle]
pub unsafe extern "C" fn compute_d(x: *const f32, d: *mut f32) {
    let sign = u32x4_splat(0x8000_0000);
    for i in 0..NP {
        let xi = v128_load32_splat(x.add(i) as *const u32);
        for q in 0..NP / 4 {
            let diff = f32x4_sub(xi, ld(x.add(q * 4)));
            st(d.add(i * NP + q * 4), v128_or(log1p4(f32x4_abs(diff)), v128_and(diff, sign)));
        }
    }
}

/// Outer block matrix B^(Y): one Hadamard(W^(Y,k), D) reduction per local parameter k
/// (36 × v128 mul/add) + w_base·x̂ (3 × v128) → σ → mapped into [lo, hi].
///
/// # Safety
/// `blocks` → k·BLOCK_FLOATS f32, `xhat` → NP, `d` → NP·NP, `out` → k f32.
#[no_mangle]
pub unsafe extern "C" fn project(blocks: *const f32, k: usize, xhat: *const f32, d: *const f32, out: *mut f32) {
    for kk in 0..k {
        let b = blocks.add(kk * BLOCK_FLOATS);
        let mut acc = f32x4_splat(0.0);
        for q in 0..BASE / 4 {
            acc = f32x4_add(acc, f32x4_mul(ld(b.add(q * 4)), ld(d.add(q * 4))));
        }
        for q in 0..NP / 4 {
            acc = f32x4_add(acc, f32x4_mul(ld(b.add(BASE + q * 4)), ld(xhat.add(q * 4))));
        }
        let z = (f32x4_extract_lane::<0>(acc) + f32x4_extract_lane::<1>(acc))
            + (f32x4_extract_lane::<2>(acc) + f32x4_extract_lane::<3>(acc))
            + *b.add(BIAS);
        let lo = *b.add(LO);
        let hi = *b.add(HI);
        *out.add(kk) = lo + (hi - lo) * sigmoid(z);
    }
}
