'use client';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useParams } from 'next/navigation';
import { Lock, Eye, EyeOff, ArrowLeft, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';

export default function ResetPasswordPage() {
  const router = useRouter();
  const params = useParams();
  const token = String(params?.token || '');

  const [checking, setChecking] = useState(true);
  const [valid, setValid] = useState(false);
  const [maskedEmail, setMaskedEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/reset-password?token=${encodeURIComponent(token)}`);
        const data = await res.json().catch(() => ({}));
        if (!cancelled) {
          setValid(!!data?.valid);
          setMaskedEmail(data?.email || '');
        }
      } catch {
        if (!cancelled) setValid(false);
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) {
      toast.error('Password must be at least 8 characters');
      return;
    }
    if (password !== confirm) {
      toast.error('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        setDone(true);
        toast.success('Password updated');
        setTimeout(() => router.replace('/login'), 2500);
      } else {
        toast.error(data?.error || 'Failed to reset password');
      }
    } catch {
      toast.error('Failed to reset password');
    } finally {
      setLoading(false);
    }
  };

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
      <div className="absolute inset-0 bg-white/40 lg:hidden" />

      <div className="relative w-full max-w-md">
        <div className="mb-8">
          <div className="inline-flex items-center gap-3 mb-5">
            <img src="/cleartrack-logo.png" alt="ClearTrack logo" className="w-12 h-12 object-contain" />
            <div>
              <h1 className="font-heading text-2xl font-bold text-[#1E2A45] tracking-tight leading-none">ClearTrack</h1>
              <p className="text-gray-500 text-xs mt-1">Security | Clearance | Recruiting</p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl p-8 border border-gray-100" style={{ boxShadow: 'var(--shadow-lg)' }}>
          {checking ? (
            <div className="text-center py-8">
              <div className="w-8 h-8 border-2 border-[#1E2A45] border-t-transparent rounded-full animate-spin mx-auto mb-3" />
              <p className="text-sm text-gray-500">Verifying reset link...</p>
            </div>
          ) : done ? (
            <div className="text-center py-4">
              <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto mb-4" />
              <h2 className="font-heading text-xl font-bold text-[#1E2A45] mb-2">Password updated</h2>
              <p className="text-sm text-gray-500 mb-6">Your password has been changed. Redirecting you to sign in...</p>
              <Link href="/login" className="inline-flex items-center gap-2 text-sm font-medium text-[#1E2A45] hover:underline">
                <ArrowLeft className="w-4 h-4" /> Go to sign in
              </Link>
            </div>
          ) : !valid ? (
            <div className="text-center py-4">
              <AlertTriangle className="w-12 h-12 text-amber-500 mx-auto mb-4" />
              <h2 className="font-heading text-xl font-bold text-[#1E2A45] mb-2">Link invalid or expired</h2>
              <p className="text-sm text-gray-500 mb-6">
                This password reset link is invalid, has expired, or was already used. Please request a new one.
              </p>
              <Link
                href="/forgot-password"
                className="inline-block w-full py-2.5 bg-[#1E2A45] text-white rounded-lg font-medium text-sm hover:bg-[#2a3a5a] transition-colors"
              >
                Request New Link
              </Link>
              <div className="mt-4">
                <Link href="/login" className="inline-flex items-center gap-2 text-xs font-medium text-gray-500 hover:text-[#1E2A45]">
                  <ArrowLeft className="w-3.5 h-3.5" /> Back to sign in
                </Link>
              </div>
            </div>
          ) : (
            <>
              <h2 className="font-heading text-2xl font-bold text-[#1E2A45] mb-1">Set a new password</h2>
              <p className="text-sm text-gray-500 mb-6">
                {maskedEmail ? <>Resetting the password for <span className="font-medium text-gray-700">{maskedEmail}</span>.</> : 'Choose a new password for your account.'}
              </p>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">New Password</label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e: any) => setPassword(e?.target?.value ?? '')}
                      className="w-full pl-10 pr-10 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 focus:border-[#1E2A45]/30"
                      placeholder="At least 8 characters"
                      minLength={8}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Confirm New Password</label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={confirm}
                      onChange={(e: any) => setConfirm(e?.target?.value ?? '')}
                      className="w-full pl-10 pr-4 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 focus:border-[#1E2A45]/30"
                      placeholder="Re-enter your new password"
                      minLength={8}
                      required
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 bg-[#1E2A45] text-white rounded-lg font-medium text-sm hover:bg-[#2a3a5a] disabled:opacity-50 transition-colors"
                >
                  {loading ? 'Updating...' : 'Update Password'}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
