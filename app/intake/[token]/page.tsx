// Phase 7 Stage 1: candidate portal removed. Every old intake URL serves this
// static, unauthenticated tombstone. ZERO token processing, ZERO data access:
// the [token] segment is never read, no database or session code runs, and no
// client JavaScript is shipped for this page beyond the framework shell.
// Old links must not 404 raw — candidates with a stale link get a clear,
// human answer instead of an error page.

export const dynamic = 'force-static';

export const metadata = {
  title: 'Link no longer in service · ClearTrack',
  robots: { index: false, follow: false },
};

export default function IntakeTombstonePage() {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#F4F2EE',
        padding: '24px',
        fontFamily: "'Segoe UI', Arial, sans-serif",
      }}
    >
      <div
        style={{
          maxWidth: 480,
          width: '100%',
          background: '#fff',
          border: '1px solid #E5E7EB',
          borderRadius: 8,
          overflow: 'hidden',
        }}
      >
        <div style={{ background: '#1E2A45', padding: '14px 24px', color: '#fff', fontWeight: 700 }}>
          ClearTrack
        </div>
        <div style={{ padding: 24, color: '#374151', fontSize: 14, lineHeight: 1.6 }}>
          <h1 style={{ margin: '0 0 8px', fontSize: 17, color: '#1E2A45' }}>
            This link is no longer in service.
          </h1>
          <p style={{ margin: 0 }}>Please contact your recruiter.</p>
        </div>
      </div>
    </div>
  );
}
