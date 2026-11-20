// ClearTrack Permission System
// Permissions are stored as a JSON array on the User model

export const ALL_PERMISSIONS = [
  { key: 'manage_candidates', label: 'Manage Candidates', description: 'Create, edit, and update candidate records' },
  { key: 'manage_users', label: 'Manage Users', description: 'Invite, edit roles, and deactivate users' },
  { key: 'view_analytics', label: 'View Analytics', description: 'Access analytics dashboard and KPIs' },
  { key: 'view_all_candidates', label: 'View All Candidates', description: 'View all candidate profiles (read-only) regardless of assignment' },
  { key: 'view_recruiter_view', label: 'Recruiter View', description: 'Access the recruiter candidate status dashboard' },
  { key: 'view_manager_view', label: 'Manager View', description: 'Access recruiter view filtered to assigned candidates only' },
  { key: 'view_audit_log', label: 'View Audit Log', description: 'Access the audit trail' },
  { key: 'export_data', label: 'Export Data', description: 'Export candidate data to Excel' },
  // Phase 24A: read-only census/monitor endpoint (/api/admin/census) for cutover integrity checks.
  { key: 'view_census', label: 'View Census', description: 'Read-only access to the database census/monitor endpoint' },
  // Phase 46: lets a non-recruiter account (e.g. an admin) be assigned as a
  // recruiter — recruiter picker, assignment sync, and the two assignment-driven
  // emails (new candidate / cleared). In NO role's defaults: granted explicitly,
  // per user, via User Management. Confers NO data access: assignment rows are
  // only consulted inside the user.role === 'recruiter' access branch.
  { key: 'act_as_recruiter', label: 'Act as Recruiter', description: 'Can be assigned as a recruiter on candidate records (picker + assignment notifications); grants no additional data access' },
] as const;

export type PermissionKey = typeof ALL_PERMISSIONS[number]['key'];

// Default permissions by role
export const DEFAULT_PERMISSIONS: Record<string, PermissionKey[]> = {
  admin: [
    'manage_candidates', 'manage_users',
    'view_analytics', 'view_recruiter_view', 'view_audit_log', 'export_data',
    'view_census',
  ],
  security: [
    'manage_candidates',
    'view_analytics', 'view_recruiter_view', 'export_data',
  ],
  recruiter: [
    'view_recruiter_view',
  ],
  manager: [
    'view_manager_view',
  ],
};

export function hasPermission(userPermissions: string[], permission: PermissionKey): boolean {
  return userPermissions.includes(permission);
}

export function getUserPermissions(role: string, customPermissions?: string[]): string[] {
  // If custom permissions are set, use them; otherwise use role defaults
  if (customPermissions && customPermissions.length > 0) {
    return customPermissions;
  }
  return DEFAULT_PERMISSIONS[role] || [];
}

// Phase 46: recruiter-assignability predicate. role='recruiter' OR the
// EFFECTIVE permission set (getUserPermissions — stored array if non-empty,
// else role defaults; EFFECTIVE-PERMISSION-PARITY) contains act_as_recruiter.
// Callers filter isActive separately (this is a pure function).
export function isRecruiterEligible(user: { role: string; permissions?: unknown }): boolean {
  if (user.role === 'recruiter') return true;
  const stored = Array.isArray(user.permissions) ? (user.permissions as string[]) : [];
  return getUserPermissions(user.role, stored).includes('act_as_recruiter');
}
