// src/shared/util/math/primality.unit.test.ts

/**
 * Catches isPrime misjudging an integer: small ones against a sieve, and large ones that are
 * known primes or composites built to fool weaker tests.
 */

import { describe, it, expect } from 'vitest';

import { isPrime } from './primality.js';

/** Whether each integer below `limit` is prime, by the sieve of Eratosthenes. */
function sieve(limit: number): boolean[] {
	const primes = Array.from({ length: limit }, (_, i) => i >= 2);
	for (let i = 2; i * i < limit; i++) {
		if (!primes[i]) continue;
		for (let multiple = i * i; multiple < limit; multiple += i) primes[multiple] = false;
	}
	return primes;
}

describe('isPrime', () => {
	it('agrees with a sieve on every integer below 10000, as a number and as a bigint', () => {
		const primes = sieve(10_000);
		expect(primes.map((_, n) => isPrime(n))).toEqual(primes);
		expect(primes.map((_, n) => isPrime(BigInt(n)))).toEqual(primes);
	});

	it.each([-7, -2, -1n, -97n])('rejects negative %s', (n) => {
		expect(isPrime(n)).toBe(false);
	});

	it.each([
		4294967291, // A large prime given as a number
		18446744073709551557n, // The largest prime below 2^64
		2n ** 89n - 1n,
		2n ** 127n - 1n,
		2n ** 521n - 1n,
		2n ** 1279n - 1n,
	])('accepts prime %s', (n) => {
		expect(isPrime(n)).toBe(true);
	});

	it.each([
		2n ** 65n, // A large even number
		// Strong pseudoprimes to base 2, which only the Lucas test rejects
		3825123056546413051n,
		3317044064679887385961981n,
		4315251449n, // A Lucas pseudoprime, which only Miller-Rabin base 2 rejects
		(2n ** 89n - 1n) * (2n ** 127n - 1n),
		(2n ** 521n - 1n) * (2n ** 607n - 1n),
	])('rejects composite %s', (n) => {
		expect(isPrime(n)).toBe(false);
	});
});
