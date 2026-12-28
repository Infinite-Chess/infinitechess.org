// src/shared/util/math/primality.ts

/**
 * Deterministic primality testing of arbitrarily large integers, which the Huygen's legal moves
 * depend on, so every client and the server agree. Small inputs are trial-divided up to their
 * square root. Larger ones are trial-divided by small primes, then decided by Baillie-PSW, which
 * is exact below 2^64 (checked against Feitsma's list of every base-2 pseudoprime there) and has
 * no known counterexample above.
 */

import bimath from './bimath.js';

// Types -----------------------------------------------------------------------

/** Consecutive odd primes, whose product stays exact in a double. */
interface TrialGroup {
	primes: number[];
	product: bigint;
}

/** Precalculated values for Montgomery-reduced arithmetic modulo `n`, with `r = 2^shift > n`. */
interface MontgomeryContext {
	n: bigint;
	shift: bigint;
	/** `r - 1`, for reducing modulo `r`. */
	mask: bigint;
	/** `-n⁻¹ (mod r)`. */
	nPrime: bigint;
	/** 1 in Montgomery form. */
	one: bigint;
	/** -1 in Montgomery form. */
	minusOne: bigint;
	/** 2 in Montgomery form. */
	two: bigint;
}

// Constants -------------------------------------------------------------------

/** Inputs below this are decided by trial division alone, which beats Baillie-PSW up to here. */
const TRIAL_ONLY_LIMIT = 2 ** 27;
/** The least that larger inputs are trial-divided up to: below this, a prime costs about what it saves. */
const MIN_TRIAL_LIMIT = 2 ** 6;
/** The most that larger inputs are trial-divided up to. Below {@link TRIAL_ONLY_LIMIT}, so no input is itself a trial prime. */
const MAX_TRIAL_LIMIT = 2 ** 20;

// State -----------------------------------------------------------------------

/** The odd primes below {@link sievedLimit}, ascending. Grown on demand by larger inputs. */
let trialGroups: TrialGroup[] = [];
let sievedLimit = 0;

// Entry -----------------------------------------------------------------------

/** Whether the integer `n` is prime. */
export function isPrime(n: bigint | number): boolean {
	if (n < TRIAL_ONLY_LIMIT) return isPrimeSmall(Number(n));
	return isPrimeLarge(BigInt(n));
}

/** {@link isPrime} for `n` below {@link TRIAL_ONLY_LIMIT}, by trial division up to its square root. */
function isPrimeSmall(n: number): boolean {
	if (n < 2) return false;
	if (n % 2 === 0) return n === 2;
	ensureSieved(Math.sqrt(TRIAL_ONLY_LIMIT));
	for (const group of trialGroups) {
		for (const prime of group.primes) {
			if (prime * prime > n) return true;
			if (n % prime === 0) return false;
		}
	}
	return true;
}

/** {@link isPrime} for `n` from {@link TRIAL_ONLY_LIMIT} up, by trial division then Baillie-PSW. */
function isPrimeLarge(n: bigint): boolean {
	if (!(n & 1n)) return false;
	const bits = bimath.bitLength_bisection(n);
	if (hasTrialFactor(n, getTrialLimit(bits))) return false;
	const ctx = createMontgomeryContext(n, bits);
	return isStrongProbablePrimeBase2(ctx) && isLucasProbablePrime(ctx);
}

// Trial Division --------------------------------------------------------------

/**
 * How far to trial-divide an input of the given bit length. Each further prime costs time linear
 * in the input, while the Baillie-PSW it might spare grows faster, so larger inputs go further.
 */
function getTrialLimit(bits: number): number {
	return Math.min(MAX_TRIAL_LIMIT, Math.max(MIN_TRIAL_LIMIT, (bits * bits) / 256));
}

/** Whether an odd prime below about `limit` divides `n`, which must exceed every such prime. */
function hasTrialFactor(n: bigint, limit: number): boolean {
	ensureSieved(limit);
	for (const group of trialGroups) {
		if (group.primes[0]! > limit) return false;
		const residue = Number(n % group.product);
		for (const prime of group.primes) if (residue % prime === 0) return true;
	}
	return false;
}

/** Extends {@link trialGroups} to cover the primes below `limit`. */
function ensureSieved(limit: number): void {
	if (limit <= sievedLimit) return;
	sievedLimit = Math.min(MAX_TRIAL_LIMIT, 2 ** Math.ceil(Math.log2(limit)));
	trialGroups = groupPrimes(sieveOddPrimes(sievedLimit));
}

/** The odd primes below `limit`, by the sieve of Eratosthenes. */
function sieveOddPrimes(limit: number): number[] {
	const isComposite = new Uint8Array(limit);
	const primes: number[] = [];
	for (let i = 3; i < limit; i += 2) {
		if (isComposite[i]) continue;
		primes.push(i);
		for (let multiple = i * i; multiple < limit; multiple += 2 * i) isComposite[multiple] = 1;
	}
	return primes;
}

/** Packs ascending primes into {@link TrialGroup}s. */
function groupPrimes(primes: number[]): TrialGroup[] {
	const groups: TrialGroup[] = [];
	let group: number[] = [];
	let product = 1;
	for (const prime of primes) {
		if (product * prime > Number.MAX_SAFE_INTEGER) {
			groups.push({ primes: group, product: BigInt(product) });
			group = [];
			product = 1;
		}
		group.push(prime);
		product *= prime;
	}
	if (group.length > 0) groups.push({ primes: group, product: BigInt(product) });
	return groups;
}

// Miller-Rabin ----------------------------------------------------------------

/** Whether odd `ctx.n` is a strong probable prime to base 2, Miller-Rabin's half of Baillie-PSW. */
function isStrongProbablePrimeBase2(ctx: MontgomeryContext): boolean {
	const { d, s } = splitPowersOfTwo(ctx.n - 1n);
	let x = montgomeryPowOfTwo(d, ctx);
	if (x === ctx.one || x === ctx.minusOne) return true;
	for (let i = 1; i < s; i++) {
		x = montgomeryMultiply(x, x, ctx);
		if (x === ctx.minusOne) return true;
		if (x === ctx.one) return false;
	}
	return false;
}

/** Splits positive `m` into `d · 2^s`, with `d` odd and given in binary. */
function splitPowersOfTwo(m: bigint): { d: string; s: number } {
	const binary = m.toString(2);
	const s = binary.length - 1 - binary.lastIndexOf('1');
	return { d: binary.slice(0, binary.length - s), s };
}

// Lucas Test ------------------------------------------------------------------

/**
 * The almost-extra-strong Lucas probable-prime test of odd `ctx.n`, with Q = 1 and P the least
 * from 3 whose discriminant P² - 4 is a non-residue. After Miller-Rabin base 2, this completes
 * Baillie-PSW. See https://en.wikipedia.org/wiki/Lucas_pseudoprime
 */
function isLucasProbablePrime(ctx: MontgomeryContext): boolean {
	const p = findLucasParameter(ctx.n);
	if (p === undefined) return false;
	const { d, s } = splitPowersOfTwo(ctx.n + 1n);
	let v = lucasV(toMontgomery(BigInt(p), ctx), d, ctx);
	if (v === ctx.two || v === ctx.n - ctx.two) return true;
	for (let r = 0; r < s - 1; r++) {
		if (v === 0n) return true;
		v = subtractMod(montgomeryMultiply(v, v, ctx), ctx.two, ctx.n);
	}
	return false;
}

/** The Lucas parameter P for odd `n`, or undefined if searching for it proves `n` composite. */
function findLucasParameter(n: bigint): number | undefined {
	// Load-bearing: modulo a square no symbol is -1, so the search would never end. Only a square
	// whose root has solely Wieferich prime factors passes Miller-Rabin base 2, and none is known
	// from TRIAL_ONLY_LIMIT up.
	if (bimath.sqrt(n) ** 2n === n) return undefined;
	for (let p = 3; ; p++) {
		const symbol = jacobi(p * p - 4, n);
		if (symbol === -1) return p;
		if (symbol === 0) return undefined; // n shares a factor with the smaller P² - 4
	}
}

/** The Jacobi symbol (a/n), for positive `a` exact in a double and odd `n`. */
function jacobi(a: number, n: bigint): number {
	// One step of the binary algorithm with n as a BigInt, after which reciprocity leaves only doubles
	let sign = 1;
	const nMod8 = Number(n & 7n);
	while (a % 2 === 0) {
		a /= 2;
		if (nMod8 === 3 || nMod8 === 5) sign = -sign;
	}
	if (a % 4 === 3 && nMod8 % 4 === 3) sign = -sign;
	return sign * jacobiDouble(Number(n % BigInt(a)), a);
}

/** {@link jacobi} with both operands doubles. */
function jacobiDouble(a: number, n: number): number {
	let sign = 1;
	while (a !== 0) {
		while (a % 2 === 0) {
			a /= 2;
			if (n % 8 === 3 || n % 8 === 5) sign = -sign;
		}
		[a, n] = [n, a];
		if (a % 4 === 3 && n % 4 === 3) sign = -sign;
		a %= n;
	}
	return n === 1 ? sign : 0;
}

/** V_k of the Lucas sequence with parameters (P, 1), with `p` and the result in Montgomery form and `k` in binary. */
function lucasV(p: bigint, k: string, ctx: MontgomeryContext): bigint {
	// Climbs from (V_0, V_1) by V_2j = V_j² - 2 and V_2j+1 = V_j · V_j+1 - P
	let v = ctx.two;
	let vNext = p;
	for (const digit of k) {
		const mixed = subtractMod(montgomeryMultiply(v, vNext, ctx), p, ctx.n);
		if (digit === '1') {
			v = mixed;
			vNext = subtractMod(montgomeryMultiply(vNext, vNext, ctx), ctx.two, ctx.n);
		} else {
			vNext = mixed;
			v = subtractMod(montgomeryMultiply(v, v, ctx), ctx.two, ctx.n);
		}
	}
	return v;
}

// Montgomery Arithmetic -------------------------------------------------------

/** Creates the {@link MontgomeryContext} for odd `n` of the given bit length. */
function createMontgomeryContext(n: bigint, bits: number): MontgomeryContext {
	const shift = BigInt(bits);
	const mask = (1n << shift) - 1n;
	// Newton's iteration doubles the correct low bits of n⁻¹ each step; n is its own inverse mod 8.
	let inverse = n & mask;
	for (let correct = 3; correct < bits; correct *= 2)
		inverse = (inverse * (2n - n * inverse)) & mask;
	const one = (1n << shift) % n;
	const two = doubleMod(one, n);
	return { n, shift, mask, nPrime: -inverse & mask, one, minusOne: n - one, two };
}

/** Converts `a` into Montgomery form. */
function toMontgomery(a: bigint, ctx: MontgomeryContext): bigint {
	return (a << ctx.shift) % ctx.n;
}

/** Multiplies two numbers in Montgomery form. */
function montgomeryMultiply(a: bigint, b: bigint, ctx: MontgomeryContext): bigint {
	const product = a * b;
	const m = ((product & ctx.mask) * ctx.nPrime) & ctx.mask;
	const reduced = (product + m * ctx.n) >> ctx.shift;
	return reduced >= ctx.n ? reduced - ctx.n : reduced;
}

/** `a - b`, modulo `n`, for both in [0, n). In Montgomery form too, since subtraction commutes with it. */
function subtractMod(a: bigint, b: bigint, n: bigint): bigint {
	const difference = a - b;
	return difference < 0n ? difference + n : difference;
}

/** `2a`, modulo `n`, for `a` in [0, n). In Montgomery form too, since doubling commutes with it. */
function doubleMod(a: bigint, n: bigint): bigint {
	const doubled = a << 1n;
	return doubled >= n ? doubled - n : doubled;
}

/** `2^exponent` in Montgomery form, for `exponent` in binary: by squaring, with each multiplication by 2 a doubling. */
function montgomeryPowOfTwo(exponent: string, ctx: MontgomeryContext): bigint {
	let result = ctx.two; // The leading 1 digit
	for (let i = 1; i < exponent.length; i++) {
		result = montgomeryMultiply(result, result, ctx);
		if (exponent[i] === '1') result = doubleMod(result, ctx.n);
	}
	return result;
}
