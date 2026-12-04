'use client';

import { useEffect } from 'react';
import { safeErr } from '@/lib/logging/safe-err';

export default function RegisterError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  // R42-G: log via safeErr so PG DETAIL / stack frames can't leak. The
  // user-facing text is already generic — kept that way.
  useEffect(() => {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'client_error_boundary',
        section: 'register-root',
        digest: error.digest,
        error: safeErr(error),
      }),
    );
  }, [error]);

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'var(--color-background-body)',
      color: 'var(--color-text-primary)',
      padding: '2rem',
    }}>
      <div style={{ textAlign: 'center', maxWidth: '28rem' }}>
        <div style={{ fontSize: '3rem', marginBottom: '1rem' }}>🔌</div>
        <h1 style={{ fontSize: '1.25rem', marginBottom: '0.5rem' }}>
          Register Error
        </h1>
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: '1.5rem', fontSize: '0.875rem' }}>
          The register encountered an error. Please try again.
        </p>
        <button
          onClick={reset}
          style={{
            padding: '0.75rem 1.5rem',
            borderRadius: '0.75rem',
            border: 'none',
            background: 'var(--bp-brand)',
            color: 'var(--color-on-accent)',
            fontSize: '1rem',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Restart Register
        </button>
      </div>
    </div>
  );
}
