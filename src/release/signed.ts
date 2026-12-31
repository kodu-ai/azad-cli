import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js"
import { spawnSync } from "node:child_process"
import { createHash, createPublicKey, verify } from "node:crypto"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { z } from "zod"
import { CliError } from "../error"
import type { Fetcher } from "../http"

/**
 * The keys this CLI trusts for Azad release manifests, pinned here and never
 * read from the origin it downloads from: the Agent Connect release key, as
 * the app's `scripts/updater/trust.ts` pins it. A rotation adds the new key
 * in a CLI release before releases are signed with it.
 */
export const RELEASE_TRUST: readonly ReleaseKey[] = [
  {
    id: "branch-las-vegas",
    publicKey: "FIbhE6k8lpf/5POFajznY5EPniXGNYgKpwxiVWXb8o8=",
  },
]

/** A trusted Ed25519 release key: raw 32 bytes in base64. */
export type ReleaseKey = { id: string; publicKey: string }

/**
 * A trusted post-quantum release key: raw ML-DSA-65 public key (1952 bytes)
 * and P-384 SubjectPublicKeyInfo DER, both base64.
 */
export type PqReleaseKey = { id: string; mldsa65: string; p384: string }

/**
 * The post-quantum keys this CLI trusts for Azad release manifest sidecars
 * (`manifest.json.pqsig`), pinned here and never read from the origin it
 * downloads from: the same list as `RELEASE_PQ_TRUST` in the app's
 * `packages/contracts/src/release-pq.ts`. A rotation adds the new key in a
 * CLI release before releases are signed with it.
 */
export const RELEASE_PQ_TRUST: readonly PqReleaseKey[] = [
  {
    id: "azad-release-pq-1",
    mldsa65:
      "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",
    p384: "MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAEtoX2wUi+jQ5dj8SvTfjlCyG7HqUkZiF0Mp7FigUVvc42cO2nhU3P3SrKn9CkN55J+FJZrmhjqIEZ/0wK9XDTVDTO9fgMc+DDmP7o/DJviAugiRuRCeV2QO5KpvqP8pJ7",
  },
]

/** Where production publishes public releases. */
export const RELEASE_ORIGIN = "https://api.azad.pro"

/** The updater entry point inside an unpacked updater payload. */
export const UPDATER_ENTRY = join("updater", "updater.js")

export const semverSchema = z.string().regex(/^\d+\.\d+\.\d+$/u)

/** Orders two `x.y.z` versions: negative when `a` is older, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number))
  for (let index = 0; index < 3; index++) {
    const difference = (left?.[index] ?? 0) - (right?.[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * The release origin: `value`, then AZAD_RELEASE_ORIGIN, then api.azad.pro.
 * Plain HTTP is accepted only on this machine, for tests. The trusted keys
 * never change with it.
 */
export function releaseOrigin(
  value: string | undefined,
  env: Record<string, string | undefined> = process.env
): string {
  const origin = value ?? env.AZAD_RELEASE_ORIGIN ?? RELEASE_ORIGIN
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw new CliError("--origin must be an https:// origin.")
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  if (
    url.origin !== origin.replace(/\/$/u, "") ||
    !(url.protocol === "https:" || (url.protocol === "http:" && loopback))
  )
    throw new CliError("--origin must be an https:// origin.")
  return url.origin
}

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u)
const sourceShaSchema = z.string().regex(/^[a-f0-9]{40}$/u)

/** `latest.json`: the release azad.pro runs now. */
const pointerSchema = z.strictObject({
  format: z.literal(1),
  version: semverSchema,
  sourceSha: sourceShaSchema,
  manifestSha256: sha256Schema,
})

const fileSchema = z.object({
  path: z.string().regex(/^[A-Za-z0-9._-]+$/u),
  sha256: sha256Schema,
  size: z.number().int().nonnegative(),
})
export type ReleaseFile = z.infer<typeof fileSchema>

/**
 * The fields of a signed release manifest this CLI reads. The signature
 * covers the whole manifest as published; everything else in it is the
 * updater's and installer's business, so unknown fields are kept, not
 * refused. `web` is null until a release's web build is published.
 */
const manifestSchema = z.looseObject({
  format: z.literal(1),
  type: z.literal("azad-release"),
  version: semverSchema,
  sourceSha: sourceShaSchema,
  publishedAt: z.string(),
  artifacts: z.looseObject({
    updater: fileSchema,
    web: fileSchema.nullish(),
    agentConnect: fileSchema.nullish(),
  }),
  compatible: z
    .looseObject({
      agentConnect: z.looseObject({ version: z.string().min(1) }).optional(),
    })
    .optional(),
  keyId: z.string().min(1),
  signature: z.string().min(1),
})
export type ReleaseManifest = z.infer<typeof manifestSchema>

/** The downloadable artifacts of a release this CLI uses. */
export type ArtifactName = "updater" | "web" | "agentConnect"

/** Any value JSON can produce. */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

function isJsonObject(
  value: JsonValue | undefined
): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const utf8 = new TextEncoder()

/** Orders two keys by their UTF-8 bytes, which is Unicode code point order. */
function compareKeys(a: string, b: string): number {
  const left = utf8.encode(a)
  const right = utf8.encode(b)
  const shared = Math.min(left.length, right.length)
  for (let index = 0; index < shared; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return left.length - right.length
}

/**
 * The canonical JSON a release signature covers: object keys in Unicode code
 * point (UTF-8 byte) order, no whitespace. It must stay byte-identical to
 * the app's `canonicalJson` (`packages/contracts/src/self-host-release.ts`)
 * and `canonical` (`hosts/agent-connect/release/release.ts`), which sign.
 */
export function canonical(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (isJsonObject(value))
    return `{${Object.entries(value)
      .sort(([a], [b]) => compareKeys(a, b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`
  return JSON.stringify(value)
}

export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex")

const jsonValueSchema: z.ZodType<JsonValue> = z.json()

/**
 * Parses and verifies signed manifest bytes: Ed25519 over the canonical JSON
 * of the manifest without `signature`, by a pinned key.
 *
 * @throws CliError When the bytes are not a release manifest, the key is not
 *   trusted or the signature is invalid.
 */
export function verifyManifest(
  bytes: Uint8Array,
  trust: readonly ReleaseKey[] = RELEASE_TRUST
): ReleaseManifest {
  let raw: JsonValue
  try {
    raw = jsonValueSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))
  } catch {
    throw new CliError("The release manifest is not JSON.")
  }
  const parsed = manifestSchema.safeParse(raw)
  if (!parsed.success || !isJsonObject(raw))
    throw new CliError("The release manifest is not an Azad release.")
  const manifest = parsed.data
  const key = trust.find((candidate) => candidate.id === manifest.keyId)
  if (!key)
    throw new CliError(
      `The release manifest is signed with key ${manifest.keyId}, which this azad does not trust. Update azad.`
    )
  const publicKey = Uint8Array.fromBase64(key.publicKey)
  if (publicKey.byteLength !== 32)
    throw new CliError("A trusted release key must be raw Ed25519.")
  const { signature: _signature, ...unsigned } = raw
  const valid = verify(
    null,
    utf8.encode(canonical(unsigned)),
    createPublicKey({
      key: {
        kty: "OKP",
        crv: "Ed25519",
        x: publicKey.toBase64({ alphabet: "base64url", omitPadding: true }),
      },
      format: "jwk",
    }),
    Uint8Array.fromBase64(manifest.signature)
  )
  if (!valid) throw new CliError("The release manifest signature is invalid.")
  return manifest
}

const base64Schema = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/u)

/** A post-quantum manifest sidecar (`manifest.json.pqsig`): both signatures over the exact manifest bytes. */
const pqSidecarSchema = z.strictObject({
  keyId: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/u),
  /** ML-DSA-65 signature (3309 bytes), base64. */
  mldsa65: base64Schema.max(8192),
  /** ECDSA P-384 SHA-384 signature in DER, base64. */
  p384: base64Schema.max(256),
})

/**
 * Verifies a release manifest's post-quantum sidecar (`manifest.json.pqsig`)
 * against the exact raw `manifestBytes`: requires BOTH ML-DSA-65 (FIPS 204,
 * pure, empty context) AND ECDSA P-384 with SHA-384 (DER) by a pinned key.
 *
 * @returns The id of the trusted key that signed the sidecar.
 * @throws CliError When the sidecar is malformed, its key is not trusted, or
 *   either signature does not verify.
 */
export function verifyManifestSidecar(
  manifestBytes: Uint8Array,
  sidecarText: string,
  pqTrust: readonly PqReleaseKey[] = RELEASE_PQ_TRUST
): string {
  let parsed: z.infer<typeof pqSidecarSchema>
  try {
    parsed = pqSidecarSchema.parse(JSON.parse(sidecarText))
  } catch {
    throw new CliError("The release's post-quantum signature is malformed.")
  }
  const key = pqTrust.find((candidate) => candidate.id === parsed.keyId)
  if (!key)
    throw new CliError(
      `The release's post-quantum signature is signed with key ${parsed.keyId}, which this azad does not trust. Update azad.`
    )
  let mldsaPublicKey: Uint8Array
  try {
    mldsaPublicKey = Uint8Array.fromBase64(key.mldsa65)
  } catch {
    throw new CliError(
      "A trusted post-quantum release key must be raw ML-DSA-65."
    )
  }
  if (mldsaPublicKey.byteLength !== 1952)
    throw new CliError(
      "A trusted post-quantum release key must be raw ML-DSA-65."
    )
  let mldsaValid = false
  try {
    mldsaValid = ml_dsa65.verify(
      Uint8Array.fromBase64(parsed.mldsa65),
      manifestBytes,
      mldsaPublicKey
    )
  } catch {
    mldsaValid = false
  }
  if (!mldsaValid)
    throw new CliError("The release's ML-DSA-65 signature is invalid.")
  let p384PublicKey: ReturnType<typeof createPublicKey>
  try {
    p384PublicKey = createPublicKey({
      key: Buffer.from(Uint8Array.fromBase64(key.p384)),
      format: "der",
      type: "spki",
    })
  } catch {
    throw new CliError(
      "A trusted post-quantum release key must be a P-384 SPKI key."
    )
  }
  if (
    p384PublicKey.asymmetricKeyType !== "ec" ||
    p384PublicKey.asymmetricKeyDetails?.namedCurve !== "secp384r1"
  )
    throw new CliError(
      "A trusted post-quantum release key must be a P-384 SPKI key."
    )
  let p384Valid = false
  try {
    p384Valid = verify(
      "sha384",
      manifestBytes,
      {
        key: p384PublicKey,
        dsaEncoding: "der",
      },
      Uint8Array.fromBase64(parsed.p384)
    )
  } catch {
    p384Valid = false
  }
  if (!p384Valid)
    throw new CliError("The release's P-384 signature is invalid.")
  return key.id
}

/**
 * The manifest's entry for `name`.
 *
 * @throws CliError When the release does not publish it.
 */
export function artifactOf(
  manifest: ReleaseManifest,
  name: ArtifactName
): ReleaseFile {
  const file = manifest.artifacts[name]
  if (!file)
    throw new CliError(
      `Azad ${manifest.version} has no published ${name === "web" ? "web build" : name === "agentConnect" ? "Agent Connect manifest" : name} yet. Choose another release.`
    )
  return file
}

/**
 * Checks `bytes` against the size and SHA-256 the signed manifest names for
 * the artifact `name`.
 *
 * @throws CliError When they differ.
 */
export function verifyArtifact(
  manifest: ReleaseManifest,
  name: ArtifactName,
  bytes: Uint8Array
): void {
  const file = artifactOf(manifest, name)
  if (bytes.byteLength !== file.size || sha256(bytes) !== file.sha256)
    throw new CliError(
      `The ${name === "web" ? "web build" : name} of Azad ${manifest.version} does not match its signed manifest.`
    )
}

/** A verified release: its manifest, the manifest's exact bytes, its post-quantum sidecar and its digest. */
export type VerifiedRelease = {
  manifest: ReleaseManifest
  bytes: Uint8Array
  sidecar: Uint8Array
  manifestSha256: string
}

/** A version the release routes do not publish (HTTP 404). */
export class ReleaseNotFoundError extends CliError {
  name = "ReleaseNotFoundError"
}

/** Reads the public release routes of `origin`, verifying everything. */
export function releaseClient(options: {
  origin?: string
  fetcher?: Fetcher
  trust?: readonly ReleaseKey[]
  pqTrust?: readonly PqReleaseKey[]
}) {
  const origin = options.origin ?? RELEASE_ORIGIN
  const fetcher = options.fetcher ?? fetch
  const get = async (path: string, timeoutMs = 60_000) => {
    const url = new URL(`/api/v3/releases/${path}`, origin).href
    let response: Response
    try {
      response = await fetcher(url, {
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      throw new CliError(`Could not reach ${url}. Check the network and retry.`)
    }
    if (response.status === 404)
      throw new ReleaseNotFoundError(`${url} does not exist. Check the version.`)
    if (!response.ok)
      throw new CliError(`${url} answered HTTP ${response.status}. Retry later.`)
    try {
      return new Uint8Array(await response.arrayBuffer())
    } catch {
      throw new CliError(`Could not download ${url}. Check the network and retry.`)
    }
  }
  /**
   * The signed manifest of the exact `version`, checked against
   * `expectedSha256` when given (the digest the latest pointer names).
   */
  const manifestOf = async (
    version: string,
    expectedSha256?: string
  ): Promise<VerifiedRelease> => {
    const bytes = await get(`${version}/manifest.json`)
    const digest = sha256(bytes)
    if (expectedSha256 && digest !== expectedSha256)
      throw new CliError(
        `The manifest of Azad ${version} differs from the digest the latest pointer names.`
      )
    const manifest = verifyManifest(bytes, options.trust)
    let sidecar: Uint8Array
    try {
      sidecar = await get(`${version}/manifest.json.pqsig`)
    } catch (error) {
      if (error instanceof ReleaseNotFoundError)
        throw new CliError(
          `The release's post-quantum signature (${version}/manifest.json.pqsig) is missing.`
        )
      throw error
    }
    let sidecarText: string
    try {
      sidecarText = new TextDecoder("utf-8", { fatal: true }).decode(sidecar)
    } catch {
      throw new CliError("The release's post-quantum signature is malformed.")
    }
    verifyManifestSidecar(bytes, sidecarText, options.pqTrust)
    if (manifest.version !== version)
      throw new CliError(
        `The manifest of Azad ${version} names another version.`
      )
    return { manifest, bytes, sidecar, manifestSha256: digest }
  }
  /**
   * The latest pointer: the version azad.pro runs now and its manifest's
   * digest. Only the manifest it names is signed; `release` checks it.
   */
  const latest = async (): Promise<z.infer<typeof pointerSchema>> => {
    try {
      return pointerSchema.parse(
        JSON.parse(new TextDecoder().decode(await get("latest.json")))
      )
    } catch (error) {
      if (error instanceof CliError) throw error
      throw new CliError("The latest release pointer is not valid.")
    }
  }
  /** `latest` (the release azad.pro runs) or an exact `x.y.z`. */
  const release = async (version: string): Promise<VerifiedRelease> => {
    if (version !== "latest") {
      if (!semverSchema.safeParse(version).success)
        throw new CliError("Use --version latest or an exact x.y.z.")
      return await manifestOf(version)
    }
    const pointer = await latest()
    const resolved = await manifestOf(pointer.version, pointer.manifestSha256)
    if (resolved.manifest.sourceSha !== pointer.sourceSha)
      throw new CliError("The latest release pointer names another source.")
    return resolved
  }
  /**
   * Downloads the artifact `name` of a verified release and checks its size
   * and digest against the signed manifest.
   */
  const artifact = async (
    manifest: ReleaseManifest,
    name: ArtifactName
  ): Promise<Uint8Array> => {
    const file = artifactOf(manifest, name)
    const bytes = await get(`${manifest.version}/${file.path}`, 600_000)
    verifyArtifact(manifest, name, bytes)
    return bytes
  }
  /**
   * Downloads the release's updater payload into the new private directory
   * `directory`, checks it against the signed manifest and unpacks it to
   * `<directory>/payload`. The archive is not kept.
   *
   * @returns The path of the payload's `updater/updater.js`.
   */
  const updater = async (manifest: ReleaseManifest, directory: string) => {
    const bytes = await artifact(manifest, "updater")
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const archive = join(directory, manifest.artifacts.updater.path)
    writeFileSync(archive, bytes, { mode: 0o600 })
    try {
      unpackArchive(archive, join(directory, "payload"))
    } finally {
      rmSync(archive, { force: true })
    }
    const entry = join(directory, "payload", UPDATER_ENTRY)
    if (!existsSync(entry))
      throw new CliError(
        `${manifest.artifacts.updater.path} has no ${UPDATER_ENTRY}.`
      )
    return entry
  }
  return { latest, manifest: manifestOf, release, artifact, updater }
}

/**
 * Unpacks the gzipped tarball `archive` into the new private directory
 * `into` (replacing anything there): `tar -xzf --no-same-owner`, run beside
 * the archive with its bare name, since GNU tar reads a Windows drive path
 * such as C:\… as a remote host.
 *
 * @throws CliError When tar is missing or fails.
 */
export function unpackArchive(archive: string, into: string): void {
  rmSync(into, { recursive: true, force: true })
  mkdirSync(into, { recursive: true, mode: 0o700 })
  const result = spawnSync(
    "tar",
    ["-xzf", basename(archive), "-C", into, "--no-same-owner"],
    {
      cwd: dirname(archive),
      stdio: ["ignore", "ignore", "pipe"],
      encoding: "utf8",
    }
  )
  if (result.status !== 0)
    throw new CliError(
      `Unpacking ${basename(archive)} failed${result.error ? " (is tar installed?)" : ""}.`
    )
}
