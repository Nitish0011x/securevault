# Security model

## What is protected, and from whom

| Threat | Mitigation | Verified by |
|---|---|---|
| Disk / backup theft | Every file is AES-256-GCM encrypted with its own random key; keys are wrapped by the master key, which is never stored beside the data in production | test: plaintext marker absent from disk; wrapped keys differ per file |
| DB leak | Passwords hashed with scrypt (per-user salt); refresh tokens, OTPs, share tokens and PINs stored only as hashes; document numbers and TOTP secrets encrypted | tests: DB column doesn't contain the number |
| One user reading another's data (IDOR) | Every document, folder and share query is scoped by `user_id`; foreign ids return 404 | test: 8 endpoints probed as another user, plus bulk and move-to-foreign-folder |
| Stolen access token | 15-minute lifetime, in memory only, bound to a server-side session that can be revoked at once (logout, password change, remote sign-out) | test: token dies on logout |
| Stolen refresh cookie | `httpOnly`, `SameSite=Strict`, `Secure` in production, rotated on each use; replay of a rotated token revokes the session | test: replay detection |
| CSRF | `SameSite=Strict` cookie plus mandatory custom header plus `Origin` check on cookie-authenticated endpoints; API calls use a bearer header that browsers never attach automatically | test: refresh without header → 403 |
| Credential stuffing / brute force | Per-IP rate limits on login, OTP, reset, share endpoints; account lockout after 5 failures (15 min); OTPs allow 5 attempts; share PINs throttled per link regardless of IP; constant-time-ish handling of unknown emails | tests for lockout, OTP lock, PIN throttle, 429s |
| Account enumeration | Registration, resend and forgot-password give identical responses for known and unknown emails | test |
| Malicious uploads | File type decided by magic bytes (PDF/PNG/JPEG only), declared type must match, 10 MB cap, filenames sanitised, stored under server-generated UUIDs (no path traversal), served with `nosniff` and a locked-down CSP | tests: HTML renamed `.png` rejected; `../../etc/passwd.pdf` neutralised |
| SQL injection | Parameterised queries everywhere; sort columns come from an allow-list; `LIKE` wildcards escaped | test: injection strings in `sort`/`q` |
| XSS | React escapes output; no `dangerouslySetInnerHTML`; strict CSP (`default-src 'self'`, no inline scripts) | e2e: no console errors |
| Link leakage | Share tokens are random, stored hashed, short-lived, revocable; the public view never includes the document number or notes; file URLs live 60 s and die with the share | test: revoked/expired/trashed links stop working |
| TOTP replay | Last used time-step stored; codes must be newer | test |
| Secrets in logs | Codes, tokens, passwords and document contents are never logged in production (mail bodies are only printed in development) | code review |

## Known limitations (read before production)

- **The master key is the crown jewel.** It is read from an environment variable. For higher assurance, move wrapping to a KMS/HSM (`encryptFile`/`decryptFile` in `src/secure.js` are the only places that touch it). There is **no key-rotation tool** yet.
- **Server-side encryption.** The server sees plaintext while encrypting/decrypting. This protects data at rest, not against a fully compromised running server. It is not end-to-end encryption.
- **Files are processed in memory** (≤ 10 MB each), which is fine for this scale but not for very large files.
- **Rate limiting is in-process.** Behind several instances or a restart it resets; use a shared store or a gateway-level limiter for multi-node setups.
- **SQLite on one node.** Fine for a single instance; use a server database for horizontal scaling.
- **No malware scanning** of uploads, and no recovery codes for 2FA yet (an admin cannot reset 2FA; delete-and-recreate is the fallback).
- **Email delivery is a plug-in point**; without a working gateway, OTP and reminder emails will not arrive.
- No independent audit or penetration test has been performed.

## Reporting a vulnerability

Please report privately to the maintainer rather than opening a public issue, and allow reasonable time for a fix.
