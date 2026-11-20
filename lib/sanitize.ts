// lib/sanitize.ts — Phase 12.
// Free-text sanitizer for staff-entered content. Strips ASCII control
// characters (C0 and C1 ranges, plus DEL) except newline and tab, then trims.
// Introduced for candidate notes; other free-text fields predate this helper
// and are unchanged (out of Phase 12 scope).
export function sanitizeFreeText(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '').trim();
}
