'use client';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import { UserPlus, X, Upload, FileText, Mail, CheckCircle, AlertCircle, ClipboardPaste, Table2, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';

const DEFAULT_FORMS = ['Form 4311', 'Initial Security Training'];

function InputField({ label, field, type = 'text', placeholder = '', required = false, form, updateField }: {
  label: string; field: string; type?: string; placeholder?: string; required?: boolean;
  form: Record<string, any>; updateField: (field: string, value: any) => void;
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-gray-600 mb-1">{label}{required && <span className="text-slate-400"> *</span>}</label>
      <input
        type={type}
        value={form?.[field] ?? ''}
        onChange={(e: any) => updateField(field, e?.target?.value ?? '')}
        placeholder={placeholder}
        required={required}
        className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
      />
    </div>
  );
}

type PersonEntry = { name: string; email: string };
type PersonnelState = {
  managers: PersonEntry[];
  recruiters: PersonEntry[];
  security: PersonEntry[];
};

export default function NewIntakePage() {
  const { data: session, status: sessionStatus } = useSession() || {};
  const router = useRouter();
  const role = (session?.user as any)?.role ?? 'recruiter';
  const [saving, setSaving] = useState(false);

  const [parsing, setParsing] = useState(false);
  const [emailParsed, setEmailParsed] = useState(false);
  const [importTab, setImportTab] = useState<'file' | 'email' | 'table'>('file');
  const [pasteText, setPasteText] = useState('');
  const [pasteFrom, setPasteFrom] = useState('');
  const [pasteSubject, setPasteSubject] = useState('');
  const [pasteTo, setPasteTo] = useState('');
  const [pasteCc, setPasteCc] = useState('');
  const [tableText, setTableText] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Extracted recipients from email parsing
  const [extractedRecipients, setExtractedRecipients] = useState<PersonEntry[]>([]);
  // Personnel assignments
  const [personnel, setPersonnel] = useState<PersonnelState>({
    managers: [],
    recruiters: [],
    security: [],
  });
  // Security users from user management (quick-add chips for the Security group)
  const [securityUsers, setSecurityUsers] = useState<{ id: number; name: string; email: string }[]>([]);
  // Known personnel directory (existing users + previously used personnel) for one-click add
  const [personnelDirectory, setPersonnelDirectory] = useState<{ name: string; email: string; group: 'managers' | 'recruiters'; label?: string }[]>([]);

  // Manual add state per role group
  const [manualName, setManualName] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualRole, setManualRole] = useState<'managers' | 'recruiters' | 'security'>('recruiters');
  const [showManualAdd, setShowManualAdd] = useState(false);

  const [form, setForm] = useState({
    firstName: '', lastName: '', preferredName: '',
    emailPersonal: '', phone: '',
    contractName: '', businessUnit: '',
    clearanceRequired: '', clearanceUpgrade: '',
    internalTitle: '', externalTitle: '',
    startDate: '', location: '',
    intakeDate: '', // Phase 47: optional; blank → server defaults to now
    manager: '',
    processingType: '', specialContingency: '', notes: '', justification: '',
    formsList: [...DEFAULT_FORMS],
    // Phase 22B B.2: person type — Candidate pre-selected; sent in POST body.
    personType: 'candidate',
  });

  const perms: string[] = (session?.user as any)?.permissions ?? [];

  useEffect(() => {
    // Phase 22C C.P.5: don't evaluate the guard while the session is still loading —
    // perms defaults to [] during load, which hard-redirected authorized users (same race as /employees).
    if (sessionStatus !== 'authenticated') return;
    if (!perms.includes('manage_candidates')) {
      router.replace('/candidates');
      return;
    }
    // Fetch security users for the assignment dropdown
    fetch('/api/security-users')
      .then(r => r.json())
      .then(data => { if (Array.isArray(data)) setSecurityUsers(data); })
      .catch(() => {});
    // Fetch known personnel for one-click add
    fetch('/api/personnel-directory')
      .then(r => r.json())
      .then(data => { if (Array.isArray(data)) setPersonnelDirectory(data); })
      .catch(() => {});
  }, [sessionStatus, perms, router]);

  // Auto-fill form from parsed email data
  const applyParsedData = useCallback((data: any) => {
    setForm((prev: any) => ({
      ...prev,
      firstName: data.firstName || prev.firstName,
      lastName: data.lastName || prev.lastName,
      preferredName: data.preferredName || prev.preferredName,
      startDate: data.startDate || prev.startDate,
      businessUnit: data.businessUnit || prev.businessUnit,
      contractName: data.contractName || prev.contractName,
      manager: data.manager || prev.manager,
      location: data.location || prev.location,
      clearanceRequired: data.clearanceRequired || prev.clearanceRequired,
      clearanceUpgrade: data.clearanceUpgrade || prev.clearanceUpgrade,
      internalTitle: data.internalTitle || prev.internalTitle,
      externalTitle: data.externalTitle || prev.externalTitle,
      processingType: data.processingType || prev.processingType,
      specialContingency: data.specialContingency || prev.specialContingency,
      notes: data.notes || prev.notes,
      justification: data.justification || prev.justification,
    }));

    // Store extracted recipients
    if (data.recipients && Array.isArray(data.recipients) && data.recipients.length > 0) {
      setExtractedRecipients(data.recipients);
    }

    setEmailParsed(true);
    toast.success('Email parsed — fields auto-filled. Assign personnel from extracted recipients below.');
  }, []);

  // Handle file upload (drag-and-drop or click)
  const handleFile = useCallback(async (file: File) => {
    const name = file.name?.toLowerCase() || '';
    if (!name.endsWith('.eml') && !name.endsWith('.msg')) {
      toast.error('Please upload a .eml or .msg file');
      return;
    }

    setParsing(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch('/api/parse-email', { method: 'POST', body: formData });
      if (!res.ok) {
        const err = await res.json();
        toast.error(err?.error || 'Failed to parse email');
        return;
      }
      const data = await res.json();
      applyParsedData(data);
    } catch {
      toast.error('Failed to parse email file');
    } finally {
      setParsing(false);
    }
  }, [applyParsedData]);

  // Handle pasted text submission
  const handlePasteSubmit = useCallback(async () => {
    if (!pasteText.trim()) {
      toast.error('Please paste the email body text');
      return;
    }
    setParsing(true);
    try {
      const res = await fetch('/api/parse-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: pasteText, from: pasteFrom, subject: pasteSubject, to: pasteTo, cc: pasteCc }),
      });
      if (!res.ok) {
        const err = await res.json();
        toast.error(err?.error || 'Failed to parse email text');
        return;
      }
      const data = await res.json();
      applyParsedData(data);
      setImportTab('file');
    } catch {
      toast.error('Failed to parse email text');
    } finally {
      setParsing(false);
    }
  }, [pasteText, pasteFrom, pasteSubject, applyParsedData]);

  // Handle pasted table submission
  const handleTableSubmit = useCallback(async () => {
    if (!tableText.trim()) {
      toast.error('Please paste the table content');
      return;
    }
    setParsing(true);
    try {
      const res = await fetch('/api/parse-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: tableText, mode: 'table' }),
      });
      if (!res.ok) {
        const err = await res.json();
        toast.error(err?.error || 'Failed to parse table');
        return;
      }
      const data = await res.json();
      applyParsedData(data);
    } catch {
      toast.error('Failed to parse table content');
    } finally {
      setParsing(false);
    }
  }, [tableText, applyParsedData]);

  const handleDrag = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') setDragActive(true);
    else if (e.type === 'dragleave') setDragActive(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) handleFile(files[0]);
  }, [handleFile]);

  // Add a person to a personnel group
  const addPersonToGroup = (group: keyof PersonnelState, person: PersonEntry) => {
    setPersonnel((prev) => {
      // Prevent duplicates in the same group by email
      if (prev[group].some(p => p.email.toLowerCase() === person.email.toLowerCase())) {
        toast.error(`${person.name || person.email} is already assigned as ${group.slice(0, -1)}`);
        return prev;
      }
      return { ...prev, [group]: [...prev[group], person] };
    });
  };

  // Remove a person from a personnel group
  const removePersonFromGroup = (group: keyof PersonnelState, email: string) => {
    setPersonnel((prev) => ({
      ...prev,
      [group]: prev[group].filter(p => p.email.toLowerCase() !== email.toLowerCase()),
    }));
  };

  // Check if a recipient is already assigned to any group
  const isAssigned = (email: string) => {
    const lower = email.toLowerCase();
    return (
      personnel.managers.some(p => p.email.toLowerCase() === lower) ||
      personnel.recruiters.some(p => p.email.toLowerCase() === lower) ||
      personnel.security.some(p => p.email.toLowerCase() === lower)
    );
  };

  // Add manual person
  const handleManualAdd = () => {
    if (!manualName.trim() && !manualEmail.trim()) {
      toast.error('Enter a name or email');
      return;
    }
    addPersonToGroup(manualRole, { name: manualName.trim(), email: manualEmail.trim() });
    setManualName('');
    setManualEmail('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form?.firstName?.trim() || !form?.lastName?.trim()) {
      toast.error('First and last name are required');
      return;
    }
    // Phase 6A §7: personal email required going forward.
    const emailTrimmed = (form?.emailPersonal ?? '').trim();
    if (!emailTrimmed) {
      toast.error('Personal email is required');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      toast.error('Personal email is not a valid email address');
      return;
    }
    setSaving(true);
    try {
      // Phase 4A §7.3a: security is a multi-select chip group like the others —
      // personnel is sent as-is (managers + recruiters + security arrays).
      const res = await fetch('/api/candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, personnel }),
      });
      if (!res.ok) {
        const data = await res.json();
        toast.error(data?.error ?? 'Failed to create candidate');
        return;
      }
      const candidate = await res.json();
      toast.success(form.personType === 'employee' ? 'Employee created successfully' : 'Candidate created successfully');
      router.push(`/candidates/${candidate?.publicId || candidate?.id}`);
    } catch {
      toast.error('Failed to create candidate');
    } finally {
      setSaving(false);
    }
  };

  const updateField = (field: string, value: any) => {
    setForm((prev: any) => ({ ...prev, [field]: value }));
  };



  // Reset email parse to allow re-parsing or manual entry
  const resetParse = () => {
    setEmailParsed(false);
    setExtractedRecipients([]);
    setPersonnel({ managers: [], recruiters: [], security: [] });
  };

  // Personnel group config for rendering — security is a group identical to
  // Managers/Recruiters (Phase 4A §7.3a). Instrument standard: no icons, no
  // per-group color — the eyebrow carries the role.
  const personnelGroups: { key: keyof PersonnelState; label: string; singular: string }[] = [
    { key: 'managers', label: 'Managers', singular: 'Manager' },
    { key: 'recruiters', label: 'Recruiters', singular: 'Recruiter' },
    { key: 'security', label: 'Security', singular: 'Security' },
  ];
  const initialsOf = (name?: string, email?: string) => {
    const src = (name || email || '?').trim();
    const parts = src.split(/\s+/).filter(Boolean);
    return (parts.length >= 2 ? parts[0][0] + parts[parts.length - 1][0] : src.slice(0, 2)).toUpperCase();
  };

  if (!perms.includes('manage_candidates')) return null;

  return (
    <AppLayout>
      <div className="max-w-[1440px] mx-auto">
        <div className="flex items-center gap-3 mb-3">
          <div className="p-2 bg-[#1E2A45]/10 rounded-lg">
            <UserPlus className="w-5 h-5 text-[#1E2A45]" />
          </div>
          <div>
            <h1 className="font-heading text-xl font-bold tracking-tight text-[#1E2A45]">New Candidate Intake</h1>
            <p className="text-gray-500 text-sm">Drag a recruiter email to auto-fill, or enter details manually</p>
          </div>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
          {/* Left column: import + candidate details */}
          <div className="lg:col-span-2 space-y-3">
        {/* Import Section */}
        {!emailParsed && (
          <div>
            <div className="bg-white rounded-xl overflow-hidden" style={{ boxShadow: 'var(--shadow-md)' }}>
              {/* Tab Header */}
              <div className="flex border-b border-gray-100">
                {([
                  { key: 'file' as const, icon: Upload, label: 'Upload Email' },
                  { key: 'email' as const, icon: Mail, label: 'Paste Email' },
                  { key: 'table' as const, icon: Table2, label: 'Paste Table' },
                ]).map(tab => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setImportTab(tab.key)}
                    className={`flex-1 flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium transition-all border-b-2 ${
                      importTab === tab.key
                        ? 'border-[#1E2A45] text-[#1E2A45] bg-[#1E2A45]/5'
                        : 'border-transparent text-gray-400 hover:text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    <tab.icon className="w-4 h-4" />
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Tab Content */}
              <div className="p-6">
                {/* Upload Email File */}
                {importTab === 'file' && (
                  <div
                    onDragEnter={handleDrag}
                    onDragOver={handleDrag}
                    onDragLeave={handleDrag}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    className={`relative border-2 border-dashed rounded-xl p-3.5 text-center cursor-pointer transition-all ${
                      dragActive
                        ? 'border-[#1E2A45] bg-[#1E2A45]/5'
                        : 'border-gray-200 hover:border-[#1E2A45]/40 hover:bg-gray-50'
                    }`}
                  >
                    {parsing ? (
                      <div className="flex flex-col items-center gap-3">
                        <div className="w-10 h-10 border-3 border-[#1E2A45] border-t-transparent rounded-full animate-spin" />
                        <p className="text-sm font-medium text-[#1E2A45]">Parsing email...</p>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2">
                        <div className="w-11 h-11 bg-[#1E2A45]/10 rounded-xl flex items-center justify-center">
                          <Upload className="w-5 h-5 text-[#1E2A45]" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-[#1E2A45]">
                            Drag & drop the recruiter&apos;s email here
                          </p>
                          <p className="text-xs text-gray-500 mt-1">
                            Supports .eml and .msg files — or click to browse
                          </p>
                        </div>
                      </div>
                    )}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".eml,.msg"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target?.files?.[0];
                        if (file) handleFile(file);
                      }}
                    />
                  </div>
                )}

                {/* Paste Full Email */}
                {importTab === 'email' && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">From</label>
                      <input
                        type="text"
                        value={pasteFrom}
                        onChange={(e) => setPasteFrom(e.target.value)}
                        placeholder='e.g. Mike Johnson <mike.johnson@company.com>'
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">To</label>
                      <input
                        type="text"
                        value={pasteTo}
                        onChange={(e) => setPasteTo(e.target.value)}
                        placeholder='e.g. Jane Smith <jane@company.com>, Bob Lee <bob@company.com>'
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">CC</label>
                      <input
                        type="text"
                        value={pasteCc}
                        onChange={(e) => setPasteCc(e.target.value)}
                        placeholder='e.g. Security Team <security@company.com>'
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">Subject line</label>
                      <input
                        type="text"
                        value={pasteSubject}
                        onChange={(e) => setPasteSubject(e.target.value)}
                        placeholder='e.g. New Hire Notification - Jackson, Rhonda (CFSS)'
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">Email body</label>
                      <textarea
                        value={pasteText}
                        onChange={(e) => setPasteText(e.target.value)}
                        placeholder="Paste the full email body here..."
                        rows={8}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 font-mono"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handlePasteSubmit}
                        disabled={parsing || !pasteText.trim()}
                        className="px-5 py-2 text-sm bg-[#1E2A45] text-white rounded-lg hover:bg-[#2a3a5a] disabled:opacity-50 transition-colors flex items-center gap-2"
                      >
                        <Mail className="w-3.5 h-3.5" />
                        {parsing ? 'Parsing...' : 'Parse Email'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Paste Table */}
                {importTab === 'table' && (
                  <div className="space-y-3">
                    <div className="border border-slate-200 rounded-lg p-3">
                      <p className="text-xs text-slate-600">
                        <strong>Copy the table</strong> from the email, spreadsheet, or document and paste it below. 
                        Works with tab-separated, pipe-separated, or &quot;Field: Value&quot; formats.
                      </p>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">Paste table content</label>
                      <textarea
                        value={tableText}
                        onChange={(e) => setTableText(e.target.value)}
                        placeholder={`Paste the table here. Examples:\n\nEmployee Name\tJackson, Rhonda\nContract Name\tCFSS\nStart Date\t3/30/2026\nClearance Requirement\tTop Secret\nManager\tDoe, John\nLocation\tCharleston, SC\n\n— or —\n\nEmployee Name: Jackson, Rhonda\nContract Name: CFSS\nStart Date: 3/30/2026`}
                        rows={10}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 font-mono"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handleTableSubmit}
                        disabled={parsing || !tableText.trim()}
                        className="px-5 py-2 text-sm bg-[#1E2A45] text-white rounded-lg hover:bg-[#2a3a5a] disabled:opacity-50 transition-colors flex items-center gap-2"
                      >
                        <ClipboardPaste className="w-3.5 h-3.5" />
                        {parsing ? 'Extracting...' : 'Extract Fields'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Parsed confirmation banner */}
        {emailParsed && (
          <div className="bg-white border border-slate-200 rounded-xl p-3 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <CheckCircle className="w-5 h-5 text-[#1E2A45] flex-shrink-0" />
              <div>
                <p className="text-sm font-medium text-slate-800">Email parsed successfully</p>
                <p className="text-xs text-slate-500">
                  Fields auto-filled from email.
                  {extractedRecipients.length > 0 && ` ${extractedRecipients.length} recipient(s) extracted.`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={resetParse}
              className="text-xs text-slate-500 hover:text-[#1E2A45] underline flex-shrink-0"
            >
              Reset &amp; re-import
            </button>
          </div>
        )}

          {/* Employment Info */}
          <div className="bg-white rounded-xl p-4" style={{ boxShadow: 'var(--shadow-md)' }}>
            <h2 className="font-heading text-base font-semibold mb-2 text-[#1E2A45]">Employment Details</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-4 gap-x-3 gap-y-2.5">
              {/* Phase 22B B.2 / 22C C.P.1: Type dropdown (moved to Employment Details per owner spec) — Candidate pre-selected. Server force-candidates for non-admin/security as defense-in-depth. */}
              <div>
                <label htmlFor="intake-person-type" className="block text-xs font-medium text-gray-600 mb-1">Type</label>
                <select
                  id="intake-person-type"
                  aria-label="Person type"
                  value={(form as any)?.personType ?? 'candidate'}
                  onChange={(e: any) => updateField('personType', e?.target?.value ?? 'candidate')}
                  className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 bg-white"
                >
                  <option value="candidate">Candidate</option>
                  <option value="employee">Employee</option>
                </select>
              </div>
              <InputField label="Contract Name" field="contractName" placeholder="Contract name" form={form} updateField={updateField} />
              <InputField label="Business Unit" field="businessUnit" placeholder="Business unit" form={form} updateField={updateField} />
              <InputField label="Manager" field="manager" placeholder="Manager name" form={form} updateField={updateField} />
              <InputField label="Internal Title" field="internalTitle" placeholder="Internal title" form={form} updateField={updateField} />
              <InputField label="External Title" field="externalTitle" placeholder="External title" form={form} updateField={updateField} />
              <InputField label="Start Date" field="startDate" type="date" form={form} updateField={updateField} />
              <InputField label="Intake Date" field="intakeDate" type="date" form={form} updateField={updateField} />
              <InputField label="Location" field="location" placeholder="Location" form={form} updateField={updateField} />
            </div>
          </div>

          {/* Clearance */}
          <div className="bg-white rounded-xl p-4" style={{ boxShadow: 'var(--shadow-md)' }}>
            <h2 className="font-heading text-base font-semibold mb-2 text-[#1E2A45]">Clearance Information</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-x-3 gap-y-2.5">
              <InputField label="Clearance Required" field="clearanceRequired" placeholder="e.g., Secret, Top Secret" form={form} updateField={updateField} />
              <InputField label="Clearance Upgrade" field="clearanceUpgrade" placeholder="e.g., TS/SCI" form={form} updateField={updateField} />
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Processing Type</label>
                <select
                  value={(form as any)?.processingType ?? ''}
                  onChange={(e: any) => updateField('processingType', e?.target?.value ?? '')}
                  className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 bg-white"
                >
                  <option value="">— Select —</option>
                  <option value="Crossover">Crossover</option>
                  <option value="Initial">Initial</option>
                  <option value="Upgrade">Upgrade</option>
                  <option value="Transfer">Transfer</option>
                  <option value="Periodic Reinvestigation">Periodic Reinvestigation</option>
                </select>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Justification for Clearance Requirement</label>
                <textarea
                  value={(form as any)?.justification ?? ''}
                  onChange={(e: any) => updateField('justification', e?.target?.value ?? '')}
                  placeholder="e.g., Contract requires TS/SCI clearance for this position"
                  rows={2}
                  className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 resize-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Notes</label>
                <textarea
                  value={(form as any)?.notes ?? ''}
                  onChange={(e: any) => updateField('notes', e?.target?.value ?? '')}
                  placeholder="Any additional notes about the candidate"
                  rows={2}
                  className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 resize-none"
                />
              </div>
            </div>
          </div>
          </div>

          {/* Right column: personal info + personnel */}
          <div className="space-y-3">
          {/* Personal Info */}
          <div className="bg-white rounded-xl p-4" style={{ boxShadow: 'var(--shadow-md)' }}>
            <h2 className="font-heading text-base font-semibold mb-2 text-[#1E2A45]">Personal Information</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-2.5">
              <InputField label="First Name" field="firstName" required placeholder="First name" form={form} updateField={updateField} />
              <InputField label="Last Name" field="lastName" required placeholder="Last name" form={form} updateField={updateField} />
              <InputField label="Preferred Name" field="preferredName" placeholder="Preferred name" form={form} updateField={updateField} />
              <InputField label="Personal Email" field="emailPersonal" type="email" required placeholder="candidate@email.com" form={form} updateField={updateField} />
              <InputField label="Phone" field="phone" placeholder="(555) 555-5555" form={form} updateField={updateField} />
            </div>
          </div>

          {/* Assign Personnel — instrument standard (matches detail-page Assigned Personnel card;
              deliberate divergence: empty groups stay visible as instruction). */}
          <div className="bg-white rounded-xl p-4" style={{ boxShadow: 'var(--shadow-md)' }}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-heading text-base font-semibold text-[#1E2A45]">Assign Personnel</h2>
            </div>

            {/* Extracted Recipients Pool */}
            {extractedRecipients.length > 0 && (
              <div className="mb-3 pb-3 border-b border-slate-100">
                <p className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400 mb-2">Extracted from email — click to assign</p>
                <div className="flex flex-wrap gap-1.5">
                  {extractedRecipients.map((r, idx) => {
                    const assigned = isAssigned(r.email);
                    return (
                      <div key={`${r.email}-${idx}`} className="relative group">
                        {assigned ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-slate-100 bg-transparent px-2 py-0.5 text-[12px] text-slate-400">
                            {r.name || r.email}
                          </span>
                        ) : (
                          <div className="relative inline-flex">
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-transparent px-2 py-0.5 text-[12px] text-[#1E2A45] hover:border-slate-400 transition-colors cursor-pointer"
                              onClick={() => {
                                // Show dropdown for this recipient
                                const el = document.getElementById(`recipient-dropdown-${idx}`);
                                if (el) el.classList.toggle('hidden');
                              }}
                            >
                              <span aria-hidden="true">+</span>
                              {r.name || r.email}
                              <ChevronDown className="w-3 h-3 text-slate-400" />
                            </button>
                            <div
                              id={`recipient-dropdown-${idx}`}
                              className="hidden absolute top-full left-0 mt-1 bg-white border border-slate-200 rounded-md z-20 py-1 min-w-[140px]"
                            >
                              {personnelGroups.map(g => (
                                <button
                                  key={g.key}
                                  type="button"
                                  onClick={() => {
                                    addPersonToGroup(g.key, r);
                                    const el = document.getElementById(`recipient-dropdown-${idx}`);
                                    if (el) el.classList.add('hidden');
                                  }}
                                  className="w-full text-left px-3 py-1.5 text-[12px] text-slate-700 hover:bg-slate-50"
                                >
                                  {g.singular}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Personnel Groups (Managers, Recruiters & Security) — eyebrow headers, hairline-separated.
                Empty groups remain visible (intake instruction) — deliberate divergence from detail page. */}
            <div className="divide-y divide-slate-100">
              {personnelGroups.map(g => (
                <div key={g.key} className="py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-center gap-1.5 mb-1">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400">{g.label}</span>
                    <span className="text-[10px] font-medium tabular-nums text-slate-400">{personnel[g.key].length}</span>
                  </div>
                  {personnel[g.key].length === 0 ? (
                    <p className="px-2 text-[12.5px] text-slate-400">No {g.label.toLowerCase()} assigned yet</p>
                  ) : (
                    <div className="space-y-0.5">
                      {personnel[g.key].map((p, i) => (
                        <div
                          key={`${p.email}-${i}`}
                          title={p.email && p.email.includes('@') ? p.email : undefined}
                          className="group flex h-7 items-center gap-2.5 rounded-md px-2 transition-colors hover:bg-slate-50"
                        >
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-200 bg-transparent text-[9px] font-semibold text-[#1E2A45]">
                            {initialsOf(p.name, p.email)}
                          </span>
                          <span className="min-w-0 flex-1 text-[13px] font-medium text-slate-800 truncate">{p.name || p.email}</span>
                          <button
                            type="button"
                            onClick={() => removePersonFromGroup(g.key, p.email)}
                            className="flex-shrink-0 p-1 rounded text-slate-300 hover:text-slate-600 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                            title="Remove"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Quick add from known personnel + security officers */}
            {(() => {
              // Phase 65 §1b: `label` (from /api/personnel-directory) carries the email
              // when two distinct people in a group share a display name.
              const quickAdd: { name: string; email: string; group: keyof PersonnelState; label?: string }[] = [
                ...personnelDirectory,
                ...securityUsers.map(u => ({ name: u.name, email: u.email, group: 'security' as const })),
              ].filter(p => p.email && !isAssigned(p.email));
              if (quickAdd.length === 0) return null;
              const chipLabel = (group: keyof PersonnelState) =>
                group === 'managers' ? 'Manager' : group === 'recruiters' ? 'Recruiter' : 'Security';
              return (
                <div className="mt-3 pt-3 border-t border-slate-100">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400 mb-2">Quick add — click to assign</p>
                  <div className="flex flex-wrap gap-1.5">
                    {quickAdd.map(p => (
                      <button
                        key={`${p.group}-${p.email}`}
                        type="button"
                        onClick={() => addPersonToGroup(p.group, { name: p.name, email: p.email })}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-transparent px-2 py-0.5 text-[12px] text-[#1E2A45] hover:border-slate-400 transition-colors"
                      >
                        <span aria-hidden="true">+</span>
                        <span className="font-medium">{p.label || p.name || p.email}</span>
                        <span className="text-slate-400">{chipLabel(p.group)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Manual Add */}
            <div className="mt-3 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowManualAdd(!showManualAdd)}
                className="inline-flex items-center gap-1 rounded-md px-1 text-[12px] text-slate-500 hover:text-[#1E2A45] hover:bg-slate-50 transition-colors"
              >
                <span aria-hidden="true">+</span>
                Add personnel manually
              </button>
              {showManualAdd && (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <div className="flex-1 min-w-[140px]">
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Name</label>
                    <input
                      type="text"
                      value={manualName}
                      onChange={(e) => setManualName(e.target.value)}
                      placeholder="Full name"
                      className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 focus:border-[#1E2A45]/60 transition"
                    />
                  </div>
                  <div className="flex-1 min-w-[160px]">
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Email</label>
                    <input
                      type="email"
                      value={manualEmail}
                      onChange={(e) => setManualEmail(e.target.value)}
                      placeholder="email@company.com"
                      className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 focus:border-[#1E2A45]/60 transition"
                    />
                  </div>
                  <div className="min-w-[120px]">
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">Role</label>
                    <select
                      value={manualRole}
                      onChange={(e) => setManualRole(e.target.value as any)}
                      className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 focus:border-[#1E2A45]/60 transition"
                    >
                      <option value="managers">Manager</option>
                      <option value="recruiters">Recruiter</option>
                      <option value="security">Security</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={handleManualAdd}
                    className="inline-flex items-center rounded-md bg-[#1E2A45] px-3 py-1.5 text-[13px] font-medium text-white hover:bg-[#2a3a5a] transition-colors"
                  >
                    Add
                  </button>
                </div>
              )}
            </div>
          </div>
          </div>
          </div>

          <div className="flex justify-end gap-3 mt-4">
            <button type="button" onClick={() => router.back()} className="px-6 py-2.5 border border-gray-200 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="px-6 py-2.5 bg-[#1E2A45] text-white rounded-lg text-sm font-medium hover:bg-[#2a3a5a] disabled:opacity-50 transition-colors">
              {saving ? 'Creating...' : 'Create Candidate'}
            </button>
          </div>
        </form>
      </div>
    </AppLayout>
  );
}
