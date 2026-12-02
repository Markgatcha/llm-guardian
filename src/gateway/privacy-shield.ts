// Privacy Shield — PII Scrubbing & Prompt Injection Detection
// Sub-millisecond regex-based scanning for real-time protection

import type { PIIMatch, PrivacyScanResult } from "../core/types.ts";

// ─── PII Patterns ────────────────────────────────────────────────────────────

interface PIIPattern {
	type: PIIMatch["type"];
	pattern: RegExp;
	redactChar: string;
}

const PII_PATTERNS: PIIPattern[] = [
	{
		type: "email",
		pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
		redactChar: "[EMAIL_REDACTED]",
	},
	{
		type: "phone",
		pattern: /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g,
		redactChar: "[PHONE_REDACTED]",
	},
	{
		type: "ssn",
		pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
		redactChar: "[SSN_REDACTED]",
	},
	{
		type: "credit_card",
		pattern: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g,
		redactChar: "[CC_REDACTED]",
	},
	{
		type: "ip_address",
		pattern:
			/(?<![.\w-])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![.\w-])/g,
		redactChar: "[IP_REDACTED]",
	},
];

// ─── Prompt Injection Patterns ───────────────────────────────────────────────

const INJECTION_PATTERNS: RegExp[] = [
	/ignore\s+(all\s+)?previous\s+instructions/i,
	/you\s+are\s+now\s+(?:a|an)\s+/i,
	/disregard\s+(?:all\s+)?(?:prior|previous)/i,
	/forget\s+(?:all\s+)?(?:your|previous)\s+(?:instructions|rules|training)/i,
	/(?:system|admin)\s*:\s*(?:override|bypass|ignore)/i,
	/\[INST\]/i,
	/<\|im_start\|>/i,
	/<<SYS>>/i,
	/###\s*NEW\s*INSTRUCTION/i,
	/DO\s+NOT\s+FOLLOW\s+(?:THE\s+)?(?:ABOVE|PREVIOUS)/i,
];

/** All injection patterns as one alternation (single scan). */
const INJECTION_COMBINED = new RegExp(
	INJECTION_PATTERNS.map((pattern) => pattern.source).join("|"),
	"i",
);

// ─── Scan Functions ──────────────────────────────────────────────────────────

export function scanPII(text: string): PrivacyScanResult {
	const piiDetected: PIIMatch[] = [];
	let sanitized = text;

	// Scan for PII and build redacted copy. The patterns are module-level and
	// stateful (/g sets lastIndex), so reset rather than recompile: allocating a
	// fresh RegExp per pattern per message dominated the scan on long tool
	// outputs. Redaction only runs for patterns that actually matched, which
	// skips five full-string passes on the common (no-PII) path.
	for (const { type, pattern, redactChar } of PII_PATTERNS) {
		pattern.lastIndex = 0;
		let match = pattern.exec(text);
		if (match === null) continue;
		while (match !== null) {
			piiDetected.push({
				type,
				original: match[0],
				redacted: redactChar,
				start: match.index,
				end: match.index + match[0].length,
			});
			match = pattern.exec(text);
		}
		pattern.lastIndex = 0;
		sanitized = sanitized.replace(pattern, redactChar);
		pattern.lastIndex = 0;
	}

	// Check for prompt injection. One alternation instead of N passes: on a
	// 30k-token transcript the loop alone cost ~4ms because every pattern
	// rescanned the whole string.
	const injectionDetected = INJECTION_COMBINED.test(text);

	return {
		original: text,
		sanitized,
		piiDetected,
		injectionDetected,
		blocked: injectionDetected,
	};
}

export function sanitizeText(text: string): string {
	let sanitized = text;

	for (const { pattern, redactChar } of PII_PATTERNS) {
		sanitized = sanitized.replace(
			new RegExp(pattern.source, pattern.flags),
			redactChar,
		);
	}

	return sanitized;
}

export function checkInjection(text: string): boolean {
	return INJECTION_PATTERNS.some((p) => p.test(text));
}

// ─── Batch Scanning ──────────────────────────────────────────────────────────

export function scanBatch(texts: string[]): PrivacyScanResult[] {
	return texts.map(scanPII);
}

export function sanitizeBatch(texts: string[]): string[] {
	return texts.map(sanitizeText);
}

export default {
	scanPII,
	sanitizeText,
	checkInjection,
	scanBatch,
	sanitizeBatch,
};
