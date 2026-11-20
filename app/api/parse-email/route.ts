import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/access';
import { forbidden, isSecurityOrAdmin } from '@/lib/auth-guard';
import { simpleParser } from 'mailparser';
import { normalizeClearance } from '@/lib/normalize-clearance';

export const dynamic = 'force-dynamic';

// Known NHN field labels — used to reject captured "values" that are actually the next field's label
// (happens when a field is left blank and the parser reads the following line)
const FIELD_LABEL_BODY =
  '(?:employee\\s*name|preferred\\s*name|candidate\\s*name|full\\s*name|start(?:\\s*\\/\\s*transfer)?\\s*date|hire\\s*date|business\\s*unit(?:\\s*\\/\\s*org)?|contract\\s*name|program\\s*manager|manager|time\\s*sheet\\s*approver|timesheet\\s*approver|(?:work\\s*)?location|clearance\\s*require(?:ment|d)?(?:\\s*to\\s*start)?|clearance\\s*upgrade(?:\\s*\\(if\\s*required\\))?|clearance|internal\\s*(?:job\\s*)?title|external\\s*(?:job\\s*)?title|special\\s*contingency(?:\\s*\\([^)]*\\))?|note\\(?s?\\)?|comments|remarks|justification(?:\\s*for\\s*clearance)?|processing\\s*type|crossover(?:\\s*hire)?)';
// Value IS a bare label ending in a colon, e.g. "Start date:" (blank field, next label captured).
// The colon is required so legitimate values that happen to match a label word (e.g. "Crossover") are kept.
const FIELD_LABEL_RE = new RegExp('^' + FIELD_LABEL_BODY + '\\s*:\\s*$', 'i');
// Value STARTS with another label + colon, e.g. "Start/Transfer Date:\t8/15/2026" (blank field, next row captured)
const FIELD_LABEL_START_RE = new RegExp('^' + FIELD_LABEL_BODY + '\\s*:', 'i');

// Returns '' if the captured value is actually a field label / another field's row (i.e. the real value was blank)
function rejectLabelValue(val: string): string {
  const v = (val || '').trim();
  if (!v) return '';
  // Only punctuation/separators (e.g. ":" or "-") means the field was blank
  if (/^[:\-\u2013\u2014.,;\s]+$/.test(v)) return '';
  if (FIELD_LABEL_RE.test(v)) return '';
  if (FIELD_LABEL_START_RE.test(v)) return '';
  // Any short text ending in a colon is almost certainly a label, not a value
  if (/^[A-Za-z][A-Za-z0-9\s/()\-]{0,60}:$/.test(v)) return '';
  return v;
}

// Extract fields from the email body text (the table format)
function parseEmailBody(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!text) return fields;

  // Normalize line endings and clean up
  const cleaned = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Helper: match field with value on same line or next line
  const matchField = (pattern: string): string => {
    // Same-line with tab: "Key:\tValue" or "Key\tValue"
    const tabLine = cleaned.match(new RegExp(pattern + ':?\\t+([^\\n]+)', 'i'));
    const tabVal = tabLine ? rejectLabelValue(tabLine[1]) : '';
    if (tabVal) return tabVal;
    // Same-line with colon+space: "Key: Value"
    const colonLine = cleaned.match(new RegExp(pattern + ':\\s*([^\\n:][^\\n]*)', 'i'));
    const colonVal = colonLine ? rejectLabelValue(colonLine[1]) : '';
    if (colonVal) return colonVal;
    // Next-line: "Key:\n  Value" (HTML table text extraction)
    // If the next line is another field label, the field was blank — return nothing
    const nextLine = cleaned.match(new RegExp(pattern + '\\s*:?\\s*\\n\\s*([^\\n]+)', 'i'));
    const nextVal = nextLine ? rejectLabelValue(nextLine[1]) : '';
    if (nextVal) return nextVal;
    return '';
  };

  // Try to extract Employee Name
  const empName = matchField('Employee\\s*Name');
  if (empName) fields.employeeName = empName;

  // Preferred Name
  const prefName = matchField('Preferred\\s*Name');
  if (prefName) fields.preferredName = prefName;

  // Start Date (handles "Start/Transfer Date:" format)
  const startVal = matchField('Start(?:\\s*/\\s*Transfer)?\\s*Date');
  if (startVal) fields.startDate = startVal;

  // Business Unit (handles "Business Unit/Org:" format)
  const buVal = matchField('Business\\s*Unit(?:\\s*/\\s*Org)?');
  if (buVal) fields.businessUnit = buVal;

  // Contract Name
  const contractVal = matchField('Contract\\s*Name');
  if (contractVal) fields.contractName = contractVal;

  // Program Manager (try "Program Manager" first, then fall back to standalone "Manager")
  const progMgrVal = matchField('Program\\s*Manager');
  if (progMgrVal) {
    fields.manager = progMgrVal;
  } else {
    const mgrVal = matchField('(?:^|\\n)\\s*Manager');
    if (mgrVal && !/time\s*sheet/i.test(mgrVal) && !/attention/i.test(mgrVal) && !/supervisor/i.test(mgrVal)) {
      fields.manager = mgrVal;
    }
  }

  // Time Sheet Approver
  const tsVal = matchField('Time\\s*(?:Sheet|sheet)\\s*Approver');
  if (tsVal) fields.timesheetApprover = tsVal;

  // Location
  const locVal = matchField('Location');
  if (locVal) fields.location = locVal;

  // Clearance Requirement - handle combined line format
  // Format: "Clearance Requirement to start: Clearance Upgrade (if required):\tSecret"
  // Or multi-line: key on one line, value on next
  // Strategy: use matchField for the combined key, then strip any "Clearance Upgrade..." prefix from the value
  // Try the full combined key first (most specific)
  // "Clearance Requirement to start: Clearance Upgrade (if required):" → value
  const clearCombinedTab = cleaned.match(/Clearance\s*Require(?:ment|d)(?:\s*to\s*start)?[:\s]*(?:Clearance\s*Upgrade\s*(?:\(if\s*required\))?\s*:?)?\t+([^\n]+)/i);
  if (clearCombinedTab && clearCombinedTab[1].trim()) {
    fields.clearanceRequired = clearCombinedTab[1].trim();
  }
  if (!fields.clearanceRequired) {
    // Try same-line combined: everything after last colon before newline
    const clearCombinedLine = cleaned.match(/Clearance\s*Require(?:ment|d)(?:\s*to\s*start)?\s*:.*?:\s*([^\n:]+)/i);
    if (clearCombinedLine && clearCombinedLine[1].trim()) {
      fields.clearanceRequired = clearCombinedLine[1].trim();
    }
  }
  if (!fields.clearanceRequired) {
    // Try value on next line after the combined key
    const clearNextLine = cleaned.match(/Clearance\s*Require(?:ment|d)(?:\s*to\s*start)?\s*:.*\n\s*([^\n]+)/i);
    if (clearNextLine && clearNextLine[1].trim() && !/clearance/i.test(clearNextLine[1].trim())) {
      fields.clearanceRequired = clearNextLine[1].trim();
    }
  }
  if (!fields.clearanceRequired) {
    // Simple: "Clearance Required: Secret" or "Clearance: Secret"
    let clearVal = matchField('Clearance\\s*Require(?:ment|d)?(?:\\s*to\\s*start)?');
    if (clearVal) {
      // Strip "Clearance Upgrade..." prefix if present
      const stripped = clearVal.match(/^Clearance\s*Upgrade\s*(?:\(if\s*required\))?\s*:?\s*(.+)/i);
      if (stripped && stripped[1].trim()) clearVal = stripped[1].trim();
      if (clearVal && !/^Clearance\s*Upgrade/i.test(clearVal)) {
        fields.clearanceRequired = clearVal;
      }
    }
  }
  if (!fields.clearanceRequired) {
    // Bare "Clearance: value" 
    const bareVal = matchField('Clearance');
    if (bareVal && !/requirement|upgrade|justification/i.test(bareVal)) {
      fields.clearanceRequired = bareVal;
    }
  }
  if (!fields.clearanceRequired) {
    const upVal = matchField('Clearance\\s*Upgrade');
    if (upVal) fields.clearanceRequired = upVal;
  }

  // Internal Job Title
  const intTitleMatch = cleaned.match(/Internal\s*(?:Job\s*)?Title[:\s]*([^\n]+)/i);
  const intTitleVal = intTitleMatch ? rejectLabelValue(intTitleMatch[1]) : '';
  if (intTitleVal) fields.internalTitle = intTitleVal;

  // External Job Title
  const extTitleMatch = cleaned.match(/External\s*(?:Job\s*)?Title[:\s]*([^\n]+)/i);
  const extTitleVal = extTitleMatch ? rejectLabelValue(extTitleMatch[1]) : '';
  if (extTitleVal) fields.externalTitle = extTitleVal;

  // Special Contingency
  const specMatch = cleaned.match(/Special\s*Contingency[^:]*[:\s]*([^\n]+)/i);
  if (specMatch) {
    const val = rejectLabelValue(specMatch[1]);
    if (val && !/^\(Yes\/No/i.test(val)) fields.specialContingency = val;
  }

  // Notes
  const notesMatch = cleaned.match(/Note\(?s?\)?[:\s]*([^\n]+)/i);
  const notesVal = notesMatch ? rejectLabelValue(notesMatch[1]) : '';
  if (notesVal) fields.notes = notesVal;

  // Justification
  const justMatch = cleaned.match(/Justification\s*(?:for\s*)?(?:Clearance\s*)?(?:Requirement)?[:\s]*([^\n]+)/i);
  const justVal = justMatch ? rejectLabelValue(justMatch[1]) : '';
  if (justVal) fields.justification = justVal;

  // Processing Type
  const procTypeMatch = cleaned.match(/Processing\s*Type[:\s]*([^\n]+)/i);
  const procTypeVal = procTypeMatch ? rejectLabelValue(procTypeMatch[1]) : '';
  if (procTypeVal) fields.processingType = procTypeVal;

  // Crossover
  const crossMatch = cleaned.match(/Crossover[:\s]*([^\n]+)/i);
  const crossVal = crossMatch ? rejectLabelValue(crossMatch[1]) : '';
  if (crossVal) fields.crossover = crossVal;

  return fields;
}

// Parse pasted table text — handles tab-separated rows, pipe-separated, or "Key: Value" lines
// This is for when users copy-paste a table from Outlook, Excel, or a web page
function parseTableText(text: string): Record<string, string> {
  if (!text) return {};

  // Normalize line endings
  const cleaned = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n').map(l => l.trim()).filter(Boolean);

  // Collect raw key→value pairs first
  const rawPairs: Record<string, string> = {};

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let key = '';
    let value = '';

    // Try tab-separated (common when copying from Outlook/HTML tables)
    if (line.includes('\t')) {
      const parts = line.split('\t').map(p => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        key = parts[0].replace(/[:]+$/, '').trim();
        value = parts.slice(1).join(' ').trim();
      }
    }
    // Try pipe-separated
    else if (line.includes('|')) {
      const parts = line.split('|').map(p => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        key = parts[0].replace(/[:]+$/, '').trim();
        value = parts.slice(1).join(' ').trim();
      }
    }
    // Try "Key: Value" or "Key  Value" (colon or multi-space)
    else {
      // Check if line ends with colon (value on next line) — handles multi-colon keys too
      if (line.endsWith(':') && i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        // Next line is a value if it doesn't look like another key
        if (nextLine && !nextLine.includes('\t') && !nextLine.match(/^.+:\s/) && !nextLine.endsWith(':')) {
          key = line.replace(/:$/, '').replace(/[:]+$/, '').trim();
          value = nextLine;
          i++;
        }
      }
      if (!key) {
        const colonMatch = line.match(/^([^:]+):\s*(.+)/);
        if (colonMatch) {
          key = colonMatch[1].trim();
          value = colonMatch[2].trim();
        }
      }
      if (!key) {
        // Try to split on 2+ spaces (common in formatted tables)
        const spaceMatch = line.match(/^(\S[\s\S]*?\S)\s{2,}(\S[\s\S]*)/);
        if (spaceMatch) {
          key = spaceMatch[1].trim();
          value = spaceMatch[2].trim();
        }
      }
    }

    // Reject values that are actually the next field's label (blank field on the NHN)
    value = rejectLabelValue(value);
    if (key && value) {
      // Normalize the key to lowercase for matching
      rawPairs[key.toLowerCase()] = value;
    }
  }

  // Now map raw keys to our known fields using flexible matching
  const fields: Record<string, string> = {};

  const findValue = (...patterns: string[]): string => {
    for (const pattern of patterns) {
      const regex = new RegExp(pattern, 'i');
      for (const [key, val] of Object.entries(rawPairs)) {
        if (regex.test(key)) return val;
      }
    }
    return '';
  };

  fields.employeeName = findValue('employee\\s*name', '^name$', 'candidate\\s*name', 'full\\s*name');
  fields.preferredName = findValue('preferred\\s*name', 'nickname', 'goes\\s*by');
  fields.startDate = findValue('start(?:\\s*/\\s*transfer)?\\s*date', 'hire\\s*date', 'onboard');
  fields.businessUnit = findValue('business\\s*unit(?:\\s*/\\s*org)?', 'bu$', 'division', 'department');
  fields.contractName = findValue('contract\\s*name', 'contract$', 'program\\s*name', 'program$');
  fields.manager = findValue('program\\s*manager', '^manager$', 'reports\\s*to');
  fields.timesheetApprover = findValue('time\\s*sheet\\s*approver', 'timesheet\\s*approver', 'approver');
  fields.location = findValue('location', 'work\\s*location', 'site', 'office');
  // Clearance: handle combined format "Clearance Requirement to start: Clearance Upgrade (if required): Secret"
  let rawClearance = findValue('clearance\\s*requirement', 'clearance\\s*required', 'clearance\\s*to\\s*start', 'clearance\\s*level', '^clearance$');
  // Strip "Clearance Upgrade (if required):" prefix — with or without value after colon
  if (rawClearance) {
    const withVal = rawClearance.match(/^Clearance\s*Upgrade\s*(?:\(if\s*required\))?\s*:\s*(.+)/i);
    if (withVal && withVal[1].trim()) {
      rawClearance = withVal[1].trim();
    } else if (/^Clearance\s*Upgrade/i.test(rawClearance)) {
      // Value IS just the label text itself — discard it, fall through to other lookups
      rawClearance = '';
    }
  }
  fields.clearanceRequired = rawClearance;
  if (!fields.clearanceRequired) {
    // Try to find a key that is the full combined label
    const fullKey = findValue('clearance\\s*requirement.*clearance\\s*upgrade');
    if (fullKey) fields.clearanceRequired = fullKey;
  }
  fields.clearanceUpgrade = findValue('clearance\\s*upgrade', 'upgrade');
  if (fields.clearanceUpgrade) {
    const upMatch = fields.clearanceUpgrade.match(/^Clearance\s*Upgrade\s*(?:\(if\s*required\))?\s*:\s*(.+)/i);
    if (upMatch) fields.clearanceUpgrade = upMatch[1].trim();
    else if (/^Clearance\s*Upgrade/i.test(fields.clearanceUpgrade)) fields.clearanceUpgrade = '';
    if (fields.clearanceUpgrade === fields.clearanceRequired) fields.clearanceUpgrade = '';
  }
  fields.internalTitle = findValue('internal\\s*(?:job\\s*)?title', 'internal\\s*position');
  fields.externalTitle = findValue('external\\s*(?:job\\s*)?title', 'external\\s*position', 'job\\s*title', 'position\\s*title');
  fields.processingType = findValue('processing\\s*type', 'process\\s*type');
  fields.specialContingency = findValue('special\\s*contingency', 'contingency');
  fields.notes = findValue('note', 'comments', 'remarks');
  fields.justification = findValue('justification', 'clearance\\s*justification');

  // Remove empty values
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v));
}

// Clean clearance value — strip "Clearance Upgrade (if required):" label if accidentally captured as the value
function cleanClearanceValue(val: string): string {
  if (!val) return '';
  // If value contains the upgrade label followed by the actual value, extract it
  const withVal = val.match(/^Clearance\s*Upgrade\s*(?:\(if\s*required\))?\s*:\s*(.+)/i);
  if (withVal && withVal[1].trim()) return normalizeClearance(withVal[1].trim());
  // If value IS just the upgrade label (with or without trailing colon), discard it
  if (/^Clearance\s*Upgrade/i.test(val)) return '';
  return normalizeClearance(val.trim());
}

// normalizeClearance is imported from @/lib/normalize-clearance

// Extract key-value pairs from HTML <table> elements
// Handles <tr> with 2 <td> cells: first is key, second is value
// Also handles cells that span multiple rows or have merged content
function extractHtmlTablePairs(html: string): string[] {
  const lines: string[] = [];
  if (!html) return lines;

  // Helper to strip HTML tags and clean whitespace from a cell
  const stripHtml = (s: string): string =>
    s.replace(/<br\s*\/?>/gi, ' ')
     .replace(/<[^>]+>/g, '')
     .replace(/&nbsp;/g, ' ')
     .replace(/&amp;/g, '&')
     .replace(/&lt;/g, '<')
     .replace(/&gt;/g, '>')
     .replace(/&quot;/g, '"')
     .replace(/&#39;/g, "'")
     .replace(/\s+/g, ' ')
     .trim();

  // Match all <tr>...</tr> blocks (case-insensitive, handles multiline)
  const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;
  while ((trMatch = trRegex.exec(html)) !== null) {
    const trContent = trMatch[1];
    // Extract all <td>...</td> or <th>...</th> cells
    const cellRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    const cells: string[] = [];
    let cellMatch;
    while ((cellMatch = cellRegex.exec(trContent)) !== null) {
      cells.push(stripHtml(cellMatch[1]));
    }
    // If we have exactly 2 non-empty cells, treat as key→value
    if (cells.length >= 2) {
      const key = cells[0];
      const value = cells.slice(1).join(' ').trim();
      if (key && value) {
        lines.push(`${key}\t${value}`);
      }
    }
  }

  return lines;
}

// Parse "Last, First" or "First Last" name format
function parseName(name: string): { firstName: string; lastName: string } {
  if (!name) return { firstName: '', lastName: '' };
  const trimmed = name.trim();
  if (trimmed.includes(',')) {
    const parts = trimmed.split(',').map(p => p.trim());
    return { firstName: parts[1] || '', lastName: parts[0] || '' };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
  }
  return { firstName: trimmed, lastName: '' };
}

// Parse date string like "3/30/2026"
function parseDate(dateStr: string): string {
  if (!dateStr) return '';
  // Try M/D/YYYY format
  const match = dateStr.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (match) {
    const month = match[1].padStart(2, '0');
    const day = match[2].padStart(2, '0');
    return `${match[3]}-${month}-${day}`;
  }
  return dateStr;
}

// Extract From field info (recruiter name and email)
function parseFromField(from: string): { recruiterName: string; recruiterEmail: string } {
  if (!from) return { recruiterName: '', recruiterEmail: '' };
  // Format: "Name <email@domain.com>" or just "email@domain.com"
  const match = from.match(/^(.+?)\s*<([^>]+)>/);
  if (match) {
    return { recruiterName: match[1].trim().replace(/"/g, ''), recruiterEmail: match[2].trim() };
  }
  const emailMatch = from.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  if (emailMatch) {
    return { recruiterName: '', recruiterEmail: emailMatch[0] };
  }
  return { recruiterName: from.trim(), recruiterEmail: '' };
}

// Parse a recipient address list string like "Name <email>, Name2 <email2>" into array
function parseRecipientString(raw: string): { name: string; email: string }[] {
  if (!raw) return [];
  const results: { name: string; email: string }[] = [];
  // Split on comma but be careful of commas inside quotes
  const parts = raw.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(.+?)\s*<([^>]+)>/);
    if (match) {
      const name = match[1].trim().replace(/"/g, '');
      const email = match[2].trim();
      results.push({ name, email });
    } else {
      const emailMatch = trimmed.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
      if (emailMatch) {
        results.push({ name: '', email: emailMatch[0] });
      }
    }
  }
  return results;
}

// Check if a string looks like a real email (not an LDAP/Exchange path)
function isRealEmail(str: string): boolean {
  if (!str) return false;
  // LDAP paths like /o=ExchangeLabs/ou=... are not emails
  if (str.startsWith('/') || str.includes('/cn=')) return false;
  return /^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(str);
}

// Extract recipients from mailparser address objects
function extractMailparserRecipients(addressObj: any): { name: string; email: string }[] {
  if (!addressObj?.value) return [];
  return (addressObj.value || []).map((v: any) => ({
    name: v.name || '',
    email: isRealEmail(v.address) ? v.address : '',
  }));
}

// Extract subject line info: "New Hire Notification - Last, First (CONTRACT)"
function parseSubject(subject: string): { firstName: string; lastName: string; contractName: string } {
  if (!subject) return { firstName: '', lastName: '', contractName: '' };
  const match = subject.match(/New\s*Hire\s*Notification\s*-\s*([^(]+?)\s*\(([^)]+)\)/i);
  if (match) {
    const namePart = match[1].trim();
    const contract = match[2].trim();
    const parsed = parseName(namePart);
    return { ...parsed, contractName: contract };
  }
  return { firstName: '', lastName: '', contractName: '' };
}

export async function POST(req: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!isSecurityOrAdmin(user.role)) return forbidden();

  try {
    const contentType = req.headers.get('content-type') || '';
    let bodyText = '';
    let fromField = '';
    let subjectField = '';
    let recipients: { name: string; email: string }[] = [];

    if (contentType.includes('multipart/form-data')) {
      // File upload
      const formData = await req.formData();
      const file = formData.get('file') as File;
      if (!file) {
        return NextResponse.json({ error: 'No file provided' }, { status: 400 });
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const fileName = file.name?.toLowerCase() || '';

      if (fileName.endsWith('.eml')) {
        // Parse .eml file using mailparser
        const parsed = await simpleParser(buffer);
        bodyText = parsed.text || '';
        // If HTML is present, extract table rows as tab-separated lines and prepend to bodyText
        // This ensures HTML table key-value pairs are captured even when .text loses structure
        if (parsed.html) {
          const htmlTableLines = extractHtmlTablePairs(parsed.html);
          if (htmlTableLines.length > 0) {
            const tableText = htmlTableLines.join('\n');
            bodyText = tableText + '\n' + (bodyText || '');
          } else if (!bodyText) {
            // Strip HTML tags as fallback
            bodyText = parsed.html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
          }
        }
        fromField = typeof parsed.from?.text === 'string' ? parsed.from.text : '';
        subjectField = parsed.subject || '';

        // Extract all To and CC recipients
        const toRecipients = extractMailparserRecipients(parsed.to);
        const ccRecipients = extractMailparserRecipients(parsed.cc);
        // Also include From as a recipient option
        const fromRecipients = extractMailparserRecipients(parsed.from);
        // Combine and dedupe by email
        const allRecipients = [...fromRecipients, ...toRecipients, ...ccRecipients];
        const seen = new Set<string>();
        for (const r of allRecipients) {
          const key = r.email.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            recipients.push(r);
          }
        }
      } else if (fileName.endsWith('.msg')) {
        // Parse .msg file
        try {
          const MsgReader = (await import('@kenjiuno/msgreader')).default;
          const msgReader = new MsgReader(buffer);
          const fileData = msgReader.getFileData() as any;
          bodyText = fileData?.body || '';
          // Extract HTML table pairs from .msg HTML body if available
          const msgHtml = fileData?.bodyHTML || fileData?.htmlBody || '';
          if (msgHtml) {
            const htmlTableLines = extractHtmlTablePairs(msgHtml);
            if (htmlTableLines.length > 0) {
              const tableText = htmlTableLines.join('\n');
              bodyText = tableText + '\n' + (bodyText || '');
            } else if (!bodyText) {
              bodyText = msgHtml.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
            }
          }
          fromField = fileData?.senderName ? `${fileData.senderName} <${fileData.senderEmail || ''}>` : (fileData?.senderEmail || '');
          subjectField = fileData?.subject || '';

          // Extract recipients from .msg
          if (fileData?.senderEmail) {
            recipients.push({ name: fileData.senderName || '', email: fileData.senderEmail });
          }
          // .msg recipients are in the recipients array
          const msgRecipients = fileData?.recipients || [];
          for (const r of msgRecipients) {
            if (r?.email) {
              recipients.push({ name: r.name || '', email: r.email });
            }
          }
        } catch {
          return NextResponse.json({ error: 'Failed to parse .msg file' }, { status: 400 });
        }
      } else {
        return NextResponse.json({ error: 'Unsupported file type. Please use .eml or .msg files.' }, { status: 400 });
      }
    } else {
      // Text paste (email or table)
      const body = await req.json();
      bodyText = body?.text || '';
      fromField = body?.from || '';
      subjectField = body?.subject || '';
      // Parse To/CC from pasted text if provided
      const pastedTo = body?.to || '';
      const pastedCc = body?.cc || '';
      if (pastedTo) recipients.push(...parseRecipientString(pastedTo));
      if (pastedCc) recipients.push(...parseRecipientString(pastedCc));
      if (fromField) {
        const fromParsed = parseFromField(fromField);
        if (fromParsed.recruiterEmail) {
          recipients.unshift({ name: fromParsed.recruiterName, email: fromParsed.recruiterEmail });
        }
      }

      // If mode is 'table', use the smart table parser instead
      if (body?.mode === 'table') {
        // Use both parsers and merge — table parser first, email regex as fallback
        const tableParsed = parseTableText(bodyText);
        const regexParsed = parseEmailBody(bodyText);

        // Merge: table parser results take priority, regex fills gaps
        const merged = { ...regexParsed, ...tableParsed };

        const employeeName = parseName(merged.employeeName || '');

        const result = {
          firstName: employeeName.firstName || '',
          lastName: employeeName.lastName || '',
          preferredName: merged.preferredName || '',
          startDate: parseDate(merged.startDate || ''),
          businessUnit: merged.businessUnit || '',
          contractName: merged.contractName || '',
          manager: merged.manager || '',
          timesheetApprover: merged.timesheetApprover || '',
          location: merged.location || '',
          clearanceRequired: cleanClearanceValue(merged.clearanceRequired || ''),
          clearanceUpgrade: merged.clearanceUpgrade || '',
          internalTitle: merged.internalTitle || '',
          externalTitle: merged.externalTitle || '',
          processingType: merged.processingType || '',
          specialContingency: merged.specialContingency || '',
          notes: merged.notes || '',
          justification: merged.justification || '',
          recruiterName: '',
          recruiterEmail: '',
          recipients,
          rawText: bodyText,
        };

        return NextResponse.json(result);
      }
    }

    // Parse with BOTH parsers and merge — table parser handles tab-separated & multi-line,
    // regex parser handles inline patterns. Table parser results take priority.
    const regexParsed = parseEmailBody(bodyText);
    const tableParsed = parseTableText(bodyText);
    const parsed = { ...regexParsed, ...tableParsed };
    const fromInfo = parseFromField(fromField);
    const subjectInfo = parseSubject(subjectField);

    // Parse employee name from body
    const employeeName = parseName(parsed.employeeName || '');

    // Build result - body fields take priority, subject as fallback
    const result = {
      firstName: employeeName.firstName || subjectInfo.firstName || '',
      lastName: employeeName.lastName || subjectInfo.lastName || '',
      preferredName: parsed.preferredName || '',
      startDate: parseDate(parsed.startDate || ''),
      businessUnit: parsed.businessUnit || '',
      contractName: parsed.contractName || subjectInfo.contractName || '',
      manager: parsed.manager || '',
      timesheetApprover: parsed.timesheetApprover || '',
      location: parsed.location || '',
      clearanceRequired: cleanClearanceValue(parsed.clearanceRequired || ''),
      clearanceUpgrade: parsed.clearanceUpgrade || '',
      internalTitle: parsed.internalTitle || '',
      externalTitle: parsed.externalTitle || '',
      processingType: parsed.processingType || '',
      specialContingency: parsed.specialContingency || '',
      notes: parsed.notes || '',
      justification: parsed.justification || '',
      recruiterName: fromInfo.recruiterName,
      recruiterEmail: fromInfo.recruiterEmail,
      recipients,
      rawText: bodyText,
    };

    return NextResponse.json(result);
  } catch (err: any) {
    console.error('Email parse error:', err);
    return NextResponse.json({ error: 'Failed to parse email' }, { status: 500 });
  }
}
