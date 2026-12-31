import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CliError } from "../error"
import { fakePqReleaseSigner, fakeRelease } from "../../test/fake-release"
import {
  canonical,
  RELEASE_PQ_TRUST,
  releaseClient,
  ReleaseNotFoundError,
  verifyManifest,
  verifyManifestSidecar,
} from "./signed"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true })
})
const scratch = () => {
  const root = mkdtempSync(join(tmpdir(), "azad-release-"))
  roots.push(root)
  return root
}
/** A fake release and a client of it. */
const served = (options?: Parameters<typeof fakeRelease>[1]) => {
  const fake = fakeRelease(scratch(), options)
  return {
    ...fake,
    client: releaseClient({
      origin: "https://releases.test",
      fetcher: fake.fetcher,
      trust: fake.trust,
      pqTrust: fake.pqTrust,
    }),
  }
}
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex")

test("the manifest production published verifies with the pinned key, and a changed one does not", () => {
  // Recorded from https://api.azad.pro/api/v3/releases/4.26.1/manifest.json,
  // signed by the app's release workflow: proves this canonical form and
  // verification match the signer's.
  const bytes = readFileSync(
    join(import.meta.dir, "../../test/fixtures/release-4.26.1-manifest.json")
  )
  expect(sha256(bytes)).toBe(
    "4c1a59f515df428ba03eb11609da944eda50a7aba221659891899522a375f1ac"
  )
  const manifest = verifyManifest(bytes)
  expect(manifest.version).toBe("4.26.1")
  expect(manifest.artifacts.updater.path).toBe("updater-4.26.1.tar.gz")
  const changed = JSON.parse(bytes.toString("utf8"))
  changed.artifacts.updater.sha256 = "0".repeat(64)
  expect(() =>
    verifyManifest(new TextEncoder().encode(JSON.stringify(changed)))
  ).toThrow("signature is invalid")
})

test("latest resolves through the pointer, and the updater unpacks privately after its digest matches", async () => {
  const { client, requested } = served()
  const release = await client.release("latest")
  expect(release.manifest.version).toBe("5.30.0")
  const directory = join(scratch(), "launcher")
  const entry = await client.updater(release.manifest, directory)
  expect(entry).toBe(join(directory, "payload", "updater", "updater.js"))
  expect(readFileSync(entry, "utf8")).toBe("// the updater\n")
  expect(statSync(directory).mode & 0o777).toBe(0o700)
  // The archive itself is not kept.
  expect(existsSync(join(directory, "updater-5.30.0.tar.gz"))).toBe(false)
  expect(requested).toEqual([
    "/api/v3/releases/latest.json",
    "/api/v3/releases/5.30.0/manifest.json",
    "/api/v3/releases/5.30.0/manifest.json.pqsig",
    "/api/v3/releases/5.30.0/updater-5.30.0.tar.gz",
  ])
  expect(release.sidecar.byteLength).toBeGreaterThan(0)
})

test("an exact version reads its manifest and post-quantum sidecar without the pointer", async () => {
  const { client, requested } = served()
  const release = await client.release("5.30.0")
  expect(release.manifest.version).toBe("5.30.0")
  expect(release.sidecar.byteLength).toBeGreaterThan(0)
  expect(requested).toEqual([
    "/api/v3/releases/5.30.0/manifest.json",
    "/api/v3/releases/5.30.0/manifest.json.pqsig",
  ])
  await expect(client.release("v4.30")).rejects.toThrow("exact x.y.z")
})

test("canonical orders object keys by UTF-8 code points regardless of locale", () => {
  // In UTF-8 / Unicode code point order: "B" (0x42) < "_" (0x5f) < "a" (0x61) < "é" (0xc3 0xa9).
  expect(canonical({ a: 1, B: 2, _: 3, é: 4, A: 5 })).toBe(
    '{"A":5,"B":2,"_":3,"a":1,"é":4}'
  )
})

test("verifyManifestSidecar requires both ML-DSA-65 and P-384 over exact manifest bytes and supports key rotation", () => {
  const first = fakePqReleaseSigner("pq-key-1")
  const second = fakePqReleaseSigner("pq-key-2")
  const trust = [first.publicKey, second.publicKey] as const
  const manifest = new TextEncoder().encode('{"version":"5.30.0"}\n')

  expect(verifyManifestSidecar(manifest, first.sign(manifest), trust)).toBe(
    "pq-key-1"
  )
  expect(verifyManifestSidecar(manifest, second.sign(manifest), trust)).toBe(
    "pq-key-2"
  )

  const other = new TextEncoder().encode('{"version":"5.30.0"}')
  // Whitespace-only change to manifest bytes fails sidecar verification.
  expect(() =>
    verifyManifestSidecar(other, first.sign(manifest), trust)
  ).toThrow("ML-DSA-65 signature is invalid")

  // Valid P-384 alone (corrupted ML-DSA-65) is refused.
  const badMldsa = new Uint8Array(first.signMldsa(manifest))
  badMldsa[10] ^= 0x01
  expect(() =>
    verifyManifestSidecar(
      manifest,
      first.sign(manifest, { mldsa65: badMldsa.toBase64() }),
      trust
    )
  ).toThrow("ML-DSA-65 signature is invalid")

  // Valid ML-DSA-65 alone (corrupted or wrong-message P-384) is refused.
  expect(() =>
    verifyManifestSidecar(
      manifest,
      first.sign(manifest, {
        p384: first.signP384(other).toString("base64"),
      }),
      trust
    )
  ).toThrow("P-384 signature is invalid")
  const badP384 = new Uint8Array(first.signP384(manifest))
  badP384[badP384.length - 1] ^= 0x01
  expect(() =>
    verifyManifestSidecar(
      manifest,
      first.sign(manifest, { p384: badP384.toBase64() }),
      trust
    )
  ).toThrow("P-384 signature is invalid")

  // Untrusted keyId is refused (both unknown id and default pinned RELEASE_PQ_TRUST).
  expect(() =>
    verifyManifestSidecar(
      manifest,
      first.sign(manifest, { keyId: "rogue-pq" }),
      trust
    )
  ).toThrow("does not trust")
  expect(() =>
    verifyManifestSidecar(manifest, first.sign(manifest), RELEASE_PQ_TRUST)
  ).toThrow("does not trust")

  // Malformed sidecars (bad JSON, missing fields, extra fields, non-base64) are refused.
  for (const text of [
    "",
    "<html>404</html>",
    "{}",
    '{"keyId":"pq-key-1"}',
    JSON.stringify({ ...JSON.parse(first.sign(manifest)), extra: true }),
    JSON.stringify({ keyId: "pq-key-1", mldsa65: "not!base64", p384: "AA==" }),
  ])
    expect(() => verifyManifestSidecar(manifest, text, trust)).toThrow(
      "malformed"
    )
})

test("every mismatch with the signed manifest, sidecar or pointer is refused", async () => {
  const cases: [Parameters<typeof fakeRelease>[1], string][] = [
    [{ tamper: "pointer-digest" }, "differs from the digest"],
    [{ tamper: "pointer-source" }, "names another source"],
    [{ tamper: "version" }, "names another version"],
    [{ keyId: "someone-else" }, "does not trust"],
    [{ tamper: "pq-missing" }, "post-quantum signature (5.30.0/manifest.json.pqsig) is missing"],
    [{ tamper: "pq-mldsa" }, "ML-DSA-65 signature is invalid"],
    [{ tamper: "pq-p384" }, "P-384 signature is invalid"],
    [{ tamper: "pq-malformed" }, "post-quantum signature is malformed"],
    [{ tamper: "pq-manifest-bytes" }, "ML-DSA-65 signature is invalid"],
    [{ pqKeyId: "someone-else-pq" }, "does not trust"],
  ]
  for (const [options, message] of cases) {
    const { client } = served(options)
    const outcome = client.release("latest")
    await expect(outcome).rejects.toBeInstanceOf(CliError)
    await expect(outcome).rejects.toThrow(message)
  }
  // A missing `.pqsig` for an existing manifest is a CliError, never ReleaseNotFoundError.
  const missingSidecar = served({ tamper: "pq-missing" })
  try {
    await missingSidecar.client.release("5.30.0")
    expect.unreachable()
  } catch (error) {
    expect(error).toBeInstanceOf(CliError)
    expect(error).not.toBeInstanceOf(ReleaseNotFoundError)
  }
  // Non-200 HTTP responses for `.pqsig` also fail closed.
  const okRelease = fakeRelease(scratch())
  const failingSidecarClient = releaseClient({
    origin: "https://releases.test",
    trust: okRelease.trust,
    pqTrust: okRelease.pqTrust,
    fetcher: async (url, init) => {
      if (url.endsWith("/manifest.json.pqsig"))
        return new Response("upstream error", { status: 503 })
      return await okRelease.fetcher(url, init)
    },
  })
  await expect(failingSidecarClient.release("5.30.0")).rejects.toThrow(
    "HTTP 503"
  )

  const { client } = served({ tamper: "archive" })
  const release = await client.release("latest")
  await expect(
    client.updater(release.manifest, join(scratch(), "launcher"))
  ).rejects.toThrow("does not match its signed manifest")
})
