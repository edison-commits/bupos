import type { Metadata } from 'next';
import { CustomerSignupForm } from './customer-signup-form';

export const metadata: Metadata = {
  title: 'Customer Signup',
  description: 'Save your sizes and style preferences for faster checkout.',
  alternates: { canonical: '/customer-signup' },
};

export const dynamic = 'force-dynamic';

export default async function CustomerSignupPage() {
  let storeName = 'Basic Uniform';
  try {
    const { publicStoreOrgId } = await import('@/lib/auth/live-store');
    const orgId = await publicStoreOrgId();
    if (orgId) {
      const { readCustomerDisplayBranding } = await import('@/lib/persistence/store');
      storeName = (await readCustomerDisplayBranding(orgId)).displayName;
    }
  } catch {
    // Keep the public signup page available even if store branding is temporarily unavailable.
  }

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-white">
      <div className="mx-auto w-full max-w-xl">
        <div className="mb-6 text-center">
          <p className="text-sm font-semibold uppercase tracking-[0.3em] text-teal-300">{storeName}</p>
          <h1 className="mt-3 text-3xl font-black">Save your sizes</h1>
          <p className="mt-2 text-sm text-slate-300">
            Share your fit and style preferences so checkout is faster next time.
          </p>
        </div>
        <CustomerSignupForm />
      </div>
    </main>
  );
}
