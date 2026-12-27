import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ChangePasswordForm } from "@/components/auth/change-password-form";
import { PageShell } from "@/components/ui/page-shell";
import { getAdminSession } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Change password" };

export default async function AccountPage() {
  const session = await getAdminSession();
  if (!session) redirect("/login");
  const email = session.employee.email ?? "";

  return (
    <PageShell
      eyebrow="Your account"
      title="Change password"
      description={`${email ? `You sign in as ${email}. ` : ""}Changing your password signs you out everywhere, including at the register. Your PIN stays the same.`}
    >
      <section className="card px-5 py-5">
        <ChangePasswordForm email={email} />
      </section>
    </PageShell>
  );
}
