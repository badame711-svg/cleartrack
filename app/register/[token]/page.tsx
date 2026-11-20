'use client';
import React, { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { signIn } from 'next-auth/react';
import { User, Lock, Eye, EyeOff, CheckCircle, XCircle, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

export default function RegisterPage() {
  const params = useParams();
  const router = useRouter();
  const token = params?.token as string;

  const [status, setStatus] = useState<'loading' | 'valid' | 'invalid' | 'expired' | 'used'>('loading');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/register?token=${token}`)
      .then(async (res) => {
        if (res.ok) {
          const data = await res.json();
          setInviteEmail(data.email);
          setInviteRole(data.role);
          setStatus('valid');
        } else if (res.status === 410) {
          const data = await res.json();
          setStatus(data?.error?.includes('expired') ? 'expired' : 'used');
        } else {
          setStatus('invalid');
        }
      })
      .catch(() => setStatus('invalid'));
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }
    if (password.length < 8) {
      toast.error('Password must be at least 8 characters');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, name, password }),
      });
      if (res.ok) {
        setSuccess(true);
        toast.success('Account created successfully!');
        // Auto-login since account is immediately active
        setTimeout(async () => {
          await signIn('credentials', {
            email: inviteEmail,
            password,
            redirect: true,
            callbackUrl: '/dashboard',
          });
        }, 1500);
      } else {
        const data = await res.json();
        toast.error(data?.error || 'Registration failed');
      }
    } catch {
      toast.error('Registration failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: '#F4F2EE' }}>
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-3 mb-4">
            <img src="/cleartrack-logo.png" alt="ClearTrack logo" className="w-14 h-14 object-contain" />
          </div>
          <h1 className="font-heading text-3xl font-bold text-[#1E2A45] tracking-tight">ClearTrack</h1>
          <p className="text-gray-500 mt-1 text-sm">Complete Your Registration</p>
        </div>

        <div className="bg-white rounded-2xl p-8" style={{ boxShadow: 'var(--shadow-lg)' }}>
          {status === 'loading' && (
            <div className="flex flex-col items-center gap-3 py-8">
              <Loader2 className="w-8 h-8 text-[#1E2A45] animate-spin" />
              <p className="text-gray-500 text-sm">Validating invitation...</p>
            </div>
          )}

          {status === 'invalid' && (
            <div className="text-center py-8">
              <XCircle className="w-12 h-12 text-red-500 mx-auto mb-3" />
              <h2 className="font-heading text-lg font-semibold mb-2">Invalid Invitation</h2>
              <p className="text-gray-500 text-sm">This invitation link is not valid. Please contact your administrator.</p>
            </div>
          )}

          {status === 'expired' && (
            <div className="text-center py-8">
              <XCircle className="w-12 h-12 text-amber-500 mx-auto mb-3" />
              <h2 className="font-heading text-lg font-semibold mb-2">Invitation Expired</h2>
              <p className="text-gray-500 text-sm">This invitation has expired. Please ask your administrator to send a new one.</p>
            </div>
          )}

          {status === 'used' && (
            <div className="text-center py-8">
              <CheckCircle className="w-12 h-12 text-green-500 mx-auto mb-3" />
              <h2 className="font-heading text-lg font-semibold mb-2">Already Registered</h2>
              <p className="text-gray-500 text-sm mb-4">This invitation has already been used.</p>
              <button
                onClick={() => router.push('/login')}
                className="text-sm text-[#1E2A45] hover:underline"
              >
                Go to Login
              </button>
            </div>
          )}

          {status === 'valid' && !success && (
            <>
              <div className="bg-blue-50 border border-blue-100 rounded-lg p-3 mb-6">
                <p className="text-sm text-blue-800">
                  You&apos;re registering as <strong className="capitalize">{inviteRole}</strong> with email <strong>{inviteEmail}</strong>
                </p>
              </div>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Full Name</label>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full pl-10 pr-4 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 focus:border-[#1E2A45]/30"
                      placeholder="Enter your full name"
                      required
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Password</label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full pl-10 pr-10 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 focus:border-[#1E2A45]/30"
                      placeholder="Min. 8 characters"
                      required
                      minLength={8}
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
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Confirm Password</label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full pl-10 pr-4 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 focus:border-[#1E2A45]/30"
                      placeholder="Re-enter your password"
                      required
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 bg-[#1E2A45] text-white rounded-lg font-medium text-sm hover:bg-[#2a3a5a] disabled:opacity-50 transition-colors"
                >
                  {submitting ? 'Creating Account...' : 'Create Account'}
                </button>
              </form>
            </>
          )}

          {success && (
            <div className="text-center py-8">
              <CheckCircle className="w-12 h-12 text-green-500 mx-auto mb-3" />
              <h2 className="font-heading text-lg font-semibold mb-2">Account Created!</h2>
              <p className="text-gray-500 text-sm">Signing you in automatically...</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
