import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { installWalletMock } from "./walletMock";

const RECIPIENT = "HucM83aqVvwLepmKHpjtmtPY8HRcVNcfPK4Zmn1xPZwG";

function resetWithdrawRateLimit() {
  try {
    const keys = execFileSync(
      "docker",
      ["exec", "zkpool-redis", "redis-cli", "--raw", "KEYS", "rate:withdraw:*"],
      { encoding: "utf8" },
    )
      .split(/\r?\n/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (keys.length > 0) {
      execFileSync("docker", ["exec", "zkpool-redis", "redis-cli", "DEL", ...keys]);
    }
  } catch {
    // Ignore if redis container is remote or unavailable.
  }
}

async function waitForCommitmentIndexed(
  request: import("@playwright/test").APIRequestContext,
  commitment: string,
) {
  await expect
    .poll(
      async () => {
        const resp = await request.get("/api/commitments");
        if (!resp.ok()) return false;
        const data = (await resp.json()) as { commitments: Array<{ commitment: string }> };
        return data.commitments.some((c) => c.commitment === commitment);
      },
      { timeout: 60_000, intervals: [1000] },
    )
    .toBe(true);
}

test.describe("zkpool-solana web E2E", () => {
  test.beforeEach(() => {
    resetWithdrawRateLimit();
  });

  test("single deposit and withdraw flow", async ({ page, request }) => {
    const pubkey = await installWalletMock(page);

    await page.goto("/");
    await expect(page.locator(".wallet .addr")).toHaveText(
      `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`,
    );

    // 1. Single deposit
    await page.locator("#amount").fill("0.005");
    await page.locator(".deposit-form button.primary").click();

    await expect(page.locator(".deposit-form .result h3")).toHaveText("✅ Deposit submitted");
    await page.getByRole("button", { name: "Copy all notes as JSON" }).click();
    await expect(page.locator(".deposit-form .copied")).toHaveText("Copied!");

    const noteRaw = await page.evaluate(() => navigator.clipboard.readText());
    const note = JSON.parse(noteRaw) as { commitment: string; amount: string };
    expect(note.commitment).toHaveLength(64);

    // 2. Wait for indexer
    await waitForCommitmentIndexed(request, note.commitment);

    // 3. Withdraw
    await page.locator("nav.tabs").getByRole("button", { name: "Withdraw" }).click();
    await page.locator("#note").fill(noteRaw);
    await page.locator("#recipient").fill(RECIPIENT);
    await page.locator(".withdraw-form button.primary").click();

    await expect(page.locator(".withdraw-form .result h3")).toHaveText("✅ Withdrawal submitted");
    await expect(page.locator(".withdraw-form .result")).toContainText(RECIPIENT);
    await expect(page.locator(".withdraw-form .result")).toContainText("5000000");
  });

  test("3-way split deposit and sequential withdrawals", async ({ page, request }) => {
    const pubkey = await installWalletMock(page);

    await page.goto("/");
    await expect(page.locator(".wallet .addr")).toHaveText(
      `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`,
    );

    // 1. Split deposit
    await page.locator('input[type="radio"][value="split"]').check();
    await page.locator("#split-0").fill("0.004");
    await page.locator("#split-1").fill("0.003");
    await page.locator("#split-2").fill("0.003");
    await page.locator(".deposit-form button.primary").click();

    await expect(page.locator(".deposit-form .result h3")).toHaveText("✅ Deposit submitted");
    await expect(page.locator(".deposit-form .note-entry")).toHaveCount(3);

    await page.getByRole("button", { name: "Copy all notes as JSON" }).click();
    const notesRaw = await page.evaluate(() => navigator.clipboard.readText());
    const notes = JSON.parse(notesRaw) as Array<{ commitment: string; note_index: number }>;
    expect(notes).toHaveLength(3);

    // 2. Wait for all 3 commitments to be indexed
    for (const n of notes) {
      await waitForCommitmentIndexed(request, n.commitment);
    }

    // 3. Withdraw each note sequentially
    const expectedLamports = ["4000000", "3000000", "3000000"];
    for (let i = 0; i < notes.length; i++) {
      await page.locator("nav.tabs").getByRole("button", { name: "Withdraw" }).click();
      await page.locator("#note").fill(JSON.stringify(notes[i]));
      await page.locator("#recipient").fill(RECIPIENT);
      await page.locator(".withdraw-form button.primary").click();

      await expect(page.locator(".withdraw-form .result h3")).toHaveText("✅ Withdrawal submitted");
      await expect(page.locator(".withdraw-form .result")).toContainText(expectedLamports[i]);

      if (i < notes.length - 1) {
        await page.reload();
        await expect(page.locator(".wallet .addr")).toHaveText(
          `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`,
        );
      }
    }
  });
});
