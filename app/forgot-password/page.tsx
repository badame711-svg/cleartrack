'use client';
import React, { useState } from 'react';
import Link from 'next/link';
import { Mail, ArrowLeft, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await fetch('/api/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        setSent(true);
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data?.error || 'Something went wrong. Please try again.');
      }
    } catch {
      toast.error('Something went wrong. Please try again.');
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
          {sent ? (
            <div className="text-center py-4">
              <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto mb-4" />
              <h2 className="font-heading text-xl font-bold text-[#1E2A45] mb-2">Check your email</h2>
              <p className="text-sm text-gray-500 mb-6">
                If an account exists for <span className="font-medium text-gray-700">{email}</span>, we&apos;ve sent a password reset link. The link expires in 1 hour.
              </p>
              <Link
                href="/login"
                className="inline-flex items-center gap-2 text-sm font-medium text-[#1E2A45] hover:underline"
              >
                <ArrowLeft className="w-4 h-4" /> Back to sign in
              </Link>
            </div>
          ) : (
            <>
              <h2 className="font-heading text-2xl font-bold text-[#1E2A45] mb-1">Forgot password?</h2>
              <p className="text-sm text-gray-500 mb-6">
                Enter the email for your account and we&apos;ll send you a link to reset your password.
              </p>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Email</label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      type="email"
                      value={email}
                      onChange={(e: any) => setEmail(e?.target?.value ?? '')}
                      className="w-full pl-10 pr-4 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 focus:border-[#1E2A45]/30"
                      placeholder="Enter your email"
                      required
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 bg-[#1E2A45] text-white rounded-lg font-medium text-sm hover:bg-[#2a3a5a] disabled:opacity-50 transition-colors"
                >
                  {loading ? 'Sending...' : 'Send Reset Link'}
                </button>
              </form>
              <div className="mt-5 pt-4 border-t border-gray-100 text-center">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-2 text-xs font-medium text-gray-500 hover:text-[#1E2A45]"
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> Back to sign in
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
