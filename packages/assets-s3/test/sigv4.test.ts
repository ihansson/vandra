/**
 * The worked examples from the S3 documentation, "Signature Calculations for
 * the Authorization Header" and "Authenticating Requests: Using Query
 * Parameters". Their keys are AWS's published example keys.
 */
import { describe, expect, it } from 'vitest'
import { presign, type SigningScope, sha256Hex, signHeaders } from '../src/sigv4.js'

const scope: SigningScope = {
  credentials: {
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  },
  region: 'us-east-1',
}
const date = new Date('2013-05-24T00:00:00Z')
const host = 'https://examplebucket.s3.amazonaws.com'

function signatureOf(headers: Record<string, string>): string {
  return /Signature=([0-9a-f]{64})/.exec(headers.authorization ?? '')?.[1] ?? ''
}

describe('SigV4 header signing', () => {
  it('signs GET Object with a range', () => {
    const headers = signHeaders(scope, {
      method: 'GET',
      url: new URL(`${host}/test.txt`),
      headers: { range: 'bytes=0-9' },
      date,
    })
    expect(headers.authorization).toContain('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date')
    expect(signatureOf(headers)).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
    expect(headers.host).toBeUndefined()
  })

  it('signs PUT Object with a hashed body', () => {
    const body = 'Welcome to Amazon S3.'
    const headers = signHeaders(scope, {
      method: 'PUT',
      url: new URL(`${host}/test$file.text`),
      headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      payloadHash: sha256Hex(body),
      date,
    })
    expect(headers['x-amz-content-sha256']).toBe(
      '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
    )
    expect(signatureOf(headers)).toBe('98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd')
  })

  it('signs GET Bucket Lifecycle, a parameter with no value', () => {
    const headers = signHeaders(scope, { method: 'GET', url: new URL(`${host}/?lifecycle`), date })
    expect(signatureOf(headers)).toBe('fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543')
  })

  it('signs GET Bucket (list objects) with sorted parameters', () => {
    const headers = signHeaders(scope, { method: 'GET', url: new URL(`${host}/?max-keys=2&prefix=J`), date })
    expect(signatureOf(headers)).toBe('34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7')
  })

  it('adds the session token as a signed header', () => {
    const headers = signHeaders(
      { ...scope, credentials: { ...scope.credentials, sessionToken: 'token' } },
      { method: 'GET', url: new URL(`${host}/test.txt`), date },
    )
    expect(headers['x-amz-security-token']).toBe('token')
    expect(headers.authorization).toContain('x-amz-security-token')
  })
})

describe('SigV4 presigned URLs', () => {
  it('presigns GET Object for a day', () => {
    const url = presign(scope, { method: 'GET', url: new URL(`${host}/test.txt`), expiresIn: 86400, date })
    expect(url.searchParams.get('X-Amz-Signature')).toBe(
      'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    )
    expect(url.searchParams.get('X-Amz-Credential')).toBe(
      'AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request',
    )
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host')
    // Slashes in the credential are escaped, as S3 expects.
    expect(url.search).toContain('X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524')
  })
})
