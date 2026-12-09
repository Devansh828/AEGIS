import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { Shield, Loader2, XCircle, ArrowLeft } from 'lucide-react';

import { useAuth } from '../contexts/AuthContext';
import BrandLogo from '../components/BrandLogo';
import { ThemeToggle, SkipLink } from '../components/ui';

export default function AuthCallback() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { setToken } = useAuth();
  const tokenParam = searchParams.get('token');
  const queryError = searchParams.get('error') || searchParams.get('error_description');
  const verifiedTokenRef = useRef<{ token: string; promise: Promise<void> } | null>(null);
  const initialError = !tokenParam && (typeof window === 'undefined' || !localStorage.getItem('aegis_token'))
    ? (queryError || 'No authentication token received.')
    : null;
  const [error, setError] = useState<string | null>(initialError);

  useEffect(() => {
    let timerId: ReturnType<typeof setTimeout> | undefined;
    let active = true;

    if (tokenParam) {
      if (verifiedTokenRef.current?.token !== tokenParam) {
        verifiedTokenRef.current = {
          token: tokenParam,
          promise: setToken(tokenParam),
        };
      }
      verifiedTokenRef.current.promise
        .then(() => {
          if (active) navigate('/dashboard', { replace: true });
        })
        .catch((err) => {
          console.error('[AuthCallback] token verification error:', err);
          if (!active) return;
          setError('Failed to verify session token.');
          timerId = setTimeout(() => navigate('/auth', { replace: true }), 3000);
        });
      return () => {
        active = false;
        if (timerId) clearTimeout(timerId);
      };
    }

    if (queryError) {
      timerId = setTimeout(() => navigate('/auth', { replace: true }), 3000);
      return () => {
        active = false;
        if (timerId) clearTimeout(timerId);
      };
    }

    const existingToken = typeof window !== 'undefined' ? localStorage.getItem('aegis_token') : null;
    if (existingToken) {
      navigate('/dashboard', { replace: true });
      return () => {
        active = false;
      };
    }

    timerId = setTimeout(() => navigate('/auth', { replace: true }), 2500);
    return () => {
      active = false;
      if (timerId) clearTimeout(timerId);
    };
  }, [navigate, tokenParam, queryError, setToken]);

  return (
    <div className="relative flex min-h-screen flex-col bg-canvas">
      <SkipLink />
      <div className="aegis-statusbar">
        <div className="aegis-container aegis-statusbar-inner">
          <span className="flex items-center gap-2">
            <span className="aegis-live-dot" aria-hidden="true" />
            <span className="text-[12px] font-medium text-ink">Completing Authentication</span>
          </span>
          <div className="flex items-center gap-4 text-[12px] text-muted">
            <ThemeToggle />
          </div>
        </div>
      </div>

      <header className="border-b border-line bg-paper py-4">
        <div className="aegis-container flex items-center justify-between">
          <BrandLogo to="/" size="sm" subtitle="Operator console" />
          <Link
            to="/auth"
            className="flex min-h-10 items-center gap-1.5 text-[13px] text-muted hover:text-ink transition-colors"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Back to sign in</span>
          </Link>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="aegis-container flex flex-1 items-center justify-center py-12 outline-none"
      >
        <div className="w-full max-w-[420px] rounded-2xl border border-line bg-paper p-8 shadow-sm text-center">
          {error ? (
            <div className="space-y-4" role="alert">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-critical/10 text-critical">
                <XCircle size={28} aria-hidden="true" />
              </div>
              <h1 className="text-[18px] font-semibold text-ink">Authentication Failed</h1>
              <p className="text-[13px] text-muted leading-relaxed">{error}</p>
              <p className="text-[12px] text-muted">Redirecting you back to sign in…</p>
              <Link
                to="/auth"
                className="inline-block mt-2 text-[13px] font-medium text-forest hover:underline"
              >
                Return to sign in now
              </Link>
            </div>
          ) : (
            <div className="space-y-4" role="status" aria-live="polite">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-forest/10 text-forest">
                <Loader2 size={28} className="animate-spin" aria-hidden="true" />
              </div>
              <h1 className="text-[18px] font-semibold text-ink">Establishing Secure Session</h1>
              <p className="text-[13px] text-muted leading-relaxed">
                Verifying your credentials and preparing your security workspace…
              </p>
              <div className="flex items-center justify-center gap-2 text-[12px] text-muted pt-2">
                <Shield size={14} className="text-forest" aria-hidden="true" />
                <span>Encrypted with AEGIS Auth</span>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
