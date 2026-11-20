'use client';
import React, { useState } from 'react';
import { signIn } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Mail, Lock, Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const result = await signIn('credentials', {
        email,
        password,
        redirect: false,
      });
      if (result?.error) {
        toast.error(result.error === 'RATE_LIMITED'
          ? 'Too many attempts. Please try again later.'
          : 'Invalid credentials');
        setLoading(false);
      } else {
        // Keep the button disabled while navigation is in flight. Re-enabling
        // it here previously let users submit a second, genuine sign-in
        // (producing a second audit row) if the redirect was slow.
        router.replace('/dashboard');
      }
    } catch {
      toast.error('Login failed');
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
      {/* Soft white wash for small screens so the card stays legible over the photo */}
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
          <h2 className="font-heading text-2xl font-bold text-[#1E2A45] mb-1">Welcome back</h2>
          <p className="text-sm text-gray-500 mb-6">Sign in to access your recruiting dashboard.</p>
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Email or Username</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  type="text"
                  value={email}
                  onChange={(e: any) => setEmail(e?.target?.value ?? '')}
                  className="w-full pl-10 pr-4 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 focus:border-[#1E2A45]/30"
                  placeholder="Enter your email or username"
                  required
                />
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-sm font-medium text-gray-700">Password</label>
                <Link href="/forgot-password" className="text-xs font-medium text-[#1E2A45] hover:underline">
                  Forgot password?
                </Link>
              </div>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e: any) => setPassword(e?.target?.value ?? '')}
                  className="w-full pl-10 pr-10 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 focus:border-[#1E2A45]/30"
                  placeholder="Enter your password"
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
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 bg-[#1E2A45] text-white rounded-lg font-medium text-sm hover:bg-[#2a3a5a] disabled:opacity-50 transition-colors"
            >
              {loading ? 'Please wait...' : 'Sign In'}
            </button>
          </form>
          <div className="mt-5 pt-4 border-t border-gray-100 text-center">
            <p className="text-xs text-gray-400">
              Need an account? Contact your administrator for an invitation.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
