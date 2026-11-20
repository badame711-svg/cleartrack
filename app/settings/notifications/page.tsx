'use client';

// Notification settings — Phase 2B §5.3. Each user controls ONLY their own
// delivery mode (immediate vs hourly digest). Per-candidate mutes are managed
// from each candidate's Conversation header.

import React, { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import { Bell, Clock, Zap } from 'lucide-react';
import { toast } from 'sonner';

export default function NotificationSettingsPage() {
  const { data: session, status } = useSession() || {};
  const router = useRouter();
  const [mode, setMode] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (status === 'unauthenticated') router.replace('/login');
  }, [status, router]);

  useEffect(() => {
    if (status !== 'authenticated') return;
    fetch('/api/me/preferences')
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => setMode(d?.notificationMode || 'immediate'))
      .catch(() => setMode('immediate'));
  }, [status]);

  const save = async (next: string) => {
    if (saving || next === mode) return;
    setSaving(true);
    const prev = mode;
    setMode(next);
    try {
      const res = await fetch('/api/me/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notificationMode: next }),
      });
      if (!res.ok) throw new Error();
      toast.success(next === 'hourly_digest' ? 'Switched to hourly digest' : 'Switched to immediate notifications');
    } catch {
      setMode(prev);
      toast.error('Could not save preference');
    } finally {
      setSaving(false);
    }
  };

  const options = [
    {
      value: 'immediate',
      icon: Zap,
      title: 'Immediate',
      desc: 'Get an email shortly after each new update on your candidates. Rapid updates are batched into one email.',
    },
    {
      value: 'hourly_digest',
      icon: Clock,
      title: 'Hourly digest',
      desc: 'Get at most one rollup email per hour summarizing new updates across your candidates. @mentions still arrive immediately.',
    },
  ];

  return (
    <AppLayout>
      <div className="max-w-2xl">
        <div className="flex items-center gap-2 mb-1">
          <Bell className="w-5 h-5 text-[#1E2A45]" />
          <h1 className="font-heading text-xl font-bold text-[#1E2A45]">Notification Settings</h1>
        </div>
        <p className="text-sm text-gray-500 mb-6">Choose how you receive email notifications for candidate activity.</p>

        <div className="space-y-3">
          {options.map(opt => {
            const active = mode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={mode === null || saving}
                onClick={() => save(opt.value)}
                className={`w-full text-left flex items-start gap-3 p-4 rounded-xl border transition-all ${
                  active ? 'border-[#1E2A45] bg-[#1E2A45]/5 shadow-sm' : 'border-gray-200 bg-white hover:border-gray-300'
                } ${mode === null ? 'opacity-50' : ''}`}
              >
                <span className={`mt-0.5 w-4 h-4 rounded-full border flex-shrink-0 flex items-center justify-center ${active ? 'border-[#1E2A45]' : 'border-gray-300'}`}>
                  {active && <span className="w-2 h-2 rounded-full bg-[#1E2A45]" />}
                </span>
                <span className="flex-1">
                  <span className="flex items-center gap-2">
                    <opt.icon className="w-4 h-4 text-[#1E2A45]" />
                    <span className="font-heading text-sm font-semibold text-[#1E2A45]">{opt.title}</span>
                  </span>
                  <span className="block text-[13px] text-gray-500 mt-1">{opt.desc}</span>
                </span>
              </button>
            );
          })}
        </div>

        <p className="text-xs text-gray-400 mt-6">
          You can also mute emails for an individual candidate from the Activity section on that candidate's page.
        </p>
      </div>
    </AppLayout>
  );
}
