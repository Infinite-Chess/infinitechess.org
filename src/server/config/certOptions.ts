// src/server/config/certOptions.ts

/**
 * Provides the TLS key/cert pair for the HTTPS server, generating a self-signed
 * certificate on first run if one doesn't exist.
 */

import fs from 'fs';
import path from 'path';
import forge from 'node-forge';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Constants -------------------------------------------------------------------

const CERT_DIR = path.join(__dirname, '..', '..', '..', 'cert');

// Paths for the self-signed key and certificate files
const KEY_PATH = path.join(CERT_DIR, 'cert.key');
const CERT_PATH = path.join(CERT_DIR, 'cert.pem');

// Functions -------------------------------------------------------------------

/**
 * Retrieves SSL/TLS certificate options (a self-signed key + cert).
 *
 * This certificate only secures the loopback hop between cloudflared and this
 * server — public TLS terminates at Cloudflare's edge, and cloudflared reaches
 * the origin with `noTLSVerify`. So a self-signed cert is sufficient in every
 * environment, and its validity is never checked by anything.
 */
function get(): { key: Buffer; cert: Buffer } {
	ensureSelfSignedCertificate(); // Generates cert.key/cert.pem on first run if missing
	return {
		key: fs.readFileSync(KEY_PATH),
		cert: fs.readFileSync(CERT_PATH),
	};
}

/**
 * Ensures a self-signed cert.key and cert.pem exist in the
 * cert directory, generating them if missing. Idempotent.
 */
function ensureSelfSignedCertificate(): void {
	if (fs.existsSync(KEY_PATH) && fs.existsSync(CERT_PATH)) return; // Already exist

	const pki = forge.pki;
	const keys = pki.rsa.generateKeyPair(2048);
	const cert = pki.createCertificate();

	cert.publicKey = keys.publicKey;
	cert.serialNumber = '01';
	cert.validity.notBefore = new Date();
	cert.validity.notAfter = new Date();
	cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 1);

	const attrs = [{ name: 'commonName', value: 'localhost' }];

	cert.setSubject(attrs);
	cert.setIssuer(attrs);

	cert.sign(keys.privateKey, forge.md.sha256.create());

	// Convert the PEM-formatted keys to strings
	const privateKeyPem = pki.privateKeyToPem(keys.privateKey);
	const certPem = pki.certificateToPem(cert);

	// Write the key and cert
	fs.mkdirSync(CERT_DIR, { recursive: true });
	fs.writeFileSync(KEY_PATH, privateKeyPem);
	fs.writeFileSync(CERT_PATH, certPem);

	console.log('Generated self-signed certificate.');
}

// Exports ---------------------------------------------------------------------

export default { get };
