import RegisterShell from '@/components/register/register-shell';

/**
 * Storage-probe lab (WEB-4, card t_6c73cab6) — the forced-unavailable fixture.
 *
 * ADR-0002 rule 1 demands the degraded banner be proven, not assumed; on a
 * healthy browser nothing is broken, so this page renders the real shell
 * with `probeForce`, deterministically producing the degraded state the
 * operator would see on a private-mode / evicted-storage kiosk. The E2E
 * asserts the banner here; the production shell runs the same components
 * with real checks (`register-shell.tsx` + `storage-probe.tsx`).
 */
export default function StorageLabPage() {
  return (
    <RegisterShell
      sessionKey="lab-fixture"
      probeForce
      contextLine="Storage probe lab — forced-unavailable fixture"
    >
      <section className="bp-landing__panel" style={{ maxWidth: '40rem' }} data-testid="storage-lab-note">
        <h2 className="bp-landing__panel-title">Storage probe — forced unavailable</h2>
        <p className="bp-landing__panel-sub">
          This lab renders the register&apos;s session-open storage probe (ADR-0002 rules 1 and 5) with every check
          forced into its unavailable branch, so the operator-visible degraded banner can be verified without
          breaking a real browser profile. The production shell runs the same components against the real IndexedDB
          database and the real <code>navigator.storage</code> API — banner above, machine-readable probe state in
          the hidden <code>storage-probe-state</code> tag.
        </p>
      </section>
    </RegisterShell>
  );
}
