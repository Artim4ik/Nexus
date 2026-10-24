import { describe, expect, it } from 'vitest'
import { createSigner } from 'fast-jwt'
import { verifyCollabToken } from '../src/collab/index.js'
import { env } from '../src/env.js'

const sign = createSigner({ key: env.JWT_SECRET, algorithms: ['HS256'] })

describe('verifyCollabToken', () => {
  it('accepts a properly signed hub token', () => {
    const token = sign({ sub: 'user-1', name: 'Alice' })
    expect(verifyCollabToken(token)).toEqual({ sub: 'user-1', name: 'Alice' })
  })

  it('rejects garbage', () => {
    expect(() => verifyCollabToken('not-a-token')).toThrow()
    expect(() => verifyCollabToken('')).toThrow()
  })

  it('rejects a token signed with the wrong secret', () => {
    const badSigner = createSigner({ key: 'wrong-secret-wrong-secret', algorithms: ['HS256'] })
    const token = badSigner({ sub: 'user-1', name: 'Mallory' })
    expect(() => verifyCollabToken(token)).toThrow()
  })
})
