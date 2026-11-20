import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

// Shared personnel pool (matches real Users in the system)
const RECRUITERS = [
  { name: 'Benjamin Adame', email: 'benjamin.adame@sosi.us' },
  { name: 'Sarah Nguyen', email: 'sarah.nguyen@sosi.us' },
];
const SEC_TEAM = [
  { name: 'Barbara Hanson', email: 'barbara.hanson@sosi.us' },
  { name: 'Emily Buzzi', email: 'emily.buzzi@sosi.us' },
  { name: 'laquanda rodriguez', email: 'laquanda.rodriguez@sosi.us' },
  { name: 'Wendy Mills', email: 'wendy.mills@sosi.us' },
];

let recruiterIdx = 0;
function pickRecruiters(count = 1): any[] {
  const result: any[] = [];
  for (let i = 0; i < count; i++) {
    result.push(RECRUITERS[recruiterIdx % RECRUITERS.length]);
    recruiterIdx++;
  }
  return result;
}

function p(managers: any[], security: any[] = []) {
  return {
    managers,
    recruiters: pickRecruiters(Math.random() > 0.5 ? 2 : 1),
    security,
  };
}

async function main() {
  // ── User seeding is OFF by default. Set SEED_USERS=true to enable. ──
  // Existing accounts are NEVER modified: update clauses are intentionally
  // empty so a re-run can never change isActive/passwordHash/role/permissions.
  if (process.env.SEED_USERS === 'true') {
  const defaultHash = await bcrypt.hash('johndoe123', 10);

  // Default test account (required by automated test system only - not a real user)
  await prisma.user.upsert({
    where: { email: 'john@doe.com' },
    update: {},
    create: {
      name: 'System Test',
      email: 'john@doe.com',
      username: 'john@doe.com',
      passwordHash: defaultHash,
      role: 'admin',
      permissions: ['manage_candidates', 'manage_users', 'view_analytics', 'view_recruiter_view', 'view_audit_log', 'export_data'],
      lastTwoFaAt: new Date(),
      isActive: true,
    },
  });

  // ── Ensure recruiter user accounts exist ──
  const recruiterHash = await bcrypt.hash('Recruiter123!', 10);
  for (const r of RECRUITERS) {
    await prisma.user.upsert({
      where: { email: r.email },
      update: {},
      create: {
        name: r.name,
        email: r.email,
        username: r.email,
        passwordHash: recruiterHash,
        role: 'recruiter',
        permissions: ['view_recruiter_view'],
        lastTwoFaAt: new Date(),
        isActive: true,
      },
    });
  }
  console.log('Seeded user accounts (create-only; existing rows untouched)');
  } else {
    console.log('Skipping user seeding (set SEED_USERS=true to enable). No accounts created or modified.');
  }

  // ── Candidate wipe/rebuild is OFF by default. Set SEED_CANDIDATES=true to enable. ──
  // With no flags, this script changes NOTHING (no accounts, no candidates).
  if (process.env.SEED_CANDIDATES !== 'true') {
    const existingCount = await prisma.candidate.count();
    console.log(`Skipping candidate seeding (set SEED_CANDIDATES=true to enable). ${existingCount} existing candidates untouched.`);
    return;
  }

  // ── Wipe candidates and rebuild 15 varied test profiles ──
  await prisma.message.deleteMany({});
  await prisma.autoEmail.deleteMany({});
  await prisma.candidateRecruiterAssignment.deleteMany({});
  await prisma.candidate.deleteMany({});
  console.log('Cleared existing candidates');

  /* ═══════════════════════════════════════════════════════════════════
     5 COMPLETED CANDIDATES — spread across days-to-complete buckets
     Today is ~April 23 2026. "Complete (last 10 days)" = cleared after April 13.
     ═══════════════════════════════════════════════════════════════════ */

  // ── #1 Jordan Price — USAF ENCORE, Secret — 29 days (bucket 0-30), in last 10
  await prisma.candidate.create({
    data: {
      firstName: 'Jordan', lastName: 'Price',
      emailPersonal: 'jordan.price@email.com', phone: '757-555-0122',
      contractName: 'USAF ENCORE', clearanceRequired: 'Secret',
      internalTitle: 'Network Admin', externalTitle: 'Systems Administrator',
      startDate: new Date('2026-05-04'), location: 'Hampton, VA',
      manager: 'Garcia, Luis', timesheetApprover: 'Garcia, Luis',
      status: 'cleared',
      createdAt: new Date('2026-03-20'), clearedAt: new Date('2026-04-18'),
      personnel: p([{ name: 'Luis Garcia', email: 'lgarcia@sosi.com' }], [SEC_TEAM[0]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-03-20', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-03-22', addedBy: 'Barbara Hanson' },
        { label: 'Security Documents Received by Security', date: '2026-03-28', addedBy: 'Barbara Hanson' },
        { label: 'eApp released by Security, sent to government', date: '2026-04-05', addedBy: 'Barbara Hanson' },
        { label: 'Interim Eligibility Granted', date: '2026-04-12', addedBy: 'Barbara Hanson' },
        { label: 'Final Eligibility Granted', date: '2026-04-18', addedBy: 'Barbara Hanson' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2026-03-22', dueDate: '2026-04-12', receivedDate: '2026-04-02', status: '4311 approved' },
      ],
    },
  });

  // ── #2 Maya Singh — State Dept CSS, Public Trust — 52 days (bucket 31-60), in last 10
  await prisma.candidate.create({
    data: {
      firstName: 'Maya', lastName: 'Singh',
      emailPersonal: 'maya.singh@email.com', phone: '202-555-0388',
      contractName: 'State Dept CSS', clearanceRequired: 'Public Trust',
      internalTitle: 'Program Analyst', externalTitle: 'Management Analyst',
      startDate: new Date('2026-05-15'), location: 'Washington, DC',
      manager: 'Nguyen, Linh', timesheetApprover: 'Nguyen, Linh',
      status: 'cleared',
      createdAt: new Date('2026-02-28'), clearedAt: new Date('2026-04-21'),
      personnel: p([{ name: 'Linh Nguyen', email: 'lnguyen@sosi.com' }], [SEC_TEAM[1]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-02-28', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-03-03', addedBy: 'Emily Buzzi' },
        { label: 'Security Documents Received by Security', date: '2026-03-15', addedBy: 'Emily Buzzi' },
        { label: 'Public Trust Investigation Complete', date: '2026-04-18', addedBy: 'Emily Buzzi' },
        { label: 'Final Eligibility Granted', date: '2026-04-21', addedBy: 'Emily Buzzi' },
      ],
      securityDocs: [
      ],
    },
  });

  // ── #3 Elena Garcia — DIA MASINT, Top Secret — 87 days (bucket 61-90), NOT in last 10
  await prisma.candidate.create({
    data: {
      firstName: 'Elena', lastName: 'Garcia',
      emailPersonal: 'elena.garcia@email.com', phone: '703-555-0477',
      contractName: 'DIA MASINT', clearanceRequired: 'Top Secret',
      internalTitle: 'Intelligence Analyst', externalTitle: 'All-Source Analyst',
      startDate: new Date('2026-05-01'), location: 'Reston, VA',
      manager: 'Brennan, Paul', timesheetApprover: 'Brennan, Paul',
      status: 'cleared',
      createdAt: new Date('2026-01-15'), clearedAt: new Date('2026-04-12'),
      personnel: p([{ name: 'Paul Brennan', email: 'pbrennan@sosi.com' }], [SEC_TEAM[2]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-01-15', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-01-20', addedBy: 'laquanda rodriguez' },
        { label: 'Security Documents Received by Security', date: '2026-02-02', addedBy: 'laquanda rodriguez' },
        { label: 'eApp released by Security, sent to government', date: '2026-02-28', addedBy: 'laquanda rodriguez' },
        { label: 'Interim Eligibility Granted', date: '2026-03-15', addedBy: 'laquanda rodriguez' },
        { label: 'Briefed Access in DISS', date: '2026-03-25', addedBy: 'laquanda rodriguez' },
        { label: 'Final Eligibility Granted', date: '2026-04-12', addedBy: 'laquanda rodriguez' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2026-01-20', dueDate: '2026-02-15', receivedDate: '2026-02-05', status: '4311 approved' },
        { name: 'Initial Security Training', sentDate: '2026-03-16', dueDate: '2026-03-30', receivedDate: '2026-03-24', status: 'received' },
      ],
    },
  });

  // ── #4 Nadia Volkov — SOCOM TALOS III, TS/SCI — 158 days (bucket 121-180), NOT in last 10
  await prisma.candidate.create({
    data: {
      firstName: 'Nadia', lastName: 'Volkov',
      emailPersonal: 'nadia.volkov@email.com', phone: '813-555-0456',
      contractName: 'SOCOM TALOS III', clearanceRequired: 'TS/SCI',
      internalTitle: 'Operations Specialist', externalTitle: 'Special Operations Support',
      startDate: new Date('2026-05-01'), location: 'Tampa, FL',
      manager: 'Reyes, Carlos', timesheetApprover: 'Reyes, Carlos',
      status: 'cleared',
      createdAt: new Date('2025-11-01'), clearedAt: new Date('2026-04-08'),
      personnel: p([{ name: 'Carlos Reyes', email: 'creyes@sosi.com' }], [SEC_TEAM[3]]),
      clearanceMilestones: [
        { label: 'eApp initiated for clearance upgrade', date: '2025-11-01', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2025-11-05', addedBy: 'Wendy Mills' },
        { label: 'Security Documents Received by Security', date: '2025-11-15', addedBy: 'Wendy Mills' },
        { label: 'eApp released by Security, sent to government', date: '2025-12-10', addedBy: 'Wendy Mills' },
        { label: 'Interim Eligibility Granted', date: '2025-12-20', addedBy: 'Wendy Mills' },
        { label: 'Briefed Access in DISS', date: '2026-01-08', addedBy: 'Wendy Mills' },
        { label: 'VAR Submitted to Customer', date: '2026-01-15', addedBy: 'Wendy Mills' },
        { label: 'VAR Approved by Customer', date: '2026-02-20', addedBy: 'Wendy Mills' },
        { label: 'SCI Nomination Submitted to Customer', date: '2026-03-01', addedBy: 'Wendy Mills' },
        { label: 'Final Eligibility Granted', date: '2026-03-25', addedBy: 'Wendy Mills' },
        { label: 'Contract Security Package submitted to customer', date: '2026-04-05', addedBy: 'Wendy Mills' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2025-11-05', dueDate: '2025-12-01', receivedDate: '2025-11-25', status: '4311 approved' },
        { name: 'Initial Security Training', sentDate: '2025-12-22', dueDate: '2026-01-10', receivedDate: '2026-01-05', status: 'received' },
      ],
    },
  });

  // ── #5 Ravi Shah — Navy SPAWAR, Secret — 196 days (bucket 180+), in last 10
  await prisma.candidate.create({
    data: {
      firstName: 'Ravi', lastName: 'Shah',
      emailPersonal: 'ravi.shah@email.com', phone: '619-555-0219',
      contractName: 'Navy SPAWAR', clearanceRequired: 'Secret',
      internalTitle: 'Software Engineer', externalTitle: 'Senior Developer',
      startDate: new Date('2026-05-15'), location: 'San Diego, CA',
      manager: 'O\'Brien, Sean', timesheetApprover: 'O\'Brien, Sean',
      status: 'cleared',
      createdAt: new Date('2025-10-01'), clearedAt: new Date('2026-04-15'),
      personnel: p([{ name: "Sean O'Brien", email: 'sobrien@sosi.com' }], [SEC_TEAM[0]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2025-10-01', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2025-10-10', addedBy: 'Barbara Hanson' },
        { label: 'Security Documents Received by Security', date: '2025-11-05', addedBy: 'Barbara Hanson' },
        { label: 'eApp released by Security, sent to government', date: '2025-12-15', addedBy: 'Barbara Hanson' },
        { label: 'Interim Eligibility Denied, Must Wait for Final Eligibility to be Granted', date: '2026-01-10', addedBy: 'Barbara Hanson' },
        { label: 'Final Eligibility Granted', date: '2026-04-15', addedBy: 'Barbara Hanson' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2025-10-10', dueDate: '2025-11-01', receivedDate: '2025-11-10', status: '4311 approved' },
      ],
    },
  });

  /* ═══════════════════════════════════════════════════════════════════
     3 FORMS_COMPLETE CANDIDATES — advanced, near completion
     ═══════════════════════════════════════════════════════════════════ */

  // ── #6 Marcus Rivera — Army INSCOM, TS/SCI, nearing final
  await prisma.candidate.create({
    data: {
      firstName: 'Marcus', lastName: 'Rivera',
      emailPersonal: 'marcus.rivera@email.com', phone: '571-555-0298',
      contractName: 'Army INSCOM Support', clearanceRequired: 'TS/SCI',
      internalTitle: 'Intelligence Analyst', externalTitle: 'Senior SIGINT Analyst',
      startDate: new Date('2026-06-01'), location: 'Fort Belvoir, VA',
      manager: 'Thompson, Robert', timesheetApprover: 'Thompson, Robert',
      status: 'forms_complete',
      createdAt: new Date('2026-01-15'),
      personnel: p([{ name: 'Robert Thompson', email: 'rthompson@sosi.com' }], [SEC_TEAM[3]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-01-15', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-01-20', addedBy: 'Wendy Mills' },
        { label: 'Security Documents Received by Security', date: '2026-02-01', addedBy: 'Wendy Mills' },
        { label: 'eApp released by Security, sent to government', date: '2026-02-20', addedBy: 'Wendy Mills' },
        { label: 'Interim Eligibility Granted', date: '2026-03-05', addedBy: 'Wendy Mills' },
        { label: 'Briefed Access in DISS', date: '2026-03-12', addedBy: 'Wendy Mills' },
        { label: 'SCI Nomination Submitted to Customer', date: '2026-03-20', addedBy: 'Wendy Mills' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2026-01-20', dueDate: '2026-02-15', receivedDate: '2026-02-10', status: '4311 approved' },
        { name: 'Initial Security Training', sentDate: '2026-02-25', dueDate: '2026-03-15', receivedDate: '2026-03-08', status: 'received' },
      ],
    },
  });

  // ── #7 Aisha Patel — NGA, Top Secret, interim denied — awaiting final
  await prisma.candidate.create({
    data: {
      firstName: 'Aisha', lastName: 'Patel',
      emailPersonal: 'aisha.patel@email.com', phone: '202-555-0177',
      contractName: 'NGA Foundation GEOINT', clearanceRequired: 'Top Secret',
      internalTitle: 'Geospatial Analyst', externalTitle: 'GEOINT Analyst II',
      startDate: new Date('2026-07-01'), location: 'Springfield, VA',
      manager: 'Kim, Jennifer', timesheetApprover: 'Kim, Jennifer',
      status: 'forms_complete',
      createdAt: new Date('2026-02-10'),
      personnel: p([{ name: 'Jennifer Kim', email: 'jkim@sosi.com' }], [SEC_TEAM[1]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-02-10', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-02-15', addedBy: 'Emily Buzzi' },
        { label: 'Security Documents Received by Security', date: '2026-02-28', addedBy: 'Emily Buzzi' },
        { label: 'eApp released by Security, sent to government', date: '2026-03-15', addedBy: 'Emily Buzzi' },
        { label: 'Interim Eligibility Denied, Must Wait for Final Eligibility to be Granted', date: '2026-04-01', addedBy: 'Emily Buzzi' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2026-02-15', dueDate: '2026-03-10', receivedDate: '2026-03-05', status: '4311 approved' },
      ],
    },
  });

  // ── #8 Sophia Martinez — NGA, TS/SCI, forms_complete with 1 OVERDUE doc
  await prisma.candidate.create({
    data: {
      firstName: 'Sophia', lastName: 'Martinez',
      emailPersonal: 'sophia.martinez@email.com', phone: '703-555-0550',
      contractName: 'NGA Foundation GEOINT', clearanceRequired: 'TS/SCI',
      internalTitle: 'Imagery Analyst', externalTitle: 'Senior GEOINT Analyst',
      startDate: new Date('2026-07-15'), location: 'Springfield, VA',
      manager: 'Kim, Jennifer', timesheetApprover: 'Kim, Jennifer',
      status: 'forms_complete',
      createdAt: new Date('2026-02-20'),
      personnel: p([{ name: 'Jennifer Kim', email: 'jkim@sosi.com' }], [SEC_TEAM[2]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-02-20', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-02-25', addedBy: 'laquanda rodriguez' },
        { label: 'Security Documents Received by Security', date: '2026-03-10', addedBy: 'laquanda rodriguez' },
        { label: 'eApp released by Security, sent to government', date: '2026-03-28', addedBy: 'laquanda rodriguez' },
        { label: 'Interim Eligibility Granted', date: '2026-04-10', addedBy: 'laquanda rodriguez' },
        { label: 'SCI Nomination Submitted to Customer', date: '2026-04-18', addedBy: 'laquanda rodriguez' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2026-02-25', dueDate: '2026-03-20', receivedDate: '2026-03-18', status: '4311 approved' },
        { name: 'Initial Security Training', sentDate: '2026-03-25', dueDate: '2026-04-15', receivedDate: '', status: 'pending' },
      ],
    },
  });

  /* ═══════════════════════════════════════════════════════════════════
     4 FORMS_SENT CANDIDATES — docs out, awaiting response or mid-pipeline
     ═══════════════════════════════════════════════════════════════════ */

  // ── #9 Jasmine Okafor — DISA ENCORE, Secret
  await prisma.candidate.create({
    data: {
      firstName: 'Jasmine', lastName: 'Okafor',
      emailPersonal: 'jasmine.okafor@email.com', phone: '703-555-0142',
      contractName: 'DISA ENCORE', clearanceRequired: 'Secret',
      internalTitle: 'Cybersecurity Analyst', externalTitle: 'Information Security Specialist',
      startDate: new Date('2026-06-15'), location: 'Fort Meade, MD',
      manager: 'Washington, Denise', timesheetApprover: 'Washington, Denise',
      status: 'forms_sent',
      createdAt: new Date('2026-03-01'),
      personnel: p([{ name: 'Denise Washington', email: 'dwashington@sosi.com' }], [SEC_TEAM[0]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-03-01', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-03-10', addedBy: 'Barbara Hanson' },
        { label: 'Security Documents Received by Security', date: '2026-03-18', addedBy: 'Barbara Hanson' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2026-03-10', dueDate: '2026-04-10', receivedDate: '', status: 'pending' },
      ],
    },
  });

  // ── #10 Priya Kumar — FBI IT Services, Top Secret
  await prisma.candidate.create({
    data: {
      firstName: 'Priya', lastName: 'Kumar',
      emailPersonal: 'priya.kumar@email.com', phone: '202-555-0634',
      contractName: 'FBI IT Services', clearanceRequired: 'Top Secret',
      internalTitle: 'DevOps Engineer', externalTitle: 'Senior DevOps Engineer',
      startDate: new Date('2026-07-01'), location: 'Clarksburg, WV',
      manager: 'Schneider, Karl', timesheetApprover: 'Schneider, Karl',
      status: 'forms_sent',
      createdAt: new Date('2026-03-25'),
      personnel: p([{ name: 'Karl Schneider', email: 'kschneider@sosi.com' }], [SEC_TEAM[3]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-03-25', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-03-30', addedBy: 'Wendy Mills' },
        { label: 'Security Documents Received by Security', date: '2026-04-15', addedBy: 'Wendy Mills' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2026-03-30', dueDate: '2026-04-20', receivedDate: '2026-04-15', status: '4311 approved' },
      ],
    },
  });

  // ── #11 Kai Tanaka — DISA ENCORE, Secret — OVERDUE docs
  await prisma.candidate.create({
    data: {
      firstName: 'Kai', lastName: 'Tanaka',
      emailPersonal: 'kai.tanaka@email.com', phone: '808-555-0199',
      contractName: 'DISA ENCORE', clearanceRequired: 'Secret',
      internalTitle: 'Help Desk Lead', externalTitle: 'Service Desk Manager',
      startDate: new Date('2026-06-01'), location: 'Honolulu, HI',
      manager: 'Washington, Denise', timesheetApprover: 'Washington, Denise',
      status: 'forms_sent',
      createdAt: new Date('2026-03-15'),
      personnel: p([{ name: 'Denise Washington', email: 'dwashington@sosi.com' }], [SEC_TEAM[1]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-03-15', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-03-20', addedBy: 'Emily Buzzi' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2026-03-20', dueDate: '2026-04-10', receivedDate: '', status: 'pending' },
      ],
    },
  });

  // ── #12 Ben Thompson — SOCOM TALOS III, Top Secret
  await prisma.candidate.create({
    data: {
      firstName: 'Ben', lastName: 'Thompson',
      emailPersonal: 'ben.thompson@email.com', phone: '813-555-0712',
      contractName: 'SOCOM TALOS III', clearanceRequired: 'Top Secret',
      internalTitle: 'Logistics Specialist', externalTitle: 'Program Logistics Lead',
      startDate: new Date('2026-06-30'), location: 'Tampa, FL',
      manager: 'Reyes, Carlos', timesheetApprover: 'Reyes, Carlos',
      status: 'forms_sent',
      createdAt: new Date('2026-04-01'),
      personnel: p([{ name: 'Carlos Reyes', email: 'creyes@sosi.com' }], [SEC_TEAM[2]]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-04-01', addedBy: 'Benjamin Adame' },
        { label: 'Security Documents Sent to Candidate', date: '2026-04-08', addedBy: 'laquanda rodriguez' },
      ],
      securityDocs: [
        { name: 'Form 4311', sentDate: '2026-04-08', dueDate: '2026-04-30', receivedDate: '', status: 'pending' },
      ],
    },
  });

  /* ═══════════════════════════════════════════════════════════════════
     3 NEW CANDIDATES — just entered pipeline
     ═══════════════════════════════════════════════════════════════════ */

  // ── #13 Tyler Brooks — DHS EAGLE II, Secret
  await prisma.candidate.create({
    data: {
      firstName: 'Tyler', lastName: 'Brooks',
      emailPersonal: 'tyler.brooks@email.com', phone: '240-555-0311',
      contractName: 'DHS EAGLE II', clearanceRequired: 'Secret',
      internalTitle: 'Systems Engineer', externalTitle: 'Cloud Infrastructure Engineer',
      startDate: new Date('2026-06-15'), location: 'Washington, DC',
      manager: 'Davis, Michael', timesheetApprover: 'Davis, Michael',
      status: 'new',
      createdAt: new Date('2026-04-10'),
      personnel: p([{ name: 'Michael Davis', email: 'mdavis@sosi.com' }]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-04-10', addedBy: 'Benjamin Adame' },
      ],
      securityDocs: [],
    },
  });

  // ── #14 Devon Walker — Army INSCOM, Secret
  await prisma.candidate.create({
    data: {
      firstName: 'Devon', lastName: 'Walker',
      emailPersonal: 'devon.walker@email.com', phone: '571-555-0828',
      contractName: 'Army INSCOM Support', clearanceRequired: 'Secret',
      internalTitle: 'IT Support Tech', externalTitle: 'Technical Support Specialist',
      startDate: new Date('2026-07-01'), location: 'Fort Belvoir, VA',
      manager: 'Thompson, Robert', timesheetApprover: 'Thompson, Robert',
      status: 'new',
      createdAt: new Date('2026-04-17'),
      personnel: p([{ name: 'Robert Thompson', email: 'rthompson@sosi.com' }]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-04-17', addedBy: 'Benjamin Adame' },
      ],
      securityDocs: [],
    },
  });

  // ── #15 Amara Johnson — DHS EAGLE II, TS/SCI
  await prisma.candidate.create({
    data: {
      firstName: 'Amara', lastName: 'Johnson',
      emailPersonal: 'amara.johnson@email.com', phone: '301-555-0944',
      contractName: 'DHS EAGLE II', clearanceRequired: 'TS/SCI',
      internalTitle: 'Data Scientist', externalTitle: 'Senior Data Scientist',
      startDate: new Date('2026-08-01'), location: 'Washington, DC',
      manager: 'Davis, Michael', timesheetApprover: 'Davis, Michael',
      status: 'new',
      createdAt: new Date('2026-04-21'),
      personnel: p([{ name: 'Michael Davis', email: 'mdavis@sosi.com' }]),
      clearanceMilestones: [
        { label: 'eApp initiated for candidate', date: '2026-04-21', addedBy: 'Benjamin Adame' },
      ],
      securityDocs: [],
    },
  });

  // ── Post-pass: assign mixed security-user creators ──
  const secUsers = await prisma.user.findMany({
    where: { role: 'security' },
    select: { id: true, name: true, email: true },
  });
  const secByEmail = new Map(secUsers.map((u) => [u.email.toLowerCase(), u]));
  const pickSec = (email: string) =>
    secByEmail.get(email.toLowerCase()) ?? secUsers[0];

  // Map of candidate name -> (creator email, additional notes to append)
  // Creator emails are drawn from the 4 security users for a realistic mix.
  type Enrichment = { creatorEmail: string; extraNotes: { text: string; author: string; timestamp: string }[] };
  const enrichments: Record<string, Enrichment> = {
    'Jordan Price': {
      creatorEmail: 'barbara.hanson@sosi.us',
      extraNotes: [
        { text: 'Received signed SF-86 release — proceeding with eApp initiation.', author: 'Barbara Hanson', timestamp: '2026-03-23T09:45:00Z' },
        { text: 'eApp submitted to DCSA. Expecting interim within 2 weeks.', author: 'Barbara Hanson', timestamp: '2026-04-01T11:20:00Z' },
        { text: 'Interim granted — notified recruiter and manager. Scheduling onboarding.', author: 'Barbara Hanson', timestamp: '2026-04-12T15:05:00Z' },
        { text: 'Final eligibility posted to DISS. Candidate ready for start date.', author: 'Barbara Hanson', timestamp: '2026-04-18T10:30:00Z' },
      ],
    },
    'Maya Singh': {
      creatorEmail: 'emily.buzzi@sosi.us',
      extraNotes: [
        { text: 'Confirmed Public Trust level with program office — Tier 2 required.', author: 'Emily Buzzi', timestamp: '2026-03-02T14:10:00Z' },
        { text: 'Fingerprints captured at HQ. Submitted to OPM via e-QIP.', author: 'Emily Buzzi', timestamp: '2026-03-18T09:00:00Z' },
        { text: 'Background investigation opened. No hits flagged in preliminary review.', author: 'Emily Buzzi', timestamp: '2026-03-30T16:40:00Z' },
        { text: 'Agency adjudication complete — favorable. Issuing final.', author: 'Emily Buzzi', timestamp: '2026-04-21T08:50:00Z' },
      ],
    },
    'Elena Garcia': {
      creatorEmail: 'laquanda.rodriguez@sosi.us',
      extraNotes: [
        { text: 'Prior TS crossover verified in DISS — owning agency is Army.', author: 'laquanda rodriguez', timestamp: '2026-01-18T10:15:00Z' },
        { text: 'Subject interview scheduled — investigator assigned.', author: 'laquanda rodriguez', timestamp: '2026-02-12T13:30:00Z' },
        { text: 'Adjudication at DCSA — awaiting letter of eligibility.', author: 'laquanda rodriguez', timestamp: '2026-03-22T11:05:00Z' },
        { text: 'Security training module assigned. Due before first day.', author: 'laquanda rodriguez', timestamp: '2026-03-24T09:00:00Z' },
        { text: 'Onboarding package delivered to DIA sponsor.', author: 'laquanda rodriguez', timestamp: '2026-04-12T15:45:00Z' },
      ],
    },
    'Nadia Volkov': {
      creatorEmail: 'wendy.mills@sosi.us',
      extraNotes: [
        { text: 'Crossover from existing Secret — DISS ownership transfer requested.', author: 'Wendy Mills', timestamp: '2025-11-07T09:45:00Z' },
        { text: 'eApp returned for incomplete foreign travel section. Candidate resubmitting.', author: 'Wendy Mills', timestamp: '2025-12-01T11:30:00Z' },
        { text: 'eApp re-approved and forwarded. Interim granted.', author: 'Wendy Mills', timestamp: '2025-12-20T14:00:00Z' },
        { text: 'Customer FSO briefed subject on SOCOM-specific SOPs.', author: 'Wendy Mills', timestamp: '2026-01-09T10:00:00Z' },
        { text: 'VAR package accepted. Read-in scheduled.', author: 'Wendy Mills', timestamp: '2026-02-22T13:15:00Z' },
        { text: 'Final SCI eligibility granted. Access provisioned in JWICS/SIPR.', author: 'Wendy Mills', timestamp: '2026-03-26T09:40:00Z' },
      ],
    },
    'Ravi Shah': {
      creatorEmail: 'barbara.hanson@sosi.us',
      extraNotes: [
        { text: 'Foreign family ties disclosed up-front — documentation complete.', author: 'Barbara Hanson', timestamp: '2025-10-04T11:20:00Z' },
        { text: 'Candidate passport received late — noted for record.', author: 'Barbara Hanson', timestamp: '2025-10-30T10:00:00Z' },
        { text: 'Escalated to DCSA SSO for supplemental review.', author: 'Barbara Hanson', timestamp: '2026-01-28T15:00:00Z' },
        { text: 'Interview with investigator completed without issue.', author: 'Barbara Hanson', timestamp: '2026-02-25T12:30:00Z' },
        { text: 'DCSA adjudication favorable. Final eligibility granted.', author: 'Barbara Hanson', timestamp: '2026-04-15T09:50:00Z' },
      ],
    },
    'Marcus Rivera': {
      creatorEmail: 'wendy.mills@sosi.us',
      extraNotes: [
        { text: 'DD-214 reviewed — existing Secret confirmed, eligible for upgrade.', author: 'Wendy Mills', timestamp: '2026-01-17T10:00:00Z' },
        { text: 'Security training complete ahead of schedule.', author: 'Wendy Mills', timestamp: '2026-03-09T09:15:00Z' },
        { text: 'Customer SSO reviewed SCI Nom — no additional documents required.', author: 'Wendy Mills', timestamp: '2026-03-22T14:30:00Z' },
        { text: 'VAR submission acknowledged. Awaiting read-in date.', author: 'Wendy Mills', timestamp: '2026-04-05T11:00:00Z' },
      ],
    },
    'Aisha Patel': {
      creatorEmail: 'emily.buzzi@sosi.us',
      extraNotes: [
        { text: 'Dual citizenship disclosed — renunciation paperwork not required for program.', author: 'Emily Buzzi', timestamp: '2026-02-12T09:30:00Z' },
        { text: 'Foreign contacts documented in SF-86 — investigator flagged for interview.', author: 'Emily Buzzi', timestamp: '2026-03-20T13:20:00Z' },
        { text: 'Interim denial letter received. Informed candidate and manager.', author: 'Emily Buzzi', timestamp: '2026-04-01T14:00:00Z' },
        { text: 'NGA program office briefed on timeline impact — start date shift under discussion.', author: 'Emily Buzzi', timestamp: '2026-04-05T10:30:00Z' },
        { text: 'Final adjudication ongoing. Will update weekly.', author: 'Emily Buzzi', timestamp: '2026-04-20T09:00:00Z' },
      ],
    },
    'Sophia Martinez': {
      creatorEmail: 'laquanda.rodriguez@sosi.us',
      extraNotes: [
        { text: 'Transfer-in from sister program — JPAS record looks clean.', author: 'laquanda rodriguez', timestamp: '2026-02-22T10:15:00Z' },
        { text: 'All initial documents received ahead of deadline.', author: 'laquanda rodriguez', timestamp: '2026-03-10T13:00:00Z' },
        { text: 'eApp approved, interim granted. Beginning SCI Nom.', author: 'laquanda rodriguez', timestamp: '2026-04-10T11:30:00Z' },
        { text: 'Training module overdue — sent reminder via email.', author: 'laquanda rodriguez', timestamp: '2026-04-20T09:00:00Z' },
        { text: 'Candidate confirmed training will be complete by end of week.', author: 'laquanda rodriguez', timestamp: '2026-04-21T16:20:00Z' },
      ],
    },
    'Jasmine Okafor': {
      creatorEmail: 'barbara.hanson@sosi.us',
      extraNotes: [
        { text: 'Intake link opened same day — candidate responsive.', author: 'Barbara Hanson', timestamp: '2026-03-03T09:15:00Z' },
        { text: 'Passport and BC received within a week — good pace.', author: 'Barbara Hanson', timestamp: '2026-03-18T14:30:00Z' },
        { text: 'Reminder sent for 4311 — candidate requesting notary availability.', author: 'Barbara Hanson', timestamp: '2026-04-05T11:00:00Z' },
        { text: '4311 in progress. Expecting return by due date.', author: 'Barbara Hanson', timestamp: '2026-04-08T10:15:00Z' },
      ],
    },
    'Priya Kumar': {
      creatorEmail: 'wendy.mills@sosi.us',
      extraNotes: [
        { text: 'All docs received within due date — clean submission.', author: 'Wendy Mills', timestamp: '2026-04-15T13:45:00Z' },
        { text: 'eApp invitation queued. Candidate aware of next steps.', author: 'Wendy Mills', timestamp: '2026-04-18T10:20:00Z' },
        { text: 'Scheduled eApp kickoff call for next Monday.', author: 'Wendy Mills', timestamp: '2026-04-21T09:00:00Z' },
      ],
    },
    'Kai Tanaka': {
      creatorEmail: 'emily.buzzi@sosi.us',
      extraNotes: [
        { text: 'Intake link opened late on 3/16 — hawaii time zone. Adjusting cadence.', author: 'Emily Buzzi', timestamp: '2026-03-17T08:30:00Z' },
        { text: 'First reminder sent 4/5 for BC and 4311.', author: 'Emily Buzzi', timestamp: '2026-04-05T09:00:00Z' },
        { text: 'Second reminder sent 4/12. Candidate promised by 4/16.', author: 'Emily Buzzi', timestamp: '2026-04-12T09:00:00Z' },
        { text: 'Deadline passed without submission — docs now overdue. Escalating to recruiter.', author: 'Emily Buzzi', timestamp: '2026-04-21T09:30:00Z' },
        { text: 'Recruiter confirmed outreach. Will re-assess by 4/25.', author: 'Benjamin Adame', timestamp: '2026-04-22T15:00:00Z' },
      ],
    },
    'Ben Thompson': {
      creatorEmail: 'laquanda.rodriguez@sosi.us',
      extraNotes: [
        { text: 'Prior TS inactive >24 months — will require full investigation.', author: 'laquanda rodriguez', timestamp: '2026-04-02T11:30:00Z' },
        { text: 'Passport received promptly. Awaiting remaining documents.', author: 'laquanda rodriguez', timestamp: '2026-04-18T10:00:00Z' },
        { text: 'Candidate traveling for work — BC and 4311 expected by 4/28.', author: 'laquanda rodriguez', timestamp: '2026-04-20T14:00:00Z' },
      ],
    },
    'Tyler Brooks': {
      creatorEmail: 'barbara.hanson@sosi.us',
      extraNotes: [
        { text: 'First-time clearance applicant — briefed on full timeline expectations.', author: 'Barbara Hanson', timestamp: '2026-04-11T10:00:00Z' },
        { text: 'Intake packet queued for send — awaiting start-date confirmation from program.', author: 'Barbara Hanson', timestamp: '2026-04-15T13:20:00Z' },
      ],
    },
    'Devon Walker': {
      creatorEmail: 'wendy.mills@sosi.us',
      extraNotes: [
        { text: 'Candidate cleared reference checks. Background packet next.', author: 'Wendy Mills', timestamp: '2026-04-18T09:00:00Z' },
        { text: 'Scheduled intake briefing for 4/24.', author: 'Wendy Mills', timestamp: '2026-04-20T11:00:00Z' },
      ],
    },
    'Amara Johnson': {
      creatorEmail: 'emily.buzzi@sosi.us',
      extraNotes: [
        { text: 'Transferring from sister contract — existing Secret active in DISS.', author: 'Emily Buzzi', timestamp: '2026-04-21T12:00:00Z' },
        { text: 'DHS sponsor confirmed program access request.', author: 'Emily Buzzi', timestamp: '2026-04-22T09:30:00Z' },
      ],
    },
  };

  const allCandidates = await prisma.candidate.findMany({ select: { id: true, firstName: true, lastName: true } });
  for (const c of allCandidates) {
    const fullName = `${c.firstName} ${c.lastName}`;
    const enr = enrichments[fullName];
    if (!enr) continue;
    const creator = pickSec(enr.creatorEmail);
    await prisma.candidate.update({
      where: { id: c.id },
      data: {
        createdById: creator.id,
      },
    });
  }
  console.log(`Enriched ${allCandidates.length} candidates with security-user creators and notes`);

  // ── Sync CandidateRecruiterAssignment pivot table from personnel.recruiters ──
  const allCandidatesForAssign = await prisma.candidate.findMany({ select: { id: true, personnel: true } });
  const allRecruiters = await prisma.user.findMany({ where: { role: 'recruiter', isActive: true }, select: { id: true, email: true } });
  const recruiterEmailMap = Object.fromEntries(allRecruiters.map(r => [r.email, r.id]));
  let assignCount = 0;
  for (const c of allCandidatesForAssign) {
    const pers = c.personnel as any;
    const recs = pers?.recruiters || [];
    for (const rec of recs) {
      const recruiterId = recruiterEmailMap[rec.email];
      if (!recruiterId) continue;
      await prisma.candidateRecruiterAssignment.upsert({
        where: { candidateId_recruiterId: { candidateId: c.id, recruiterId } },
        update: {},
        create: { candidateId: c.id, recruiterId },
      });
      assignCount++;
    }
  }
  console.log(`Synced ${assignCount} recruiter assignments to pivot table`);

  // ── Phase 1A: sync candidate_personnel write-through mirror from personnel JSON ──
  const allCandidatesForPersonnel = await prisma.candidate.findMany({ select: { id: true, personnel: true } });
  const allUsersForLink = await prisma.user.findMany({ select: { id: true, email: true } });
  const userByEmail = new Map(allUsersForLink.map(u => [u.email.toLowerCase(), u.id]));
  const roleKeys: [string, 'manager' | 'recruiter' | 'security'][] = [
    ['managers', 'manager'],
    ['recruiters', 'recruiter'],
    ['security', 'security'],
  ];
  let cpCount = 0;
  for (const c of allCandidatesForPersonnel) {
    const pers = c.personnel as any;
    for (const [key, role] of roleKeys) {
      for (const p of pers?.[key] ?? []) {
        const email = (p?.email || '').trim().toLowerCase();
        if (!email) continue;
        const name = (p?.name || '').trim() || email;
        await prisma.candidatePersonnel.upsert({
          where: { candidateId_role_email: { candidateId: c.id, role, email } },
          update: { name, userId: userByEmail.get(email) ?? null },
          create: { candidateId: c.id, role, email, name, userId: userByEmail.get(email) ?? null },
        });
        cpCount++;
      }
    }
  }
  console.log(`Synced ${cpCount} candidate_personnel rows (write-through mirror)`);

  // Phase 7 descope: requirement template seeding removed with the document system.

  const total = await prisma.candidate.count();
  console.log(`Seed completed — ${total} test candidate profiles created`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });