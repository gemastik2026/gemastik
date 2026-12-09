import AxeBuilder from "@axe-core/playwright";
import { expect, test as base, type Page } from "@playwright/test";
import {
  login,
  platformE2EEnabled,
  withPlatformFixture,
  createKnowledgeLifecycleControl,
  type KnowledgeLifecycleControl,
} from "./helpers/platform-fixture";

type KnowledgeFixtures = {
  knowledge: KnowledgeLifecycleControl;
};

const test = base.extend<KnowledgeFixtures>({
  knowledge: async ({}, use) => {
    await withPlatformFixture(async (fixture) => {
      await use(createKnowledgeLifecycleControl(fixture));
    });
  },
});

async function expectAccessible(page: Page) {
  const scan = await new AxeBuilder({ page }).analyze();
  expect(
    scan.violations.filter(({ impact }) => impact === "serious" || impact === "critical"),
  ).toEqual([]);
}

test.describe("knowledge inline editing", () => {
  test.skip(
    !platformE2EEnabled(),
    "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true",
  );

  test("the workspace knowledge collection has no owner filter or selector", async ({
    page,
    knowledge,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    const seeded = await knowledge.seedEditableSource("text", "Dokumen Filter Pemilik", "# Awal\n");
    await login(page, seeded.email);
    await page.goto(seeded.detailUrl.replace(/\/knowledge\/[0-9a-f-]{36}$/, "/knowledge"));
    await expect(page.getByLabel("Pemilik")).toHaveCount(0);
  });

  for (const source of [
    { kind: "file", title: "Dokumen File" },
    { kind: "text", title: "Dokumen Teks" },
    { kind: "web", title: "Dokumen Web" },
  ] as const) {
    test(`${source.kind} can be opened, edited, saved, and activated`, async ({
      page,
      knowledge,
    }) => {
      const seeded = await knowledge.seedEditableSource(
        source.kind,
        source.title,
        "# Versi lama\n",
      );
      await login(page, seeded.email);
      await page.goto(seeded.detailUrl);

      await expect(page.getByLabel("Judul Knowledge")).toHaveValue(source.title);
      await expect(page.getByLabel("Markdown Knowledge")).toHaveValue("# Versi lama\n");
      await page.getByLabel("Markdown Knowledge").fill("# Versi terbaru\n");
      await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();

      await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
      await expect.poll(() => knowledge.readServingText(seeded.sourceId)).toBe("# Versi lama\n");
      await knowledge.completeLatestIndex(seeded.sourceId);
      await expect(page.getByText("Siap")).toBeVisible();
      await expect.poll(() => knowledge.readServingText(seeded.sourceId)).toBe("# Versi terbaru\n");
    });
  }

  test("concurrent stale save shows a conflict and both choices preserve the draft", async ({
    page,
    knowledge,
    browser,
  }) => {
    const seeded = await knowledge.seedEditableSource("text", "Dokumen Konflik", "# Awal\n");
    await login(page, seeded.email);
    const contextB = await browser.newContext();
    const pageB = await contextB.newPage();
    await login(pageB, seeded.email);

    await page.goto(seeded.detailUrl);
    await pageB.goto(seeded.detailUrl);
    await expect(page.getByLabel("Markdown Knowledge")).toHaveValue("# Awal\n");
    await expect(pageB.getByLabel("Markdown Knowledge")).toHaveValue("# Awal\n");

    await page.getByLabel("Markdown Knowledge").fill("# Versi A\n");
    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
    await knowledge.completeLatestIndex(seeded.sourceId);
    await expect(page.getByText("Siap")).toBeVisible();

    await pageB.getByLabel("Markdown Knowledge").fill("# Versi B\n");
    await pageB.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(pageB.getByText("Konten berubah di sesi lain")).toBeVisible();
    await expect(pageB.getByLabel("Markdown Knowledge")).toHaveValue("# Versi B\n");

    await pageB.getByRole("button", { name: "Muat versi terbaru" }).click();
    await expect(pageB.getByLabel("Markdown Knowledge")).toHaveValue("# Versi A\n");

    await pageB.getByLabel("Markdown Knowledge").fill("# Versi B (timpa)\n");
    await pageB.getByRole("button", { name: "Timpa dengan perubahan saya" }).click();
    await pageB.getByRole("button", { name: "Timpa sekarang" }).click();
    await expect(pageB.getByText(/Mengindeks versi \d+/)).toBeVisible();
    await knowledge.completeLatestIndex(seeded.sourceId);
    await expect.poll(() => knowledge.readServingText(seeded.sourceId)).toBe("# Versi B (timpa)\n");

    await contextB.close();
  });

  test("a paused index never activates even after a newer save completes", async ({
    page,
    knowledge,
  }) => {
    const seeded = await knowledge.seedEditableSource("text", "Dokumen N+1", "# Asli\n");
    await login(page, seeded.email);
    await page.goto(seeded.detailUrl);

    await page.getByLabel("Markdown Knowledge").fill("# Revisi N\n");
    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
    const revisionN = (await knowledge.readPointers(seeded.sourceId)).latestRevisionId;
    const jobN = await knowledge.latestIndexJobId(seeded.sourceId);
    await knowledge.pauseIndex(jobN);

    await page.getByLabel("Markdown Knowledge").fill("# Revisi N+1\n");
    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
    await knowledge.completeLatestIndex(seeded.sourceId);

    const pointers = await knowledge.readPointers(seeded.sourceId);
    expect(pointers.activeRevisionId).not.toBe(revisionN);
    expect(pointers.latestRevisionId).not.toBe(revisionN);
  });

  test("a failed index surfaces retry copy and an unchanged re-save activates", async ({
    page,
    knowledge,
  }) => {
    const seeded = await knowledge.seedEditableSource("text", "Dokumen Retry", "# Lama\n");
    await login(page, seeded.email);
    await page.goto(seeded.detailUrl);

    await page.getByLabel("Markdown Knowledge").fill("# Baru gagal\n");
    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();

    const job = await knowledge.latestIndexJobId(seeded.sourceId);
    await knowledge.failIndex(job, "PIPELINE_FAILED");
    await expect(page.getByText("Gagal indeks — simpan lagi untuk mencoba kembali")).toBeVisible();

    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
    await knowledge.completeLatestIndex(seeded.sourceId);
    await expect(page.getByText("Siap")).toBeVisible();
    await expect.poll(() => knowledge.readServingText(seeded.sourceId)).toBe("# Baru gagal\n");
  });

  test("typing while a save is in flight is preserved and marked unsaved", async ({
    page,
    knowledge,
  }) => {
    const seeded = await knowledge.seedEditableSource("text", "Dokumen Ketik", "# Awal\n");
    await login(page, seeded.email);
    await page.goto(seeded.detailUrl);
    await expect(page.getByLabel("Markdown Knowledge")).toHaveValue("# Awal\n");

    await page.getByLabel("Markdown Knowledge").fill("# Simpan\n");
    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await page.getByLabel("Markdown Knowledge").fill("# Simpan + ketikan\n");
    await expect(page.getByText("Belum disimpan")).toBeVisible();
    await expect(page.getByLabel("Markdown Knowledge")).toHaveValue("# Simpan + ketikan\n");
  });

  test("dirty internal navigation warns, cancel keeps content, save then navigates cleanly", async ({
    page,
    knowledge,
  }) => {
    const seeded = await knowledge.seedEditableSource("text", "Dokumen Navigasi", "# Awal\n");
    await login(page, seeded.email);
    await page.goto(seeded.detailUrl);

    await page.getByLabel("Markdown Knowledge").fill("# Belum disimpan\n");
    let dialogs = 0;
    page.on("dialog", async (dialog) => {
      dialogs += 1;
      await dialog.dismiss();
    });
    await page
      .getByRole("link", { name: /Sumber pengetahuan/i })
      .first()
      .click();
    await expect(page.getByLabel("Markdown Knowledge")).toHaveValue("# Belum disimpan\n");
    expect(dialogs).toBeGreaterThan(0);

    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
    await knowledge.completeLatestIndex(seeded.sourceId);
    await expect(page.getByText("Siap")).toBeVisible();
  });

  test("deleting during indexing removes the source, blocks activation, and retires the serving mapping", async ({
    page,
    knowledge,
  }) => {
    const seeded = await knowledge.seedEditableSource("text", "Dokumen Hapus", "# Awal\n");
    await login(page, seeded.email);
    await page.goto(seeded.detailUrl);

    // Materialize a serving mapping for revision 1 (like the worker would after
    // the first index), then prove it exists before deleting anything.
    await knowledge.completeLatestIndex(seeded.sourceId);
    const servingBefore = (await knowledge.readMappingStates(seeded.sourceId)).filter(
      (row) => row.state === "serving",
    );
    expect(servingBefore.length).toBeGreaterThan(0);
    const activeBefore = await knowledge.readPointers(seeded.sourceId);

    // Edit + save creates a new indexing job.
    await page.getByLabel("Markdown Knowledge").fill("# Akan dihapus\n");
    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
    const newJobId = await knowledge.latestIndexJobId(seeded.sourceId);

    // Delete during indexing: source leaves the active collection and the new
    // job can no longer activate (the source is inactive; the RPC finalizes the
    // superseded job and returns without moving the active pointer).
    await page.getByRole("button", { name: "Hapus item" }).first().click();
    await page.getByRole("button", { name: "Hapus item" }).click();
    await expect(page).toHaveURL(/\/knowledge$/);
    await expect(page.getByText("Dokumen Hapus", { exact: true })).toHaveCount(0);

    await expect(async () => {
      await knowledge.completeIndex(newJobId);
    }).rejects.toThrow();
    const afterBlocked = await knowledge.readPointers(seeded.sourceId);
    expect(afterBlocked.activeRevisionId).toBe(activeBefore.activeRevisionId);

    // Simulate the worker's async mapping deletion, then assert serving goes to 0.
    await knowledge.awaitMappingDeletion(seeded.sourceId);
    await expect
      .poll(async () => {
        const states = await knowledge.readMappingStates(seeded.sourceId);
        return states.filter((row) => row.state === "serving").length;
      })
      .toBe(0);
  });

  test("re-uploading the same title creates a distinct source and leaves pointers alone", async ({
    page,
    knowledge,
  }) => {
    const seeded = await knowledge.seedEditableSource("text", "Dokumen Duplikat", "# Satu\n");
    await login(page, seeded.email);
    await page.goto(seeded.detailUrl);

    await page.getByLabel("Markdown Knowledge").fill("# Satu versi baru\n");
    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
    await knowledge.completeLatestIndex(seeded.sourceId);
    const afterEdit = await knowledge.readPointers(seeded.sourceId);

    const second = await knowledge.seedEditableSource("text", "Dokumen Duplikat", "# Dua\n");
    expect(second.sourceId).not.toBe(seeded.sourceId);
    expect(await knowledge.readPointers(seeded.sourceId)).toEqual(afterEdit);
  });

  test("the detail surface has no replacement/reparse/reset/manual-index controls and stays accessible", async ({
    page,
    knowledge,
  }) => {
    const seeded = await knowledge.seedEditableSource("text", "Dokumen Aksesibilitas", "# Awal\n");
    await login(page, seeded.email);
    await page.goto(seeded.detailUrl);

    await expect(page.getByLabel("Judul Knowledge")).toHaveValue("Dokumen Aksesibilitas");
    for (const label of ["Ganti file", "Parsing ulang", "Reset ke hasil parser", "Indeks ulang"]) {
      await expect(page.getByRole("button", { name: label })).toHaveCount(0);
    }

    await page.getByLabel("Judul Knowledge").focus();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Markdown Knowledge")).toBeFocused();

    await page.getByLabel("Markdown Knowledge").fill("# Sunting\n");
    await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
    await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
    await knowledge.completeLatestIndex(seeded.sourceId);
    await expect(page.getByText("Siap")).toBeVisible();

    await expectAccessible(page);
  });

  test("the delete dialog is keyboard reachable and mobile places metadata after the editor", async ({
    page,
    knowledge,
  }, testInfo) => {
    const seeded = await knowledge.seedEditableSource("text", "Dokumen Dialog", "# Awal\n");
    await login(page, seeded.email);
    await page.goto(seeded.detailUrl);

    const deleteButton = page.getByRole("button", { name: "Hapus item" }).first();
    await deleteButton.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.keyboard.press("Escape");

    if (testInfo.project.name === "mobile-chromium") {
      const editorBox = await page.getByTestId("knowledge-main").boundingBox();
      const asideBox = await page.getByTestId("knowledge-aside").boundingBox();
      expect(editorBox).not.toBeNull();
      expect(asideBox).not.toBeNull();
      if (editorBox && asideBox) {
        expect(asideBox.y).toBeGreaterThanOrEqual(editorBox.y + editorBox.height / 2);
      }
    }
  });
});
