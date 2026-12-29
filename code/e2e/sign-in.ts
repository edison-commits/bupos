import type { Page } from "@playwright/test";

/**
 * Opens the sign-in page and sends the form once its scripts are running.
 * Clicked earlier, the form posts without them and the page only reloads,
 * which on a slow first compile failed whichever test signed in first.
 */
export async function submitSignIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    // React adds this key to an element when it attaches its handlers.
    return form !== null && Object.keys(form).some((key) => key.startsWith("__reactProps"));
  });
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
}
