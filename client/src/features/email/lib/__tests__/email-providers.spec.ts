import { describe, expect, it } from 'vitest'
import { EMAIL_PROVIDER_CATALOG, EMAIL_PROVIDER_KINDS, catalogEntry, isApiProviderKind } from '@bookorbit/types'

describe('email provider catalog', () => {
  it('has exactly one entry per kind', () => {
    expect(EMAIL_PROVIDER_CATALOG.map((e) => e.kind).sort()).toEqual([...EMAIL_PROVIDER_KINDS].sort())
  })
  it('links every real service to signup, help and pricing', () => {
    for (const entry of EMAIL_PROVIDER_CATALOG.filter((e) => e.kind !== 'smtp')) {
      expect(entry.signupUrl, entry.kind).toMatch(/^https:\/\//)
      expect(entry.helpUrl, entry.kind).toMatch(/^https:\/\//)
      expect(entry.pricingUrl, entry.kind).toMatch(/^https:\/\//)
      expect(entry.freeTier.length, entry.kind).toBeGreaterThan(0)
    }
  })
  it('treats kinds with a native adapter as API kinds', () => {
    expect(isApiProviderKind('sendgrid')).toBe(true)
    expect(isApiProviderKind('ses')).toBe(true)
    expect(isApiProviderKind('sendpulse')).toBe(false)
    expect(catalogEntry('resend').mode).toBe('both')
    expect(catalogEntry('mailgun').apiFields).toEqual(['domain'])
    expect(catalogEntry('ses').apiFields).toEqual(['region'])
  })
})
