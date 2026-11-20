'use client';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Mail, ArrowRight, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';

export default function VerifyPage() {
  const { data: session, update } = useSession() || {};
  const router = useRouter();
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const verifyingRef = useRef(false);

  // If already verified, redirect
  useEffect(() => {
    if ((session?.user as any)?.twoFaVerified) {
      router.replace('/dashboard');
    }
  }, [session, router]);

  // Countdown timer for resend
  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const sendCode = async () => {
    setSending(true);
    try {
      const res = await fetch('/api/two-factor', { method: 'POST' });
      if (res.ok) {
        setCodeSent(true);
        setCountdown(60);
        toast.success('Verification code sent to your email');
      } else {
        const data = await res.json();
        toast.error(data?.error || 'Failed to send code');
      }
    } catch {
      toast.error('Failed to send code');
    } finally {
      setSending(false);
    }
  };

  const verifyCode = useCallback(async (codeValue: string) => {
    if (verifyingRef.current) return;
    verifyingRef.current = true;
    setLoading(true);
    try {
      const res = await fetch('/api/two-factor', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: codeValue.trim() }),
      });
      if (res.ok) {
        toast.success('Verification successful — redirecting…');
        // Refresh the JWT token so twoFaVerified becomes true before navigating
        await update();
        // Full page navigation to force fresh session from server
        window.location.href = '/dashboard';
      } else {
        const data = await res.json();
        toast.error(data?.error || 'Invalid code');
        setCode('');
        verifyingRef.current = false;
      }
    } catch {
      toast.error('Verification failed');
      verifyingRef.current = false;
    } finally {
      setLoading(false);
    }
  }, [update]);

  // Auto-verify when 6 digits are entered
  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.replace(/\D/g, '').slice(0, 6);
    setCode(value);
    if (value.length === 6 && !verifyingRef.current) {
      verifyCode(value);
    }
  };

  const userEmail = session?.user?.email || '';
  const maskedEmail = userEmail
    ? userEmail.replace(/^(.)(.*)(@.*)$/, (_, a, b, c) => a + b.replace(/./g, '•') + c)
    : '';

  return (
    <div
      className="relative min-h-screen w-full flex items-center justify-center lg:justify-end px-4 sm:px-6 lg:pr-[7%] py-10"
      style={{
        backgroundImage: "url('/login-bg.jpg')",
        backgroundSize: 'cover',
        backgroundPosition: 'left center',
        backgroundRepeat: 'no-repeat',
        backgroundColor: '#ffffff',
      }}
    >
      {/* Soft white wash for small screens so the card stays legible over the photo */}
      <div className="absolute inset-0 bg-white/40 lg:hidden" />

      <div className="relative w-full max-w-md">
        <div className="mb-8">
          <div className="inline-flex items-center gap-3 mb-5">
            <img src="/cleartrack-logo.png" alt="ClearTrack logo" className="w-12 h-12 object-contain" />
            <div>
              <h1 className="font-heading text-2xl font-bold text-[#1E2A45] tracking-tight leading-none">ClearTrack</h1>
              <p className="text-gray-500 text-xs mt-1">Two-Factor Verification</p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl p-8 border border-gray-100" style={{ boxShadow: 'var(--shadow-lg)' }}>
          {!codeSent ? (
            <div>
              <div className="w-14 h-14 bg-blue-50 rounded-full flex items-center justify-center mb-4">
                <Mail className="w-7 h-7 text-blue-600" />
              </div>
              <h2 className="font-heading text-2xl font-bold text-[#1E2A45] mb-1">Verify your identity</h2>
              <p className="text-gray-500 text-sm mb-6">
                For security, we need to verify your identity. A 6-digit code will be sent to <strong className="text-gray-700">{maskedEmail}</strong>.
              </p>
              <button
                onClick={sendCode}
                disabled={sending}
                className="w-full py-2.5 bg-[#1E2A45] text-white rounded-lg font-medium text-sm hover:bg-[#2a3a5a] disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
              >
                {sending ? 'Sending...' : 'Send Verification Code'}
                {!sending && <ArrowRight className="w-4 h-4" />}
              </button>
            </div>
          ) : (
            <div>
              <h2 className="font-heading text-2xl font-bold text-[#1E2A45] mb-1">Enter verification code</h2>
              <p className="text-gray-500 text-sm mb-6">
                Code sent to <strong className="text-gray-700">{maskedEmail}</strong>
              </p>
              <div className="space-y-4">
                <div>
                  <input
                    type="text"
                    value={code}
                    onChange={handleCodeChange}
                    className="w-full px-4 py-3 border border-gray-200 rounded-lg text-center text-2xl font-mono tracking-[0.5em] focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 focus:border-[#1E2A45]/30"
                    placeholder="000000"
                    maxLength={6}
                    autoFocus
                    disabled={loading}
                  />
                </div>
                {loading && (
                  <div className="flex items-center justify-center gap-2 text-sm text-[#1E2A45]/70">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    Verifying…
                  </div>
                )}
              </div>
              <div className="mt-4">
                <button
                  onClick={sendCode}
                  disabled={countdown > 0 || sending}
                  className="text-sm text-[#1E2A45] hover:underline disabled:opacity-50 disabled:no-underline flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {countdown > 0 ? `Resend in ${countdown}s` : 'Resend Code'}
                </button>
              </div>
            </div>
          )}
          <div className="mt-6 pt-4 border-t border-gray-100">
            <p className="text-xs text-gray-400">
              This verification is required once a week for security compliance.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
