import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { resolveHostLayout, validateInstallationId } from "./host-layout.ts";

void test("layout host memisahkan instalasi, arsip laporan, TLS, dan runtime", () => {
  const home = path.resolve("/home/faishal");
  const runtime = path.resolve("/run/user/1004");
  const layout = resolveHostLayout({
    home,
    uid: 1004,
    xdgRuntimeDir: runtime,
    xdgConfigHome: path.join(home, ".config"),
  });
  assert.equal(layout.installRoot, path.join(home, ".gemastik"));
  assert.equal(layout.bin, path.join(home, ".gemastik", "bin"));
  assert.equal(layout.state, path.join(home, ".gemastik", "state"));
  assert.equal(layout.queueFile, path.join(home, ".gemastik", "state", "preview", "queue.sqlite3"));
  assert.equal(layout.secrets.tls, path.join(home, ".gemastik", "secrets", "tls"));
  assert.equal(layout.runtimeRoot, path.join(runtime, "gemastik"));
  assert.equal(layout.runtimeSocket, path.join(runtime, "gemastik", "web.sock"));
  assert.equal(layout.systemdUser, path.join(home, ".config", "systemd", "user"));
  assert.equal(layout.laptopReportsRoot, path.join(home, ".gemastik-reports"));
  assert.equal(layout.laptopTls, path.join(home, ".gemastik-preview", "tls"));
  assert.equal(
    layout.installationInventoryFile("inst-1"),
    path.join(home, ".gemastik-reports", "inst-1", "installation-inventory.json"),
  );
  assert.equal(validateInstallationId("inst-1"), "inst-1");
  assert.throws(() => validateInstallationId("../luar"), /ID instalasi/);
});

void test("layout host menolak root yang bertumpang tindih atau path relatif", () => {
  assert.throws(() => resolveHostLayout({ home: "relatif" }), /absolut/);
  assert.throws(
    () =>
      resolveHostLayout({
        home: "/home/faishal",
        xdgConfigHome: "relatif",
      }),
    /absolut/,
  );
  const home = path.resolve("/home/faishal");
  assert.throws(
    () =>
      resolveHostLayout({
        home,
        xdgRuntimeDir: path.join(home, ".gemastik", "runtime"),
      }),
    /terpisah/,
  );
});

void test("layout host menerima cacheRoot kanonis model-storage tanpa mengubah default home", () => {
  const home = path.resolve("/home/faishal");
  const canonical = "/mnt/model-storage/gemastik-1004/cache";
  const layout = resolveHostLayout({
    home,
    uid: 1004,
    xdgRuntimeDir: path.resolve("/run/user/1004"),
    cacheRoot: canonical,
  });
  assert.equal(layout.cache, path.resolve(canonical));
  const defaultLayout = resolveHostLayout({
    home,
    uid: 1004,
    xdgRuntimeDir: path.resolve("/run/user/1004"),
  });
  assert.equal(defaultLayout.cache, path.join(home, ".gemastik", "cache"));
  assert.throws(
    () =>
      resolveHostLayout({
        home,
        uid: 1004,
        cacheRoot: "/mnt/model-storage/gemastik-9999/cache",
      }),
    /kanonis/,
  );
  assert.throws(
    () =>
      resolveHostLayout({
        home,
        uid: 1004,
        cacheRoot: "/mnt/model-storage/ci-cache",
      }),
    /kanonis/,
  );
  assert.throws(
    () =>
      resolveHostLayout({
        home,
        uid: 1004,
        cacheRoot: "/mnt/model-storage/research/cache",
      }),
    /kanonis/,
  );
  assert.throws(
    () =>
      resolveHostLayout({
        home,
        uid: 1004,
        cacheRoot: path.join(home, ".gemastik", "cache-lain"),
      }),
    /root instalasi/,
  );
});
