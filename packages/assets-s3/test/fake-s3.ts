/**
 * A small S3 look-alike for tests, on a local port, path-style only. It keeps
 * objects in memory and checks what the real service checks for the
 * requests this store sends: the SigV4 signature in a header or a query
 * string, expiry, every signed header being present, the payload hash, the
 * `x-amz-checksum-sha256` header and the content length.
 */
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Credentials, canonicalRequest, signature, UNSIGNED_PAYLOAD } from '../src/sigv4.js'

export interface FakeObject {
  body: Buffer
  contentType: string | undefined
  cacheControl: string | undefined
}

export interface FakeS3 {
  endpoint: string
  credentials: Credentials
  region: string
  /** `bucket/name` to object. */
  objects: Map<string, FakeObject>
  /** Each request, as `METHOD /path`, query left out. */
  log: string[]
  /** Keys per ListObjectsV2 page. */
  pageSize: number
  close(): Promise<void>
}

const ACCESS = 'AKIAFAKEFAKEFAKE'
const SECRET = 'fake/secret/key'

function xmlError(res: ServerResponse, status: number, code: string, message: string): void {
  res.writeHead(status, { 'content-type': 'application/xml', 'x-amz-request-id': 'fake-request' })
  res.end(
    `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`,
  )
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = []
    req.on('data', (chunk: Buffer) => parts.push(chunk))
    req.on('end', () => resolve(Buffer.concat(parts)))
    req.on('error', reject)
  })
}

function parseAmzDate(stamp: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp)
  if (!m) return Number.NaN
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!)
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Checks the request's signature. Returns an error to send, or null. */
function authenticate(req: IncomingMessage, url: URL, region: string): [number, string, string] | null {
  const query = url.searchParams
  let signedHeaders: string[]
  let given: string
  let stamp: string
  let credential: string
  let payloadHash: string
  const params: [string, string][] = []
  if (query.has('X-Amz-Signature')) {
    given = query.get('X-Amz-Signature')!
    stamp = query.get('X-Amz-Date') ?? ''
    credential = query.get('X-Amz-Credential') ?? ''
    signedHeaders = (query.get('X-Amz-SignedHeaders') ?? '').split(';')
    payloadHash = UNSIGNED_PAYLOAD
    const expires = Number(query.get('X-Amz-Expires'))
    if (!(expires > 0) || Date.now() > parseAmzDate(stamp) + expires * 1000)
      return [403, 'AccessDenied', 'Request has expired']
    for (const [name, value] of query) if (name !== 'X-Amz-Signature') params.push([name, value])
  } else {
    const auth = req.headers.authorization ?? ''
    const m = /^AWS4-HMAC-SHA256 Credential=([^,]+), SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
      auth,
    )
    if (!m) return [403, 'AccessDenied', 'Missing or malformed authorization']
    credential = m[1]!
    signedHeaders = m[2]!.split(';')
    given = m[3]!
    stamp = String(req.headers['x-amz-date'] ?? '')
    payloadHash = String(req.headers['x-amz-content-sha256'] ?? '')
    if (!payloadHash) return [400, 'InvalidRequest', 'Missing x-amz-content-sha256']
    for (const [name, value] of query) params.push([name, value])
  }
  const [access, day, scopeRegion, service, terminal] = credential.split('/')
  if (access !== ACCESS) return [403, 'InvalidAccessKeyId', 'Unknown access key']
  if (scopeRegion !== region || service !== 's3' || terminal !== 'aws4_request' || day !== stamp.slice(0, 8))
    return [403, 'SignatureDoesNotMatch', 'Bad credential scope']
  if (!signedHeaders.includes('host')) return [403, 'AccessDenied', 'host must be signed']
  const headers: Record<string, string> = {}
  for (const name of signedHeaders) {
    const value = req.headers[name]
    if (value === undefined) return [403, 'AccessDenied', `Signed header ${name} is missing`]
    headers[name] = Array.isArray(value) ? value.join(',') : value
  }
  const { request } = canonicalRequest({
    method: req.method ?? 'GET',
    url,
    headers,
    query: params,
    payloadHash,
  })
  const expected = signature(
    { credentials: { accessKeyId: ACCESS, secretAccessKey: SECRET }, region },
    new Date(parseAmzDate(stamp)),
    request,
  ).signature
  if (expected !== given) return [403, 'SignatureDoesNotMatch', 'The signature does not match']
  return null
}

export async function startFakeS3(options: { region?: string; buckets?: string[] } = {}): Promise<FakeS3> {
  const region = options.region ?? 'us-east-1'
  const buckets = new Set(options.buckets ?? ['site', 'private'])
  const objects = new Map<string, FakeObject>()
  const log: string[] = []
  const fake = { pageSize: 1000 } as FakeS3

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
    log.push(`${req.method} ${decodeURIComponent(url.pathname)}`)
    const denied = authenticate(req, url, region)
    const body = await readBody(req)
    if (denied) return xmlError(res, ...denied)
    const [, bucket = '', ...rest] = url.pathname.split('/')
    const name = rest.map((part) => decodeURIComponent(part)).join('/')
    if (!buckets.has(bucket)) return xmlError(res, 404, 'NoSuchBucket', 'The specified bucket does not exist')
    const id = `${bucket}/${name}`

    if (name === '') {
      if (req.method !== 'GET' || url.searchParams.get('list-type') !== '2')
        return xmlError(res, 501, 'NotImplemented', 'Only ListObjectsV2')
      const prefix = url.searchParams.get('prefix') ?? ''
      const after = url.searchParams.get('continuation-token') ?? ''
      const all = [...objects.keys()]
        .filter((key) => key.startsWith(`${bucket}/${prefix}`))
        .map((key) => key.slice(bucket.length + 1))
        .sort()
        .filter((key) => key > after)
      const page = all.slice(0, fake.pageSize)
      const truncated = all.length > page.length
      res.writeHead(200, { 'content-type': 'application/xml' })
      res.end(
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><Prefix>${escapeXml(prefix)}</Prefix>` +
          page.map((key) => `<Contents><Key>${escapeXml(key)}</Key></Contents>`).join('') +
          `<IsTruncated>${truncated}</IsTruncated>` +
          (truncated ? `<NextContinuationToken>${escapeXml(page.at(-1)!)}</NextContinuationToken>` : '') +
          '</ListBucketResult>',
      )
      return
    }

    switch (req.method) {
      case 'PUT': {
        const source = req.headers['x-amz-copy-source']
        if (typeof source === 'string') {
          const from = decodeURIComponent(source.replace(/^\//, ''))
          const found = objects.get(from)
          if (!found) return xmlError(res, 404, 'NoSuchKey', 'The specified key does not exist.')
          objects.set(id, { ...found, body: Buffer.from(found.body) })
          res.writeHead(200, { 'content-type': 'application/xml' })
          res.end('<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult>')
          return
        }
        const length = Number(req.headers['content-length'])
        if (!Number.isInteger(length))
          return xmlError(res, 411, 'MissingContentLength', 'Content-Length required')
        if (length !== body.length) return xmlError(res, 400, 'IncompleteBody', 'Wrong length')
        const payload = String(req.headers['x-amz-content-sha256'] ?? UNSIGNED_PAYLOAD)
        if (payload !== UNSIGNED_PAYLOAD && payload !== createHash('sha256').update(body).digest('hex'))
          return xmlError(res, 400, 'XAmzContentSHA256Mismatch', 'Payload hash does not match')
        const checksum = req.headers['x-amz-checksum-sha256']
        if (checksum !== undefined && checksum !== createHash('sha256').update(body).digest('base64'))
          return xmlError(
            res,
            400,
            'BadDigest',
            'The SHA256 you specified did not match the calculated checksum.',
          )
        objects.set(id, {
          body,
          contentType: req.headers['content-type'],
          cacheControl: req.headers['cache-control'],
        })
        res.writeHead(200)
        res.end()
        return
      }
      case 'GET':
      case 'HEAD': {
        const found = objects.get(id)
        if (!found) return xmlError(res, 404, 'NoSuchKey', 'The specified key does not exist.')
        res.writeHead(200, {
          'content-length': String(found.body.length),
          ...(found.contentType ? { 'content-type': found.contentType } : {}),
          ...(found.cacheControl ? { 'cache-control': found.cacheControl } : {}),
        })
        res.end(req.method === 'GET' ? found.body : undefined)
        return
      }
      case 'DELETE':
        objects.delete(id)
        res.writeHead(204)
        res.end()
        return
      default:
        return xmlError(res, 405, 'MethodNotAllowed', 'Not allowed')
    }
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((error) => xmlError(res, 500, 'InternalError', String(error)))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return Object.assign(fake, {
    endpoint: `http://127.0.0.1:${port}`,
    credentials: { accessKeyId: ACCESS, secretAccessKey: SECRET },
    region,
    objects,
    log,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  })
}
